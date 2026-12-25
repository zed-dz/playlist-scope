package com.zeddz.playlistscope

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.DownloadManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.print.PrintAttributes
import android.print.PrintManager
import android.provider.MediaStore
import android.util.Base64
import android.view.View
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.webkit.ServiceWorkerClientCompat
import androidx.webkit.ServiceWorkerControllerCompat
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewFeature
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileNotFoundException
import java.net.HttpURLConnection
import java.net.Inet4Address
import java.net.NetworkInterface
import java.net.URL
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicReference

/**
 * Playlist Scope on the phone.
 *
 * At home it opens the app served by the PC engine (http://<pc>:8775), so
 * Whisper, downloads and Telegram run on the PC. Away from home it opens the
 * web app bundled inside the APK (https://appassets.androidplatform.net/), so it
 * works with no internet; on-device models (Models/Engines) do the heavy work.
 * The PC address and its phone key are saved once: from the PC's QR code (it
 * opens this app), or pushed over adb. If the PC's address changes, the app
 * looks for it on the Wi-Fi by itself.
 */
class MainActivity : Activity() {
    companion object {
        const val PORT = 8775
        const val CLOUD = "https://playlist-scope.vercel.app/"
        const val SHELL_HOST = "appassets.androidplatform.net"
        const val SHELL = "https://$SHELL_HOST/index.html"
        const val FILE_REQ = 41
        const val PICK_REQ = 42
        const val MIC_REQ = 43
    }

    private lateinit var web: WebView
    private val io = Executors.newCachedThreadPool()
    private var fileCallback: ValueCallback<Array<Uri>>? = null
    private var onPc = false
    private var lastCheck = 0L
    private var failed = false
    private var resumed = false
    private var pcTries = 0
    private var netCb: ConnectivityManager.NetworkCallback? = null
    /** On the bundled app while the PC may be back: look again after 0, 3, 8, 15 and 30 s, then every 30 s
     *  while the app is open (the phone's Wi-Fi needs a few seconds after the screen wakes). */
    private val pcRetry = object : Runnable {
        override fun run() {
            if (!resumed || onPc || failed) return
            tryReturnToPc(full = pcTries == 0)
            val wait = longArrayOf(3_000, 5_000, 7_000, 15_000).getOrElse(pcTries) { 30_000 }
            pcTries++
            ui.postDelayed(this, wait)
        }
    }
    private val ui = android.os.Handler(android.os.Looper.getMainLooper())
    private var printView: WebView? = null
    private val prefs by lazy { getSharedPreferences("ps", Context.MODE_PRIVATE) }
    private var pickJob: String? = null
    private var micJob: String? = null
    /** Shared files waiting for the page to finish loading. */
    private val sharedQueue = ArrayList<JSONObject>()
    private var pageReady = false
    @Volatile private var early: java.util.concurrent.Future<Boolean>? = null

    private val assetLoader by lazy {
        WebViewAssetLoader.Builder().setDomain(SHELL_HOST).addPathHandler("/", ShellHandler()).build()
    }
    private val hasShell by lazy { try { assets.list("shell")?.contains("index.html") == true } catch (_: Exception) { false } }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Hub.init(this)
        // Look for the PC while the web view gets ready, not after it.
        if (!prefs.getBoolean("forceShell", false)) pcBase()?.let { b -> early = io.submit<Boolean> { alive(b, 900) } }
        WebView.setWebContentsDebuggingEnabled(true)
        web = WebView(this)
        web.setBackgroundColor(0xFF0A0807.toInt())
        setContentView(web)
        with(web.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
            @Suppress("DEPRECATION") databaseEnabled = true
            mediaPlaybackRequiresUserGesture = false
            mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
            loadWithOverviewMode = true
            useWideViewPort = true
            setSupportMultipleWindows(false)
            allowFileAccess = false
            allowContentAccess = false
            userAgentString = "$userAgentString PlaylistScopeApp/2.0"
        }
        CookieManager.getInstance().setAcceptCookie(true)
        web.addJavascriptInterface(Bridge(), "PSNative")
        web.webViewClient = Client()
        web.webChromeClient = Chrome()
        web.setDownloadListener { url, _, disposition, mime, _ -> downloadUrl(url, nameIn(disposition) ?: URLUtil.guessFileName(url, disposition, mime)) }
        // The bundled app registers /sw.js: let its fetches hit the bundled files too (else it is harmless).
        if (WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_BASIC_USAGE) &&
            WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_SHOULD_INTERCEPT_REQUEST)) {
            ServiceWorkerControllerCompat.getInstance().setServiceWorkerClient(object : ServiceWorkerClientCompat() {
                override fun shouldInterceptRequest(request: WebResourceRequest): WebResourceResponse? =
                    assetLoader.shouldInterceptRequest(request.url)
            })
        }
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 44)
        if (Build.VERSION.SDK_INT < 29 && checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED)
            requestPermissions(arrayOf(Manifest.permission.WRITE_EXTERNAL_STORAGE), 45)

        if (!handleIntent(intent)) start(savedInstanceState == null)
        early = null          // only for this first start; a later one looks again
        if (savedInstanceState != null) web.restoreState(savedInstanceState)
    }

    /** The phone is short of memory: drop the kept AI model (it reloads on the next job). */
    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        if (level >= android.content.ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW && Hub.active.isEmpty()) Llm.unload()
    }

    override fun onDestroy() {
        netCb?.let { try { (getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager).unregisterNetworkCallback(it) } catch (_: Exception) {} }
        Hub.sink = null
        super.onDestroy()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        web.saveState(outState)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleIntent(intent)
    }

    override fun onResume() {
        super.onResume()
        web.onResume()
        resumed = true
        watchNetwork()
        if (failed) { recover(); return }
        // Came home, or the screen woke up? Move from the bundled app back to the PC by itself.
        pcTries = 0
        ui.removeCallbacks(pcRetry)
        ui.post(pcRetry)
    }

    override fun onPause() {
        resumed = false
        ui.removeCallbacks(pcRetry)
        web.onPause()
        super.onPause()
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        // The page closes its open window or goes one screen back. When it has nothing to do, the app closes.
        web.evaluateJavascript("(function(){try{return window.psBack?!!window.psBack():false}catch(e){return false}})()") { did ->
            if (did == "true") return@evaluateJavascript
            if (web.canGoBack()) web.goBack() else @Suppress("DEPRECATION") super.onBackPressed()
        }
    }

    // ------------------------------------------------------------ where to load
    private fun pcBase(): String? = prefs.getString("pc", null)
    private fun pcKey(): String = prefs.getString("key", "") ?: ""

    /**
     * PC link from the QR code or adb: http://192.168.1.5:8775/?k=KEY. Shared text: a link to open in the app.
     * Shared files (audio, video, pictures, PDF): copied into app storage and handed to the page.
     * Debug: `am start ... --ez shell true` forces the bundled app (`--ez shell false` clears it).
     */
    private fun handleIntent(i: Intent?): Boolean {
        if (i == null) return false
        if (i.hasExtra("shell")) {
            val force = i.getBooleanExtra("shell", false)
            prefs.edit().putBoolean("forceShell", force).apply()
            if (force) { loadShell(); return true }
            start(true); return true
        }
        if (i.getBooleanExtra("today", false) && ::web.isInitialized && web.url != null) {
            i.removeExtra("today")
            web.evaluateJavascript("window.psToday&&window.psToday()", null)
            return true
        }
        if (i.action == Intent.ACTION_VIEW) {
            val u = i.data ?: return false
            val k = u.getQueryParameter("k")
            if (u.scheme == "http" && u.port == PORT && !k.isNullOrBlank()) {
                prefs.edit().putString("pc", "http://${u.host}:$PORT").putString("key", k).putBoolean("forceShell", false).apply()
                Toast.makeText(this, "Paired with your PC", Toast.LENGTH_SHORT).show()
                loadPc("http://${u.host}:$PORT")
                return true
            }
        }
        if (i.action == Intent.ACTION_SEND || i.action == Intent.ACTION_SEND_MULTIPLE) {
            val uris = sharedUris(i)
            if (uris.isNotEmpty()) {
                receiveFiles(uris, i.type)
                if (!::web.isInitialized || web.url == null) start(true)
                return true
            }
            val text = i.getStringExtra(Intent.EXTRA_TEXT) ?: return false
            val link = Regex("https?://\\S+").find(text)?.value ?: return false
            prefs.edit().putString("shared", link).apply()
            if (::web.isInitialized && web.url != null) deliverShared() else start(true)
            return true
        }
        return false
    }

    private fun sharedUris(i: Intent): List<Uri> {
        val out = ArrayList<Uri>()
        if (i.action == Intent.ACTION_SEND_MULTIPLE) {
            @Suppress("DEPRECATION") i.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM)?.let { out.addAll(it) }
        } else {
            @Suppress("DEPRECATION") (i.getParcelableExtra<Uri>(Intent.EXTRA_STREAM))?.let { out.add(it) }
        }
        if (out.isEmpty()) i.clipData?.let { c -> for (n in 0 until c.itemCount) c.getItemAt(n).uri?.let { out.add(it) } }
        return out
    }

    private fun receiveFiles(uris: List<Uri>, type: String?) {
        Toast.makeText(this, if (uris.size == 1) "Receiving the file…" else "Receiving ${uris.size} files…", Toast.LENGTH_SHORT).show()
        io.execute {
            val files = JSONArray()
            var err: String? = null
            for (u in uris) {
                try {
                    val (f, name, mime) = Files.importUri(u, type?.takeIf { !it.endsWith("/*") })
                    files.put(JSONObject().put("path", f.absolutePath).put("name", name).put("mime", mime).put("size", f.length()))
                } catch (e: Exception) { err = e.message }
            }
            val ev = JSONObject().put("job", "share").put("type", if (files.length() > 0) "files" else "error").put("files", files)
            if (err != null) ev.put("message", err)
            runOnUiThread {
                synchronized(sharedQueue) { sharedQueue.add(ev) }
                if (pageReady) flushShared()
            }
        }
    }

    private fun flushShared() {
        val list = synchronized(sharedQueue) { ArrayList(sharedQueue).also { sharedQueue.clear() } }
        list.forEach { Hub.emitWhenReady(it) }
    }

    private fun start(fresh: Boolean) {
        if (!fresh) return
        if (prefs.getBoolean("forceShell", false) || pcBase() == null) { loadShell(); return }
        web.loadDataWithBaseURL(null, waitingPage(), "text/html", "utf-8", null)
        lastCheck = System.currentTimeMillis()
        val first = early
        io.execute {
            // One short look. No answer: the app opens now, and pcRetry looks for the PC behind it.
            val base = pcBase()?.takeIf { first?.get() ?: alive(it, 900) }
            runOnUiThread { if (base != null) loadPc(base) else loadShell() }
        }
    }

    /** The page failed (PC restarting, phone asleep, no network): use the PC if it answers,
     *  else the bundled app. Without a bundled app, retry every 8 s until the cloud app answers. */
    private fun recover() {
        ui.removeCallbacksAndMessages(null)
        if (hasShell && pcBase() == null) { failed = false; loadShell(); return }
        web.loadDataWithBaseURL(null, waitingPage(), "text/html", "utf-8", null)
        io.execute {
            var base = findPc()
            // just woke up: Wi-Fi may need a few seconds; give the PC 6 s before the bundled app
            val saved = pcBase()
            if (base == null && saved != null) {
                for (t in 1..3) { Thread.sleep(2000); if (alive(saved, 1500)) { base = saved; break } }
            }
            val cloud = base == null && !hasShell && reachable(CLOUD)
            runOnUiThread {
                when {
                    base != null -> { failed = false; loadPc(base) }
                    hasShell -> { failed = false; loadShell() }
                    cloud -> { failed = false; loadCloud() }
                    else -> ui.postDelayed({ if (failed) recover() }, 8000)
                }
            }
        }
    }

    /** Switch to the PC if it answers, but never in the middle of work on the phone
     *  (a phone job or a recording): then try again later. */
    private fun tryReturnToPc(full: Boolean) {
        if (onPc || failed || pcBase() == null || prefs.getBoolean("forceShell", false)) return
        io.execute {
            val saved = pcBase()
            val base = if (full) findPc() else saved?.takeIf { alive(it, 1500) }
            if (base == null) return@execute
            runOnUiThread {
                if (onPc || !resumed) return@runOnUiThread
                web.evaluateJavascript("((window.psBusy && window.psBusy()) || (window.psHold && window.psHold())) ? 1 : 0") { v ->
                    if (v?.trim('"') != "1" && !onPc) { ui.removeCallbacks(pcRetry); loadPc(base) }
                }
            }
        }
    }

    /** Wi-Fi came back (screen woke, phone came home): look for the PC at once. */
    private fun watchNetwork() {
        if (netCb != null) return
        val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
        val cb = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                ui.postDelayed({ if (resumed && !onPc && !failed) tryReturnToPc(full = false) }, 1500)
            }
        }
        try {
            cm.registerNetworkCallback(NetworkRequest.Builder().addTransportType(NetworkCapabilities.TRANSPORT_WIFI).build(), cb)
            netCb = cb
        } catch (_: Exception) {}
    }

    private fun loadPc(base: String) {
        onPc = true
        web.loadUrl("$base/?k=${Uri.encode(pcKey())}")
        io.execute { cloudSync(base) }
    }

    /** At home: keep the cloud key the PC gives (to wake a cloud engine when the PC is off), and
     *  bring back the lessons made on a cloud engine while away. */
    private fun cloudSync(base: String) {
        try {
            val c = URL("$base/api/engine/cloud-link").openConnection() as HttpURLConnection
            c.connectTimeout = 3000; c.readTimeout = 5000
            c.setRequestProperty("Authorization", "Bearer ${pcKey()}")
            if (c.responseCode == 200) {
                val j = org.json.JSONObject(c.inputStream.bufferedReader().readText())
                if (j.optBoolean("on")) prefs.edit().putString("cloudToken", j.optString("token")).apply()
            }
            c.disconnect()
        } catch (_: Exception) {}
        val used = prefs.getString("cloudUsed", null) ?: return
        try {
            val c = URL("$base/api/cloud/pull").openConnection() as HttpURLConnection
            c.connectTimeout = 3000; c.readTimeout = 600000
            c.requestMethod = "POST"; c.doOutput = true
            c.setRequestProperty("Authorization", "Bearer ${pcKey()}")
            c.setRequestProperty("x-ps-client", "1")
            c.setRequestProperty("Content-Type", "application/json")
            c.outputStream.use { it.write("{\"which\":\"$used\"}".toByteArray()) }
            val ok = c.responseCode == 200
            c.disconnect()
            // a cloud job may still run: keep pulling on later returns for 3 hours after the last use
            val at = prefs.getLong("cloudUsedAt", 0L)
            if (ok && System.currentTimeMillis() - at > 3 * 3600_000L) prefs.edit().remove("cloudUsed").apply()
        } catch (_: Exception) {}
    }

    /** The web app inside the APK; the cloud app only if this APK was built without it. */
    private fun loadShell() {
        onPc = false
        if (resumed && hasShell && pcBase() != null) { pcTries = 0; ui.removeCallbacks(pcRetry); ui.postDelayed(pcRetry, 3000) }
        if (hasShell) web.loadUrl(SHELL) else web.loadUrl(CLOUD)
    }

    private fun loadCloud() {
        onPc = false
        web.loadUrl(CLOUD)
    }

    /** The saved address first; if it does not answer, look on this Wi-Fi for the engine. */
    private fun findPc(): String? {
        val saved = pcBase() ?: return null
        if (alive(saved, 1500)) return saved
        val me = wifiIp() ?: return null
        val prefix = me.substringBeforeLast('.')
        val found = AtomicReference<String?>(null)
        val pool = Executors.newFixedThreadPool(48)
        for (n in 1..254) {
            val base = "http://$prefix.$n:$PORT"
            if ("$prefix.$n" == me) continue
            pool.execute { if (found.get() == null && alive(base, 800)) found.compareAndSet(null, base) }
        }
        pool.shutdown()
        pool.awaitTermination(12, java.util.concurrent.TimeUnit.SECONDS)
        pool.shutdownNow()
        found.get()?.let { prefs.edit().putString("pc", it).apply() }
        return found.get()
    }

    private fun reachable(url: String): Boolean = try {
        val c = URL(url).openConnection() as HttpURLConnection
        c.connectTimeout = 4000; c.readTimeout = 4000
        val ok = c.responseCode in 200..399
        c.disconnect(); ok
    } catch (_: Exception) { false }

    private fun alive(base: String, timeout: Int): Boolean = try {
        val c = URL("$base/api/engine/health").openConnection() as HttpURLConnection
        c.connectTimeout = timeout; c.readTimeout = timeout + 500
        c.setRequestProperty("Authorization", "Bearer ${pcKey()}")
        val ok = c.responseCode == 200 && c.inputStream.bufferedReader().readText().contains("\"ok\"")
        c.disconnect(); ok
    } catch (_: Exception) { false }

    private fun wifiIp(): String? = try {
        NetworkInterface.getNetworkInterfaces().toList()
            .filter { it.isUp && !it.isLoopback && (it.name.startsWith("wlan") || it.name.startsWith("eth")) }
            .flatMap { it.inetAddresses.toList() }
            .firstOrNull { it is Inet4Address && it.isSiteLocalAddress }?.hostAddress
    } catch (_: Exception) { null }

    private fun waitingPage() = """<!doctype html><html><head><meta name=viewport content="width=device-width,initial-scale=1">
        <style>body{margin:0;height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;
        background:#0a0807;color:#e9e1d8;font:16px system-ui,sans-serif}.r{width:46px;height:46px;border-radius:50%;
        border:4px solid #3a2f27;border-top-color:#f5b97a;animation:s 1s linear infinite;margin-bottom:18px}
        @keyframes s{to{transform:rotate(1turn)}}p{color:#9b8f84;font-size:13px}</style></head>
        <body><div class=r></div>Looking for your PC…<p>Away from home, the app opens on its own (works offline).</p></body></html>"""

    private fun deliverShared() {
        // The link stays saved until the page takes it (PSNative.takeShared), so a reload cannot lose it.
        val link = prefs.getString("shared", null) ?: return
        val js = "window.dispatchEvent(new CustomEvent('ps-shared',{detail:${JSONObject.quote(link)}}))"
        web.evaluateJavascript(js, null)
    }

    // ------------------------------------------------------------ bundled web app
    /** Serves assets/shell/ at the root of https://appassets.androidplatform.net/ (SPA fallback to index.html). */
    inner class ShellHandler : WebViewAssetLoader.PathHandler {
        override fun handle(path: String): WebResourceResponse? {
            val p = path.trimStart('/').substringBefore('?').ifEmpty { "index.html" }
            if (p.contains("..")) return null
            val stream = try { assets.open("shell/$p") } catch (_: FileNotFoundException) { null } catch (_: java.io.IOException) { null }
            if (stream != null) return WebResourceResponse(mime(p), if (isText(p)) "utf-8" else null, stream).apply { cacheHeaders(this) }
            // Unknown path: files 404, app routes get index.html.
            val last = p.substringAfterLast('/')
            if (last.contains('.')) return WebResourceResponse("text/plain", "utf-8", 404, "Not Found", null, null)
            return WebResourceResponse("text/html", "utf-8", assets.open("shell/index.html"))
        }

        private fun cacheHeaders(r: WebResourceResponse) {
            r.responseHeaders = mapOf("Cache-Control" to "no-cache", "Access-Control-Allow-Origin" to "*")
        }

        private fun isText(p: String) = mime(p).let { it.startsWith("text/") || it.contains("json") || it.contains("javascript") || it.contains("xml") }

        private fun mime(p: String): String = when (p.substringAfterLast('.', "").lowercase()) {
            "html", "htm" -> "text/html"
            "js", "mjs", "cjs" -> "text/javascript"
            "css" -> "text/css"
            "json", "map" -> "application/json"
            "webmanifest" -> "application/manifest+json"
            "wasm" -> "application/wasm"
            "svg" -> "image/svg+xml"
            "png" -> "image/png"
            "jpg", "jpeg" -> "image/jpeg"
            "webp" -> "image/webp"
            "gif" -> "image/gif"
            "ico" -> "image/x-icon"
            "woff2" -> "font/woff2"
            "woff" -> "font/woff"
            "ttf" -> "font/ttf"
            "txt" -> "text/plain"
            "zip", "whl" -> "application/zip"
            "tar" -> "application/x-tar"
            "data", "bin" -> "application/octet-stream"
            else -> Files.mime(p)
        }
    }

    // ------------------------------------------------------------ web view hooks
    /** Make browser-only features work in the app: file saves, print/PDF, outside links. */
    private val patch = """(function(){if(window.__psApp)return;window.__psApp=1;
      var click=HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click=function(){var a=this;
        if(a.download&&/^(blob:|data:)/.test(a.href)){fetch(a.href).then(function(r){return r.blob()}).then(function(b){
          var fr=new FileReader();fr.onload=function(){PSNative.saveBase64(a.download,b.type||'application/octet-stream',String(fr.result).split(',')[1]||'')};fr.readAsDataURL(b)});return}
        return click.call(a)};
      window.print=function(){PSNative.printPage(document.title||'Fahm')};
      var open=window.open;window.open=function(u,t,f){
        if(!u||u==='about:blank'){var html='';return{document:{open:function(){},write:function(s){html+=s},close:function(){PSNative.printHtml(html)}},close:function(){},focus:function(){}}}
        try{var x=new URL(u,location.href);if(x.origin!==location.origin){PSNative.openExternal(x.href);return null}}catch(e){}
        return open.call(window,u,t,f)};
    })();"""

    inner class Client : WebViewClient() {
        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
            Paper.stream(request) ?: assetLoader.shouldInterceptRequest(request.url)

        override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
            pageReady = false
            Hub.active.keys.filter { it.startsWith("hold:") }.forEach { Hub.end(it) }   // the page that asked is gone
            Hub.sink = null  // events wait until the real page has loaded
            view.evaluateJavascript(patch, null)
        }

        override fun onPageFinished(view: WebView, url: String?) {
            view.evaluateJavascript(patch, null)
            if (url != null && url.startsWith("http")) {
                pageReady = true
                Hub.sink = { js -> web.evaluateJavascript(js, null) }
                Hub.flushPending()
                deliverShared()
                flushShared()
            }
        }

        override fun shouldOverrideUrlLoading(view: WebView, req: WebResourceRequest): Boolean {
            val u = req.url
            val here = Uri.parse(view.url ?: "")
            if (u.scheme == "http" || u.scheme == "https") {
                if (u.host == here.host && u.port == here.port) return false
                if (u.port == PORT && u.getQueryParameter("k") != null) { handleIntent(Intent(Intent.ACTION_VIEW, u)); return true }
            }
            openExternal(u.toString())
            return true
        }

        override fun onReceivedError(view: WebView, req: WebResourceRequest, err: android.webkit.WebResourceError) {
            // The PC went away (or the network) while the app was open: fall back, then retry.
            if (req.isForMainFrame && req.url.host != SHELL_HOST) { failed = true; onPc = false; recover() }
        }
    }

    inner class Chrome : WebChromeClient() {
        override fun onShowFileChooser(view: WebView, cb: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
            fileCallback?.onReceiveValue(null)
            fileCallback = cb
            val pick = params.createIntent().apply {
                if (params.mode == FileChooserParams.MODE_OPEN_MULTIPLE) putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                // Android itself looks only at the first type of the list (".pdf"): give it all of them.
                val kinds = params.acceptTypes.flatMap { it.split(",") }.map { it.trim() }.filter { it.isNotEmpty() }
                    .mapNotNull { if (it.startsWith(".")) android.webkit.MimeTypeMap.getSingleton().getMimeTypeFromExtension(it.drop(1).lowercase()) else it }.distinct()
                type = kinds.singleOrNull() ?: "*/*"
                if (kinds.size > 1) putExtra(Intent.EXTRA_MIME_TYPES, kinds.toTypedArray())
            }
            return try {
                @Suppress("DEPRECATION") startActivityForResult(Intent.createChooser(pick, "Choose"), FILE_REQ); true
            } catch (_: Exception) { fileCallback = null; false }
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode == PICK_REQ) { onPicked(resultCode, data); return }
        if (requestCode != FILE_REQ) { @Suppress("DEPRECATION") super.onActivityResult(requestCode, resultCode, data); return }
        val cb = fileCallback ?: return
        fileCallback = null
        if (resultCode != RESULT_OK || data == null) { cb.onReceiveValue(null); return }
        val clip = data.clipData
        val uris = if (clip != null) Array(clip.itemCount) { clip.getItemAt(it).uri } else data.data?.let { arrayOf(it) }
        cb.onReceiveValue(uris)
    }

    private fun onPicked(resultCode: Int, data: Intent?) {
        val job = pickJob ?: return
        pickJob = null
        val uri = data?.data
        if (resultCode != RESULT_OK || uri == null) { Hub.emit(job, "error", mapOf("message" to "cancelled")); return }
        Hub.emit(job, "progress", mapOf("progress" to 0))
        io.execute {
            try {
                val (f, name, mime) = Files.importUri(uri)
                Hub.emit(job, "done", mapOf("path" to f.absolutePath, "name" to name, "size" to f.length(), "mime" to mime))
            } catch (e: Exception) { Hub.error(job, e) }
        }
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        if (requestCode != MIC_REQ) return
        val job = micJob ?: return
        micJob = null
        if (grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED) Recorder.start(job)
        else Hub.emit(job, "error", mapOf("message" to "microphone permission denied"))
    }

    // ------------------------------------------------------------ native helpers
    private fun openExternal(url: String) {
        try { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) }
        catch (_: Exception) { Toast.makeText(this, "No app can open this link", Toast.LENGTH_SHORT).show() }
    }

    /** The real name from "filename*=UTF-8''…": Android's own reader does not know it, and Arabic names got lost. */
    private fun nameIn(disposition: String?): String? =
        Regex("filename\\*\\s*=\\s*UTF-8''([^;]+)", RegexOption.IGNORE_CASE).find(disposition ?: "")?.groupValues?.get(1)
            ?.let { try { Uri.decode(it.trim().trim('"')) } catch (_: Exception) { null } }
            ?.replace(Regex("[\\\\/:*?\"<>|\\x00-\\x1f]"), "_")?.takeIf { it.isNotBlank() }

    private fun downloadUrl(url: String, name: String) {
        if (!url.startsWith("http")) return
        try {
            val req = DownloadManager.Request(Uri.parse(url))
                .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, "Fahm/$name")
                .setTitle(name)
            (getSystemService(DOWNLOAD_SERVICE) as DownloadManager).enqueue(req)
            Toast.makeText(this, "Saving to Downloads/Fahm", Toast.LENGTH_SHORT).show()
        } catch (e: Exception) {
            Toast.makeText(this, "Could not save: ${e.message}", Toast.LENGTH_LONG).show()
        }
    }

    private fun saveBytes(name: String, mime: String, bytes: ByteArray) {
        val safe = name.replace(Regex("[\\\\/:*?\"<>|]"), "_").ifBlank { "file" }
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                val v = ContentValues().apply {
                    put(MediaStore.Downloads.DISPLAY_NAME, safe)
                    put(MediaStore.Downloads.MIME_TYPE, mime)
                    put(MediaStore.Downloads.RELATIVE_PATH, "${Environment.DIRECTORY_DOWNLOADS}/Fahm")
                }
                val uri = contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v) ?: error("no space")
                contentResolver.openOutputStream(uri)!!.use { it.write(bytes) }
            } else {
                @Suppress("DEPRECATION")
                val dir = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "Fahm")
                dir.mkdirs(); File(dir, safe).writeBytes(bytes)
            }
            runOnUiThread { Toast.makeText(this, "Saved to Downloads/Fahm/$safe", Toast.LENGTH_LONG).show() }
        } catch (e: Exception) {
            runOnUiThread { Toast.makeText(this, "Could not save: ${e.message}", Toast.LENGTH_LONG).show() }
        }
    }

    private fun print(view: WebView, title: String) {
        val pm = getSystemService(PRINT_SERVICE) as PrintManager
        pm.print(title, view.createPrintDocumentAdapter(title), PrintAttributes.Builder().setMediaSize(PrintAttributes.MediaSize.ISO_A4).build())
    }

    /** Lays html out in a hidden view, then opens Android's print screen ("Save as PDF" is there). */
    private fun printHtmlAs(html: String, title: String?) {
        val v = WebView(this)
        v.settings.javaScriptEnabled = false
        v.visibility = View.GONE
        v.webViewClient = object : WebViewClient() {
            override fun onPageFinished(view: WebView, url: String?) {
                val t = title?.takeIf { it.isNotBlank() }
                    ?: Regex("<title>(.*?)</title>").find(html)?.groupValues?.get(1)?.takeIf { it.isNotBlank() }?.let { android.text.Html.fromHtml(it, 0).toString() }
                    ?: Regex("<h1>(.*?)</h1>").find(html)?.groupValues?.get(1)?.take(60) ?: "Fahm"
                print(view, t)
            }
        }
        printView = v
        v.loadDataWithBaseURL(web.url, html, "text/html", "utf-8", null)
    }

    inner class Bridge {
        @JavascriptInterface fun saveBase64(name: String, mime: String, b64: String) =
            io.execute { saveBytes(name, mime, Base64.decode(b64, Base64.DEFAULT)) }

        @JavascriptInterface fun takeShared(): String {
            val l = prefs.getString("shared", null) ?: return ""
            prefs.edit().remove("shared").apply()
            return l
        }
        @JavascriptInterface fun printPage(title: String) = runOnUiThread { print(web, title) }

        /** The تفريغ document: lay it out in a hidden view, then open Android's print screen (Save as PDF is there). */
        @JavascriptInterface fun printHtml(html: String) = runOnUiThread { printHtmlAs(html, null) }

        @JavascriptInterface fun printToPdf(html: String, name: String) = runOnUiThread { printHtmlAs(html, name) }

        @JavascriptInterface fun openExternal(url: String) = runOnUiThread { this@MainActivity.openExternal(url) }

        @JavascriptInterface fun isApp(): Boolean = true

        @JavascriptInterface fun onPc(): Boolean = onPc

        /** Forget the PC (the app then opens the bundled app until the PC's QR code is scanned again). */
        @JavascriptInterface fun unpair() = runOnUiThread {
            prefs.edit().remove("pc").remove("key").apply(); loadShell()
        }

        // ---------------------------------------------------------------- contract v2
        @JavascriptInterface fun bridgeVersion(): Int = 10

        /** Review progress and the small lesson copies: the same for the PC's page and the bundled app. */
        @JavascriptInterface fun kvGet(key: String): String = Files.kvGet(key)
        @JavascriptInterface fun kvSet(key: String, value: String): Boolean = Files.kvSet(key, value)

        /** Study notes in the app's own files, so the PC's page and the bundled app show the same ones. */
        @JavascriptInterface fun notePut(id: String, meta: String, body: String): Boolean = Files.notePut(id, meta, body)
        @JavascriptInterface fun noteList(): String = Files.noteList()
        @JavascriptInterface fun noteGet(id: String): String = Files.noteGet(id)
        @JavascriptInterface fun noteDelete(id: String): Boolean = Files.noteDelete(id)

        /** A PDF, a Word file or slides from a page, straight into Downloads/Fahm (Paper.kt). done {uri,name,mime,pages,size}. */
        @JavascriptInterface fun makeFile(job: String, html: String, name: String, kind: String) = Paper.make(this@MainActivity, job, html, name, kind)
        /** The page works for minutes (a lesson pack): the notification shows it and Android does not stop the app. */
        @JavascriptInterface fun hold(job: String, title: String) { if (job.startsWith("hold:")) Hub.begin(job, title.take(80)) }
        @JavascriptInterface fun release(job: String) { if (job.startsWith("hold:")) Hub.end(job) }
        @JavascriptInterface fun fileThere(uri: String): Boolean = Paper.exists(uri)
        /** how: "open" | "share". */
        @JavascriptInterface fun showFile(uri: String, mime: String, how: String): Boolean = Paper.show(this@MainActivity, uri, mime, how)

        /** One reminder a day at "HH:MM"; "" = off. False when notifications are not allowed. */
        @JavascriptInterface fun setReminder(at: String, title: String, text: String): Boolean = Remind.set(this@MainActivity, at, title, text)
        @JavascriptInterface fun getReminder(): String = Remind.at(this@MainActivity)

        @JavascriptInterface fun models(): String = Models.list()
        @JavascriptInterface fun downloadModel(id: String) = Models.download(id)
        @JavascriptInterface fun cancelDownload(id: String) { Hub.cancel("dl:$id") }
        @JavascriptInterface fun deleteModel(id: String) = Models.delete(id)
        @JavascriptInterface fun freeSpaceMb(): Int = Models.freeSpaceMb()

        @JavascriptInterface fun llm(job: String, system: String, prompt: String, maxTokens: Int) = Llm.run(job, system, prompt, maxTokens)
        @JavascriptInterface fun ocr(job: String, base64Image: String, lang: String) = Ocr.run(job, base64Image, lang)
        @JavascriptInterface fun stt(job: String, path: String, lang: String) = Stt.run(job, path, lang, null)
        /** Same as stt, with a chosen model ("stt-whisper-small" | "stt-whisper-base"). */
        @JavascriptInterface fun sttWithModel(job: String, path: String, lang: String, modelId: String) = Stt.run(job, path, lang, modelId)
        /** The sound of any video link. Event done {path,name,mime,title,uploader,duration,description,link,id,site}. */
        @JavascriptInterface fun grab(job: String, url: String) = Grab.run(job, url)
        /** One fatwa page of ferkous.app, for a مسألة. done {text}. No other site. */
        @JavascriptInterface fun readPage(job: String, url: String) = Grab.page(job, url)
        /** The video itself (or its sound) into Downloads/Fahm (Fetch.kt). A stopped one goes on from its part with the same key. */
        @JavascriptInterface fun fetchVideo(job: String, url: String, opts: String) = Fetch.run(job, url, opts)
        /** The videos of a playlist or channel link. done {title, entries}. */
        @JavascriptInterface fun fetchList(job: String, url: String) = Fetch.list(job, url)
        @JavascriptInterface fun fetchDrop(key: String) = Fetch.drop(key)
        @JavascriptInterface fun fileRemove(uri: String): Boolean = Paper.remove(uri)
        /** Clips, highlight videos and subtitles in the picture (Cut.kt). */
        @JavascriptInterface fun cutVideo(job: String, opts: String) = Cut.run(job, opts)
        /** Reads text aloud with the phone's voice. done = finished or stopped. */
        @JavascriptInterface fun speak(job: String, text: String, lang: String, rate: Double) = Speak.say(job, text, lang, rate.toFloat())
        @JavascriptInterface fun stopSpeak() = Speak.stop()
        @JavascriptInterface fun cancelJob(job: String) { Hub.cancel(job) }

        @JavascriptInterface fun fileOpen(name: String): String = Files.fileOpen(name)
        @JavascriptInterface fun fileAppend(handle: String, base64Chunk: String): Boolean = Files.fileAppend(handle, base64Chunk)
        @JavascriptInterface fun fileClose(handle: String): String = Files.fileClose(handle)
        @JavascriptInterface fun readFileBase64(path: String, offset: Double, length: Int): String = Files.readBase64(path, offset.toLong(), length)
        @JavascriptInterface fun fileInfo(path: String): String = Files.info(path)
        @JavascriptInterface fun deleteFile(path: String): Boolean = Files.delete(path)
        /** The file came from the internet and is in use now: it may go by itself after 3 days without use. */
        @JavascriptInterface fun fromNet(path: String): Boolean = Files.fromNet(path)

        /** What Fahm keeps on this phone, in bytes: {models, notes, media, inUse, unused, recordings, page}. */
        @JavascriptInterface fun storage(): String = Files.storage()
        /** Deletes sound that no note needs; returns the bytes freed as text. "auto" = files older than 3 days, "hand" = all, "all" = recordings too. */
        @JavascriptInterface fun cleanUnused(how: String): String = Files.cleanUnused(how == "all", how != "auto").toString()

        @JavascriptInterface fun pickMedia(job: String) = runOnUiThread {
            pickJob?.let { Hub.emit(it, "error", mapOf("message" to "cancelled")) }
            pickJob = job
            val i = Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                .setType("*/*").putExtra(Intent.EXTRA_MIME_TYPES, arrayOf("audio/*", "video/*"))
            try { @Suppress("DEPRECATION") startActivityForResult(i, PICK_REQ) }
            catch (e: Exception) { pickJob = null; Hub.error(job, e) }
        }

        @JavascriptInterface fun recordStart(job: String) = runOnUiThread {
            if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) Recorder.start(job)
            else { micJob = job; requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), MIC_REQ) }
        }

        @JavascriptInterface fun recordStop(job: String) = runOnUiThread { Recorder.stop(job) }
        /** Opens the bundled (offline) app at a path, e.g. "/?open=telegram", for this visit only. */
        @JavascriptInterface fun openOffline(path: String) = runOnUiThread {
            val p = if (path.startsWith("/")) path else "/"
            onPc = false
            if (hasShell) web.loadUrl("https://$SHELL_HOST$p") else loadShell()
        }
        /** Goes back to the PC version when the PC answers (else stays here). */
        @JavascriptInterface fun backToPc() = runOnUiThread { start(true) }
        /** True when this phone is paired with a PC (it may be off right now). */
        @JavascriptInterface fun hasPc(): Boolean = pcBase() != null
        /** The key that wakes the cloud engine (from the PC, kept on the phone). */
        @JavascriptInterface fun cloudToken(): String = prefs.getString("cloudToken", "") ?: ""
        /** The app switched to a cloud engine: pull its lessons into the PC on the next return home. */
        @JavascriptInterface fun cloudUsed(kind: String) {
            if (kind == "gpu" || kind == "sandbox") prefs.edit().putString("cloudUsed", kind).putLong("cloudUsedAt", System.currentTimeMillis()).apply()
        }
        /** Calls the paired PC's engine (only /api/telegram/... paths) with the phone token.
         *  Native, so the offline shell needs no CORS or mixed content. Event done {status, body}. */
        @JavascriptInterface fun pcRequest(job: String, method: String, path: String, body: String) {
            Hub.io.execute {
                try {
                    val base = pcBase() ?: throw IllegalStateException("This phone is not paired with a PC.")
                    if (!path.startsWith("/api/telegram/")) throw IllegalArgumentException("path not allowed")
                    val c = URL(base + path).openConnection() as HttpURLConnection
                    c.connectTimeout = 5000; c.readTimeout = 70000
                    c.requestMethod = if (method == "POST") "POST" else "GET"
                    c.setRequestProperty("Authorization", "Bearer ${pcKey()}")
                    c.setRequestProperty("x-ps-client", "1")
                    if (method == "POST") {
                        c.doOutput = true
                        c.setRequestProperty("Content-Type", "application/json")
                        c.outputStream.use { it.write(body.toByteArray()) }
                    }
                    val code = c.responseCode
                    val text = (if (code in 200..399) c.inputStream else c.errorStream)?.bufferedReader()?.readText() ?: ""
                    c.disconnect()
                    Hub.emit(job, "done", mapOf("status" to code, "body" to text))
                } catch (e: Exception) { Hub.error(job, e) }
            }
        }
    }
}

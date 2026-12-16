package com.zeddz.playlistscope

import android.annotation.SuppressLint
import android.app.Activity
import android.app.DownloadManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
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
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import java.io.File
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
 * cloud app (playlist-scope.vercel.app). The PC address and its phone key are
 * saved once: from the PC's QR code (it opens this app), or pushed over adb.
 * If the PC's address changes, the app looks for it on the Wi-Fi by itself.
 */
class MainActivity : Activity() {
    companion object {
        const val PORT = 8775
        const val CLOUD = "https://playlist-scope.vercel.app/"
        const val FILE_REQ = 41
    }

    private lateinit var web: WebView
    private val io = Executors.newCachedThreadPool()
    private var fileCallback: ValueCallback<Array<Uri>>? = null
    private var onPc = false
    private var lastCheck = 0L
    private var failed = false
    private val ui = android.os.Handler(android.os.Looper.getMainLooper())
    private var printView: WebView? = null
    private val prefs by lazy { getSharedPreferences("ps", Context.MODE_PRIVATE) }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WebView.setWebContentsDebuggingEnabled(true)
        web = WebView(this)
        web.setBackgroundColor(0xFF0A0807.toInt())
        setContentView(web)
        with(web.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            mediaPlaybackRequiresUserGesture = false
            mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
            loadWithOverviewMode = true
            useWideViewPort = true
            setSupportMultipleWindows(false)
            userAgentString = "$userAgentString PlaylistScopeApp/1.0"
        }
        CookieManager.getInstance().setAcceptCookie(true)
        web.addJavascriptInterface(Bridge(), "PSNative")
        web.webViewClient = Client()
        web.webChromeClient = Chrome()
        web.setDownloadListener { url, _, disposition, mime, _ -> downloadUrl(url, URLUtil.guessFileName(url, disposition, mime)) }

        if (!handleIntent(intent)) start(savedInstanceState == null)
        if (savedInstanceState != null) web.restoreState(savedInstanceState)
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
        // Came home? Move from the cloud app to the PC (checked at most once a minute).
        if (failed) { recover(); return }
        if (!onPc && pcBase() != null && System.currentTimeMillis() - lastCheck > 60_000) {
            lastCheck = System.currentTimeMillis()
            io.execute { findPc()?.let { base -> runOnUiThread { if (!onPc) loadPc(base) } } }
        }
    }

    override fun onPause() {
        web.onPause()
        super.onPause()
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (web.canGoBack()) web.goBack() else {
            // Close the open window of the app (video, settings…) first, like the Esc key.
            web.evaluateJavascript("(function(){var m=document.querySelector('[role=dialog],.modal-backdrop,.modal');if(!m)return false;document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));return true})()") { closed ->
                if (closed != "true") @Suppress("DEPRECATION") super.onBackPressed()
            }
        }
    }

    // ------------------------------------------------------------ where to load
    private fun pcBase(): String? = prefs.getString("pc", null)
    private fun pcKey(): String = prefs.getString("key", "") ?: ""

    /** PC link from the QR code or adb: http://192.168.1.5:8775/?k=KEY. Shared text: a link to open in the app. */
    private fun handleIntent(i: Intent?): Boolean {
        if (i == null) return false
        if (i.action == Intent.ACTION_VIEW) {
            val u = i.data ?: return false
            val k = u.getQueryParameter("k")
            if (u.scheme == "http" && u.port == PORT && !k.isNullOrBlank()) {
                prefs.edit().putString("pc", "http://${u.host}:$PORT").putString("key", k).apply()
                Toast.makeText(this, "Paired with your PC", Toast.LENGTH_SHORT).show()
                loadPc("http://${u.host}:$PORT")
                return true
            }
        }
        if (i.action == Intent.ACTION_SEND) {
            val text = i.getStringExtra(Intent.EXTRA_TEXT) ?: return false
            val link = Regex("https?://\\S+").find(text)?.value ?: return false
            prefs.edit().putString("shared", link).apply()
            if (::web.isInitialized && web.url != null) deliverShared() else start(true)
            return true
        }
        return false
    }

    private fun start(fresh: Boolean) {
        if (!fresh) return
        if (pcBase() == null) { loadCloud(); return }
        web.loadDataWithBaseURL(null, waitingPage(), "text/html", "utf-8", null)
        lastCheck = System.currentTimeMillis()
        io.execute {
            val base = findPc()
            runOnUiThread { if (base != null) loadPc(base) else loadCloud() }
        }
    }

    /** The page failed (PC restarting, phone asleep, no network): show the waiting
     *  page and try again every 8 s until the PC or the cloud app answers. */
    private fun recover() {
        ui.removeCallbacksAndMessages(null)
        web.loadDataWithBaseURL(null, waitingPage(), "text/html", "utf-8", null)
        io.execute {
            val base = findPc()
            val cloud = base == null && reachable(CLOUD)
            runOnUiThread {
                when {
                    base != null -> { failed = false; loadPc(base) }
                    cloud -> { failed = false; loadCloud() }
                    else -> ui.postDelayed({ if (failed) recover() }, 8000)
                }
            }
        }
    }

    private fun loadPc(base: String) {
        onPc = true
        web.loadUrl("$base/?k=${Uri.encode(pcKey())}")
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
        <body><div class=r></div>Looking for your PC…<p>Away from home, the cloud app opens.</p></body></html>"""

    private fun deliverShared() {
        val link = prefs.getString("shared", null) ?: return
        prefs.edit().remove("shared").apply()
        val js = "window.dispatchEvent(new CustomEvent('ps-shared',{detail:${org.json.JSONObject.quote(link)}}))"
        web.evaluateJavascript(js, null)
    }

    // ------------------------------------------------------------ web view hooks
    /** Make browser-only features work in the app: file saves, print/PDF, outside links. */
    private val patch = """(function(){if(window.__psApp)return;window.__psApp=1;
      var click=HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click=function(){var a=this;
        if(a.download&&/^(blob:|data:)/.test(a.href)){fetch(a.href).then(function(r){return r.blob()}).then(function(b){
          var fr=new FileReader();fr.onload=function(){PSNative.saveBase64(a.download,b.type||'application/octet-stream',String(fr.result).split(',')[1]||'')};fr.readAsDataURL(b)});return}
        return click.call(a)};
      window.print=function(){PSNative.printPage(document.title||'Playlist Scope')};
      var open=window.open;window.open=function(u,t,f){
        if(!u||u==='about:blank'){var html='';return{document:{open:function(){},write:function(s){html+=s},close:function(){PSNative.printHtml(html)}},close:function(){},focus:function(){}}}
        try{var x=new URL(u,location.href);if(x.origin!==location.origin){PSNative.openExternal(x.href);return null}}catch(e){}
        return open.call(window,u,t,f)};
    })();"""

    inner class Client : WebViewClient() {
        override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
            view.evaluateJavascript(patch, null)
        }

        override fun onPageFinished(view: WebView, url: String?) {
            view.evaluateJavascript(patch, null)
            if (url != null && url.startsWith("http")) deliverShared()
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
            // The PC went away (or the network) while the app was open: wait, then retry.
            if (req.isForMainFrame) { failed = true; onPc = false; recover() }
        }
    }

    inner class Chrome : WebChromeClient() {
        override fun onShowFileChooser(view: WebView, cb: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
            fileCallback?.onReceiveValue(null)
            fileCallback = cb
            val pick = params.createIntent().apply {
                if (params.mode == FileChooserParams.MODE_OPEN_MULTIPLE) putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
            }
            return try {
                @Suppress("DEPRECATION") startActivityForResult(Intent.createChooser(pick, "Choose"), FILE_REQ); true
            } catch (_: Exception) { fileCallback = null; false }
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode != FILE_REQ) { @Suppress("DEPRECATION") super.onActivityResult(requestCode, resultCode, data); return }
        val cb = fileCallback ?: return
        fileCallback = null
        if (resultCode != RESULT_OK || data == null) { cb.onReceiveValue(null); return }
        val clip = data.clipData
        val uris = if (clip != null) Array(clip.itemCount) { clip.getItemAt(it).uri } else data.data?.let { arrayOf(it) }
        cb.onReceiveValue(uris)
    }

    // ------------------------------------------------------------ native helpers
    private fun openExternal(url: String) {
        try { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) }
        catch (_: Exception) { Toast.makeText(this, "No app can open this link", Toast.LENGTH_SHORT).show() }
    }

    private fun downloadUrl(url: String, name: String) {
        if (!url.startsWith("http")) return
        try {
            val req = DownloadManager.Request(Uri.parse(url))
                .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, "Playlist Scope/$name")
                .setTitle(name)
            (getSystemService(DOWNLOAD_SERVICE) as DownloadManager).enqueue(req)
            Toast.makeText(this, "Saving to Downloads/Playlist Scope", Toast.LENGTH_SHORT).show()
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
                    put(MediaStore.Downloads.RELATIVE_PATH, "${Environment.DIRECTORY_DOWNLOADS}/Playlist Scope")
                }
                val uri = contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v) ?: error("no space")
                contentResolver.openOutputStream(uri)!!.use { it.write(bytes) }
            } else {
                @Suppress("DEPRECATION")
                val dir = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "Playlist Scope")
                dir.mkdirs(); File(dir, safe).writeBytes(bytes)
            }
            runOnUiThread { Toast.makeText(this, "Saved to Downloads/Playlist Scope/$safe", Toast.LENGTH_LONG).show() }
        } catch (e: Exception) {
            runOnUiThread { Toast.makeText(this, "Could not save: ${e.message}", Toast.LENGTH_LONG).show() }
        }
    }

    private fun print(view: WebView, title: String) {
        val pm = getSystemService(PRINT_SERVICE) as PrintManager
        pm.print(title, view.createPrintDocumentAdapter(title), PrintAttributes.Builder().setMediaSize(PrintAttributes.MediaSize.ISO_A4).build())
    }

    inner class Bridge {
        @JavascriptInterface fun saveBase64(name: String, mime: String, b64: String) =
            io.execute { saveBytes(name, mime, Base64.decode(b64, Base64.DEFAULT)) }

        @JavascriptInterface fun printPage(title: String) = runOnUiThread { print(web, title) }

        /** The تفريغ document: lay it out in a hidden view, then open Android's print screen (Save as PDF is there). */
        @JavascriptInterface fun printHtml(html: String) = runOnUiThread {
            val v = WebView(this@MainActivity)
            v.settings.javaScriptEnabled = false
            v.visibility = View.GONE
            v.webViewClient = object : WebViewClient() {
                override fun onPageFinished(view: WebView, url: String?) {
                    val t = Regex("<h1>(.*?)</h1>").find(html)?.groupValues?.get(1)?.take(60) ?: "Playlist Scope"
                    print(view, t)
                }
            }
            printView = v
            v.loadDataWithBaseURL(web.url, html, "text/html", "utf-8", null)
        }

        @JavascriptInterface fun openExternal(url: String) = runOnUiThread { this@MainActivity.openExternal(url) }

        @JavascriptInterface fun isApp(): Boolean = true

        @JavascriptInterface fun onPc(): Boolean = onPc

        /** Forget the PC (the app then opens the cloud app until the PC's QR code is scanned again). */
        @JavascriptInterface fun unpair() = runOnUiThread {
            prefs.edit().remove("pc").remove("key").apply(); loadCloud()
        }
    }
}

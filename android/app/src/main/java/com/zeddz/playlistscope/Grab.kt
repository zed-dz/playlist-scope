package com.zeddz.playlistscope

import android.util.Log
import com.yausername.youtubedl_android.YoutubeDL
import com.yausername.youtubedl_android.YoutubeDLRequest
import org.json.JSONObject
import java.io.File

/**
 * Gets the sound of a video link (YouTube, TikTok, Instagram, Facebook, X… every site yt-dlp reads)
 * with the phone's own internet. No PC and no cloud. The file goes to the media folder.
 */
object Grab {
    private const val TAG = "PSGrab"
    private const val DAY = 86_400_000L
    private val lock = Any()
    private var ready = false
    private const val READER = "fahm/yt_dlp_plugins/extractor/fahm_open.py"
    internal val readers get() = File(Hub.app.filesDir, "ytdlp")

    private fun prefs() = Hub.app.getSharedPreferences("grab", 0)

    internal fun start() = synchronized(lock) {
        if (!ready) {
            YoutubeDL.getInstance().init(Hub.app)
            // our own readers for Vimeo, Reddit, Threads and Snapchat (the same file as the PC: engine/ytdlp)
            File(readers, "$READER").apply { parentFile!!.mkdirs() }.outputStream().use { o -> Hub.app.assets.open("ytdlp/$READER").use { it.copyTo(o) } }
            ready = true
        }
    }

    /** Sites change often: a new yt-dlp every 3 days, or at once after a failure (at most once an hour). */
    internal fun update(maxAge: Long): Boolean = synchronized(lock) {
        if (System.currentTimeMillis() - prefs().getLong("updated", 0) < maxAge) return false
        try {
            // the updater looks its helpers up through the thread; a pool thread has no loader of its own
            Thread.currentThread().contextClassLoader = Hub.app.classLoader
            YoutubeDL.getInstance().updateYoutubeDL(Hub.app, YoutubeDL.UpdateChannel.STABLE)
            prefs().edit().putLong("updated", System.currentTimeMillis()).apply()
            true
        } catch (e: Throwable) { Log.w(TAG, "yt-dlp update failed", e); false }
    }

    fun run(job: String, url: String) {
        if (!Regex("^https?://\\S+$").matches(url)) { Hub.emit(job, "error", mapOf("message" to "not a link")); return }
        val task = Hub.begin(job, "Getting the sound of a video")
        task.onCancel = { YoutubeDL.getInstance().destroyProcessById(job) }
        Hub.io.execute {
            val dir = File(Hub.app.cacheDir, "grab/${job.replace(Regex("[^A-Za-z0-9]"), "")}")
            try {
                Hub.update(job, "Reading the link…")
                start()
                update(3 * DAY)
                val out = try { withPage(url) { fetch(job, url, dir) } } catch (e: Throwable) {
                    if (task.cancelled || !update(DAY / 24)) throw e
                    withPage(url) { fetch(job, url, dir) }
                }
                if (task.cancelled) return@execute
                val info = JSONObject(out.lineSequence().map { it.trim() }.lastOrNull { it.startsWith("{") } ?: error("age limit"))
                if (info.optString("acodec") == "none" && info.optString("vcodec") != "none") error("no sound")
                val got = File(info.getString("filepath"))
                val f = Files.newFile(got.name)
                got.copyTo(f, overwrite = true)
                Files.markNet(f, true)
                fun s(k: String) = if (info.isNull(k)) "" else info.optString(k)
                val yt = s("extractor_key").startsWith("Youtube", true)
                val id = if (yt) s("id") else "vid-" + "${s("extractor_key")}-${s("id")}".lowercase().replace(Regex("[^a-z0-9_-]+"), "_").take(90)
                val title = if (yt) s("title") else niceTitle(s("title"), s("description"), s("extractor_key"), s("uploader"))
                Hub.emit(job, "done", mapOf("path" to f.path, "name" to f.name, "mime" to Files.mime(f.name), "size" to f.length(),
                    "id" to id, "site" to s("extractor_key").lowercase(), "title" to title, "uploader" to s("uploader").ifBlank { s("channel") },
                    "duration" to info.optDouble("duration", 0.0).let { if (it.isNaN()) 0.0 else it }, "description" to s("description").take(4000),
                    "link" to s("webpage_url").ifBlank { url }))
            } catch (e: Throwable) {
                Log.e(TAG, "grab failed", e)
                if (!task.cancelled) Hub.emit(job, "error", mapOf("message" to why(e)))
            } finally {
                dir.deleteRecursively()
                Hub.end(job)
            }
        }
    }

    internal fun why(e: Throwable) = ((e.message ?: "").lines().lastOrNull { it.contains("ERROR") } ?: e.message ?: e.javaClass.simpleName).take(400)

    /** Same rules as nice_title in engine/media.py: skip "Video by…", "12 reactions | …" and hashtags only. */
    internal fun niceTitle(title: String, desc: String, site: String, who: String): String {
        fun words(x: String): String {
            val t = x.trim().replace(Regex("^[\\d.,]+[KMkm]?\\s+(reactions|views|likes|comments)\\b.{0,40}?\\|\\s*"), "")
            return if (Regex("[\\p{L}\\p{N}]{2}").containsMatchIn(t.replace(Regex("#\\S+"), ""))) t else ""
        }
        val named = Regex("^((Video|Reel|Post) by |TikTok video)", RegexOption.IGNORE_CASE).containsMatchIn(title)
        if (!named && words(title).isNotEmpty()) return words(title)
        val first = desc.lineSequence().map { words(it) }.firstOrNull { it.length >= 8 }?.take(100)
        return first ?: listOf(site, who).filter { it.isNotBlank() }.joinToString(" · ")
    }

    private val pages get() = File(readers, "pages")
    private val WANT = Regex("FAHM_PAGE (https://(?:player\\.vimeo|embed\\.reddit|www\\.snapchat|www\\.threads)\\.(?:com|net)/\\S*)")

    /** Some sites refuse the Python inside the app: then Android's own web client reads the public page for it. */
    internal fun withPage(url: String, read: () -> String): String {
        // two downloads can run side by side: each one takes away only the page it wrote (and what a crash left)
        pages.mkdirs(); pages.listFiles()?.forEach { if (System.currentTimeMillis() - it.lastModified() > DAY / 24) it.delete() }
        var mine: File? = null
        return try { read() } catch (e: Throwable) {
            val want = WANT.find(e.message ?: "")?.groupValues?.get(1) ?: throw e
            val c = java.net.URL(want).openConnection() as java.net.HttpURLConnection
            c.connectTimeout = 20_000; c.readTimeout = 30_000
            c.setRequestProperty("User-Agent", android.webkit.WebSettings.getDefaultUserAgent(Hub.app))
            c.setRequestProperty("Accept", "text/html,application/xhtml+xml")
            c.setRequestProperty("Sec-Fetch-Mode", "navigate")
            if (c.responseCode != 200) error("The site did not give the page (${c.responseCode}); it wants a login")
            val name = java.security.MessageDigest.getInstance("SHA-1").digest(want.toByteArray()).joinToString("") { "%02x".format(it) }
            mine = File(pages, name)
            c.inputStream.use { i -> mine!!.outputStream().use { i.copyTo(it) } }
            read()
        } finally { mine?.delete() }
    }

    private val FATWA = Regex("^https://ferkous\\.app/home/index\\.php\\?q=fatwa-[A-Za-z0-9_-]{1,40}$")

    /** A public fatwa page of Sheikh Ferkous's site, read once for the student who asks. */
    fun page(job: String, url: String) {
        if (!FATWA.matches(url)) { Hub.emit(job, "error", mapOf("message" to "not a fatwa page")); return }
        Hub.io.execute {
            try {
                val c = java.net.URL(url).openConnection() as java.net.HttpURLConnection
                c.connectTimeout = 15_000; c.readTimeout = 30_000
                c.setRequestProperty("User-Agent", "Fahm-study-app/1.0")
                if (c.responseCode != 200) error("HTTP ${c.responseCode}")
                Hub.emit(job, "done", mapOf("text" to c.inputStream.use { it.readBytes().toString(Charsets.UTF_8) }.take(1_500_000)))
            } catch (e: Throwable) { Hub.emit(job, "error", mapOf("message" to why(e))) }
        }
    }

    private fun fetch(job: String, url: String, dir: File): String {
        dir.deleteRecursively(); dir.mkdirs()
        val r = YoutubeDLRequest(url)
            // TikTok's "audio" file is only the music behind the clip, so it is the last choice.
            // One file, sound first; a small video when the site has no separate sound.
            .addOption("-f", "ba[ext=m4a][format_id!=audio]/ba[format_id!=audio]/b[height<=480]/w/b/ba")
            .addOption("--plugin-dirs", readers.path)
            .addOption("--no-playlist").addOption("--playlist-items", "1")
            .addOption("--age-limit", "17").addOption("--no-mtime").addOption("--no-warnings")
            .addOption("--socket-timeout", "30").addOption("--retries", "5")
            .addOption("-o", File(dir, "%(id).60B.%(ext)s").path)
            .addOption("--progress").addOption("--newline")
            .addOption("--print", "after_move:%(.{id,title,uploader,channel,duration,description,webpage_url,filepath,extractor_key,acodec,vcodec})j")
            // The library always names an ffmpeg that this app does not carry; yt-dlp then believes it and stops.
            // These words come after the library's own, so the last one wins: no ffmpeg.
            .addCommands(listOf("--ffmpeg-location", ""))
        var last = 0L
        val res = YoutubeDL.getInstance().execute(r, job) { p, _, _ ->
            val now = System.currentTimeMillis()
            if (p > 0 && now - last > 400) {
                last = now
                val f = (p / 100f).coerceIn(0f, 1f)
                Hub.update(job, "${(f * 100).toInt()}%", f)
                Hub.emit(job, "progress", mapOf("progress" to f))
            }
        }
        return res.out
    }
}

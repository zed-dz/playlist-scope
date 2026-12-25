package com.zeddz.playlistscope

import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMuxer
import android.util.Log
import com.yausername.youtubedl_android.YoutubeDL
import com.yausername.youtubedl_android.YoutubeDLRequest
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.nio.ByteBuffer

/**
 * Downloads a video or its sound into Downloads/Fahm with the phone's own internet: no PC, no cloud, no ffmpeg.
 * Picture and sound that come as two files are joined by Android itself. A stopped download keeps its part,
 * so the same key goes on from there.
 */
object Fetch {
    private const val TAG = "PSFetch"
    private const val DAY = 86_400_000L
    private fun dirOf(key: String) = File(Hub.app.filesDir, "dl/${key.replace(Regex("[^A-Za-z0-9_-]"), "").take(60).ifBlank { "x" }}")

    /** Throws the kept part away. */
    fun drop(key: String) { Hub.io.execute { val d = dirOf(key); if (free(d.path)) d.deleteRecursively() } }

    /** folder -> the job that writes in it. Two jobs never write in one folder. */
    private val writing = java.util.concurrent.ConcurrentHashMap<String, String>()
    private fun free(dir: String): Boolean { repeat(300) { if (writing[dir] == null) return true; Thread.sleep(200) }; return false }
    /** The older job of this folder ends (its page is gone, or you pressed Pause), then the new one goes on from its part. */
    private fun take(dir: String, job: String, task: Hub.Task) {
        repeat(300) {
            val other = writing.putIfAbsent(dir, job) ?: return
            if (task.cancelled) return
            Hub.cancel(other); Thread.sleep(200)
        }
        error("This download is still running.")
    }
    /** Stop can come in the moment before the reader starts, so it is asked again until the job has ended. */
    private fun stopper(job: String, task: Hub.Task) = { Hub.io.execute { while (Hub.active[job] === task) { YoutubeDL.getInstance().destroyProcessById(job); Thread.sleep(300) } } }

    private fun picture(q: String): String {
        if (q == "best") return "bv[height>1080][vcodec~='^vp0?9'][ext=webm]/bv[vcodec^=avc][ext=mp4]/b/bv*,ba[ext=m4a],ba[ext=webm]"
        val h = q.toIntOrNull() ?: 1080
        if (h > 1080) return "bv[height>1080][height<=$h][vcodec~='^vp0?9'][ext=webm]/bv[vcodec^=avc][ext=mp4]/b/bv*,ba[ext=m4a],ba[ext=webm]"
        return "bv[vcodec^=avc][ext=mp4][height<=$h]/b[ext=mp4][height<=$h]/b[height<=$h]/bv*[height<=$h]/b[ext=mp4]/b/bv*,ba[ext=m4a]/ba"
    }

    private fun base(url: String) = YoutubeDLRequest(url)
        .addOption("--plugin-dirs", Grab.readers.path).addOption("--no-warnings").addOption("--socket-timeout", "30").addOption("--retries", "5")

    /** opts {key, kind: "video"|"audio", quality: "best"|"2160"…"360", subs}. done {files:[{uri,name,mime,size}], id, title, uploader, duration, link}. */
    fun run(job: String, url: String, opts: String) {
        if (!Regex("^https?://\\S+$").matches(url)) { Hub.emit(job, "error", mapOf("message" to "not a link")); return }
        val o = JSONObject(opts); val dir = dirOf(o.optString("key"))
        val task = Hub.begin(job, "Downloading a video")
        task.onCancel = stopper(job, task)
        Hub.io.execute {
            try {
                Hub.update(job, "Reading the link…")
                take(dir.path, job, task)
                Grab.start(); Grab.update(3 * DAY)
                dir.mkdirs()
                val get = { if (task.cancelled) error("cancelled"); Grab.withPage(url) { media(job, url, dir, o) } }
                val out = try { get() } catch (e: Throwable) { if (task.cancelled || !Grab.update(DAY / 24)) throw e; get() }
                if (task.cancelled) return@execute
                val all = out.lineSequence().map { it.trim() }.filter { it.startsWith("{") }.map { JSONObject(it) }.toList()
                val info = all.firstOrNull() ?: error("age limit")
                fun s(k: String) = if (info.isNull(k)) "" else info.optString(k)
                val yt = s("extractor_key").startsWith("Youtube", true)
                val title = (if (yt) s("title") else Grab.niceTitle(s("title"), s("description"), s("extractor_key"), s("uploader"))).ifBlank { s("id") }
                Hub.emit(job, "progress", mapOf("step" to "save", "progress" to 1f, "title" to title))
                val files = JSONArray()
                fun keep(f: File, ext: String) {
                    val name = "${Files.safeName(title).take(110).trim()}.$ext"; val mime = if (ext == "m4a") "audio/mp4" else Files.mime(name)
                    val size = f.length(); val (uri, real) = Paper.saveNew(f, name, mime)
                    files.put(JSONObject().put("uri", uri).put("name", real).put("mime", mime).put("size", size))
                    f.delete()
                }
                val made = if (o.optString("kind") == "audio") sound(all, dir) else film(all, dir)
                if (task.cancelled) return@execute
                keep(made.first, made.second)
                if (o.optBoolean("subs")) try { subs(job, url, dir).forEach { keep(it, it.name.substringAfter('.')) } } catch (e: Throwable) { Log.w(TAG, "no subtitles", e) }
                dir.deleteRecursively()
                Hub.emit(job, "done", mapOf("files" to files, "id" to if (yt) s("id") else "vid-" + "${s("extractor_key")}-${s("id")}".lowercase().replace(Regex("[^a-z0-9_-]+"), "_").take(90),
                    "title" to title, "uploader" to s("uploader").ifBlank { s("channel") }, "duration" to info.optDouble("duration", 0.0).let { if (it.isNaN()) 0.0 else it }, "link" to s("webpage_url").ifBlank { url }))
            } catch (e: Throwable) {
                Log.e(TAG, "download failed", e)
                if (!task.cancelled) Hub.emit(job, "error", mapOf("message" to Grab.why(e)))
            } finally { writing.remove(dir.path, job); Hub.end(job) }
        }
    }

    private val SIZE = Regex("of\\s+~?\\s*([\\d.]+)(K|M|G)iB"); private val SPEED = Regex("at\\s+([\\d.]+)(K|M|G)iB/s")
    private fun bytes(m: MatchResult?): Double = if (m == null) 0.0 else (m.groupValues[1].toDoubleOrNull() ?: 0.0) * when (m.groupValues[2]) { "K" -> 1024.0; "M" -> 1048576.0; else -> 1073741824.0 }

    private fun media(job: String, url: String, dir: File, o: JSONObject): String {
        val audio = o.optString("kind") == "audio"
        val r = base(url)
            .addOption("-f", if (audio) "ba[ext=m4a][format_id!=audio]/ba[format_id!=audio]/b[height<=480]/w/b/ba" else picture(o.optString("quality", "1080")))
            .addOption("--no-playlist").addOption("--playlist-items", "1").addOption("--age-limit", "17").addOption("--no-mtime")
            .addOption("-o", File(dir, "%(id).60B.%(format_id)s.%(ext)s").path)
            .addOption("--progress").addOption("--newline")
            .addOption("--print", "after_move:%(.{id,title,uploader,channel,duration,description,webpage_url,filepath,extractor_key,acodec,vcodec,ext})j")
            .addCommands(listOf("--ffmpeg-location", ""))          // see Grab: this app carries no ffmpeg
        var last = 0L; var part = 0
        return YoutubeDL.getInstance().execute(r, job) { p, eta, line ->
            if (line.startsWith("[download] Destination")) part++
            val now = System.currentTimeMillis()
            if (p > 0 && now - last > 400) {
                last = now
                val f = (p / 100f).coerceIn(0f, 1f)
                Hub.update(job, "${(f * 100).toInt()}%", f)
                Hub.emit(job, "progress", mapOf("step" to if (part > 1) "sound" else "get", "progress" to f, "eta" to eta, "total" to bytes(SIZE.find(line)), "speed" to bytes(SPEED.find(line))))
            }
        }.out
    }

    private fun subs(job: String, url: String, dir: File): List<File> {
        val r = base(url).addOption("--skip-download").addOption("--write-subs").addOption("--sub-langs", "ar,en,fr,ar-orig,en-orig,fr-orig")
            .addOption("--sub-format", "srt/vtt/best").addOption("--no-playlist").addOption("--playlist-items", "1").addOption("-o", File(dir, "s.%(ext)s").path)
        YoutubeDL.getInstance().execute(r, "$job-s", null)
        return dir.listFiles { f -> f.name.startsWith("s.") }?.toList() ?: emptyList()
    }

    /** A playlist or a channel: its videos. done {title, entries:[{url,title,duration}]}. */
    fun list(job: String, url: String) {
        if (!Regex("^https?://\\S+$").matches(url)) { Hub.emit(job, "error", mapOf("message" to "not a link")); return }
        val task = Hub.begin(job, "Reading a playlist")
        task.onCancel = stopper(job, task)
        Hub.io.execute {
            try {
                Grab.start(); Grab.update(3 * DAY)
                if (task.cancelled) return@execute
                val r = base(url).addOption("--flat-playlist").addOption("--print", "%(.{id,url,webpage_url,title,duration,playlist_title})j")
                val rows = YoutubeDL.getInstance().execute(r, job, null).out.lineSequence().map { it.trim() }.filter { it.startsWith("{") }.map { JSONObject(it) }.toList()
                fun JSONObject.s(k: String) = if (isNull(k)) "" else optString(k)
                val entries = JSONArray()
                rows.forEach { e -> val u = e.s("url").ifBlank { e.s("webpage_url") }; if (u.startsWith("http")) entries.put(JSONObject().put("url", u).put("title", e.s("title")).put("duration", if (e.isNull("duration")) 0 else e.optDouble("duration", 0.0))) }
                Hub.emit(job, "done", mapOf("title" to (rows.firstOrNull()?.s("playlist_title") ?: ""), "entries" to entries))
            } catch (e: Throwable) { if (!task.cancelled) Hub.emit(job, "error", mapOf("message" to Grab.why(e))) } finally { Hub.end(job) }
        }
    }

    // ------------------------------------------------------------ joining, without ffmpeg
    private fun fileOf(i: JSONObject) = File(i.getString("filepath"))
    private fun has(i: JSONObject, k: String) = i.optString(k, "none") != "none"

    /** One file with picture and sound. -> file, extension */
    private fun film(all: List<JSONObject>, dir: File): Pair<File, String> {
        val v = all.firstOrNull { has(it, "vcodec") } ?: all.first(); val vf = fileOf(v)
        val ts = vf.inputStream().use { it.read() } == 0x47                       // a stream file with an mp4 name: written again as a real mp4
        if (has(v, "acodec") && !ts) return vf to vf.extension.ifBlank { "mp4" }
        val web = v.optString("ext") == "webm"
        val a = all.filter { it !== v && fileOf(it).exists() }.let { l -> l.firstOrNull { (it.optString("ext") == "webm") == web } ?: l.firstOrNull() }
        if (a == null && !ts) return vf to vf.extension                            // a silent video
        val out = File(dir, "joined.${if (web) "webm" else "mp4"}")
        try { join(vf, if (a == null) vf else fileOf(a), out, web) } catch (e: Throwable) {
            Log.e(TAG, "join failed", e); error("The phone could not join the picture and the sound of this video. Choose another quality.")
        }
        return out to out.extension
    }

    /** Only the sound. A video that came whole gives its sound track. */
    private fun sound(all: List<JSONObject>, dir: File): Pair<File, String> {
        val i = all.first(); val f = fileOf(i)
        if (!has(i, "vcodec")) return f to when (f.extension) { "webm" -> "weba"; "mp4" -> "m4a"; else -> f.extension }
        if (!has(i, "acodec")) error("no sound")
        val out = File(dir, "sound.m4a")
        return try { join(null, f, out, false); out to "m4a" } catch (e: Throwable) { Log.w(TAG, "sound track kept as video", e); f to f.extension }
    }

    private class Track(val ex: MediaExtractor, val format: MediaFormat) { var to = -1 }
    private fun open(f: File, kind: String): Track? {
        val ex = MediaExtractor(); ex.setDataSource(f.path)
        for (i in 0 until ex.trackCount) { val m = ex.getTrackFormat(i); if (m.getString(MediaFormat.KEY_MIME)?.startsWith(kind) == true) { ex.selectTrack(i); return Track(ex, m) } }
        ex.release(); return null
    }

    private fun join(video: File?, audio: File, out: File, web: Boolean) {
        out.delete()
        val tracks = listOfNotNull(video?.let { open(it, "video/") ?: error("no picture") }, open(audio, "audio/"))
        check(tracks.isNotEmpty()) { "no sound" }
        val mux = MediaMuxer(out.path, if (web) MediaMuxer.OutputFormat.MUXER_OUTPUT_WEBM else MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
        var ok = false
        try {
            var room = 2 shl 20
            for (t in tracks) {
                t.to = mux.addTrack(t.format)
                if (t.format.containsKey(MediaFormat.KEY_MAX_INPUT_SIZE)) room = maxOf(room, t.format.getInteger(MediaFormat.KEY_MAX_INPUT_SIZE))
                if (t.format.containsKey(MediaFormat.KEY_ROTATION)) mux.setOrientationHint(t.format.getInteger(MediaFormat.KEY_ROTATION))
            }
            mux.start()
            val buf = ByteBuffer.allocateDirect(minOf(room, 24 shl 20)); val info = MediaCodec.BufferInfo()
            val live = tracks.toMutableList()
            while (live.isNotEmpty()) {
                val t = live.minByOrNull { it.ex.sampleTime }!!
                val n = if (t.ex.sampleTime < 0) -1 else t.ex.readSampleData(buf, 0)
                if (n < 0) { live.remove(t); continue }
                info.set(0, n, t.ex.sampleTime, if (t.ex.sampleFlags and MediaExtractor.SAMPLE_FLAG_SYNC != 0) MediaCodec.BUFFER_FLAG_KEY_FRAME else 0)
                mux.writeSampleData(t.to, buf, info)
                t.ex.advance()
            }
            mux.stop(); ok = true
        } finally {
            tracks.forEach { it.ex.release() }
            try { mux.release() } catch (_: Exception) {}
            if (!ok) out.delete()
        }
    }
}

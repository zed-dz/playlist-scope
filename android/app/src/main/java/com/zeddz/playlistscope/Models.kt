package com.zeddz.playlistscope

import android.os.StatFs
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.RandomAccessFile
import java.net.HttpURLConnection
import java.net.URL

/** On-device model packs, their files, and resumable downloads into app storage (filesDir/models/<id>/). */
object Models {
    class Part(val url: String, val name: String, val bytes: Long)
    class Model(val id: String, val kind: String, val name: String, val note: String, val parts: List<Part>) {
        val total get() = parts.sumOf { it.bytes }
        val sizeMb get() = (total / 1_048_576).toInt()
    }

    private const val HF = "https://huggingface.co"
    private const val REL = "https://github.com/zed-dz/playlist-scope/releases/download/models-lemura-ar-v1"
    private val VAD = Part("https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx", "silero_vad.onnx", 643_854)

    // Sizes are the real byte counts (checked with HTTP HEAD on 2026-12-17); tokens files are approximate.
    val all = listOf(
        Model("llm-qwen3-0.6b", "llm", "Qwen3 0.6B (fast notes)",
            "Fast offline notes and summaries. Small (614 MB), runs smoothly on this phone.",
            listOf(Part("$HF/litert-community/Qwen3-0.6B/resolve/main/Qwen3-0.6B.litertlm", "Qwen3-0.6B.litertlm", 613_722_264))),
        Model("llm-gemma4-e2b", "llm", "Gemma 4 E2B (better, slow)",
            "Writes notes and summaries offline. Needs about 2 GB free RAM; runs one job at a time.",
            listOf(Part("$HF/litert-community/gemma-4-E2B-it-litert-lm/resolve/main/gemma-4-E2B-it.litertlm", "gemma-4-E2B-it.litertlm", 2_481_831_936))),
        // lemura-arabic-asr-lite (CC-BY-4.0) in 8-bit, a word list for the usual spelling, and Whisper tiny only to
        // tell which language is spoken. Measured 2026-12-22 on recited Quran, 598 words: 7% errors (turbo here: 17%, PC: 5%).
        Model("stt-lemura", "stt", "Arabic (best and fast)",
            "The most accurate for Arabic and Quran on this phone, and much faster than Whisper. Arabic only.",
            listOf(
                Part("$REL/int8.onnx", "model.onnx", 173_888_061),
                Part("$REL/tokens.txt", "tokens.txt", 13_883),
                Part("$REL/spell.tsv", "spell.tsv", 50_369),
                Part("$HF/csukuangfj/sherpa-onnx-whisper-tiny/resolve/main/tiny-encoder.int8.onnx", "lid-encoder.onnx", 12_937_772),
                Part("$HF/csukuangfj/sherpa-onnx-whisper-tiny/resolve/main/tiny-decoder.int8.onnx", "lid-decoder.onnx", 89_855_401),
                VAD)),
        Model("stt-whisper-turbo", "stt", "Whisper turbo (all languages, needs 2 GB)",
            "The PC's model (large-v3-turbo) in 8-bit, fully offline. For Arabic, the Arabic model is better (7% against 17% errors on recited Quran).",
            listOf(
                Part("$HF/csukuangfj/sherpa-onnx-whisper-turbo/resolve/main/turbo-encoder.int8.onnx", "encoder.onnx", 674_716_297),
                Part("$HF/csukuangfj/sherpa-onnx-whisper-turbo/resolve/main/turbo-decoder.int8.onnx", "decoder.onnx", 361_080_764),
                Part("$HF/csukuangfj/sherpa-onnx-whisper-turbo/resolve/main/turbo-tokens.txt", "tokens.txt", 816_730),
                VAD)),
        Model("stt-whisper-small", "stt", "Whisper small (accurate)",
            "Lighter, for other languages. About real time or slower on this phone.",
            listOf(
                Part("$HF/csukuangfj/sherpa-onnx-whisper-small/resolve/main/small-encoder.int8.onnx", "encoder.onnx", 112_442_483),
                Part("$HF/csukuangfj/sherpa-onnx-whisper-small/resolve/main/small-decoder.int8.onnx", "decoder.onnx", 262_226_114),
                Part("$HF/csukuangfj/sherpa-onnx-whisper-small/resolve/main/small-tokens.txt", "tokens.txt", 816_730),
                VAD)),
        Model("stt-whisper-base", "stt", "Whisper base (fast)",
            "About 3x faster than small, weaker on Arabic.",
            listOf(
                Part("$HF/csukuangfj/sherpa-onnx-whisper-base/resolve/main/base-encoder.int8.onnx", "encoder.onnx", 29_120_534),
                Part("$HF/csukuangfj/sherpa-onnx-whisper-base/resolve/main/base-decoder.int8.onnx", "decoder.onnx", 130_672_026),
                Part("$HF/csukuangfj/sherpa-onnx-whisper-base/resolve/main/base-tokens.txt", "tokens.txt", 816_730),
                VAD)),
        Model("ocr-ara", "ocr", "Text from pictures (Arabic + English)",
            "Tesseract best models for Arabic and English.",
            listOf(
                Part("https://github.com/tesseract-ocr/tessdata_best/raw/main/ara.traineddata", "tessdata/ara.traineddata", 12_603_724),
                Part("https://github.com/tesseract-ocr/tessdata_best/raw/main/eng.traineddata", "tessdata/eng.traineddata", 15_400_601))),
    )

    fun get(id: String) = all.firstOrNull { it.id == id }
    fun dir(id: String) = File(Hub.app.filesDir, "models/$id")
    fun file(id: String, name: String) = File(dir(id), name)
    fun installed(m: Model) = m.parts.all { file(m.id, it.name).let { f -> f.isFile && f.length() > 0 } }

    /** id -> downloaded fraction, while a download runs. */
    private val progress = java.util.concurrent.ConcurrentHashMap<String, Float>()

    fun freeSpaceMb(): Int = (StatFs(Hub.app.filesDir.path).availableBytes / 1_048_576).toInt()

    fun list(): String {
        val a = JSONArray()
        for (m in all) {
            val dl = progress[m.id]
            val have = m.parts.sumOf { p -> file(m.id, p.name).takeIf { it.isFile }?.length() ?: File(dir(m.id), p.name + ".part").takeIf { it.isFile }?.length() ?: 0L }
            a.put(JSONObject()
                .put("id", m.id).put("kind", m.kind).put("name", m.name).put("sizeMb", m.sizeMb)
                .put("installed", installed(m)).put("downloading", dl != null)
                .put("progress", dl?.toDouble() ?: (have.toDouble() / m.total).coerceAtMost(1.0))
                .put("note", m.note))
        }
        return a.toString()
    }

    fun delete(id: String) {
        Hub.cancel("dl:$id")
        if (id.startsWith("llm")) Llm.unload()
        dir(id).deleteRecursively()
    }

    fun download(id: String) {
        val m = get(id) ?: run { Hub.emit("dl:$id", "error", mapOf("message" to "unknown model $id")); return }
        val job = "dl:$id"
        if (progress.containsKey(id)) return  // already running
        progress[id] = 0f
        val task = Hub.begin(job, "Downloading ${m.name}")
        Hub.io.execute {
            try {
                if (installed(m)) { Hub.emit(job, "done", mapOf("mb" to m.sizeMb)); return@execute }
                val need = m.parts.sumOf { p -> if (file(m.id, p.name).isFile) 0L else p.bytes - (File(dir(m.id), p.name + ".part").takeIf { it.isFile }?.length() ?: 0L) }
                val free = StatFs(Hub.app.filesDir.path).availableBytes
                if (need + 200L * 1_048_576 > free) error("Not enough space: need ${need / 1_048_576} MB, free ${free / 1_048_576} MB")
                var doneBefore = 0L
                var last = 0L
                for (p in m.parts) {
                    val out = file(m.id, p.name)
                    if (out.isFile) { doneBefore += out.length(); continue }
                    fetch(p.url, out, task) { got ->
                        val now = System.currentTimeMillis()
                        if (now - last >= 500) {
                            last = now
                            val frac = ((doneBefore + got).toFloat() / m.total).coerceIn(0f, 1f)
                            progress[id] = frac
                            val mb = (doneBefore + got) / 1_048_576
                            Hub.update(job, "$mb / ${m.sizeMb} MB", frac)
                            Hub.emit(job, "progress", mapOf("progress" to frac.toDouble(), "mb" to mb))
                        }
                    }
                    doneBefore += out.length()
                }
                Hub.emit(job, "done", mapOf("mb" to m.sizeMb))
            } catch (e: Throwable) {
                if (task.cancelled) Hub.emit(job, "error", mapOf("message" to "cancelled"))
                else Hub.error(job, e)
            } finally {
                progress.remove(id)
                Hub.end(job)
            }
        }
    }

    /** Downloads url into out, resuming from out.part with an HTTP Range request. Retries network drops. */
    private fun fetch(url: String, out: File, task: Hub.Task, onBytes: (Long) -> Unit) {
        out.parentFile?.mkdirs()
        val part = File(out.path + ".part")
        var tries = 0
        while (true) {
            if (task.cancelled) error("cancelled")
            var have = if (part.isFile) part.length() else 0L
            var c: HttpURLConnection? = null
            try {
                c = open(url, have)
                val code = c.responseCode
                if (code == 416) {  // already complete
                    part.renameTo(out); return
                }
                if (code !in 200..299) error("HTTP $code for ${out.name}")
                if (code == 200 && have > 0) have = 0L  // server ignored Range: start over
                val total = if (code == 206) c.getHeaderField("Content-Range")?.substringAfter('/')?.toLongOrNull() ?: -1L
                            else c.contentLengthLong
                RandomAccessFile(part, "rw").use { raf ->
                    raf.setLength(have); raf.seek(have)
                    val buf = ByteArray(256 * 1024)
                    c.inputStream.use { ins ->
                        while (true) {
                            if (task.cancelled) error("cancelled")
                            val n = ins.read(buf)
                            if (n < 0) break
                            raf.write(buf, 0, n)
                            have += n
                            onBytes(have)
                        }
                    }
                }
                if (total > 0 && have != total) error("incomplete download of ${out.name} ($have of $total bytes)")
                if (!part.renameTo(out)) error("could not save ${out.name}")
                return
            } catch (e: Exception) {
                if (task.cancelled) throw e
                if (++tries >= 8) throw e
                Thread.sleep(minOf(30_000L, 2000L * tries))  // network dropped: wait and resume
            } finally {
                c?.disconnect()
            }
        }
    }

    private fun open(url: String, from: Long): HttpURLConnection {
        var u = URL(url)
        repeat(6) {
            val c = u.openConnection() as HttpURLConnection
            c.instanceFollowRedirects = false
            c.connectTimeout = 20_000; c.readTimeout = 60_000
            c.setRequestProperty("User-Agent", "PlaylistScope-Android")
            if (from > 0) c.setRequestProperty("Range", "bytes=$from-")
            val code = c.responseCode
            if (code in 300..399) {
                val loc = c.getHeaderField("Location") ?: error("redirect without location")
                c.disconnect()
                u = URL(u, loc)
            } else return c
        }
        error("too many redirects")
    }
}

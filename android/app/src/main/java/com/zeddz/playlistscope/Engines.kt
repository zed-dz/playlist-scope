package com.zeddz.playlistscope

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.AudioFormat
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaRecorder
import android.os.Build
import android.os.SystemClock
import android.util.Base64
import android.util.Log
import com.google.ai.edge.litertlm.Backend
import com.google.ai.edge.litertlm.Content
import com.google.ai.edge.litertlm.Contents
import com.google.ai.edge.litertlm.ConversationConfig
import com.google.ai.edge.litertlm.Engine
import com.google.ai.edge.litertlm.EngineConfig
import com.google.ai.edge.litertlm.Message
import com.google.ai.edge.litertlm.MessageCallback
import com.google.ai.edge.litertlm.SamplerConfig
import com.google.ai.edge.litertlm.ThinkingConfig
import com.googlecode.tesseract.android.TessBaseAPI
import com.k2fsa.sherpa.onnx.OfflineModelConfig
import com.k2fsa.sherpa.onnx.OfflineNemoEncDecCtcModelConfig
import com.k2fsa.sherpa.onnx.OfflineRecognizer
import com.k2fsa.sherpa.onnx.OfflineRecognizerConfig
import com.k2fsa.sherpa.onnx.OfflineWhisperModelConfig
import com.k2fsa.sherpa.onnx.SileroVadModelConfig
import com.k2fsa.sherpa.onnx.SpokenLanguageIdentification
import com.k2fsa.sherpa.onnx.SpokenLanguageIdentificationConfig
import com.k2fsa.sherpa.onnx.SpokenLanguageIdentificationWhisperConfig
import com.k2fsa.sherpa.onnx.Vad
import com.k2fsa.sherpa.onnx.VadModelConfig
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.nio.ByteOrder
import java.util.concurrent.CountDownLatch

private const val TAG = "PSNative"

/** Gemma 4 E2B through LiteRT-LM. Loaded for a job and closed right after (MIUI kills big apps). */
object Llm {
    private var engine: Engine? = null

    fun unload() = Hub.heavy.execute { closeEngine() }

    private fun closeEngine() {
        try { engine?.close() } catch (_: Throwable) {}
        engine = null; loadedId = null
    }

    /** The fast model when it is installed, else Gemma. */
    fun pick(): Models.Model? = listOf("llm-qwen3-0.6b", "llm-gemma4-e2b")
        .mapNotNull { Models.get(it) }.firstOrNull { Models.installed(it) }

    private var loadedId: String? = null
    private var gpuOk: Boolean? = null   // null = not tried yet on this phone

    /** Keeps the small model loaded between jobs (fast second call); Gemma is closed right after. */
    private fun engineFor(m: Models.Model): Engine {
        engine?.let { if (loadedId == m.id) return it }
        closeEngine()
        fun make(gpu: Boolean): Engine {
            val e = Engine(EngineConfig(
                modelPath = Models.file(m.id, m.parts[0].name).absolutePath,
                backend = if (gpu) Backend.GPU() else Backend.CPU(),
                maxNumTokens = 4096,
                cacheDir = Hub.app.cacheDir.path,
            ))
            e.initialize()
            return e
        }
        // A GPU driver can crash the whole app (not catchable). Mark the try first:
        // if the app dies during it, the next start sees the mark and stays on the CPU.
        val prefs = Hub.app.getSharedPreferences("llm", android.content.Context.MODE_PRIVATE)
        if (gpuOk == null) gpuOk = when (prefs.getString("gpu", "")) { "ok" -> true; "bad", "trying" -> false; else -> null }
        val e = if (gpuOk != false) {
            prefs.edit().putString("gpu", "trying").commit()
            try { make(true).also { gpuOk = true; prefs.edit().putString("gpu", "ok").apply() } }
            catch (t: Throwable) { Log.w(TAG, "llm gpu failed, using cpu", t); gpuOk = false; prefs.edit().putString("gpu", "bad").apply(); make(false) }
        } else make(false)
        engine = e; loadedId = m.id
        return e
    }

    fun run(job: String, system: String, prompt: String, maxTokens: Int) {
        val m = pick()
        if (m == null) { Hub.emit(job, "error", mapOf("message" to "model not installed: llm-qwen3-0.6b")); return }
        val task = Hub.begin(job, "Writing notes")
        Hub.update(job, "Loading the model…")
        Hub.heavy.execute {
            val t0 = SystemClock.elapsedRealtime()
            try {
                if (task.cancelled) error("cancelled")
                val e = engineFor(m)
                val tLoad = SystemClock.elapsedRealtime() - t0
                val conv = e.createConversation(ConversationConfig(
                    systemInstruction = if (system.isBlank()) null else Contents.of(system),
                    samplerConfig = SamplerConfig(topK = 40, topP = 0.95, temperature = 0.4, seed = 0),
                    maxOutputToken = if (maxTokens > 0) maxTokens else null,
                    thinkingConfig = ThinkingConfig(false),
                ))
                task.onCancel = { try { conv.cancelProcess() } catch (_: Throwable) {} }
                val out = StringBuilder()
                var tokens = 0
                var lastEmit = 0L
                var tFirst = 0L
                var failure: Throwable? = null
                val done = CountDownLatch(1)
                Hub.update(job, "Reading…")
                conv.sendMessageAsync(prompt, object : MessageCallback {
                    override fun onMessage(message: Message) {
                        val piece = text(message)
                        if (piece.isEmpty()) return
                        if (tokens == 0) tFirst = SystemClock.elapsedRealtime()
                        out.append(piece); tokens++
                        val now = SystemClock.elapsedRealtime()
                        if (now - lastEmit > 400) {
                            lastEmit = now
                            Hub.update(job, "$tokens tokens")
                            Hub.emit(job, "progress", mapOf("tokens" to tokens))
                        }
                        if (maxTokens > 0 && tokens >= maxTokens + 8) try { conv.cancelProcess() } catch (_: Throwable) {}
                    }
                    override fun onDone() { done.countDown() }
                    override fun onError(throwable: Throwable) { failure = throwable; done.countDown() }
                })
                done.await()
                try { conv.close() } catch (_: Throwable) {}
                if (task.cancelled) error("cancelled")
                val end = SystemClock.elapsedRealtime()
                // A cancel at maxTokens reports an error; the text so far is still the answer.
                if (failure != null && out.isEmpty()) throw failure!!
                Log.i(TAG, "llm load=${tLoad}ms firstToken=${tFirst - t0}ms tokens=$tokens total=${end - t0}ms")
                Hub.emit(job, "done", mapOf(
                    "text" to out.toString().trim(), "tokens" to tokens, "model" to m.id, "gpu" to (gpuOk == true),
                    "loadMs" to tLoad, "ms" to (end - t0),
                    "decodeTps" to if (tFirst > 0 && end > tFirst) tokens * 1000.0 / (end - tFirst) else 0.0,
                ))
            } catch (ex: Throwable) {
                Log.e(TAG, "llm failed", ex)
                Hub.error(job, ex)
            } finally {
                if (m.id != "llm-qwen3-0.6b") closeEngine()
                Hub.end(job)
            }
        }
    }

    private fun text(m: Message): String =
        m.contents.contents.filterIsInstance<Content.Text>().joinToString("") { it.text }
}

/**
 * Offline listening (sherpa-onnx) + Silero VAD. Media is decoded and resampled to 16 kHz mono on the fly.
 * Arabic goes to lemura (a small Arabic model that is better at Quran), other languages to Whisper.
 */
object Stt {
    private const val SR = 16000
    private const val ARABIC = "stt-lemura"
    private fun ready(id: String) = Models.get(id)?.takeIf { Models.installed(it) }
    private fun whisperModel() = listOf("stt-whisper-turbo", "stt-whisper-small", "stt-whisper-base").firstNotNullOfOrNull { ready(it) }

    private class Voice(val start: Int, val samples: FloatArray)

    private fun recognizer(m: Models.Model, lang: String) = OfflineRecognizer(null, OfflineRecognizerConfig().apply {
        decodingMethod = "greedy_search"
        modelConfig = OfflineModelConfig().apply {
            tokens = Models.file(m.id, "tokens.txt").path
            numThreads = 4; debug = false; provider = "cpu"
            if (m.id == ARABIC) nemo = OfflineNemoEncDecCtcModelConfig().apply { model = Models.file(m.id, "model.onnx").path }
            else {
                modelType = "whisper"
                whisper = OfflineWhisperModelConfig().apply {
                    encoder = Models.file(m.id, "encoder.onnx").path
                    decoder = Models.file(m.id, "decoder.onnx").path
                    language = when (lang) { "ar" -> "ar"; "en" -> "en"; else -> "" }
                    task = "transcribe"
                    tailPaddings = -1
                }
            }
        }
    })

    /** Which language is spoken? The vote of the first pieces of voice. */
    private fun languageOf(pieces: List<Voice>): String {
        val id = SpokenLanguageIdentification(null, SpokenLanguageIdentificationConfig().apply {
            whisper = SpokenLanguageIdentificationWhisperConfig().apply {
                encoder = Models.file(ARABIC, "lid-encoder.onnx").path
                decoder = Models.file(ARABIC, "lid-decoder.onnx").path
            }
            numThreads = 4; provider = "cpu"
        })
        try {
            return pieces.map { p -> val s = id.createStream(); s.acceptWaveform(p.samples, SR); id.compute(s).also { s.release() } }
                .groupingBy { it }.eachCount().maxByOrNull { it.value }?.key ?: ""
        } finally { id.release() }
    }

    /** lemura writes plain letters ("الى"). This gives the usual spelling ("إلى"), some words by the word before. */
    private class Spelling(f: File) {
        private val map = HashMap<String, String>().apply {
            f.forEachLine { val i = it.indexOf('\t'); if (i > 0) put(it.substring(0, i), it.substring(i + 1)) }
        }
        private var prev = ""
        fun fix(w: String): String {
            val k = w.replace(Regex("[أإآٱ]"), "ا").replace('ة', 'ه')
            val out = map["$prev $k"] ?: map[k] ?: w
            prev = k
            return out
        }
    }

    fun run(job: String, path: String, lang: String, modelId: String?) {
        val forced = modelId?.let { ready(it) }
        val arabic = ready(ARABIC)
        val whisper = whisperModel()
        if (forced == null && arabic == null && whisper == null) { Hub.emit(job, "error", mapOf("message" to "no speech model installed")); return }
        val f = Files.checked(path) ?: run { Hub.emit(job, "error", mapOf("message" to "file not found or not in app storage")); return }
        val jt = Hub.begin(job, "Transcribing ${f.name}")
        Hub.heavy.execute {
            var rec: OfflineRecognizer? = null
            var vad: Vad? = null
            val t0 = SystemClock.elapsedRealtime()
            try {
                var model: Models.Model? = null
                var heard = if (lang == "ar" || lang == "en") lang else ""
                var spell: Spelling? = null
                fun choose(m: Models.Model) {
                    model = m
                    if (m.id == ARABIC) { heard = "ar"; spell = Spelling(Models.file(ARABIC, "spell.tsv")) }
                    rec = recognizer(m, lang)
                }
                when {
                    forced != null -> choose(forced)
                    arabic == null -> choose(whisper!!)
                    lang == "ar" -> choose(arabic)
                    lang == "en" -> choose(whisper ?: error("Speech in other languages needs a Whisper model. Download one in the Offline pack."))
                    // else: listen to the first pieces, then choose
                }
                // Long pieces help the Arabic model (it hears the whole verse); Whisper keeps its own.
                val short = forced?.id == ARABIC || (forced == null && arabic != null)
                vad = Vad(null, VadModelConfig().apply {
                    sileroVadModelConfig = SileroVadModelConfig().apply {
                        this.model = Models.file((forced ?: arabic ?: whisper)!!.id, "silero_vad.onnx").path
                        threshold = if (short) 0.3f else 0.45f
                        minSilenceDuration = if (short) 0.3f else 0.4f; minSpeechDuration = 0.25f
                        windowSize = 512; maxSpeechDuration = if (short) 18f else 25f
                    }
                    sampleRate = SR; numThreads = 1; provider = "cpu"
                })
                val tLoad = SystemClock.elapsedRealtime() - t0
                val segments = JSONArray()
                val all = StringBuilder()
                var lastEmit = 0L
                val window = FloatArray(512)
                var fill = 0
                val ring = FloatArray(90 * SR)   // the last 90 s of sound
                var fed = 0
                var from = -1; var to = 0   // the piece that still grows
                val waiting = ArrayList<Voice>()

                fun line(start: Double, end: Double, text: String) {
                    if (text.isBlank()) return
                    segments.put(JSONObject().put("start", r2(start)).put("end", r2(end)).put("text", text))
                    if (all.isNotEmpty()) all.append(' ')
                    all.append(text)
                }

                fun write(v: Voice) {
                    if (jt.cancelled) error("cancelled")
                    val s = rec!!.createStream()
                    // sherpa-onnx stops a line at 6 tokens per second by default; Arabic needs
                    // more, so lines were cut short (found 2026-12-22 on the eval clips)
                    if (model!!.id != ARABIC) s.setOption("max_tokens_per_second", "30")
                    s.acceptWaveform(v.samples, SR)
                    rec!!.decode(s)
                    val r = rec!!.getResult(s)
                    s.release()
                    val t = v.start / SR.toDouble()
                    val end = t + v.samples.size / SR.toDouble()
                    if (model!!.id != ARABIC) return line(t, end, r.text.trim())
                    val words = r.text.trim().split(Regex("\\s+")).filter { it.isNotEmpty() }
                    if (words.isEmpty()) return
                    val at = r.tokens.indices.filter { r.tokens[it].startsWith(" ") || r.tokens[it].startsWith("▁") || it == 0 }.map { t + r.timestamps[it] }
                    val time = if (at.size == words.size) at else words.indices.map { t + (end - t) * it / words.size }
                    // short lines, so a tap goes to the right second: a new line at a pause after 5 s, or after 12 s
                    var first = 0
                    for (i in 1..words.size) {
                        val stop = i == words.size || time[i] - time[first] > 12 || (time[i] - time[first] > 5 && time[i] - time[i - 1] > 0.9)
                        if (!stop) continue
                        line(time[first], if (i < words.size) time[i] else end, words.subList(first, i).joinToString(" ") { spell!!.fix(it) })
                        first = i
                    }
                }

                fun pick() {
                    if (waiting.isEmpty()) return
                    if (rec == null) {
                        heard = languageOf(waiting)
                        choose(if (heard == "ar") arabic!! else whisper ?: error("This speech is not Arabic. Download a Whisper model in the Offline pack for other languages."))
                    }
                    waiting.forEach { write(it) }
                    waiting.clear()
                }

                fun close() {
                    if (from < 0) return
                    val pad = SR * 15 / 100
                    val a = maxOf(0, from - pad, fed - ring.size); val b = minOf(fed, to + pad)
                    if (b > a) waiting.add(Voice(a, FloatArray(b - a) { ring[(a + it) % ring.size] }))
                    from = -1
                    if (rec != null || waiting.size >= 3) pick()
                }

                fun drain() {
                    val v = vad!!
                    while (!v.empty()) {
                        if (jt.cancelled) error("cancelled")
                        val seg = v.front(); v.pop()
                        val st = seg.start.toInt()
                        if (!short) { write(Voice(st, seg.samples)); continue }
                        val end = st + seg.samples.size
                        if (from >= 0 && (end - from > 20 * SR || st - to > SR)) close()
                        if (from < 0) from = st
                        to = end
                    }
                    if (from >= 0 && fed - to > 22 * SR) close()   // a long silence: nothing more will join
                }

                fun feed(n: Int) {
                    for (i in 0 until n) ring[(fed + i) % ring.size] = window[i]
                    fed += n
                    vad!!.acceptWaveform(window.copyOf(n)); drain()
                }

                val duration = Audio.decode16k(f, isCancelled = { jt.cancelled }) { pcm, n, posSec, durSec ->
                    var i = 0
                    while (i < n) {
                        val take = minOf(512 - fill, n - i)
                        System.arraycopy(pcm, i, window, fill, take)
                        fill += take; i += take
                        if (fill == 512) { feed(512); fill = 0 }
                    }
                    val now = SystemClock.elapsedRealtime()
                    if (durSec > 0 && now - lastEmit > 700) {
                        lastEmit = now
                        val p = (posSec / durSec).coerceIn(0.0, 1.0)
                        Hub.update(job, "${(p * 100).toInt()}% · ${segments.length()} lines", p.toFloat())
                        Hub.emit(job, "progress", mapOf("progress" to r2(p), "segments" to segments.length()))
                    }
                }
                if (fill > 0) feed(fill)
                vad!!.flush(); drain(); close(); pick()
                val ms = SystemClock.elapsedRealtime() - t0
                Log.i(TAG, "stt model=${model?.id} lang=$heard audio=${duration}s load=${tLoad}ms total=${ms}ms segs=${segments.length()}")
                Hub.emit(job, "done", mapOf(
                    "segments" to segments, "text" to all.toString(), "duration" to r2(duration),
                    "model" to (model?.id ?: ""), "lang" to heard, "ms" to ms, "loadMs" to tLoad,
                ))
            } catch (e: Throwable) {
                Log.e(TAG, "stt failed", e)
                if (jt.cancelled) Hub.emit(job, "error", mapOf("message" to "cancelled")) else Hub.error(job, e)
            } finally {
                try { vad?.release() } catch (_: Throwable) {}
                try { rec?.release() } catch (_: Throwable) {}
                Hub.end(job)
            }
        }
    }

    private fun r2(x: Double) = Math.round(x * 100) / 100.0
}

/** Decodes any audio/video file Android can read into 16 kHz mono float PCM, in chunks. */
object Audio {
    /** Calls sink(samples, count, positionSec, durationSec) per chunk; returns the duration in seconds. */
    fun decode16k(f: File, isCancelled: () -> Boolean, sink: (FloatArray, Int, Double, Double) -> Unit): Double {
        val ex = MediaExtractor()
        ex.setDataSource(f.path)
        var track = -1
        for (i in 0 until ex.trackCount) {
            if (ex.getTrackFormat(i).getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true) { track = i; break }
        }
        if (track < 0) { ex.release(); error("no audio track in ${f.name}") }
        ex.selectTrack(track)
        val fmt = ex.getTrackFormat(track)
        val mime = fmt.getString(MediaFormat.KEY_MIME)!!
        val durSec = if (fmt.containsKey(MediaFormat.KEY_DURATION)) fmt.getLong(MediaFormat.KEY_DURATION) / 1e6 else 0.0
        var rate = fmt.getInteger(MediaFormat.KEY_SAMPLE_RATE)
        var ch = fmt.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
        var floatPcm = false
        val codec = MediaCodec.createDecoderByType(mime)
        codec.configure(fmt, null, null, 0)
        codec.start()
        val info = MediaCodec.BufferInfo()
        var inDone = false
        var outDone = false
        // Linear resampler state.
        var srcPos = 0.0
        var prev = 0f
        var produced = 0L
        val outBuf = FloatArray(16384)
        try {
            while (!outDone) {
                if (isCancelled()) error("cancelled")
                if (!inDone) {
                    val ii = codec.dequeueInputBuffer(10_000)
                    if (ii >= 0) {
                        val buf = codec.getInputBuffer(ii)!!
                        val n = ex.readSampleData(buf, 0)
                        if (n < 0) { codec.queueInputBuffer(ii, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM); inDone = true }
                        else { codec.queueInputBuffer(ii, 0, n, ex.sampleTime, 0); ex.advance() }
                    }
                }
                val oi = codec.dequeueOutputBuffer(info, 10_000)
                if (oi == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    val of = codec.outputFormat
                    rate = of.getInteger(MediaFormat.KEY_SAMPLE_RATE)
                    ch = of.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
                    floatPcm = Build.VERSION.SDK_INT >= 24 && of.containsKey(MediaFormat.KEY_PCM_ENCODING) &&
                        of.getInteger(MediaFormat.KEY_PCM_ENCODING) == AudioFormat.ENCODING_PCM_FLOAT
                } else if (oi >= 0) {
                    if (info.size > 0) {
                        val bb = codec.getOutputBuffer(oi)!!.order(ByteOrder.nativeOrder())
                        bb.position(info.offset); bb.limit(info.offset + info.size)
                        val frames: Int
                        val mono: FloatArray
                        if (floatPcm) {
                            val fb = bb.asFloatBuffer(); frames = fb.remaining() / ch; mono = FloatArray(frames)
                            for (i in 0 until frames) { var s = 0f; for (c in 0 until ch) s += fb.get(); mono[i] = s / ch }
                        } else {
                            val sb = bb.asShortBuffer(); frames = sb.remaining() / ch; mono = FloatArray(frames)
                            for (i in 0 until frames) { var s = 0f; for (c in 0 until ch) s += sb.get(); mono[i] = s / ch / 32768f }
                        }
                        // Resample mono (rate) -> 16 kHz with linear interpolation.
                        val step = rate / 16000.0
                        var k = 0
                        while (srcPos < frames) {
                            val i0 = srcPos.toInt()
                            val frac = (srcPos - i0).toFloat()
                            val a = if (i0 == 0) prev else mono[i0 - 1]
                            val b = mono[i0]
                            outBuf[k++] = a + (b - a) * frac
                            if (k == outBuf.size) { produced += k; sink(outBuf, k, produced / 16000.0, durSec); k = 0 }
                            srcPos += step
                        }
                        srcPos -= frames
                        if (frames > 0) prev = mono[frames - 1]
                        if (k > 0) { produced += k; sink(outBuf, k, produced / 16000.0, durSec) }
                    }
                    codec.releaseOutputBuffer(oi, false)
                    if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) outDone = true
                }
            }
        } finally {
            try { codec.stop() } catch (_: Throwable) {}
            codec.release(); ex.release()
        }
        return produced / 16000.0
    }
}

/** Tesseract (ara + eng, tessdata_best). */
object Ocr {
    fun run(job: String, b64: String, lang: String) {
        val m = Models.get("ocr-ara")!!
        if (!Models.installed(m)) { Hub.emit(job, "error", mapOf("message" to "model not installed: ocr-ara")); return }
        Hub.begin(job, "Reading text from a picture")
        Hub.heavy.execute {
            val t0 = SystemClock.elapsedRealtime()
            val tess = TessBaseAPI()
            try {
                val raw = Base64.decode(b64.substringAfter("base64,", b64), Base64.DEFAULT)
                val opts = BitmapFactory.Options().apply { inPreferredConfig = Bitmap.Config.ARGB_8888 }
                val bmp = BitmapFactory.decodeByteArray(raw, 0, raw.size, opts) ?: error("not an image")
                val langs = when (lang) { "en" -> "eng"; "ar" -> "ara"; else -> "ara+eng" }
                if (!tess.init(Models.dir(m.id).path, langs)) error("OCR engine failed to start")
                tess.setPageSegMode(TessBaseAPI.PageSegMode.PSM_AUTO)
                tess.setImage(bmp)
                val text = tess.getUTF8Text() ?: ""
                val conf = tess.meanConfidence()
                bmp.recycle()
                val ms = SystemClock.elapsedRealtime() - t0
                Log.i(TAG, "ocr ${raw.size}B ${ms}ms conf=$conf")
                Hub.emit(job, "done", mapOf("text" to text.trim(), "confidence" to conf, "ms" to ms))
            } catch (e: Throwable) {
                Log.e(TAG, "ocr failed", e)
                Hub.error(job, e)
            } finally {
                try { tess.recycle() } catch (_: Throwable) {}
                Hub.end(job)
            }
        }
    }
}

/** Microphone to m4a (AAC). Keeps going with the screen off while WorkService is in the foreground. */
object Recorder {
    @Volatile var isRecording = false
        private set
    private var rec: MediaRecorder? = null
    private var file: File? = null
    private var started = 0L
    private var job: String? = null

    fun start(job: String) {
        if (isRecording) { Hub.emit(job, "error", mapOf("message" to "already recording")); return }
        try {
            val f = Files.newFile("rec-${System.currentTimeMillis()}.m4a")
            @Suppress("DEPRECATION")
            val r = if (Build.VERSION.SDK_INT >= 31) MediaRecorder(Hub.app) else MediaRecorder()
            r.setAudioSource(MediaRecorder.AudioSource.MIC)
            r.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
            r.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
            r.setAudioChannels(1)
            r.setAudioSamplingRate(44100)
            r.setAudioEncodingBitRate(96_000)
            r.setOutputFile(f.path)
            r.prepare()
            isRecording = true          // before the service starts so it gets the microphone type
            Hub.begin("rec", "Recording")
            Hub.update("rec", "Recording…")
            r.start()
            rec = r; file = f; started = SystemClock.elapsedRealtime(); this.job = job
            Hub.emit(job, "progress", mapOf("recording" to true, "path" to f.path))
        } catch (e: Throwable) {
            isRecording = false
            Hub.end("rec")
            Hub.error(job, e)
        }
    }

    fun stop(job: String) {
        val r = rec
        if (r == null) { Hub.emit(job, "error", mapOf("message" to "not recording")); return }
        val dur = (SystemClock.elapsedRealtime() - started) / 1000.0
        try { r.stop() } catch (_: Throwable) {}
        r.release()
        rec = null; isRecording = false
        Hub.end("rec")
        val f = file!!
        val payload = mapOf("path" to f.path, "duration" to Math.round(dur * 10) / 10.0, "size" to f.length(), "name" to f.name)
        Hub.emit(job, "done", payload)
        val startJob = this.job
        if (startJob != null && startJob != job) Hub.emit(startJob, "done", payload)
        this.job = null
    }
}

package com.zeddz.playlistscope

import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap

/** Reads the notes aloud with the phone's own voice (offline when the voice is installed). */
object Speak {
    private var tts: TextToSpeech? = null
    private var ready = false
    private val waiting = ArrayList<Pair<String, (Boolean) -> Unit>>()
    private val left = ConcurrentHashMap<String, Int>()   // job -> pieces still to say

    private fun withVoice(job: String, go: (Boolean) -> Unit) = Hub.main.post {
        if (ready) { go(true); return@post }
        waiting.add(job to go)
        if (tts != null) return@post
        tts = TextToSpeech(Hub.app) { status ->
            Hub.main.post {
                ready = status == TextToSpeech.SUCCESS
                if (ready) tts?.setOnUtteranceProgressListener(listener) else tts = null
                val all = ArrayList(waiting); waiting.clear(); all.forEach { it.second(ready) }
            }
        }
    }

    private val listener = object : UtteranceProgressListener() {
        override fun onStart(id: String) {}
        override fun onDone(id: String) = piece(id)
        override fun onStop(id: String, interrupted: Boolean) { val j = id.substringBefore('#'); if (left.remove(j) != null) Hub.emit(j, "done") }
        @Deprecated("Deprecated in Java") override fun onError(id: String) = fail(id)
        override fun onError(id: String, code: Int) = fail(id)
        private fun piece(id: String) {
            val j = id.substringBefore('#')
            val n = (left[j] ?: return) - 1
            if (n > 0) left[j] = n else { left.remove(j); Hub.emit(j, "done") }
        }
        private fun fail(id: String) { val j = id.substringBefore('#'); if (left.remove(j) != null) Hub.emit(j, "error", mapOf("message" to "The voice stopped. Try again.")) }
    }

    fun say(job: String, text: String, lang: String, rate: Float) = withVoice(job) { ok ->
        val t = tts
        if (!ok || t == null) { Hub.emit(job, "error", mapOf("message" to "This phone has no voice engine.")); return@withVoice }
        if (t.setLanguage(if (lang == "ar") Locale("ar") else Locale.forLanguageTag(lang)) < TextToSpeech.LANG_AVAILABLE) {
            Hub.emit(job, "error", mapOf("message" to "This phone has no voice for this language. Add it in Android Settings, Text-to-speech.")); return@withVoice
        }
        t.setSpeechRate(rate.coerceIn(0.5f, 2f))
        val parts = text.chunked(TextToSpeech.getMaxSpeechInputLength() - 100).filter { it.isNotBlank() }
        if (parts.isEmpty()) { Hub.emit(job, "done"); return@withVoice }
        left[job] = parts.size
        parts.forEachIndexed { i, p -> t.speak(p, if (i == 0) TextToSpeech.QUEUE_FLUSH else TextToSpeech.QUEUE_ADD, null, "$job#$i") }
    }

    fun stop() { Hub.main.post { tts?.stop(); val js = ArrayList(left.keys) + waiting.map { it.first }; left.clear(); waiting.clear(); js.forEach { Hub.emit(it, "done") } } }
}

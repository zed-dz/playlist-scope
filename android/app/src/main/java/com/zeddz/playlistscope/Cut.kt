package com.zeddz.playlistscope

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface
import android.net.Uri
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import androidx.annotation.OptIn
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.Size
import androidx.media3.common.util.UnstableApi
import androidx.media3.effect.BitmapOverlay
import androidx.media3.effect.OverlayEffect
import androidx.media3.effect.StaticOverlaySettings
import androidx.media3.transformer.Composition
import androidx.media3.transformer.EditedMediaItem
import androidx.media3.transformer.EditedMediaItemSequence
import androidx.media3.transformer.Effects
import androidx.media3.transformer.ExportException
import androidx.media3.transformer.ExportResult
import androidx.media3.transformer.ProgressHolder
import androidx.media3.transformer.Transformer
import org.json.JSONObject
import java.io.File

/** Studio on the phone: cut clips out of a video, join them, and burn subtitles in. No PC, no ffmpeg. */
@OptIn(UnstableApi::class)
object Cut {
    private class Cue(val from: Long, val to: Long, val text: String)

    /** opts {uri, name, ranges:[{start,end}] (seconds; empty = all), cues:[{start,end,text}] (times in the video)}. done {uri,name,size}. */
    fun run(job: String, opts: String) {
        val o = JSONObject(opts)
        val task = Hub.begin(job, "Making a clip")
        val out = File(Hub.app.cacheDir, "cut-${System.nanoTime()}.mp4")
        fun fail(e: Throwable) { out.delete(); if (!task.cancelled) Hub.error(job, e); Hub.end(job) }
        Hub.main.post {
            try {
                val uri = Paper.ours(o.getString("uri")) ?: error("The video is not on this phone.")
                val rs = o.optJSONArray("ranges"); val cs = o.optJSONArray("cues")
                val ranges = (0 until (rs?.length() ?: 0)).map { rs!!.getJSONObject(it).let { r -> (r.getDouble("start") * 1000).toLong() to (r.getDouble("end") * 1000).toLong() } }.filter { it.second > it.first }
                val cues = (0 until (cs?.length() ?: 0)).map { cs!!.getJSONObject(it).let { c -> Cue((c.getDouble("start") * 1000).toLong(), (c.getDouble("end") * 1000).toLong(), c.getString("text").trim()) } }.filter { it.text.isNotEmpty() && it.to > it.from }
                val whole = ranges.ifEmpty { listOf(0L to Long.MAX_VALUE) }
                // the subtitles on the clock of the new video
                val placed = ArrayList<Cue>(); var at = 0L
                for ((a, b) in whole) {
                    for (c in cues) if (c.to > a && c.from < b) placed.add(Cue(at + maxOf(c.from, a) - a, at + minOf(c.to, b) - a, c.text))
                    if (b != Long.MAX_VALUE) at += b - a
                }
                val items = whole.map { (a, b) ->
                    val m = MediaItem.Builder().setUri(uri)
                    if (b != Long.MAX_VALUE) m.setClippingConfiguration(MediaItem.ClippingConfiguration.Builder().setStartPositionMs(a).setEndPositionMs(b).build())
                    EditedMediaItem.Builder(m.build()).build()
                }
                val comp = Composition.Builder(EditedMediaItemSequence.Builder(items).build())
                if (placed.isNotEmpty()) comp.setEffects(Effects(emptyList(), listOf(OverlayEffect(listOf(Words(placed))))))
                val tr = Transformer.Builder(Hub.app).setVideoMimeType(MimeTypes.VIDEO_H264).setAudioMimeType(MimeTypes.AUDIO_AAC)
                    .addListener(object : Transformer.Listener {
                        override fun onCompleted(composition: Composition, result: ExportResult) {
                            Hub.io.execute {
                                try {
                                    val name = "${Files.safeName(o.getString("name")).take(110).trim()}.mp4"; val size = out.length()
                                    val (uriOut, real) = Paper.saveNew(out, name, "video/mp4")
                                    Hub.emit(job, "done", mapOf("uri" to uriOut, "name" to real, "mime" to "video/mp4", "size" to size)); out.delete(); Hub.end(job)
                                } catch (e: Throwable) { fail(e) }
                            }
                        }
                        override fun onError(composition: Composition, result: ExportResult, e: ExportException) = fail(IllegalStateException("The phone could not make this clip (${e.errorCodeName})."))
                    }).build()
                task.onCancel = { Hub.main.post { try { tr.cancel() } catch (_: Exception) {}; out.delete(); Hub.end(job) } }
                tr.start(comp.build(), out.path)
                val h = ProgressHolder()
                val tick = object : Runnable { override fun run() {
                    if (Hub.active[job] !== task || task.cancelled) return
                    if (tr.getProgress(h) == Transformer.PROGRESS_STATE_AVAILABLE) { Hub.update(job, "${h.progress}%", h.progress / 100f); Hub.emit(job, "progress", mapOf("progress" to h.progress / 100f)) }
                    Hub.main.postDelayed(this, 600)
                } }
                Hub.main.postDelayed(tick, 600)
            } catch (e: Throwable) { fail(e) }
        }
    }

    /** White words on a dark box near the bottom, like the PC's subtitles. Android shapes the Arabic. */
    private class Words(private val cues: List<Cue>) : BitmapOverlay() {
        private val empty = Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888)
        private var w = 1280; private var h = 720
        private var shown: Cue? = null; private var bmp = empty
        private val place = StaticOverlaySettings.Builder().setBackgroundFrameAnchor(0f, -0.88f).setOverlayFrameAnchor(0f, -1f).build()

        override fun configure(videoSize: Size) { super.configure(videoSize); w = videoSize.width; h = videoSize.height; shown = null }
        override fun getOverlaySettings(presentationTimeUs: Long) = place
        override fun getBitmap(presentationTimeUs: Long): Bitmap {
            val t = presentationTimeUs / 1000
            val c = cues.lastOrNull { t >= it.from && t < it.to }
            if (c !== shown) { shown = c; bmp = if (c == null) empty else draw(c.text) }
            return bmp
        }
        private fun draw(text: String): Bitmap {
            val p = TextPaint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.WHITE; textSize = maxOf(18f, minOf(w, h) * 0.052f); typeface = Typeface.create(Typeface.SANS_SERIF, Typeface.BOLD) }
            val pad = p.textSize * 0.45f
            val l = StaticLayout.Builder.obtain(text, 0, text.length, p, (w * 0.86f).toInt()).setAlignment(Layout.Alignment.ALIGN_CENTER).setLineSpacing(0f, 1.12f).build()
            val wide = (0 until l.lineCount).maxOf { l.getLineWidth(it) }
            val b = Bitmap.createBitmap((wide + pad * 2).toInt().coerceAtLeast(2), (l.height + pad * 1.2f).toInt().coerceAtLeast(2), Bitmap.Config.ARGB_8888)
            val cv = Canvas(b)
            cv.drawRoundRect(RectF(0f, 0f, b.width.toFloat(), b.height.toFloat()), pad * 0.6f, pad * 0.6f, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.argb(170, 0, 0, 0) })
            cv.translate((b.width - l.width) / 2f, pad * 0.6f); l.draw(cv)
            return b
        }
    }
}

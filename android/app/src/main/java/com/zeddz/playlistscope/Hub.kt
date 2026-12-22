package com.zeddz.playlistscope

import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import org.json.JSONObject
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors

/**
 * Process-wide job hub. Long work (downloads, LLM, STT, OCR, recording) runs here while
 * [WorkService] keeps the process in the foreground with a notification. Results go to the
 * web page through window.PSNativeEvent(ev).
 */
object Hub {
    lateinit var app: Context
        private set

    internal val main = Handler(Looper.getMainLooper())
    /** Set by MainActivity: runs one JS statement in the page. Null while no page is open. */
    @Volatile var sink: ((String) -> Unit)? = null
    /** done/error events that arrived while no page was open; flushed when a page loads. */
    private val pending = ArrayList<String>()

    /** Heavy model jobs run one at a time (6 GB phone: never two models in RAM). */
    val heavy = Executors.newSingleThreadExecutor()
    /** Downloads, file copies and other I/O. */
    val io = Executors.newCachedThreadPool()

    /** job id -> what is running (shown in the notification). */
    val active = ConcurrentHashMap<String, Task>()
    class Task(val title: String) {
        @Volatile var text: String = ""
        @Volatile var progress: Float = -1f
        @Volatile var cancelled = false
        @Volatile var onCancel: (() -> Unit)? = null
    }

    private var wake: PowerManager.WakeLock? = null

    fun init(ctx: Context) {
        if (!::app.isInitialized) app = ctx.applicationContext
    }

    // ------------------------------------------------------------------ events
    fun emit(job: String, type: String, fields: Map<String, Any?> = emptyMap()) {
        val o = JSONObject()
        o.put("job", job); o.put("type", type)
        for ((k, v) in fields) o.put(k, v ?: JSONObject.NULL)
        emitJson(o, type != "progress")
    }

    fun emitJson(o: JSONObject, keepIfNoPage: Boolean) {
        val js = "window.PSNativeEvent&&window.PSNativeEvent($o)"
        main.post {
            val s = sink
            if (s != null) s(js) else if (keepIfNoPage) synchronized(pending) { if (pending.size < 200) pending.add(js) }
        }
    }

    /** Like emit, but waits (up to 10 s) for the page to install window.PSNativeEvent. */
    fun emitWhenReady(o: JSONObject) {
        val js = "(function f(n){if(window.PSNativeEvent){window.PSNativeEvent($o)}else if(n<50){setTimeout(function(){f(n+1)},200)}})(0)"
        main.post { val s = sink; if (s != null) s(js) else synchronized(pending) { pending.add(js) } }
    }

    fun flushPending() {
        val list = synchronized(pending) { ArrayList(pending).also { pending.clear() } }
        val s = sink ?: return
        list.forEach { js -> s("(function f(n){if(window.PSNativeEvent){$js}else if(n<50){setTimeout(function(){f(n+1)},200)}})(0)") }
    }

    fun error(job: String, e: Throwable) =
        emit(job, "error", mapOf("message" to (e.message ?: e.javaClass.simpleName)))

    // ------------------------------------------------------------------ tasks
    /** Registers a job and makes sure the foreground service is running. */
    fun begin(job: String, title: String): Task {
        val t = Task(title)
        active[job] = t
        main.post { refreshService() }
        return t
    }

    fun end(job: String) {
        active.remove(job)
        main.post { refreshService() }
    }

    fun update(job: String, text: String? = null, progress: Float? = null) {
        val t = active[job] ?: return
        if (text != null) t.text = text
        if (progress != null) t.progress = progress
        WorkService.instance?.refresh()
    }

    fun cancel(job: String): Boolean {
        val t = active[job] ?: return false
        t.cancelled = true
        try { t.onCancel?.invoke() } catch (_: Exception) {}
        return true
    }

    private fun refreshService() {
        if (active.isEmpty()) {
            app.stopService(Intent(app, WorkService::class.java))
            releaseWake()
            return
        }
        acquireWake()
        val running = WorkService.instance
        if (running != null) { running.refresh(); return }
        val i = Intent(app, WorkService::class.java)
        try {
            if (Build.VERSION.SDK_INT >= 26) app.startForegroundService(i) else app.startService(i)
        } catch (_: Exception) {
            // Android 12+ refuses to start a foreground service from the background; the job still runs.
        }
    }

    private fun acquireWake() {
        if (wake?.isHeld == true) return
        val pm = app.getSystemService(Context.POWER_SERVICE) as PowerManager
        wake = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "PlaylistScope:work").apply {
            setReferenceCounted(false); acquire(6 * 60 * 60 * 1000L)
        }
    }

    private fun releaseWake() {
        try { wake?.takeIf { it.isHeld }?.release() } catch (_: Exception) {}
        wake = null
    }
}

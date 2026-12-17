package com.zeddz.playlistscope

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.SystemClock

/**
 * Keeps the app alive (MIUI kills background apps) while Hub has work: model downloads,
 * LLM / speech / OCR jobs and microphone recording. One notification shows what runs.
 */
class WorkService : Service() {
    companion object {
        @Volatile var instance: WorkService? = null
        const val CHANNEL = "work"
        const val ID = 7
    }

    private var lastUpdate = 0L
    private var lastType = -1

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        Hub.init(this)
        instance = this
        if (Build.VERSION.SDK_INT >= 26) {
            val nm = getSystemService(NotificationManager::class.java)
            nm.createNotificationChannel(NotificationChannel(CHANNEL, "Background work", NotificationManager.IMPORTANCE_LOW).apply {
                description = "Model downloads, transcription, notes and recording"
                setShowBadge(false)
            })
        }
        goForeground()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        goForeground()
        if (Hub.active.isEmpty()) stopSelf()
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        instance = null
        super.onDestroy()
    }

    private fun type(): Int {
        if (Build.VERSION.SDK_INT < 29) return 0
        var t = ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
        if (Recorder.isRecording) t = t or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
        return t
    }

    private fun goForeground() {
        val n = build()
        val t = type()
        if (Build.VERSION.SDK_INT >= 29) startForeground(ID, n, t) else startForeground(ID, n)
        lastType = t
    }

    /** Called often (progress); updates at most twice a second unless the service type changes. */
    fun refresh() {
        val now = SystemClock.elapsedRealtime()
        val t = type()
        if (t != lastType) { goForeground(); return }
        if (now - lastUpdate < 500) return
        lastUpdate = now
        getSystemService(NotificationManager::class.java).notify(ID, build())
    }

    private fun build(): Notification {
        val tasks = Hub.active.values.toList()
        val first = tasks.firstOrNull()
        val title = when {
            first == null -> "Fahm"
            tasks.size == 1 -> first.title
            else -> "${tasks.size} jobs running"
        }
        val text = first?.text ?: ""
        val open = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        val b = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, CHANNEL) else @Suppress("DEPRECATION") Notification.Builder(this)
        b.setSmallIcon(android.R.drawable.stat_sys_download)
            .setContentTitle(title)
            .setContentText(text)
            .setContentIntent(open)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
        if (Recorder.isRecording) b.setSmallIcon(android.R.drawable.ic_btn_speak_now)
        val p = first?.progress ?: -1f
        if (p >= 0f) b.setProgress(1000, (p * 1000).toInt().coerceIn(0, 1000), false)
        else if (first != null) b.setProgress(0, 0, true)
        if (Build.VERSION.SDK_INT >= 31) b.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
        return b.build()
    }
}

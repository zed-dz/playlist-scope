package com.zeddz.playlistscope

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import org.json.JSONObject
import java.io.File
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale

/**
 * One reminder a day to review, at the time the user picked (off by default). Each alarm sets the next one.
 * It stays quiet on a day when cards were already reviewed.
 */
object Remind {
    private const val CHANNEL = "review"
    private const val ID = 21
    private fun prefs(c: Context) = c.getSharedPreferences("remind", Context.MODE_PRIVATE)
    fun at(c: Context): String = prefs(c).getString("at", "") ?: ""

    fun set(c: Context, at: String, title: String, text: String): Boolean {
        if (at.isNotEmpty() && !Regex("([01]\\d|2[0-3]):[0-5]\\d").matches(at)) return false
        prefs(c).edit().putString("at", at).putString("title", title.take(60)).putString("text", text.take(160)).apply()
        plan(c)
        return at.isEmpty() || c.getSystemService(NotificationManager::class.java).areNotificationsEnabled()
    }

    private fun alarm(c: Context) = PendingIntent.getBroadcast(c, ID, Intent(c, RemindReceiver::class.java),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)

    fun plan(c: Context) {
        val am = c.getSystemService(AlarmManager::class.java)
        am.cancel(alarm(c))
        val (h, m) = at(c).split(":").mapNotNull { it.toIntOrNull() }.takeIf { it.size == 2 } ?: return
        val t = Calendar.getInstance().apply { set(Calendar.HOUR_OF_DAY, h); set(Calendar.MINUTE, m); set(Calendar.SECOND, 0); set(Calendar.MILLISECOND, 0) }
        if (t.timeInMillis <= System.currentTimeMillis()) t.add(Calendar.DAY_OF_YEAR, 1)
        am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, t.timeInMillis, alarm(c))
    }

    private fun doneToday(c: Context): Boolean = try {
        val day = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date())
        (JSONObject(File(c.filesDir, "learn-progress.json").readText()).optJSONObject("days")?.optInt(day) ?: 0) > 0
    } catch (_: Exception) { false }

    fun show(c: Context) {
        if (at(c).isEmpty() || doneToday(c)) return
        val nm = c.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "Daily review", NotificationManager.IMPORTANCE_DEFAULT))
        val open = PendingIntent.getActivity(c, ID, Intent(c, MainActivity::class.java).putExtra("today", true).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val text = prefs(c).getString("text", "") ?: ""
        nm.notify(ID, Notification.Builder(c, CHANNEL).setSmallIcon(R.drawable.ic_remind).setColor(0xFFD9A066.toInt())
            .setContentTitle(prefs(c).getString("title", "Fahm")).setContentText(text)
            .setContentIntent(open).setAutoCancel(true).build())
    }
}

/** The alarm, and the phone's start or a clock change (Android forgets alarms then). */
class RemindReceiver : BroadcastReceiver() {
    override fun onReceive(c: Context, i: Intent) {
        if (i.action == null) Remind.show(c)
        Remind.plan(c)
    }
}

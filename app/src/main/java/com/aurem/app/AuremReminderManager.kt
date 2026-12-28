package com.aurem.app

import android.Manifest
import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject

object AuremReminderManager {
    const val CHANNEL_ID = "aurem_reminders"
    const val PREFS_NAME = "aurem_reminders_prefs"
    const val KEY_ITEMS = "scheduled_reminders_json"
    const val EXTRA_REMINDER_ID = "aurem_reminder_id"
    const val EXTRA_TARGET_MODULE = "aurem_open_module"
    const val EXTRA_TARGET_REF = "aurem_open_ref"
    const val EXTRA_TITLE = "aurem_reminder_title"
    const val EXTRA_BODY = "aurem_reminder_body"

    fun ensureChannel(context: Context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
            if (nm.getNotificationChannel(CHANNEL_ID) == null) {
                val ch = NotificationChannel(
                    CHANNEL_ID,
                    "AUREM Price & Offer Reminders",
                    NotificationManager.IMPORTANCE_HIGH
                ).apply {
                    description = "Scheduled closing and update reminders for Offer Manager and VKF9."
                }
                nm.createNotificationChannel(ch)
            }
        }
    }

    fun hasNotificationPermission(context: Context): Boolean {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                return false
            }
        }
        return NotificationManagerCompat.from(context).areNotificationsEnabled()
    }

    fun canScheduleExact(context: Context): Boolean {
        val am = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return false
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            am.canScheduleExactAlarms()
        } else {
            true
        }
    }

    fun getPermissionStatusJson(context: Context): String {
        val notifGranted = hasNotificationPermission(context)
        val exactAllowed = canScheduleExact(context)
        val needsRuntime = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        return JSONObject().apply {
            put("notificationsEnabled", notifGranted)
            put("needsRuntimePermission", needsRuntime)
            put("exactAlarmsAllowed", exactAllowed)
            put("platform", "android")
        }.toString()
    }

    private fun readAll(context: Context): JSONObject {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val raw = prefs.getString(KEY_ITEMS, "{}") ?: "{}"
        return try {
            JSONObject(raw)
        } catch (_: Exception) {
            JSONObject()
        }
    }

    private fun writeAll(context: Context, map: JSONObject) {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_ITEMS, map.toString())
            .apply()
    }

    private fun pendingIntentFor(context: Context, item: JSONObject): PendingIntent {
        val id = item.optString("id")
        val intent = Intent(context, AuremReminderReceiver::class.java).apply {
            action = "com.aurem.app.ACTION_FIRE_REMINDER"
            putExtra(EXTRA_REMINDER_ID, id)
            putExtra(EXTRA_TARGET_MODULE, item.optString("module", "offers"))
            putExtra(EXTRA_TARGET_REF, item.optString("refId", ""))
            putExtra(EXTRA_TITLE, item.optString("title", "AUREM Reminder"))
            putExtra(EXTRA_BODY, item.optString("body", "Tap to review due items."))
        }
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        return PendingIntent.getBroadcast(context, id.hashCode(), intent, flags)
    }

    private fun armAlarm(context: Context, item: JSONObject): Boolean {
        val am = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return false
        val triggerAt = item.optLong("triggerAtMs", 0L)
        if (triggerAt <= 0L) return false
        val pi = pendingIntentFor(context, item)
        am.cancel(pi)
        return try {
            if (canScheduleExact(context)) {
                am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pi)
                true
            } else {
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pi)
                false
            }
        } catch (_: SecurityException) {
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pi)
            false
        }
    }

    fun schedule(context: Context, jsonStr: String): String {
        val res = JSONObject()
        return try {
            val payload = JSONObject(jsonStr)
            val id = payload.optString("id").trim()
            val triggerAt = payload.optLong("triggerAtMs", 0L)
            if (id.isEmpty()) {
                return res.put("ok", false).put("error", "Missing reminder ID.").toString()
            }
            if (triggerAt <= System.currentTimeMillis() - 1000L) {
                return res.put("ok", false).put("error", "Reminder time must be in the future.").toString()
            }
            ensureChannel(context)
            val stored = JSONObject().apply {
                put("id", id)
                put("module", payload.optString("module", "offers"))
                put("refId", payload.optString("refId", ""))
                put("title", payload.optString("title", "AUREM Reminder"))
                put("body", payload.optString("body", "Tap to open reminder items."))
                put("triggerAtMs", triggerAt)
                put("createdAtMs", System.currentTimeMillis())
            }
            val map = readAll(context)
            map.put(id, stored)
            writeAll(context, map)
            val exact = armAlarm(context, stored)
            val notifOk = hasNotificationPermission(context)
            val msg = when {
                !notifOk -> "Reminder saved, but notification permission is disabled. Enable notifications in Android Settings."
                exact -> "Reminder scheduled."
                else -> "Reminder scheduled (approximate time — allow Alarms & reminders for exact timing)."
            }
            res.put("ok", true)
                .put("id", id)
                .put("exact", exact)
                .put("notificationsEnabled", notifOk)
                .put("mode", if (exact) "exact" else "inexact")
                .put("message", msg)
                .toString()
        } catch (e: Exception) {
            res.put("ok", false).put("error", e.localizedMessage ?: "Failed to schedule reminder.").toString()
        }
    }

    fun cancel(context: Context, id: String): String {
        val cleanId = id.trim()
        if (cleanId.isEmpty()) return JSONObject().put("ok", false).put("error", "Missing reminder ID.").toString()
        val map = readAll(context)
        val existing = map.optJSONObject(cleanId)
        val am = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
        if (am != null) {
            val dummy = existing ?: JSONObject().put("id", cleanId)
            am.cancel(pendingIntentFor(context, dummy))
        }
        map.remove(cleanId)
        writeAll(context, map)
        return JSONObject().put("ok", true).put("id", cleanId).toString()
    }

    fun removeRecordAfterFire(context: Context, id: String) {
        if (id.isBlank()) return
        val map = readAll(context)
        if (map.has(id)) {
            map.remove(id)
            writeAll(context, map)
        }
    }

    fun listJson(context: Context): String {
        val map = readAll(context)
        val arr = JSONArray()
        val keys = map.keys()
        while (keys.hasNext()) {
            val k = keys.next()
            map.optJSONObject(k)?.let { arr.put(it) }
        }
        return arr.toString()
    }

    fun rescheduleAll(context: Context) {
        ensureChannel(context)
        val map = readAll(context)
        val now = System.currentTimeMillis()
        val next = JSONObject()
        val keys = map.keys()
        while (keys.hasNext()) {
            val k = keys.next()
            val item = map.optJSONObject(k) ?: continue
            val triggerAt = item.optLong("triggerAtMs", 0L)
            if (triggerAt > now) {
                armAlarm(context, item)
                next.put(k, item)
            }
        }
        writeAll(context, next)
    }

    fun showNotification(context: Context, id: String, module: String, refId: String, title: String, body: String) {
        ensureChannel(context)
        if (!hasNotificationPermission(context)) return
        val openIntent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra(EXTRA_TARGET_MODULE, module)
            putExtra(EXTRA_TARGET_REF, refId)
        }
        val contentPi = PendingIntent.getActivity(
            context,
            (module + ":" + id).hashCode(),
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val notification = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(title.ifBlank { "AUREM Reminder" })
            .setContentText(body.ifBlank { "Tap to review due items." })
            .setStyle(NotificationCompat.BigTextStyle().bigText(body.ifBlank { "Tap to review due items." }))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(contentPi)
            .build()
        try {
            NotificationManagerCompat.from(context).notify(id.hashCode(), notification)
        } catch (_: SecurityException) {
        }
    }
}

class AuremReminderReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val id = intent.getStringExtra(AuremReminderManager.EXTRA_REMINDER_ID).orEmpty()
        val module = intent.getStringExtra(AuremReminderManager.EXTRA_TARGET_MODULE).orEmpty().ifBlank { "offers" }
        val refId = intent.getStringExtra(AuremReminderManager.EXTRA_TARGET_REF).orEmpty()
        val title = intent.getStringExtra(AuremReminderManager.EXTRA_TITLE).orEmpty()
        val body = intent.getStringExtra(AuremReminderManager.EXTRA_BODY).orEmpty()
        AuremReminderManager.showNotification(context, id, module, refId, title, body)
        AuremReminderManager.removeRecordAfterFire(context, id)
    }
}

class AuremReminderBootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_BOOT_COMPLETED) {
            AuremReminderManager.rescheduleAll(context)
        }
    }
}

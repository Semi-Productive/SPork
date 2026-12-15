package com.superproductivity.superproductivity.widget

import android.content.Context
import android.content.SharedPreferences
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

/**
 * SharedPreferences-backed queue for persisting snooze events from notification actions.
 * Stores {id, taskId, newRemindAt, reminderType, at} so the frontend can update NgRx state
 * on next app open — a deadline snooze must move the deadline reminder, not the task schedule.
 *
 * The receiver has already moved the alarm, so an event must outlive the process
 * until its op is written. Angular reads with peekJson() and removes one entry with
 * acknowledge() once its op is written or it skipped the entry, as for
 * [ReminderDoneQueue]. getAndClear() remains for legacy online-mode installs, whose
 * remote web app may predate acknowledge(); it ignores the extra fields.
 */
object ReminderSnoozeQueue {
    private const val PREFS_NAME = "SuperProductivityReminderSnooze"
    private const val KEY_SNOOZE_EVENTS = "SNOOZE_EVENTS"

    private fun getPrefs(context: Context): SharedPreferences {
        return context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    }

    @Synchronized
    fun addSnoozeEvent(context: Context, taskId: String, newRemindAt: Long, reminderType: String) {
        val prefs = getPrefs(context)
        val existing = prefs.getString(KEY_SNOOZE_EVENTS, null)
        val array = if (existing != null) JSONArray(existing) else JSONArray()
        val entry = JSONObject().apply {
            put(ReminderQueueEntries.KEY_ID, UUID.randomUUID().toString())
            put("taskId", taskId)
            put("newRemindAt", newRemindAt)
            put("reminderType", reminderType)
            put("at", System.currentTimeMillis())
        }
        array.put(entry)
        prefs.edit().putString(KEY_SNOOZE_EVENTS, array.toString()).commit()
    }

    /** @return JSON array of events, each with an `id`, oldest first, or null if empty. */
    @Synchronized
    fun peekJson(context: Context): String? {
        val data = getPrefs(context).getString(KEY_SNOOZE_EVENTS, null) ?: return null
        return withIds(data) ?: data
    }

    /** Removes the event with [id]: Angular has written its op, or skipped it. */
    @Synchronized
    fun acknowledge(context: Context, id: String) {
        val prefs = getPrefs(context)
        val queueJson = prefs.getString(KEY_SNOOZE_EVENTS, null) ?: return
        val remaining = withoutAcknowledged(queueJson, id)
        val editor = prefs.edit()
        if (remaining == null) {
            editor.remove(KEY_SNOOZE_EVENTS)
        } else {
            editor.putString(KEY_SNOOZE_EVENTS, remaining)
        }
        editor.commit()
    }

    @Synchronized
    fun getAndClear(context: Context): String? {
        val prefs = getPrefs(context)
        val data = prefs.getString(KEY_SNOOZE_EVENTS, null)
        if (data != null) {
            prefs.edit().remove(KEY_SNOOZE_EVENTS).commit()
        }
        return data
    }

    /** @return [queueJson] with an id on every event, or null if it is unreadable. */
    internal fun withIds(queueJson: String): String? =
        ReminderQueueEntries.withIds(queueJson, ::withLegacyId)?.toString()

    internal fun withoutAcknowledged(queueJson: String, ackedId: String): String? =
        ReminderQueueEntries.withoutAcknowledged(queueJson, ackedId, ::withLegacyId)

    /**
     * An event queued before events had an id gets one from its content: two
     * such events with the same target are one intent.
     */
    private fun withLegacyId(item: Any): JSONObject? {
        if (item !is JSONObject) return null
        val taskId = item.opt("taskId") as? String ?: return null
        val newRemindAt = item.opt("newRemindAt") as? Number ?: return null
        val reminderType = item.optString("reminderType")
        return item.put(
            ReminderQueueEntries.KEY_ID,
            "${ReminderQueueEntries.LEGACY_ID_PREFIX}$taskId:${newRemindAt.toLong()}:$reminderType",
        )
    }
}

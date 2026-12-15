package com.superproductivity.superproductivity.widget

import android.content.Context
import android.content.SharedPreferences
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

/**
 * SharedPreferences-backed queue for persisting "Done" taps from notification actions.
 * Accumulates `{id, taskId, at}` entries (multiple done presses before app opens) as a
 * JSON array.
 *
 * The receiver has already dismissed the notification and cancelled the task's
 * alarms, so a tap must outlive the process until its op is written. Angular
 * reads with peekJson() and removes one entry with acknowledge() once its op is
 * written or it skipped the entry (task gone or already done)
 * (docs/plans/2026-10-30-narrow-mobile-background-sync.md § 10, R1).
 * getAndClear() remains for legacy online-mode installs, whose remote web app
 * may predate acknowledge(); it returns the old shape, an array of task ids.
 */
object ReminderDoneQueue {
    private const val PREFS_NAME = "SuperProductivityReminderDone"
    private const val KEY_DONE_TASKS = "DONE_TASK_IDS"
    private const val KEY_TASK_ID = "taskId"

    private fun getPrefs(context: Context): SharedPreferences {
        return context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    }

    @Synchronized
    fun addTaskId(context: Context, taskId: String) {
        val prefs = getPrefs(context)
        val existing = prefs.getString(KEY_DONE_TASKS, null)
        val array = if (existing != null) JSONArray(existing) else JSONArray()
        val entry = JSONObject().apply {
            put(ReminderQueueEntries.KEY_ID, UUID.randomUUID().toString())
            put(KEY_TASK_ID, taskId)
            put("at", System.currentTimeMillis())
        }
        array.put(entry)
        prefs.edit().putString(KEY_DONE_TASKS, array.toString()).commit()
    }

    /** @return JSON array of `{id, taskId}` entries, oldest first, or null if empty. */
    @Synchronized
    fun peekJson(context: Context): String? {
        val data = getPrefs(context).getString(KEY_DONE_TASKS, null) ?: return null
        return withIds(data) ?: data
    }

    /** Removes the entry with [id]: Angular has written its op, or skipped it. */
    @Synchronized
    fun acknowledge(context: Context, id: String) {
        val prefs = getPrefs(context)
        val queueJson = prefs.getString(KEY_DONE_TASKS, null) ?: return
        val remaining = withoutAcknowledged(queueJson, id)
        val editor = prefs.edit()
        if (remaining == null) {
            editor.remove(KEY_DONE_TASKS)
        } else {
            editor.putString(KEY_DONE_TASKS, remaining)
        }
        editor.commit()
    }

    /** @return JSON array of task ids (the shape before acknowledge()), or null if empty. */
    @Synchronized
    fun getAndClear(context: Context): String? {
        val prefs = getPrefs(context)
        val data = prefs.getString(KEY_DONE_TASKS, null)
        if (data != null) {
            prefs.edit().remove(KEY_DONE_TASKS).commit()
        }
        return data?.let { toTaskIds(it) ?: it }
    }

    /** @return [queueJson] with an id on every entry, or null if it is unreadable. */
    internal fun withIds(queueJson: String): String? =
        ReminderQueueEntries.withIds(queueJson, ::withLegacyId)?.toString()

    /** @return the task ids of [queueJson]'s entries, or null if it is unreadable. */
    internal fun toTaskIds(queueJson: String): String? {
        val entries = ReminderQueueEntries.withIds(queueJson, ::withLegacyId) ?: return null
        val taskIds = JSONArray()
        for (i in 0 until entries.length()) {
            val taskId = entries.getJSONObject(i).optString(KEY_TASK_ID)
            if (taskId.isNotEmpty()) taskIds.put(taskId)
        }
        return taskIds.toString()
    }

    internal fun withoutAcknowledged(queueJson: String, ackedId: String): String? =
        ReminderQueueEntries.withoutAcknowledged(queueJson, ackedId, ::withLegacyId)

    /**
     * A tap queued before entries had an id is a bare task id. Its id comes
     * from the task id: two such taps of one task are one intent.
     */
    private fun withLegacyId(item: Any): JSONObject? {
        if (item !is String) return null
        return JSONObject()
            .put(ReminderQueueEntries.KEY_ID, ReminderQueueEntries.LEGACY_ID_PREFIX + item)
            .put(KEY_TASK_ID, item)
    }
}

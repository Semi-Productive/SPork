package com.superproductivity.superproductivity.widget

import org.json.JSONArray
import org.json.JSONObject

/**
 * Read and acknowledge logic shared by [ReminderDoneQueue] and
 * [ReminderSnoozeQueue]: a JSON array of entries, each with an `id` the app
 * acknowledges once the entry's op is written.
 */
internal object ReminderQueueEntries {
    const val KEY_ID = "id"

    /** Prefix of the id derived for an entry queued before entries had one. */
    const val LEGACY_ID_PREFIX = "legacy:"

    /**
     * @return the entries of [queueJson], oldest first, each with an id, or
     * null if it is unreadable. [withLegacyId] gives an element without an id
     * (queued by an app version before acknowledge) a stable id derived from
     * its content, so every read returns the same one; null drops it.
     */
    fun withIds(queueJson: String, withLegacyId: (Any) -> JSONObject?): JSONArray? {
        val queue = try {
            JSONArray(queueJson)
        } catch (e: Exception) {
            return null
        }
        val entries = JSONArray()
        for (i in 0 until queue.length()) {
            val item = queue.opt(i) ?: continue
            val entry = if (item is JSONObject && item.opt(KEY_ID) is String) {
                item
            } else {
                withLegacyId(item)
            }
            if (entry != null) entries.put(entry)
        }
        return entries
    }

    /**
     * @return [queueJson] without the entries with [ackedId], or null if none
     * remain. Unreadable input removes nothing.
     */
    fun withoutAcknowledged(
        queueJson: String,
        ackedId: String,
        withLegacyId: (Any) -> JSONObject?,
    ): String? {
        val entries = withIds(queueJson, withLegacyId) ?: return queueJson
        val remaining = JSONArray()
        for (i in 0 until entries.length()) {
            val entry = entries.getJSONObject(i)
            if (entry.optString(KEY_ID) != ackedId) remaining.put(entry)
        }
        return if (remaining.length() == 0) null else remaining.toString()
    }
}

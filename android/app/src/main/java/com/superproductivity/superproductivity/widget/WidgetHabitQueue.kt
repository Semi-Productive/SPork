package com.superproductivity.superproductivity.widget

import android.content.Context
import android.content.SharedPreferences
import org.json.JSONObject

/**
 * SharedPreferences-backed queue of pending habit ticks from widget taps, stored
 * as a JSON object map `{"<habitId>|<dayStr>": targetIsDone}`. The last tap per
 * habit and day wins, so ticking and un-ticking before the app runs collapses
 * into a single (or no-op) change. Modelled on [WidgetDoneQueue]: the widget only
 * peek()s to overlay pending ticks, Angular reads with peekJson() and removes
 * entries with acknowledge() once their ops are written.
 *
 * Alongside, it keeps when each entry was last ticked done, `{key: epochMs}`, for
 * the five-second grace before a ticked row disappears. That map is native-only.
 *
 * The prefs file is excluded from Android backup and device transfer: a dated
 * tick restored onto another device would be applied there.
 */
object WidgetHabitQueue {
    private const val PREFS_NAME = "SuperProductivityWidgetHabits"
    private const val KEY_TARGETS = "WIDGET_HABIT_TARGETS"
    private const val KEY_TAP_TIMES = "WIDGET_HABIT_TAP_TIMES"

    private fun getPrefs(context: Context): SharedPreferences {
        return context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    }

    private fun readJson(prefs: SharedPreferences, key: String): JSONObject =
        prefs.getString(key, null)?.let {
            try {
                JSONObject(it)
            } catch (e: Exception) {
                JSONObject()
            }
        } ?: JSONObject()

    /** Queue key for one habit on one day. */
    fun key(habitId: String, dayStr: String): String = "$habitId|$dayStr"

    /** @return (habitId, dayStr), split at the last `|`, or null if there is none. */
    fun parseKey(key: String): Pair<String, String>? {
        val i = key.lastIndexOf('|')
        if (i <= 0 || i == key.length - 1) return null
        return key.substring(0, i) to key.substring(i + 1)
    }

    @Synchronized
    fun setTarget(context: Context, habitId: String, dayStr: String, isDone: Boolean) {
        val k = key(habitId, dayStr)
        val prefs = getPrefs(context)
        val map = readJson(prefs, KEY_TARGETS)
        map.put(k, isDone)
        val tapTimes = readJson(prefs, KEY_TAP_TIMES)
        if (isDone) {
            tapTimes.put(k, System.currentTimeMillis())
        } else {
            tapTimes.remove(k)
        }
        // commit (not apply): the enqueue runs in a short-lived broadcast, the process
        // may be killed right after — the tap must survive that.
        prefs.edit()
            .putString(KEY_TARGETS, map.toString())
            .putString(KEY_TAP_TIMES, tapTimes.toString())
            .commit()
    }

    /** Non-clearing read used to overlay pending ticks at widget render time. */
    @Synchronized
    fun peek(context: Context): Map<String, Boolean> {
        val data = getPrefs(context).getString(KEY_TARGETS, null) ?: return emptyMap()
        return try {
            val map = JSONObject(data)
            map.keys().asSequence().associateWith { map.getBoolean(it) }
        } catch (e: Exception) {
            emptyMap()
        }
    }

    /** Tick times still inside their grace period. Expired entries are dropped from storage. */
    @Synchronized
    fun peekTapTimes(context: Context): Map<String, Long> {
        val prefs = getPrefs(context)
        val stored = readJson(prefs, KEY_TAP_TIMES)
        val active = activeTapTimes(stored, System.currentTimeMillis())
        if (active.size != stored.length()) {
            val editor = prefs.edit()
            if (active.isEmpty()) {
                editor.remove(KEY_TAP_TIMES)
            } else {
                editor.putString(KEY_TAP_TIMES, JSONObject(active).toString())
            }
            editor.commit()
        }
        return active
    }

    internal fun activeTapTimes(stored: JSONObject, nowMs: Long): Map<String, Long> =
        stored.keys().asSequence()
            .associateWith { stored.optLong(it, 0L) }
            .filterValues { WidgetData.isInDoneGrace(it, nowMs) }

    /** @return JSON object string `{"<habitId>|<dayStr>": targetIsDone}`, or null if empty. */
    @Synchronized
    fun peekJson(context: Context): String? =
        getPrefs(context).getString(KEY_TARGETS, null)

    /**
     * Removes the entries Angular has written to its op log. An entry tapped
     * again to another target since that read stays queued.
     */
    @Synchronized
    fun acknowledge(context: Context, ackedJson: String) {
        val prefs = getPrefs(context)
        val queueJson = prefs.getString(KEY_TARGETS, null) ?: return
        val remaining = WidgetDoneQueue.withoutAcknowledged(queueJson, ackedJson)
        // Tap times stay: the push that follows must not cut the grace period short.
        val editor = prefs.edit()
        if (remaining == null) {
            editor.remove(KEY_TARGETS)
        } else {
            editor.putString(KEY_TARGETS, remaining)
        }
        editor.commit()
    }
}

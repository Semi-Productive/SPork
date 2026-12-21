package com.superproductivity.superproductivity.widget

import org.json.JSONArray
import org.json.JSONObject

/**
 * What the widget's quick add sheet picked, as the capture's `picks` object (see
 * `QuickAddPicks` in quick-add-capture.ts, which reads it on import). The project is
 * not here: it stays the capture's root `projectId`.
 *
 * Unset fields are left out of the JSON and never written as null, because
 * `optString` reads null as "null". Pick values can be user content (tag ids): never log them.
 */
data class QuickAddPicks(
    /** 'YYYY-MM-DD' logical day; null = No date. */
    val day: String? = null,
    /** 'HH:MM' clock time on [day]. Meaningless without a day. */
    val time: String? = null,
    val remindOption: String? = null,
    val repeat: String? = null,
    val tagIds: List<String> = emptyList(),
    /** 1 Low, 2 Medium, 3 High. */
    val priority: Int? = null,
) {

    fun toJson(): JSONObject {
        val o = JSONObject()
        day?.let { o.put("day", it) }
        // a time means nothing without its day
        if (day != null) time?.let { o.put("time", it) }
        remindOption?.let { o.put("remindOption", it) }
        repeat?.let { o.put("repeat", it) }
        if (tagIds.isNotEmpty()) o.put("tagIds", JSONArray(tagIds))
        priority?.let { o.put("priority", it) }
        return o
    }

    companion object {
        // the values of TaskReminderOptionId and of the repeat presets the sheet offers
        private val REMIND_OPTIONS =
            setOf("DoNotRemind", "AtStart", "m5", "m10", "m15", "m30", "h1", "d1", "d3", "w1")
        private val REPEAT_PRESETS = setOf(
            "DAILY", "WEEKLY_CURRENT_WEEKDAY", "MONTHLY_CURRENT_DATE", "MONTHLY_FIRST_DAY",
            "MONTHLY_LAST_DAY", "MONTHLY_NTH_WEEKDAY", "MONDAY_TO_FRIDAY", "YEARLY_CURRENT_DATE",
        )
        private val TIME = Regex("^([01]\\d|2[0-3]):[0-5]\\d$")
        private val DAY = Regex("^\\d{4}-\\d{2}-\\d{2}$")
        private val DAYS_IN_MONTH = intArrayOf(31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31)

        /** Reads a `picks` object, dropping each invalid field on its own. */
        fun fromJson(o: JSONObject?): QuickAddPicks {
            if (o == null) return QuickAddPicks()
            val day = (o.opt("day") as? String)?.takeIf { isValidDay(it) }
            val time = if (day == null) null
            else (o.opt("time") as? String)?.takeIf { TIME.matches(it) }
            val remind = (o.opt("remindOption") as? String)?.takeIf { it in REMIND_OPTIONS }
            val repeat = (o.opt("repeat") as? String)?.takeIf { it in REPEAT_PRESETS }
            val priority = (o.opt("priority") as? Number)?.let { n ->
                n.toInt().takeIf { it in 1..3 && it.toDouble() == n.toDouble() }
            }
            val tags = (o.opt("tagIds") as? JSONArray)?.let { arr ->
                (0 until arr.length()).mapNotNull { arr.opt(it) as? String }
            } ?: emptyList()
            return QuickAddPicks(day, time, remind, repeat, tags, priority)
        }

        /** The shape and the real Gregorian day, as isValidDBDateStr in the app. */
        internal fun isValidDay(s: String): Boolean {
            if (!DAY.matches(s)) return false
            val y = s.substring(0, 4).toInt()
            val m = s.substring(5, 7).toInt()
            val d = s.substring(8, 10).toInt()
            if (m < 1 || m > 12 || d < 1) return false
            val leap = y % 4 == 0 && (y % 100 != 0 || y % 400 == 0)
            val max = if (m == 2 && leap) 29 else DAYS_IN_MONTH[m - 1]
            return d <= max
        }
    }
}

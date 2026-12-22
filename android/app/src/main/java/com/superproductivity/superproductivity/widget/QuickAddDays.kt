package com.superproductivity.superproductivity.widget

import org.json.JSONObject
import java.util.Calendar
import java.util.GregorianCalendar
import java.util.Locale
import java.util.TimeZone

/**
 * Day math for the widget's quick add sheet. Days are 'YYYY-MM-DD' strings the app
 * supplied; weekdays use `Date.getDay()` numbering (0 = Sunday), as the snapshot's
 * `firstDayOfWeek` does.
 *
 * [today] is where native applies the start-of-day offset, a named exception to the
 * widget contract (docs/android-home-screen-widget.md); the date dialog's default time
 * asks it too.
 */
object QuickAddDays {

    private val DAY = Regex("^\\d{4}-\\d{2}-\\d{2}$")

    /**
     * The active day's `dayStr` while the snapshot covers [nowMs], the same day
     * `WidgetTodayRows.currentHabitDay` uses. Past the last entry, or without a
     * readable snapshot, the local date of `now − offset`.
     */
    fun today(snapshotRoot: JSONObject?, offsetMs: Long, nowMs: Long, tz: TimeZone): String {
        if (snapshotRoot != null && snapshotRoot.optInt("v", -1) == WidgetData.SUPPORTED_VERSION) {
            val day = WidgetData.activeDay(snapshotRoot, nowMs)
            val validUntil = day.optLong("validUntil", 0L)
            val isStale = validUntil > 0L && nowMs >= validUntil
            // isNull: optString maps JSON null to the string "null".
            val dayStr = if (day.isNull("dayStr")) null else day.optString("dayStr")
            if (!isStale && dayStr != null && DAY.matches(dayStr)) return dayStr
        }
        val cal = calendar(tz).apply { timeInMillis = nowMs - offsetMs }
        return format(cal.get(Calendar.YEAR), cal.get(Calendar.MONTH), cal.get(Calendar.DAY_OF_MONTH))
    }

    fun plusDays(day: String, n: Int): String {
        val cal = parse(day).apply { add(Calendar.DAY_OF_MONTH, n) }
        return format(cal.get(Calendar.YEAR), cal.get(Calendar.MONTH), cal.get(Calendar.DAY_OF_MONTH))
    }

    /** The next first day of the week after [day]: 1 to 7 days on. */
    fun nextWeek(day: String, firstDayOfWeek: Int): String {
        val n = ((firstDayOfWeek - weekday(day) + 7) % 7).takeIf { it > 0 } ?: 7
        return plusDays(day, n)
    }

    /** The 1st of the next month. */
    fun nextMonth(day: String): String {
        val cal = parse(day)
        cal.set(Calendar.DAY_OF_MONTH, 1)
        cal.add(Calendar.MONTH, 1)
        return format(cal.get(Calendar.YEAR), cal.get(Calendar.MONTH), 1)
    }

    /** 0 = Sunday. */
    fun weekday(day: String): Int = (parse(day).get(Calendar.DAY_OF_WEEK) + 6) % 7

    fun dayOfMonth(day: String): Int = parse(day).get(Calendar.DAY_OF_MONTH)

    /** Which weekday of its month [day] is, the 5th counted as the 4th. */
    fun ordinalOfWeekday(day: String): Int = minOf((dayOfMonth(day) - 1) / 7 + 1, 4)

    private fun calendar(tz: TimeZone): GregorianCalendar =
        // Gregorian and Locale.ROOT: a Thai default locale would give Buddhist-era years.
        GregorianCalendar(tz, Locale.ROOT)

    private fun parse(day: String, tz: TimeZone = TimeZone.getTimeZone("UTC")): GregorianCalendar {
        val y = day.substring(0, 4).toInt()
        val m = day.substring(5, 7).toInt()
        val d = day.substring(8, 10).toInt()
        return calendar(tz).apply {
            clear()
            set(y, m - 1, d, 0, 0, 0)
        }
    }

    private fun format(year: Int, month: Int, dayOfMonth: Int): String =
        String.format(Locale.ROOT, "%04d-%02d-%02d", year, month + 1, dayOfMonth)
}

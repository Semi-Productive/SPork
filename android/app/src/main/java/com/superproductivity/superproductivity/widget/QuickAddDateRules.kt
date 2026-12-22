package com.superproductivity.superproductivity.widget

import java.text.DateFormatSymbols
import java.util.Calendar
import java.util.GregorianCalendar
import java.util.Locale
import java.util.TimeZone

/**
 * The quick add date dialog's rules (design §2.2, §4.6), free of Android classes so
 * JUnit covers them. Each function returns the new picks; the dialog applies them as
 * the user changes a field.
 */
object QuickAddDateRules {

    /** The reminder options in the app's order. */
    private val REMIND_OPTIONS =
        listOf("DoNotRemind", "AtStart", "m5", "m10", "m15", "m30", "h1", "d1", "d3", "w1")

    /** Leads a repeat config cannot hold (#11816). */
    private val LONG_LEADS = setOf("d1", "d3", "w1")

    private const val LONG_LEAD_CAP = "h1"
    private const val DEFAULT_TIME = "09:00"

    /** Picks a day (or No date with null). A day keeps the time; No date clears the whole date. */
    fun withDay(picks: QuickAddPicks, day: String?): QuickAddPicks =
        if (day == null) picks.copy(day = null, time = null, remindOption = null, repeat = null)
        else picks.copy(day = day)

    /**
     * Sets or clears (null) the time. A time without a day sets [today]. A new time starts
     * on the picked reminder, else on [defaultRemind]; clearing it clears the reminder.
     */
    fun withTime(picks: QuickAddPicks, time: String?, today: String, defaultRemind: String): QuickAddPicks {
        if (time == null) return picks.copy(time = null, remindOption = null)
        val remind = picks.remindOption ?: startingRemind(defaultRemind, picks.repeat != null)
        return picks.copy(day = picks.day ?: today, time = time, remindOption = remind)
    }

    /** Picks a preset (or "does not repeat" with null). A repeat without a day sets [today]. */
    fun withRepeat(picks: QuickAddPicks, preset: String?, today: String): QuickAddPicks {
        if (preset == null) return picks.copy(repeat = null)
        return picks.copy(
            day = picks.day ?: today,
            repeat = preset,
            remindOption = picks.remindOption?.let { startingRemind(it, true) }
        )
    }

    /** The reminder options on offer; no long leads while repeating. */
    fun remindChoices(isRepeating: Boolean): List<String> =
        if (isRepeating) REMIND_OPTIONS.filter { it !in LONG_LEADS } else REMIND_OPTIONS

    /** [option], or 1 hour when it is a long lead and the task repeats. */
    fun startingRemind(option: String, isRepeating: Boolean): String =
        if (isRepeating && option in LONG_LEADS) LONG_LEAD_CAP else option

    /**
     * The time a time pick starts on: the next full hour when [day] is [today] and that
     * hour is still on today, the logical day of [offsetMs] (so with a 04:00 day start,
     * 00:00 is still on it and 04:00 is not), else 09:00.
     */
    fun defaultTime(day: String, today: String, nowMs: Long, offsetMs: Long, tz: TimeZone): String {
        if (day != today) return DEFAULT_TIME
        val next = GregorianCalendar(tz, Locale.ROOT).apply {
            timeInMillis = nowMs
            add(Calendar.HOUR_OF_DAY, 1)
            set(Calendar.MINUTE, 0)
            set(Calendar.SECOND, 0)
            set(Calendar.MILLISECOND, 0)
        }
        if (QuickAddDays.today(null, offsetMs, next.timeInMillis, tz) != today) return DEFAULT_TIME
        return String.format(Locale.ROOT, "%02d:00", next.get(Calendar.HOUR_OF_DAY))
    }

    /**
     * The calendar's earliest day: [today], or the picked day when it is earlier, so a
     * restored past day can still be shown. Never written back as a pick.
     */
    fun calendarMinDay(today: String, pickedDay: String?): String =
        if (pickedDay != null && pickedDay < today) pickedDay else today

    /** The `en.json` repeat texts, as format strings the activity reads from resources. */
    data class RepeatTexts(
        val daily: String,
        val mondayToFriday: String,
        val weeklyOn: String,
        val monthlyOnDay: String,
        val monthlyFirstDay: String,
        val monthlyLastDay: String,
        val monthlyNthWeekday: String,
        val yearlyOn: String,
        /** first, second, third, fourth */
        val ordinals: List<String>,
    )

    /** The eight presets in the app's order, labelled for [day]. */
    fun repeatLabels(day: String, locale: Locale, texts: RepeatTexts): List<Pair<String, String>> {
        val weekday = DateFormatSymbols.getInstance(locale).weekdays[QuickAddDays.weekday(day) + 1]
        val dayOfMonth = QuickAddDays.dayOfMonth(day).toString()
        val ordinal = texts.ordinals[QuickAddDays.ordinalOfWeekday(day) - 1]
        val dayAndMonth = "$dayOfMonth/${day.substring(5, 7).toInt()}"
        return listOf(
            "DAILY" to texts.daily,
            "MONDAY_TO_FRIDAY" to texts.mondayToFriday,
            "WEEKLY_CURRENT_WEEKDAY" to String.format(locale, texts.weeklyOn, weekday),
            "MONTHLY_CURRENT_DATE" to String.format(locale, texts.monthlyOnDay, dayOfMonth),
            "MONTHLY_FIRST_DAY" to texts.monthlyFirstDay,
            "MONTHLY_LAST_DAY" to texts.monthlyLastDay,
            "MONTHLY_NTH_WEEKDAY" to String.format(locale, texts.monthlyNthWeekday, ordinal, weekday),
            "YEARLY_CURRENT_DATE" to String.format(locale, texts.yearlyOn, dayAndMonth),
        )
    }

    /** The label of [preset] for [day], null for no repeat or an unknown preset. */
    fun repeatLabel(preset: String?, day: String, locale: Locale, texts: RepeatTexts): String? =
        preset?.let { p -> repeatLabels(day, locale, texts).firstOrNull { it.first == p }?.second }
}

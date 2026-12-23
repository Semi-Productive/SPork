package com.superproductivity.superproductivity.widget

import com.superproductivity.superproductivity.service.BackgroundReminderSettingsStore
import java.util.TimeZone

/**
 * The reminder a quick add rings before its import (design §4.13). This file holds
 * the pure decisions; arming the alarm lives with them in a later step.
 */
object QuickAddReminder {

    /** The notification and alarm type of a reminder armed from the widget. */
    const val TYPE = "QUICK_ADD"

    private const val MINUTE_MS = 60_000L
    private const val HOUR_MS = 60 * MINUTE_MS

    /**
     * The instant the reminder rings, or null when it must not be armed: no day or
     * time, no lead or DoNotRemind, or a trigger that is not in the future.
     *
     * With a repeat, the alarm comes only when the first instance is certainly the
     * picked day (see [repeatCertainlyStartsOnPick]), and a lead longer than an hour
     * is capped at an hour; otherwise the reminder comes with the import.
     */
    fun triggerAtMs(picks: QuickAddPicks, offsetMs: Long, nowMs: Long, tz: TimeZone): Long? {
        val day = picks.day ?: return null
        val time = picks.time ?: return null
        val option = picks.remindOption ?: return null
        val due = QuickAddDays.dueAtMs(day, time, offsetMs, tz)
        val remindAt = QuickAddDays.remindAtMs(due, option) ?: return null

        val repeat = picks.repeat
        val trigger = if (repeat == null) {
            remindAt
        } else {
            if (!repeatCertainlyStartsOnPick(repeat, day)) return null
            maxOf(remindAt, due - HOUR_MS)
        }
        return trigger.takeIf { it > nowMs }
    }

    /** False when reminders are disabled, or when the system blocks notifications. */
    fun shouldArm(settings: BackgroundReminderSettingsStore.Settings, notificationsEnabled: Boolean): Boolean =
        !settings.isDisabled && notificationsEnabled

    /**
     * Whether the repeat's first instance is the picked [day]. Unknown presets return
     * false, so an unrecognised repeat is never armed early.
     */
    private fun repeatCertainlyStartsOnPick(repeat: String, day: String): Boolean = when (repeat) {
        "DAILY", "WEEKLY_CURRENT_WEEKDAY", "MONTHLY_CURRENT_DATE", "YEARLY_CURRENT_DATE" -> true
        // Monday to Friday: the weekday numbering is 0 = Sunday, so 1..5 are Mon..Fri.
        "MONDAY_TO_FRIDAY" -> QuickAddDays.weekday(day) in 1..5
        "MONTHLY_NTH_WEEKDAY" -> QuickAddDays.dayOfMonth(day) <= 28
        "MONTHLY_FIRST_DAY" -> QuickAddDays.dayOfMonth(day) == 1
        "MONTHLY_LAST_DAY" -> QuickAddDays.isLastDayOfMonth(day)
        else -> false
    }
}

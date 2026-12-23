package com.superproductivity.superproductivity.widget

import android.content.Context
import com.superproductivity.superproductivity.service.BackgroundReminderSettingsStore
import com.superproductivity.superproductivity.service.ReminderNotificationHelper
import com.superproductivity.superproductivity.service.SuperSyncBackgroundProvider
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
     * Schedules the ring for [captureId] at [triggerAtMs]. The notification id is the
     * capture's, so the import can take the alarm over or cancel it by that id. The
     * caller has checked [shouldArm]; the ring has no Done or Snooze (see
     * ReminderNotificationHelper.opensTaskOnTap).
     */
    fun arm(context: Context, captureId: String, title: String, triggerAtMs: Long) {
        ReminderNotificationHelper.scheduleReminder(
            context = context,
            notificationId = SuperSyncBackgroundProvider.generateNotificationId(captureId),
            reminderId = captureId,
            relatedId = captureId,
            title = title,
            reminderType = TYPE,
            triggerAtMs = triggerAtMs,
            useAlarmStyle = BackgroundReminderSettingsStore.get(context).useAlarmStyle,
            isOngoing = false,
        )
    }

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

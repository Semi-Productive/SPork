package com.superproductivity.superproductivity.widget

import android.content.Context
import android.util.Log
import androidx.core.app.NotificationManagerCompat
import com.superproductivity.superproductivity.service.ReminderNotificationHelper
import com.superproductivity.superproductivity.service.SuperSyncBackgroundProvider
import com.superproductivity.superproductivity.service.deadlineReminderIdOf
import com.superproductivity.superproductivity.service.dueDayReminderIdOf

// A task ticked done on the widget waits in [WidgetDoneQueue] until the app
// runs, which can be hours; its reminders must not ring meanwhile. SPork-only:
// kept apart so upstream's widget and reminder files gain just a call each.

private const val TAG = "WidgetTickReminders"

/**
 * A task ticked done on the widget whose tick is still queued for the app:
 * none of its reminders ring, as the app drops a done task's reminder,
 * deadline and due-date alarms once it applies the tick. Decided when the
 * alarm fires (ReminderAlarmReceiver), like the tracked-task check (#6823),
 * so a tick undone on the widget leaves the alarms armed.
 *
 * @param widgetTargets the queue's `{taskId: targetIsDone}`, last tap per task
 */
internal fun isReminderForWidgetDoneTask(
    relatedId: String,
    widgetTargets: Map<String, Boolean>,
): Boolean = widgetTargets[relatedId] == true

/**
 * Dismisses a task's posted reminder notifications (standard, due-day,
 * deadline) on a widget tick to done. Unlike the notification's own Done
 * (cancelRemindersForTask) it cancels no alarm: the tick can still be undone,
 * and [isReminderForWidgetDoneTask] drops an alarm that fires meanwhile.
 */
fun dismissReminderNotificationsForTask(context: Context, taskId: String) {
    val notificationIds = listOf(taskId, dueDayReminderIdOf(taskId), deadlineReminderIdOf(taskId))
        .map { SuperSyncBackgroundProvider.generateNotificationId(it) }
        .toSet()
    try {
        val notificationManager = NotificationManagerCompat.from(context)
        notificationIds.forEach { notificationManager.cancel(it) }
    } catch (e: Exception) {
        Log.w(TAG, "Failed to dismiss reminder notifications", e)
    }
    ReminderNotificationHelper.cancelSummaryIfOrphaned(context, notificationIds)
}

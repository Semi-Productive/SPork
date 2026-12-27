package com.superproductivity.superproductivity.widget

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.util.Log

/**
 * A tap on a Today widget's event row, and each widget's choice of what it opens
 * ([WidgetAgenda.eventTapAction]). SPork's own file, so that upstream changes to
 * [TaskListWidgetProvider], whose receiver hands event taps here, merge cleanly.
 */
internal object WidgetEventTap {
    private const val TAG = "TaskListWidget"

    /** An [EventTapAction] name, with the event's link and day. */
    const val EXTRA_ACTION = "WIDGET_EVENT_ACTION"
    const val EXTRA_URL = "WIDGET_EVENT_URL"
    const val EXTRA_DAY = "WIDGET_EVENT_DAY"

    private const val SCHEDULE_URI = "com.super-productivity.app://schedule"

    /** The widget's pref; removed with the widget ([TaskListWidgetProvider.onDeleted]). */
    fun prefKey(appWidgetId: Int): String = "event_tap_$appWidgetId"

    /** This widget's event tap choice; null is the default ([WidgetAgenda.eventTapAction]). */
    fun pref(context: Context, appWidgetId: Int): String? =
        TaskListWidgetProvider.prefs(context).getString(prefKey(appWidgetId), null)

    fun setPref(context: Context, appWidgetId: Int, pref: String) {
        TaskListWidgetProvider.prefs(context).edit().putString(prefKey(appWidgetId), pref).apply()
    }

    /**
     * A tap on an event row, whose fill-in names the [EventTapAction]. Started
     * from the receiver, not from the update thread, while the tap still allows a
     * launch. No URL is logged.
     */
    fun onTap(context: Context, intent: Intent) {
        val action = intent.getStringExtra(EXTRA_ACTION)
        if (action == EventTapAction.OPEN_URL.name) {
            val url = intent.getStringExtra(EXTRA_URL)
            // Checked again: the click template is mutable.
            if (url != null &&
                WidgetAgenda.eventTapAction(null, url) == EventTapAction.OPEN_URL &&
                openLink(context, url)
            ) {
                return
            }
        }
        try {
            context.startActivity(
                if (action == EventTapAction.OPEN_SCHEDULE.name) {
                    openScheduleIntent(context, intent.getStringExtra(EXTRA_DAY))
                } else {
                    TaskListWidgetProvider.openTodayIntent(context)
                }
            )
        } catch (e: Exception) {
            Log.w(TAG, "Failed to open app from widget event tap", e)
        }
    }

    /**
     * Opens an event's page, on API 30+ in an app made for it (the calendar) rather
     * than a browser where there is one. False when nothing opened it.
     */
    private fun openLink(context: Context, url: String): Boolean {
        // Android matches intent schemes case-sensitively.
        val view = Intent(Intent.ACTION_VIEW, Uri.parse(url).normalizeScheme())
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            try {
                context.startActivity(
                    Intent(view).addFlags(Intent.FLAG_ACTIVITY_REQUIRE_NON_BROWSER)
                )
                return true
            } catch (_: Exception) {
                // Only a browser opens it, or the app for it won't let us start it:
                // the plain view below.
            }
        }
        return try {
            context.startActivity(view)
            true
        } catch (e: Exception) {
            // The class only: the message would carry the URL.
            Log.w(TAG, "Failed to open an event link: ${e.javaClass.simpleName}")
            false
        }
    }

    /** Opens the app's Schedule, or Today where the scheduler is off. */
    private fun openScheduleIntent(context: Context, day: String?): Intent =
        TaskListWidgetProvider.openAppIntent(context).apply {
            action = Intent.ACTION_VIEW
            data = Uri.parse(
                if (day == null) SCHEDULE_URI
                else "com.super-productivity.app://schedule?day=${Uri.encode(day)}"
            )
        }
}

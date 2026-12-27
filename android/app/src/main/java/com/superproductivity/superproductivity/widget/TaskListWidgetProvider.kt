package com.superproductivity.superproductivity.widget

import android.app.AlarmManager
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.format.DateUtils
import android.util.Log
import android.view.View
import android.widget.RemoteViews
import androidx.localbroadcastmanager.content.LocalBroadcastManager
import com.superproductivity.superproductivity.App
import com.superproductivity.superproductivity.CapacitorMainActivity
import com.superproductivity.superproductivity.R
import com.superproductivity.superproductivity.receiver.awaitWithin
import java.util.concurrent.Executors
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.launch

/**
 * Home screen widget listing Today's tasks, or the open tasks of one project (#9518),
 * tag or the Overdue list picked per widget instance (a task checked there stays
 * listed for five seconds),
 * from the `widget_data` KeyValStore snapshot pushed
 * by Angular. Checkbox taps enqueue the task ID in [WidgetDoneQueue]; Angular
 * drains the queue (instantly via the local drain broadcast when alive, otherwise
 * on next resume/cold start).
 *
 * A Today widget also redraws by itself at its next boundary
 * ([WidgetAgenda.nextRenderAt]) and after a clock or time zone change.
 */
class TaskListWidgetProvider : AppWidgetProvider() {

    override fun onUpdate(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetIds: IntArray
    ) {
        updateAsync { updateAll(context, appWidgetManager, appWidgetIds) }
    }

    /** Resized: whether the tracking row fits depends on the height. */
    override fun onAppWidgetOptionsChanged(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetId: Int,
        newOptions: Bundle
    ) {
        updateAsync { updateAll(context, appWidgetManager, intArrayOf(appWidgetId)) }
    }

    override fun onDeleted(context: Context, appWidgetIds: IntArray) {
        super.onDeleted(context, appWidgetIds)
        prefs(context).edit().apply {
            appWidgetIds.forEach {
                remove(selectionKey(it))
                remove(eventTapKey(it))
            }
            apply()
        }
        clearPendingProjectToOpen(context)
    }

    /** The last widget is gone. */
    override fun onDisabled(context: Context) {
        super.onDisabled(context)
        scheduleBoundaryRefresh(context, null)
    }

    override fun onReceive(context: Context, intent: Intent) {
        super.onReceive(context, intent)
        // Our own alarms, and the clock or the time zone being changed.
        if (intent.action == ACTION_DONE_GRACE_REFRESH ||
            intent.action == Intent.ACTION_TIME_CHANGED ||
            intent.action == Intent.ACTION_TIMEZONE_CHANGED
        ) {
            updateAsync { refreshAll(context) }
            return
        }
        if (intent.action != ACTION_CLICK) {
            return
        }
        // A collection view has a single PendingIntent template, so every row
        // outcome arrives here; the fill-in extras decide which one was tapped.
        val taskId = intent.getStringExtra(EXTRA_TASK_ID)
        val habitId = intent.getStringExtra(EXTRA_HABIT_ID)
        when {
            habitId != null -> onHabitTap(context, intent, habitId)

            taskId != null -> {
                // Target state computed at render time from the DISPLAYED state
                // (incl. pending overlay), so repeated taps toggle back and forth.
                val setDone = intent.getBooleanExtra(EXTRA_SET_DONE, true)
                Log.d(TAG, "Toggle done from widget: taskId=$taskId setDone=$setDone")
                WidgetDoneQueue.setTarget(context, taskId, setDone)
                // Re-render so the pending-done overlay shows the checked box. Full
                // refresh, not rows-only: the tap cannot change the blob, but the
                // verdict is a function of *now*, and this is the one interaction that
                // reaches our code while the app process is dead — so a tap on a new
                // day must not redraw rows under a header still claiming "Today".
                refreshAll(context)
                // Contentless "drain now" signal for a live app; Angular always
                // pulls the IDs from the queue itself (single delivery path).
                LocalBroadcastManager.getInstance(context)
                    .sendBroadcast(Intent(ACTION_WIDGET_DONE_DRAIN))
                scheduleDoneGraceRefresh(
                    context,
                    taskId,
                    TASK_GRACE_URI_PREFIX,
                    setDone,
                    WidgetDoneQueue.peekDoneTapTimes(context)[taskId]
                )
                // Last: binder calls that must not hold back the checked box. The
                // alarms stay armed for an undo (see WidgetTickReminders.kt).
                if (setDone) {
                    dismissReminderNotificationsForTask(context, taskId)
                }
            }

            intent.hasExtra(EXTRA_EVENT_ACTION) -> onEventTap(context, intent)

            intent.getBooleanExtra(EXTRA_OPEN_APP, false) -> {
                // Queued before the launch: a blocked background launch is silent
                // (startActivity returns normally), so the entry carries its own
                // timestamp and goes stale instead of hijacking a later app start.
                val projectId = intent.getStringExtra(EXTRA_OPEN_PROJECT_ID)
                if (projectId != null) {
                    queueProjectToOpen(context, projectId)
                }
                try {
                    // A project or tag row is opened through the queued entry above;
                    // a Today or Overdue row opens Today, not whatever the start page is.
                    context.startActivity(
                        if (projectId != null) openAppIntent(context) else openTodayIntent(context)
                    )
                    if (projectId != null) {
                        LocalBroadcastManager.getInstance(context)
                            .sendBroadcast(Intent(ACTION_WIDGET_PROJECT_OPEN_DRAIN))
                    }
                } catch (e: Exception) {
                    // Background-activity-launch restrictions may block this on some
                    // API levels/OEMs; the header tap (direct activity PendingIntent)
                    // remains as the reliable way in.
                    if (projectId != null) {
                        clearPendingProjectToOpen(context)
                    }
                    Log.w(TAG, "Failed to open app from widget row tap", e)
                }
            }
        }
    }

    /**
     * A tick on a habit row. The row carries the day it was drawn for: when that
     * is no longer the current day (the widget sat unrefreshed past midnight), the
     * tick would land on the wrong day, so nothing is queued and the widget just
     * redraws. A plain string comparison; native does no date math.
     */
    private fun onHabitTap(context: Context, intent: Intent, habitId: String) {
        val dayStr = intent.getStringExtra(EXTRA_HABIT_DAY)
        val nowMs = System.currentTimeMillis()
        val currentDay = try {
            WidgetTodayRows.currentHabitDay(
                (context.applicationContext as App).keyValStore.get(WidgetData.KEYVAL_KEY, "{}"),
                nowMs
            )
        } catch (e: Exception) {
            Log.e(TAG, "Failed to read the habit day", e)
            null
        }
        if (dayStr == null || dayStr != currentDay) {
            Log.d(TAG, "Habit tap on a past day ignored: habitId=$habitId")
            refreshAll(context)
            return
        }
        val setDone = intent.getBooleanExtra(EXTRA_SET_DONE, true)
        Log.d(TAG, "Toggle habit from widget: habitId=$habitId setDone=$setDone")
        WidgetHabitQueue.setTarget(context, habitId, dayStr, setDone)
        refreshAll(context)
        // No drain broadcast: the app drains the habit queue on its own schedule.
        val key = WidgetHabitQueue.key(habitId, dayStr)
        scheduleDoneGraceRefresh(
            context,
            key,
            HABIT_GRACE_URI_PREFIX,
            setDone,
            WidgetHabitQueue.peekTapTimes(context)[key]
        )
    }

    /**
     * A tap on an event row, whose fill-in names the [EventTapAction]. Started
     * from here, not from the update thread, while the tap still allows a launch.
     * No URL is logged.
     */
    private fun onEventTap(context: Context, intent: Intent) {
        val action = intent.getStringExtra(EXTRA_EVENT_ACTION)
        if (action == EventTapAction.OPEN_URL.name) {
            val url = intent.getStringExtra(EXTRA_EVENT_URL)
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
                    openScheduleIntent(context, intent.getStringExtra(EXTRA_EVENT_DAY))
                } else {
                    openTodayIntent(context)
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

    /**
     * Pushes widget updates from a background thread (#12437): the binder call to
     * the widget service can stall in system_server, and on the main thread that
     * was a broadcast ANR in Play vitals. goAsync() keeps the process alive while
     * the update runs, but it does not extend the broadcast timeout, so the wait
     * ends on budget; a stalled update keeps running and is simply late.
     */
    private fun updateAsync(update: () -> Unit) {
        val pendingResult = goAsync()
        // The wait runs off the update thread, or a stalled update would also
        // hold back the timeout that ends it.
        CoroutineScope(Dispatchers.IO).launch {
            try {
                if (awaitWithin(UPDATE_BUDGET_MS, updateScope) { update() } == null) {
                    Log.w(TAG, "Widget update over budget, finishing broadcast")
                }
            } catch (e: Exception) {
                Log.e(TAG, "Failed to update widget", e)
            } finally {
                pendingResult.finish()
            }
        }
    }

    companion object {
        private const val TAG = "TaskListWidget"

        // Below the ~10s foreground broadcast timeout, as for reminder alarms.
        private const val UPDATE_BUDGET_MS = 8_000L

        // One thread: these background updates run in order, so one reading an
        // older snapshot cannot push it after a later one. Direct refreshAll
        // callers (app push, row tap) are not queued here; a rare stale header
        // from that race is redrawn by the next refresh.
        private val updateScope = CoroutineScope(
            Executors.newSingleThreadExecutor().asCoroutineDispatcher() + SupervisorJob()
        )
        const val ACTION_CLICK = "com.superproductivity.superproductivity.WIDGET_CLICK"
        const val ACTION_WIDGET_DONE_DRAIN =
            "com.superproductivity.superproductivity.WIDGET_DONE_DRAIN"
        const val ACTION_WIDGET_PROJECT_OPEN_DRAIN =
            "com.superproductivity.superproductivity.WIDGET_PROJECT_OPEN_DRAIN"
        const val EXTRA_TASK_ID = "WIDGET_TASK_ID"
        const val EXTRA_SET_DONE = "WIDGET_SET_DONE"
        const val EXTRA_HABIT_ID = "WIDGET_HABIT_ID"
        const val EXTRA_HABIT_DAY = "WIDGET_HABIT_DAY"
        const val EXTRA_OPEN_APP = "WIDGET_OPEN_APP"
        /** An [EventTapAction] name, with the event's link and day. */
        const val EXTRA_EVENT_ACTION = "WIDGET_EVENT_ACTION"
        const val EXTRA_EVENT_URL = "WIDGET_EVENT_URL"
        const val EXTRA_EVENT_DAY = "WIDGET_EVENT_DAY"
        /** A project id or tag key ([WidgetSource.openKey]); the name predates tags. */
        const val EXTRA_OPEN_PROJECT_ID = "WIDGET_OPEN_PROJECT_ID"
        private const val TASK_GRACE_URI_PREFIX = "widget-done-grace:"
        private const val HABIT_GRACE_URI_PREFIX = "widget-habit-grace:"
        private const val ACTION_DONE_GRACE_REFRESH =
            "com.superproductivity.superproductivity.WIDGET_DONE_GRACE_REFRESH"
        private const val BOUNDARY_URI_PREFIX = "widget-boundary:"
        private const val BOUNDARY_WINDOW_MS = 10 * 60_000L

        /** A boundary this close also gets an in-process timer. */
        private const val BOUNDARY_TIMER_MAX_MS = 15 * 60_000L

        /** The pending in-process timer; touched only in [scheduleBoundaryRefresh]. */
        private var boundaryTimer: Runnable? = null

        // Excluded from backup and device transfer (backup_rules.xml,
        // data_extraction_rules.xml): widget ids are not preserved across a restore.
        private const val PREFERENCES_NAME = "task_list_widget"
        private const val PENDING_OPEN_PROJECT_KEY = "pending_open_project"
        private const val PENDING_OPEN_PROJECT_AT_KEY = "pending_open_project_at"

        /**
         * The app URL that opens Today, handled by parse-app-uri-quick-action.ts like
         * the launcher shortcut's (tools/verify-android-url-hosts.test.js checks the
         * host is declared and parsed).
         */
        private const val TODAY_URI = "com.super-productivity.app://today"
        private const val SCHEDULE_URI = "com.super-productivity.app://schedule"

        private fun openAppIntent(context: Context): Intent =
            Intent(context, CapacitorMainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
            }

        /**
         * Opens the app on Today, as a project widget opens its project. The start
         * page can be another view (#11961). A recents relaunch drops the URL
         * (CapacitorMainActivity.onNewIntent), so it is not replayed.
         */
        private fun openTodayIntent(context: Context): Intent =
            openAppIntent(context).apply {
                action = Intent.ACTION_VIEW
                data = Uri.parse(TODAY_URI)
            }

        /** Opens the app's Schedule, or Today where the scheduler is off. */
        private fun openScheduleIntent(context: Context, day: String?): Intent =
            openAppIntent(context).apply {
                action = Intent.ACTION_VIEW
                data = Uri.parse(
                    if (day == null) SCHEDULE_URI
                    else "com.super-productivity.app://schedule?day=${Uri.encode(day)}"
                )
            }

        private fun widgetIds(context: Context, appWidgetManager: AppWidgetManager): IntArray =
            appWidgetManager.getAppWidgetIds(
                ComponentName(context, TaskListWidgetProvider::class.java)
            )

        private fun prefs(context: Context) =
            context.getSharedPreferences(PREFERENCES_NAME, Context.MODE_PRIVATE)

        private fun selectionKey(appWidgetId: Int): String = "project_$appWidgetId"

        private fun eventTapKey(appWidgetId: Int): String = "event_tap_$appWidgetId"

        /** This widget's event tap choice; null is the default ([WidgetAgenda.eventTapAction]). */
        fun eventTapPref(context: Context, appWidgetId: Int): String? =
            prefs(context).getString(eventTapKey(appWidgetId), null)

        fun setEventTapPref(context: Context, appWidgetId: Int, pref: String) {
            prefs(context).edit().putString(eventTapKey(appWidgetId), pref).apply()
        }

        /**
         * One read of the blob per refresh, shared by every widget id: the Today
         * header (or its #9098 outdated form), the current-task row, and the raw
         * JSON so a project widget can look up its own title without reading again.
         */
        private data class Snapshot(
            val json: String?,
            val todayHeader: CharSequence,
            val currentTask: WidgetCurrentTask?,
            /** Today widgets' "Events as of" line; null when there is none. */
            val eventsAsOfLine: CharSequence?,
            /** The instant the header and the current task were judged at. */
            val readAtMs: Long
        )

        /**
         * "Today" while the snapshot still describes the current logical day,
         * otherwise the snapshot's own date. Only Angular can compute today's list —
         * today's repeat instances do not exist as entities until its day-change
         * effects have run, and overdue tasks are carried over there too — so a
         * process that stayed dead across midnight leaves yesterday's blob in place.
         * Name the day actually on screen rather than mislabelling it "Today" (#9098).
         * The blob's `nextDays` cover the following days, so that case starts only
         * once they have run out ([WidgetData.parseMeta], #11944).
         *
         * Reads the blob itself: the header lives in the provider's RemoteViews while
         * the rows are built in a separate RemoteViewsFactory, with no shared lifetime
         * to hand it down.
         */
        private fun readSnapshot(context: Context): Snapshot {
            val json = try {
                (context.applicationContext as App).keyValStore.get(WidgetData.KEYVAL_KEY, "{}")
            } catch (e: Exception) {
                Log.e(TAG, "Failed to read widget data for header", e)
                // Unknown stamp: keep the pre-#9098 behaviour rather than cry stale.
                return Snapshot(
                    null,
                    context.getString(R.string.widget_header_title),
                    null,
                    null,
                    System.currentTimeMillis()
                )
            }
            val nowMs = System.currentTimeMillis()
            val meta = WidgetData.parseMeta(json, nowMs)
            // The verdict lives in WidgetData.headerFor (pure, tested); this only renders it.
            val header = when (val h = WidgetData.headerFor(meta, nowMs)) {
                is WidgetHeader.Today -> context.getString(R.string.widget_header_title)
                is WidgetHeader.Outdated -> h.dayMs?.let { dayMs ->
                    context.getString(
                        R.string.widget_header_outdated,
                        DateUtils.formatDateTime(
                            context,
                            dayMs,
                            DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_SHOW_WEEKDAY or
                                DateUtils.FORMAT_ABBREV_MONTH or DateUtils.FORMAT_ABBREV_WEEKDAY
                        )
                    )
                } ?: context.getString(R.string.widget_header_outdated_unknown)
            }
            return Snapshot(
                json,
                header,
                WidgetData.parseCurrentTask(json, nowMs),
                eventsAsOfLine(context, json, nowMs),
                nowMs
            )
        }

        /** "Events as of 18:40", with the weekday when that wasn't today. */
        private fun eventsAsOfLine(context: Context, json: String, nowMs: Long): CharSequence? {
            val asOfMs = try {
                WidgetTodayRows.staleEventsAsOf(json, nowMs)
            } catch (e: Exception) {
                Log.e(TAG, "Failed to read the events' age", e)
                null
            } ?: return null
            val weekday = if (DateUtils.isToday(asOfMs)) {
                0
            } else {
                DateUtils.FORMAT_SHOW_WEEKDAY or DateUtils.FORMAT_ABBREV_WEEKDAY
            }
            return context.getString(
                R.string.spork_widget_events_as_of,
                DateUtils.formatDateTime(context, asOfMs, DateUtils.FORMAT_SHOW_TIME or weekday)
            )
        }

        /**
         * Refreshes rows and header — every caller needs both. A push can change the day
         * the blob describes (it is how a widget stops being outdated), and a tap, though
         * it cannot change the blob, still re-renders at a later *now* than the last
         * verdict was computed at. The header is not part of the collection, so neither
         * can be a rows-only reload.
         *
         * A full update is deliberate, not lazy. It costs a few PendingIntents on a
         * debounced-and-deduped path, and it does NOT cost scroll position: the host
         * reapplies onto the recycled view (same layout id) and AbsListView keeps the
         * bound adapter when the adapter intent is unchanged, which it always is here.
         * The obvious "cheaper" partiallyUpdateAppWidget is a trap — despite its docs it
         * does not ignore a widget with no cached views, it *replaces* them, so it would
         * install a header with no adapter and no click targets on any widget whose views
         * the system has dropped (an app upgrade clears them explicitly).
         */
        fun refreshAll(context: Context) {
            val appWidgetManager = AppWidgetManager.getInstance(context)
            val ids = widgetIds(context, appWidgetManager)
            // Every push reaches here; without a widget there is nothing to read for.
            if (ids.isEmpty()) {
                return
            }
            updateAll(context, appWidgetManager, ids)
        }

        /** Re-renders one widget, e.g. after its project was picked. */
        fun refresh(context: Context, appWidgetId: Int) {
            updateAll(context, AppWidgetManager.getInstance(context), intArrayOf(appWidgetId))
        }

        /**
         * Re-renders the widgets once a row checked on a widget has had its
         * [WidgetData.PROJECT_DONE_TASK_GRACE_MS], so the row goes even if the app
         * never pushes again. One alarm per [key] keeps each tap's own deadline; an
         * undo cancels it. [uriPrefix] keeps task and habit alarms apart; [tapTimeMs]
         * is the tick's time from its queue, null when there is none.
         *
         * The non-waking alarm still reaches the provider after process death while
         * the device is awake. Without exact-alarm access (the default for this app
         * on Android 14+) it is inexact, so an in-process Handler gives the timely
         * refresh while the app stays alive. Neither wakes a sleeping device for
         * this cosmetic update.
         */
        private fun scheduleDoneGraceRefresh(
            context: Context,
            key: String,
            uriPrefix: String,
            setDone: Boolean,
            tapTimeMs: Long?
        ) {
            val appContext = context.applicationContext
            val alarmManager = appContext.getSystemService(Context.ALARM_SERVICE) as AlarmManager
            val pendingIntent = doneGraceRefreshPendingIntent(appContext, uriPrefix, key)
            if (!setDone) {
                alarmManager.cancel(pendingIntent)
                return
            }
            val refreshAtMs = tapTimeMs
                ?.plus(WidgetData.PROJECT_DONE_TASK_GRACE_MS)
                ?: return
            val delayMs = (refreshAtMs - System.currentTimeMillis()).coerceAtLeast(0L)
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
                    !alarmManager.canScheduleExactAlarms()
                ) {
                    alarmManager.set(AlarmManager.RTC, refreshAtMs, pendingIntent)
                    postDoneGraceRefresh(appContext, delayMs)
                } else {
                    alarmManager.setExact(AlarmManager.RTC, refreshAtMs, pendingIntent)
                }
            } catch (e: Exception) {
                // Exact-alarm access can be revoked between the check and the call.
                // Try the inexact alarm first, so process death still gets a refresh.
                Log.e(TAG, "Failed to schedule widget done-grace refresh", e)
                try {
                    alarmManager.set(AlarmManager.RTC, refreshAtMs, pendingIntent)
                } catch (fallback: Exception) {
                    Log.e(TAG, "Failed to schedule inexact widget done-grace refresh", fallback)
                }
                postDoneGraceRefresh(appContext, delayMs)
            }
        }

        private fun postDoneGraceRefresh(context: Context, delayMs: Long) {
            Handler(Looper.getMainLooper()).postDelayed(
                {
                    try {
                        refreshAll(context)
                    } catch (e: Exception) {
                        Log.e(TAG, "Failed to refresh widget after done grace", e)
                    }
                },
                delayMs
            )
        }

        private fun doneGraceRefreshPendingIntent(
            context: Context,
            uriPrefix: String,
            key: String
        ): PendingIntent {
            val intent = Intent(context, TaskListWidgetProvider::class.java).apply {
                action = ACTION_DONE_GRACE_REFRESH
                // Only PendingIntent identity, one per key; never logged or shown.
                data = Uri.parse("$uriPrefix$key")
            }
            return PendingIntent.getBroadcast(
                context,
                0,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
        }

        /** Rebuilds each passed widget from one read of the blob. */
        private fun updateAll(
            context: Context,
            appWidgetManager: AppWidgetManager,
            appWidgetIds: IntArray
        ) {
            val snapshot = readSnapshot(context)
            val isLoaded = snapshot.json != null && WidgetData.hasSnapshot(snapshot.json)
            for (appWidgetId in appWidgetIds) {
                // A selection can outlive its list (project deleted, archived or
                // hidden, tag deleted, possibly on another device): header and list
                // then both fall back to Today, and the selection is kept so
                // un-hiding restores it.
                val selected = selectedList(context, appWidgetId, snapshot.json)
                // Only a Today widget lists events.
                val eventsAsOfLine = snapshot.eventsAsOfLine.takeIf { selected == null }
                updateWidget(
                    context,
                    appWidgetManager,
                    appWidgetId,
                    header = selected?.second ?: snapshot.todayHeader,
                    source = selected?.first,
                    emptyText = context.getString(
                        when {
                            !isLoaded -> R.string.widget_not_loaded
                            // Null is Today, which lists a day rather than a list.
                            selected == null -> R.string.spork_widget_empty_today
                            else -> R.string.widget_empty
                        }
                    ),
                    currentTask = snapshot.currentTask?.takeIf {
                        WidgetData.fitsTrackingRow(
                            // MAX_HEIGHT is the height in portrait, MIN_HEIGHT in landscape.
                            appWidgetManager.getAppWidgetOptions(appWidgetId)
                                .getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT),
                            context.resources.configuration.fontScale,
                            hasAsOfLine = eventsAsOfLine != null
                        )
                    },
                    eventsAsOfLine = eventsAsOfLine
                )
            }
            // setRemoteAdapter alone does not re-invoke the factory's onDataSetChanged()
            // when the adapter intent is unchanged (it always is — same widget id, same
            // Uri), so the rows would otherwise be whatever the adapter last built.
            appWidgetManager.notifyAppWidgetViewDataChanged(appWidgetIds, R.id.widget_task_list)
            armBoundaryRefresh(context, appWidgetManager, snapshot)
        }

        /**
         * Schedules the redraw at the Today widgets' next boundary, or cancels it
         * when there is none. Looks at every widget, not only the ones just drawn.
         */
        private fun armBoundaryRefresh(
            context: Context,
            appWidgetManager: AppWidgetManager,
            snapshot: Snapshot
        ) {
            try {
                val hasTodayWidget = widgetIds(context, appWidgetManager)
                    .any { selectedList(context, it, snapshot.json) == null }
                val nextAtMs = snapshot.json?.takeIf { hasTodayWidget }?.let { json ->
                    WidgetTodayRows.nextRenderAt(
                        json,
                        // Not now: a boundary passed since the header was judged
                        // then fires at once.
                        snapshot.readAtMs,
                        WidgetDoneQueue.peek(context),
                        WidgetDoneQueue.peekDoneTapTimes(context)
                    )
                }
                scheduleBoundaryRefresh(context, nextAtMs)
            } catch (e: Exception) {
                Log.e(TAG, "Failed to schedule the widget's next redraw", e)
            }
        }

        /**
         * One non-waking alarm, exact when allowed, else within ten minutes; null
         * cancels. While the process lives a timer also covers a near boundary, so
         * one may be drawn twice. Synchronized: updates come from several threads.
         */
        @Synchronized
        private fun scheduleBoundaryRefresh(context: Context, atMs: Long?) {
            val appContext = context.applicationContext
            val alarmManager = appContext.getSystemService(Context.ALARM_SERVICE) as AlarmManager
            val pendingIntent =
                doneGraceRefreshPendingIntent(appContext, BOUNDARY_URI_PREFIX, "next")
            val handler = Handler(Looper.getMainLooper())
            boundaryTimer?.let(handler::removeCallbacks)
            boundaryTimer = null
            if (atMs == null) {
                alarmManager.cancel(pendingIntent)
                return
            }
            val delayMs = (atMs - System.currentTimeMillis()).coerceAtLeast(0L)
            if (delayMs < BOUNDARY_TIMER_MAX_MS) {
                val timer = Runnable {
                    // Off the main thread, like the broadcast updates (#12437).
                    updateScope.launch {
                        try {
                            refreshAll(appContext)
                        } catch (e: Exception) {
                            Log.e(TAG, "Failed to redraw widget at a boundary", e)
                        }
                    }
                }
                boundaryTimer = timer
                handler.postDelayed(timer, delayMs)
            }
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S ||
                alarmManager.canScheduleExactAlarms()
            ) {
                try {
                    alarmManager.setExact(AlarmManager.RTC, atMs, pendingIntent)
                    return
                } catch (e: SecurityException) {
                    // Exact-alarm access was revoked between the check and the call.
                    Log.w(TAG, "Exact widget redraw alarm refused", e)
                }
            }
            alarmManager.setWindow(AlarmManager.RTC, atMs, BOUNDARY_WINDOW_MS, pendingIntent)
        }

        /**
         * The widget's selected list with its header, or null for Today — also when
         * the snapshot no longer offers that list. Tags read "#title", like in the
         * app, so a tag and a project of the same name stay apart.
         */
        private fun selectedList(
            context: Context,
            appWidgetId: Int,
            json: String?
        ): Pair<WidgetSource, CharSequence>? {
            val source = selectedSource(context, appWidgetId) ?: return null
            if (json == null) {
                return null
            }
            return try {
                when {
                    !WidgetData.isAvailable(json, source) -> null
                    source == WidgetSource.Overdue ->
                        source to context.getString(R.string.widget_overdue_title)
                    else -> WidgetData.listTitle(json, source)?.let { title ->
                        source to if (source is WidgetSource.Tag) "#$title" else title
                    }
                }
            } catch (e: Exception) {
                Log.e(TAG, "Failed to read selected list for widget header", e)
                null
            }
        }

        private fun updateWidget(
            context: Context,
            appWidgetManager: AppWidgetManager,
            appWidgetId: Int,
            header: CharSequence,
            source: WidgetSource?,
            emptyText: CharSequence,
            currentTask: WidgetCurrentTask?,
            eventsAsOfLine: CharSequence?
        ) {
            val views = RemoteViews(context.packageName, R.layout.widget_task_list)

            views.setTextViewText(R.id.widget_header_title, header)
            views.setTextViewText(R.id.widget_empty, emptyText)

            if (eventsAsOfLine != null) {
                views.setTextViewText(R.id.widget_events_as_of, eventsAsOfLine)
                views.setViewVisibility(R.id.widget_events_as_of, View.VISIBLE)
            } else {
                views.setViewVisibility(R.id.widget_events_as_of, View.GONE)
            }

            if (currentTask != null) {
                views.setViewVisibility(R.id.widget_tracking_row, View.VISIBLE)
                views.setTextViewText(
                    R.id.widget_tracking_title,
                    context.getString(R.string.widget_tracking_title, currentTask.title)
                )
                views.setTextViewText(
                    R.id.widget_tracking_device,
                    context.getString(R.string.widget_tracking_device, currentTask.deviceLabel)
                )
            } else {
                views.setViewVisibility(R.id.widget_tracking_row, View.GONE)
            }

            val serviceIntent = Intent(context, TaskListWidgetService::class.java).apply {
                putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId)
                data = Uri.parse(toUri(Intent.URI_INTENT_SCHEME))
            }
            views.setRemoteAdapter(R.id.widget_task_list, serviceIntent)
            views.setEmptyView(R.id.widget_task_list, R.id.widget_empty)

            // Single template for all row clicks (explicit component — needs no
            // manifest intent-filter entry). MUTABLE is required for fill-ins.
            val clickIntent = Intent(context, TaskListWidgetProvider::class.java).apply {
                action = ACTION_CLICK
            }
            val clickPendingIntent = PendingIntent.getBroadcast(
                context, 0, clickIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
            )
            views.setPendingIntentTemplate(R.id.widget_task_list, clickPendingIntent)

            // Tracking row tap → open app
            val openAppPendingIntent = PendingIntent.getActivity(
                context, 0, openAppIntent(context),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            // Header/empty tap on a Today or Overdue widget → open Today, which
            // also lists the overdue tasks. Its own identity
            // (action and data differ from the plain open-app intent above).
            val openTodayPendingIntent = PendingIntent.getActivity(
                context, 0, openTodayIntent(context),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            // Header/empty tap on a project or tag widget → open that list. Still a
            // direct activity PendingIntent (background-activity-launch restrictions
            // do not apply); the per-widget data Uri and request code keep one
            // widget's extra from overwriting another's under FLAG_UPDATE_CURRENT.
            val openSourcePendingIntent = WidgetSource.openKey(source)?.let { listKey ->
                PendingIntent.getActivity(
                    context,
                    appWidgetId,
                    openAppIntent(context).apply {
                        putExtra(EXTRA_OPEN_PROJECT_ID, listKey)
                        data = Uri.parse("widget-open:$appWidgetId")
                    },
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )
            } ?: openTodayPendingIntent
            views.setOnClickPendingIntent(R.id.widget_header, openSourcePendingIntent)
            views.setOnClickPendingIntent(R.id.widget_empty, openSourcePendingIntent)
            views.setOnClickPendingIntent(R.id.widget_tracking_row, openAppPendingIntent)
            // Only shown on a Today widget: opening the app refreshes the events. An
            // activity PendingIntent, as row taps (broadcasts) can be blocked.
            views.setOnClickPendingIntent(R.id.widget_events_as_of, openTodayPendingIntent)

            // "+" → the quick add sheet; the app itself stays closed. The sheet starts
            // from this widget's list (WidgetSource.encode; absent for Today) and the
            // capture carries its picks. One PendingIntent per widget (request code), so
            // each keeps its own extra.
            val quickAddIntent = Intent(context, QuickAddSheetActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK
                if (source != null) {
                    putExtra(QuickAddSheetActivity.EXTRA_SOURCE, WidgetSource.encode(source))
                }
            }
            val quickAddPendingIntent = PendingIntent.getActivity(
                context, appWidgetId, quickAddIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            views.setOnClickPendingIntent(R.id.widget_add, quickAddPendingIntent)

            appWidgetManager.updateAppWidget(appWidgetId, views)
        }

        /** The list this widget shows, or null for Today. */
        fun selectedSource(context: Context, appWidgetId: Int): WidgetSource? =
            WidgetSource.decode(prefs(context).getString(selectionKey(appWidgetId), null))

        fun setSelectedSource(context: Context, appWidgetId: Int, source: WidgetSource?) {
            prefs(context).edit().apply {
                if (source == null) {
                    remove(selectionKey(appWidgetId))
                } else {
                    putString(selectionKey(appWidgetId), WidgetSource.encode(source))
                }
                apply()
            }
        }

        /** @param projectId a project id or tag key, see [WidgetSource.openKey]. */
        @Synchronized
        fun queueProjectToOpen(context: Context, projectId: String) {
            // commit (not apply): a row tap queues from a short-lived broadcast.
            prefs(context).edit()
                .putString(PENDING_OPEN_PROJECT_KEY, projectId)
                .putLong(PENDING_OPEN_PROJECT_AT_KEY, System.currentTimeMillis())
                .commit()
        }

        /** The queued project, unless it is older than a tap the app could still be serving. */
        @Synchronized
        fun getAndClearProjectToOpen(context: Context): String? {
            val prefs = prefs(context)
            val projectId = prefs.getString(PENDING_OPEN_PROJECT_KEY, null) ?: return null
            val queuedAtMs = prefs.getLong(PENDING_OPEN_PROJECT_AT_KEY, 0L)
            clearPendingProjectToOpen(context)
            return projectId.takeIf {
                WidgetData.isProjectOpenRequestFresh(queuedAtMs, System.currentTimeMillis())
            }
        }

        @Synchronized
        fun clearPendingProjectToOpen(context: Context) {
            prefs(context).edit()
                .remove(PENDING_OPEN_PROJECT_KEY)
                .remove(PENDING_OPEN_PROJECT_AT_KEY)
                .commit()
        }
    }
}

package com.superproductivity.superproductivity.widget

import android.app.AlarmManager
import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.annotation.VisibleForTesting
import kotlinx.coroutines.launch

/**
 * A Today widget's redraw at its next boundary ([WidgetAgenda.nextRenderAt]) with
 * the app closed: one non-waking alarm, plus an in-process timer for a near
 * boundary. SPork's own file, so that upstream changes to [TaskListWidgetProvider],
 * which arms it after each redraw, merge cleanly.
 */
object WidgetBoundaryRefresh {
    private const val TAG = "TaskListWidget"
    private const val URI_PREFIX = "widget-boundary:"
    private const val WINDOW_MS = 10 * 60_000L

    /** A boundary this close also gets an in-process timer. */
    private const val TIMER_MAX_MS = 15 * 60_000L

    /**
     * Every timer is posted and removed through this one Handler: `removeCallbacks`
     * only removes what the same Handler posted, so a Handler per call would never
     * cancel the last timer, and a session of edits would redraw once per edit.
     */
    @VisibleForTesting
    val handler = Handler(Looper.getMainLooper())

    /** The pending in-process timer; touched only in [schedule]. */
    @VisibleForTesting
    var timer: Runnable? = null
        private set

    /**
     * Schedules the redraw at the Today widgets' next boundary, or cancels it when
     * there is none. [hasTodayWidget] looks at every widget, not only the ones just
     * drawn; [readAtMs] is when the header and the current task were judged.
     */
    fun arm(context: Context, json: String?, readAtMs: Long, hasTodayWidget: () -> Boolean) {
        try {
            val nextAtMs = json?.takeIf { hasTodayWidget() }?.let {
                WidgetTodayRows.nextRenderAt(
                    it,
                    // Not now: a boundary passed since the header was judged
                    // then fires at once.
                    readAtMs,
                    WidgetDoneQueue.peek(context),
                    WidgetDoneQueue.peekDoneTapTimes(context),
                    RemoteTaskChangeStore.get(context)
                )
            }
            schedule(context, nextAtMs)
        } catch (e: Exception) {
            // The class only: a parse error quotes the snapshot, titles included.
            Log.e(TAG, "Failed to schedule the widget's next redraw: ${e.javaClass.simpleName}")
        }
    }

    /** The last widget is gone. */
    fun cancel(context: Context) {
        schedule(context, null)
    }

    /**
     * One non-waking alarm, exact when allowed, else within ten minutes; null
     * cancels. While the process lives a timer also covers a near boundary, so
     * one may be drawn twice. Synchronized: updates come from several threads.
     */
    @Synchronized
    @VisibleForTesting(otherwise = VisibleForTesting.PRIVATE)
    fun schedule(context: Context, atMs: Long?) {
        val appContext = context.applicationContext
        val alarmManager = appContext.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        val pendingIntent =
            TaskListWidgetProvider.doneGraceRefreshPendingIntent(appContext, URI_PREFIX, "next")
        timer?.let(handler::removeCallbacks)
        timer = null
        if (atMs == null) {
            alarmManager.cancel(pendingIntent)
            return
        }
        val delayMs = (atMs - System.currentTimeMillis()).coerceAtLeast(0L)
        if (delayMs < TIMER_MAX_MS) {
            val next = Runnable {
                // Off the main thread, like the broadcast updates (#12437).
                TaskListWidgetProvider.updateScope.launch {
                    try {
                        TaskListWidgetProvider.refreshAll(appContext)
                    } catch (e: Exception) {
                        Log.e(
                            TAG,
                            "Failed to redraw widget at a boundary: ${e.javaClass.simpleName}"
                        )
                    }
                }
            }
            timer = next
            handler.postDelayed(next, delayMs)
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
        alarmManager.setWindow(AlarmManager.RTC, atMs, WINDOW_MS, pendingIntent)
    }
}

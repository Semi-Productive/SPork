package com.superproductivity.superproductivity.widget

import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.text.format.DateUtils
import android.util.Log
import android.widget.RemoteViews
import android.widget.RemoteViewsService
import com.superproductivity.superproductivity.App
import com.superproductivity.superproductivity.R
import com.superproductivity.superproductivity.service.BackgroundReminderSettingsStore
import org.json.JSONObject
import java.util.TimeZone

class TaskListWidgetService : RemoteViewsService() {
    override fun onGetViewFactory(intent: Intent): RemoteViewsFactory {
        // One factory per widget instance: the adapter intent carries the widget id
        // (and a Uri unique to it), and each instance may show a different source.
        return TaskListRemoteViewsFactory(
            applicationContext,
            intent.getIntExtra(
                AppWidgetManager.EXTRA_APPWIDGET_ID,
                AppWidgetManager.INVALID_APPWIDGET_ID
            )
        )
    }
}

/**
 * The row at [position], or null when there is none. Calls [readRows] only once:
 * onDestroy() and onDataSetChanged() can replace the list on another thread
 * between a bounds check and a second read.
 */
internal fun <T> rowAt(position: Int, readRows: () -> List<T>): T? =
    readRows().getOrNull(position)

private class TaskListRemoteViewsFactory(
    private val context: Context,
    private val appWidgetId: Int
) : RemoteViewsService.RemoteViewsFactory {

    /** Rows in display order, ending in [WidgetRow.MoreTasks] when the list goes on in the app. */
    private var rows: List<WidgetRow> = emptyList()

    /** The list this widget shows, or null for Today; also what a row tap opens. */
    private var source: WidgetSource? = null

    /** The day of a Today widget's events, for the Schedule link; null without one. */
    private var eventDay: String? = null

    override fun onCreate() {}

    override fun onDataSetChanged() {
        source = null
        eventDay = null
        val nowMs = System.currentTimeMillis()
        // Separate try: an unreadable inbox must not hide the snapshot's tasks.
        val captures = try {
            CaptureInbox.forContext(context).pendingJson()
        } catch (e: Exception) {
            Log.e(TAG, "Failed to read pending quick adds", e)
            "[]"
        }
        var json = "{}"
        val allTasks = try {
            json = (context.applicationContext as App).keyValStore
                .get(WidgetData.KEYVAL_KEY, "{}")
            // Same check as the header, so rows and header fall back to Today together.
            source = TaskListWidgetProvider.selectedSource(context, appWidgetId)
                ?.takeIf { WidgetData.isAvailable(json, it, nowMs) }
            WidgetData.parse(
                json,
                WidgetDoneQueue.peek(context),
                source,
                WidgetDoneQueue.peekDoneTapTimes(context),
                nowMs,
                captures,
                shownDay(json, nowMs),
                RemoteTaskChangeStore.get(context)
            )
        } catch (e: Exception) {
            Log.e(TAG, "Failed to parse widget data", e)
            // An unreadable snapshot must not hide the quick adds either: list
            // them as a widget without a snapshot does, on Today.
            source = null
            try {
                WidgetData.parse(
                    "{}",
                    WidgetDoneQueue.peek(context),
                    null,
                    WidgetDoneQueue.peekDoneTapTimes(context),
                    nowMs,
                    captures,
                    shownDay("{}", nowMs)
                )
            } catch (fallback: Exception) {
                Log.e(TAG, "Failed to list pending quick adds", fallback)
                emptyList()
            }
        }
        val hasMore = try {
            if (source == null) {
                WidgetTodayRows.listCut(json, nowMs)
            } else {
                WidgetData.hasMoreTasks(allTasks, json, source, nowMs)
            }
        } catch (e: Exception) {
            Log.e(TAG, "Failed to read whether the list goes on", e)
            false
        }
        rows = if (source == null) {
            composeToday(allTasks, json, nowMs, hasMore)
        } else {
            allTasks.take(WidgetData.MAX_TASKS).map { WidgetRow.Task(it) } +
                listOfNotNull(WidgetRow.MoreTasks.takeIf { hasMore })
        }
    }

    /** The day Today lists pending quick adds up to ([PendingQuickAddRouting]). */
    private fun shownDay(json: String, nowMs: Long): String = QuickAddDays.today(
        try {
            JSONObject(json)
        } catch (e: Exception) {
            null
        },
        BackgroundReminderSettingsStore.get(context).startOfNextDayDiffMs,
        nowMs,
        TimeZone.getDefault()
    )

    /**
     * A Today widget's rows: quick adds, habits, overdue block, tasks. Habits,
     * overdue and timed subtasks are each their own try: an unreadable list must
     * not hide the tasks.
     */
    private fun composeToday(
        allTasks: List<WidgetTask>,
        json: String,
        nowMs: Long,
        listCut: Boolean
    ): List<WidgetRow> {
        val habits = try {
            WidgetTodayRows.habits(
                json,
                nowMs,
                WidgetHabitQueue.peek(context),
                WidgetHabitQueue.peekTapTimes(context)
            )
        } catch (e: Exception) {
            Log.e(TAG, "Failed to read habits", e)
            emptyList()
        }
        val (overdue, overdueHasMore) = try {
            WidgetTodayRows.overdue(
                json,
                nowMs,
                WidgetDoneQueue.peek(context),
                WidgetDoneQueue.peekDoneTapTimes(context),
                RemoteTaskChangeStore.get(context)
            )
        } catch (e: Exception) {
            Log.e(TAG, "Failed to read overdue tasks", e)
            emptyList<WidgetTask>() to false
        }
        val timedSubTasks = try {
            WidgetTodayRows.timedSubTasks(
                json,
                nowMs,
                WidgetDoneQueue.peek(context),
                WidgetDoneQueue.peekDoneTapTimes(context),
                RemoteTaskChangeStore.get(context)
            )
        } catch (e: Exception) {
            // The class only: a parse error quotes the snapshot, titles included.
            Log.e(TAG, "Failed to read timed subtasks: ${e.javaClass.simpleName}")
            emptyList()
        }
        val agenda = try {
            WidgetTodayRows.agendaDay(json, timedSubTasks, nowMs)
        } catch (e: Exception) {
            // The class only: a parse error quotes the snapshot, titles included.
            Log.e(TAG, "Failed to read the agenda day: ${e.javaClass.simpleName}")
            null
        }
        eventDay = agenda?.dayStr
        return WidgetTodayRows.compose(
            allTasks,
            habits,
            overdue,
            overdueHasMore,
            listCut,
            agenda,
            nowMs,
            WidgetTodayRows.currentTaskId(json, nowMs)
        )
    }

    override fun onDestroy() {
        rows = emptyList()
    }

    override fun getCount(): Int = rows.size

    override fun getViewAt(position: Int): RemoteViews {
        return when (val row = rowAt(position) { rows }) {
            is WidgetRow.Task -> taskRow(row)
            is WidgetRow.Habit -> habitRow(row.habit)
            is WidgetRow.Event -> eventRow(row)
            WidgetRow.OverdueLabel -> moreRow(R.string.widget_overdue_title)
            WidgetRow.MoreOverdue -> moreRow(R.string.widget_more_overdue)
            WidgetRow.MoreTasks -> moreRow(R.string.widget_more)
            // A recycled view must not keep a neighbour's content: draw an empty task row.
            null -> emptyRow()
        }
    }

    /**
     * Every bind of a layout sets every property any row of it sets: the host may
     * apply a row onto a recycled view of the same layout, and an unset property
     * keeps the previous row's value.
     */
    private fun moreRow(textRes: Int): RemoteViews {
        val text = context.getString(textRes)
        return RemoteViews(context.packageName, R.layout.widget_more_row).apply {
            setTextViewText(R.id.widget_more_text, text)
            setContentDescription(R.id.widget_more_row, text)
            setOnClickFillInIntent(R.id.widget_more_row, openListIntent())
        }
    }

    /** One title view per color, never setTextColor(): see widget_task_row.xml. */
    private fun bindTitle(rv: RemoteViews, title: String, isDone: Boolean) {
        val (titleId, otherTitleId) =
            if (isDone) R.id.widget_task_title_done to R.id.widget_task_title
            else R.id.widget_task_title to R.id.widget_task_title_done
        rv.setTextViewText(titleId, title)
        rv.setViewVisibility(titleId, android.view.View.VISIBLE)
        rv.setViewVisibility(otherTitleId, android.view.View.GONE)
    }

    private fun emptyRow(): RemoteViews {
        val rv = RemoteViews(context.packageName, R.layout.widget_task_row)
        bindTitle(rv, "", isDone = false)
        rv.setViewVisibility(R.id.widget_project_dot, android.view.View.GONE)
        rv.setImageViewResource(R.id.widget_done_checkbox, R.drawable.ic_widget_check_outline)
        rv.setContentDescription(R.id.widget_done_checkbox, "")
        bindTimeLine(rv, "", null)
        return rv
    }

    /**
     * A habit on the task row layout: a ring marker in the dot's slot, the circle or
     * tick, and a tap that carries the day the row was drawn for.
     */
    private fun habitRow(habit: WidgetHabitRow): RemoteViews {
        val rv = RemoteViews(context.packageName, R.layout.widget_task_row)
        bindTitle(rv, habit.title, habit.isDone)
        bindTimeLine(rv, habit.title, null)
        rv.setViewVisibility(R.id.widget_project_dot, android.view.View.VISIBLE)
        rv.setImageViewResource(R.id.widget_project_dot, R.drawable.widget_habit_marker)
        rv.setInt(R.id.widget_project_dot, "setColorFilter", context.getColor(R.color.widget_ink))
        rv.setImageViewResource(
            R.id.widget_done_checkbox,
            if (habit.isDone) R.drawable.ic_widget_check_done else R.drawable.ic_widget_check_outline
        )
        rv.setOnClickFillInIntent(
            R.id.widget_done_checkbox,
            Intent()
                .putExtra(TaskListWidgetProvider.EXTRA_HABIT_ID, habit.id)
                .putExtra(TaskListWidgetProvider.EXTRA_HABIT_DAY, habit.dayStr)
                .putExtra(TaskListWidgetProvider.EXTRA_SET_DONE, !habit.isDone)
        )
        rv.setContentDescription(
            R.id.widget_done_checkbox,
            context.getString(
                if (habit.isDone) R.string.widget_habit_mark_undone else R.string.widget_habit_mark_done,
                habit.title
            )
        )
        rv.setOnClickFillInIntent(R.id.widget_task_row, openListIntent())
        return rv
    }

    /**
     * The time under the title, the late mark, and the row spelled out for a screen
     * reader. Without a time the line is hidden and the row has no description of
     * its own. The edge is invisible, not gone, when not late: it is the row's start
     * padding.
     */
    private fun bindTimeLine(rv: RemoteViews, title: String, timeAt: Long?, isLate: Boolean = false) {
        val time = timeAt?.let(::formatTime)
        rv.setTextViewText(
            R.id.widget_task_time,
            if (time != null && isLate) context.getString(R.string.spork_widget_time_late, time)
            else time.orEmpty()
        )
        rv.setTextColor(
            R.id.widget_task_time,
            context.getColor(if (isLate) R.color.spork_widget_late else R.color.widget_ink_muted)
        )
        rv.setViewVisibility(
            R.id.widget_task_time,
            if (time == null) android.view.View.GONE else android.view.View.VISIBLE
        )
        rv.setViewVisibility(
            R.id.widget_late_edge,
            if (isLate) android.view.View.VISIBLE else android.view.View.INVISIBLE
        )
        rv.setContentDescription(
            R.id.widget_task_row,
            time?.let {
                context.getString(
                    if (isLate) R.string.spork_widget_row_late else R.string.spork_widget_row_timed,
                    title,
                    it
                )
            }
        )
    }

    /** A calendar event: its colour, title and time, without a checkbox. */
    private fun eventRow(row: WidgetRow.Event): RemoteViews {
        val event = row.event
        val start = formatTime(event.startsAt)
        val end = formatTime(event.endsAt)
        val (time, description) = when {
            event.isAllDay -> context.getString(R.string.spork_widget_event_all_day) to
                context.getString(R.string.spork_widget_row_event_all_day, event.title)
            row.isOngoing -> context.getString(R.string.spork_widget_event_ongoing, end) to
                context.getString(R.string.spork_widget_row_event_ongoing, end, event.title)
            // An iCal event may have no end; "09:00–09:00" would read as a mistake.
            event.durationMs <= 0L -> start to
                context.getString(R.string.spork_widget_row_event_no_end, start, event.title)
            else -> context.getString(R.string.spork_widget_event_time, start, end) to
                context.getString(R.string.spork_widget_row_event, start, end, event.title)
        }
        val color = event.color?.let {
            try {
                Color.parseColor(it)
            } catch (e: Exception) {
                null
            }
        } ?: context.getColor(R.color.spork_widget_event_bar)
        return RemoteViews(context.packageName, R.layout.widget_event_row).apply {
            setTextViewText(R.id.widget_event_title, event.title)
            setTextViewText(R.id.widget_event_time, time)
            setInt(R.id.widget_event_bar, "setColorFilter", color)
            setContentDescription(R.id.widget_event_row, description)
            setOnClickFillInIntent(R.id.widget_event_row, eventTapIntent(event))
        }
    }

    /**
     * Fill-in for an event tap. Every widget shares one click template, so the
     * receiver can't tell which one was tapped: this widget's choice is read here.
     */
    private fun eventTapIntent(event: WidgetEvent): Intent {
        val pref = WidgetEventTap.pref(context, appWidgetId)
        return Intent()
            .putExtra(
                WidgetEventTap.EXTRA_ACTION,
                WidgetAgenda.eventTapAction(pref, event.url).name
            )
            .putExtra(WidgetEventTap.EXTRA_URL, event.url)
            .putExtra(WidgetEventTap.EXTRA_DAY, eventDay)
    }

    /** A time of day in the phone's 12 or 24-hour format. */
    private fun formatTime(timeMs: Long): String =
        DateUtils.formatDateTime(context, timeMs, DateUtils.FORMAT_SHOW_TIME)

    private fun taskRow(row: WidgetRow.Task): RemoteViews {
        val task = row.task
        val rv = RemoteViews(context.packageName, R.layout.widget_task_row)
        bindTitle(rv, row.title, task.isDone)
        bindTimeLine(rv, row.title, row.timeLineAt, row.isLate)
        // One decision for icon, tap and label: a row that cannot be checked yet
        // must not show the circle of one that can.
        val action = WidgetData.checkboxActionFor(task)
        rv.setImageViewResource(
            R.id.widget_done_checkbox,
            when (action) {
                WidgetCheckboxAction.MARK_DONE -> R.drawable.ic_widget_check_outline
                WidgetCheckboxAction.MARK_UNDONE -> R.drawable.ic_widget_check_done
                WidgetCheckboxAction.OPEN_APP -> R.drawable.ic_widget_open_app
            }
        )

        // Project dot: tint with the project color, hide entirely for
        // project-less tasks instead of showing a meaningless default color
        val color = task.projectColor?.let {
            try {
                Color.parseColor(it)
            } catch (e: Exception) {
                null
            }
        }
        // The image too: a recycled view may still show a habit's ring.
        rv.setImageViewResource(R.id.widget_project_dot, R.drawable.widget_project_dot)
        if (color != null) {
            rv.setViewVisibility(R.id.widget_project_dot, android.view.View.VISIBLE)
            rv.setInt(R.id.widget_project_dot, "setColorFilter", color)
        } else {
            rv.setViewVisibility(R.id.widget_project_dot, android.view.View.GONE)
        }

        // Checkbox toggles to the opposite of the DISPLAYED state; anywhere else
        // on the row opens the widget's list in the app (its project or tag, or
        // Today, which also lists the overdue tasks). A quick add not imported
        // yet toggles too: its capture id becomes its task id.
        // A recurring task of a coming day has no task to toggle yet, so its
        // checkbox opens the list too, and the app creates the task there. The
        // label names the task and the outcome: every row's checkbox would
        // otherwise read the same to a screen reader.
        val openList = openListIntent()
        rv.setOnClickFillInIntent(
            R.id.widget_done_checkbox,
            when (action) {
                WidgetCheckboxAction.OPEN_APP -> openList
                WidgetCheckboxAction.MARK_DONE, WidgetCheckboxAction.MARK_UNDONE ->
                    Intent()
                        .putExtra(TaskListWidgetProvider.EXTRA_TASK_ID, task.id)
                        .putExtra(
                            TaskListWidgetProvider.EXTRA_SET_DONE,
                            action == WidgetCheckboxAction.MARK_DONE
                        )
            }
        )
        rv.setContentDescription(
            R.id.widget_done_checkbox,
            context.getString(
                when (action) {
                    WidgetCheckboxAction.MARK_DONE -> R.string.widget_task_mark_done
                    WidgetCheckboxAction.MARK_UNDONE -> R.string.widget_task_mark_undone
                    WidgetCheckboxAction.OPEN_APP -> R.string.widget_task_open_pending
                },
                row.title
            )
        )
        rv.setOnClickFillInIntent(R.id.widget_task_row, openList)

        return rv
    }

    /** Fill-in for a tap that opens the widget's list in the app. */
    private fun openListIntent(): Intent = Intent().apply {
        putExtra(TaskListWidgetProvider.EXTRA_OPEN_APP, true)
        WidgetSource.openKey(source)?.let {
            putExtra(TaskListWidgetProvider.EXTRA_OPEN_PROJECT_ID, it)
        }
    }

    override fun getLoadingView(): RemoteViews? = null

    // Task rows, event rows and the "more" row.
    override fun getViewTypeCount(): Int = 3
    override fun getItemId(position: Int): Long = position.toLong()
    override fun hasStableIds(): Boolean = false

    companion object {
        private const val TAG = "TaskListWidget"
    }
}

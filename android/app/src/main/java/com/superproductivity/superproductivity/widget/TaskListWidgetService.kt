package com.superproductivity.superproductivity.widget

import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.util.Log
import android.widget.RemoteViews
import android.widget.RemoteViewsService
import com.superproductivity.superproductivity.App
import com.superproductivity.superproductivity.R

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

private class TaskListRemoteViewsFactory(
    private val context: Context,
    private val appWidgetId: Int
) : RemoteViewsService.RemoteViewsFactory {

    private var tasks: List<WidgetTask> = emptyList()

    /** Whether a last row says that the list goes on in the app. */
    private var hasMore = false

    /** The list this widget shows, or null for Today; also what a row tap opens. */
    private var source: WidgetSource? = null

    override fun onCreate() {}

    override fun onDataSetChanged() {
        source = null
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
                ?.takeIf { WidgetData.isAvailable(json, it) }
            WidgetData.parse(
                json,
                WidgetDoneQueue.peek(context),
                source,
                WidgetDoneQueue.peekDoneTapTimes(context),
                nowMs,
                captures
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
                    captures
                )
            } catch (fallback: Exception) {
                Log.e(TAG, "Failed to list pending quick adds", fallback)
                emptyList()
            }
        }
        hasMore = try {
            WidgetData.hasMoreTasks(allTasks, json, source, nowMs)
        } catch (e: Exception) {
            Log.e(TAG, "Failed to read whether the list goes on", e)
            false
        }
        tasks = allTasks.take(WidgetData.MAX_TASKS)
    }

    override fun onDestroy() {
        tasks = emptyList()
        hasMore = false
    }

    override fun getCount(): Int = tasks.size + if (hasMore) 1 else 0

    override fun getViewAt(position: Int): RemoteViews {
        if (hasMore && position == tasks.size) {
            return RemoteViews(context.packageName, R.layout.widget_more_row).apply {
                setOnClickFillInIntent(R.id.widget_more_row, openListIntent())
            }
        }

        val rv = RemoteViews(context.packageName, R.layout.widget_task_row)

        if (position >= tasks.size) {
            return rv
        }

        val task = tasks[position]
        rv.setTextViewText(R.id.widget_task_title, task.title)
        rv.setTextColor(
            R.id.widget_task_title,
            context.getColor(if (task.isDone) R.color.widget_ink_muted else R.color.widget_ink)
        )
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
                task.title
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

    // Task rows and the "more" row.
    override fun getViewTypeCount(): Int = 2
    override fun getItemId(position: Int): Long = position.toLong()
    override fun hasStableIds(): Boolean = false

    companion object {
        private const val TAG = "TaskListWidget"
    }
}

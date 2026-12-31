package com.superproductivity.superproductivity.widget

import org.json.JSONObject

/** A habit the Today widget lists; [dayStr] is the day a tick on it is for. */
data class WidgetHabitRow(
    val id: String,
    val title: String,
    val dayStr: String,
    val isDone: Boolean
)

/** One row of a Today widget's list, in display order. */
sealed interface WidgetRow {
    /** [isAgenda]: placed by [WidgetAgenda.agendaRows], so only on a Today widget. */
    data class Task(
        val task: WidgetTask,
        val isAgenda: Boolean = false,
        val isLate: Boolean = false
    ) : WidgetRow {
        /** The title this row draws: an agenda subtask names the row it sits under. */
        val title: String
            get() = task.parentTitle?.takeIf { isAgenda }?.let { "$it \u203a ${task.title}" }
                ?: task.title

        /** The time this row draws under its title, or null for no time line. */
        val timeLineAt: Long? get() = if (isAgenda) task.startsAt else null
    }
    data class Habit(val habit: WidgetHabitRow) : WidgetRow

    /** A calendar event of the agenda. [isOngoing] is never set on an all-day one. */
    data class Event(val event: WidgetEvent, val isOngoing: Boolean) : WidgetRow

    /** The "Overdue" heading of the overdue block. */
    data object OverdueLabel : WidgetRow

    /** "More overdue in the app": open overdue tasks were left out of the block. */
    data object MoreOverdue : WidgetRow

    /** "More tasks in the app": something was left out of the list. */
    data object MoreTasks : WidgetRow
}

/**
 * Pure row logic of a Today widget (no Context, so JUnit can cover it): which
 * habits it lists and in which order they sit between quick adds and tasks.
 * Project, tag and Overdue widgets do not use it.
 */
object WidgetTodayRows {

    /**
     * The habits of the day [nowMs] falls in ([WidgetData.activeDay]), open ones
     * and ticked ones still inside their grace. Empty when the snapshot is outdated
     * (past the last day the app sent ahead: a habit tick would name a day long
     * gone) or the day has no `habits`. [pendingTargets] and [tapTimes] come from
     * [WidgetHabitQueue].
     */
    fun habits(
        json: String,
        nowMs: Long,
        pendingTargets: Map<String, Boolean>,
        tapTimes: Map<String, Long>
    ): List<WidgetHabitRow> {
        val dayStr = currentHabitDay(json, nowMs) ?: return emptyList()
        val array = WidgetData.activeDay(JSONObject(json), nowMs).optJSONArray("habits")
            ?: return emptyList()
        return (0 until array.length()).mapNotNull { i ->
            val entry = array.optJSONObject(i) ?: return@mapNotNull null
            // isNull: optString maps JSON null to the string "null".
            if (entry.isNull("id") || entry.isNull("title")) return@mapNotNull null
            val id = entry.optString("id").takeIf { it.isNotEmpty() } ?: return@mapNotNull null
            val key = WidgetHabitQueue.key(id, dayStr)
            val isDone = pendingTargets[key] ?: entry.optBoolean("isDone", false)
            // Unlike a task, a done habit leaves the list once its grace is over.
            if (isDone && !WidgetData.isInDoneGrace(tapTimes[key] ?: 0L, nowMs)) {
                return@mapNotNull null
            }
            WidgetHabitRow(id, entry.optString("title"), dayStr, isDone)
        }
    }

    /**
     * The overdue tasks of the day [nowMs] falls in, and whether the snapshot left
     * more out. Unlike the Overdue widget ([WidgetData.overdueDay]) an outdated Today
     * widget reads the root's list, as it does for its tasks. The day's list falls
     * back to the root's when the entry has none (a snapshot from an older app).
     * The done overlay, grace and [remoteChanges] are those of task rows.
     */
    fun overdue(
        json: String,
        nowMs: Long,
        pendingDoneTargets: Map<String, Boolean>,
        doneTapTimes: Map<String, Long>,
        remoteChanges: Map<String, RemoteTaskChange> = emptyMap()
    ): Pair<List<WidgetTask>, Boolean> {
        val root = JSONObject(json).takeIf { it.optInt("v", -1) == WidgetData.SUPPORTED_VERSION }
            ?: return emptyList<WidgetTask>() to false
        val active = WidgetData.activeDay(root, nowMs)
        val day = if (active.has("overdue")) active else root
        val array = day.optJSONArray("overdue") ?: return emptyList<WidgetTask>() to false
        val tasks = WidgetData.parseTasks(
            root,
            array,
            pendingDoneTargets,
            doneTapTimes,
            nowMs,
            WidgetData.changesSince(root, remoteChanges),
            WidgetSource.Overdue,
            WidgetDayWindow.of(active)
        )
        return tasks to day.optBoolean("overdueHasMore")
    }

    /**
     * The timed subtasks of the day [nowMs] falls in, under the done overlay, grace
     * and [remoteChanges] of task rows. One that lost its time elsewhere is left to
     * its parent's row, like any untimed subtask.
     */
    fun timedSubTasks(
        json: String,
        nowMs: Long,
        pendingDoneTargets: Map<String, Boolean>,
        doneTapTimes: Map<String, Long>,
        remoteChanges: Map<String, RemoteTaskChange> = emptyMap()
    ): List<WidgetTask> {
        val root = JSONObject(json).takeIf { it.optInt("v", -1) == WidgetData.SUPPORTED_VERSION }
            ?: return emptyList()
        val day = WidgetData.activeDay(root, nowMs)
        val array = day.optJSONArray("timedSubTasks") ?: return emptyList()
        return WidgetData.parseTasks(
            root,
            array,
            pendingDoneTargets,
            doneTapTimes,
            nowMs,
            WidgetData.changesSince(root, remoteChanges),
            null,
            WidgetDayWindow.of(day)
        ).filter { it.startsAt != null }
    }

    /**
     * [WidgetAgenda.agendaDay] read from the snapshot; also null for one of a version
     * this app doesn't know.
     */
    fun agendaDay(json: String, timedSubTasks: List<WidgetTask>, nowMs: Long): AgendaDay? =
        JSONObject(json).takeIf { it.optInt("v", -1) == WidgetData.SUPPORTED_VERSION }
            ?.let { WidgetAgenda.agendaDay(it, timedSubTasks, nowMs) }

    /**
     * [WidgetAgenda.nextRenderAt] read from the snapshot, with the done overlay and
     * [remoteChanges] of task rows.
     */
    fun nextRenderAt(
        json: String,
        nowMs: Long,
        pendingDoneTargets: Map<String, Boolean>,
        doneTapTimes: Map<String, Long>,
        remoteChanges: Map<String, RemoteTaskChange> = emptyMap()
    ): Long? {
        val root = JSONObject(json).takeIf { it.optInt("v", -1) == WidgetData.SUPPORTED_VERSION }
            ?: return null
        val tasks = WidgetData.parse(
            json,
            pendingDoneTargets,
            doneTapTimes = doneTapTimes,
            nowMs = nowMs,
            remoteChanges = remoteChanges
        )
        val subTasks = timedSubTasks(json, nowMs, pendingDoneTargets, doneTapTimes, remoteChanges)
        val currentTaskExpiresAt =
            root.optJSONObject("currentTask")?.optLong("expiresAt", 0L)?.takeIf { it > 0L }
        return WidgetAgenda.nextRenderAt(
            WidgetAgenda.agendaDay(root, subTasks, nowMs),
            tasks,
            nowMs,
            eventsAsOf(root),
            currentTaskExpiresAt
        )
    }

    /**
     * The stamp a Today widget's "Events as of" line shows, or null when it has no
     * line: the events are recent, there is no calendar, or the snapshot has expired.
     */
    fun staleEventsAsOf(json: String, nowMs: Long): Long? {
        val root = JSONObject(json).takeIf { it.optInt("v", -1) == WidgetData.SUPPORTED_VERSION }
            ?: return null
        WidgetAgenda.agendaDay(root, emptyList(), nowMs) ?: return null
        return eventsAsOf(root)?.takeIf { WidgetAgenda.isEventsAsOfStale(it, nowMs) }
    }

    /** The snapshot's `eventsAsOf`; it stands for all its days. */
    private fun eventsAsOf(root: JSONObject): Long? =
        root.optLong("eventsAsOf", 0L).takeIf { it > 0L }

    /** The id of the tracked task ([WidgetData.parseCurrentTask]), or null. */
    fun currentTaskId(json: String, nowMs: Long): String? {
        WidgetData.parseCurrentTask(json, nowMs) ?: return null
        return JSONObject(json).getJSONObject("currentTask").optString("id")
            .takeIf { it.isNotEmpty() }
    }

    /** Whether the snapshot itself left tasks out of Today's list ([WidgetData.isListCut]). */
    fun listCut(json: String, nowMs: Long): Boolean = WidgetData.isListCut(json, null, nowMs)

    /**
     * The day a habit tick would be for right now: the active day's `dayStr`, or
     * null when the snapshot is outdated or names no day. The provider compares a
     * tapped row's day with it; a plain string equality, native does no date math. Pending quick adds use a
     * day as well, "on or before" ([PendingQuickAddRouting]).
     */
    fun currentHabitDay(json: String, nowMs: Long): String? {
        // parseMeta gives no day for an unreadable blob or an unsupported version.
        val meta = WidgetData.parseMeta(json, nowMs)
        return meta.dayStr.takeUnless { WidgetData.isSnapshotStale(meta, nowMs) }
    }

    /**
     * Today's rows: the leading quick adds of [tasks], the [habits], the overdue
     * block, then the other tasks with the [agenda]'s timed subtasks and events as
     * [WidgetAgenda.agendaRows] orders and flags them, within
     * [TODAY_ROW_CAP] rows (label and "more" rows do not count).
     *
     * The block is [WidgetRow.OverdueLabel] (only if a row fits), up to
     * [TODAY_OVERDUE_ROWS] of [overdue], and [WidgetRow.MoreOverdue] when an open
     * overdue row was left out or [overdueHasMore] is set; done rows in their grace
     * do not count, as in [WidgetData.hasMoreTasks]. When no overdue row is shown
     * (quick adds and habits use the whole budget, or every listed row is hidden)
     * but more are open, the block is left out and [WidgetRow.MoreTasks] covers it.
     * MoreTasks also closes the list when an event or an open quick add, habit or task was cut
     * or [listCut] says the snapshot itself left tasks out.
     */
    fun compose(
        tasks: List<WidgetTask>,
        habits: List<WidgetHabitRow>,
        overdue: List<WidgetTask>,
        overdueHasMore: Boolean,
        listCut: Boolean,
        agenda: AgendaDay?,
        nowMs: Long,
        currentTaskId: String?
    ): List<WidgetRow> {
        val (quickAdds, rest) = tasks.partition { it.isQuickAdd }
        val lead: List<WidgetRow> = quickAdds.map { WidgetRow.Task(it) } +
            habits.map { WidgetRow.Habit(it) }
        val leadShown = lead.take(TODAY_ROW_CAP)
        // A done task past the budget is not "more to do", as in hasMoreTasks.
        var cut = lead.drop(leadShown.size).any { it !is WidgetRow.Task || !it.task.isDone }

        var budget = TODAY_ROW_CAP - leadShown.size
        val overdueShown = overdue.take(minOf(TODAY_OVERDUE_ROWS, budget))
        budget -= overdueShown.size
        val overdueLeftOut = overdue.drop(overdueShown.size).any { !it.isDone } || overdueHasMore
        val block: List<WidgetRow> = if (overdueShown.isEmpty()) {
            // No row to show (no room left, or every listed row hidden after its
            // grace) while more are open: MoreTasks has to cover the dropped block.
            if (overdueLeftOut) cut = true
            emptyList()
        } else {
            listOf<WidgetRow>(WidgetRow.OverdueLabel) + overdueShown.map { WidgetRow.Task(it) } +
                listOfNotNull(WidgetRow.MoreOverdue.takeIf { overdueLeftOut })
        }

        val agendaRows = WidgetAgenda.agendaRows(rest, agenda, nowMs, currentTaskId)
        val agendaShown = agendaRows.take(budget)
        cut = cut || agendaRows.drop(agendaShown.size).any { it !is WidgetRow.Task || !it.task.isDone }
        val all = leadShown + block + agendaShown
        return if (cut || listCut) all + WidgetRow.MoreTasks else all
    }

    /** Rows a Today widget lists at most; other sources keep [WidgetData.MAX_TASKS]. */
    const val TODAY_ROW_CAP = 30

    /** Overdue rows a Today widget lists at most. */
    const val TODAY_OVERDUE_ROWS = 3
}

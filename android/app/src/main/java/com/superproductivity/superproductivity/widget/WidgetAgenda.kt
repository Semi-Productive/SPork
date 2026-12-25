package com.superproductivity.superproductivity.widget

import org.json.JSONObject

/**
 * What the agenda reads from the active day besides its tasks. [timedSubTasks]
 * come parsed by [WidgetData.parseTasks], with the done overlay of task rows.
 */
data class AgendaDay(val validUntil: Long, val timedSubTasks: List<WidgetTask>)

/**
 * The agenda part of a Today widget: the order of its tasks. Pure, so it is
 * tested on the JVM; [WidgetTodayRows] places the rows and caps them.
 */
object WidgetAgenda {

    /**
     * The agenda of the day [nowMs] falls in ([WidgetData.activeDay]), or null once
     * that day has ended: an expired snapshot gives no late flags. A snapshot
     * without `validUntil` never expires.
     */
    fun agendaDay(root: JSONObject, timedSubTasks: List<WidgetTask>, nowMs: Long): AgendaDay? {
        val validUntil = WidgetData.activeDay(root, nowMs).optLong("validUntil", 0L)
            .takeIf { it > 0L } ?: Long.MAX_VALUE
        return if (nowMs < validUntil) AgendaDay(validUntil, timedSubTasks) else null
    }

    /**
     * Timed tasks and the day's timed subtasks first, by start, then end (the start
     * when there is no duration), then title by UTF-16 code units, then id; the
     * app's JavaScript compares alike. The untimed tasks follow in the snapshot's
     * order. No cap. Without a [day] no row is late.
     */
    fun agendaRows(
        tasks: List<WidgetTask>,
        day: AgendaDay?,
        nowMs: Long,
        currentTaskId: String?
    ): List<WidgetRow> {
        val (timed, untimed) = (tasks + day?.timedSubTasks.orEmpty()).partition { it.startsAt != null }
        val byTime = compareBy<WidgetTask>(
            { it.startsAt },
            { (it.startsAt ?: 0L) + (it.durationMs ?: 0L) },
            { it.title },
            { it.id }
        )
        return (timed.sortedWith(byTime) + untimed).map {
            val late = day != null && isLate(it, nowMs, currentTaskId, day.validUntil)
            WidgetRow.Task(it, isAgenda = true, isLate = late)
        }
    }

    /**
     * Whether a timed task's slot has passed: its start plus its estimate, or its
     * start without one. Never for a done or the tracked task, nor past [validUntil].
     */
    fun isLate(task: WidgetTask, nowMs: Long, currentTaskId: String?, validUntil: Long): Boolean {
        val lateAt = lateAt(task) ?: return false
        return nowMs < validUntil && !task.isDone && task.id != currentTaskId && nowMs >= lateAt
    }

    /**
     * The earliest instant after [nowMs] at which a Today widget would draw
     * something else: a timed task turns late, the [day] ends or the tracking row
     * expires. Null when there is none, or without a [day] (an expired snapshot).
     */
    fun nextRenderAt(
        day: AgendaDay?,
        tasks: List<WidgetTask>,
        nowMs: Long,
        currentTaskExpiresAt: Long?
    ): Long? {
        if (day == null) {
            return null
        }
        val lateAts = (tasks + day.timedSubTasks).filterNot { it.isDone }.mapNotNull(::lateAt)
        // MAX_VALUE stands for a snapshot without a stamp: that day never ends.
        val dayEnd = day.validUntil.takeIf { it != Long.MAX_VALUE }
        return (lateAts + listOfNotNull(dayEnd, currentTaskExpiresAt))
            .filter { it > nowMs }
            .minOrNull()
    }

    private fun lateAt(task: WidgetTask): Long? =
        task.startsAt?.let { it + (task.durationMs ?: 0L) }
}

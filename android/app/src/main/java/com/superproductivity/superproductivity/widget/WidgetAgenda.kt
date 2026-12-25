package com.superproductivity.superproductivity.widget

/**
 * The agenda part of a Today widget: the order of its tasks. Pure, so it is
 * tested on the JVM; [WidgetTodayRows] places the rows and caps them.
 */
object WidgetAgenda {

    /**
     * Timed tasks first, by start, then end (the start when there is no duration),
     * then title by UTF-16 code units, then id; the app's JavaScript compares alike.
     * The untimed tasks follow in the snapshot's order. No cap.
     */
    fun agendaRows(tasks: List<WidgetTask>): List<WidgetRow> {
        val (timed, untimed) = tasks.partition { it.startsAt != null }
        val byTime = compareBy<WidgetTask>(
            { it.startsAt },
            { (it.startsAt ?: 0L) + (it.durationMs ?: 0L) },
            { it.title },
            { it.id }
        )
        return (timed.sortedWith(byTime) + untimed).map { WidgetRow.Task(it, isAgenda = true) }
    }
}

package com.superproductivity.superproductivity.widget

import org.json.JSONObject
import java.util.Calendar
import java.util.GregorianCalendar
import java.util.Locale
import java.util.TimeZone

/** A calendar event of the day, as the app sent it. */
data class WidgetEvent(
    val id: String,
    val title: String,
    val startsAt: Long,
    val durationMs: Long,
    /** Listed for the whole logical day; its times are not drawn. */
    val isAllDay: Boolean,
    /** "#rrggbb", parsed when the row is bound. */
    val color: String?,
    /** The event's page, as the app sent it; a tap may open it ([WidgetAgenda.eventTapAction]). */
    val url: String? = null
) {
    val endsAt: Long get() = startsAt + durationMs
}

/**
 * What the agenda reads from the active day besides its tasks. [timedSubTasks]
 * come parsed by [WidgetData.parseTasks], with the done overlay of task rows.
 */
data class AgendaDay(
    val validUntil: Long,
    val timedSubTasks: List<WidgetTask>,
    val events: List<WidgetEvent> = emptyList(),
    /** The day's `dayStr`, for the Schedule link of an event tap. */
    val dayStr: String? = null
)

/** What a tap on an event row does. */
enum class EventTapAction { OPEN_URL, OPEN_TODAY, OPEN_SCHEDULE }

/** How the "Events as of" line names the fetch: its time, with a weekday or a date. */
enum class EventsAsOfStyle { TIME, WEEKDAY, DATE }

/**
 * The agenda part of a Today widget: the order of its tasks and events. Pure, so it is
 * tested on the JVM; [WidgetTodayRows] places the rows and caps them.
 */
object WidgetAgenda {

    /** How old the oldest calendar's last fetch gets before the widget says so. */
    private const val EVENTS_STALE_AFTER_MS = 12 * 60 * 60_000L

    /**
     * Up to this age a weekday can't be read as today's or a week before's. An hour
     * short of six days, as a week with a spring-forward clock change is an hour
     * short; a date shown early is never ambiguous.
     */
    private const val EVENTS_AS_OF_WEEKDAY_MAX_MS = (6 * 24 - 1) * 60 * 60_000L

    /**
     * The `events` of a snapshot's day; none when it has no such field (a snapshot
     * from an older app). An entry without an id, title or start is skipped.
     */
    fun parseEvents(day: JSONObject?): List<WidgetEvent> {
        val array = day?.optJSONArray("events") ?: return emptyList()
        return (0 until array.length()).mapNotNull { i ->
            val event = array.optJSONObject(i) ?: return@mapNotNull null
            // isNull: optString maps JSON null to the string "null".
            if (event.isNull("id") || event.isNull("title") || event.isNull("startsAt")) {
                return@mapNotNull null
            }
            WidgetEvent(
                id = event.optString("id"),
                title = event.optString("title"),
                startsAt = event.optLong("startsAt"),
                durationMs = event.optLong("durationMs"),
                isAllDay = event.optBoolean("isAllDay"),
                color = if (event.isNull("color")) null
                else event.optString("color").takeIf { it.isNotEmpty() },
                url = if (event.isNull("url")) null
                else event.optString("url").takeIf { it.isNotEmpty() }
            )
        }
    }

    /**
     * The agenda of the day [nowMs] falls in ([WidgetData.activeDay]), or null once
     * that day has ended: an expired snapshot gives no events and no late flags. A
     * snapshot without `validUntil` never expires.
     */
    fun agendaDay(root: JSONObject, timedSubTasks: List<WidgetTask>, nowMs: Long): AgendaDay? {
        val day = WidgetData.activeDay(root, nowMs)
        val validUntil = day.optLong("validUntil", 0L).takeIf { it > 0L } ?: Long.MAX_VALUE
        return if (nowMs < validUntil) {
            AgendaDay(
                validUntil,
                timedSubTasks,
                parseEvents(day),
                day.optString("dayStr").takeIf { it.isNotEmpty() }
            )
        } else {
            null
        }
    }

    /**
     * All-day events first. Then the other events, the timed tasks and the day's
     * timed subtasks by start; at the same start events come before tasks, then the
     * earlier end (a task's start when it has no duration), the title by UTF-16 code
     * units and the id, as the app's JavaScript compares. The untimed tasks follow
     * in the snapshot's order. Only listed events ([isEventListed]). No cap.
     * Without a [day] there are no events and no row is late.
     */
    fun agendaRows(
        tasks: List<WidgetTask>,
        day: AgendaDay?,
        nowMs: Long,
        currentTaskId: String?
    ): List<WidgetRow> {
        val (timed, untimed) = (tasks + day?.timedSubTasks.orEmpty()).partition { it.startsAt != null }
        val (allDay, timedEvents) = day?.events.orEmpty()
            .filter { isEventListed(it, nowMs, day?.validUntil ?: 0L) }
            .partition { it.isAllDay }

        fun taskRow(task: WidgetTask) = WidgetRow.Task(
            task,
            isAgenda = true,
            isLate = day != null && isLate(task, nowMs, currentTaskId, day.validUntil)
        )

        fun eventEntry(event: WidgetEvent) = TimedEntry(
            event.startsAt, 0, event.endsAt, event.title, event.id,
            WidgetRow.Event(event, isOngoing = !event.isAllDay && nowMs >= event.startsAt)
        )

        val taskEntries = timed.map {
            val startsAt = it.startsAt ?: 0L
            TimedEntry(startsAt, 1, startsAt + (it.durationMs ?: 0L), it.title, it.id, taskRow(it))
        }
        val byTime = compareBy<TimedEntry>(
            { it.startsAt },
            { it.kind },
            { it.endsAt },
            { it.title },
            { it.id }
        )
        return allDay.map(::eventEntry).sortedWith(byTime).map { it.row } +
            (timedEvents.map(::eventEntry) + taskEntries).sortedWith(byTime).map { it.row } +
            untimed.map(::taskRow)
    }

    /** A row of the timed block with what it sorts by; [kind] 0 is an event. */
    private class TimedEntry(
        val startsAt: Long,
        val kind: Int,
        val endsAt: Long,
        val title: String,
        val id: String,
        val row: WidgetRow
    )

    /**
     * Whether an event still has a row: an all-day one as long as the day lasts,
     * any other until it ends. None once [validUntil] has passed.
     */
    fun isEventListed(event: WidgetEvent, nowMs: Long, validUntil: Long): Boolean =
        nowMs < validUntil && (event.isAllDay || nowMs < event.endsAt)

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
     * something else: an event starts or ends, a timed task turns late, the events
     * turn stale ([isEventsAsOfStale]) or their line names the fetch differently
     * ([eventsAsOfStyle], [timeZone] being the phone's), the [day] ends or the
     * tracking row expires. Null when there is none, or without a [day] (an expired
     * snapshot).
     */
    fun nextRenderAt(
        day: AgendaDay?,
        tasks: List<WidgetTask>,
        nowMs: Long,
        eventsAsOf: Long?,
        currentTaskExpiresAt: Long?,
        timeZone: TimeZone = TimeZone.getDefault()
    ): Long? {
        if (day == null) {
            return null
        }
        val lateAts = (tasks + day.timedSubTasks).filterNot { it.isDone }.mapNotNull(::lateAt)
        val eventTimes = day.events.filterNot { it.isAllDay }
            .flatMap { listOf(it.startsAt, it.endsAt) }
        // MAX_VALUE stands for a snapshot without a stamp: that day never ends.
        val dayEnd = day.validUntil.takeIf { it != Long.MAX_VALUE }
        val asOfLineAts = eventsAsOf?.let {
            val staleAt = it + EVENTS_STALE_AFTER_MS
            // No line before staleAt, so a midnight before it changes nothing.
            listOf(
                staleAt,
                maxOf(staleAt, nextMidnight(it, timeZone)),
                it + EVENTS_AS_OF_WEEKDAY_MAX_MS
            )
        }.orEmpty()
        return (lateAts + eventTimes + asOfLineAts + listOfNotNull(dayEnd, currentTaskExpiresAt))
            .filter { it > nowMs }
            .minOrNull()
    }

    /** The end of the calendar day [atMs] is on, whatever hour the app's day starts. */
    private fun nextMidnight(atMs: Long, timeZone: TimeZone): Long =
        GregorianCalendar(timeZone, Locale.ROOT).apply {
            timeInMillis = atMs
            add(Calendar.DAY_OF_MONTH, 1)
            set(Calendar.HOUR_OF_DAY, 0)
            set(Calendar.MINUTE, 0)
            set(Calendar.SECOND, 0)
            set(Calendar.MILLISECOND, 0)
        }.timeInMillis

    /**
     * Whether the widget says how old its events are. [eventsAsOf] is null without
     * a calendar.
     */
    fun isEventsAsOfStale(eventsAsOf: Long?, nowMs: Long): Boolean =
        eventsAsOf != null && nowMs >= eventsAsOf + EVENTS_STALE_AFTER_MS

    /**
     * The time alone for a fetch from today ([isToday], the phone's calendar day),
     * the weekday too for one under six days old, else the date: a calendar that
     * keeps failing would otherwise show a weeks-old time as last Monday's.
     */
    fun eventsAsOfStyle(eventsAsOf: Long, nowMs: Long, isToday: Boolean): EventsAsOfStyle =
        when {
            isToday -> EventsAsOfStyle.TIME
            nowMs - eventsAsOf < EVENTS_AS_OF_WEEKDAY_MAX_MS -> EventsAsOfStyle.WEEKDAY
            else -> EventsAsOfStyle.DATE
        }

    /**
     * The values a widget can store for event taps, in the order its setup lists
     * them; the first is the default.
     */
    val EVENT_TAP_CHOICES = listOf("event", "today", "schedule")

    /** The entry of [EVENT_TAP_CHOICES] that setup checks for a stored [pref]. */
    fun eventTapChoice(pref: String?): Int = EVENT_TAP_CHOICES.indexOf(pref).coerceAtLeast(0)

    /**
     * What an event tap does under a widget's stored choice [pref]: `today`,
     * `schedule`, or (also when nothing is stored) the event's own page, falling
     * back to Today when [url] is no http(s) link. Plain string tests, so that
     * this stays free of `android.net.Uri`.
     */
    fun eventTapAction(pref: String?, url: String?): EventTapAction = when {
        pref == "today" -> EventTapAction.OPEN_TODAY
        pref == "schedule" -> EventTapAction.OPEN_SCHEDULE
        url != null && (url.startsWith("https://", ignoreCase = true) ||
            url.startsWith("http://", ignoreCase = true)) -> EventTapAction.OPEN_URL
        else -> EventTapAction.OPEN_TODAY
    }

    private fun lateAt(task: WidgetTask): Long? =
        task.startsAt?.let { it + (task.durationMs ?: 0L) }
}

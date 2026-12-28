package com.superproductivity.superproductivity.widget

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test
import java.util.TimeZone

/**
 * The cases in `widget-agenda/agenda-cases.json` are one JSON array, shared with the
 * agenda's later steps. Every instant is epoch milliseconds, so no case needs time
 * zone maths. A case is
 *
 *     {"name": "...", "now": 0, "validUntil": 0, "currentTaskId": null,
 *      "tasks": [{"id", "title", "isDone", "isQuickAdd", "startsAt"?, "durationMs"?}],
 *      "timedSubTasks"?: [{the same fields}],
 *      "events"?: [{"id", "title", "startsAt", "durationMs", "isAllDay"?, "color"?}],
 *      "expect": {"rows": [{"kind": "task" | "event", "id": "...",
 *                           "isLate"?: true, "isOngoing"?: true}]}}
 *
 * A row without `isLate` is not late, one without `isOngoing` is not ongoing.
 * Later steps add optional keys. A reader ignores the keys it does not know yet.
 */
class WidgetAgendaTest {

    // --- parsing ---

    private fun parse(tasks: String): List<WidgetTask> =
        WidgetData.parse("""{"v":1,"tasks":$tasks}""", nowMs = 1_000L)

    @Test
    fun parsesStartAndDurationOfATimedTask() {
        val task = parse("""[{"id":"a","title":"A","startsAt":1798189200000,"durationMs":1800000}]""")[0]
        assertEquals(1_798_189_200_000L, task.startsAt)
        assertEquals(1_800_000L, task.durationMs)
    }

    @Test
    fun missingAndNullTimeFieldsReadAsNone() {
        val tasks = parse("""[{"id":"a","title":"A"},{"id":"b","title":"B","startsAt":null,"durationMs":null}]""")
        tasks.forEach {
            assertNull(it.startsAt)
            assertNull(it.durationMs)
        }
    }

    // --- order ---

    private fun task(json: JSONObject) = WidgetTask(
        id = json.getString("id"),
        title = json.getString("title"),
        isDone = json.getBoolean("isDone"),
        projectColor = null,
        isQuickAdd = json.getBoolean("isQuickAdd"),
        startsAt = if (json.has("startsAt")) json.getLong("startsAt") else null,
        durationMs = if (json.has("durationMs")) json.getLong("durationMs") else null
    )

    private fun <T> JSONArray.objects(map: (JSONObject) -> T): List<T> =
        (0 until length()).map { map(getJSONObject(it)) }

    private fun sharedCases(): List<JSONObject> {
        val text = javaClass.classLoader!!.getResource("widget-agenda/agenda-cases.json")!!.readText()
        return JSONArray(text).objects { it }
    }

    private fun caseRows(case: JSONObject, now: Long): List<WidgetRow> {
        val subTasks = case.optJSONArray("timedSubTasks")?.objects(::task).orEmpty()
        return WidgetAgenda.agendaRows(
            case.getJSONArray("tasks").objects(::task),
            // A case is shaped like a snapshot's day, so it is read like one.
            WidgetAgenda.agendaDay(case, subTasks, now),
            now,
            if (case.isNull("currentTaskId")) null else case.getString("currentTaskId")
        )
    }

    private fun describe(row: WidgetRow): String = when (row) {
        is WidgetRow.Task -> "task:${row.task.id}:${row.isLate}:false"
        is WidgetRow.Event -> "event:${row.event.id}:false:${row.isOngoing}"
        else -> error("not an agenda row: $row")
    }

    @Test
    fun rowsFollowTheSharedOrderCases() {
        val cases = sharedCases()
        assertEquals(false, cases.isEmpty())
        cases.forEach { case ->
            assertEquals(
                case.getString("name"),
                case.getJSONObject("expect").getJSONArray("rows").objects {
                    "${it.getString("kind")}:${it.getString("id")}:" +
                        "${it.optBoolean("isLate")}:${it.optBoolean("isOngoing")}"
                },
                caseRows(case, case.getLong("now")).map(::describe)
            )
        }
    }

    @Test
    fun pastValidUntilTheMainCaseListsNoEventAndNothingLate() {
        val main = sharedCases().single { it.getString("name").startsWith("main:") }
        val rows = caseRows(main, main.getLong("validUntil"))
        assertEquals(6, rows.size)
        assertEquals(true, rows.all { it is WidgetRow.Task && !it.isLate })
    }

    // --- event taps ---

    @Test
    fun theAgendaDayNamesTheDayOfItsEvents() {
        val root = JSONObject(
            """{"dayStr":"2026-01-01","validUntil":10,
                "nextDays":[{"dayStr":"2026-01-02","validUntil":20}]}"""
        )
        assertEquals("2026-01-01", WidgetAgenda.agendaDay(root, emptyList(), 9L)?.dayStr)
        assertEquals("2026-01-02", WidgetAgenda.agendaDay(root, emptyList(), 10L)?.dayStr)
        assertNull(WidgetAgenda.agendaDay(JSONObject("{}"), emptyList(), 10L)?.dayStr)
    }

    private val link = "https://example.org/e"

    private fun tap(pref: String?, url: String?) = WidgetAgenda.eventTapAction(pref, url)

    @Test
    fun aTapOpensTheEventByDefaultAndTodayWithoutALink() {
        for (pref in listOf("event", null, "something else")) {
            assertEquals(EventTapAction.OPEN_URL, tap(pref, link))
            assertEquals(EventTapAction.OPEN_TODAY, tap(pref, null))
        }
    }

    @Test
    fun theOtherChoicesIgnoreTheLink() {
        for (url in listOf(link, null)) {
            assertEquals(EventTapAction.OPEN_TODAY, tap("today", url))
            assertEquals(EventTapAction.OPEN_SCHEDULE, tap("schedule", url))
        }
    }

    @Test
    fun onlyHttpLinksAreOpenedWhateverTheCaseOfTheScheme() {
        assertEquals(EventTapAction.OPEN_URL, tap("event", "http://example.org"))
        assertEquals(EventTapAction.OPEN_URL, tap("event", "HTTPS://example.org"))
        for (url in listOf(
            "",
            "javascript:alert(1)",
            "intent://x/#Intent;S.browser_fallback_url=https://evil.example;end",
            "file:///sdcard/a",
            "https:example.org",
            " https://example.org"
        )) {
            assertEquals(url, EventTapAction.OPEN_TODAY, tap("event", url))
        }
    }

    @Test
    fun theSetupChoicesAreListedInTheOrderOfTheirActions() {
        assertEquals(
            listOf(EventTapAction.OPEN_URL, EventTapAction.OPEN_TODAY, EventTapAction.OPEN_SCHEDULE),
            WidgetAgenda.EVENT_TAP_CHOICES.map { tap(it, link) }
        )
    }

    @Test
    fun setupChecksTheStoredChoiceAndTheDefaultWithoutOne() {
        WidgetAgenda.EVENT_TAP_CHOICES.forEachIndexed { i, pref ->
            assertEquals(i, WidgetAgenda.eventTapChoice(pref))
        }
        for (pref in listOf(null, "something else")) {
            assertEquals(0, WidgetAgenda.eventTapChoice(pref))
        }
    }

    // --- events ---

    private fun event(id: String, startsAt: Long, durationMs: Long, isAllDay: Boolean = false) =
        WidgetEvent(id, id, startsAt, durationMs, isAllDay, null, null)

    @Test
    fun parsesEventsAndKeepsTheColourAsAString() {
        val events = WidgetAgenda.parseEvents(
            JSONObject(
                """{"events":[
                    {"id":"a","title":"A","startsAt":100,"durationMs":50,"color":"#aabbcc","url":"https://example.org/e"},
                    {"id":"b","title":"B","startsAt":100,"durationMs":50,"isAllDay":true,"color":null,"url":null}]}"""
            )
        )
        assertEquals(
            listOf(
                WidgetEvent("a", "A", 100L, 50L, false, "#aabbcc", "https://example.org/e"),
                WidgetEvent("b", "B", 100L, 50L, true, null, null)
            ),
            events
        )
    }

    @Test
    fun missingEventsAndEntriesWithoutAnIdTitleOrStartReadAsNone() {
        assertEquals(emptyList<WidgetEvent>(), WidgetAgenda.parseEvents(null))
        assertEquals(emptyList<WidgetEvent>(), WidgetAgenda.parseEvents(JSONObject("{}")))
        val broken = """{"events":[{"title":"A","startsAt":1},{"id":"b","startsAt":1},
            {"id":"c","title":"C"},{"id":null,"title":"D","startsAt":1},7]}"""
        assertEquals(emptyList<WidgetEvent>(), WidgetAgenda.parseEvents(JSONObject(broken)))
    }

    @Test
    fun theAgendaDayCarriesTheActiveDaysEvents() {
        val root = JSONObject(
            """{"v":1,"validUntil":1000,"events":[{"id":"a","title":"A","startsAt":1}],
                "nextDays":[{"validUntil":2000,"events":[{"id":"b","title":"B","startsAt":1}]}]}"""
        )
        fun idsAt(now: Long) =
            WidgetAgenda.agendaDay(root, emptyList(), now)?.events?.map { it.id }
        assertEquals(listOf("a"), idsAt(999L))
        assertEquals(listOf("b"), idsAt(1000L))
        assertNull(idsAt(2000L))
    }

    @Test
    fun anEventIsListedUntilItEndsAndAnAllDayOneUntilTheDayDoes() {
        val timed = event("e", 100L, 50L)
        assertEquals(true, WidgetAgenda.isEventListed(timed, 0L, dayEnd))
        assertEquals(true, WidgetAgenda.isEventListed(timed, 149L, dayEnd))
        assertEquals(false, WidgetAgenda.isEventListed(timed, 150L, dayEnd))
        assertEquals(false, WidgetAgenda.isEventListed(event("e", 100L, 50_000L), dayEnd, dayEnd))
        val allDay = event("a", 0L, 50L, isAllDay = true)
        assertEquals(true, WidgetAgenda.isEventListed(allDay, dayEnd - 1L, dayEnd))
        assertEquals(false, WidgetAgenda.isEventListed(allDay, dayEnd, dayEnd))
    }

    @Test
    fun anEventIsOngoingFromItsStart() {
        val day = AgendaDay(dayEnd, emptyList(), listOf(event("e", 100L, 50L)))
        fun ongoingAt(now: Long) = WidgetAgenda.agendaRows(emptyList(), day, now, null)
            .map { (it as WidgetRow.Event).isOngoing }
        assertEquals(listOf(false), ongoingAt(99L))
        assertEquals(listOf(true), ongoingAt(100L))
    }

    @Test
    fun anEventsStartAndEndAreBoundaries() {
        val day = AgendaDay(
            dayEnd,
            emptyList(),
            listOf(event("e", 100L, 50L), event("a", 20L, 10L, isAllDay = true))
        )
        fun next(now: Long) = WidgetAgenda.nextRenderAt(day, emptyList(), now, null, null)
        assertEquals(100L, next(0L))
        assertEquals(150L, next(100L))
        assertEquals(dayEnd, next(150L))
    }

    private fun timed(id: String, title: String, startsAt: Long, durationMs: Long? = null) =
        WidgetTask(id, title, false, null, startsAt = startsAt, durationMs = durationMs)

    private fun order(vararg tasks: WidgetTask): List<String> =
        agendaRows(tasks.toList()).map { (it as WidgetRow.Task).task.id }

    /** Rows of a day without timed subtasks, at an instant before every start. */
    private fun agendaRows(tasks: List<WidgetTask>): List<WidgetRow> =
        WidgetAgenda.agendaRows(tasks, null, 0L, null)

    @Test
    fun anEarlierStartBeatsAnEarlierEnd() {
        assertEquals(listOf("long", "short"), order(timed("short", "a", 200L, 1L), timed("long", "b", 100L, 500L)))
    }

    @Test
    fun atTheSameStartTheEarlierEndComesFirst() {
        // No duration ends at its start.
        assertEquals(
            listOf("none", "short", "long"),
            order(timed("long", "a", 100L, 20L), timed("short", "b", 100L, 10L), timed("none", "c", 100L))
        )
    }

    @Test
    fun atTheSameStartAndEndTitlesGoByCodeUnits() {
        assertEquals(
            listOf("upper", "lower", "accent"),
            order(timed("accent", "\u00c9", 100L), timed("lower", "a", 100L), timed("upper", "Z", 100L))
        )
    }

    @Test
    fun equalTimesAndTitlesGoById() {
        assertEquals(listOf("1", "2"), order(timed("2", "a", 100L), timed("1", "a", 100L)))
    }

    // --- time line ---

    private fun timeLines(rows: List<WidgetRow>): List<Long?> =
        rows.filterIsInstance<WidgetRow.Task>().map { it.timeLineAt }

    @Test
    fun onlyTimedAgendaRowsGetATimeLine() {
        val rows = agendaRows(
            listOf(WidgetTask("u", "u", false, null), timed("t", "t", 100L, 50L))
        )
        assertEquals(listOf(100L, null), timeLines(rows))
    }

    @Test
    fun quickAddAndOverdueRowsOfTodayGetNoTimeLine() {
        val quickAdd = WidgetTask("q", "q", false, null, isQuickAdd = true, startsAt = 100L)
        val rows = WidgetTodayRows.compose(
            listOf(quickAdd, timed("t", "t", 300L)),
            emptyList(),
            listOf(timed("o", "o", 200L)),
            overdueHasMore = false,
            listCut = false,
            agenda = null,
            nowMs = 1_000L,
            currentTaskId = null
        )
        assertEquals(listOf(null, null, 300L), timeLines(rows))
    }

    /** Project, tag and Overdue widgets wrap their tasks this way. */
    @Test
    fun aPlainTaskRowGetsNoTimeLine() {
        assertNull(WidgetRow.Task(timed("t", "t", 100L)).timeLineAt)
    }

    // --- late ---

    private val dayEnd = 10_000L

    private fun isLate(task: WidgetTask, now: Long, currentTaskId: String? = null) =
        WidgetAgenda.isLate(task, now, currentTaskId, dayEnd)

    @Test
    fun aTaskIsLateFromTheEndOfItsSlot() {
        val task = timed("t", "t", 100L, 50L)
        assertEquals(false, isLate(task, 149L))
        assertEquals(true, isLate(task, 150L))
    }

    @Test
    fun withoutADurationATaskIsLateFromItsStart() {
        val task = timed("t", "t", 100L)
        assertEquals(false, isLate(task, 99L))
        assertEquals(true, isLate(task, 100L))
    }

    @Test
    fun aDoneTrackedOrUntimedTaskIsNeverLate() {
        val task = timed("t", "t", 100L)
        assertEquals(false, isLate(task.copy(isDone = true), 200L))
        assertEquals(false, isLate(task, 200L, currentTaskId = "t"))
        assertEquals(false, isLate(task.copy(startsAt = null), 200L))
    }

    @Test
    fun nothingIsLateOnceTheDayHasEnded() {
        val task = timed("t", "t", 100L)
        assertEquals(true, isLate(task, dayEnd - 1L))
        assertEquals(false, isLate(task, dayEnd))
    }

    /** A known limit: the snapshot has no parent ids, so only the tracked row itself is spared. */
    @Test
    fun aParentWithATrackedSubtaskIsFlaggedLate() {
        val day = AgendaDay(dayEnd, listOf(timed("sub", "s", 200L)))
        val rows = WidgetAgenda.agendaRows(listOf(timed("parent", "p", 100L)), day, 300L, "sub")
        assertEquals(
            listOf("parent" to true, "sub" to false),
            rows.map { (it as WidgetRow.Task).let { row -> row.task.id to row.isLate } }
        )
    }

    // --- timed subtasks of the active day ---

    /** [timedSubTasks] read as the service reads them, with the done queue's two maps. */
    private fun subTaskRows(
        timedSubTasks: String,
        now: Long,
        pending: Map<String, Boolean> = emptyMap(),
        taps: Map<String, Long> = emptyMap()
    ): List<Pair<String, Boolean>> {
        val json = """{"v":1,"validUntil":100000,"timedSubTasks":$timedSubTasks}"""
        val subTasks = WidgetTodayRows.timedSubTasks(json, now, pending, taps)
        val day = WidgetAgenda.agendaDay(JSONObject(json), subTasks, now)
        return WidgetAgenda.agendaRows(emptyList(), day, now, null)
            .map { (it as WidgetRow.Task).let { row -> row.task.id to row.task.isDone } }
    }

    private val doneSubTask =
        """[{"id":"s","title":"S","isDone":true,"startsAt":100,"parentTitle":"P"}]"""

    @Test
    fun aDoneTimedSubtaskPastItsGraceIsNotListed() {
        assertEquals(emptyList<Pair<String, Boolean>>(), subTaskRows(doneSubTask, 50_000L))
    }

    @Test
    fun aTimedSubtaskInTheDoneQueueShowsTicked() {
        val open = """[{"id":"s","title":"S","isDone":false,"startsAt":100}]"""
        assertEquals(
            listOf("s" to true),
            subTaskRows(open, 50_000L, mapOf("s" to true), mapOf("s" to 49_000L))
        )
    }

    @Test
    fun theAgendaDayFollowsTheActiveDayAndEndsWithTheSnapshot() {
        val root = JSONObject("""{"v":1,"validUntil":1000,"nextDays":[{"validUntil":2000}]}""")
        assertEquals(1000L, WidgetAgenda.agendaDay(root, emptyList(), 999L)?.validUntil)
        assertEquals(2000L, WidgetAgenda.agendaDay(root, emptyList(), 1000L)?.validUntil)
        assertNull(WidgetAgenda.agendaDay(root, emptyList(), 2000L))
    }

    /** A snapshot from an older app has no stamp, so nothing says it has expired. */
    @Test
    fun aSnapshotWithoutAStampNeverExpires() {
        val day = WidgetAgenda.agendaDay(JSONObject("""{"v":1}"""), emptyList(), 999L)
        assertEquals(Long.MAX_VALUE, day?.validUntil)
    }

    @Test
    fun parsesTheParentTitleAndReadsNullAsNone() {
        val tasks = parse(
            """[{"id":"a","title":"A","parentTitle":"Report"},{"id":"b","title":"B","parentTitle":null},{"id":"c","title":"C"}]"""
        )
        assertEquals(listOf("Report", null, null), tasks.map { it.parentTitle })
    }

    @Test
    fun onlyAnAgendaRowNamesItsParent() {
        val task = WidgetTask("s", "Send draft", false, null, parentTitle = "Write report")
        assertEquals("Write report › Send draft", WidgetRow.Task(task, isAgenda = true).title)
        assertEquals("Send draft", WidgetRow.Task(task).title)
    }

    // --- next redraw ---

    private fun nextRenderAt(
        now: Long,
        tasks: List<WidgetTask> = emptyList(),
        subTasks: List<WidgetTask> = emptyList(),
        currentTaskExpiresAt: Long? = null,
        validUntil: Long = dayEnd,
        eventsAsOf: Long? = null
    ) = WidgetAgenda.nextRenderAt(
        AgendaDay(validUntil, subTasks),
        tasks,
        now,
        eventsAsOf,
        currentTaskExpiresAt,
        TimeZone.getTimeZone("UTC")
    )

    @Test
    fun aTaskTurningLateIsABoundary() {
        assertEquals(150L, nextRenderAt(0L, listOf(timed("t", "t", 100L, 50L))))
        assertEquals(100L, nextRenderAt(0L, listOf(timed("t", "t", 100L))))
        assertEquals(200L, nextRenderAt(0L, subTasks = listOf(timed("s", "s", 200L))))
    }

    @Test
    fun theDayEndAndTheTrackedSessionsEndAreBoundaries() {
        assertEquals(dayEnd, nextRenderAt(0L))
        assertEquals(500L, nextRenderAt(0L, currentTaskExpiresAt = 500L))
    }

    @Test
    fun theEarliestFutureBoundaryWins() {
        val tasks = listOf(timed("past", "p", 100L), timed("later", "l", 900L), timed("next", "n", 400L))
        assertEquals(400L, nextRenderAt(100L, tasks, currentTaskExpiresAt = 600L))
        assertEquals(600L, nextRenderAt(400L, tasks, currentTaskExpiresAt = 600L))
        assertEquals(dayEnd, nextRenderAt(900L, tasks, currentTaskExpiresAt = 600L))
    }

    @Test
    fun aDoneOrUntimedTaskGivesNoBoundary() {
        val tasks = listOf(
            timed("d", "d", 100L).copy(isDone = true),
            WidgetTask("u", "u", false, null)
        )
        assertEquals(dayEnd, nextRenderAt(0L, tasks))
    }

    @Test
    fun thereIsNoBoundaryWithNothingAheadOrAnExpiredSnapshot() {
        // A snapshot without a stamp never ends.
        assertNull(nextRenderAt(200L, listOf(timed("t", "t", 100L)), validUntil = Long.MAX_VALUE))
        assertNull(WidgetAgenda.nextRenderAt(null, listOf(timed("t", "t", 100L)), 0L, 100L, 500L))
    }

    @Test
    fun theNextRedrawIsReadFromTheActiveDayOfTheSnapshot() {
        val json = """{"v":1,"validUntil":1000,
            "tasks":[{"id":"a","title":"A","startsAt":700}],
            "currentTask":{"id":"x","title":"X","expiresAt":800},
            "nextDays":[{"validUntil":3000,
                "tasks":[{"id":"b","title":"B","startsAt":2000,"durationMs":100}],
                "timedSubTasks":[{"id":"s","title":"S","startsAt":1500}]}]}"""
        fun next(now: Long, pending: Map<String, Boolean> = emptyMap()) =
            WidgetTodayRows.nextRenderAt(json, now, pending, pending.mapValues { now })
        assertEquals(700L, next(0L))
        // A row ticked just now is still listed, but no longer turns late. Not at 0:
        // a tap time of 0 means no tap.
        assertEquals(800L, next(1L, mapOf("a" to true)))
        assertEquals(1000L, next(800L))
        assertEquals(1500L, next(1000L))
        assertEquals(2100L, next(1500L))
        assertEquals(3000L, next(2100L))
        assertNull(next(3000L))
    }

    // --- "Events as of" ---

    private val staleAfter = 12 * 60 * 60_000L

    @Test
    fun eventsAreStaleTwelveHoursAfterTheOldestFetch() {
        assertFalse(WidgetAgenda.isEventsAsOfStale(1_000L, 1_000L + staleAfter - 1))
        assertTrue(WidgetAgenda.isEventsAsOfStale(1_000L, 1_000L + staleAfter))
        // No calendar, or a snapshot from an older app.
        assertFalse(WidgetAgenda.isEventsAsOfStale(null, Long.MAX_VALUE))
    }

    @Test
    fun theAsOfLineNamesTheTimeTheWeekdayOrTheDate() {
        val hour = 60 * 60_000L
        val day = 24 * hour
        fun style(ageMs: Long, isToday: Boolean = false) =
            WidgetAgenda.eventsAsOfStyle(1_000L, 1_000L + ageMs, isToday)
        assertEquals(EventsAsOfStyle.TIME, style(staleAfter, isToday = true))
        assertEquals(EventsAsOfStyle.WEEKDAY, style(staleAfter))
        assertEquals(EventsAsOfStyle.WEEKDAY, style(6 * day - hour - 1))
        // A weekday a week back would read as today's, also across a DST week.
        assertEquals(EventsAsOfStyle.DATE, style(6 * day - hour))
        assertEquals(EventsAsOfStyle.DATE, style(30 * day))
    }

    @Test
    fun theAsOfLineAppearingOrChangingIsABoundary() {
        val hour = 60 * 60_000L
        val day = 24 * hour
        val end = 30 * day
        fun next(now: Long, asOf: Long) = nextRenderAt(now, validUntil = end, eventsAsOf = asOf)
        // Fetched at 09:00: the line comes at 21:00, gets its weekday at midnight and
        // its date an hour short of six days after the fetch.
        val morning = 9 * hour
        assertEquals(21 * hour, next(0L, morning))
        assertEquals(day, next(21 * hour, morning))
        assertEquals(morning + 6 * day - hour, next(day, morning))
        assertEquals(end, next(morning + 6 * day - hour, morning))
        // Fetched at 18:00: midnight has passed when the line comes.
        val evening = 18 * hour
        assertEquals(30 * hour, next(evening, evening))
        assertEquals(evening + 6 * day - hour, next(30 * hour, evening))
    }

    @Test
    fun theAsOfLineShowsOnlyForStaleEventsOfAnUnexpiredSnapshot() {
        val end = 2 * staleAfter
        val json = """{"v":1,"validUntil":$end,"eventsAsOf":100,"tasks":[]}"""
        fun stamp(json: String, now: Long) = WidgetTodayRows.staleEventsAsOf(json, now)
        assertNull(stamp(json, staleAfter))
        assertEquals(100L, stamp(json, 100L + staleAfter))
        assertNull(stamp(json, end))
        assertNull(stamp("""{"v":1,"validUntil":$end,"tasks":[]}""", end - 1))
        assertNull(stamp("""{"v":2,"eventsAsOf":100}""", end - 1))
        // The stamp is the snapshot's own, also on a later day it covers.
        val days = """{"v":1,"validUntil":10,"eventsAsOf":100,
            "nextDays":[{"validUntil":$end}]}"""
        assertEquals(100L, stamp(days, 100L + staleAfter))
        assertEquals(
            100L + staleAfter,
            WidgetTodayRows.nextRenderAt(days, 20L, emptyMap(), emptyMap())
        )
    }

    @Test
    fun anUnreadableVersionHasNoNextRedraw() {
        assertNull(WidgetTodayRows.nextRenderAt("""{"v":2,"validUntil":1000}""", 0L, emptyMap(), emptyMap()))
    }

    @Test
    fun anUnreadableVersionHasNoAgendaDay() {
        fun day(version: Int) = WidgetTodayRows.agendaDay(
            """{"v":$version,"validUntil":1000,
                "events":[{"id":"e","title":"E","startsAt":100,"durationMs":50}]}""",
            emptyList(),
            0L
        )
        assertEquals(listOf("e"), day(1)?.events?.map { it.id })
        assertNull(day(2))
    }
}

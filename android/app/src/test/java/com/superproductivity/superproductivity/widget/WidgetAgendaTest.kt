package com.superproductivity.superproductivity.widget

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * The cases in `widget-agenda/agenda-cases.json` are one JSON array, shared with the
 * agenda's later steps. Every instant is epoch milliseconds, so no case needs time
 * zone maths. A case is
 *
 *     {"name": "...", "now": 0, "validUntil": 0, "currentTaskId": null,
 *      "tasks": [{"id", "title", "isDone", "isQuickAdd", "startsAt"?, "durationMs"?}],
 *      "expect": {"rows": [{"kind": "task", "id": "..."}]}}
 *
 * Later steps add optional keys (`timedSubTasks`, `events`, row flags). A reader
 * ignores the keys it does not know yet: the order alone needs no `now`,
 * `validUntil` or `currentTaskId`.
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

    @Test
    fun rowsFollowTheSharedOrderCases() {
        val text = javaClass.classLoader!!.getResource("widget-agenda/agenda-cases.json")!!.readText()
        val cases = JSONArray(text).objects { it }
        assertEquals(false, cases.isEmpty())
        cases.forEach { case ->
            val rows = WidgetAgenda.agendaRows(case.getJSONArray("tasks").objects(::task))
            assertEquals(
                case.getString("name"),
                case.getJSONObject("expect").getJSONArray("rows").objects { "${it.getString("kind")}:${it.getString("id")}" },
                rows.map { "task:${(it as WidgetRow.Task).task.id}" }
            )
        }
    }

    private fun timed(id: String, title: String, startsAt: Long, durationMs: Long? = null) =
        WidgetTask(id, title, false, null, startsAt = startsAt, durationMs = durationMs)

    private fun order(vararg tasks: WidgetTask): List<String> =
        WidgetAgenda.agendaRows(tasks.toList()).map { (it as WidgetRow.Task).task.id }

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
        val rows = WidgetAgenda.agendaRows(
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
            listCut = false
        )
        assertEquals(listOf(null, null, 300L), timeLines(rows))
    }

    /** Project, tag and Overdue widgets wrap their tasks this way. */
    @Test
    fun aPlainTaskRowGetsNoTimeLine() {
        assertNull(WidgetRow.Task(timed("t", "t", 100L)).timeLineAt)
    }
}

package com.superproductivity.superproductivity.widget

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WidgetTodayRowsTest {

    private val now = 1_000_000L
    private val validUntil = now + 10_000L
    private val nextValidUntil = validUntil + 100_000L

    private fun snapshot(
        habits: String? = """[{"id":"h1","title":"Run","isDone":false},{"id":"h2","title":"Read","isDone":true}]""",
        nextDays: String =
            """[{"dayStr":"2026-12-18","validUntil":$nextValidUntil,"tasks":[],"habits":[{"id":"h1","title":"Run","isDone":false}]}]"""
    ): String {
        val habitsField = habits?.let { ""","habits":$it""" } ?: ""
        return """{"v":1,"dayStr":"2026-12-17","validUntil":$validUntil,"tasks":[]$habitsField,"nextDays":$nextDays}"""
    }

    private fun task(id: String, isDone: Boolean = false, isQuickAdd: Boolean = false) =
        WidgetTask(id, "t$id", isDone, null, isQuickAdd = isQuickAdd)

    private fun habit(id: String, isDone: Boolean = false) =
        WidgetHabitRow(id, "h$id", "2026-12-17", isDone)

    private fun ids(rows: List<WidgetRow>): List<String> = rows.map {
        when (it) {
            is WidgetRow.Task -> "t:${it.task.id}"
            is WidgetRow.Habit -> "h:${it.habit.id}"
            is WidgetRow.Event -> "e:${it.event.id}"
            WidgetRow.OverdueLabel -> "label"
            WidgetRow.MoreOverdue -> "more-overdue"
            WidgetRow.MoreTasks -> "more"
        }
    }

    // --- habits ---

    @Test
    fun habitsListOnlyOpenOnesOfTheActiveDay() {
        val habits = WidgetTodayRows.habits(snapshot(), now, emptyMap(), emptyMap())
        assertEquals(listOf("h1"), habits.map { it.id })
        assertEquals("2026-12-17", habits[0].dayStr)
    }

    @Test
    fun queueTargetOverridesTheBlobAndKeepsTheRowInGrace() {
        val key = WidgetHabitQueue.key("h1", "2026-12-17")
        val habits = WidgetTodayRows.habits(
            snapshot(), now, mapOf(key to true), mapOf(key to now - 1_000L)
        )
        assertEquals(listOf("h1"), habits.map { it.id })
        assertTrue(habits[0].isDone)
    }

    @Test
    fun tickedRowIsHiddenOnceTheGraceEnds() {
        val key = WidgetHabitQueue.key("h1", "2026-12-17")
        val habits = WidgetTodayRows.habits(
            snapshot(), now, mapOf(key to true),
            mapOf(key to now - WidgetData.PROJECT_DONE_TASK_GRACE_MS - 1L)
        )
        assertEquals(emptyList<String>(), habits.map { it.id })
    }

    @Test
    fun untickInTheQueueBringsADoneHabitBack() {
        val key = WidgetHabitQueue.key("h2", "2026-12-17")
        val habits = WidgetTodayRows.habits(snapshot(), now, mapOf(key to false), emptyMap())
        assertEquals(listOf("h1", "h2"), habits.map { it.id })
    }

    @Test
    fun habitsFollowTheNextDayAfterValidUntil() {
        val habits = WidgetTodayRows.habits(snapshot(), validUntil + 1L, emptyMap(), emptyMap())
        assertEquals(listOf("h1"), habits.map { it.id })
        assertEquals("2026-12-18", habits[0].dayStr)
    }

    @Test
    fun noHabitsWhenOutdated() {
        val habits = WidgetTodayRows.habits(snapshot(), nextValidUntil + 1L, emptyMap(), emptyMap())
        assertTrue(habits.isEmpty())
    }

    @Test
    fun noHabitsWhenTheSnapshotHasNone() {
        assertTrue(WidgetTodayRows.habits(snapshot(habits = null), now, emptyMap(), emptyMap()).isEmpty())
    }

    @Test
    fun anEntryWithoutAnIdIsSkipped() {
        val json = snapshot(habits = """[{"title":"x","isDone":false},{"id":"h1","title":"Run","isDone":false}]""")
        assertEquals(listOf("h1"), WidgetTodayRows.habits(json, now, emptyMap(), emptyMap()).map { it.id })
    }

    // --- currentHabitDay ---

    @Test
    fun currentHabitDayIsTheRootDay() {
        assertEquals("2026-12-17", WidgetTodayRows.currentHabitDay(snapshot(), now))
    }

    @Test
    fun currentHabitDayIsTheNextDayAfterTheBoundary() {
        assertEquals("2026-12-18", WidgetTodayRows.currentHabitDay(snapshot(), validUntil + 1L))
    }

    @Test
    fun currentHabitDayIsNullWhenOutdated() {
        assertNull(WidgetTodayRows.currentHabitDay(snapshot(), nextValidUntil + 1L))
    }

    // --- overdue ---

    private fun overdueSnapshot(
        rootOverdue: String? = """[{"id":"r1","title":"Root one","isDone":false}]""",
        rootHasMore: Boolean = false,
        dayOverdue: String? = """[{"id":"d1","title":"Day one","isDone":false}]""",
        dayHasMore: Boolean = false
    ): String {
        val root = rootOverdue?.let { ""","overdue":$it""" } ?: ""
        val rootMore = if (rootHasMore) ""","overdueHasMore":true""" else ""
        val day = dayOverdue?.let { ""","overdue":$it""" } ?: ""
        val dayMore = if (dayHasMore) ""","overdueHasMore":true""" else ""
        return """{"v":1,"dayStr":"2026-12-17","validUntil":$validUntil,"tasks":[]$root$rootMore,""" +
            """"nextDays":[{"dayStr":"2026-12-18","validUntil":$nextValidUntil,"tasks":[]$day$dayMore}]}"""
    }

    @Test
    fun overdueReadsTheRootListBeforeTheBoundary() {
        val (tasks, more) = WidgetTodayRows.overdue(overdueSnapshot(), now, emptyMap(), emptyMap())
        assertEquals(listOf("r1"), tasks.map { it.id })
        assertEquals(false, more)
    }

    @Test
    fun overdueReadsTheNextDaysListAfterTheBoundary() {
        val (tasks, _) = WidgetTodayRows.overdue(
            overdueSnapshot(), validUntil + 1L, emptyMap(), emptyMap()
        )
        assertEquals(listOf("d1"), tasks.map { it.id })
    }

    @Test
    fun overdueFallsBackToTheRootWhenTheDayHasNoList() {
        val (tasks, _) = WidgetTodayRows.overdue(
            overdueSnapshot(dayOverdue = null), validUntil + 1L, emptyMap(), emptyMap()
        )
        assertEquals(listOf("r1"), tasks.map { it.id })
    }

    @Test
    fun outdatedTodayWidgetReadsTheRootList() {
        val (tasks, _) = WidgetTodayRows.overdue(
            overdueSnapshot(), nextValidUntil + 1L, emptyMap(), emptyMap()
        )
        assertEquals(listOf("r1"), tasks.map { it.id })
    }

    @Test
    fun overdueCarriesTheDaysHasMoreMarker() {
        val (_, more) = WidgetTodayRows.overdue(
            overdueSnapshot(dayHasMore = true), validUntil + 1L, emptyMap(), emptyMap()
        )
        assertTrue(more)
        val (_, rootMore) = WidgetTodayRows.overdue(
            overdueSnapshot(rootHasMore = true), now, emptyMap(), emptyMap()
        )
        assertTrue(rootMore)
    }

    @Test
    fun overdueQueueTargetKeepsTheTickedRowInGrace() {
        val (tasks, _) = WidgetTodayRows.overdue(
            overdueSnapshot(), now, mapOf("r1" to true), mapOf("r1" to now - 1_000L)
        )
        assertEquals(listOf("r1"), tasks.map { it.id })
        assertTrue(tasks[0].isDone)
    }

    @Test
    fun overdueTickedRowIsHiddenOnceTheGraceEnds() {
        val (tasks, _) = WidgetTodayRows.overdue(
            overdueSnapshot(),
            now,
            mapOf("r1" to true),
            mapOf("r1" to now - WidgetData.PROJECT_DONE_TASK_GRACE_MS - 1L)
        )
        assertTrue(tasks.isEmpty())
    }

    @Test
    fun overdueOfAnUnreadableSnapshotIsEmpty() {
        val (tasks, more) = WidgetTodayRows.overdue("""{"v":99}""", now, emptyMap(), emptyMap())
        assertTrue(tasks.isEmpty())
        assertEquals(false, more)
    }

    // --- compose ---

    private fun compose(
        tasks: List<WidgetTask>,
        habits: List<WidgetHabitRow>,
        overdue: List<WidgetTask>,
        overdueHasMore: Boolean,
        listCut: Boolean,
        agenda: AgendaDay? = null,
        nowMs: Long = 0L,
        currentTaskId: String? = null
    ) = WidgetTodayRows.compose(
        tasks, habits, overdue, overdueHasMore, listCut, agenda, nowMs, currentTaskId
    )

    @Test
    fun composeOrdersQuickAddsHabitsThenTasks() {
        val rows = compose(
            tasks = listOf(task("q1", isQuickAdd = true), task("a"), task("b")),
            habits = listOf(habit("1"), habit("2")),
            overdue = emptyList(),
            overdueHasMore = false,
            listCut = false
        )
        assertEquals(listOf("t:q1", "h:1", "h:2", "t:a", "t:b"), ids(rows))
    }

    @Test
    fun composeWithoutHabitsGivesExactlyTheTasks() {
        val tasks = listOf(task("a"), task("b", isDone = true))
        val rows = compose(tasks, emptyList(), emptyList(), false, false)
        assertEquals(listOf("t:a", "t:b"), ids(rows))
    }

    @Test
    fun composeCutsAtTheBudgetAndSaysMoreTasks() {
        val tasks = (1..35).map { task("$it") }
        val rows = compose(tasks, listOf(habit("1"), habit("2")), emptyList(), false, false)
        assertEquals(WidgetTodayRows.TODAY_ROW_CAP + 1, rows.size)
        assertEquals("h:1", ids(rows)[0])
        assertEquals("t:28", ids(rows)[29])
        assertEquals(WidgetRow.MoreTasks, rows.last())
    }

    @Test
    fun composeSaysNothingWhenOnlyDoneTasksAreCut() {
        val tasks = (1..30).map { task("$it") } + task("done", isDone = true)
        val rows = compose(tasks, emptyList(), emptyList(), false, false)
        assertEquals(WidgetTodayRows.TODAY_ROW_CAP, rows.size)
    }

    @Test
    fun composeCutHabitSaysMoreTasks() {
        val habits = (1..32).map { habit("$it") }
        val rows = compose(emptyList(), habits, emptyList(), false, false)
        assertEquals(WidgetTodayRows.TODAY_ROW_CAP + 1, rows.size)
        assertEquals(WidgetRow.MoreTasks, rows.last())
    }

    @Test
    fun composeKeepsQuickAddsWhenTheyFillTheBudget() {
        val tasks = (1..30).map { task("q$it", isQuickAdd = true) } + task("a")
        val rows = compose(tasks, listOf(habit("1")), emptyList(), false, false)
        assertEquals(WidgetTodayRows.TODAY_ROW_CAP + 1, rows.size)
        assertTrue(rows.dropLast(1).all { it is WidgetRow.Task })
        assertEquals(WidgetRow.MoreTasks, rows.last())
    }

    @Test
    fun composeListCutAddsMoreTasks() {
        val rows = compose(listOf(task("a")), emptyList(), emptyList(), false, true)
        assertEquals(listOf("t:a", "more"), ids(rows))
    }

    @Test
    fun composeOfNothingIsEmpty() {
        assertTrue(compose(emptyList(), emptyList(), emptyList(), false, false).isEmpty())
    }

    // --- compose: overdue block ---

    private fun overdueTasks(open: Int, done: Int = 0) =
        (1..open).map { task("o$it") } + (1..done).map { task("od$it", isDone = true) }

    @Test
    fun composeShowsLabelThreeRowsAndMoreOverdueForFourOpen() {
        val rows = compose(listOf(task("a")), emptyList(), overdueTasks(4), false, false)
        assertEquals(listOf("label", "t:o1", "t:o2", "t:o3", "more-overdue", "t:a"), ids(rows))
    }

    @Test
    fun composeSaysNoMoreOverdueForThreeOpenAndOneInGrace() {
        val overdue = overdueTasks(3) + task("od", isDone = true)
        val rows = compose(emptyList(), emptyList(), overdue, false, false)
        assertEquals(listOf("label", "t:o1", "t:o2", "t:o3"), ids(rows))
    }

    @Test
    fun composeSaysMoreOverdueFromTheMarkerAlone() {
        val rows = compose(emptyList(), emptyList(), overdueTasks(2), true, false)
        assertEquals(listOf("label", "t:o1", "t:o2", "more-overdue"), ids(rows))
    }

    @Test
    fun composeOrdersQuickAddsHabitsOverdueThenTasks() {
        val rows = compose(
            listOf(task("q", isQuickAdd = true), task("a")),
            listOf(habit("1")),
            overdueTasks(1),
            false,
            false
        )
        assertEquals(listOf("t:q", "h:1", "label", "t:o1", "t:a"), ids(rows))
    }

    @Test
    fun composeLeavesTheBlockOutWhenTheBudgetIsUsedUpAndSaysMoreTasks() {
        val tasks = (1..30).map { task("q$it", isQuickAdd = true) }
        val rows = compose(tasks, emptyList(), overdueTasks(2), false, false)
        assertEquals(WidgetTodayRows.TODAY_ROW_CAP + 1, rows.size)
        assertTrue(rows.dropLast(1).all { it is WidgetRow.Task })
        assertEquals(WidgetRow.MoreTasks, rows.last())
    }

    @Test
    fun composeLeavesTheBlockOutWhenOnlyDoneOverdueIsLeftOver() {
        val tasks = (1..30).map { task("q$it", isQuickAdd = true) }
        val rows = compose(tasks, emptyList(), overdueTasks(0, 2), false, false)
        assertEquals(WidgetTodayRows.TODAY_ROW_CAP, rows.size)
    }

    @Test
    fun composeShowsOnlyTheOverdueRowsThatFit() {
        val tasks = (1..28).map { task("q$it", isQuickAdd = true) } + task("a")
        val rows = compose(tasks, emptyList(), overdueTasks(3), false, false)
        // 28 quick adds + label + 2 overdue rows; the third open one and "a" are cut.
        assertEquals(WidgetTodayRows.TODAY_ROW_CAP + 3, rows.size)
        assertEquals(listOf("label", "t:o1", "t:o2", "more-overdue", "more"), ids(rows).takeLast(5))
    }

    @Test
    fun composeOverdueRowsTakeBudgetFromTasks() {
        val tasks = (1..30).map { task("$it") }
        val rows = compose(tasks, emptyList(), overdueTasks(3), false, false)
        assertEquals(WidgetTodayRows.TODAY_ROW_CAP + 2, rows.size) // label + 30 rows, then "more"
        assertEquals("t:27", ids(rows)[30])
        assertEquals(WidgetRow.MoreTasks, rows.last())
    }

    @Test
    fun composeShowsNoLabelWithoutOverdueRows() {
        val rows = compose(listOf(task("a")), emptyList(), emptyList(), false, false)
        assertEquals(listOf("t:a"), ids(rows))
    }

    @Test
    fun composeSaysMoreTasksWhenOnlyTheOverdueMarkerIsLeft() {
        // Every listed overdue row hidden after its grace, more still open in the app.
        val rows = compose(listOf(task("a")), emptyList(), emptyList(), true, false)
        assertEquals(listOf("t:a", "more"), ids(rows))
    }

    // --- compose: agenda order and budget ---

    private fun timed(id: String, startsAt: Long) =
        WidgetTask(id, "t$id", false, null, startsAt = startsAt)

    @Test
    fun composePutsTheAgendaAfterQuickAddsHabitsAndOverdue() {
        val rows = compose(
            listOf(task("q", isQuickAdd = true), task("a"), timed("late", 200L), timed("early", 100L)),
            listOf(habit("1")),
            overdueTasks(1),
            false,
            false
        )
        assertEquals(listOf("t:q", "h:1", "label", "t:o1", "t:early", "t:late", "t:a"), ids(rows))
    }

    @Test
    fun composeCountsEveryKindAgainstOneBudgetButNoLabelOrMoreRows() {
        val tasks = (1..5).map { task("q$it", isQuickAdd = true) } +
            (1..30).map { task("$it") } + timed("timed", 100L)
        val rows = compose(tasks, (1..4).map { habit("$it") }, overdueTasks(4), false, false)
        // label and "more overdue", then "more tasks", on top of the 30
        assertEquals(30 + 3, rows.size)
        assertEquals(30, rows.count { it is WidgetRow.Task || it is WidgetRow.Habit })
        // 5 quick adds, 4 habits and 3 overdue rows leave 18; the timed task takes the first.
        assertEquals(listOf("t:timed", "t:1"), ids(rows).subList(14, 16))
        assertEquals("t:17", ids(rows)[31])
        assertEquals(WidgetRow.MoreTasks, rows.last())
    }

    @Test
    fun composeSaysMoreTasksWhenTheOrderCutsAnOpenRow() {
        // The done row sorts in front, so the open untimed row at the end is the one cut.
        val tasks = (1..30).map { task("$it") } + timed("t", 100L).copy(isDone = true)
        val rows = compose(tasks, emptyList(), emptyList(), false, false)
        assertEquals(31, rows.size)
        assertEquals("t:29", ids(rows)[29])
        assertEquals(WidgetRow.MoreTasks, rows.last())
    }

    @Test
    fun composeKeepsAnOldSnapshotsOrderUpToThirtyRows() {
        val tasks = (31 downTo 1).map { task("$it") }
        val rows = compose(tasks, emptyList(), emptyList(), false, false)
        assertEquals((31 downTo 2).map { "t:$it" } + "more", ids(rows))
    }

    @Test
    fun onlyTodayHasTheLargerBudget() {
        val json = """{"v":1,"tasks":[],"projects":[{"id":"p","title":"P","tasks":[]}]}"""
        fun projectHasMore(open: Int) = WidgetData.hasMoreTasks(
            (1..open).map { task("$it") }, json, WidgetSource.Project("p"), now
        )
        assertFalse(projectHasMore(20))
        assertTrue(projectHasMore(21))
    }

    // --- compose: events ---

    private fun event(id: String, startsAt: Long) =
        WidgetEvent(id, "e$id", startsAt, 100L, false, null)

    @Test
    fun composePutsEventsInTheAgendaAfterQuickAddsHabitsAndOverdue() {
        val rows = compose(
            listOf(task("q", isQuickAdd = true), task("a")),
            listOf(habit("1")),
            overdueTasks(1),
            false,
            false,
            agenda = AgendaDay(validUntil, emptyList(), listOf(event("1", 100L)))
        )
        assertEquals(listOf("t:q", "h:1", "label", "t:o1", "e:1", "t:a"), ids(rows))
    }

    @Test
    fun composeSaysMoreTasksWhenTheBudgetCutsAnEvent() {
        val quickAdds = (1..30).map { task("q$it", isQuickAdd = true) }
        val rows = compose(
            quickAdds, emptyList(), emptyList(), false, false,
            agenda = AgendaDay(validUntil, emptyList(), listOf(event("1", 100L)))
        )
        assertEquals(WidgetTodayRows.TODAY_ROW_CAP + 1, rows.size)
        assertEquals(WidgetRow.MoreTasks, rows.last())
    }

    // --- compose: timed subtasks ---

    @Test
    fun composeMergesTimedSubtasksByTime() {
        val day = AgendaDay(validUntil, listOf(timed("sub", 200L)))
        val rows = compose(
            listOf(task("a"), timed("late", 300L), timed("early", 100L)),
            emptyList(), emptyList(), false, false, agenda = day, nowMs = 250L
        )
        assertEquals(listOf("t:early", "t:sub", "t:late", "t:a"), ids(rows))
        assertEquals(
            listOf(true, true, false, false),
            rows.map { (it as WidgetRow.Task).isLate }
        )
    }

    @Test
    fun composeKeepsDoneGraceRowsTimedSubtasksIncluded() {
        // parseTasks leaves a done row only while its grace runs.
        val day = AgendaDay(validUntil, listOf(timed("sub", 100L).copy(isDone = true)))
        val rows = compose(
            listOf(timed("task", 200L).copy(isDone = true)),
            emptyList(), emptyList(), false, false, agenda = day, nowMs = 500L
        )
        assertEquals(listOf("t:sub", "t:task"), ids(rows))
        assertTrue(rows.none { (it as WidgetRow.Task).isLate })
    }

    private fun subTaskSnapshot(currentTask: String = "null") =
        """{"v":1,"validUntil":$validUntil,"tasks":[],"currentTask":$currentTask,""" +
            """"timedSubTasks":[{"id":"s1","title":"One","isDone":false,"startsAt":100}],""" +
            """"nextDays":[{"validUntil":$nextValidUntil,"tasks":[],""" +
            """"timedSubTasks":[{"id":"s2","title":"Two","isDone":false,"startsAt":200}]}]}"""

    @Test
    fun timedSubTasksAreThoseOfTheActiveDay() {
        fun idsAt(at: Long) =
            WidgetTodayRows.timedSubTasks(subTaskSnapshot(), at, emptyMap(), emptyMap()).map { it.id }
        assertEquals(listOf("s1"), idsAt(now))
        assertEquals(listOf("s2"), idsAt(validUntil))
    }

    @Test
    fun anUnreadableSnapshotHasNoTimedSubTasks() {
        assertTrue(WidgetTodayRows.timedSubTasks("""{"v":99}""", now, emptyMap(), emptyMap()).isEmpty())
    }

    @Test
    fun currentTaskIdIsTheTrackedTaskUntilItExpires() {
        val json = subTaskSnapshot("""{"id":"t1","title":"X","expiresAt":${now + 1}}""")
        assertEquals("t1", WidgetTodayRows.currentTaskId(json, now))
        assertNull(WidgetTodayRows.currentTaskId(json, now + 1))
        assertNull(WidgetTodayRows.currentTaskId(subTaskSnapshot(), now))
    }

    @Test
    fun composeNeverShowsTheTrackedTaskAsLate() {
        val rows = compose(
            listOf(timed("tracked", 100L), timed("other", 200L)),
            emptyList(), emptyList(), false, false,
            agenda = AgendaDay(validUntil, emptyList()), nowMs = 500L, currentTaskId = "tracked"
        )
        assertEquals(listOf("t:tracked", "t:other"), ids(rows))
        assertEquals(listOf(false, true), rows.map { (it as WidgetRow.Task).isLate })
    }

    @Test
    fun anExpiredSnapshotHasNoLateRowsAndNoSubtaskRows() {
        // No nextDays, so the root stays the active day past its validUntil.
        val json = """{"v":1,"validUntil":$validUntil,"tasks":[],""" +
            """"timedSubTasks":[{"id":"s1","title":"One","isDone":false,"startsAt":100}]}"""
        val subTasks = WidgetTodayRows.timedSubTasks(json, validUntil, emptyMap(), emptyMap())
        assertEquals(listOf("s1"), subTasks.map { it.id })
        val rows = compose(
            listOf(timed("a", 100L)), emptyList(), emptyList(), false, false,
            agenda = WidgetAgenda.agendaDay(JSONObject(json), subTasks, validUntil),
            nowMs = validUntil
        )
        assertEquals(listOf("t:a"), ids(rows))
        assertEquals(listOf(false), rows.map { (it as WidgetRow.Task).isLate })
    }
}

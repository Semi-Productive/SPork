package com.superproductivity.superproductivity.widget

import org.junit.Assert.assertEquals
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

    @Test
    fun composeOrdersQuickAddsHabitsThenTasks() {
        val rows = WidgetTodayRows.compose(
            tasks = listOf(task("q1", isQuickAdd = true), task("a"), task("b")),
            habits = listOf(habit("1"), habit("2")),
            listCut = false
        )
        assertEquals(listOf("t:q1", "h:1", "h:2", "t:a", "t:b"), ids(rows))
    }

    @Test
    fun composeWithoutHabitsGivesExactlyTheTasks() {
        val tasks = listOf(task("a"), task("b", isDone = true))
        val rows = WidgetTodayRows.compose(tasks, emptyList(), false)
        assertEquals(listOf("t:a", "t:b"), ids(rows))
    }

    @Test
    fun composeCutsAtTheBudgetAndSaysMoreTasks() {
        val tasks = (1..25).map { task("$it") }
        val rows = WidgetTodayRows.compose(tasks, listOf(habit("1"), habit("2")), false)
        assertEquals(WidgetData.MAX_TASKS + 1, rows.size)
        assertEquals("h:1", ids(rows)[0])
        assertEquals("t:18", ids(rows)[19])
        assertEquals(WidgetRow.MoreTasks, rows.last())
    }

    @Test
    fun composeSaysNothingWhenOnlyDoneTasksAreCut() {
        val tasks = (1..20).map { task("$it") } + task("done", isDone = true)
        val rows = WidgetTodayRows.compose(tasks, emptyList(), false)
        assertEquals(WidgetData.MAX_TASKS, rows.size)
    }

    @Test
    fun composeCutHabitSaysMoreTasks() {
        val habits = (1..22).map { habit("$it") }
        val rows = WidgetTodayRows.compose(emptyList(), habits, false)
        assertEquals(WidgetData.MAX_TASKS + 1, rows.size)
        assertEquals(WidgetRow.MoreTasks, rows.last())
    }

    @Test
    fun composeKeepsQuickAddsWhenTheyFillTheBudget() {
        val tasks = (1..20).map { task("q$it", isQuickAdd = true) } + task("a")
        val rows = WidgetTodayRows.compose(tasks, listOf(habit("1")), false)
        assertEquals(WidgetData.MAX_TASKS + 1, rows.size)
        assertTrue(rows.dropLast(1).all { it is WidgetRow.Task })
        assertEquals(WidgetRow.MoreTasks, rows.last())
    }

    @Test
    fun composeListCutAddsMoreTasks() {
        val rows = WidgetTodayRows.compose(listOf(task("a")), emptyList(), true)
        assertEquals(listOf("t:a", "more"), ids(rows))
    }

    @Test
    fun composeOfNothingIsEmpty() {
        assertTrue(WidgetTodayRows.compose(emptyList(), emptyList(), false).isEmpty())
    }
}

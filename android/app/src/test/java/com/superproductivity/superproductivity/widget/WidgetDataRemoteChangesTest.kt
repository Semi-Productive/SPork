package com.superproductivity.superproductivity.widget

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test
import java.util.Calendar
import java.util.TimeZone

/** What the widget lists once other devices changed tasks after the snapshot. */
class WidgetDataRemoteChangesTest {

    private fun at(day: Int, hour: Int): Long =
        Calendar.getInstance().apply { clear(); set(2026, Calendar.JULY, day, hour, 0) }.timeInMillis

    // Days end at 04:00, as with a start-of-next-day offset of four hours
    private val now = at(17, 12)
    private fun blob(syncedSeq: String = """, "syncedSeq": 10""") =
        """
        {
          "v": 1, "dayStr": "2026-07-17", "validUntil": ${at(18, 4)},
          "tasks": [
            {"id": "a", "title": "A", "isDone": false},
            {"id": "c", "title": "C", "isDone": false},
            {"id": "b", "title": "B", "isDone": true}
          ],
          "projectColors": {"p": "#ff0000"},
          "projects": [{"id": "p", "title": "P", "tasks": [
            {"id": "a", "title": "A", "isDone": false},
            {"id": "x", "title": "X", "isDone": false}
          ]}],
          "tags": [],
          "overdue": [{"id": "o", "title": "O", "isDone": false}],
          "nextDays": [
            {"dayStr": "2026-07-18", "validUntil": ${at(19, 4)}, "tasks": [
              {"id": "n", "title": "N", "isDone": false},
              {"id": "rpt_r_2026-07-18", "title": "R", "isDone": false, "isPending": true}
            ]}
          ]
          $syncedSeq
        }
        """.trimIndent()

    private fun rows(
        vararg changes: Pair<String, RemoteTaskChange>,
        source: WidgetSource? = null,
        json: String = blob(),
        pending: Map<String, Boolean> = emptyMap(),
        nowMs: Long = now,
    ): List<String> =
        WidgetData.parse(json, pending, source, remoteChanges = mapOf(*changes), nowMs = nowMs)
            .map { if (it.isDone) "${it.id}:done" else it.id }

    // b is done, so the widget does not list it
    private val all = listOf("a", "c")

    @Test
    fun checksOffAndReopensTasks() {
        assertEquals(
            listOf("c", "b"),
            rows("a" to RemoteTaskChange(11, isDone = true), "b" to RemoteTaskChange(12, isDone = false)),
        )
    }

    @Test
    fun dropsDoneTasksFromOtherLists() {
        assertEquals(
            listOf("x"),
            rows("a" to RemoteTaskChange(11, isDone = true), source = WidgetSource.Project("p")),
        )
    }

    @Test
    fun dropsDeletedTasksEverywhere() {
        val gone = "a" to RemoteTaskChange(11, isGone = true)
        assertEquals(listOf("c"), rows(gone))
        assertEquals(listOf("x"), rows(gone, source = WidgetSource.Project("p")))
    }

    /** The app applies queued taps before it syncs, so these would be lost. */
    @Test
    fun aDoneStateTheAppDoesNotKnowYetCannotBeToggled() {
        val rows = WidgetData.parse(
            blob(),
            remoteChanges = mapOf(
                "a" to RemoteTaskChange(11, isDone = true),
                "b" to RemoteTaskChange(12, isDone = false),
                "c" to RemoteTaskChange(13, isDone = false)
            ),
            nowMs = now
        )
        assertEquals(listOf("c" to false, "b" to true), rows.map { it.id to it.isPending })
    }

    @Test
    fun aDayStartsTheSameTimeAfterMidnightWhenTheClocksChange() {
        val zone = TimeZone.getDefault()
        TimeZone.setDefault(TimeZone.getTimeZone("Europe/Berlin"))
        try {
            val end = Calendar.getInstance().apply { clear(); set(2026, Calendar.MARCH, 30, 4, 0) }.timeInMillis
            val day = WidgetDayWindow.of(JSONObject("{\"dayStr\": \"2026-03-29\", \"validUntil\": $end}"))!!
            // Four hours after midnight is 05:00 on the day that skips 02:00
            assertEquals(Calendar.getInstance().apply { clear(); set(2026, Calendar.MARCH, 29, 5, 0) }.timeInMillis, day.startMs)
        } finally {
            TimeZone.setDefault(zone)
        }
    }

    @Test
    fun aTapOnThisWidgetWins() {
        assertEquals(all, rows("a" to RemoteTaskChange(11, isDone = true), pending = mapOf("a" to false)))
    }

    @Test
    fun ignoresWhatTheSnapshotAlreadyContains() {
        assertEquals(all, rows("a" to RemoteTaskChange(10, isGone = true)))
        // Without the app's position nothing says whether a change is newer
        assertEquals(all, rows("a" to RemoteTaskChange(11, isGone = true), json = blob(syncedSeq = "")))
    }

    @Test
    fun dropsTasksMovedOffToday() {
        fun movedTo(due: RemoteDue) = rows("a" to RemoteTaskChange(11, due = due))
        val without = listOf("c")
        assertEquals(without, movedTo(RemoteDue()))
        assertEquals(without, movedTo(RemoteDue(day = "2026-07-18")))
        assertEquals(without, movedTo(RemoteDue(timeMs = at(18, 4))))
        assertEquals(all, movedTo(RemoteDue(day = "2026-07-17")))
        // Before 04:00 it is still the 17th for this user, and not yet at 03:00 on the 17th
        assertEquals(all, movedTo(RemoteDue(timeMs = at(18, 3))))
        assertEquals(without, movedTo(RemoteDue(timeMs = at(17, 3))))
    }

    @Test
    fun aNewDueDateDoesNotAffectAProjectList() {
        assertEquals(
            listOf("a", "x"),
            rows("a" to RemoteTaskChange(11, due = RemoteDue()), source = WidgetSource.Project("p")),
        )
    }

    @Test
    fun dropsRescheduledTasksFromOverdue() {
        fun movedTo(due: RemoteDue) = rows("o" to RemoteTaskChange(11, due = due), source = WidgetSource.Overdue)
        assertEquals(emptyList<String>(), movedTo(RemoteDue(day = "2026-07-17")))
        assertEquals(emptyList<String>(), movedTo(RemoteDue()))
        assertEquals(emptyList<String>(), movedTo(RemoteDue(timeMs = at(17, 9))))
        assertEquals(listOf("o"), movedTo(RemoteDue(day = "2026-07-16")))
        assertEquals(listOf("o"), movedTo(RemoteDue(timeMs = at(17, 3))))
    }

    @Test
    fun judgesTheNextDayByItsOwnDate() {
        val tomorrow = at(18, 12)
        assertEquals(listOf("n", "rpt_r_2026-07-18"), rows(nowMs = tomorrow))
        assertEquals(listOf("n", "rpt_r_2026-07-18"), rows("n" to RemoteTaskChange(11, due = RemoteDue(day = "2026-07-18")), nowMs = tomorrow))
        assertEquals(listOf("rpt_r_2026-07-18"), rows("n" to RemoteTaskChange(11, due = RemoteDue(day = "2026-07-17")), nowMs = tomorrow))
    }

    private val today = RemoteDue(day = "2026-07-17")

    @Test
    fun showsNewTitlesEverywhere() {
        val renamed = mapOf("a" to RemoteTaskChange(11, title = "New"))
        for (source in listOf(null, WidgetSource.Project("p"))) {
            assertEquals("New", WidgetData.parse(blob(), emptyMap(), source, remoteChanges = renamed, nowMs = now)[0].title)
        }
    }

    /** The other device may have planned the task before it received a rename. */
    @Test
    fun aCarriedTitleOnlyNamesATaskTheSnapshotLacks() {
        fun planned(seq: Long) = RemoteTaskChange(seq, due = today, carriedTitle = "Old", carriedProjectId = "p")
        val rows = WidgetData.parse(
            blob(),
            remoteChanges = mapOf("a" to planned(11), "o" to planned(12), "new" to planned(13)),
            nowMs = now
        )
        assertEquals(
            listOf(
                WidgetTask("new", "Old", false, "#ff0000", isPending = true),
                WidgetTask("o", "O", false, null),
                WidgetTask("a", "A", false, null)
            ),
            rows.take(3)
        )
    }

    @Test
    fun listsTasksPlannedForTodayNewestFirst() {
        assertEquals(
            listOf("n2", "n1") + all,
            rows(
                "n1" to RemoteTaskChange(11, title = "N1", due = today),
                "n2" to RemoteTaskChange(12, title = "N2", due = RemoteDue(timeMs = at(17, 15))),
                "n3" to RemoteTaskChange(13, title = "N3", due = today, isDone = true),
                "later" to RemoteTaskChange(14, title = "Later", due = RemoteDue(day = "2026-07-18")),
                "undated" to RemoteTaskChange(15, title = "Undated"),
                "deleted" to RemoteTaskChange(16, title = "Deleted", due = today, isGone = true)
            )
        )
    }

    @Test
    fun namesAPlannedTaskFromAnotherListOfTheSnapshot() {
        val rows = WidgetData.parse(
            blob(),
            remoteChanges = mapOf(
                "o" to RemoteTaskChange(11, due = today, projectId = "p"),
                "unknown" to RemoteTaskChange(12, due = today)
            ),
            nowMs = now
        )
        assertEquals(WidgetTask("o", "O", false, "#ff0000"), rows[0])
        assertEquals(3, rows.size)
    }

    @Test
    fun addsPlannedTasksToTodayOnly() {
        val new = "n1" to RemoteTaskChange(11, title = "N1", due = today, projectId = "p")
        assertEquals(listOf("a", "x"), rows(new, source = WidgetSource.Project("p")))
        assertEquals(listOf("o"), rows(new, source = WidgetSource.Overdue))
    }

    @Test
    fun listsASubtaskOnlyWithoutItsParent() {
        fun sub(parentId: String) = "s" to RemoteTaskChange(11, title = "S", due = today, parentId = parentId)
        assertEquals(all, rows(sub("a")))
        assertEquals(listOf("s") + all, rows(sub("elsewhere")))
        assertEquals(
            listOf("new") + all,
            rows(sub("new"), "new" to RemoteTaskChange(12, title = "New", due = today))
        )
        // b is on Today, though hidden as done
        assertEquals(all, rows(sub("b")))
    }

    @Test
    fun aSubtaskShowsOnceItsParentHasLeftToday() {
        assertEquals(
            listOf("s", "c"),
            rows(
                "a" to RemoteTaskChange(11, due = RemoteDue(day = "2026-07-18")),
                "s" to RemoteTaskChange(12, title = "S", due = today, parentId = "a")
            )
        )
    }

    @Test
    fun onlyATaskTheAppHasCanBeCheckedOff() {
        val rows = WidgetData.parse(
            blob(),
            remoteChanges = mapOf(
                "o" to RemoteTaskChange(11, due = today),
                "new" to RemoteTaskChange(12, title = "New", due = today)
            ),
            nowMs = now
        )
        assertEquals(listOf("new" to true, "o" to false), rows.take(2).map { it.id to it.isPending })
    }

    @Test
    fun quickAddsStayAboveTasksPlannedElsewhere() {
        val rows = WidgetData.parse(
            blob(),
            nowMs = now,
            capturesJson = """[{"id": "q", "title": "Q"}]""",
            remoteChanges = mapOf("new" to RemoteTaskChange(11, title = "New", due = today))
        )
        assertEquals(listOf("q", "new") + all, rows.map { it.id })
    }

    @Test
    fun aTaskShowsTheTimeSetElsewhere() {
        fun startsAt(due: RemoteDue) = WidgetData.parse(
            agendaBlob, nowMs = now, remoteChanges = mapOf("t" to RemoteTaskChange(11, due = due))
        ).single { it.id == "t" }.startsAt
        assertEquals(at(17, 16), startsAt(RemoteDue(timeMs = at(17, 16))))
        assertEquals(null, startsAt(today))
    }

    /** Timed task t (09:00), and timed subtask s (10:00) of t. */
    private val agendaBlob =
        """
        {
          "v": 1, "dayStr": "2026-07-17", "validUntil": ${at(18, 4)}, "syncedSeq": 10,
          "tasks": [{"id": "t", "title": "T", "isDone": false, "startsAt": ${at(17, 9)}}],
          "timedSubTasks": [
            {"id": "s", "title": "S", "isDone": false, "startsAt": ${at(17, 10)}, "parentTitle": "T"}
          ],
          "overdue": [{"id": "o", "title": "O", "isDone": false}]
        }
        """.trimIndent()

    @Test
    fun timedSubtasksFollowOtherDevices() {
        fun subTasks(change: RemoteTaskChange) = WidgetTodayRows.timedSubTasks(
            agendaBlob, now, emptyMap(), emptyMap(), mapOf("s" to change)
        ).map { it.id to it.startsAt }
        assertEquals(listOf("s" to at(17, 10)), subTasks(RemoteTaskChange(11, title = "New")))
        assertEquals(listOf("s" to at(17, 15)), subTasks(RemoteTaskChange(11, due = RemoteDue(timeMs = at(17, 15)))))
        val none = emptyList<Pair<String, Long?>>()
        assertEquals(none, subTasks(RemoteTaskChange(11, isDone = true)))
        assertEquals(none, subTasks(RemoteTaskChange(11, isGone = true)))
        assertEquals(none, subTasks(RemoteTaskChange(11, due = RemoteDue(day = "2026-07-18"))))
        // Without its time it is left to its parent's row
        assertEquals(none, subTasks(RemoteTaskChange(11, due = today)))
    }

    @Test
    fun aRescheduledTimedSubtaskIsNotListedTwice() {
        val moved = mapOf("s" to RemoteTaskChange(11, title = "S", due = RemoteDue(timeMs = at(17, 15))))
        assertEquals(listOf("t"), WidgetData.parse(agendaBlob, nowMs = now, remoteChanges = moved).map { it.id })
    }

    @Test
    fun anOverdueTaskPlannedForTodayElsewhereLeavesTheOverdueBlock() {
        fun changes(due: RemoteDue) = mapOf("o" to RemoteTaskChange(11, due = due))
        fun overdue(due: RemoteDue) =
            WidgetTodayRows.overdue(agendaBlob, now, emptyMap(), emptyMap(), changes(due)).first.map { it.id }
        assertEquals(emptyList<String>(), overdue(today))
        assertEquals(
            listOf("o", "t"),
            WidgetData.parse(agendaBlob, nowMs = now, remoteChanges = changes(today)).map { it.id }
        )
        assertEquals(listOf("o"), overdue(RemoteDue(day = "2026-07-15")))
    }

    @Test
    fun theNextRedrawFollowsATimeSetElsewhere() {
        val moved = mapOf("t" to RemoteTaskChange(11, due = RemoteDue(timeMs = at(17, 16))))
        assertEquals(at(17, 16), WidgetTodayRows.nextRenderAt(agendaBlob, now, emptyMap(), emptyMap(), moved))
    }
}

package com.superproductivity.superproductivity.widget

import java.util.Locale
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class QuickAddSheetRulesTest {

    private val today = "2026-12-21" // a Monday
    private val inbox = WidgetProject("INBOX_PROJECT", "Inbox")
    private val work = WidgetProject("p-work", "Work")
    private val errands = WidgetProject("t-err", "errands")
    private val home = WidgetProject("t-home", "home")
    private val cfg = QuickAddConfig(defaultProject = inbox)
    private val projects = listOf(inbox, work)
    private val tags = listOf(errands, home)

    private fun start(
        source: WidgetSource?,
        config: QuickAddConfig = cfg,
        projectList: List<WidgetProject>? = projects,
        tagList: List<WidgetProject>? = tags,
    ) = QuickAddSheetRules.startingPicks(source, today, config, projectList, tagList)

    // --- restoring a draft ---

    private fun restore(
        draft: QuickAddDraft.Content,
        projectList: List<WidgetProject>? = projects,
        tagList: List<WidgetProject>? = tags,
        source: WidgetSource? = null,
    ) = QuickAddSheetRules.restoreDraft(
        draft, start(source, projectList = projectList, tagList = tagList), today, cfg, projectList, tagList
    )

    @Test
    fun aDraftWithPicksReplacesTheWidgetsStartingPicks() {
        val p = QuickAddPicks(day = "2026-12-24", priority = 3, tagIds = listOf("t-err"))
        val s = restore(QuickAddDraft.Content("x", "p-work", p), source = WidgetSource.Tag("t-home"))
        assertEquals(p, s.picks)
        assertEquals("p-work", s.projectId)
    }

    @Test
    fun aDraftWithoutPicksTakesTheWidgetsStartingPicksAndProject() {
        val s = restore(QuickAddDraft.Content("x", null, null), source = WidgetSource.Project("p-work"))
        assertEquals(start(WidgetSource.Project("p-work")), s)
    }

    @Test
    fun aDraftWithoutAProjectKeepsTheDefaultOverTheWidgetsProject() {
        val s = restore(QuickAddDraft.Content("x", null, QuickAddPicks(priority = 2)), source = WidgetSource.Project("p-work"))
        assertNull(s.projectId)
        assertEquals(2, s.picks.priority)
    }

    @Test
    fun dropsTagsTheSnapshotNoLongerLists() {
        val p = QuickAddPicks(tagIds = listOf("t-err", "t-gone"))
        assertEquals(listOf("t-err"), restore(QuickAddDraft.Content("", "p-work", p)).picks.tagIds)
    }

    @Test
    fun resetsAProjectTheSnapshotNoLongerListsToTheDefault() {
        val s = restore(QuickAddDraft.Content("", "p-gone", QuickAddPicks(priority = 1)))
        assertEquals("INBOX_PROJECT", s.projectId)
        assertEquals(1, s.picks.priority)
    }

    @Test
    fun keepsAHiddenDefaultProject() {
        val cfgHidden = QuickAddConfig(defaultProject = WidgetProject("hidden", "Hidden"))
        val s = QuickAddSheetRules.restoreDraft(
            QuickAddDraft.Content("", "hidden", QuickAddPicks()), start(null), today, cfgHidden, projects, tags
        )
        assertEquals("hidden", s.projectId)
    }

    @Test
    fun movesADayThatHasPassedToToday() {
        // e.g. a Today widget's preselect, saved on an earlier day
        val s = restore(QuickAddDraft.Content("", null, QuickAddPicks(day = "2026-12-01", time = "09:00")))
        assertEquals(today, s.picks.day)
        assertEquals("09:00", s.picks.time)
    }

    @Test
    fun keepsAPassedDayThatARepeatIsAnchoredOn() {
        val p = QuickAddPicks(day = "2026-12-18", repeat = "WEEKLY_CURRENT_WEEKDAY")
        assertEquals("2026-12-18", restore(QuickAddDraft.Content("", null, p)).picks.day)
    }

    @Test
    fun keepsTodayAndLaterDays() {
        assertEquals(today, restore(QuickAddDraft.Content("", null, QuickAddPicks(day = today))).picks.day)
        val later = QuickAddPicks(day = "2026-12-24")
        assertEquals("2026-12-24", restore(QuickAddDraft.Content("", null, later)).picks.day)
    }

    @Test
    fun movesAPassedDayAlsoWithoutASnapshot() {
        val p = QuickAddPicks(day = "2026-12-20")
        val s = restore(QuickAddDraft.Content("", null, p), projectList = null, tagList = null)
        assertEquals(today, s.picks.day)
    }

    @Test
    fun withoutASnapshotTheDraftIsKeptAsItIs() {
        val p = QuickAddPicks(tagIds = listOf("t-err"))
        val s = restore(QuickAddDraft.Content("", "p-work", p), projectList = null, tagList = null)
        assertEquals(p, s.picks)
        assertEquals("p-work", s.projectId)
    }

    // --- starting picks ---

    @Test
    fun todayWidgetStartsOnTodayInTheDefaultProject() {
        val s = start(null)
        assertEquals(today, s.picks.day)
        assertEquals("INBOX_PROJECT", s.projectId)
        assertEquals(emptyList<String>(), s.picks.tagIds)
    }

    @Test
    fun projectWidgetStartsWithoutDateInThatProject() {
        val s = start(WidgetSource.Project("p-work"))
        assertNull(s.picks.day)
        assertEquals("p-work", s.projectId)
        assertEquals(emptyList<String>(), s.picks.tagIds)
    }

    @Test
    fun tagWidgetStartsWithoutDateWithThatTagInTheDefaultProject() {
        val s = start(WidgetSource.Tag("t-err"))
        assertNull(s.picks.day)
        assertEquals("INBOX_PROJECT", s.projectId)
        assertEquals(listOf("t-err"), s.picks.tagIds)
    }

    @Test
    fun overdueWidgetStartsLikeToday() {
        val s = start(WidgetSource.Overdue)
        assertEquals(today, s.picks.day)
        assertEquals("INBOX_PROJECT", s.projectId)
        assertEquals(emptyList<String>(), s.picks.tagIds)
    }

    @Test
    fun goneProjectFallsBackLikeToday() {
        val s = start(WidgetSource.Project("p-gone"))
        assertEquals(today, s.picks.day)
        assertEquals("INBOX_PROJECT", s.projectId)
    }

    @Test
    fun goneTagFallsBackLikeToday() {
        val s = start(WidgetSource.Tag("t-gone"))
        assertEquals(today, s.picks.day)
        assertEquals(emptyList<String>(), s.picks.tagIds)
    }

    @Test
    fun noSnapshotStartsOnTodayWithoutProjectOrTags() {
        for (src in listOf(null, WidgetSource.Project("p-work"), WidgetSource.Tag("t-err"))) {
            val s = start(src, QuickAddConfig(), projectList = null, tagList = null)
            assertEquals(today, s.picks.day)
            assertNull(s.projectId)
            assertEquals(emptyList<String>(), s.picks.tagIds)
        }
    }

    @Test
    fun noDefaultProjectLeavesProjectOut() {
        val s = start(null, QuickAddConfig(defaultProject = null))
        assertNull(s.projectId)
        val t = start(WidgetSource.Tag("t-err"), QuickAddConfig(defaultProject = null))
        assertNull(t.projectId)
        assertEquals(listOf("t-err"), t.picks.tagIds)
    }

    @Test
    fun hiddenDefaultProjectIsAValidProjectSource() {
        // the picker lists the default project even when the snapshot hides it
        val s = start(WidgetSource.Project("p-hidden"), projectList = projects + WidgetProject("p-hidden", "Hidden"))
        assertEquals("p-hidden", s.projectId)
        assertNull(s.picks.day)
    }

    // --- chip text ---

    private val labels = QuickAddSheetRules.Labels(
        date = "Date", today = "Today", tomorrow = "Tomorrow", tags = "Tags", priority = "Priority",
        project = "Project", defaultProject = "Default project", none = "none", repeats = "repeats",
        high = "High", medium = "Medium", low = "Low",
    )

    private fun date(picks: QuickAddPicks, is24h: Boolean = true) =
        QuickAddSheetRules.dateChip(picks, today, is24h, Locale.US, labels)

    @Test
    fun dateChipShowsTodayAndTomorrow() {
        assertEquals("Today", date(QuickAddPicks(day = "2026-12-21")).text)
        assertEquals("Tomorrow", date(QuickAddPicks(day = "2026-12-22")).text)
    }

    @Test
    fun dateChipShowsAWeekdayWithinSixDays() {
        assertEquals("Wed", date(QuickAddPicks(day = "2026-12-23")).text)
        assertEquals("Sun", date(QuickAddPicks(day = "2026-12-27")).text)
    }

    @Test
    fun dateChipNamesEveryWeekday() {
        // 2026-12-21 is a Monday; each day 2..6 ahead of "today" shows its own name
        val names = listOf("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")
        val days = listOf("2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27")
        days.forEachIndexed { i, day ->
            val from = QuickAddDays.plusDays(day, -3)
            val chip = QuickAddSheetRules.dateChip(QuickAddPicks(day = day), from, true, Locale.US, labels)
            assertEquals(names[i], chip.text)
        }
    }

    @Test
    fun dateChipShowsAShortDateFromSevenDaysOnAndForThePast() {
        assertEquals("28 Dec", date(QuickAddPicks(day = "2026-12-28")).text)
        assertEquals("19 Dec", date(QuickAddPicks(day = "2026-12-19")).text)
        assertEquals("21 Dec", date(QuickAddPicks(day = "2027-12-21")).text)
    }

    @Test
    fun dateChipAddsTheTimeIn24Hours() {
        assertEquals("Tomorrow 15:00", date(QuickAddPicks(day = "2026-12-22", time = "15:00")).text)
        assertEquals("Today 09:05", date(QuickAddPicks(day = "2026-12-21", time = "09:05")).text)
    }

    @Test
    fun dateChipAddsTheTimeIn12Hours() {
        assertEquals("Tomorrow 3:00 PM", date(QuickAddPicks(day = "2026-12-22", time = "15:00"), false).text)
        assertEquals("Today 12:30 AM", date(QuickAddPicks(day = "2026-12-21", time = "00:30"), false).text)
    }

    @Test
    fun dateChipMarksARepeat() {
        assertEquals("Today ↻", date(QuickAddPicks(day = "2026-12-21", repeat = "DAILY")).text)
        assertEquals(
            "Date: Today, repeats",
            date(QuickAddPicks(day = "2026-12-21", repeat = "DAILY")).description
        )
    }

    @Test
    fun dateChipUnset() {
        val c = date(QuickAddPicks())
        assertEquals("Date", c.text)
        assertEquals("Date: none", c.description)
        assertEquals(false, c.isSet)
    }

    @Test
    fun dateChipDescription() {
        val c = date(QuickAddPicks(day = "2026-12-22", time = "15:00"))
        assertEquals("Date: Tomorrow 15:00", c.description)
        assertEquals(true, c.isSet)
    }

    @Test
    fun tagsChipShowsFirstTagAndCountOfTheRest() {
        assertEquals("Tags", QuickAddSheetRules.tagsChip(emptyList(), tags, labels).text)
        assertEquals("Tags: none", QuickAddSheetRules.tagsChip(emptyList(), tags, labels).description)
        assertEquals("#errands", QuickAddSheetRules.tagsChip(listOf("t-err"), tags, labels).text)
        val two = QuickAddSheetRules.tagsChip(listOf("t-err", "t-home"), tags, labels)
        assertEquals("#errands +1", two.text)
        assertEquals("Tags: #errands, #home", two.description)
        val three = QuickAddSheetRules.tagsChip(listOf("t-err", "t-home", "t-x"), tags + WidgetProject("t-x", "x"), labels)
        assertEquals("#errands +2", three.text)
    }

    @Test
    fun tagsChipIgnoresUnlistedTags() {
        assertEquals("Tags", QuickAddSheetRules.tagsChip(listOf("t-gone"), tags, labels).text)
        assertEquals("#home", QuickAddSheetRules.tagsChip(listOf("t-gone", "t-home"), tags, labels).text)
    }

    @Test
    fun priorityChip() {
        assertEquals("High", QuickAddSheetRules.priorityChip(3, labels).text)
        assertEquals("Medium", QuickAddSheetRules.priorityChip(2, labels).text)
        assertEquals("Low", QuickAddSheetRules.priorityChip(1, labels).text)
        assertEquals("Priority: High", QuickAddSheetRules.priorityChip(3, labels).description)
        val unset = QuickAddSheetRules.priorityChip(null, labels)
        assertEquals("Priority", unset.text)
        assertEquals("Priority: none", unset.description)
    }

    @Test
    fun projectChip() {
        val c = QuickAddSheetRules.projectChip("p-work", projects, labels)
        assertEquals("Work", c.text)
        assertEquals("Project: Work", c.description)
    }

    @Test
    fun projectChipSaysDefaultProjectWithoutAKnownProject() {
        assertEquals("Default project", QuickAddSheetRules.projectChip(null, projects, labels).text)
        assertEquals("Default project", QuickAddSheetRules.projectChip("p-gone", projects, labels).text)
        assertEquals("Default project", QuickAddSheetRules.projectChip("p-work", null, labels).text)
        assertEquals(
            "Project: Default project",
            QuickAddSheetRules.projectChip(null, null, labels).description
        )
    }

    // --- project choices ---

    @Test
    fun projectChoicesAddAHiddenDefaultProjectOnce() {
        val hidden = WidgetProject("p-hidden", "Hidden")
        assertEquals(
            listOf(work, hidden),
            QuickAddSheetRules.projectChoices(listOf(work), QuickAddConfig(defaultProject = hidden))
        )
        assertEquals(
            projects,
            QuickAddSheetRules.projectChoices(projects, cfg)
        )
        assertEquals(projects, QuickAddSheetRules.projectChoices(projects, QuickAddConfig()))
    }
}

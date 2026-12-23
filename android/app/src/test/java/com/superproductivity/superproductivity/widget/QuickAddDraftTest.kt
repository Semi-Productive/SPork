package com.superproductivity.superproductivity.widget

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class QuickAddDraftTest {

    @get:Rule
    val tmp = TemporaryFolder()

    private val json get() = File(tmp.root, "quick-add-draft.json")
    private val legacy get() = File(tmp.root, "quick-add-draft.txt")
    private fun draft() = QuickAddDraft(tmp.root)

    private val picks = QuickAddPicks(
        day = "2026-12-22", time = "15:00", remindOption = "m5", repeat = "WEEKLY_CURRENT_WEEKDAY",
        tagIds = listOf("t1", "t2"), priority = 3,
    )

    @Test
    fun isEmptyWithoutADraft() {
        assertEquals("", draft().read())
        assertNull(draft().load())
    }

    @Test
    fun roundTripsTheTextTheProjectAndEveryPick() {
        draft().save(QuickAddDraft.Content("Café für Anna 🎉 @tom ", "p1", picks))
        assertEquals(QuickAddDraft.Content("Café für Anna 🎉 @tom ", "p1", picks), draft().load())
    }

    @Test
    fun roundTripsPicksWithoutText() {
        draft().save(QuickAddDraft.Content("", null, QuickAddPicks(day = "2026-12-22", priority = 3)))
        assertEquals(
            QuickAddDraft.Content("", null, QuickAddPicks(day = "2026-12-22", priority = 3)),
            draft().load()
        )
    }

    @Test
    fun keepsOnlyTheLatestDraft() {
        draft().save(QuickAddDraft.Content("Call Anna tomorrow", null, picks))
        draft().save(QuickAddDraft.Content("Call", null, QuickAddPicks()))
        assertEquals(QuickAddDraft.Content("Call", null, QuickAddPicks()), draft().load())
    }

    @Test
    fun clearRemovesTheDraft() {
        draft().save(QuickAddDraft.Content("Call Anna", null, picks))
        draft().clear()
        assertFalse(json.exists())
        assertNull(draft().load())
    }

    @Test
    fun leavesNoTemporaryFileBehind() {
        draft().save(QuickAddDraft.Content("Call Anna", null, picks))
        assertEquals(listOf("quick-add-draft.json"), tmp.root.list()!!.toList())
    }

    @Test
    fun readsTheLegacyTextFileWithoutPicks() {
        legacy.writeText("Call Anna")
        assertEquals(QuickAddDraft.Content("Call Anna", null, null), draft().load())
        assertEquals("Call Anna", draft().read())
    }

    @Test
    fun deletesTheLegacyFileOnTheNextSave() {
        legacy.writeText("Call Anna")
        draft().save(QuickAddDraft.Content("Call Anna 2", null, picks))
        assertFalse(legacy.exists())
        assertEquals("Call Anna 2", draft().load()?.text)
    }

    @Test
    fun clearAlsoRemovesTheLegacyFile() {
        legacy.writeText("Call Anna")
        draft().clear()
        assertFalse(legacy.exists())
    }

    @Test
    fun textOnlyApiKeepsTheTextExactlyAsTyped() {
        draft().save("Café für Anna 🎉 @tom ")
        assertEquals("Café für Anna 🎉 @tom ", draft().read())
    }

    @Test
    fun textOnlyApiWritesADraftWithoutPicks() {
        draft().save("Call Anna")
        assertEquals(QuickAddDraft.Content("Call Anna", null, null), draft().load())
    }

    @Test
    fun blankTextOnlyDraftRemovesTheDraft() {
        draft().save("Call Anna")
        draft().save("  ")
        assertFalse(json.exists())
        assertEquals("", draft().read())
    }

    @Test
    fun tornJsonReadsAsNoDraft() {
        json.writeText("{\"v\":1,\"text\":\"Call An")
        assertNull(draft().load())
        assertEquals("", draft().read())
    }

    @Test
    fun jsonOfTheWrongShapeReadsAsNoDraft() {
        json.writeText("[1,2]")
        assertNull(draft().load())
        json.writeText("{\"v\":1,\"text\":5}")
        assertNull(draft().load())
    }

    @Test
    fun dropsInvalidPickFieldsOnReadOneByOne() {
        json.writeText(
            "{\"v\":1,\"text\":\"x\",\"picks\":{\"day\":\"nope\",\"priority\":2,\"tagIds\":[\"t1\"]}}"
        )
        assertEquals(
            QuickAddDraft.Content("x", null, QuickAddPicks(priority = 2, tagIds = listOf("t1"))),
            draft().load()
        )
    }

    @Test
    fun aDraftIsTextOrPicksOrAProjectThatDiffersFromTheStart() {
        val start = QuickAddSheetRules.Start(QuickAddPicks(day = "2026-12-21"), "inbox")
        assertFalse(QuickAddDraft.isDraft("  ", start.picks, "inbox", start))
        assertTrue(QuickAddDraft.isDraft("Call", start.picks, "inbox", start))
        assertTrue(QuickAddDraft.isDraft("", start.picks.copy(priority = 3), "inbox", start))
        assertTrue(QuickAddDraft.isDraft("", QuickAddPicks(), "inbox", start))
        assertTrue(QuickAddDraft.isDraft("", start.picks, "p1", start))
    }
}

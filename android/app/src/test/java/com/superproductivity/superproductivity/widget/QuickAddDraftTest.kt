package com.superproductivity.superproductivity.widget

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class QuickAddDraftTest {

    @get:Rule
    val tmp = TemporaryFolder()

    private val file get() = File(tmp.root, "draft.txt")
    private fun draft() = QuickAddDraft(file)

    @Test
    fun isEmptyWithoutADraft() {
        assertEquals("", draft().read())
    }

    @Test
    fun keepsTheTextExactlyAsTyped() {
        draft().save("Café für Anna 🎉 @tom ")
        assertEquals("Café für Anna 🎉 @tom ", draft().read())
    }

    @Test
    fun keepsOnlyTheLatestText() {
        draft().save("Call Anna tomorrow")
        draft().save("Call")
        assertEquals("Call", draft().read())
    }

    @Test
    fun blankTextRemovesTheDraft() {
        draft().save("Call Anna")
        draft().save("  ")
        assertFalse(file.exists())
        assertEquals("", draft().read())
    }
}

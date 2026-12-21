package com.superproductivity.superproductivity.widget

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class QuickAddConfigTest {

    private val defaults = QuickAddConfig(1, "AtStart", null)

    private fun snapshot(quickAdd: String?, v: Int = 1) =
        """{"v":$v${quickAdd?.let { ""","quickAdd":$it""" } ?: ""}}"""

    @Test
    fun readsEveryField() {
        val json = snapshot(
            """{"firstDayOfWeek":0,"defaultRemindOption":"m15",""" +
                """"defaultProject":{"id":"p1","title":"Work"}}"""
        )
        assertEquals(
            QuickAddConfig(0, "m15", WidgetProject("p1", "Work")),
            WidgetData.parseQuickAddConfig(json)
        )
    }

    @Test
    fun missingObjectGivesDefaults() {
        assertEquals(defaults, WidgetData.parseQuickAddConfig(snapshot(null)))
    }

    @Test
    fun missingFieldsGiveDefaultsOneByOne() {
        assertEquals(
            QuickAddConfig(6, "AtStart", null),
            WidgetData.parseQuickAddConfig(snapshot("""{"firstDayOfWeek":6}"""))
        )
        assertEquals(
            QuickAddConfig(1, "h1", null),
            WidgetData.parseQuickAddConfig(snapshot("""{"defaultRemindOption":"h1"}"""))
        )
    }

    @Test
    fun unknownRemindOptionFallsBackToAtStart() {
        assertEquals(
            "AtStart",
            WidgetData.parseQuickAddConfig(snapshot("""{"defaultRemindOption":"m99"}""")).defaultRemindOption
        )
    }

    @Test
    fun doNotRemindIsKept() {
        assertEquals(
            "DoNotRemind",
            WidgetData.parseQuickAddConfig(snapshot("""{"defaultRemindOption":"DoNotRemind"}""")).defaultRemindOption
        )
    }

    @Test
    fun unusableFirstDayFallsBackToMonday() {
        listOf("7", "-1", "1.5", "\"2\"", "null").forEach {
            assertEquals(
                it,
                1,
                WidgetData.parseQuickAddConfig(snapshot("""{"firstDayOfWeek":$it}""")).firstDayOfWeek
            )
        }
    }

    @Test
    fun incompleteDefaultProjectIsDropped() {
        listOf(
            """{"id":"p1"}""",
            """{"title":"Work"}""",
            """{"id":"","title":"Work"}""",
            """{"id":"p1","title":null}""",
            """{"id":1,"title":"Work"}""",
            "\"p1\"",
            "null"
        ).forEach {
            assertNull(
                it,
                WidgetData.parseQuickAddConfig(snapshot("""{"defaultProject":$it}""")).defaultProject
            )
        }
    }

    @Test
    fun unknownVersionUnreadableAndMissingBlobGiveDefaults() {
        val json = snapshot("""{"firstDayOfWeek":0,"defaultRemindOption":"m5"}""", v = 2)
        assertEquals(defaults, WidgetData.parseQuickAddConfig(json))
        assertEquals(defaults, WidgetData.parseQuickAddConfig("not json"))
        assertEquals(defaults, WidgetData.parseQuickAddConfig(""))
        assertEquals(defaults, WidgetData.parseQuickAddConfig(null))
    }
}

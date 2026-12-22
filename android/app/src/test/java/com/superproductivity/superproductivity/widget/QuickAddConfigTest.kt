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
            QuickAddConfig.parse(json)
        )
    }

    @Test
    fun missingObjectGivesDefaults() {
        assertEquals(defaults, QuickAddConfig.parse(snapshot(null)))
    }

    @Test
    fun missingFieldsGiveDefaultsOneByOne() {
        assertEquals(
            QuickAddConfig(6, "AtStart", null),
            QuickAddConfig.parse(snapshot("""{"firstDayOfWeek":6}"""))
        )
        assertEquals(
            QuickAddConfig(1, "h1", null),
            QuickAddConfig.parse(snapshot("""{"defaultRemindOption":"h1"}"""))
        )
    }

    @Test
    fun unknownRemindOptionFallsBackToAtStart() {
        assertEquals(
            "AtStart",
            QuickAddConfig.parse(snapshot("""{"defaultRemindOption":"m99"}""")).defaultRemindOption
        )
    }

    @Test
    fun doNotRemindIsKept() {
        assertEquals(
            "DoNotRemind",
            QuickAddConfig.parse(snapshot("""{"defaultRemindOption":"DoNotRemind"}""")).defaultRemindOption
        )
    }

    @Test
    fun unusableFirstDayFallsBackToMonday() {
        listOf("7", "-1", "1.5", "\"2\"", "null").forEach {
            assertEquals(
                it,
                1,
                QuickAddConfig.parse(snapshot("""{"firstDayOfWeek":$it}""")).firstDayOfWeek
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
                QuickAddConfig.parse(snapshot("""{"defaultProject":$it}""")).defaultProject
            )
        }
    }

    @Test
    fun unknownVersionUnreadableAndMissingBlobGiveDefaults() {
        val json = snapshot("""{"firstDayOfWeek":0,"defaultRemindOption":"m5"}""", v = 2)
        assertEquals(defaults, QuickAddConfig.parse(json))
        assertEquals(defaults, QuickAddConfig.parse("not json"))
        assertEquals(defaults, QuickAddConfig.parse(""))
        assertEquals(defaults, QuickAddConfig.parse(null))
    }
}

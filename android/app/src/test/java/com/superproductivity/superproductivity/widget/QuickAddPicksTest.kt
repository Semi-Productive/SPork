package com.superproductivity.superproductivity.widget

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class QuickAddPicksTest {

    private val full = QuickAddPicks(
        day = "2026-12-22",
        time = "15:00",
        remindOption = "AtStart",
        repeat = "WEEKLY_CURRENT_WEEKDAY",
        tagIds = listOf("t_errands", "t b"),
        priority = 3,
    )

    @Test
    fun roundTripsEveryField() {
        assertEquals(full, QuickAddPicks.fromJson(JSONObject(full.toJson().toString())))
    }

    @Test
    fun writesNothingForAnUnsetField() {
        assertEquals(0, QuickAddPicks().toJson().length())
        val o = QuickAddPicks(day = "2026-12-22", priority = 1).toJson()
        assertEquals(setOf("day", "priority"), o.keys().asSequence().toSet())
        assertFalse(o.toString().contains("null"))
    }

    @Test
    fun writesNoTimeWithoutADay() {
        assertFalse(QuickAddPicks(time = "15:00").toJson().has("time"))
    }

    @Test
    fun readsNoObjectAndAnEmptyObjectAsNothingPicked() {
        assertEquals(QuickAddPicks(), QuickAddPicks.fromJson(null))
        assertEquals(QuickAddPicks(), QuickAddPicks.fromJson(JSONObject()))
    }

    @Test
    fun dropsAnInvalidFieldOnItsOwn() {
        val o = JSONObject(full.toJson().toString()).put("priority", 4).put("repeat", "CUSTOM")
        val read = QuickAddPicks.fromJson(o)
        assertEquals(full.copy(priority = null, repeat = null), read)
    }

    @Test
    fun dropsAnInvalidDayAndItsTime() {
        for (bad in listOf("2026-02-30", "2026-13-01", "22-12-2026", "2026-12-2", "")) {
            val read = QuickAddPicks.fromJson(JSONObject().put("day", bad).put("time", "15:00"))
            assertNull(bad, read.day)
            assertNull(bad, read.time)
        }
        assertEquals("2028-02-29", QuickAddPicks.fromJson(JSONObject().put("day", "2028-02-29")).day)
        assertNull(QuickAddPicks.fromJson(JSONObject().put("day", "2027-02-29")).day)
    }

    @Test
    fun dropsAnInvalidTimeButKeepsTheDay() {
        for (bad in listOf("24:00", "9:30", "12:60", "noon")) {
            val read = QuickAddPicks.fromJson(JSONObject().put("day", "2026-12-22").put("time", bad))
            assertEquals("2026-12-22", read.day)
            assertNull(bad, read.time)
        }
    }

    @Test
    fun dropsAnUnknownReminderOption() {
        assertNull(QuickAddPicks.fromJson(JSONObject().put("remindOption", "m7")).remindOption)
        assertEquals("DoNotRemind", QuickAddPicks.fromJson(JSONObject().put("remindOption", "DoNotRemind")).remindOption)
    }

    @Test
    fun readsOnlyPrioritiesOneToThreeAsWholeNumbers() {
        for (ok in 1..3) {
            assertEquals(ok, QuickAddPicks.fromJson(JSONObject().put("priority", ok)).priority)
        }
        for (bad in listOf<Any>(0, 4, 2.5, "2", JSONObject.NULL)) {
            assertNull(bad.toString(), QuickAddPicks.fromJson(JSONObject().put("priority", bad)).priority)
        }
    }

    @Test
    fun keepsOnlyStringTagIds() {
        val tags = JSONArray().put("a").put(5).put(JSONObject.NULL).put("b")
        assertEquals(listOf("a", "b"), QuickAddPicks.fromJson(JSONObject().put("tagIds", tags)).tagIds)
        assertTrue(QuickAddPicks.fromJson(JSONObject().put("tagIds", "a")).tagIds.isEmpty())
    }

    @Test
    fun treatsJsonNullAsUnset() {
        val o = JSONObject().put("day", JSONObject.NULL).put("remindOption", JSONObject.NULL)
        assertEquals(QuickAddPicks(), QuickAddPicks.fromJson(o))
    }
}

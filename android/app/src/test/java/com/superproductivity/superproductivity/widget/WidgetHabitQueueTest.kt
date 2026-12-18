package com.superproductivity.superproductivity.widget

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class WidgetHabitQueueTest {

    @Test
    fun keyRoundTrips() {
        val key = WidgetHabitQueue.key("habit1", "2026-12-17")
        assertEquals("habit1" to "2026-12-17", WidgetHabitQueue.parseKey(key))
    }

    @Test
    fun keyRoundTripsWhenTheIdContainsThePipe() {
        val key = WidgetHabitQueue.key("a|b", "2026-12-17")
        assertEquals("a|b" to "2026-12-17", WidgetHabitQueue.parseKey(key))
    }

    @Test
    fun malformedKeysDoNotParse() {
        assertNull(WidgetHabitQueue.parseKey("nopipe"))
        assertNull(WidgetHabitQueue.parseKey("|2026-12-17"))
        assertNull(WidgetHabitQueue.parseKey("habit|"))
    }

    // Ticked, read by Angular, un-ticked before the acknowledge: the second tap stays.
    @Test
    fun acknowledgeKeepsEntriesReTappedSinceTheRead() {
        val remaining = WidgetDoneQueue.withoutAcknowledged(
            """{"h1|2026-12-17":false,"h2|2026-12-17":true}""",
            """{"h1|2026-12-17":true,"h2|2026-12-17":true}""",
        )
        assertEquals("""{"h1|2026-12-17":false}""", JSONObject(remaining!!).toString())
    }

    @Test
    fun tapTimesExpireAfterTheGrace() {
        val now = 1_000_000L
        val stored = JSONObject()
            .put("fresh|d", now - 1_000L)
            .put("old|d", now - WidgetData.PROJECT_DONE_TASK_GRACE_MS - 1L)
            .put("unknown|d", 0L)
        assertEquals(mapOf("fresh|d" to now - 1_000L), WidgetHabitQueue.activeTapTimes(stored, now))
    }
}

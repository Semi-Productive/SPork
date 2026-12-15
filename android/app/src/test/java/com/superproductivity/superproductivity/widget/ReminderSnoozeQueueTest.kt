package com.superproductivity.superproductivity.widget

import org.json.JSONArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ReminderSnoozeQueueTest {

    private fun ids(queueJson: String?): List<String> {
        val entries = JSONArray(queueJson!!)
        return (0 until entries.length()).map { entries.getJSONObject(it).getString("id") }
    }

    @Test
    fun acknowledgedEventIsRemoved() {
        val remaining = ReminderSnoozeQueue.withoutAcknowledged(
            """[{"id":"u1","taskId":"a","newRemindAt":5,"reminderType":"TASK"},""" +
                """{"id":"u2","taskId":"a","newRemindAt":9,"reminderType":"TASK"}]""",
            "u1",
        )
        assertEquals(listOf("u2"), ids(remaining))
        assertEquals(9L, JSONArray(remaining!!).getJSONObject(0).getLong("newRemindAt"))
    }

    @Test
    fun nothingRemainsWhenEveryEventIsAcknowledged() {
        assertNull(
            ReminderSnoozeQueue.withoutAcknowledged(
                """[{"id":"u1","taskId":"a","newRemindAt":5,"reminderType":"TASK"}]""",
                "u1",
            ),
        )
    }

    @Test
    fun unreadableQueueRemovesNothing() {
        assertEquals("not json", ReminderSnoozeQueue.withoutAcknowledged("not json", "u1"))
    }

    // Events queued by the app version before acknowledge() have no id; some
    // predate deadline notifications and have no reminder type either.
    @Test
    fun legacyEventsGetAnIdFromTheirContent() {
        val queue = """[{"taskId":"a","newRemindAt":1700000000000,"reminderType":"DEADLINE"},""" +
            """{"taskId":"b","newRemindAt":5},""" +
            """{"id":"u1","taskId":"c","newRemindAt":7,"reminderType":"TASK"}]"""
        val withIds = ReminderSnoozeQueue.withIds(queue)
        assertEquals(
            listOf("legacy:a:1700000000000:DEADLINE", "legacy:b:5:", "u1"),
            ids(withIds),
        )
        val first = JSONArray(withIds!!).getJSONObject(0)
        assertEquals("a", first.getString("taskId"))
        assertEquals(1700000000000L, first.getLong("newRemindAt"))
        assertEquals("DEADLINE", first.getString("reminderType"))
        assertEquals(ids(withIds), ids(ReminderSnoozeQueue.withIds(queue)))
    }

    @Test
    fun legacyEventIsAcknowledgedByItsDerivedId() {
        val remaining = ReminderSnoozeQueue.withoutAcknowledged(
            """[{"taskId":"a","newRemindAt":5,"reminderType":"TASK"},""" +
                """{"id":"u1","taskId":"b","newRemindAt":7,"reminderType":"TASK"}]""",
            "legacy:a:5:TASK",
        )
        assertEquals(listOf("u1"), ids(remaining))
    }

    @Test
    fun unusableEventIsDropped() {
        assertEquals(
            listOf("u1"),
            ids(
                ReminderSnoozeQueue.withIds(
                    """[{"taskId":"a"},"b",{"id":"u1","taskId":"c","newRemindAt":7}]""",
                ),
            ),
        )
    }
}

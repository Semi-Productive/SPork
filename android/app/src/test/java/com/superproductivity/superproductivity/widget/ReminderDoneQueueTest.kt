package com.superproductivity.superproductivity.widget

import org.json.JSONArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ReminderDoneQueueTest {

    private fun ids(queueJson: String?): List<String> {
        val entries = JSONArray(queueJson!!)
        return (0 until entries.length()).map { entries.getJSONObject(it).getString("id") }
    }

    @Test
    fun acknowledgedEntryIsRemoved() {
        val remaining = ReminderDoneQueue.withoutAcknowledged(
            """[{"id":"u1","taskId":"a","at":1},{"id":"u2","taskId":"b","at":2}]""",
            "u1",
        )
        assertEquals(listOf("u2"), ids(remaining))
        assertEquals("b", JSONArray(remaining!!).getJSONObject(0).getString("taskId"))
    }

    @Test
    fun nothingRemainsWhenEveryEntryIsAcknowledged() {
        assertNull(ReminderDoneQueue.withoutAcknowledged("""[{"id":"u1","taskId":"a"}]""", "u1"))
    }

    // A second Done tap on the same task between Angular's read and its
    // acknowledgement is a new entry and stays queued.
    @Test
    fun tapQueuedSinceTheReadStays() {
        val remaining = ReminderDoneQueue.withoutAcknowledged(
            """[{"id":"u1","taskId":"a"},{"id":"u2","taskId":"a"}]""",
            "u1",
        )
        assertEquals(listOf("u2"), ids(remaining))
    }

    @Test
    fun acknowledgingAnUnknownIdChangesNothing() {
        val remaining = ReminderDoneQueue.withoutAcknowledged(
            """[{"id":"u1","taskId":"a"}]""",
            "gone",
        )
        assertEquals(listOf("u1"), ids(remaining))
    }

    @Test
    fun unreadableQueueRemovesNothing() {
        assertEquals("not json", ReminderDoneQueue.withoutAcknowledged("not json", "u1"))
        assertNull(ReminderDoneQueue.withIds("not json"))
    }

    // Taps queued by the app version before acknowledge() are bare task ids.
    @Test
    fun legacyTapsGetAnIdThatIsStableAcrossReads() {
        val queue = """["a",{"id":"u1","taskId":"b"}]"""
        val first = ReminderDoneQueue.withIds(queue)
        assertEquals(listOf("legacy:a", "u1"), ids(first))
        assertEquals("a", JSONArray(first!!).getJSONObject(0).getString("taskId"))
        assertEquals(ids(first), ids(ReminderDoneQueue.withIds(queue)))
    }

    @Test
    fun legacyTapIsAcknowledgedByItsDerivedId() {
        val remaining = ReminderDoneQueue.withoutAcknowledged(
            """["a","a",{"id":"u1","taskId":"b"}]""",
            "legacy:a",
        )
        assertEquals(listOf("u1"), ids(remaining))
    }

    // Legacy online mode can load a web app that predates acknowledge() and
    // reads task ids only.
    @Test
    fun clearingReadKeepsTheOldShape() {
        val taskIds = JSONArray(
            ReminderDoneQueue.toTaskIds("""["a",{"id":"u1","taskId":"b","at":1}]""")!!,
        )
        assertEquals(listOf("a", "b"), (0 until taskIds.length()).map { taskIds.getString(it) })
    }
}

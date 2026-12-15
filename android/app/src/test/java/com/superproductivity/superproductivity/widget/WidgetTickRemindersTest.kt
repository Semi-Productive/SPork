package com.superproductivity.superproductivity.widget

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class WidgetTickRemindersTest {
    @Test
    fun `drops the reminder of a task ticked done on the widget`() {
        assertTrue(isReminderForWidgetDoneTask("task-1", mapOf("task-1" to true)))
    }

    @Test
    fun `rings when the tick was undone on the widget`() {
        assertFalse(isReminderForWidgetDoneTask("task-1", mapOf("task-1" to false)))
    }

    @Test
    fun `rings when another task was ticked`() {
        assertFalse(isReminderForWidgetDoneTask("task-1", mapOf("task-2" to true)))
    }

    @Test
    fun `rings when nothing is queued`() {
        assertFalse(isReminderForWidgetDoneTask("task-1", emptyMap()))
    }
}

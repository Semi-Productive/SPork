package com.superproductivity.superproductivity.service

import com.superproductivity.superproductivity.widget.QuickAddReminder
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class OpensTaskOnTapTest {
    @Test
    fun `a quick add reminder has no task to open, so its tap and actions stay off`() {
        assertFalse(ReminderNotificationHelper.opensTaskOnTap(QuickAddReminder.TYPE))
    }

    @Test
    fun `task reminders keep their tap and actions`() {
        assertTrue(ReminderNotificationHelper.opensTaskOnTap("TASK"))
        assertTrue(ReminderNotificationHelper.opensTaskOnTap("DUE_DATE"))
        assertTrue(ReminderNotificationHelper.opensTaskOnTap("DEADLINE"))
        assertTrue(ReminderNotificationHelper.opensTaskOnTap("SOMETHING_NEW"))
    }
}

package com.superproductivity.superproductivity.widget

import com.superproductivity.superproductivity.service.BackgroundReminderSettingsStore.Settings
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.util.TimeZone

class QuickAddReminderTest {

    private val berlin = TimeZone.getTimeZone("Europe/Berlin")
    private val minute = 60_000L
    private val hour = 60 * minute
    private val day = 24 * hour

    /** 2026-12-24 15:00 in Europe/Berlin (14:00 UTC). */
    private val due = 1_798_120_800_000L

    /** Eight days before [due]: even the w1 lead (seven days) is still in the future. */
    private val now = due - 8 * day

    private fun picks(
        day: String? = "2026-12-24",
        time: String? = "15:00",
        remindOption: String? = "AtStart",
        repeat: String? = null,
    ) = QuickAddPicks(day = day, time = time, remindOption = remindOption, repeat = repeat)

    private fun trigger(picks: QuickAddPicks, nowMs: Long = now) =
        QuickAddReminder.triggerAtMs(picks, 0L, nowMs, berlin)

    @Test
    fun theDueInstantIsTheBerlinWallClockTime() {
        assertEquals(due, QuickAddDays.dueAtMs("2026-12-24", "15:00", 0L, berlin))
    }

    @Test
    fun triggerIsTheDueInstantMinusEachLead() {
        val leads = mapOf(
            "AtStart" to 0L,
            "m5" to 5 * minute,
            "m10" to 10 * minute,
            "m15" to 15 * minute,
            "m30" to 30 * minute,
            "h1" to hour,
            "d1" to day,
            "d3" to 3 * day,
            "w1" to 7 * day,
        )
        for ((lead, before) in leads) {
            assertEquals(lead, due - before, trigger(picks(remindOption = lead)) ?: -1L)
        }
    }

    @Test
    fun noTriggerWithoutDayOrTimeOrLeadOrForDoNotRemind() {
        assertNull(trigger(picks(day = null, time = null)))
        assertNull(trigger(picks(time = null)))
        assertNull(trigger(picks(remindOption = null)))
        assertNull(trigger(picks(remindOption = "DoNotRemind")))
    }

    @Test
    fun noTriggerThatIsNotInTheFuture() {
        assertNull(trigger(picks(), nowMs = due))
        assertNull(trigger(picks(), nowMs = due + 1))
        assertNull(trigger(picks(remindOption = "m5"), nowMs = due - 5 * minute))
    }

    @Test
    fun aRepeatArmsOnlyWhenTheFirstInstanceIsThePickedDay() {
        // repeat to qualifying day, then non-qualifying day
        val table = listOf(
            Triple("DAILY", "2026-12-24", null),
            Triple("WEEKLY_CURRENT_WEEKDAY", "2026-12-24", null),
            Triple("MONTHLY_CURRENT_DATE", "2026-12-24", null),
            Triple("YEARLY_CURRENT_DATE", "2026-12-24", null),
            Triple("MONDAY_TO_FRIDAY", "2026-12-24", "2026-12-26"), // Thu arms, Sat does not
            Triple("MONTHLY_NTH_WEEKDAY", "2026-12-28", "2026-12-29"), // 28th arms, 29th does not
            Triple("MONTHLY_FIRST_DAY", "2027-01-01", "2026-12-24"),
            Triple("MONTHLY_LAST_DAY", "2026-12-31", "2026-12-30"),
        )
        for ((repeat, qualifying, notQualifying) in table) {
            val armed = trigger(picks(day = qualifying, repeat = repeat))
            assertEquals("$repeat on $qualifying", QuickAddDays.dueAtMs(qualifying, "15:00", 0L, berlin), armed ?: -1L)
            if (notQualifying != null) {
                assertNull("$repeat on $notQualifying", trigger(picks(day = notQualifying, repeat = repeat)))
            }
        }
    }

    @Test
    fun anUnknownRepeatIsNotArmed() {
        assertNull(trigger(picks(repeat = "SOMETIME_LATER")))
    }

    @Test
    fun aRepeatCapsALongLeadAtAnHour() {
        assertEquals(due - hour, trigger(picks(remindOption = "d1", repeat = "DAILY")))
        assertEquals(due - hour, trigger(picks(remindOption = "w1", repeat = "DAILY")))
        // a short lead is already under the cap
        assertEquals(due - 5 * minute, trigger(picks(remindOption = "m5", repeat = "DAILY")))
        // without a repeat the long lead is kept
        assertEquals(due - day, trigger(picks(remindOption = "d1")))
    }

    @Test
    fun aDayLeadOnADstDayIsTwentyFourHoursOfInstantTime() {
        // Berlin switches to summer time on 2026-03-29
        val dstDue = QuickAddDays.dueAtMs("2026-03-29", "15:00", 0L, berlin)
        // "now" must be before the trigger: the shared one is months after this day
        val beforeDst = dstDue - 2 * day
        assertEquals(dstDue - day, trigger(picks(day = "2026-03-29", remindOption = "d1"), beforeDst))
    }

    @Test
    fun shouldArmNeedsRemindersEnabledAndNotificationsAllowed() {
        assertEquals(true, QuickAddReminder.shouldArm(Settings(isDisabled = false, useAlarmStyle = false), true))
        assertEquals(false, QuickAddReminder.shouldArm(Settings(isDisabled = true, useAlarmStyle = false), true))
        assertEquals(false, QuickAddReminder.shouldArm(Settings(isDisabled = false, useAlarmStyle = true), false))
    }
}

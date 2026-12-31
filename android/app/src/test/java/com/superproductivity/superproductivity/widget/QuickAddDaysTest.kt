package com.superproductivity.superproductivity.widget

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.GregorianCalendar
import java.util.Locale
import java.util.TimeZone

class QuickAddDaysTest {

    private val berlin = TimeZone.getTimeZone("Europe/Berlin")
    private val hour = 3_600_000L

    private fun ms(tz: TimeZone, y: Int, m: Int, d: Int, h: Int, min: Int = 0): Long =
        GregorianCalendar(tz, Locale.ROOT).apply {
            clear()
            set(y, m - 1, d, h, min, 0)
        }.timeInMillis

    private fun snapshot(): JSONObject = JSONObject(
        """{"v":1,"dayStr":"2026-12-21","validUntil":${ms(berlin, 2026, 12, 22, 4)},
        "nextDays":[{"dayStr":"2026-12-22","validUntil":${ms(berlin, 2026, 12, 23, 4)}},
                    {"dayStr":"2026-12-23","validUntil":${ms(berlin, 2026, 12, 24, 4)}}]}"""
    )

    // today

    @Test
    fun todayIsTheRootDayWhileItCoversNow() {
        assertEquals("2026-12-21", QuickAddDays.today(snapshot(), 4 * hour, ms(berlin, 2026, 12, 21, 10), berlin))
    }

    @Test
    fun todayIsTheNextDaysEntryOnceTheRootEnded() {
        assertEquals("2026-12-22", QuickAddDays.today(snapshot(), 4 * hour, ms(berlin, 2026, 12, 22, 10), berlin))
        assertEquals("2026-12-23", QuickAddDays.today(snapshot(), 4 * hour, ms(berlin, 2026, 12, 23, 10), berlin))
    }

    @Test
    fun todayFallsBackPastTheLastEntryWithTheOffset() {
        // 02:00 on the 25th is still the 24th with a 4 h day start
        assertEquals("2026-12-24", QuickAddDays.today(snapshot(), 4 * hour, ms(berlin, 2026, 12, 25, 2), berlin))
        assertEquals("2026-12-25", QuickAddDays.today(snapshot(), 4 * hour, ms(berlin, 2026, 12, 25, 5), berlin))
    }

    @Test
    fun todayFallsBackWithoutAUsableSnapshot() {
        val now = ms(berlin, 2026, 12, 21, 2)
        assertEquals("2026-12-20", QuickAddDays.today(null, 4 * hour, now, berlin))
        assertEquals("2026-12-21", QuickAddDays.today(null, 0L, now, berlin))
        assertEquals("2026-12-21", QuickAddDays.today(JSONObject("""{"v":2,"dayStr":"2026-01-01"}"""), 0L, now, berlin))
        assertEquals("2026-12-21", QuickAddDays.today(JSONObject("""{"v":1,"dayStr":null}"""), 0L, now, berlin))
        assertEquals("2026-12-21", QuickAddDays.today(JSONObject("""{"v":1,"dayStr":"soon"}"""), 0L, now, berlin))
    }

    // quick picks

    @Test
    fun plusDaysCrossesMonthsYearsAndLeapDays() {
        assertEquals("2026-12-22", QuickAddDays.plusDays("2026-12-21", 1))
        assertEquals("2027-01-01", QuickAddDays.plusDays("2026-12-31", 1))
        assertEquals("2028-02-29", QuickAddDays.plusDays("2028-02-28", 1))
        assertEquals("2027-03-01", QuickAddDays.plusDays("2027-02-28", 1))
        assertEquals("2026-12-14", QuickAddDays.plusDays("2026-12-21", -7))
    }

    @Test
    fun nextWeekIsTheNextFirstDayOfTheWeek() {
        // 2026-12-21 is a Monday (1)
        assertEquals("2026-12-28", QuickAddDays.nextWeek("2026-12-21", 1)) // Monday: a full week
        assertEquals("2026-12-27", QuickAddDays.nextWeek("2026-12-21", 0)) // Sunday
        assertEquals("2026-12-26", QuickAddDays.nextWeek("2026-12-21", 6)) // Saturday
        // from a Sunday and a Saturday
        assertEquals("2026-12-28", QuickAddDays.nextWeek("2026-12-27", 1))
        assertEquals("2027-01-03", QuickAddDays.nextWeek("2026-12-27", 0))
        assertEquals("2026-12-28", QuickAddDays.nextWeek("2026-12-26", 1))
        assertEquals("2027-01-02", QuickAddDays.nextWeek("2026-12-26", 6))
    }

    @Test
    fun nextMonthIsTheFirstOfTheNextMonth() {
        assertEquals("2027-01-01", QuickAddDays.nextMonth("2026-12-21"))
        assertEquals("2026-12-01", QuickAddDays.nextMonth("2026-11-01"))
        assertEquals("2026-03-01", QuickAddDays.nextMonth("2026-02-28"))
        assertEquals("2028-03-01", QuickAddDays.nextMonth("2028-02-29"))
        assertEquals("2026-02-01", QuickAddDays.nextMonth("2026-01-31"))
    }

    @Test
    fun weekdayDayOfMonthAndOrdinal() {
        assertEquals(1, QuickAddDays.weekday("2026-12-21"))
        assertEquals(0, QuickAddDays.weekday("2026-12-27"))
        assertEquals(6, QuickAddDays.weekday("2026-12-26"))
        assertEquals(21, QuickAddDays.dayOfMonth("2026-12-21"))
        assertEquals(1, QuickAddDays.ordinalOfWeekday("2026-12-07"))
        assertEquals(1, QuickAddDays.ordinalOfWeekday("2026-12-01"))
        assertEquals(2, QuickAddDays.ordinalOfWeekday("2026-12-08"))
        assertEquals(3, QuickAddDays.ordinalOfWeekday("2026-12-21"))
        assertEquals(4, QuickAddDays.ordinalOfWeekday("2026-12-22"))
        assertEquals(4, QuickAddDays.ordinalOfWeekday("2026-12-29"))
    }

    @Test
    fun lastDayOfMonthKnowsLeapYears() {
        assertTrue(QuickAddDays.isLastDayOfMonth("2026-12-31"))
        assertTrue(QuickAddDays.isLastDayOfMonth("2028-02-29"))
        assertFalse(QuickAddDays.isLastDayOfMonth("2028-02-28"))
        assertTrue(QuickAddDays.isLastDayOfMonth("2027-02-28"))
        assertTrue(QuickAddDays.isLastDayOfMonth("2026-04-30"))
        assertFalse(QuickAddDays.isLastDayOfMonth("2026-04-29"))
    }

    // due time and reminder

    @Test
    fun dueAtIsTheLocalClockTime() {
        assertEquals(ms(berlin, 2026, 12, 22, 15), QuickAddDays.dueAtMs("2026-12-22", "15:00", 0L, berlin))
        assertEquals(ms(berlin, 2026, 12, 22, 9, 30), QuickAddDays.dueAtMs("2026-12-22", "09:30", 4 * hour, berlin))
    }

    @Test
    fun dueAtBeforeTheOffsetBelongsToTheNextCalendarDay() {
        // 02:00 is part of the logical day 12-22 when the day starts at 04:00
        assertEquals(ms(berlin, 2026, 12, 23, 2), QuickAddDays.dueAtMs("2026-12-22", "02:00", 4 * hour, berlin))
        assertEquals(ms(berlin, 2026, 12, 22, 4), QuickAddDays.dueAtMs("2026-12-22", "04:00", 4 * hour, berlin))
    }

    @Test
    fun dueAtOnADstDay() {
        // Europe/Berlin springs forward 2027-03-28 02:00 -> 03:00
        assertEquals(ms(berlin, 2027, 3, 28, 15), QuickAddDays.dueAtMs("2027-03-28", "15:00", 0L, berlin))
        assertEquals(ms(berlin, 2027, 3, 28, 9), QuickAddDays.dueAtMs("2027-03-28", "09:00", 0L, berlin))
        // and falls back 2026-10-25
        assertEquals(ms(berlin, 2026, 10, 25, 15), QuickAddDays.dueAtMs("2026-10-25", "15:00", 0L, berlin))
        // 24 h later on the wall clock is 25 h on the instant
        val before = QuickAddDays.dueAtMs("2026-10-24", "15:00", 0L, berlin)
        val after = QuickAddDays.dueAtMs("2026-10-25", "15:00", 0L, berlin)
        assertEquals(25 * hour, after - before)
    }

    @Test
    fun remindAtSubtractsTheLead() {
        val due = ms(berlin, 2026, 12, 22, 15)
        assertEquals(due, QuickAddDays.remindAtMs(due, "AtStart"))
        assertEquals(due - 5 * 60_000L, QuickAddDays.remindAtMs(due, "m5"))
        assertEquals(due - hour, QuickAddDays.remindAtMs(due, "h1"))
        assertEquals(due - 24 * hour, QuickAddDays.remindAtMs(due, "d1"))
        assertEquals(due - 7 * 24 * hour, QuickAddDays.remindAtMs(due, "w1"))
        assertNull(QuickAddDays.remindAtMs(due, "DoNotRemind"))
        assertNull(QuickAddDays.remindAtMs(due, "unknown"))
    }
}

package com.superproductivity.superproductivity.widget

import java.util.GregorianCalendar
import java.util.Locale
import java.util.TimeZone
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class QuickAddDateRulesTest {

    private val today = "2026-12-21" // a Monday
    private val en = Locale.ENGLISH
    private val texts = QuickAddDateRules.RepeatTexts(
        daily = "Every day",
        mondayToFriday = "Every Monday through Friday",
        weeklyOn = "Every week on %1\$s",
        monthlyOnDay = "Every month on day %1\$s",
        monthlyFirstDay = "Every month on the first day",
        monthlyLastDay = "Every month on the last day",
        monthlyNthWeekday = "Every month on the %1\$s %2\$s",
        yearlyOn = "Every year on the %1\$s",
        ordinals = listOf("first", "second", "third", "fourth"),
    )

    // --- a time or a repeat without a day sets today ---

    @Test
    fun aTimeWithoutADaySetsToday() {
        val p = QuickAddDateRules.withTime(QuickAddPicks(), "15:00", today, "AtStart")
        assertEquals(today, p.day)
        assertEquals("15:00", p.time)
        assertEquals("AtStart", p.remindOption)
    }

    @Test
    fun aTimeKeepsThePickedDayAndAnEarlierReminder() {
        val p = QuickAddDateRules.withTime(
            QuickAddPicks(day = "2026-12-24", time = "09:00", remindOption = "m10"), "15:00", today, "AtStart"
        )
        assertEquals("2026-12-24", p.day)
        assertEquals("15:00", p.time)
        assertEquals("m10", p.remindOption)
    }

    @Test
    fun aTimePickedWhileRepeatingCapsALongDefaultLead() {
        val p = QuickAddDateRules.withTime(QuickAddPicks(repeat = "DAILY", day = today), "15:00", today, "d1")
        assertEquals("h1", p.remindOption)
    }

    @Test
    fun aRepeatWithoutADaySetsToday() {
        val p = QuickAddDateRules.withRepeat(QuickAddPicks(), "WEEKLY_CURRENT_WEEKDAY", today)
        assertEquals(today, p.day)
        assertEquals("WEEKLY_CURRENT_WEEKDAY", p.repeat)
    }

    @Test
    fun aRepeatKeepsThePickedDay() {
        val p = QuickAddDateRules.withRepeat(QuickAddPicks(day = "2026-12-24"), "DAILY", today)
        assertEquals("2026-12-24", p.day)
    }

    @Test
    fun noRepeatLeavesTheDayAndTheReminder() {
        val p = QuickAddDateRules.withRepeat(
            QuickAddPicks(day = "2026-12-24", time = "09:00", remindOption = "h1", repeat = "DAILY"), null, today
        )
        assertNull(p.repeat)
        assertEquals("2026-12-24", p.day)
        assertEquals("h1", p.remindOption)
    }

    @Test
    fun aLongLeadBecomesOneHourWhenARepeatIsPicked() {
        for (lead in listOf("d1", "d3", "w1")) {
            val p = QuickAddDateRules.withRepeat(
                QuickAddPicks(day = today, time = "09:00", remindOption = lead), "DAILY", today
            )
            assertEquals(lead, "h1", p.remindOption)
        }
    }

    @Test
    fun shortLeadsAndNoReminderSurviveARepeat() {
        for (lead in listOf("DoNotRemind", "AtStart", "m5", "m30", "h1")) {
            val p = QuickAddDateRules.withRepeat(
                QuickAddPicks(day = today, time = "09:00", remindOption = lead), "DAILY", today
            )
            assertEquals(lead, p.remindOption)
        }
    }

    @Test
    fun aRepeatWithoutATimeLeavesTheReminderUnset() {
        val p = QuickAddDateRules.withRepeat(QuickAddPicks(day = today), "DAILY", today)
        assertNull(p.remindOption)
    }

    // --- day picks ---

    @Test
    fun aQuickPickKeepsTheTimeAndTheReminder() {
        val p = QuickAddDateRules.withDay(
            QuickAddPicks(day = today, time = "15:00", remindOption = "m10", repeat = "DAILY"), "2026-12-22"
        )
        assertEquals("2026-12-22", p.day)
        assertEquals("15:00", p.time)
        assertEquals("m10", p.remindOption)
        assertEquals("DAILY", p.repeat)
    }

    @Test
    fun noDateClearsTheDayTimeReminderAndRepeat() {
        val p = QuickAddDateRules.withDay(
            QuickAddPicks(day = today, time = "15:00", remindOption = "m10", repeat = "DAILY", priority = 3,
                tagIds = listOf("t")), null
        )
        assertNull(p.day)
        assertNull(p.time)
        assertNull(p.remindOption)
        assertNull(p.repeat)
        // other picks are not the date's
        assertEquals(3, p.priority)
        assertEquals(listOf("t"), p.tagIds)
    }

    @Test
    fun clearingTheTimeClearsTheReminderToo() {
        val p = QuickAddDateRules.withTime(
            QuickAddPicks(day = today, time = "15:00", remindOption = "m10"), null, today, "AtStart"
        )
        assertEquals(today, p.day)
        assertNull(p.time)
        assertNull(p.remindOption)
    }

    // --- reminder options ---

    @Test
    fun allReminderOptionsWithoutARepeat() {
        assertEquals(
            listOf("DoNotRemind", "AtStart", "m5", "m10", "m15", "m30", "h1", "d1", "d3", "w1"),
            QuickAddDateRules.remindChoices(isRepeating = false)
        )
    }

    @Test
    fun noLongLeadsWhileRepeating() {
        assertEquals(
            listOf("DoNotRemind", "AtStart", "m5", "m10", "m15", "m30", "h1"),
            QuickAddDateRules.remindChoices(isRepeating = true)
        )
    }

    @Test
    fun theReminderChoiceStartsOnTheDefaultCappedWhileRepeating() {
        assertEquals("AtStart", QuickAddDateRules.startingRemind("AtStart", isRepeating = true))
        assertEquals("d1", QuickAddDateRules.startingRemind("d1", isRepeating = false))
        assertEquals("h1", QuickAddDateRules.startingRemind("d1", isRepeating = true))
    }

    // --- default time ---

    private fun at(h: Int, m: Int, tz: TimeZone) =
        GregorianCalendar(tz).apply { clear(); set(2026, 11, 21, h, m, 30) }.timeInMillis

    @Test
    fun theDefaultTimeIsTheNextFullHourOnToday() {
        val tz = TimeZone.getTimeZone("Europe/Berlin")
        assertEquals("15:00", QuickAddDateRules.defaultTime(today, today, at(14, 20, tz), 0L, tz))
        assertEquals("15:00", QuickAddDateRules.defaultTime(today, today, at(14, 0, tz), 0L, tz))
        assertEquals("08:00", QuickAddDateRules.defaultTime(today, today, at(7, 59, tz), 0L, tz))
    }

    @Test
    fun theDefaultTimeIsNineOnAnyOtherDay() {
        val tz = TimeZone.getTimeZone("Europe/Berlin")
        assertEquals("09:00", QuickAddDateRules.defaultTime("2026-12-22", today, at(14, 20, tz), 0L, tz))
        assertEquals("09:00", QuickAddDateRules.defaultTime("2026-12-20", today, at(14, 20, tz), 0L, tz))
    }

    @Test
    fun theDefaultTimeBeforeMidnightWrapsToNineNotZero() {
        val tz = TimeZone.getTimeZone("UTC")
        // 23:30 + next full hour is 00:00 of tomorrow: not a time on today
        assertEquals("09:00", QuickAddDateRules.defaultTime(today, today, at(23, 30, tz), 0L, tz))
    }

    private fun atOn(d: Int, h: Int, m: Int, tz: TimeZone) =
        GregorianCalendar(tz).apply { clear(); set(2026, 11, d, h, m, 30) }.timeInMillis

    @Test
    fun theDefaultTimeStaysOnTheLogicalDayWithAStartOfDayOffset() {
        val tz = TimeZone.getTimeZone("Europe/Berlin")
        val offset = 4 * 3_600_000L
        // 03:30 on the 22nd is still the 21st, but 04:00 starts the 22nd
        assertEquals("09:00", QuickAddDateRules.defaultTime(today, today, atOn(22, 3, 30, tz), offset, tz))
        // 02:10 on the 22nd: 03:00 is still on the 21st
        assertEquals("03:00", QuickAddDateRules.defaultTime(today, today, atOn(22, 2, 10, tz), offset, tz))
        // 23:30 on the 21st: midnight is still on the 21st
        assertEquals("00:00", QuickAddDateRules.defaultTime(today, today, at(23, 30, tz), offset, tz))
    }

    // --- calendar ---

    @Test
    fun theCalendarMinimumIsTodayWithoutAPastPick() {
        assertEquals(today, QuickAddDateRules.calendarMinDay(today, null))
        assertEquals(today, QuickAddDateRules.calendarMinDay(today, today))
        assertEquals(today, QuickAddDateRules.calendarMinDay(today, "2027-01-05"))
    }

    @Test
    fun theCalendarMinimumReachesBackToAPassedPickedDay() {
        assertEquals("2026-12-01", QuickAddDateRules.calendarMinDay(today, "2026-12-01"))
    }

    // --- repeat labels ---

    private fun labels(day: String) = QuickAddDateRules.repeatLabels(day, en, texts).toMap()

    @Test
    fun everyPresetHasALabelInTheAppsOrder() {
        assertEquals(
            listOf(
                "DAILY", "MONDAY_TO_FRIDAY", "WEEKLY_CURRENT_WEEKDAY", "MONTHLY_CURRENT_DATE",
                "MONTHLY_FIRST_DAY", "MONTHLY_LAST_DAY", "MONTHLY_NTH_WEEKDAY", "YEARLY_CURRENT_DATE"
            ),
            QuickAddDateRules.repeatLabels(today, en, texts).map { it.first }
        )
    }

    @Test
    fun presetLabelsFilledInForAMonday() {
        val l = labels("2026-12-21")
        assertEquals("Every day", l["DAILY"])
        assertEquals("Every Monday through Friday", l["MONDAY_TO_FRIDAY"])
        assertEquals("Every week on Monday", l["WEEKLY_CURRENT_WEEKDAY"])
        assertEquals("Every month on day 21", l["MONTHLY_CURRENT_DATE"])
        assertEquals("Every month on the first day", l["MONTHLY_FIRST_DAY"])
        assertEquals("Every month on the last day", l["MONTHLY_LAST_DAY"])
        assertEquals("Every month on the third Monday", l["MONTHLY_NTH_WEEKDAY"])
        assertEquals("Every year on the 21/12", l["YEARLY_CURRENT_DATE"])
    }

    @Test
    fun theNthWeekdayIsTheFirstOnTheFirstSevenDays() {
        assertEquals("Every month on the first Thursday", labels("2026-12-03")["MONTHLY_NTH_WEEKDAY"])
        assertEquals("Every month on the first Monday", labels("2026-12-07")["MONTHLY_NTH_WEEKDAY"])
        assertEquals("Every month on the second Thursday", labels("2026-12-10")["MONTHLY_NTH_WEEKDAY"])
    }

    @Test
    fun theFifthWeekdayIsCappedAtTheFourth() {
        // 2026-12-31 is the 5th Thursday
        assertEquals("Every month on the fourth Thursday", labels("2026-12-31")["MONTHLY_NTH_WEEKDAY"])
        assertEquals("Every month on the fourth Thursday", labels("2026-12-24")["MONTHLY_NTH_WEEKDAY"])
    }

    @Test
    fun theWeeklyAndYearlyLabelsFollowThePickedDay() {
        val l = labels("2026-12-24")
        assertEquals("Every week on Thursday", l["WEEKLY_CURRENT_WEEKDAY"])
        assertEquals("Every month on day 24", l["MONTHLY_CURRENT_DATE"])
        assertEquals("Every year on the 24/12", l["YEARLY_CURRENT_DATE"])
    }

    @Test
    fun theLabelOfThePickedPreset() {
        assertEquals(
            "Every week on Thursday",
            QuickAddDateRules.repeatLabel("WEEKLY_CURRENT_WEEKDAY", "2026-12-24", en, texts)
        )
        assertNull(QuickAddDateRules.repeatLabel(null, "2026-12-24", en, texts))
    }

    @Test
    fun theLastDayOfAMonthStillGetsItsDayNumberLabel() {
        assertTrue(QuickAddDays.isLastDayOfMonth("2026-02-28"))
        assertEquals("Every month on day 28", labels("2026-02-28")["MONTHLY_CURRENT_DATE"])
        assertFalse(labels("2026-02-28").containsKey("NOPE"))
    }
}

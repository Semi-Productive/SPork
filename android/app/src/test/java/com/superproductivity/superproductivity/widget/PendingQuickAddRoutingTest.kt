package com.superproductivity.superproductivity.widget

import org.json.JSONObject
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PendingQuickAddRoutingTest {

    private val shown = "2026-07-18"

    private fun listed(capture: String, source: WidgetSource?, day: String = shown) =
        PendingQuickAddRouting.isListedOn(JSONObject(capture), source, day)

    @Test
    fun oldCaptureWithoutProjectIsListedOnTodayOnly() {
        val c = """{"id":"c","title":"T"}"""
        assertTrue(listed(c, null))
        assertFalse(listed(c, WidgetSource.Project("p1")))
        assertFalse(listed(c, WidgetSource.Tag("g1")))
        assertFalse(listed(c, WidgetSource.Overdue))
    }

    @Test
    fun oldCaptureWithProjectIsListedOnThatProjectOnly() {
        val c = """{"id":"c","title":"T","projectId":"p1"}"""
        assertFalse(listed(c, null))
        assertTrue(listed(c, WidgetSource.Project("p1")))
        assertFalse(listed(c, WidgetSource.Project("p2")))
        assertFalse(listed(c, WidgetSource.Tag("g1")))
        assertFalse(listed(c, WidgetSource.Overdue))
    }

    @Test
    fun oldCaptureWithNullProjectCountsAsNone() {
        assertTrue(listed("""{"id":"c","title":"T","projectId":null}""", null))
    }

    @Test
    fun newCaptureIsListedOnTodayOnOrBeforeTheShownDay() {
        fun c(day: String) = """{"id":"c","title":"T","picks":{"day":"$day"}}"""
        assertTrue(listed(c("2026-07-18"), null))
        assertTrue(listed(c("2026-07-17"), null))
        assertFalse(listed(c("2026-07-19"), null))
        // a later shown day (through nextDays) takes it in
        assertTrue(listed(c("2026-07-19"), null, "2026-07-19"))
    }

    @Test
    fun newCaptureWithoutADayIsNotListedOnToday() {
        assertFalse(listed("""{"id":"c","title":"T","picks":{}}""", null))
        assertFalse(listed("""{"id":"c","title":"T","picks":{"day":"2026-02-30"}}""", null))
    }

    @Test
    fun newCaptureIsListedOnTodayWhateverItsProject() {
        assertTrue(listed("""{"id":"c","title":"T","projectId":"p1","picks":{"day":"2026-07-18"}}""", null))
    }

    @Test
    fun newCaptureIsListedOnItsProjectWhateverItsDay() {
        val c = """{"id":"c","title":"T","projectId":"p1","picks":{"day":"2030-01-01"}}"""
        assertTrue(listed(c, WidgetSource.Project("p1")))
        assertFalse(listed(c, WidgetSource.Project("p2")))
        assertFalse(listed("""{"id":"c","title":"T","picks":{}}""", WidgetSource.Project("p1")))
    }

    @Test
    fun newCaptureIsListedOnItsTagsWidgets() {
        val c = """{"id":"c","title":"T","picks":{"tagIds":["g1","g2"]}}"""
        assertTrue(listed(c, WidgetSource.Tag("g1")))
        assertTrue(listed(c, WidgetSource.Tag("g2")))
        assertFalse(listed(c, WidgetSource.Tag("g3")))
    }

    @Test
    fun newCaptureIsNeverListedOnOverdue() {
        val c = """{"id":"c","title":"T","projectId":"p1","picks":{"day":"2026-07-01","tagIds":["g1"]}}"""
        assertFalse(listed(c, WidgetSource.Overdue))
    }
}

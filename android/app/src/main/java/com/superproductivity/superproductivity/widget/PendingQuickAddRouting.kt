package com.superproductivity.superproductivity.widget

import org.json.JSONObject

/**
 * Which widgets list a quick add the app has not imported yet. Pure, so JUnit
 * covers it without a Context. It follows where the import files the task
 * (AndroidCaptureImportService), so the pending row shows on the widgets the task
 * will join.
 */
object PendingQuickAddRouting {

    /**
     * @param source the list the widget shows, or null for Today (also a source that
     * fell back to Today).
     * @param shownDay [QuickAddDays.today] for the widget's snapshot and now.
     */
    fun isListedOn(capture: JSONObject, source: WidgetSource?, shownDay: String): Boolean {
        val picksJson = capture.optJSONObject("picks")
        // isNull: optString maps JSON null to the string "null".
        val projectId = if (capture.isNull("projectId")) null else capture.optString("projectId", null)
        if (picksJson == null) {
            // Old capture: Today lists it without a project, a project widget with
            // its project; tag and Overdue widgets list none.
            return when (source) {
                null -> projectId == null
                is WidgetSource.Project -> projectId == source.id
                else -> false
            }
        }
        val picks = QuickAddPicks.fromJson(picksJson)
        return when (source) {
            // 'YYYY-MM-DD' strings compare in day order
            null -> picks.day != null && picks.day <= shownDay
            is WidgetSource.Project -> projectId == source.id
            is WidgetSource.Tag -> source.id in picks.tagIds
            WidgetSource.Overdue -> false
        }
    }
}

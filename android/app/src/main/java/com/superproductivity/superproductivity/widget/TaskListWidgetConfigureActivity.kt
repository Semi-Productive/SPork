package com.superproductivity.superproductivity.widget

import android.app.AlertDialog
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Intent
import android.os.Bundle
import androidx.appcompat.app.AppCompatActivity
import com.superproductivity.superproductivity.App
import com.superproductivity.superproductivity.R

/**
 * Per-instance setup of the task widget: the list it shows (Today, Overdue, a
 * project or a tag) and, for Today, what tapping an event does.
 */
class TaskListWidgetConfigureActivity : AppCompatActivity() {
    private var dialog: AlertDialog? = null

    /** The choice checked in the "Tapping an event" step; null before that step. */
    private var eventTapChoice: Int? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setResult(RESULT_CANCELED)

        val appWidgetId = intent.getIntExtra(
            AppWidgetManager.EXTRA_APPWIDGET_ID,
            AppWidgetManager.INVALID_APPWIDGET_ID
        )
        val appWidgetManager = AppWidgetManager.getInstance(this)
        if (
            appWidgetId == AppWidgetManager.INVALID_APPWIDGET_ID ||
            appWidgetManager.getAppWidgetInfo(appWidgetId)?.provider !=
                ComponentName(this, TaskListWidgetProvider::class.java)
        ) {
            finish()
            return
        }

        // Recreated (a rotation) in the second step: the source is saved already.
        if (savedInstanceState?.containsKey(STATE_EVENT_TAP_CHOICE) == true) {
            setConfigured(appWidgetId)
            showEventTapStep(appWidgetId, savedInstanceState.getInt(STATE_EVENT_TAP_CHOICE))
            return
        }

        val json = try {
            (applicationContext as App).keyValStore.get(WidgetData.KEYVAL_KEY, "{}")
        } catch (_: Exception) {
            "{}"
        }
        // Today first (null), then what the last snapshot offers: Overdue, the
        // projects, the tags. Before the app's first push that is Today alone.
        val sources: List<Pair<WidgetSource?, String>> = try {
            listOf<Pair<WidgetSource?, String>>(null to getString(R.string.widget_header_title)) +
                listOfNotNull(
                    (WidgetSource.Overdue to getString(R.string.widget_overdue_title))
                        .takeIf { WidgetData.isAvailable(json, WidgetSource.Overdue) }
                ) +
                WidgetData.parseProjects(json).map { WidgetSource.Project(it.id) to it.title } +
                WidgetData.parseTags(json).map { WidgetSource.Tag(it.id) to "#${it.title}" }
        } catch (_: Exception) {
            listOf(null to getString(R.string.widget_header_title))
        }
        val selectedSource = TaskListWidgetProvider.selectedSource(this, appWidgetId)
        val labels = sources.map { it.second }
        val checkedItem = sources.indexOfFirst { it.first == selectedSource }.coerceAtLeast(0)

        dialog = AlertDialog.Builder(this)
            .setTitle(R.string.widget_configure_title)
            .setSingleChoiceItems(labels.toTypedArray(), checkedItem) { _, which ->
                val source = sources.getOrNull(which)?.first
                TaskListWidgetProvider.setSelectedSource(this, appWidgetId, source)
                TaskListWidgetProvider.refresh(this, appWidgetId)
                setConfigured(appWidgetId)
                // Only a Today widget (no source) lists events.
                if (source == null) {
                    dialog?.dismiss()
                    val pref = TaskListWidgetProvider.eventTapPref(this, appWidgetId)
                    showEventTapStep(appWidgetId, WidgetAgenda.eventTapChoice(pref))
                } else {
                    finish()
                }
            }
            .setOnCancelListener { finish() }
            .show()
    }

    private fun setConfigured(appWidgetId: Int) {
        setResult(RESULT_OK, Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId))
    }

    /** Stored on "Done" only, so leaving the step keeps what the widget had. */
    private fun showEventTapStep(appWidgetId: Int, checked: Int) {
        eventTapChoice = checked
        val labels = arrayOf(
            // In the order of WidgetAgenda.EVENT_TAP_CHOICES.
            getString(R.string.spork_widget_tap_event),
            getString(R.string.spork_widget_tap_today),
            getString(R.string.spork_widget_tap_schedule)
        )
        dialog = AlertDialog.Builder(this)
            .setTitle(R.string.spork_widget_tap_title)
            .setSingleChoiceItems(labels, checked) { _, which -> eventTapChoice = which }
            .setPositiveButton(R.string.spork_widget_tap_done) { _, _ ->
                eventTapChoice?.let {
                    TaskListWidgetProvider.setEventTapPref(
                        this,
                        appWidgetId,
                        WidgetAgenda.EVENT_TAP_CHOICES[it]
                    )
                }
                // Event rows carry the choice: draw them again.
                TaskListWidgetProvider.refresh(this, appWidgetId)
                finish()
            }
            .setOnCancelListener { finish() }
            .show()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        eventTapChoice?.let { outState.putInt(STATE_EVENT_TAP_CHOICE, it) }
    }

    override fun onDestroy() {
        dialog?.dismiss()
        dialog = null
        super.onDestroy()
    }

    private companion object {
        const val STATE_EVENT_TAP_CHOICE = "event_tap_choice"
    }
}

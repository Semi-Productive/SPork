package com.superproductivity.superproductivity.widget

import android.os.Build
import android.os.Bundle
import android.text.format.DateFormat
import android.text.format.DateUtils
import android.util.Log
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsAnimationCompat
import androidx.core.view.WindowInsetsCompat
import com.superproductivity.superproductivity.App
import com.superproductivity.superproductivity.R
import com.superproductivity.superproductivity.service.BackgroundReminderSettingsStore
import java.util.Locale
import java.util.TimeZone
import org.json.JSONObject

/**
 * The widget's "+": a sheet docked above the keyboard with the title field and the Date,
 * Project, Tags and Priority chips (design §2.1, §4.5). Add writes a capture with the
 * picks to the [CaptureInbox] (no WebView loads); the app imports it when it next opens.
 * What the sheet starts with is decided in [QuickAddSheetRules.startingPicks].
 *
 * Leaving the sheet in any way but Add or Cancel keeps the title for the next "+"
 * ([QuickAddDraft]); the picks start over. Never log the title or the picks.
 */
class QuickAddSheetActivity : AppCompatActivity() {
    private lateinit var sheet: View
    private lateinit var input: EditText
    private val draft by lazy { QuickAddDraft.forContext(this) }

    private var config = QuickAddConfig()
    private var projects: List<WidgetProject>? = null
    private var tags: List<WidgetProject>? = null
    private var today = ""
    private var picks = QuickAddPicks()
    private var projectId: String? = null

    /** Added or cancelled: there is nothing left to keep. */
    private var isDone = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        setContentView(R.layout.activity_quick_add_sheet)
        // API 27 is the first with light navigation bar icons; older themes keep a dark bar.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            WindowCompat.getInsetsController(window, window.decorView)
                .isAppearanceLightNavigationBars =
                resources.getBoolean(R.bool.spork_quick_add_light_navigation_bar)
        }
        sheet = findViewById(R.id.quick_add_sheet)
        input = findViewById(R.id.quick_add_input)
        capSheetWidth()
        dockAboveKeyboard()
        loadSnapshot()

        if (savedInstanceState == null) {
            input.append(draft.read())
            val source = WidgetSource.decode(intent.getStringExtra(EXTRA_SOURCE))
            val start = QuickAddSheetRules.startingPicks(source, today, config, projects, tags)
            picks = start.picks
            projectId = start.projectId
        } else {
            // A recreated sheet (rotation) keeps its picks; the title restores itself.
            picks = QuickAddPicks.fromJson(
                savedInstanceState.getString(STATE_PICKS)?.let { JSONObject(it) }
            )
            projectId = savedInstanceState.getString(STATE_PROJECT)
        }

        input.setOnEditorActionListener { _, actionId, _ ->
            if (actionId == EditorInfo.IME_ACTION_DONE) save()
            actionId == EditorInfo.IME_ACTION_DONE
        }
        findViewById<View>(R.id.quick_add_scrim).setOnClickListener { finish() }
        findViewById<View>(R.id.quick_add_save).setOnClickListener { save() }
        findViewById<View>(R.id.quick_add_cancel).setOnClickListener { close() }
        findViewById<View>(R.id.quick_add_chip_date).setOnClickListener { pickDate() }
        findViewById<View>(R.id.quick_add_chip_project).setOnClickListener { pickProject() }
        findViewById<View>(R.id.quick_add_chip_tags).setOnClickListener { pickTags() }
        findViewById<View>(R.id.quick_add_chip_priority).setOnClickListener { pickPriority() }
        findViewById<View>(R.id.quick_add_clear_date).setOnClickListener {
            picks = picks.copy(day = null, time = null, remindOption = null, repeat = null)
            render()
        }
        findViewById<View>(R.id.quick_add_clear_tags).setOnClickListener {
            picks = picks.copy(tagIds = emptyList())
            render()
        }
        findViewById<View>(R.id.quick_add_clear_priority).setOnClickListener {
            picks = picks.copy(priority = null)
            render()
        }
        render()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putString(STATE_PICKS, picks.toJson().toString())
        outState.putString(STATE_PROJECT, projectId)
    }

    // Not onStop: the next sheet may already have read the draft by then.
    override fun onPause() {
        super.onPause()
        draft.save(if (isDone) "" else input.text.toString())
    }

    /** Reads the snapshot once; a missing or unreadable one leaves the lists null. */
    private fun loadSnapshot() {
        val nowMs = System.currentTimeMillis()
        val offsetMs = BackgroundReminderSettingsStore.get(this).startOfNextDayDiffMs
        val json = try {
            (applicationContext as App).keyValStore.get(WidgetData.KEYVAL_KEY, "{}")
        } catch (e: Exception) {
            Log.e(TAG, "Failed to read widget data for the quick add sheet", e)
            null
        }
        val root = try {
            json?.let { JSONObject(it) }
        } catch (e: Exception) {
            null
        }
        today = QuickAddDays.today(root, offsetMs, nowMs, TimeZone.getDefault())
        if (json == null || root == null || root.optInt("v", -1) != WidgetData.SUPPORTED_VERSION) return
        config = WidgetData.parseQuickAddConfig(json)
        try {
            projects = QuickAddSheetRules.projectChoices(WidgetData.parseProjects(json), config)
            tags = WidgetData.parseTags(json)
        } catch (e: Exception) {
            Log.e(TAG, "Failed to read the project and tag lists", e)
        }
    }

    /** The sheet is at most spork_quick_add_sheet_max_width wide, centred on a tablet. */
    private fun capSheetWidth() {
        val max = resources.getDimensionPixelSize(R.dimen.spork_quick_add_sheet_max_width)
        val lp = sheet.layoutParams as FrameLayout.LayoutParams
        lp.width = ViewGroup.LayoutParams.MATCH_PARENT
        sheet.layoutParams = lp
        sheet.post {
            val root = sheet.parent as View
            if (root.width > max) {
                lp.width = max
                sheet.layoutParams = lp
            }
        }
    }

    /**
     * Pads the sheet by the system bars and the keyboard, and follows the keyboard while
     * it slides, so the sheet stays docked above it.
     */
    private fun dockAboveKeyboard() {
        val root = findViewById<View>(android.R.id.content)
        val basePaddingBottom = sheet.paddingBottom
        fun apply(insets: WindowInsetsCompat) {
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            sheet.setPadding(
                sheet.paddingLeft,
                sheet.paddingTop,
                sheet.paddingRight,
                basePaddingBottom + maxOf(bars.bottom, ime.bottom)
            )
        }
        ViewCompat.setOnApplyWindowInsetsListener(root) { _, insets ->
            apply(insets)
            insets
        }
        ViewCompat.setWindowInsetsAnimationCallback(
            root,
            object : WindowInsetsAnimationCompat.Callback(DISPATCH_MODE_CONTINUE_ON_SUBTREE) {
                override fun onProgress(
                    insets: WindowInsetsCompat,
                    runningAnimations: MutableList<WindowInsetsAnimationCompat>
                ): WindowInsetsCompat {
                    apply(insets)
                    return insets
                }
            }
        )
    }

    private fun render() {
        val labels = labels()
        val is24h = DateFormat.is24HourFormat(this)
        val locale = Locale.getDefault()
        bind(R.id.quick_add_chip_date, QuickAddSheetRules.dateChip(picks, today, is24h, locale, labels))
        bind(R.id.quick_add_chip_project, QuickAddSheetRules.projectChip(projectId, projects, labels))
        bind(R.id.quick_add_chip_tags, QuickAddSheetRules.tagsChip(picks.tagIds, tags.orEmpty(), labels))
        bind(R.id.quick_add_chip_priority, QuickAddSheetRules.priorityChip(picks.priority, labels))
        findViewById<View>(R.id.quick_add_clear_date).visibility = visibleIf(picks.day != null)
        // A tag whose title is gone from the list is not shown, so it is not "set" either.
        findViewById<View>(R.id.quick_add_clear_tags).visibility = visibleIf(
            QuickAddSheetRules.tagsChip(picks.tagIds, tags.orEmpty(), labels).isSet
        )
        findViewById<View>(R.id.quick_add_clear_priority).visibility = visibleIf(picks.priority != null)
    }

    private fun bind(id: Int, chip: QuickAddSheetRules.Chip) {
        findViewById<TextView>(id).apply {
            text = chip.text
            contentDescription = chip.description
            isSelected = chip.isSet
        }
    }

    private fun visibleIf(show: Boolean) = if (show) View.VISIBLE else View.GONE

    private fun labels() = QuickAddSheetRules.Labels(
        date = getString(R.string.quick_add_chip_date),
        today = getString(R.string.quick_add_today),
        tomorrow = getString(R.string.quick_add_tomorrow),
        tags = getString(R.string.quick_add_chip_tags),
        priority = getString(R.string.quick_add_chip_priority),
        project = getString(R.string.quick_add_chip_project),
        defaultProject = getString(R.string.quick_add_default_project),
        none = getString(R.string.quick_add_none),
        repeats = getString(R.string.quick_add_repeats),
        high = getString(R.string.quick_add_priority_high),
        medium = getString(R.string.quick_add_priority_medium),
        low = getString(R.string.quick_add_priority_low),
    )

    // --- pickers ---

    private fun pickDate() {
        val view = layoutInflater.inflate(R.layout.dialog_quick_add_date, null)
        val dialog = dialog().setView(view).create()
        fun row(rowId: Int, valueId: Int?, day: String?) {
            valueId?.let { id ->
                day?.let { view.findViewById<TextView>(id).text = dayLabel(it) }
            }
            view.findViewById<View>(rowId).setOnClickListener {
                // A new day clears a time that belonged to the old one.
                picks = picks.copy(day = day, time = null, remindOption = null, repeat = null)
                dialog.dismiss()
                render()
            }
        }
        row(R.id.quick_add_date_today, R.id.quick_add_date_today_value, today)
        row(R.id.quick_add_date_tomorrow, R.id.quick_add_date_tomorrow_value, QuickAddDays.plusDays(today, 1))
        row(
            R.id.quick_add_date_next_week, R.id.quick_add_date_next_week_value,
            QuickAddDays.nextWeek(today, config.firstDayOfWeek)
        )
        row(R.id.quick_add_date_next_month, R.id.quick_add_date_next_month_value, QuickAddDays.nextMonth(today))
        row(R.id.quick_add_date_none, null, null)
        show(dialog)
    }

    private fun dayLabel(day: String): String {
        val ms = java.util.GregorianCalendar(TimeZone.getTimeZone("UTC")).apply {
            clear()
            set(day.substring(0, 4).toInt(), day.substring(5, 7).toInt() - 1, day.substring(8, 10).toInt())
        }.timeInMillis
        return DateUtils.formatDateTime(
            this, ms,
            DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_ABBREV_ALL or DateUtils.FORMAT_UTC or
                DateUtils.FORMAT_SHOW_WEEKDAY
        )
    }

    private fun pickProject() {
        val list = projects
        if (list == null) {
            toast(R.string.quick_add_open_once_projects)
            return
        }
        val checked = list.indexOfFirst { it.id == projectId }
        show(
            dialog()
                .setTitle(R.string.quick_add_chip_project)
                .setSingleChoiceItems(list.map { it.title }.toTypedArray(), checked) { d, which ->
                    projectId = list[which].id
                    d.dismiss()
                    render()
                }
                .create()
        )
    }

    private fun pickTags() {
        val list = tags
        if (list == null) {
            toast(R.string.quick_add_open_once_tags)
            return
        }
        val selected = BooleanArray(list.size) { list[it].id in picks.tagIds }
        show(
            dialog()
                .setTitle(R.string.quick_add_chip_tags)
                .setMultiChoiceItems(list.map { it.title }.toTypedArray(), selected) { _, which, on ->
                    selected[which] = on
                }
                .setPositiveButton(android.R.string.ok) { _, _ ->
                    picks = picks.copy(tagIds = list.filterIndexed { i, _ -> selected[i] }.map { it.id })
                    render()
                }
                .setNegativeButton(R.string.quick_add_sheet_cancel, null)
                .create()
        )
    }

    private fun pickPriority() {
        val values = intArrayOf(3, 2, 1)
        val names = arrayOf(
            getString(R.string.quick_add_priority_high),
            getString(R.string.quick_add_priority_medium),
            getString(R.string.quick_add_priority_low),
        )
        show(
            dialog()
                .setTitle(R.string.quick_add_chip_priority)
                .setSingleChoiceItems(names, picks.priority?.let { values.indexOf(it) } ?: -1) { d, which ->
                    picks = picks.copy(priority = values[which])
                    d.dismiss()
                    render()
                }
                .create()
        )
    }

    private fun dialog() = AlertDialog.Builder(this)

    /** The keyboard would cover a picker: hide it, and bring it back when the picker closes. */
    private fun show(dialog: AlertDialog) {
        val imm = getSystemService(INPUT_METHOD_SERVICE) as InputMethodManager
        imm.hideSoftInputFromWindow(input.windowToken, 0)
        dialog.setOnDismissListener {
            if (!isFinishing) {
                input.requestFocus()
                imm.showSoftInput(input, InputMethodManager.SHOW_IMPLICIT)
            }
        }
        dialog.show()
    }

    // --- Add / Cancel ---

    private fun close() {
        isDone = true
        finish()
    }

    private fun save() {
        // A double tap (button + IME action) must not save the title twice.
        if (isFinishing) return
        val title = input.text.toString()
        if (title.isBlank()) {
            close()
            return
        }
        val id = try {
            CaptureInbox.forContext(this).add(
                title,
                CaptureInbox.SOURCE_WIDGET,
                projectId = projectId,
                picks = picks.toJson()
            )
        } catch (e: Exception) {
            Log.e(TAG, "Failed to save quick add", e)
            // Keep the sheet open so the typed title is not lost.
            toast(R.string.quick_add_failed)
            return
        }
        // Id only, never the title or the picks: logcat ends up in bug reports.
        Log.d(TAG, "Saved quick add $id")
        // Own try: the capture is already saved, so a failed redraw must not crash.
        try {
            TaskListWidgetProvider.refreshAll(this)
        } catch (e: Exception) {
            Log.e(TAG, "Failed to refresh widget after quick add", e)
        }
        toast(R.string.quick_add_saved)
        close()
    }

    private fun toast(message: Int) {
        Toast.makeText(applicationContext, message, Toast.LENGTH_SHORT).show()
    }

    companion object {
        /** The [WidgetSource.encode] string of the widget whose "+" started this; absent for Today. */
        const val EXTRA_SOURCE = "QUICK_ADD_SOURCE"
        private const val STATE_PICKS = "picks"
        private const val STATE_PROJECT = "project"
        private const val TAG = "SP_QUICK_ADD"
    }
}

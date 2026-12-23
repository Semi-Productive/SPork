package com.superproductivity.superproductivity.widget

import android.app.Dialog
import android.app.TimePickerDialog
import android.os.Build
import android.os.Bundle
import android.text.format.DateFormat
import android.text.format.DateUtils
import android.util.Log
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.CalendarView
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.NotificationManagerCompat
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
 * Leaving the sheet in any way but Add or Cancel keeps the title, the picks and the
 * project for the next "+" ([QuickAddDraft], design §2.6). Never log the title or the picks.
 */
class QuickAddSheetActivity : AppCompatActivity() {
    private lateinit var sheet: View
    private lateinit var input: EditText
    private val draft by lazy { QuickAddDraft.forContext(this) }

    private var config = QuickAddConfig()
    private var projects: List<WidgetProject>? = null
    private var tags: List<WidgetProject>? = null
    private var today = ""
    /** The start-of-day offset the reminder worker mirrors; [today] is its logical day. */
    private var offsetMs = 0L
    private var picks = QuickAddPicks()
    private var projectId: String? = null

    /** What the opening widget started with: a draft is only kept when the sheet differs from it. */
    private var start = QuickAddSheetRules.Start(QuickAddPicks(), null)

    /** Added or cancelled: there is nothing left to keep. */
    private var isDone = false
    /** Open pickers, closed in onDestroy: a recreate (dark-mode switch) must not leak them. */
    private val openDialogs = mutableListOf<Dialog>()
    private var isDestroying = false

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
            val source = WidgetSource.decode(intent.getStringExtra(EXTRA_SOURCE))
            start = QuickAddSheetRules.startingPicks(source, today, config, projects, tags)
            val saved = draft.load()
            val first = if (saved == null) start
            else QuickAddSheetRules.restoreDraft(saved, start, today, config, projects, tags)
            saved?.let { input.append(it.text) }
            picks = first.picks
            projectId = first.projectId
        } else {
            // A recreated sheet (rotation, dark mode) keeps its picks; the title restores itself.
            start = QuickAddSheetRules.Start(
                QuickAddPicks.fromJson(
                    savedInstanceState.getString(STATE_START_PICKS)?.let { JSONObject(it) }
                ),
                savedInstanceState.getString(STATE_START_PROJECT)
            )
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
            picks = QuickAddDateRules.withDay(picks, null)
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
        outState.putString(STATE_START_PICKS, start.picks.toJson().toString())
        outState.putString(STATE_START_PROJECT, start.projectId)
    }

    // Not onStop: the next sheet may already have read the draft by then.
    override fun onPause() {
        super.onPause()
        val text = input.text.toString()
        if (!isDone && QuickAddDraft.isDraft(text, picks, projectId, start)) {
            draft.save(QuickAddDraft.Content(text, projectId, picks))
        } else {
            draft.clear()
        }
    }

    override fun onDestroy() {
        isDestroying = true
        openDialogs.forEach { if (it.isShowing) it.dismiss() }
        openDialogs.clear()
        super.onDestroy()
    }

    /** Reads the snapshot once; a missing or unreadable one leaves the lists null. */
    private fun loadSnapshot() {
        val nowMs = System.currentTimeMillis()
        offsetMs = BackgroundReminderSettingsStore.get(this).startOfNextDayDiffMs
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
        config = QuickAddConfig.parse(json)
        try {
            projects = QuickAddSheetRules.projectChoices(WidgetData.parseProjects(json), config)
            tags = WidgetData.parseTags(json)
        } catch (e: Exception) {
            Log.e(TAG, "Failed to read the project and tag lists", e)
        }
    }

    /**
     * The sheet is at most spork_quick_add_sheet_max_width wide, centred on a tablet.
     * Checked on every resize: a rotation or split-screen change does not recreate it.
     */
    private fun capSheetWidth() {
        val max = resources.getDimensionPixelSize(R.dimen.spork_quick_add_sheet_max_width)
        (sheet.parent as View).addOnLayoutChangeListener { _, left, _, right, _, _, _, _, _ ->
            val capped = if (right - left > max) max else ViewGroup.LayoutParams.MATCH_PARENT
            if (sheet.layoutParams.width != capped) {
                // not during this layout pass
                sheet.post {
                    sheet.layoutParams = (sheet.layoutParams as FrameLayout.LayoutParams)
                        .apply { width = capped }
                }
            }
        }
    }

    /**
     * Pads the sheet by the system bars, a display cutout and the keyboard, and follows
     * the keyboard while it slides, so the sheet stays docked above it. The side insets
     * matter in landscape, where a 3-button navigation bar sits at one side.
     */
    private fun dockAboveKeyboard() {
        val root = findViewById<View>(android.R.id.content)
        val basePaddingLeft = sheet.paddingLeft
        val basePaddingRight = sheet.paddingRight
        val basePaddingBottom = sheet.paddingBottom
        fun apply(insets: WindowInsetsCompat) {
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            )
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            sheet.setPadding(
                basePaddingLeft + bars.left,
                sheet.paddingTop,
                basePaddingRight + bars.right,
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
        val tagsChip = QuickAddSheetRules.tagsChip(picks.tagIds, tags.orEmpty(), labels)
        bind(
            R.id.quick_add_chip_date, QuickAddSheetRules.dateChip(picks, today, is24h, locale, labels),
            R.id.quick_add_chip_date_pill
        )
        bind(R.id.quick_add_chip_project, QuickAddSheetRules.projectChip(projectId, projects, labels))
        bind(R.id.quick_add_chip_tags, tagsChip, R.id.quick_add_chip_tags_pill)
        bind(
            R.id.quick_add_chip_priority, QuickAddSheetRules.priorityChip(picks.priority, labels),
            R.id.quick_add_chip_priority_pill
        )
        showClear(R.id.quick_add_chip_date, R.id.quick_add_clear_date, picks.day != null)
        // A tag whose title is gone from the list is not shown, so it is not "set" either.
        showClear(R.id.quick_add_chip_tags, R.id.quick_add_clear_tags, tagsChip.isSet)
        showClear(R.id.quick_add_chip_priority, R.id.quick_add_clear_priority, picks.priority != null)
    }

    /** [pillId] is the view drawing the chip's pill, whose outline shows a set value. */
    private fun bind(id: Int, chip: QuickAddSheetRules.Chip, pillId: Int = id) {
        findViewById<TextView>(id).apply {
            text = chip.text
            contentDescription = chip.description
        }
        findViewById<View>(pillId).isSelected = chip.isSet
    }

    /** Shows the × inside a chip's pill; the label's end padding gives way to the ×'s own. */
    private fun showClear(chipId: Int, clearId: Int, isShown: Boolean) {
        findViewById<View>(clearId).visibility = visibleIf(isShown)
        val label = findViewById<View>(chipId)
        val end = if (isShown) 0 else label.paddingStart
        label.setPaddingRelative(label.paddingStart, label.paddingTop, end, label.paddingBottom)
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
        val dialog = dialog()
            .setView(view)
            .setPositiveButton(R.string.quick_add_date_done, null)
            .create()
        val calendar = view.findViewById<CalendarView>(R.id.quick_add_date_calendar)
        // Calendar.SUNDAY is 1; the app's first day of the week counts Sunday as 0.
        calendar.firstDayOfWeek = config.firstDayOfWeek + 1
        calendar.minDate = localMidnightMs(QuickAddDateRules.calendarMinDay(today, picks.day))
        // A day's own pick is shown by the calendar; with No date it highlights logical today.
        calendar.date = localMidnightMs(picks.day ?: today)

        val timeValue = view.findViewById<TextView>(R.id.quick_add_date_time_value)
        val reminderRow = view.findViewById<View>(R.id.quick_add_date_reminder)
        val reminderValue = view.findViewById<TextView>(R.id.quick_add_date_reminder_value)
        val repeatValue = view.findViewById<TextView>(R.id.quick_add_date_repeat_value)
        val timeClear = view.findViewById<View>(R.id.quick_add_date_time_clear)
        var isSyncingCalendar = false

        // Shows the picks in the rows; every change below applies to the sheet at once.
        fun refresh() {
            render()
            val time = picks.time
            timeValue.text = time?.let { timeLabel(it) } ?: getString(R.string.quick_add_no_time)
            timeClear.visibility = visibleIf(time != null)
            reminderRow.visibility = visibleIf(time != null)
            reminderValue.text = remindLabel(picks.remindOption ?: config.defaultRemindOption)
            repeatValue.text = QuickAddDateRules.repeatLabel(
                picks.repeat, picks.day ?: today, Locale.getDefault(), repeatTexts()
            ) ?: getString(R.string.quick_add_no_repeat)
            val day = picks.day ?: today
            val ms = localMidnightMs(day)
            if (calendar.date != ms) {
                isSyncingCalendar = true
                calendar.date = ms
                isSyncingCalendar = false
            }
        }

        fun row(rowId: Int, valueId: Int?, day: String?) {
            valueId?.let { id ->
                day?.let { view.findViewById<TextView>(id).text = dayLabel(it) }
            }
            view.findViewById<View>(rowId).setOnClickListener {
                picks = QuickAddDateRules.withDay(picks, day)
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

        calendar.setOnDateChangeListener { _, year, month, dayOfMonth ->
            if (isSyncingCalendar) return@setOnDateChangeListener
            picks = QuickAddDateRules.withDay(
                picks, String.format(Locale.ROOT, "%04d-%02d-%02d", year, month + 1, dayOfMonth)
            )
            refresh()
        }
        view.findViewById<View>(R.id.quick_add_date_time).setOnClickListener { pickTime(::refresh) }
        timeClear.setOnClickListener {
            picks = QuickAddDateRules.withTime(picks, null, today, config.defaultRemindOption)
            refresh()
        }
        reminderRow.setOnClickListener { pickReminder(::refresh) }
        view.findViewById<View>(R.id.quick_add_date_repeat).setOnClickListener { pickRepeat(::refresh) }
        refresh()
        show(dialog)
    }

    /** A TimePickerDialog on the device's 12/24 h setting; a time without a day sets today. */
    private fun pickTime(onChange: () -> Unit) {
        val start = picks.time ?: QuickAddDateRules.defaultTime(
            picks.day ?: today, today, System.currentTimeMillis(), offsetMs, TimeZone.getDefault()
        )
        val picker = TimePickerDialog(
            this,
            { _, hour, minute ->
                val time = String.format(Locale.ROOT, "%02d:%02d", hour, minute)
                picks = QuickAddDateRules.withTime(picks, time, today, config.defaultRemindOption)
                onChange()
            },
            start.substring(0, 2).toInt(),
            start.substring(3, 5).toInt(),
            DateFormat.is24HourFormat(this)
        )
        openDialogs.add(picker)
        picker.show()
    }

    private fun pickReminder(onChange: () -> Unit) {
        val ids = QuickAddDateRules.remindChoices(picks.repeat != null)
        val current = QuickAddDateRules.startingRemind(
            picks.remindOption ?: config.defaultRemindOption, picks.repeat != null
        )
        dialog()
            .setTitle(R.string.quick_add_reminder)
            .setSingleChoiceItems(ids.map { remindLabel(it) }.toTypedArray(), ids.indexOf(current)) { d, which ->
                picks = picks.copy(remindOption = ids[which])
                d.dismiss()
                onChange()
            }
            .show()
            .also { openDialogs.add(it) }
    }

    private fun pickRepeat(onChange: () -> Unit) {
        val presets = QuickAddDateRules.repeatLabels(picks.day ?: today, Locale.getDefault(), repeatTexts())
        val names = (presets.map { it.second } + getString(R.string.quick_add_no_repeat)).toTypedArray()
        val checked = presets.indexOfFirst { it.first == picks.repeat }.let { if (it < 0) presets.size else it }
        dialog()
            .setTitle(R.string.quick_add_repeat)
            .setSingleChoiceItems(names, checked) { d, which ->
                picks = QuickAddDateRules.withRepeat(picks, presets.getOrNull(which)?.first, today)
                d.dismiss()
                onChange()
            }
            .show()
            .also { openDialogs.add(it) }
    }

    private fun timeLabel(time: String): String {
        // In UTC, which has no clock change: on the day the clocks go forward, today's
        // calendar would turn a skipped 02:30 into 03:30.
        val utc = TimeZone.getTimeZone("UTC")
        val cal = java.util.Calendar.getInstance(utc).apply {
            clear()
            set(java.util.Calendar.HOUR_OF_DAY, time.substring(0, 2).toInt())
            set(java.util.Calendar.MINUTE, time.substring(3, 5).toInt())
        }
        return DateFormat.getTimeFormat(this).apply { timeZone = utc }.format(cal.time)
    }

    private fun remindLabel(option: String): String = getString(
        when (option) {
            "DoNotRemind" -> R.string.quick_add_remind_never
            "AtStart" -> R.string.quick_add_remind_at_start
            "m5" -> R.string.quick_add_remind_m5
            "m10" -> R.string.quick_add_remind_m10
            "m15" -> R.string.quick_add_remind_m15
            "m30" -> R.string.quick_add_remind_m30
            "h1" -> R.string.quick_add_remind_h1
            "d1" -> R.string.quick_add_remind_d1
            "d3" -> R.string.quick_add_remind_d3
            else -> R.string.quick_add_remind_w1
        }
    )

    private fun repeatTexts() = QuickAddDateRules.RepeatTexts(
        daily = getString(R.string.quick_add_repeat_daily),
        mondayToFriday = getString(R.string.quick_add_repeat_mon_fri),
        weeklyOn = getString(R.string.quick_add_repeat_weekly),
        monthlyOnDay = getString(R.string.quick_add_repeat_monthly_day),
        monthlyFirstDay = getString(R.string.quick_add_repeat_monthly_first),
        monthlyLastDay = getString(R.string.quick_add_repeat_monthly_last),
        monthlyNthWeekday = getString(R.string.quick_add_repeat_monthly_nth),
        yearlyOn = getString(R.string.quick_add_repeat_yearly),
        ordinals = listOf(
            getString(R.string.quick_add_ordinal_first),
            getString(R.string.quick_add_ordinal_second),
            getString(R.string.quick_add_ordinal_third),
            getString(R.string.quick_add_ordinal_fourth),
        ),
    )

    /** The device's local midnight of a logical day: what CalendarView counts in. */
    private fun localMidnightMs(day: String): Long =
        java.util.GregorianCalendar(TimeZone.getDefault(), Locale.ROOT).apply {
            clear()
            set(day.substring(0, 4).toInt(), day.substring(5, 7).toInt() - 1, day.substring(8, 10).toInt())
        }.timeInMillis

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
        // 0 is No priority
        val values = intArrayOf(3, 2, 1, 0)
        val names = arrayOf(
            getString(R.string.quick_add_priority_high),
            getString(R.string.quick_add_priority_medium),
            getString(R.string.quick_add_priority_low),
            getString(R.string.quick_add_no_priority),
        )
        show(
            dialog()
                .setTitle(R.string.quick_add_chip_priority)
                .setSingleChoiceItems(names, values.indexOf(picks.priority ?: 0)) { d, which ->
                    picks = picks.copy(priority = values[which].takeIf { it != 0 })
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
            if (!isFinishing && !isDestroying) {
                input.requestFocus()
                imm.showSoftInput(input, InputMethodManager.SHOW_IMPLICIT)
            }
        }
        openDialogs.add(dialog)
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
            // Nothing to add: leave as Home does, so the picks stay a draft; only Cancel
            // discards one.
            finish()
            return
        }
        // The reminder before the import (design §4.13). The sheet's default option
        // applies here as the import would apply it.
        val trigger = QuickAddReminder.triggerAtMs(
            picks.copy(remindOption = picks.remindOption ?: config.defaultRemindOption),
            offsetMs,
            System.currentTimeMillis(),
            TimeZone.getDefault(),
        )
        val armed = trigger != null && QuickAddReminder.shouldArm(
            BackgroundReminderSettingsStore.get(this),
            NotificationManagerCompat.from(this).areNotificationsEnabled(),
        )
        val id = try {
            CaptureInbox.forContext(this).add(
                title,
                CaptureInbox.SOURCE_WIDGET,
                projectId = projectId,
                picks = picks.toJson(),
                earlyReminderAt = if (armed) trigger else null,
            )
        } catch (e: Exception) {
            Log.e(TAG, "Failed to save quick add", e)
            // Keep the sheet open so the typed title is not lost.
            toast(R.string.quick_add_failed)
            return
        }
        // Id only, never the title or the picks: logcat ends up in bug reports.
        Log.d(TAG, "Saved quick add $id")
        // Own try: the capture is already saved, so a failed alarm must not lose it.
        if (armed && trigger != null) {
            try {
                QuickAddReminder.arm(this, id, title.trim(), trigger)
            } catch (e: Exception) {
                Log.e(TAG, "Failed to arm the early reminder for $id", e)
            }
        }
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
        private const val STATE_START_PICKS = "start_picks"
        private const val STATE_START_PROJECT = "start_project"
        private const val TAG = "SP_QUICK_ADD"
    }
}

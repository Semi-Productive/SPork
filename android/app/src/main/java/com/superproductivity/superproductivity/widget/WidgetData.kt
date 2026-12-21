package com.superproductivity.superproductivity.widget

import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone

data class WidgetTask(
    val id: String,
    val title: String,
    val isDone: Boolean,
    val projectColor: String?,
    /**
     * A recurring task the app has not created yet (a coming day's row), so there
     * is no task to toggle. A quick add not imported yet is not pending: its
     * capture id becomes its task id, so a tap on it can be queued.
     */
    val isPending: Boolean = false,
    /**
     * Set by [WidgetData.withPendingCaptures] for the rows it adds, so the Today
     * list can keep quick adds above the habit rows ([WidgetTodayRows]).
     */
    val isQuickAdd: Boolean = false
)

/**
 * What a row's checkbox does, decided in one place so its tap and its
 * screen-reader label cannot disagree.
 */
enum class WidgetCheckboxAction {
    MARK_DONE,
    MARK_UNDONE,

    /** A pending row has no task to toggle yet; the tap opens the app. */
    OPEN_APP
}

/**
 * What one widget instance lists besides Today, which is the absence of a
 * selection. Stored as one string per widget ([encode]/[decode]): a bare id is
 * a project, the only kind before tags and Overdue existed, so selections made
 * back then keep working. App ids never contain ':' (nanoid alphabet), so the
 * prefixed forms cannot collide with a project id.
 */
sealed interface WidgetSource {
    data class Project(val id: String) : WidgetSource
    data class Tag(val id: String) : WidgetSource
    data object Overdue : WidgetSource

    companion object {
        private const val TAG_PREFIX = "tag:"
        private const val OVERDUE_KEY = "view:overdue"

        fun decode(stored: String?): WidgetSource? = when {
            stored.isNullOrEmpty() -> null
            stored == OVERDUE_KEY -> Overdue
            stored.startsWith(TAG_PREFIX) -> Tag(stored.removePrefix(TAG_PREFIX))
            else -> Project(stored)
        }

        fun encode(source: WidgetSource): String = when (source) {
            is Project -> source.id
            is Tag -> TAG_PREFIX + source.id
            Overdue -> OVERDUE_KEY
        }

        /**
         * The key a header or row tap hands to Angular (getWidgetListRoute in
         * widget.effects.ts), or null to open Today: the app has no Overdue page,
         * Today shows the overdue tasks.
         */
        fun openKey(source: WidgetSource?): String? =
            source?.takeIf { it !is Overdue }?.let(::encode)
    }
}

/** A project or tag a widget instance can be pointed at (#9518). */
data class WidgetProject(
    val id: String,
    val title: String
)

/** The task currently being tracked — on this device or, via SuperSync presence, a remote one. */
data class WidgetCurrentTask(
    val title: String,
    val deviceLabel: String
)

/**
 * When the snapshot stops describing "today", and which day it describes.
 *
 * Both are null for blobs written before the stamp existed (an install that upgraded
 * without opening the app yet) and for unsupported versions. They are deliberately
 * independent: a [validUntil] we cannot trust must never be paired with a [dayStr] we
 * can, or vice versa — [WidgetData.isSnapshotStale] returns false without a
 * [validUntil], and callers keep the pre-#9098 behaviour of trusting the list, which
 * self-heals on the next push.
 */
data class WidgetMeta(
    val dayStr: String?,
    val validUntil: Long?
)

/**
 * What the header should say. Decided purely from the stamp by [WidgetData.headerFor] so
 * the #9098 verdict is unit-testable — rendering it needs a Context, and this project has
 * no Robolectric, so a decision left inside the provider could ship inverted and green.
 */
sealed interface WidgetHeader {
    /** The snapshot still describes the current day. */
    data object Today : WidgetHeader

    /**
     * The snapshot has expired. [dayMs] is an instant on the day it describes (local
     * midnight, or 01:00 in zones where that midnight does not exist — either way the
     * right calendar day, which is all the label needs), or null when that day is
     * missing or unparseable: the header must still not say "Today", so it says only
     * that it is outdated.
     */
    data class Outdated(val dayMs: Long?) : WidgetHeader
}

/**
 * Native end of the `widget_data` KeyValStore contract. The writer is Angular's
 * WidgetDataService; the blob shape is defined by WidgetData in
 * src/app/features/widget/widget-data.model.ts — keep both ends in sync and
 * bump `v` on breaking changes.
 */
object WidgetData {
    const val KEYVAL_KEY = "widget_data"
    internal const val SUPPORTED_VERSION = 1
    private const val DAY_STR_PATTERN = "yyyy-MM-dd"

    /**
     * How long a queued "open this project" request from a widget tap stays valid.
     * A background launch that Android blocks fails silently, so without a deadline
     * the request would wait for the next app start, however much later, and open
     * the project unasked. A minute covers a slow cold start.
     */
    const val PROJECT_OPEN_REQUEST_TTL_MS = 60_000L

    /**
     * How long a widget keeps a task checked on it before the row goes, so
     * the tap is visibly confirmed and can be undone with a second tap.
     */
    const val PROJECT_DONE_TASK_GRACE_MS = 5_000L

    /** Rows a widget lists; [hasMoreTasks] tells whether its list goes on after them. */
    const val MAX_TASKS = 20

    /**
     * Whether there is something left to do that the widget does not list, so it can
     * say so: an open task in [tasks] past the last row, or one Angular left out of
     * the snapshot (`hasMore`). The marker matters once tasks are checked while the
     * app is closed: the list gets shorter, the left-out tasks stay left out.
     * [selectedSource] and [nowMs] pick the list as in [parse].
     */
    fun hasMoreTasks(
        tasks: List<WidgetTask>,
        json: String,
        selectedSource: WidgetSource? = null,
        nowMs: Long = System.currentTimeMillis()
    ): Boolean =
        tasks.drop(MAX_TASKS).any { !it.isDone } || isListCut(json, selectedSource, nowMs)

    internal fun isListCut(json: String, selectedSource: WidgetSource?, nowMs: Long): Boolean {
        val root = JSONObject(json)
        if (root.optInt("v", -1) != SUPPORTED_VERSION) {
            return false
        }
        val source = selectedSource?.takeIf { sourceTasks(root, it, nowMs) != null }
        return when (source) {
            is WidgetSource.Project ->
                usableList(root, "projects", source.id)?.optBoolean("hasMore") == true
            is WidgetSource.Tag ->
                usableList(root, "tags", source.id)?.optBoolean("hasMore") == true
            WidgetSource.Overdue -> overdueDay(root, nowMs).optBoolean("overdueHasMore")
            // The snapshot's own day arrives uncut and has no marker; the next days do.
            null -> activeDay(root, nowMs).optBoolean("hasMore")
        }
    }

    // Heights in widget_task_list.xml and widget_task_row.xml, in dp: everything
    // around the list (61) plus one task row (48) plus the tracking row's padding (8),
    // and the tracking row's two lines of text (14sp + 12sp), which scale.
    private const val TRACKING_FIXED_HEIGHT_DP = 117f
    private const val TRACKING_TEXT_HEIGHT_SP = 35f

    /**
     * Whether a widget [heightDp] high has room for the tracking row and at least one
     * whole task row. Below that the tasks win: they are what the widget is for.
     * 0 means that the launcher has not reported a height; the row then shows.
     */
    fun fitsTrackingRow(heightDp: Int, fontScale: Float): Boolean =
        heightDp <= 0 ||
            heightDp >= TRACKING_FIXED_HEIGHT_DP + TRACKING_TEXT_HEIGHT_SP * fontScale

    /**
     * Whether [json] is a snapshot this version can read. Without one (the app has
     * not run yet, or wrote a version this one does not know) the tasks are unknown,
     * which must not read as "No tasks".
     */
    fun hasSnapshot(json: String): Boolean = try {
        JSONObject(json).optInt("v", -1) == SUPPORTED_VERSION
    } catch (e: Exception) {
        false
    }

    /**
     * @param pendingDoneTargets per-task done-state targets queued via
     * [WidgetDoneQueue] but not yet acknowledged by Angular — overlaid so a checkbox
     * tap is reflected immediately even while the app process is dead.
     * @param selectedSource the list this widget instance shows, or null for
     * Today. A list missing from the snapshot (deleted, archived or hidden project,
     * deleted tag, or a blob written before the field existed) falls back to Today.
     * @param capturesJson [CaptureInbox.pendingJson]: the quick adds the app has not
     * imported yet, listed above the snapshot's rows ([withPendingCaptures]) and
     * shown done or left out by the same rule; also without a snapshot this
     * version can read.
     * @param doneTapTimes when this device's widget checkbox last marked each task
     * done ([WidgetDoneQueue.peekDoneTapTimes]). Local instants only: a synced
     * `doneOn` comes from whichever device completed the task, with its clock.
     * @param nowMs picks the day a Today widget lists ([activeDay]) and ends the
     * done grace of checked rows.
     * @param shownDay [QuickAddDays.today] for this snapshot and [nowMs]: Today lists
     * the quick adds picked for a day on or before it. Null derives it without the
     * start-of-day offset.
     */
    fun parse(
        json: String,
        pendingDoneTargets: Map<String, Boolean> = emptyMap(),
        selectedSource: WidgetSource? = null,
        doneTapTimes: Map<String, Long> = emptyMap(),
        nowMs: Long = System.currentTimeMillis(),
        capturesJson: String = "[]",
        shownDay: String? = null
    ): List<WidgetTask> {
        // A blob this version cannot read has no rows of its own (fail closed).
        val root = JSONObject(json).takeIf { it.optInt("v", -1) == SUPPORTED_VERSION }
            ?: JSONObject()
        val listTasks = selectedSource?.let { sourceTasks(root, it, nowMs) }
        val tasksArray = withPendingCaptures(
            listTasks ?: activeDay(root, nowMs).optJSONArray("tasks") ?: JSONArray(),
            capturesJson,
            selectedSource?.takeIf { listTasks != null },
            shownDay ?: QuickAddDays.today(root, 0L, nowMs, TimeZone.getDefault()),
            if (listTasks == null) overdueIds(root, nowMs) else emptySet()
        )
        return parseTasks(root, tasksArray, pendingDoneTargets, doneTapTimes, nowMs)
    }

    /**
     * The listed rows of one task array of [root]: the done overlay and grace as in
     * [parse], project colours from the snapshot. Shared with the Today widget's
     * overdue block ([WidgetTodayRows.overdue]).
     */
    internal fun parseTasks(
        root: JSONObject,
        tasksArray: JSONArray,
        pendingDoneTargets: Map<String, Boolean>,
        doneTapTimes: Map<String, Long>,
        nowMs: Long
    ): List<WidgetTask> {
        val projectColors = root.optJSONObject("projectColors")
        val result = mutableListOf<WidgetTask>()
        for (i in 0 until tasksArray.length()) {
            val task = tasksArray.getJSONObject(i)
            val id = task.getString("id")
            val isDone = pendingDoneTargets[id] ?: task.optBoolean("isDone", false)
            // The recent done tasks Angular adds to project, tag and Overdue lists
            // exist just for a tapped row's grace. Android lists Today's done tasks
            // only during it too; Angular sends them because the iOS widget shows them.
            if (!isListed(isDone, doneTapTimes[id] ?: 0L, nowMs)) {
                continue
            }
            // isNull guard: optString maps JSON null to the literal string "null"
            val projectId =
                if (task.isNull("projectId")) null else task.optString("projectId", null)
            val color = projectId?.let { pId ->
                projectColors?.takeIf { !it.isNull(pId) }?.optString(pId, null)
            }
            result.add(
                WidgetTask(
                    id = id,
                    title = task.getString("title"),
                    isDone = isDone,
                    projectColor = color,
                    isPending = task.optBoolean("isPending", false),
                    isQuickAdd = task.optBoolean("isQuickAdd", false)
                )
            )
        }
        return result
    }

    /**
     * The part of the snapshot describing the day [nowMs] falls in: the snapshot
     * itself until its `validUntil`, then the first `nextDays` entry that has not
     * ended (#11944). Angular writes those in order, each with the day's list as far
     * as the device knew it and its own boundary, so the widget moves on without the
     * app running and still mirrors no calendar rule. Past the last entry, or
     * without the field, it stays the snapshot itself — expired, and labelled so by
     * [headerFor].
     */
    internal fun activeDay(root: JSONObject, nowMs: Long): JSONObject {
        val validUntil = root.optLong("validUntil", 0L)
        if (validUntil <= 0L || nowMs < validUntil) {
            return root
        }
        val nextDays = root.optJSONArray("nextDays") ?: return root
        return (0 until nextDays.length())
            .mapNotNull { nextDays.optJSONObject(it) }
            .firstOrNull { nowMs < it.optLong("validUntil", 0L) }
            ?: root
    }

    /**
     * The part of the snapshot holding the overdue list for the day [nowMs] falls in:
     * the [activeDay] when it carries `overdue` (the tasks overdue as of that day,
     * which the root's list cannot know), else the snapshot itself, as for a
     * snapshot from an older app. Once outdated (past the last `nextDays` entry) the
     * last entry that has the field, so the list stays that of the last day known.
     */
    internal fun overdueDay(root: JSONObject, nowMs: Long): JSONObject {
        val day = activeDay(root, nowMs)
        if (day !== root) {
            return if (day.has("overdue")) day else root
        }
        val validUntil = root.optLong("validUntil", 0L)
        if (validUntil <= 0L || nowMs < validUntil) {
            return root
        }
        val nextDays = root.optJSONArray("nextDays") ?: return root
        return (nextDays.length() - 1 downTo 0)
            .mapNotNull { nextDays.optJSONObject(it) }
            .firstOrNull { it.has("overdue") }
            ?: root
    }

    /**
     * Reads the snapshot's `quickAdd` object (design §4.9). Every field degrades on
     * its own: Monday for a missing or unknown first day of the week, `AtStart` for a
     * missing or unknown reminder option, no default project unless both id and title
     * are non-empty strings. A blob without the object (older app, unknown version,
     * unreadable JSON) yields the defaults.
     */
    fun parseQuickAddConfig(json: String?): QuickAddConfig {
        return try {
            val root = JSONObject(json ?: return QuickAddConfig())
            if (root.optInt("v", -1) != SUPPORTED_VERSION) return QuickAddConfig()
            val quickAdd = root.optJSONObject("quickAdd") ?: return QuickAddConfig()
            val firstDay = quickAdd.opt("firstDayOfWeek")
            val option = quickAdd.opt("defaultRemindOption")
            val project = quickAdd.optJSONObject("defaultProject")
            val projectId = project?.opt("id") as? String
            val projectTitle = project?.opt("title") as? String
            QuickAddConfig(
                firstDayOfWeek = (firstDay as? Int)?.takeIf { it in 0..6 }
                    ?: QuickAddConfig.DEFAULT_FIRST_DAY_OF_WEEK,
                defaultRemindOption = (option as? String)
                    ?.takeIf { it in QuickAddConfig.REMIND_OPTIONS }
                    ?: QuickAddConfig.DEFAULT_REMIND_OPTION,
                defaultProject = if (!projectId.isNullOrEmpty() && !projectTitle.isNullOrEmpty()) {
                    WidgetProject(projectId, projectTitle)
                } else null
            )
        } catch (e: Exception) {
            QuickAddConfig()
        }
    }

    /** The projects the snapshot offers for the widget's list picker. */
    fun parseProjects(json: String): List<WidgetProject> = parseLists(json, "projects")

    /** The tags the snapshot offers for the widget's list picker. */
    fun parseTags(json: String): List<WidgetProject> = parseLists(json, "tags")

    private fun parseLists(json: String, field: String): List<WidgetProject> {
        val root = JSONObject(json)
        if (root.optInt("v", -1) != SUPPORTED_VERSION) {
            return emptyList()
        }
        val lists = root.optJSONArray(field) ?: return emptyList()
        return (0 until lists.length()).mapNotNull { i ->
            lists.getJSONObject(i).takeIf(::isUsableList)?.let {
                WidgetProject(it.getString("id"), it.getString("title"))
            }
        }
    }

    /**
     * Whether [source] is a usable list in the snapshot — the same check [parse]
     * uses, so header, taps and rows always fall back to Today together. Pass the
     * same [nowMs] as to [parse]: the Overdue list is picked by day.
     */
    fun isAvailable(
        json: String,
        source: WidgetSource,
        nowMs: Long = System.currentTimeMillis()
    ): Boolean {
        val root = JSONObject(json)
        return root.optInt("v", -1) == SUPPORTED_VERSION && sourceTasks(root, source, nowMs) != null
    }

    /**
     * The title of a project or tag widget's list, or null when it is not usable
     * in the snapshot (or for Overdue, whose header is a native string).
     */
    fun listTitle(json: String, source: WidgetSource): String? {
        val root = JSONObject(json)
        if (root.optInt("v", -1) != SUPPORTED_VERSION) {
            return null
        }
        return when (source) {
            is WidgetSource.Project -> usableList(root, "projects", source.id)
            is WidgetSource.Tag -> usableList(root, "tags", source.id)
            WidgetSource.Overdue -> null
        }?.getString("title")
    }

    /** The checkbox action for [task], from its DISPLAYED state (pending overlay included). */
    fun checkboxActionFor(task: WidgetTask): WidgetCheckboxAction = when {
        task.isPending -> WidgetCheckboxAction.OPEN_APP
        task.isDone -> WidgetCheckboxAction.MARK_UNDONE
        else -> WidgetCheckboxAction.MARK_DONE
    }

    /**
     * Whether a row is listed: an open task always, a done one only during the
     * grace after this device's widget checkbox tap on it ([tappedAtMs], 0 = none),
     * so the tap is confirmed and a second tap undoes it. Every list follows this
     * rule, Today and its next days included, so tasks completed elsewhere are
     * never listed. A row added above the snapshot that can be done must follow it
     * too.
     */
    fun isListed(isDone: Boolean, tappedAtMs: Long, nowMs: Long): Boolean =
        !isDone || isInDoneGrace(tappedAtMs, nowMs)

    /** Whether a done tap at [tappedAtMs] (0 = unknown) still keeps its row listed. */
    fun isInDoneGrace(tappedAtMs: Long, nowMs: Long): Boolean =
        tappedAtMs > 0L && nowMs < tappedAtMs + PROJECT_DONE_TASK_GRACE_MS

    /** Whether a project-open request queued at [queuedAtMs] may still be acted on. */
    fun isProjectOpenRequestFresh(queuedAtMs: Long, nowMs: Long): Boolean =
        queuedAtMs > 0L && nowMs >= queuedAtMs && nowMs - queuedAtMs < PROJECT_OPEN_REQUEST_TTL_MS

    private fun sourceTasks(root: JSONObject, source: WidgetSource, nowMs: Long): JSONArray? =
        when (source) {
            is WidgetSource.Project -> usableList(root, "projects", source.id)?.optJSONArray("tasks")
            is WidgetSource.Tag -> usableList(root, "tags", source.id)?.optJSONArray("tasks")
            WidgetSource.Overdue -> overdueDay(root, nowMs).optJSONArray("overdue")
        }

    private fun usableList(root: JSONObject, field: String, id: String): JSONObject? {
        val lists = root.optJSONArray(field) ?: return null
        return (0 until lists.length())
            .map { lists.getJSONObject(it) }
            .firstOrNull { !it.isNull("id") && it.optString("id") == id }
            ?.takeIf(::isUsableList)
    }

    private fun isUsableList(list: JSONObject): Boolean =
        !list.isNull("id") && list.optString("id").isNotEmpty() &&
            !list.isNull("title") && list.optString("title").isNotEmpty() &&
            list.optJSONArray("tasks") != null

    /** The ids of the overdue rows a Today widget lists ([WidgetTodayRows.overdue]). */
    private fun overdueIds(root: JSONObject, nowMs: Long): Set<String> {
        val active = activeDay(root, nowMs)
        val array = (if (active.has("overdue")) active else root).optJSONArray("overdue")
            ?: return emptySet()
        return (0 until array.length()).mapTo(HashSet()) { array.optJSONObject(it)?.optString("id") ?: "" }
    }

    /**
     * Puts the captures from [CaptureInbox.pendingJson] (widget quick adds) above
     * the snapshot rows [tasks], newest first like the add bar's add-to-top. Each
     * becomes a row like an open snapshot task: the capture id becomes the task id,
     * so its checkbox queues a tap ([WidgetDoneQueue]) that the app applies once it
     * has imported the capture, and [parse] shows it done or leaves it out by the
     * same rules as every other row. Which widgets list a capture is
     * [PendingQuickAddRouting]'s, which follows the import contract
     * (AndroidCaptureImportService). One already among [tasks] (imported, not yet
     * acknowledged; [tasks] holds the list's done tasks too, so it also stays out
     * once done and hidden) or among the [overdueIds] a Today widget lists shows
     * once. The row carries the capture's `projectId` for the project dot. An
     * unreadable inbox leaves the snapshot rows as they are.
     */
    private fun withPendingCaptures(
        tasks: JSONArray,
        capturesJson: String,
        selectedSource: WidgetSource?,
        shownDay: String,
        overdueIds: Set<String>
    ): JSONArray {
        val pending = try {
            val known = (0 until tasks.length())
                .mapTo(HashSet<String>()) { tasks.getJSONObject(it).optString("id") }
            known.addAll(overdueIds)
            val captures = JSONArray(capturesJson)
            (0 until captures.length())
                .map { captures.getJSONObject(it) }
                .filter { it.getString("id") !in known }
                .filter { PendingQuickAddRouting.isListedOn(it, selectedSource, shownDay) }
                // Raw title: short syntax is applied when the app imports it.
                .map {
                    JSONObject()
                        .put("id", it.getString("id"))
                        .put("title", it.getString("title"))
                        .put("isQuickAdd", true)
                        .apply {
                            // isNull: optString maps JSON null to the string "null"
                            if (!it.isNull("projectId")) put("projectId", it.optString("projectId"))
                        }
                }
        } catch (e: Exception) {
            return tasks
        }
        if (pending.isEmpty()) {
            return tasks
        }
        val rows = JSONArray()
        pending.asReversed().forEach { rows.put(it) }
        for (i in 0 until tasks.length()) {
            rows.put(tasks.get(i))
        }
        return rows
    }

    /**
     * The `currentTask` field, or null when nothing is tracked (locally or, via
     * SuperSync tracking-presence, remotely) — same degrade-to-null contract as
     * every other field here, never a title-less stub. Also null once the session's
     * `expiresAt` has passed at [nowMs].
     */
    fun parseCurrentTask(json: String, nowMs: Long): WidgetCurrentTask? {
        return try {
            val root = JSONObject(json)
            if (root.optInt("v", -1) != SUPPORTED_VERSION) {
                return null
            }
            val task = root.optJSONObject("currentTask") ?: return null
            // A remote session carries its own deadline: JS cannot expire it once the
            // process is gone, and a saved blob would otherwise read "tracking" forever.
            if (task.has("expiresAt") && nowMs >= task.getLong("expiresAt")) {
                return null
            }
            WidgetCurrentTask(
                title = task.getString("title"),
                deviceLabel = task.optString("deviceLabel", "")
            )
        } catch (e: Exception) {
            null
        }
    }

    /**
     * Reads only the staleness stamp of the day [nowMs] falls in ([activeDay]) — the
     * task list is loaded separately, in the RemoteViewsFactory, while the header
     * lives in the provider's RemoteViews.
     *
     * Every field degrades independently to null rather than to a plausible-looking
     * default: a defaulted stamp is indistinguishable from a real one and would make
     * the widget assert a verdict it cannot support.
     */
    fun parseMeta(json: String, nowMs: Long): WidgetMeta {
        return try {
            val snapshot = JSONObject(json)
            if (snapshot.optInt("v", -1) != SUPPORTED_VERSION) {
                WidgetMeta(null, null)
            } else {
                val root = activeDay(snapshot, nowMs)
                WidgetMeta(
                    // isNull guard because Android's optString maps JSON null to the
                    // string "null" (the reference org.json this is tested against does
                    // not, so no test can see the difference). Belt-and-braces: without
                    // it "null" would simply fail dayStrToMs and still yield Outdated.
                    dayStr = if (root.isNull("dayStr")) null
                    else root.optString("dayStr").takeIf { it.isNotEmpty() },
                    // takeIf, not optLong's default: absent and JSON-null both yield 0L,
                    // which is a real instant (1970) and would read as "expired long ago".
                    // Missing must mean unknown.
                    validUntil = root.optLong("validUntil", 0L).takeIf { it > 0L }
                )
            }
        } catch (e: Exception) {
            WidgetMeta(null, null)
        }
    }

    /**
     * The entire staleness verdict: has the snapshot outlived the day it describes?
     *
     * Angular ships the boundary instant, so no calendar rules are mirrored here — see
     * AndroidWidgetData.validUntil. Without a usable stamp we cannot know, and an
     * unknown day must not be reported as expired: the rows are still the best we have.
     */
    fun isSnapshotStale(meta: WidgetMeta, nowMs: Long): Boolean =
        meta.validUntil != null && nowMs >= meta.validUntil

    /**
     * The whole #9098 decision, Context-free so it can be tested: which header does this
     * stamp justify? A stale snapshot whose day we cannot read still must not be called
     * "Today" — losing the label is not a licence to lie.
     */
    fun headerFor(meta: WidgetMeta, nowMs: Long): WidgetHeader =
        if (!isSnapshotStale(meta, nowMs)) WidgetHeader.Today
        else WidgetHeader.Outdated(meta.dayStr?.let { dayStrToMs(it) })

    /**
     * Local-midnight epoch millis for a YYYY-MM-DD day stamp, or null if it is not
     * exactly that. Feeds the header LABEL only, never the verdict.
     *
     * Strict on purpose: SimpleDateFormat is lenient by default, so "2026-02-30" would
     * roll into March and "2026-07-17garbage" would parse as a prefix — both would show
     * a confidently wrong day. Locale.US pins the Gregorian calendar and ASCII digits;
     * the device default could be a Buddhist or Persian calendar and misread the stamp.
     */
    fun dayStrToMs(dayStr: String): Long? = try {
        val fmt = SimpleDateFormat(DAY_STR_PATTERN, Locale.US).apply { isLenient = false }
        fmt.parse(dayStr)?.takeIf { fmt.format(it) == dayStr }?.time
    } catch (e: Exception) {
        null
    }
}

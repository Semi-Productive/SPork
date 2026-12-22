package com.superproductivity.superproductivity.widget

import java.text.DateFormatSymbols
import java.text.SimpleDateFormat
import java.util.GregorianCalendar
import java.util.Locale
import java.util.TimeZone

/**
 * The quick add sheet's decisions, kept free of Android classes so JUnit covers them
 * (design §2.4 starting picks, §4.5 chip text). Never log what these return: titles
 * and tag ids are user content.
 */
object QuickAddSheetRules {

    /** What the sheet starts with: the picks and the project (null = the capture leaves it out). */
    data class Start(val picks: QuickAddPicks, val projectId: String?)

    /**
     * @param source the list the widget shows (null = Today).
     * @param today the logical day, [QuickAddDays.today].
     * @param projects the snapshot's projects including the default one, or null without a snapshot.
     * @param tags the snapshot's tags, or null without a snapshot.
     * A source that is not listed any more, or any source without a snapshot, starts like Today.
     */
    fun startingPicks(
        source: WidgetSource?,
        today: String,
        config: QuickAddConfig,
        projects: List<WidgetProject>?,
        tags: List<WidgetProject>?,
    ): Start {
        val defaultId = if (projects == null) null else config.defaultProject?.id
        when (source) {
            is WidgetSource.Project ->
                if (projects?.any { it.id == source.id } == true) {
                    return Start(QuickAddPicks(), source.id)
                }
            is WidgetSource.Tag ->
                if (tags?.any { it.id == source.id } == true) {
                    return Start(QuickAddPicks(tagIds = listOf(source.id)), defaultId)
                }
            else -> Unit
        }
        return Start(QuickAddPicks(day = today), defaultId)
    }

    /**
     * What a restored draft starts the sheet with (design §4.11). A draft without picks
     * takes [start], the opening widget's own. Tags the snapshot no longer lists are
     * dropped, and a project it no longer lists (the hidden default project counts as
     * listed) is reset to the default project. A day before [today] becomes [today], as
     * no earlier day can be picked; with a repeat it stays, as the repeat's weekday or
     * date is anchored on it.
     * Without a snapshot there is nothing to check against: the draft is kept as it is.
     */
    fun restoreDraft(
        draft: QuickAddDraft.Content,
        start: Start,
        today: String,
        config: QuickAddConfig,
        projects: List<WidgetProject>?,
        tags: List<WidgetProject>?,
    ): Start {
        val saved = draft.picks ?: return start
        // 'YYYY-MM-DD' strings compare as days
        val isPassed = saved.day != null && saved.day < today && saved.repeat == null
        val picks = if (isPassed) saved.copy(day = today) else saved
        val kept = if (tags == null) picks else picks.copy(tagIds = picks.tagIds.filter { id -> tags.any { it.id == id } })
        // No project is the default project: the opening widget's project is not put over it.
        val projectId = draft.projectId ?: return Start(kept, null)
        if (projects == null) return Start(kept, projectId)
        val isListed = projectChoices(projects, config).any { it.id == projectId }
        return Start(kept, if (isListed) projectId else config.defaultProject?.id)
    }

    /** The Project picker's list: the snapshot's projects plus the default project when it is hidden from them. */
    fun projectChoices(projects: List<WidgetProject>, config: QuickAddConfig): List<WidgetProject> {
        val default = config.defaultProject ?: return projects
        return if (projects.any { it.id == default.id }) projects else projects + default
    }

    /** Text and TalkBack description of a chip, and whether it holds a pick. */
    data class Chip(val text: String, val description: String, val isSet: Boolean)

    /** The sheet's strings, from resources in the activity. */
    data class Labels(
        val date: String,
        val today: String,
        val tomorrow: String,
        val tags: String,
        val priority: String,
        val project: String,
        val defaultProject: String,
        val none: String,
        val repeats: String,
        val high: String,
        val medium: String,
        val low: String,
    )

    fun dateChip(
        picks: QuickAddPicks,
        today: String,
        is24h: Boolean,
        locale: Locale,
        labels: Labels,
    ): Chip {
        val day = picks.day ?: return Chip(labels.date, "${labels.date}: ${labels.none}", false)
        var text = dayText(day, today, locale, labels)
        picks.time?.let { text += " " + timeText(it, is24h, locale) }
        val description = "${labels.date}: $text" + if (picks.repeat != null) ", ${labels.repeats}" else ""
        if (picks.repeat != null) text += " ↻"
        return Chip(text, description, true)
    }

    fun tagsChip(tagIds: List<String>, tags: List<WidgetProject>, labels: Labels): Chip {
        val titles = tagIds.mapNotNull { id -> tags.firstOrNull { it.id == id }?.title }
        if (titles.isEmpty()) return Chip(labels.tags, "${labels.tags}: ${labels.none}", false)
        val text = "#${titles[0]}" + if (titles.size > 1) " +${titles.size - 1}" else ""
        return Chip(text, "${labels.tags}: " + titles.joinToString(", ") { "#$it" }, true)
    }

    fun priorityChip(priority: Int?, labels: Labels): Chip {
        val name = when (priority) {
            3 -> labels.high
            2 -> labels.medium
            1 -> labels.low
            else -> return Chip(labels.priority, "${labels.priority}: ${labels.none}", false)
        }
        return Chip(name, "${labels.priority}: $name", true)
    }

    /** Never unset: an unknown or missing project reads "Default project". */
    fun projectChip(projectId: String?, projects: List<WidgetProject>?, labels: Labels): Chip {
        val title = projectId?.let { id -> projects?.firstOrNull { it.id == id }?.title }
            ?: labels.defaultProject
        return Chip(title, "${labels.project}: $title", true)
    }

    private fun dayText(day: String, today: String, locale: Locale, labels: Labels): String {
        val ahead = daysBetween(today, day)
        return when {
            ahead == 0 -> labels.today
            ahead == 1 -> labels.tomorrow
            ahead in 2..6 -> {
                // QuickAddDays.weekday: 0 = Sunday; DateFormatSymbols.shortWeekdays: 1 = Sunday
                val idx = QuickAddDays.weekday(day) + 1
                DateFormatSymbols.getInstance(locale).shortWeekdays[idx]
            }
            else -> utcFormat("d MMM", locale).format(toDate(day))
        }
    }

    private fun timeText(time: String, is24h: Boolean, locale: Locale): String {
        if (is24h) return time
        val h = time.substring(0, 2).toInt()
        val m = time.substring(3, 5)
        val symbols = DateFormatSymbols.getInstance(locale).amPmStrings
        val h12 = if (h % 12 == 0) 12 else h % 12
        return "$h12:$m ${symbols[if (h < 12) 0 else 1]}"
    }

    private fun toDate(day: String) = GregorianCalendar(TimeZone.getTimeZone("UTC")).apply {
        clear()
        set(day.substring(0, 4).toInt(), day.substring(5, 7).toInt() - 1, day.substring(8, 10).toInt())
    }.time

    private fun daysBetween(from: String, to: String): Int =
        Math.round((toDate(to).time - toDate(from).time) / 86_400_000.0).toInt()

    private fun utcFormat(pattern: String, locale: Locale) =
        SimpleDateFormat(pattern, locale).apply { timeZone = TimeZone.getTimeZone("UTC") }
}

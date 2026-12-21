package com.superproductivity.superproductivity.widget

/**
 * The quick add settings the app puts in the snapshot's `quickAdd` object (design
 * §4.9, §5.3). The defaults apply when the object, or one of its fields, is missing
 * or unusable.
 *
 * @property firstDayOfWeek `Date.getDay()` numbering (0 = Sunday), as [QuickAddDays].
 * @property defaultRemindOption a reminder option id, also what a picked time starts with.
 * @property defaultProject the project a quick add without a pick goes to; null when
 * the snapshot names none (the sheet then shows "Default project").
 */
data class QuickAddConfig(
    val firstDayOfWeek: Int = DEFAULT_FIRST_DAY_OF_WEEK,
    val defaultRemindOption: String = DEFAULT_REMIND_OPTION,
    val defaultProject: WidgetProject? = null
) {
    companion object {
        const val DEFAULT_FIRST_DAY_OF_WEEK = 1
        const val DEFAULT_REMIND_OPTION = "AtStart"

        /** Every id the app's `TaskReminderOptionId` has. */
        val REMIND_OPTIONS = setOf(
            "DoNotRemind", "AtStart", "m5", "m10", "m15", "m30", "h1", "d1", "d3", "w1"
        )
    }
}

package com.superproductivity.superproductivity.widget

import org.json.JSONObject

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

        /** Every id the app's `TaskReminderOptionId` has, in the app's order. */
        val REMIND_OPTIONS = listOf(
            "DoNotRemind", "AtStart", "m5", "m10", "m15", "m30", "h1", "d1", "d3", "w1"
        )

        /**
         * Reads the snapshot's `quickAdd` object (design §4.9). Every field degrades on
         * its own: Monday for a missing or unknown first day of the week, `AtStart` for a
         * missing or unknown reminder option, no default project unless both id and title
         * are non-empty strings. A blob without the object (older app, unknown version,
         * unreadable JSON) yields the defaults.
         */
        fun parse(json: String?): QuickAddConfig {
            return try {
                val root = JSONObject(json ?: return QuickAddConfig())
                if (root.optInt("v", -1) != WidgetData.SUPPORTED_VERSION) return QuickAddConfig()
                val quickAdd = root.optJSONObject("quickAdd") ?: return QuickAddConfig()
                val firstDay = quickAdd.opt("firstDayOfWeek")
                val option = quickAdd.opt("defaultRemindOption")
                val project = quickAdd.optJSONObject("defaultProject")
                val projectId = project?.opt("id") as? String
                val projectTitle = project?.opt("title") as? String
                QuickAddConfig(
                    firstDayOfWeek = (firstDay as? Int)?.takeIf { it in 0..6 }
                        ?: DEFAULT_FIRST_DAY_OF_WEEK,
                    defaultRemindOption = (option as? String)
                        ?.takeIf { it in REMIND_OPTIONS }
                        ?: DEFAULT_REMIND_OPTION,
                    defaultProject = if (!projectId.isNullOrEmpty() && !projectTitle.isNullOrEmpty()) {
                        WidgetProject(projectId, projectTitle)
                    } else null
                )
            } catch (e: Exception) {
                QuickAddConfig()
            }
        }
    }
}

package com.superproductivity.superproductivity.widget

import android.content.Context
import android.util.Log
import org.json.JSONException
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.IOException

/**
 * What the quick add sheet left behind without Add or Cancel: the title and every pick
 * (design §2.6, §4.11). Android closes the sheet as soon as the user switches apps
 * (noHistory), so it has to outlive it. One draft for all widgets: it goes where the next
 * "+" goes. Like [CaptureInbox] it lives in noBackupFilesDir, and nothing in it is logged.
 *
 * `quick-add-draft.json` is `{ "v", "text", "projectId", "picks" }`. A draft from before
 * the sheet is `quick-add-draft.txt`: it reads as a text-only draft and is deleted on the
 * next save. The old [QuickAddActivity] keeps using the text-only [read] and [save].
 */
class QuickAddDraft(private val dir: File) {

    /**
     * @param projectId null = the draft leaves it out.
     * @param picks null = the draft carries none (text-only, or from before the sheet), so
     * the widget that opens next applies its own starting picks.
     */
    data class Content(val text: String, val projectId: String?, val picks: QuickAddPicks?)

    private val jsonFile get() = File(dir, FILE_NAME)
    private val legacyFile get() = File(dir, LEGACY_FILE_NAME)

    /** The draft, or null if there is none or it cannot be read. */
    fun load(): Content? {
        try {
            if (jsonFile.exists()) return parse(jsonFile.readText())
            if (legacyFile.exists()) {
                val text = legacyFile.readText()
                return if (text.isBlank()) null else Content(text, null, null)
            }
        } catch (e: IOException) {
            Log.e(TAG, "Failed to read quick add draft", e)
        }
        return null
    }

    /** Replaces the draft. */
    fun save(content: Content) {
        try {
            val o = JSONObject()
                .put("v", VERSION)
                .put("text", content.text)
            content.projectId?.let { o.put("projectId", it) }
            content.picks?.let { o.put("picks", it.toJson()) }
            write(o.toString())
            legacyFile.delete()
        } catch (e: IOException) {
            Log.e(TAG, "Failed to save quick add draft", e)
        }
    }

    fun clear() {
        jsonFile.delete()
        legacyFile.delete()
    }

    /** The draft's text, or an empty string: what the text-only dialog shows. */
    fun read(): String = load()?.text ?: ""

    /** Replaces the draft with a text-only one; a blank [text] removes it. */
    fun save(text: String) {
        if (text.isBlank()) clear() else save(Content(text, null, null))
    }

    // Like CaptureInbox.write: a reader never sees half a file.
    private fun write(json: String) {
        dir.mkdirs()
        val tmp = File(dir, "$FILE_NAME.tmp")
        FileOutputStream(tmp).use { out ->
            out.write(json.toByteArray(Charsets.UTF_8))
            out.fd.sync()
        }
        if (!tmp.renameTo(jsonFile)) {
            tmp.delete()
            throw IOException("Could not move the quick add draft into place")
        }
    }

    private fun parse(json: String): Content? = try {
        val o = JSONObject(json)
        val text = o.opt("text") as? String
        if (text == null) null
        else Content(
            text,
            o.opt("projectId") as? String,
            o.optJSONObject("picks")?.let { QuickAddPicks.fromJson(it) },
        )
    } catch (e: JSONException) {
        // Torn or foreign: no draft. Not logged: JVM unit tests have no android.util.Log.
        null
    }

    companion object {
        private const val TAG = "SP_QUICK_ADD"
        private const val VERSION = 1
        private const val FILE_NAME = "quick-add-draft.json"
        private const val LEGACY_FILE_NAME = "quick-add-draft.txt"

        fun forContext(context: Context): QuickAddDraft =
            QuickAddDraft(context.applicationContext.noBackupFilesDir)

        /**
         * Whether leaving is worth a draft: there is text, or the picks or the project
         * differ from what the widget the sheet opened from started with.
         */
        fun isDraft(
            text: String,
            picks: QuickAddPicks,
            projectId: String?,
            start: QuickAddSheetRules.Start,
        ): Boolean = text.isNotBlank() || picks != start.picks || projectId != start.projectId
    }
}

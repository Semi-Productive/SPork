package com.superproductivity.superproductivity.widget

import android.content.Context
import android.util.Log
import java.io.File
import java.io.IOException

/**
 * The title left behind in [QuickAddActivity] without Add or Cancel. Android closes
 * that dialog as soon as the user switches apps (noHistory), so the text has to
 * outlive it. One draft for all widgets: it goes where the next "+" goes. Like
 * [CaptureInbox] it lives in noBackupFilesDir, and its text is never logged.
 */
class QuickAddDraft(private val file: File) {

    /** The draft, or an empty string if there is none or it cannot be read. */
    fun read(): String = try {
        if (file.exists()) file.readText() else ""
    } catch (e: IOException) {
        Log.e(TAG, "Failed to read quick add draft", e)
        ""
    }

    /** Replaces the draft; a blank [text] removes it. */
    fun save(text: String) {
        try {
            if (text.isBlank()) file.delete() else file.writeText(text)
        } catch (e: IOException) {
            Log.e(TAG, "Failed to save quick add draft", e)
        }
    }

    companion object {
        private const val TAG = "SP_QUICK_ADD"
        private const val FILE_NAME = "quick-add-draft.txt"

        fun forContext(context: Context): QuickAddDraft =
            QuickAddDraft(File(context.applicationContext.noBackupFilesDir, FILE_NAME))
    }
}

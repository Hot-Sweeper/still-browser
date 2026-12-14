package app.still.browser

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import java.io.File
import java.io.PrintWriter
import java.io.StringWriter

/**
 * What went wrong last time, for fixing it: app crashes are written down as
 * they happen; native crashes, freezes and memory kills come from Android's
 * exit records on the next start. The next sync hands them to Still on the
 * computer (profile/still-sync/reports), then they are deleted here.
 */
object CrashLog {
    private lateinit var dir: File

    fun install(context: Context) {
        dir = File(context.filesDir, "reports").apply { mkdirs() }
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, error ->
            runCatching {
                val trace = StringWriter().also { error.printStackTrace(PrintWriter(it)) }.toString()
                write("crash", "Thread ${thread.name}\n$trace")
            }
            previous?.uncaughtException(thread, error)
        }
        runCatching { collectExits(context) }
    }

    private fun collectExits(context: Context) {
        val prefs = context.getSharedPreferences("crashlog", Context.MODE_PRIVATE)
        val seen = prefs.getLong("seen", 0L)
        val am = context.getSystemService(ActivityManager::class.java)
        var newest = seen
        for (exit in am.getHistoricalProcessExitReasons(null, 0, 10)) {
            if (exit.timestamp <= seen) continue
            newest = maxOf(newest, exit.timestamp)
            val kind = when (exit.reason) {
                ApplicationExitInfo.REASON_CRASH_NATIVE -> "native-crash"
                ApplicationExitInfo.REASON_ANR -> "freeze"
                ApplicationExitInfo.REASON_LOW_MEMORY -> "low-memory"
                ApplicationExitInfo.REASON_CRASH -> "crash-exit"
                else -> continue
            }
            // Freezes carry the threads' stacks as text; native tombstones are binary, so only their summary.
            val trace = if (exit.reason == ApplicationExitInfo.REASON_ANR)
                runCatching { exit.traceInputStream?.use { it.readBytes().decodeToString().take(60_000) } }.getOrNull() else null
            write(kind, "Process ${exit.processName}, pid ${exit.pid}, importance ${exit.importance}, " +
                "pss ${exit.pss / 1024} MB, rss ${exit.rss / 1024} MB\n${exit.description ?: ""}\n${trace ?: ""}", exit.timestamp)
        }
        prefs.edit().putLong("seen", newest).apply()
    }

    /** Something worth knowing that did not end the app (a page's process crashing). */
    fun note(kind: String, text: String) { runCatching { write(kind, text) } }

    private fun write(kind: String, text: String, at: Long = System.currentTimeMillis()) {
        val files = dir.listFiles().orEmpty().sortedBy { it.name }
        files.dropLast(19).forEach { it.delete() } // keep the latest twenty
        File(dir, "$at-$kind.txt").writeText("Still ${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE}), Android ${android.os.Build.VERSION.RELEASE}, ${android.os.Build.MODEL}\n$text")
    }

    fun pending(): List<File> = if (::dir.isInitialized) dir.listFiles().orEmpty().sortedBy { it.name } else emptyList()
}

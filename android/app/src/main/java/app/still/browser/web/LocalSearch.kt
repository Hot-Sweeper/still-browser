package app.still.browser.web

import android.content.Context
import android.util.Log
import app.still.browser.BuildConfig
import app.still.browser.CrashLog
import app.still.browser.StillApp
import com.chaquo.python.Python
import com.chaquo.python.android.AndroidPlatform
import java.io.File
import java.net.HttpURLConnection
import java.net.URI
import java.security.SecureRandom
import kotlin.concurrent.thread

/**
 * Still Search's engine, SearXNG, running on the phone itself (Python through
 * Chaquopy, see python/still_search.py). It starts when the app opens and
 * serves on 127.0.0.1:48230, the same address as on the computer, so the
 * shared results page talks to it unchanged. Until it answers, or if it ever
 * fails, the page searches with phone-engines.js instead.
 */
object LocalSearch {
    const val PORT = 48230
    private const val TAG = "StillSearch"

    enum class State { Off, Starting, Running, Failed }

    @Volatile var state = State.Off
        private set
    private val token = ByteArray(16).also { SecureRandom().nextBytes(it) }.joinToString("") { "%02x".format(it) }

    fun start(context: Context) {
        synchronized(this) {
            if (state == State.Starting || state == State.Running) return
            state = State.Starting
        }
        val app = context.applicationContext
        thread(name = "still-search", isDaemon = true) {
            var tries = 0
            while (tries < 3) {
                tries++
                val began = System.currentTimeMillis()
                watchUntilReady(app, began)
                try {
                    if (!Python.isStarted()) Python.start(AndroidPlatform(app))
                    val home = File(app.noBackupFilesDir, "still-search")
                    // Serves until the app's process ends.
                    Python.getInstance().getModule("still_search").callAttr("run", home.path, PORT, token)
                } catch (error: Throwable) {
                    Log.w(TAG, "Still Search stopped", error)
                    CrashLog.note("searxng", "SearXNG stopped (try $tries):\n${error.stackTraceToString().take(6000)}")
                    StillApp.instance.reportSoon(5_000)
                }
                state = State.Starting
                // A quick failure (the port is taken, a broken install) is not worth repeating fast.
                Thread.sleep(if (System.currentTimeMillis() - began < 10_000) 30_000 else 2_000)
            }
            state = State.Failed
        }
    }

    /** Marks it running once its health address answers with this run's token. */
    private fun watchUntilReady(app: Context, began: Long) {
        thread(name = "still-search-ready", isDaemon = true) {
            while (state == State.Starting && System.currentTimeMillis() - began < 120_000) {
                if (healthy()) {
                    state = State.Running
                    val took = System.currentTimeMillis() - began
                    Log.i(TAG, "ready in $took ms")
                    // Once per app version: how long the first start took (it unpacks SearXNG).
                    val prefs = app.getSharedPreferences("still-search", Context.MODE_PRIVATE)
                    if (prefs.getInt("reported", 0) != BuildConfig.VERSION_CODE) {
                        prefs.edit().putInt("reported", BuildConfig.VERSION_CODE).apply()
                        CrashLog.note("searxng", "SearXNG ready in $took ms")
                    }
                    return@thread
                }
                Thread.sleep(300)
            }
        }
    }

    private fun healthy(): Boolean = runCatching {
        val connection = URI("http://127.0.0.1:$PORT/__still_searxng_health?token=$token").toURL().openConnection() as HttpURLConnection
        connection.connectTimeout = 500
        connection.readTimeout = 1500
        try {
            connection.responseCode == 200 && connection.inputStream.bufferedReader().readText() == "still-searxng-ok"
        } finally {
            connection.disconnect()
        }
    }.getOrDefault(false)
}

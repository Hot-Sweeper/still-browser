package app.still.browser

import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import androidx.activity.ComponentActivity
import java.lang.ref.WeakReference

/**
 * The activity on screen, for the few things only it can do for a page:
 * ask Android for a permission, pick files, show a date picker. Pages live
 * in the app (they outlast the activity), so they come through here.
 */
object Host {
    private var current: WeakReference<ComponentActivity>? = null
    val activity: ComponentActivity? get() = current?.get()

    internal var askAndroid: ((Array<String>, (Boolean) -> Unit) -> Unit)? = null
    internal var pick: ((Intent, (List<Uri>?) -> Unit) -> Unit)? = null

    fun attach(activity: ComponentActivity) { current = WeakReference(activity) }
    fun detach(activity: ComponentActivity) { if (current?.get() === activity) current = null }

    /** Asks Android for [permissions] still missing; answers true when all are granted. */
    fun requestAndroid(permissions: Array<String>, done: (Boolean) -> Unit) {
        val context = StillApp.instance
        val missing = permissions.filter { context.checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED }
        if (missing.isEmpty()) return done(true)
        val ask = askAndroid ?: return done(false)
        ask(missing.toTypedArray(), done)
    }

    /** Opens Android's picker for [intent]; answers the chosen files, or null when cancelled. */
    fun pickFiles(intent: Intent, done: (List<Uri>?) -> Unit) {
        val launch = pick ?: return done(null)
        launch(intent, done)
    }
}

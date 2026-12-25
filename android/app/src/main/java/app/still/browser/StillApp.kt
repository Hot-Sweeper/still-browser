package app.still.browser

import android.app.Application
import kotlinx.coroutines.launch
import app.still.browser.data.Login
import app.still.browser.data.Store
import app.still.browser.sync.CookieBridge
import app.still.browser.sync.SyncClient
import app.still.browser.web.Slots
import org.mozilla.geckoview.Autocomplete
import org.mozilla.geckoview.GeckoResult
import org.mozilla.geckoview.GeckoRuntime
import org.mozilla.geckoview.GeckoRuntimeSettings

class StillApp : Application() {
    lateinit var store: Store
    /**
     * The browser engine. It starts with the screen; the background update check, which only
     * reads one address, leaves it off. First use on the main thread.
     */
    val runtime: GeckoRuntime by lazy(LazyThreadSafetyMode.NONE) { startEngine() }
    val cookies: CookieBridge by lazy(LazyThreadSafetyMode.NONE) { CookieBridge(runtime) }
    lateinit var sync: SyncClient
    /** How tall the status bar is over the page, in the page's pixels: Still Search keeps clear of it itself. */
    @Volatile var clock = 0f
    // Pages start only when the screen needs them, not when a background
    // update check wakes the app.
    val slots: Slots by lazy { Slots(this) }
    lateinit var favicons: app.still.browser.web.Favicons
    lateinit var updater: app.still.browser.sync.Updater
    lateinit var downloads: app.still.browser.web.Downloads
    lateinit var siteNotifications: app.still.browser.web.SiteNotifications

    override fun onCreate() {
        super.onCreate()
        instance = this
        // Gecko runs parts of itself in their own processes (pages, GPU, a
        // crash helper), and Android starts this class in each of them. Only
        // the app's own process may start the browser: a second Gecko would
        // take the profile, and the real one would quit at once.
        if (getProcessName() != packageName) return
        CrashLog.install(this)
        store = Store(this)
        downloads = app.still.browser.web.Downloads(this)
        siteNotifications = app.still.browser.web.SiteNotifications(this)
        sync = SyncClient(store) { cookies }
        favicons = app.still.browser.web.Favicons(this, sync)
        updater = app.still.browser.sync.Updater(this, store)
        reportSoon(3000)
        app.still.browser.sync.Updater.schedule(this)
        // Started for the screen: get the engine going now, before the activity asks for it.
        val state = android.app.ActivityManager.RunningAppProcessInfo().also(android.app.ActivityManager::getMyMemoryState)
        if (state.importance <= android.app.ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND) cookies
    }

    private fun startEngine(): GeckoRuntime {
        // Strict tracking protection, HTTPS only, a process per site and
        // the rest of the computer's protection (web/Protection.kt).
        val runtime = GeckoRuntime.create(this, app.still.browser.web.Protection.settings(this, store.walledPages)
            .consoleOutput(BuildConfig.DEBUG)
            .loginAutofillEnabled(true)
            .build())
        runtime.autocompleteStorageDelegate = LoginStorage(store)
        runtime.webNotificationDelegate = siteNotifications
        app.still.browser.web.Protection.startAdBlocker(this, runtime)
        return runtime
    }

    /** After a sync: look for a newer app on the computer without holding the sync up. */
    fun updateSoon() {
        reporter.launch { runCatching { updater.updateQuietly() } }
    }

    private val reporter = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.SupervisorJob() + kotlinx.coroutines.Dispatchers.Main)

    /** Crash reports go to the computer right away, not only with a full sync. */
    fun reportSoon(delayMs: Long = 1500) {
        reporter.launch {
            kotlinx.coroutines.delay(delayMs)
            runCatching { sync.sendReports() }
        }
    }

    /** Saved passwords for Gecko's login autofill, from the store (and so from the computer). */
    private class LoginStorage(private val store: Store) : Autocomplete.StorageDelegate {
        override fun onLoginFetch(domain: String): GeckoResult<Array<Autocomplete.LoginEntry>> =
            GeckoResult.fromValue(store.loginsFor(domain).map {
                Autocomplete.LoginEntry.Builder()
                    .guid(it.guid)
                    .origin(it.origin)
                    .formActionOrigin(it.formActionOrigin)
                    .httpRealm(it.httpRealm)
                    .username(it.username)
                    .password(it.password)
                    .build()
            }.toTypedArray())

        override fun onLoginSave(login: Autocomplete.LoginEntry) {
            store.saveLogin(Login(login.guid ?: "", login.origin, login.formActionOrigin, login.httpRealm,
                login.username, login.password, "", "", 0, 0))
        }
    }

    companion object {
        lateinit var instance: StillApp
            private set
    }
}

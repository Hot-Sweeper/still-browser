package app.still.browser.web

import app.still.browser.CrashLog
import android.net.Uri
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import app.still.browser.StillApp
import app.still.browser.data.SlotState
import org.mozilla.geckoview.AllowOrDeny
import org.mozilla.geckoview.GeckoResult
import org.mozilla.geckoview.GeckoSession
import org.mozilla.geckoview.GeckoSessionSettings

/** One of the five places. Empty until something opens in it. */
class Slot(val index: Int) {
    // State, so the bar redraws when a slot gets or loses its page.
    var session by mutableStateOf<GeckoSession?>(null)
    var url by mutableStateOf("")
    var title by mutableStateOf("")
    var loading by mutableStateOf(false)
    var progress by mutableFloatStateOf(0f)
    var canGoBack by mutableStateOf(false)
    var canGoForward by mutableStateOf(false)
    /** A picture of the page as it last looked, for the page strip. */
    var shot by mutableStateOf<androidx.compose.ui.graphics.ImageBitmap?>(null)
    /** The colour along the page's top edge, carried up behind the status bar. */
    var tint by mutableStateOf<Int?>(null)
    val empty get() = session == null

    val host: String get() = runCatching { Uri.parse(url).host ?: "" }.getOrDefault("").removePrefix("www.")
    val label: String get() = title.ifBlank { host }.ifBlank { url }
}

/**
 * Five fixed slots, each its own Gecko session (tabs never sync; each
 * device keeps its own). Links that would open a new tab go into an empty
 * slot, or into the current one when all five are in use.
 */
class Slots(private val app: StillApp) {
    val all = List(5) { Slot(it) }
    var current by mutableIntStateOf(app.store.currentSlot.coerceIn(0, 4))
        private set

    /** Lets the screen react to things a page does (scroll, prompts). */
    var listener: Listener? = null

    interface Listener {
        fun onScroll(slot: Slot, dy: Int) {}
        fun onNewSlot(index: Int) {}
        fun onPairLink(uri: String) {}
    }

    /** Questions pages ask (save a password, pick a login, alerts). */
    val prompts = Prompts()

    init {
        all.forEach { slot ->
            app.store.slots[slot.index]?.let { saved ->
                slot.url = saved.url
                slot.title = saved.title
                val session = createSession(slot)
                val restored = saved.sessionState?.let { runCatching { GeckoSession.SessionState.fromString(it) }.getOrNull() }
                if (restored != null) session.restoreState(restored) else session.loadUri(saved.url)
            }
        }
    }

    val currentSlot get() = all[current]

    fun select(index: Int) {
        current = index.coerceIn(0, 4)
        app.store.currentSlot = current
        app.store.changed()
        wake()
    }

    // Only the slot you look at runs; the others sleep (no timers, no
    // painting), which keeps five pages from crowding the phone's memory.
    private fun wake() {
        all.forEach { slot -> runCatching { slot.session?.setActive(slot.index == current) } }
    }

    /** The page's process ended (crashed, or Android needed the memory): bring it back where it was. */
    private val revivals = HashMap<Int, MutableList<Long>>()

    private fun revive(slot: Slot, why: String) {
        val saved = app.store.slots[slot.index] ?: return
        CrashLog.note("page-$why", "Slot ${slot.index + 1}: ${saved.url}")
        app.reportSoon()
        // A page that keeps crashing waits longer each time instead of looping.
        val now = System.currentTimeMillis()
        val recent = revivals.getOrPut(slot.index) { mutableListOf() }.apply { removeAll { now - it > 60_000 }; add(now) }
        val wait = if (recent.size <= 2) 0L else 5_000L * (recent.size - 2)
        android.os.Handler(android.os.Looper.getMainLooper()).postDelayed({
            runCatching { slot.session?.close() }
            slot.session = null
            slot.loading = false
            val session = createSession(slot)
            val restored = saved.sessionState?.let { runCatching { GeckoSession.SessionState.fromString(it) }.getOrNull() }
            if (restored != null) session.restoreState(restored) else session.loadUri(saved.url)
            wake()
        }, wait)
    }

    fun open(index: Int, url: String) {
        val slot = all[index]
        val session = slot.session ?: createSession(slot)
        slot.url = url
        session.loadUri(url)
        select(index)
        persist(slot)
    }

    fun clear(index: Int) {
        val slot = all[index]
        slot.session?.close()
        slot.session = null
        slot.url = ""
        slot.title = ""
        slot.loading = false
        slot.progress = 0f
        slot.shot = null
        slot.tint = null
        java.io.File(app.cacheDir, "shots").listFiles { f -> f.name.startsWith("slot-$index.") }?.forEach { it.delete() }
        app.store.saveSlot(index, null)
    }

    fun firstEmpty(): Int? = all.firstOrNull { it.empty }?.index

    private fun persist(slot: Slot, state: String? = app.store.slots[slot.index]?.sessionState) {
        if (slot.empty) return
        app.store.saveSlot(slot.index, SlotState(slot.url, slot.title, state))
    }

    private fun createSession(slot: Slot): GeckoSession {
        val session = GeckoSession(GeckoSessionSettings.Builder().usePrivateMode(false).build())
        slot.session = session

        session.navigationDelegate = object : GeckoSession.NavigationDelegate {
            override fun onLocationChange(session: GeckoSession, url: String?, perms: MutableList<GeckoSession.PermissionDelegate.ContentPermission>, hasUserGesture: Boolean) {
                if (url != null && url != "about:blank") {
                    slot.url = url
                    persist(slot)
                }
            }

            override fun onCanGoBack(session: GeckoSession, canGoBack: Boolean) { slot.canGoBack = canGoBack }
            override fun onCanGoForward(session: GeckoSession, canGoForward: Boolean) { slot.canGoForward = canGoForward }

            override fun onLoadRequest(session: GeckoSession, request: GeckoSession.NavigationDelegate.LoadRequest): GeckoResult<AllowOrDeny>? {
                // The pairing code opens Still's own pairing, never a page.
                if (request.uri.startsWith("still-pair:")) {
                    listener?.onPairLink(request.uri)
                    return GeckoResult.deny()
                }
                return null
            }

            override fun onNewSession(session: GeckoSession, uri: String): GeckoResult<GeckoSession>? {
                val target = firstEmpty() ?: current
                open(target, uri)
                listener?.onNewSlot(target)
                return null
            }
        }

        session.contentDelegate = object : GeckoSession.ContentDelegate {
            override fun onCrash(session: GeckoSession) { if (slot.session === session) revive(slot, "crash") }
            override fun onKill(session: GeckoSession) { if (slot.session === session) revive(slot, "killed") }

            override fun onTitleChange(session: GeckoSession, title: String?) {
                slot.title = title ?: ""
                app.store.updateTitle(slot.url, slot.title)
                persist(slot)
            }
        }

        session.progressDelegate = object : GeckoSession.ProgressDelegate {
            override fun onPageStart(session: GeckoSession, url: String) {
                slot.loading = true
                slot.progress = 0.05f
            }

            override fun onPageStop(session: GeckoSession, success: Boolean) {
                slot.loading = false
                slot.progress = 1f
            }

            override fun onProgressChange(session: GeckoSession, progress: Int) {
                slot.progress = progress / 100f
            }

            override fun onSessionStateChange(session: GeckoSession, sessionState: GeckoSession.SessionState) {
                persist(slot, sessionState.toString())
            }
        }

        session.historyDelegate = object : GeckoSession.HistoryDelegate {
            override fun onVisited(session: GeckoSession, url: String, lastVisitedURL: String?, flags: Int): GeckoResult<Boolean>? {
                if (flags and GeckoSession.HistoryDelegate.VISIT_TOP_LEVEL == 0) return GeckoResult.fromValue(false)
                if (flags and GeckoSession.HistoryDelegate.VISIT_REDIRECT_SOURCE != 0) return GeckoResult.fromValue(false)
                app.store.recordVisit(url, slot.title.takeIf { slot.url == url } ?: "")
                return GeckoResult.fromValue(true)
            }

            override fun getVisited(session: GeckoSession, urls: Array<out String>): GeckoResult<BooleanArray>? {
                val visited = app.store.visited()
                return GeckoResult.fromValue(BooleanArray(urls.size) { urls[it] in visited })
            }
        }

        session.scrollDelegate = object : GeckoSession.ScrollDelegate {
            private var lastY = 0
            override fun onScrollChanged(session: GeckoSession, scrollX: Int, scrollY: Int) {
                val dy = scrollY - lastY
                lastY = scrollY
                if (slot.index == current) listener?.onScroll(slot, dy)
            }
        }

        session.promptDelegate = prompts

        session.open(app.runtime)
        session.setActive(slot.index == current)
        return session
    }
}

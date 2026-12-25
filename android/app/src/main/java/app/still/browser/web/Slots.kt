package app.still.browser.web

import app.still.browser.ui.Smooth
import app.still.browser.R
import app.still.kit.theme as stillTheme
import app.still.browser.CrashLog
import android.net.Uri
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import app.still.browser.StillApp
import app.still.browser.data.SlotState
import kotlinx.coroutines.launch
import org.mozilla.geckoview.AllowOrDeny
import org.mozilla.geckoview.GeckoResult
import org.mozilla.geckoview.GeckoSession
import org.mozilla.geckoview.GeckoSessionSettings

/** One of the five places. Empty until something opens in it. */
class Slot(index: Int) {
    /** Where it sits in the row (0 to 4); changes when you move it. */
    var index by mutableIntStateOf(index)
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
    /**
     * The colours along the page's top edge, left to right (a few stops), carried
     * up behind the status bar so a header, a glow or a gradient reaches the top.
     */
    var tint by mutableStateOf<List<Int>?>(null)
    /**
     * The page may go up behind the clock: it scrolls, and nothing of it stays at the
     * top, where the clock would cover it (assets/still-ext/ends.js).
     */
    var under by mutableStateOf(false)
    /** Something of the page stays at its top right now: it rests below the clock. */
    var head = false
    /** The colour above a page resting part of the way up behind the clock without its header; else its [tint]. */
    var rest by mutableStateOf<List<Int>?>(null)
    /** Its header steps away while you read and comes back on the way up. */
    var leaves = false
    /** Still Search's page: it lies behind the clock from the start and keeps clear of it itself (phone.css). */
    var own = false
        private set

    /** The page at [url] has come. */
    fun came(url: String) {
        val mine = StillSearch.isPage(url)
        if (mine == own) return
        own = mine
        head = false
        leaves = false
        rest = null
        under = mine
        view?.settle()
    }
    /** How far the page has gone up behind the clock, in pixels (ui/PageView.kt). */
    var raise by mutableFloatStateOf(0f)
    /** Whether what lies behind the clock is light; null until it was looked at. */
    var bright by mutableStateOf<Boolean?>(null)
    /** Where the page stands, in the screen's pixels, by the compositor. */
    var scrollY = 0f
        private set
    private var scrolledAt = 0L
    private var scrollPace = 0f
    var view: app.still.browser.ui.PageView? = null

    fun scrolled(y: Float) {
        val was = scrollY
        val now = android.os.SystemClock.uptimeMillis()
        val seen = if (now - scrolledAt in 1..60) (y - was) * 1000f / (now - scrolledAt) else 0f
        // The step that reaches the top is cut short: the one before it knows the speed.
        val v = if (y <= 0.5f && seen < 0f) minOf(seen, scrollPace) else seen
        scrollPace = seen
        scrolledAt = now
        scrollY = y
        view?.scrolled(was, y, v)
    }

    /** What the page says about its top; [fresh] when it has only just come. */
    fun top(under: Boolean, head: Boolean, y: Double, settled: Boolean, fresh: Boolean, leaves: Boolean) {
        if (own) return
        this.head = head
        this.leaves = leaves
        if (head) rest = null
        if (fresh || settled) this.under = under
        if (fresh && y <= 1.0) view?.fresh()
        view?.settle()
    }

    fun emptied() { under = false; head = false; leaves = false; own = false; rest = null; raise = 0f; bright = null; scrollY = 0f }
    /** How far down a long page you have read (0 to 1), from the page itself. */
    var reading by mutableFloatStateOf(0f)
    /**
     * Where the page stood when the finger last came down (assets/still-ext/ends.js):
     * bit 1 at its top, bit 2 at its bottom; -1 until the page has said, and neither once
     * the page takes the finger for itself (a map, a game).
     */
    var ends = -1
    /** The page keeps its own tab bar along the bottom (assets/still-ext/page.js). */
    var ownFooter by mutableStateOf(false)
    /** The page HTTPS-only just refused, for its notice's "Continue to HTTP site". */
    var httpsBlocked: String? = null
    /** The site's tracking protection setting, to turn it off for this site (web/Protection.kt). */
    var tracking by mutableStateOf<GeckoSession.PermissionDelegate.ContentPermission?>(null)
    /**
     * Closed from the bar or the sheet and on its way out: the bar draws it
     * away at once. It stays set until the slot has gone to the end of the
     * row ([Slots.retire]), so it never counts as the open place meanwhile.
     */
    var closing by mutableStateOf(false)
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
    private val order = androidx.compose.runtime.mutableStateListOf<Slot>().apply { repeat(5) { add(Slot(it)) } }
    val all: List<Slot> get() = order
    var current by mutableIntStateOf(app.store.currentSlot.coerceIn(0, 4))
        private set

    /** Lets the screen react to things a page does (scroll, prompts). */
    var listener: Listener? = null

    interface Listener {
        fun onScroll(slot: Slot, dy: Int) {}
        fun onNewSlot(index: Int) {}
        /** A page went full screen (a video) or came back; [wide] when what fills it is wider than tall. */
        fun onFullScreen(full: Boolean, wide: Boolean) {}
        /** A long press on a link, an image or a video. */
        fun onContextMenu(slot: Slot, element: GeckoSession.ContentDelegate.ContextElement) {}
        /** Something should open in a new slot, but all five are in use. */
        fun onNoRoom(url: String) {}
        /** What you opened was already open in slot [index], so Still went there instead. */
        fun onAlreadyOpen(index: Int) {}
        /** A Still Search gesture crossed or backed off a haptic threshold. */
        fun onHaptic(kind: String) {}
    }

    /** Sites asking for a permission share the one question line. */
    val permissions by lazy { SitePermissions(app, prompts) }

    /** Questions pages ask (save a password, pick a login, alerts). */
    val prompts = Prompts()

    /** The page's process ended (crashed, or Android needed the memory): bring it back where it was. */
    private val revivals = HashMap<Int, MutableList<Long>>()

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
        // Pages saved with gaps between them close up; you land on a page
        // or on the open place, never on a free slot the row does not show.
        compact()
        if (currentSlot.empty) firstEmpty()?.let { current = it; app.store.currentSlot = it }
    }

    val currentSlot get() = all[current]

    fun select(index: Int) {
        if (index != current) prompts.leftPage()
        current = index.coerceIn(0, 4)
        app.store.currentSlot = current
        app.store.changed()
        wake()
    }

    // Only the slot you look at runs; the others sleep (no timers, no
    // painting), which keeps five pages from crowding the phone's memory.
    private fun wake() {
        all.forEach { slot -> runCatching { slot.session?.setActive(slot.index == current) } }
        // Extensions (the ad blocker's panel) act on the page you look at.
        all.forEach { slot -> slot.session?.let { runCatching { app.runtime.webExtensionController.setTabActive(it, slot.index == current) } } }
    }


    private fun revive(slot: Slot, why: String) {
        val saved = app.store.slots[slot.index] ?: return
        // The page, without what may identify you in its address.
        CrashLog.note("page-$why", "Slot ${slot.index + 1}: ${saved.url.substringBefore('?').substringBefore('#')}")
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

    /** Who a link came from, until it opens: the page that asked for it, or null for another app. */
    private class From(val url: String, val page: GeckoSession?)
    private var from: From? = null

    /**
     * Loads [url] in [session] as what it is: something you typed or picked, a page's own link
     * (it keeps the page's rights and referrer, so a site cannot pass its link off as yours),
     * or a link from another app.
     */
    private fun load(session: GeckoSession, url: String) {
        val source = from?.takeIf { it.url == url }
        from = null
        val page = source?.page
        // "Open image" on a picture that lies inside the page: the only data: address that opens on its own.
        val picture = if (url.startsWith("data:image/")) GeckoSession.LOAD_FLAGS_FORCE_ALLOW_DATA_URI else 0
        when {
            source == null -> session.loadUri(url)
            page != null && page.isOpen -> session.load(GeckoSession.Loader().uri(url).referrer(page).flags(picture))
            else -> session.load(GeckoSession.Loader().uri(url).flags(GeckoSession.LOAD_FLAGS_EXTERNAL or picture))
        }
    }

    /** A link from another app. */
    fun openFromApp(url: String) { from = From(url, null); openSomewhere(url) }

    /** A page's link, opened in a slot of its own. Only web pages: never files, settings or Still's own pages. */
    fun openFromPage(page: GeckoSession?, url: String) {
        when (android.net.Uri.parse(url).scheme?.lowercase()) {
            "http", "https", "blob", "data" -> Unit
            "about" -> if (url != "about:blank") return
            "moz-extension" -> if (page == null || !ownPage(page, url)) return
            "still-pair", null -> return
            in WEB_SCHEMES -> return
            else -> { openExternal(page ?: return, url); return }
        }
        from = From(url, page)
        openSomewhere(url)
    }

    /** An extension's page may open its other pages; a site may not. */
    private fun ownPage(page: GeckoSession, url: String): Boolean {
        val here = android.net.Uri.parse(all.firstOrNull { it.session === page }?.url.orEmpty())
        val there = android.net.Uri.parse(url)
        return here.scheme == "moz-extension" && here.host == there.host
    }

    fun open(index: Int, url: String) {
        val slot = all[index]
        slot.closing = false
        val session = slot.session ?: createSession(slot)
        slot.url = url
        load(session, url)
        select(index)
        persist(slot)
    }

    /**
     * The slot other than [except] that already shows [url], if any. The same
     * page counts whatever its #part, a closing slash, www. or http and https.
     */
    fun showing(url: String, except: Int = -1): Int? {
        val want = pageKey(url) ?: return null
        return all.firstOrNull { it.index != except && !it.empty && !it.closing && pageKey(it.url) == want }?.index
    }

    /**
     * Goes to [url] from slot [index] (the address bar, Still Search): when
     * another slot already has that page, Still switches to it instead of
     * opening it twice. Returns the slot you end up on.
     */
    fun go(index: Int, url: String): Int {
        showing(url, except = index)?.let { there -> select(there); listener?.onAlreadyOpen(there); return there }
        open(index, url)
        return index
    }

    /** Opens [url] in a free slot, or asks which slot to use when all five are in use. */
    fun openSomewhere(url: String) {
        showing(url)?.let { there -> from = null; select(there); listener?.onAlreadyOpen(there); return }
        val free = firstEmpty()
        when {
            free != null -> { open(free, url); listener?.onNewSlot(free) }
            listener != null -> listener?.onNoRoom(url)
            // A link from another app while Still starts: the screen asks as soon
            // as it is there, never replacing a slot without asking.
            else -> waitingForRoom = url
        }
    }

    /** A link that came before the screen did, with all five slots in use. */
    var waitingForRoom: String? = null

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
        slot.emptied()
        java.io.File(app.cacheDir, "shots").listFiles { f -> f.name.startsWith("slot-$index.") }?.forEach { it.delete() }
        app.store.saveSlot(index, null)
    }

    /**
     * Moves the slot at [from] to [to]; the ones between step aside. Each
     * slot keeps its page, its picture and what it saved, and the slot you
     * are on stays the one you are on.
     */
    fun move(from: Int, to: Int) {
        if (from == to || from !in 0..4 || to !in 0..4) return
        val was = current
        val onSlot = order[was]
        order.add(to, order.removeAt(from))
        val saved = app.store.slots.copyOf()
        val shots = java.io.File(app.cacheDir, "shots")
        // Pictures on disk follow their slot: first out of the way, then to their new place.
        val moved = order.mapIndexedNotNull { place, slot ->
            val old = slot.index
            if (old == place) return@mapIndexedNotNull null
            app.store.slots[place] = saved[old]
            shots.listFiles { f -> f.name.startsWith("slot-$old.") }?.map { f ->
                val temp = java.io.File(shots, "move-" + f.name.replaceFirst("slot-$old.", "slot-$place."))
                f.renameTo(temp)
                temp
            }.orEmpty()
        }.flatten()
        moved.forEach { it.renameTo(java.io.File(shots, it.name.removePrefix("move-"))) }
        order.forEachIndexed { place, slot -> slot.index = place }
        revivals.clear()
        current = onSlot.index
        app.store.currentSlot = current
        app.store.changed()
    }

    /**
     * The one open place: pages sit side by side from the left, and the
     * first free slot after them is where a new page goes (Still Search
     * until then). The others wait unseen, so the row grows a slot each
     * time the open place gets a page, up to five.
     */
    fun firstEmpty(): Int? = all.firstOrNull { it.empty && !it.closing }?.index

    /** The slots the row shows: every page, then the open place. */
    fun shows(slot: Slot): Boolean = (!slot.empty && !slot.closing) || slot.index == firstEmpty()

    /** How many places the row shows (pages plus the open place, at most five). */
    val shown: Int get() = all.count { shows(it) }

    /** Pages first, in their order, then the free slots: no gaps between pages. */
    fun compact() {
        all.filter { !it.empty }.forEachIndexed { place, slot -> if (slot.index != place) move(slot.index, place) }
    }

    /**
     * A closed slot, once the bar has drawn it away, goes to the end of the
     * row; the pages after it close up and the open place stays the one
     * that was there. With all five in use it becomes the open place there.
     */
    fun retire(slot: Slot) {
        if (!slot.empty || !slot.closing) return
        move(slot.index, 4)
        slot.closing = false
        if (currentSlot.empty && !shows(currentSlot)) firstEmpty()?.let { select(it) }
    }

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
                    slot.came(url)
                    persist(slot)
                }
                slot.tracking = perms.firstOrNull { it.permission == GeckoSession.PermissionDelegate.PERMISSION_TRACKING }
            }

            override fun onCanGoBack(session: GeckoSession, canGoBack: Boolean) { slot.canGoBack = canGoBack }
            override fun onCanGoForward(session: GeckoSession, canGoForward: Boolean) { slot.canGoForward = canGoForward }

            override fun onLoadRequest(session: GeckoSession, request: GeckoSession.NavigationDelegate.LoadRequest): GeckoResult<AllowOrDeny>? {
                // Pairing hands your passwords to a computer: no page can ask for it.
                if (request.uri.startsWith("still-pair:", ignoreCase = true)) return GeckoResult.deny()
                // "Continue to HTTP site" on Still's HTTPS-only notice. Only a tap
                // on the notice shown for that very page counts, so no page can
                // make an exception for itself.
                if (request.uri.startsWith(CONTINUE_HTTP)) {
                    val target = android.net.Uri.decode(request.uri.removePrefix(CONTINUE_HTTP))
                    val blocked = slot.httpsBlocked
                    if (request.hasUserGesture && blocked != null && sameSite(blocked, target)) {
                        slot.httpsBlocked = null
                        continuing.launch {
                            runCatching { app.cookies.allowHttp(target) }
                                .onSuccess { insecure -> session.loadUri(insecure.ifBlank { target }) }
                                .onFailure { CrashLog.note("https-only", it.toString()) }
                        }
                    }
                    return GeckoResult.deny()
                }
                // Mail, phone numbers, app links: their apps open them, and only
                // when you tapped something (a page cannot send you off by itself).
                val scheme = android.net.Uri.parse(request.uri).scheme?.lowercase()
                if (scheme != null && scheme !in WEB_SCHEMES) {
                    if (request.hasUserGesture || request.isDirectNavigation) openExternal(session, request.uri)
                    return GeckoResult.deny()
                }
                return null
            }

            override fun onNewSession(session: GeckoSession, uri: String): GeckoResult<GeckoSession>? {
                openFromPage(session, uri)
                return null
            }

            // Still's own error page, in the theme and language you use.
            override fun onLoadError(session: GeckoSession, uri: String?, error: org.mozilla.geckoview.WebRequestError): GeckoResult<String>? {
                if (error.code == org.mozilla.geckoview.WebRequestError.ERROR_HTTPS_ONLY) slot.httpsBlocked = uri
                val kind = errorKind(error) ?: return null
                return GeckoResult.fromValue(errorPage(kind, uri.orEmpty()))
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

            override fun onFullScreen(session: GeckoSession, fullScreen: Boolean) {
                if (slot.index == current) listener?.onFullScreen(fullScreen, wideMedia)
            }

            override fun onContextMenu(session: GeckoSession, screenX: Int, screenY: Int, element: GeckoSession.ContentDelegate.ContextElement) {
                if (slot.index == current) listener?.onContextMenu(slot, element)
            }

            // A file the page hands over (a PDF, a ZIP): it goes to Downloads.
            override fun onExternalResponse(session: GeckoSession, response: org.mozilla.geckoview.WebResponse) {
                app.downloads.save(response)
            }

            // The page closed itself (a sign-in window that is done): its slot opens up again.
            override fun onCloseRequest(session: GeckoSession) {
                if (slot.session !== session) return
                val back = all.firstOrNull { it.index != slot.index && !it.empty }?.index
                clear(slot.index)
                back?.let { select(it) }
            }
        }

        // A video going full screen says how it is shaped, so a wide one turns the phone sideways.
        session.mediaSessionDelegate = object : org.mozilla.geckoview.MediaSession.Delegate {
            override fun onFullscreen(session: GeckoSession, mediaSession: org.mozilla.geckoview.MediaSession, enabled: Boolean, meta: org.mozilla.geckoview.MediaSession.ElementMetadata?) {
                wideMedia = enabled && meta != null && meta.width > meta.height
                if (slot.index == current) listener?.onFullScreen(enabled, wideMedia)
            }
        }
        session.permissionDelegate = permissions

        session.progressDelegate = object : GeckoSession.ProgressDelegate {
            override fun onPageStart(session: GeckoSession, url: String) {
                if (slot.index == current) prompts.leftPage()
                slot.reading = 0f
                slot.ownFooter = false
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

        // The compositor's own word on where the page is, with every frame it draws.
        session.setCompositorScrollDelegate(object : GeckoSession.CompositorScrollDelegate {
            override fun onScrollChanged(session: GeckoSession, update: GeckoSession.ScrollPositionUpdate) {
                slot.scrolled(update.scrollY * update.zoom)
            }
        })

        session.scrollDelegate = object : GeckoSession.ScrollDelegate {
            private var lastY = 0
            override fun onScrollChanged(session: GeckoSession, scrollX: Int, scrollY: Int) {
                val dy = scrollY - lastY
                lastY = scrollY
                if (slot.index == current) {
                    // A page scrolling, or a fling coasting on: keep the full frame rate.
                    Smooth.moving()
                    listener?.onScroll(slot, dy)
                }
            }
        }

        session.promptDelegate = prompts

        session.open(app.runtime)

        // What the page reports: how far down it has been read (assets/still-ext/page.js), its
        // ends and its top (ends.js). Only once the session is open: before that it is not heard.
        app.cookies.withExtension { extension ->
            if (!session.isOpen) return@withExtension
            session.webExtensionController.setMessageDelegate(extension, object : org.mozilla.geckoview.WebExtension.MessageDelegate {
                override fun onMessage(nativeApp: String, message: Any, sender: org.mozilla.geckoview.WebExtension.MessageSender): GeckoResult<Any>? {
                    val json = message as? org.json.JSONObject ?: return null
                    if (json.optString("type") == "read") {
                        slot.reading = json.optDouble("p", 0.0).toFloat().coerceIn(0f, 1f)
                        return null
                    }
                    if (json.optString("type") == "ends") {
                        slot.ends = (if (json.optBoolean("top")) 1 else 0) or (if (json.optBoolean("bottom")) 2 else 0)
                        return null
                    }
                    if (json.optString("type") == "top") {
                        slot.top(json.optBoolean("under"), json.optBoolean("head"), json.optDouble("y", 0.0), json.optBoolean("settled"), json.optBoolean("fresh"), json.optBoolean("leaves"))
                        return null
                    }
                    if (json.optString("type") == "footer") {
                        slot.ownFooter = json.optBoolean("on")
                        return null
                    }
                    if (json.optString("type") == "haptic") {
                        listener?.onHaptic(json.optString("kind"))
                        return null
                    }
                    // Still Search's page in this slot. Only that page: Still's scripts run inside
                    // every site, and a site that broke into its process could speak as them.
                    return StillSearch.answer(app, json, sender)
                }
            }, "still")
        }
        session.setActive(slot.index == current)
        return session
    }

    /** Whether the media now full screen is wider than tall (set by the media session). */
    private var wideMedia = false

    private fun openExternal(session: GeckoSession, uri: String) {
        val intent = runCatching {
            if (uri.startsWith("intent:")) android.content.Intent.parseUri(uri, android.content.Intent.URI_INTENT_SCHEME)
            else android.content.Intent(android.content.Intent.ACTION_VIEW, android.net.Uri.parse(uri))
        }.getOrNull() ?: return
        // Only what a link may open: no named components, never Still itself.
        // Nothing a page may reach inside Still or in files: not pairing, not a content address.
        if (intent.data?.scheme?.lowercase() in PRIVATE_SCHEMES) return
        intent.addCategory(android.content.Intent.CATEGORY_BROWSABLE)
        intent.component = null
        intent.selector = null
        intent.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
        val fallback = intent.getStringExtra("browser_fallback_url")?.takeIf { it.startsWith("https://") || it.startsWith("http://") }
        val opened = intent.`package` != app.packageName && runCatching { app.startActivity(intent) }.isSuccess
        when {
            opened -> Unit
            fallback != null -> session.load(GeckoSession.Loader().uri(fallback).referrer(session))
            intent.`package` != null && intent.`package` != app.packageName ->
                runCatching { app.startActivity(android.content.Intent(android.content.Intent.ACTION_VIEW, android.net.Uri.parse("market://details?id=${intent.`package`}")).addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)) }
                    .onFailure { android.widget.Toast.makeText(app, R.string.no_app_for_link, android.widget.Toast.LENGTH_SHORT).show() }
            else -> android.widget.Toast.makeText(app, R.string.no_app_for_link, android.widget.Toast.LENGTH_SHORT).show()
        }
    }

    private fun errorKind(error: org.mozilla.geckoview.WebRequestError): String? = when {
        error.code == org.mozilla.geckoview.WebRequestError.ERROR_UNKNOWN_PROTOCOL -> null
        // HTTPS only: the site has no secure version; the notice offers to continue.
        error.code == org.mozilla.geckoview.WebRequestError.ERROR_HTTPS_ONLY -> "https"
        error.code == org.mozilla.geckoview.WebRequestError.ERROR_OFFLINE -> "offline"
        error.code == org.mozilla.geckoview.WebRequestError.ERROR_UNKNOWN_HOST -> if (online()) "notfound" else "offline"
        error.code == org.mozilla.geckoview.WebRequestError.ERROR_CONTENT_CRASHED -> "crashed"
        error.category == org.mozilla.geckoview.WebRequestError.ERROR_CATEGORY_SECURITY -> "security"
        error.category == org.mozilla.geckoview.WebRequestError.ERROR_CATEGORY_SAFEBROWSING -> "blocked"
        error.category == org.mozilla.geckoview.WebRequestError.ERROR_CATEGORY_NETWORK ||
            error.category == org.mozilla.geckoview.WebRequestError.ERROR_CATEGORY_PROXY -> if (online()) "noanswer" else "offline"
        else -> "other"
    }

    private fun online(): Boolean {
        val connectivity = app.getSystemService(android.net.ConnectivityManager::class.java)
        val caps = connectivity.getNetworkCapabilities(connectivity.activeNetwork) ?: return false
        return caps.hasCapability(android.net.NetworkCapabilities.NET_CAPABILITY_INTERNET)
    }

    private fun errorPage(kind: String, uri: String): String {
        val night = (app.resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK) == android.content.res.Configuration.UI_MODE_NIGHT_YES
        val look = stillTheme(app.store.theme, night).let { if (it.name == "oled") "oled" else if (it.dark) "dark" else "light" }
        val query = "k=$kind&u=${android.net.Uri.encode(uri)}&t=$look&l=${java.util.Locale.getDefault().language}"
        return "resource://android/assets/still-pages/error.html?$query"
    }

    private val continuing = kotlinx.coroutines.MainScope()

    private fun sameSite(a: String, b: String): Boolean {
        val one = android.net.Uri.parse(a)
        val two = android.net.Uri.parse(b)
        return one.host != null && one.host.equals(two.host, ignoreCase = true) && one.path.orEmpty() == two.path.orEmpty()
    }

    private companion object {
        const val CONTINUE_HTTP = "still-http:"
        val PRIVATE_SCHEMES = setOf("still-pair", "content", "file", "android.resource", "package")
        val WEB_SCHEMES = setOf("http", "https", "about", "data", "blob", "file", "resource", "javascript", "moz-extension", "view-source", "still-pair")
    }
}

/** A page's address reduced to what makes it that page, for "already open". */
internal fun pageKey(url: String): String? {
    val uri = runCatching { android.net.Uri.parse(url.trim()) }.getOrNull() ?: return null
    val scheme = uri.scheme?.lowercase() ?: return null
    if (scheme != "http" && scheme != "https") return null
    val host = uri.host?.lowercase()?.removePrefix("www.") ?: return null
    val port = if (uri.port == -1 || uri.port == 80 || uri.port == 443) "" else ":${uri.port}"
    val path = uri.encodedPath.orEmpty().trimEnd('/')
    val query = uri.encodedQuery?.let { "?$it" }.orEmpty()
    return host + port + path + query
}

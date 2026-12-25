package app.still.browser.ui

import app.still.kit.*
import app.still.browser.web.StillSearch
import app.still.kit.clickable as stillClickable

import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.ui.unit.sp
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.ImeAction
import androidx.activity.compose.BackHandler
import androidx.compose.animation.animateColorAsState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.platform.LocalView
import androidx.core.view.WindowCompat
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.coroutines.resume
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.animation.core.LinearEasing
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.layout.mandatorySystemGestures
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsTopHeight
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInWindow
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.unit.Velocity
import androidx.compose.foundation.Image
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import kotlin.math.abs
import kotlin.math.sign
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.layout.layout
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import app.still.browser.BuildConfig
import app.still.browser.R
import app.still.browser.StillApp
import app.still.browser.web.Protection
import app.still.browser.web.Slot
import app.still.browser.web.Slots
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.mozilla.geckoview.GeckoSession
import org.mozilla.geckoview.GeckoView

/** [type]: opened to go somewhere (a tap on the slot), so the field takes the keyboard. Pulled up by hand it opens on the lists. */
private data class SheetFor(val slot: Int, val tab: Int, val type: Boolean = true, val updatesJump: Int = 0)

/** A full-size picture of one slot's page, taken just now. */
private class Picture(val slot: Int, val image: ImageBitmap)

// The page strip moves like desktop's: critically damped, so it keeps the
// finger's momentum but lands exactly on the page, never past it.
private val stripSpring = StillSpring(22f, 1f)
// At an edge the page stretches instead of sliding, and springs back.
private val stretchSpring = StillSpring(17f, 1f)
/** How far a page pulled past its end stretches at most (a share of its height). */
private const val PULL_MAX = 0.12f
private val pullSpring = StillTokens.ringSpring
private const val STRETCH_MAX = 0.075f
/** How far a page at its top is pulled down until letting go loads it again. */
private val REFRESH_AT = 84.dp
/** Sideways or up? A thumb going up bends to the side, so up gets the benefit of the doubt. */
private fun sideways(by: Offset) = abs(by.x) > abs(by.y) * if (by.y < 0f) 1.25f else 1f

@Composable
fun BrowserScreen(app: StillApp, pairRequest: PairLink?, pairOpen: Boolean, onPairOpen: (Boolean) -> Unit, onPairHandled: () -> Unit, starting: Boolean = false) {
    val t = LocalStill.current
    val slots = app.slots
    val scope = rememberCoroutineScope()
    var sheet by remember { mutableStateOf<SheetFor?>(null) }
    var updatesJumpSeq by remember { mutableIntStateOf(0) }
    var barHeight by remember { mutableIntStateOf(0) }
    val current = slots.currentSlot
    val density = LocalDensity.current
    val hapticView = LocalView.current

    // The bar is shown (0) or gone (1) while you read down a page, so the
    // page has the whole screen. It comes back when it is needed: arriving
    // on a slot, an open place, a tap on the status bar, or a short swipe up
    // from just above the bottom edge.
    val compact = remember { Animatable(0f) }
    // Under the startup mark the bar waits, then rises in once it lifts.
    val enter = remember { Animatable(if (starting) 0f else 1f) }
    var pageWidth by remember { mutableIntStateOf(1) }
    // The sheet: 0 open, 1 put away. Pulling the bar up carries it with the finger.
    val rise = remember { Animatable(1f) }
    val hand = remember { SheetHand() }
    // The sheet's height, measured once it is drawn; until then 90% of the
    // screen, so the very first pull already follows the thumb one to one.
    val screenPx = androidx.compose.ui.platform.LocalContext.current.resources.displayMetrics.heightPixels
    var sheetPx by remember { mutableIntStateOf((screenPx * 0.9f).toInt().coerceAtLeast(1)) }

    // ---- The page strip. Gecko draws the live page on its own surface, which
    // cannot move, so while pages slide the strip shows pictures of them: the
    // one you leave (taken as your finger lands) and the one you go to (as it
    // last looked). When the strip lands, the live page takes over beneath.
    val strip = remember { Strip() }
    val pagePull = remember { PagePull() }
    var picture by remember { mutableStateOf<Picture?>(null) }
    var geckoView by remember { mutableStateOf<GeckoView?>(null) }
    var scrollTick by remember { mutableIntStateOf(0) }
    // When the page last moved (uptime ms), for the clock's colour.
    val movedAt = remember { longArrayOf(0L) }
    // A video fills the screen.
    var fullScreen by remember { mutableStateOf(false) }
    var fullWide by remember { mutableStateOf(false) }
    // What lies over the page: Peek, the long-press menu, the slot chooser, find, notices.
    val over = remember { Over() }
    // The layout (contracts/layouts.json, phone): Still's own, or Base (a pack) with the
    // address bar, tabs and a menu; where the address sits, what is beside it.
    val layout = phoneLayout()
    val base = layout.base
    // Still's slot bar floats at the top instead of the bottom.
    val barTop = !base && layout.addressTop
    // The status bar's height, and how far this page may go up behind it: nothing in Base
    // with its bar at the top, which stands between the two.
    val statusTop = WindowInsets.statusBars.getTop(density)
    val pageInset = if (current.under && !fullScreen && !(base && layout.addressTop)) statusTop else 0
    TellClock(app, if (base && layout.addressTop) 0 else statusTop, fullScreen)
    // What each swipe does (contracts/gestures.json, phone): yours, a pack's, or Still's.
    val gesture = gestures()
    // Still's own sideways slide and pull follow the thumb; another action acts when let go.
    val slideFollows = gesture("bar.swipeLeft") == "nextTab" && gesture("bar.swipeRight") == "previousTab"
    val pullFollows = gesture("bar.swipeUp") == "sheet" && !barTop
    // Base's tab strip, menu and the address typed in place.
    val inBase = remember { BaseState() }

    fun pictureOf(index: Int): ImageBitmap? = picture?.takeIf { it.slot == index }?.image ?: slots.all[index].shot

    // When the picture was taken, so a page that has not moved is not taken again.
    val taken = remember { Taken() }

    /** A picture of the current page taken since it last moved, if there is one. */
    fun freshPicture(): ImageBitmap? = picture?.takeIf {
        it.slot == slots.current && taken.tick == scrollTick && !slots.currentSlot.loading && !taken.loading &&
            android.os.SystemClock.uptimeMillis() - taken.at < 4000
    }?.image

    /** Takes a picture of the live page: kept full size for the strip, and on disk for later. */
    suspend fun capture(again: Boolean = false): ImageBitmap? {
        if (!again) freshPicture()?.let { return it }
        val view = geckoView ?: return null
        val slot = slots.currentSlot
        if (slot.empty || view.session !== slot.session) return null
        val tick = scrollTick
        val loading = slot.loading
        if (view.width <= 0 || view.height <= 0) return null
        val bitmap = withTimeoutOrNull(160) {
            copyPage(view, null, android.graphics.Bitmap.createBitmap(view.width, view.height, android.graphics.Bitmap.Config.ARGB_8888))
                ?: suspendCancellableCoroutine<android.graphics.Bitmap?> { done ->
                    runCatching { view.capturePixels().accept({ done.resume(it) }, { done.resume(null) }) }
                        .onFailure { done.resume(null) }
                }
        } ?: return null
        // Sent to the GPU now, so the first frame that shows it is not blank.
        bitmap.prepareToDraw()
        val image = bitmap.asImageBitmap()
        picture = Picture(slot.index, image)
        taken.tick = tick
        taken.loading = loading
        taken.at = android.os.SystemClock.uptimeMillis()
        // The same full-size picture is the slot's, so when the strip lands
        // on this page later it matches the live page to the pixel.
        slot.shot = image
        scope.launch {
            val raised = slot.raise.toInt()
            val atTop = slot.scrollY <= 1f
            val (edge, light) = withContext(Dispatchers.Default) { topEdge(bitmap, plain = !atTop) to (if (raised > 0) lightOf(bitmap, raised) else null) }
            if (slot.session != null) {
                // Up behind the clock, or down again for a header that comes and goes, the picture's
                // edge is some place in the page: its top keeps its colour.
                val tint = if ((raised > 0 || slot.under && !atTop) && slot.tint != null) slot.tint else edge
                slot.tint = tint
                // At rest part of the way up, its header gone: what is left above it is the page's colour.
                slot.rest = edge.takeIf { slot.leaves && !slot.head && !atTop && view.translationY > 0.5f }
                if (light != null) slot.bright = brightness(light, slot.bright)
                // Kept on disk too, so the strip has every page's picture after a restart.
                keepShot(app, slot.index, bitmap, tint)
            }
        }
        return image
    }

    fun showBar(show: Boolean) = scope.launch {
        val target = if (show) 0f else 1f
        if (compact.targetValue != target) compact.animateTo(target, tween(if (show) StillTokens.barEntranceMs + 90 else StillTokens.barEntranceMs - 110, easing = if (show) LinearEasing else StillTokens.ease))
    }

    /** Puts [next] up; one still going down turns round where it is. */
    fun raiseSheet(next: SheetFor) {
        hand.holds = false
        val going = hand.going && sheet != null
        hand.going = false
        sheet = next
        if (going) scope.launch { rise.animateTo(0f, tween(StillTokens.sheetEnterMs, easing = StillTokens.easeDrawer)) }
    }
    fun openSheet(slot: Int, tab: Int = 0) = raiseSheet(SheetFor(slot, tab))
    fun openUpdates() {
        over.pressed = null; over.peek = null; over.protecting = null; over.noRoom = null; over.finding = null; over.search = false
        hand.holds = false
        hand.going = false
        val wasOpen = sheet != null
        sheet = SheetFor(slots.current, 2, type = false, updatesJump = ++updatesJumpSeq)
        if (wasOpen && rise.value > 0f) {
            scope.launch { rise.animateTo(0f, tween(StillTokens.sheetEnterMs, easing = StillTokens.easeDrawer)) }
        }
    }
    /** The sheet as a pull opens it, on [tab] (0 bookmarks, 1 history, 2 settings). */
    fun openTab(tab: Int) { over.pressed = null; over.peek = null; raiseSheet(SheetFor(slots.current, tab, type = false)) }
    fun closeSheet(velocity: Float = 0f) = scope.launch {
        hand.going = true
        rise.animateTo(1f, if (velocity > 0f) StillTokens.dropSpring.spec() else tween(220, easing = StillTokens.easeOut), initialVelocity = velocity)
        sheet = null
        hand.holds = false
        hand.going = false
    }

    /**
     * The sheet pulled up by hand, from the bar or straight from the bottom
     * edge while the bar is gone: it comes up under the finger ([up] px
     * risen so far), resisting past the top. One on its way out is caught where it is.
     */
    fun pullSheet(up: Float) {
        if (up > 0f && (sheet == null || hand.going)) {
            hand.from = if (sheet == null) 1f else rise.value.coerceIn(0f, 1f)
            hand.at = hand.from
            hand.holds = true
            hand.going = false
            sheet = SheetFor(slots.current, 0, type = false)
        }
        if (sheet != null && hand.holds && !hand.going) {
            val r = hand.from - up / sheetPx
            hand.at = r.coerceIn(0f, 1f)
            scope.launch { rise.snapTo(if (r >= 0f) r.coerceAtMost(1f) else r * 0.12f) }
        }
    }

    /**
     * Letting go of a pulled sheet: a flick up opens it, and so does a pull that would carry it
     * a seventh of the way, about a thumb's length. Only pushing it back down lets it go.
     * What counts is where the thumb took it, not where it is drawn: the first one after a
     * start is still being built when the thumb is already gone.
     */
    fun releaseSheet(velocityY: Float) {
        if (sheet == null || !hand.holds || hand.going) return
        // Sheet heights per second, + toward putting it away.
        val v = velocityY / sheetPx
        val open = v < -0.5f || (v < 0.7f && 1f - hand.at - v * 0.16f > 0.14f)
        if (open) {
            Tactile.play(hapticView, Tap.Arm)
            scope.launch {
                rise.animateTo(0f, StillTokens.dropSpring.spec(), initialVelocity = v)
                hand.holds = false
            }
        } else closeSheet(v.coerceAtLeast(0.1f))
    }

    /** The slot beside this one in direction [dir] (+1 right, -1 left), open place or page. */
    fun neighbour(dir: Int): Int? {
        // Only the places the row shows: the pages and the one open place.
        var i = slots.current + dir
        while (i in 0..4) { if (slots.shows(slots.all[i])) return i; i += dir }
        return null
    }

    fun endStrip() {
        strip.on = false
        strip.to = null
        scope.launch { strip.x.snapTo(0f); strip.stretch.snapTo(0f); strip.veil.snapTo(1f) }
    }

    /** One strip motion at a time: a new swipe or tap ends the last one where it was going. */
    fun runStrip(block: suspend kotlinx.coroutines.CoroutineScope.() -> Unit) {
        strip.job?.cancel()
        strip.job = scope.launch(block = block)
    }
    fun settleStrip() {
        if (strip.job?.isActive != true) return
        strip.job?.cancel()
        strip.job = null
        endStrip()
    }

    /** The strip glides on to [target] (from wherever it is), which becomes the slot you are on. */
    suspend fun land(target: Int, velocity: Float) {
        slots.select(target)
        strip.x.animateTo(1f, stripSpring.spec(), initialVelocity = velocity)
        // The live page has had the whole glide to paint; the picture fades off it.
        if (!slots.all[target].empty) delay(60)
        strip.veil.animateTo(0f, tween(110, easing = StillTokens.easeOut))
        endStrip()
    }

    /** A tap on another slot: its page arrives from that side, as on desktop. */
    fun slideTo(target: Int) {
        if (target == slots.current) return
        settleStrip()
        runStrip {
            val from = slots.current
            // A picture from the finger going down is already here; else a short wait.
            freshPicture() ?: withTimeoutOrNull(90) { capture() }
            strip.from = from
            strip.to = target
            strip.x.snapTo(0f)
            strip.stretch.snapTo(0f)
            strip.veil.snapTo(1f)
            strip.on = true
            // From rest it starts already moving, so the slide answers at once.
            land(target, minOf(7f, stripSpring.omega * 0.45f))
        }
    }

    // A sideways slide between pages, the same whether it starts on the bar
    // or at the bottom edge while the bar is gone: the pages ride with the
    // thumb, and letting go lands on the next one or springs back.
    fun slideStart() {
        strip.from = slots.current
        strip.to = null
        scope.launch { strip.x.snapTo(0f); strip.stretch.snapTo(0f); strip.veil.snapTo(1f) }
        strip.on = true
    }
    /** The thumb is [dx] px from where the slide began. */
    fun slideMove(dx: Float) {
        val width = pageWidth.toFloat()
        val dir = if (dx < 0) 1 else -1
        val target = neighbour(dir)
        if (target != strip.to) strip.to = target
        scope.launch {
            if (target != null) {
                strip.x.snapTo((-dx * dir / width).coerceIn(0f, 1f))
                strip.stretch.snapTo(0f)
            } else {
                // No slot that way: the page stretches, harder the further you push.
                val d = abs(dx) / width
                strip.x.snapTo(0f)
                strip.stretch.snapTo(dir * STRETCH_MAX * d / (d + 0.35f))
            }
        }
    }
    /** Let go [dx] px from the start, moving at [vx] px/s. */
    fun slideEnd(dx: Float, vx: Float) {
        val width = pageWidth.toFloat()
        val target = strip.to
        val dir = if (dx < 0) 1 else -1
        // Toward the next page, in pages per second.
        val v = -vx * dir / width
        val newSlot = target != null && slots.all[target].empty
        val reach = if (newSlot) 0.38f else 0.28f
        val go = target != null && (strip.x.value > reach || (v > 0.75f && strip.x.value > 0.04f))
        runStrip {
            if (go && target != null) {
                Tactile.play(hapticView, Tap.Segment)
                if (newSlot) showBar(true)
                land(target, v.coerceAtLeast(0f))
            } else {
                launch { strip.stretch.animateTo(0f, stretchSpring.spec()) }
                strip.x.animateTo(0f, stripSpring.spec(), initialVelocity = v.coerceAtMost(0f))
                if (strip.stretch.isRunning) delay(120)
                endStrip()
            }
        }
    }

    /**
     * Closes a slot, with Undo. Closing the one you are on slides to the
     * nearest page beside it, as desktop does; with none, the slot stays open
     * as a new one.
     */
    fun closeSlot(index: Int) {
        val slot = slots.all[index]
        val url = slot.url
        val next = if (index != slots.current) null
            else (1..4).flatMap { listOf(index + it, index - it) }.firstOrNull { it in 0..4 && !slots.all[it].empty }
        // The bar draws the slot away at once, while the page slides away;
        // the pages after it close up and the open place stays at the end.
        slot.closing = true
        if (next != null) slideTo(next)
        val sliding = strip.job
        scope.launch {
            if (next != null) sliding?.join()
            // Undo came first, or you slid back to it: it keeps its page.
            if (!slot.closing) return@launch
            if (next != null && slots.currentSlot === slot) { slot.closing = false; return@launch }
            slots.clear(slot.index)
            // Once the bar has drawn it away, it goes to the end of the row.
            delay(StillTokens.barEntranceMs.toLong())
            slots.retire(slot)
        }
        if (url.isNotBlank()) over.notice = Notice(app.getString(R.string.slot_closed), app.getString(R.string.undo)) {
            when {
                // Still on its way out: it comes back where it was.
                slot.closing -> if (slot.empty) slots.open(slot.index, url) else slot.closing = false
                // Gone to the end: the page opens in the open place and moves back to where it was.
                else -> slots.firstEmpty()?.let { free ->
                    slots.open(free, url)
                    slots.move(free, minOf(index, free))
                }
            }
        }
    }

    val barTopNow by androidx.compose.runtime.rememberUpdatedState(barTop)
    DisposableEffect(slots) {
        slots.listener = object : Slots.Listener {
            override fun onScroll(slot: Slot, dy: Int) {
                // Reading down puts the bar away; scrolling back up leaves the page whole.
                // At the top it comes back with a scroll up, as the page's own top is near.
                if (dy > 14) showBar(false)
                else if (barTopNow && dy < -24 && compact.targetValue != 0f) showBar(true)
                movedAt[0] = android.os.SystemClock.uptimeMillis()
                scrollTick++
            }
            override fun onNewSlot(index: Int) { showBar(true) }
            override fun onFullScreen(full: Boolean, wide: Boolean) { fullScreen = full; fullWide = wide }
            override fun onContextMenu(slot: Slot, element: GeckoSession.ContentDelegate.ContextElement) {
                if (sheet != null || over.peek != null) return
                Tactile.play(hapticView, Tap.Long)
                over.pressed = element
            }
            override fun onNoRoom(url: String) { over.noRoom = url }
            // Already open: the row shows the light gliding to that slot.
            override fun onAlreadyOpen(index: Int) { Tactile.play(hapticView, Tap.Segment); showBar(true) }
            override fun onHaptic(kind: String) {
                when (kind) {
                    "arm" -> Tactile.play(hapticView, Tap.Arm)
                    "disarm" -> Tactile.play(hapticView, Tap.Disarm)
                    "segment" -> Tactile.play(hapticView, Tap.Segment)
                }
            }
        }
        slots.waitingForRoom?.let { over.noRoom = it; slots.waitingForRoom = null }
        onDispose { slots.listener = null }
    }
    // On a page with its own bottom tab bar (YouTube), Still's bar shows for
    // a moment, then goes, so two bars never stack.
    LaunchedEffect(slots.current, current.ownFooter) {
        if (current.ownFooter && sheet == null) { delay(900); showBar(false) }
    }
    // The bottom edge belongs to the bar, even while it is gone: a thumb
    // there brings it up, the slots rising one after another outward from
    // where the thumb is. Sliding along the edge slides the pages, exactly as
    // swiping the bar does; a plain tap still reaches the page too. Let go
    // and the bar goes again a moment later.
    val navBottom = WindowInsets.navigationBars.getBottom(density)
    // The system's own strip at the very bottom (the home bar and its
    // gestures). A swipe there is Android's, going home or to other apps,
    // never Still's: the bar does not stir for it.
    val homeBar = maxOf(navBottom, WindowInsets.mandatorySystemGestures.getBottom(density))
    val reach = remember { BarReach() }
    val feel = rememberFeel()
    var hideJob by remember { mutableStateOf<kotlinx.coroutines.Job?>(null) }
    fun hideSoon(ms: Long) {
        hideJob?.cancel()
        hideJob = scope.launch {
            delay(ms)
            // The open place too: Still Search stands alone, like any page.
            if (sheet == null && !fullScreen) showBar(false)
        }
    }
    /** The open place at [index] lifts its search, sliding there first when it is not this one. */
    fun openPlace(index: Int) {
        if (index == slots.current) over.search = true
        else {
            slideTo(index)
            val sliding = strip.job
            scope.launch {
                withTimeoutOrNull(OVERLAP_MS) { sliding?.join() }
                if (slots.current == index) over.search = true
            }
        }
    }
    /** Base: the address typed in place, the words already there chosen. */
    fun editBase() {
        inBase.tabs = false
        inBase.menu = false
        val shown = if (current.empty) "" else StillSearch.utilityName(app, current.url) ?: StillSearch.queryOf(current.url) ?: current.url
        inBase.field = TextFieldValue(shown, androidx.compose.ui.text.TextRange(0, shown.length))
        inBase.typed = false
        inBase.editing = true
    }
    /**
     * What a gesture or a button does, by its name in contracts/gestures.json and layouts.json.
     * False when it could do nothing here (no slot that way, no page to go back to).
     */
    fun act(action: String?): Boolean {
        // The place shown now: a gesture may still hold this from the page before.
        val current = slots.currentSlot
        val session = current.session
        when (action) {
            null -> return false
            "nextTab", "previousTab" -> { val to = neighbour(if (action == "nextTab") 1 else -1) ?: return false; slideTo(to) }
            "back" -> { if (!current.canGoBack || session == null) return false; session.goBack() }
            "forward" -> { if (!current.canGoForward || session == null) return false; session.goForward() }
            "reload" -> { session?.reload() ?: return false }
            "showTabs" -> if (base) { inBase.editing = false; inBase.tabs = true } else { hideJob?.cancel(); showBar(true); hideSoon(2400) }
            "newTab" -> openPlace(slots.firstEmpty() ?: return false)
            "editAddress" -> when {
                base -> editBase()
                current.empty -> over.search = true
                else -> openSheet(slots.current)
            }
            "sheet", "bookmarks" -> openTab(0)
            "history" -> openTab(1)
            "settings" -> openTab(2)
            else -> return false
        }
        return true
    }
    /** A swipe let go: the action for its trigger, with a firm tap when it did something. */
    fun swiped(trigger: String) {
        if (act(gesture(trigger))) Tactile.play(hapticView, Tap.Segment) else Tactile.play(hapticView, Tap.Disarm)
    }
    LoadAgain(pagePull, slots)
    LaunchedEffect(slots.current) {
        reach.origin = null
        showBar(true)
        hideSoon(2400)
        // Find and the menu belong to the page you were on.
        over.finding = null
        over.pressed = null
    }
    // Pictures of the pages from last time, for the strip and the status bar.
    LaunchedEffect(Unit) {
        slots.all.filter { !it.empty && it.shot == null }.forEach { slot ->
            val (image, tint) = withContext(Dispatchers.IO) { loadShot(app, slot.index) } ?: return@forEach
            if (!slot.empty && slot.shot == null) { slot.shot = image; if (slot.tint == null) slot.tint = tint }
        }
    }
    LaunchedEffect(starting) { if (!starting) enter.animateTo(1f, tween(StillTokens.barEntranceMs, easing = StillTokens.ease)) }
    // Keep a picture of the page as it settles: after it loads, after you
    // scroll, after you arrive on it, after a sheet over it closes. It also gives the status bar its colour.
    LaunchedEffect(slots.current, current.session, current.loading, current.title, scrollTick, geckoView, sheet == null) {
        if (current.empty) return@LaunchedEffect
        delay(if (current.loading) 1200 else 380)
        if (!strip.on && sheet == null) capture()
        // Pages keep drawing after they load (a site's own header, a player
        // replacing the page, dark styles): look once more when it has settled.
        if (current.loading) return@LaunchedEffect
        delay(1400)
        if (!strip.on && sheet == null) capture(again = true)
    }

    // The clock and icons stay readable over the page passing behind them: while it
    // moves, what lies there is looked at a few times a second, tiny, on the GPU.
    LaunchedEffect(slots.current, current.session, geckoView, current.under) {
        val view = geckoView ?: return@LaunchedEffect
        val slot = current
        if (slot.empty || !slot.under) return@LaunchedEffect
        val small = android.graphics.Bitmap.createBitmap(48, 8, android.graphics.Bitmap.Config.ARGB_8888)
        while (isActive) {
            // Wait for the page to move.
            androidx.compose.runtime.snapshotFlow { scrollTick to (slot.raise > statusTop / 2) }.drop(1).first()
            do {
                if (sheet == null && !strip.on && view.session === slot.session && slot.raise >= 1f) {
                    liveLight(view, slot.raise.toInt(), small)?.let { slot.bright = brightness(it, slot.bright) }
                }
                delay(90)
            } while (isActive && android.os.SystemClock.uptimeMillis() - movedAt[0] < 450)
        }
    }

    // Sync: on start, when coming back to the app, a few seconds after you
    // save a bookmark or password, and every ten minutes while open.
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(lifecycle) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME && app.sync.paired) scope.launch { app.sync.sync() }
        }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer) }
    }
    LaunchedEffect(app.store.syncDirty) {
        if (app.store.syncDirty > 0 && app.sync.paired) {
            delay(4000)
            app.sync.sync()
        }
    }
    // A newer app on the computer: say so once, and tapping it goes straight to Updates in Settings.
    val updateReady = app.updater.available?.versionCode
    val updateText = stringResource(R.string.update_toast)
    val openText = stringResource(R.string.open)
    val context = androidx.compose.ui.platform.LocalContext.current
    // The very first update needs one tap on Android's confirmation; if Still
    // is closed then, a notification asks for it, so ask once if it may.
    val notifications = androidx.activity.compose.rememberLauncherForActivityResult(
        androidx.activity.result.contract.ActivityResultContracts.RequestPermission()) { }
    LaunchedEffect(updateReady) {
        if (updateReady == null) return@LaunchedEffect
        over.notice = Notice(updateText, openText, action = { openUpdates() }, onTap = { openUpdates() })
        val prefs = context.getSharedPreferences("still", android.content.Context.MODE_PRIVATE)
        if (android.os.Build.VERSION.SDK_INT >= 33 && !prefs.getBoolean("askedNotifications", false) &&
            context.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            prefs.edit().putBoolean("askedNotifications", true).apply()
            notifications.launch(android.Manifest.permission.POST_NOTIFICATIONS)
        }
    }
    // Just updated: What's new, once (the toast only when the notes cannot be had).
    val updatedText = stringResource(R.string.updated_to, BuildConfig.VERSION_NAME)
    LaunchedEffect(Unit) {
        val prefs = context.getSharedPreferences("still", android.content.Context.MODE_PRIVATE)
        val last = prefs.getInt("lastVersion", 0)
        prefs.edit().putInt("lastVersion", BuildConfig.VERSION_CODE).apply()
        if (last != 0 && last < BuildConfig.VERSION_CODE) {
            delay(1400)
            val notes = app.updater.notes()
            if (notes != null && app.updater.showing == null) app.updater.showing = notes else over.notice = Notice(updatedText)
        }
    }
    LaunchedEffect(Unit) {
        while (isActive) {
            delay(10 * 60 * 1000L)
            if (app.sync.paired) app.sync.sync()
        }
    }

    // The status bar wears the colour of the page's top edge (as Safari does),
    // so the page reads as reaching the top of the screen.
    // Every stop of the edge is carried, so a glow or gradient across the top
    // continues behind the status bar instead of meeting a flat band.
    // In Base the bar sits between the status bar and the page: the status bar wears the bar.
    val edgeWanted = (current.rest ?: current.tint)?.takeIf { !base && sheet == null && !current.empty && it.size == EDGE_STOPS }
    val tintSpec: androidx.compose.animation.core.AnimationSpec<Color> = tween(280, easing = StillTokens.easeOut)
    val tints = List(EDGE_STOPS) { i ->
        val wanted = edgeWanted?.let { Color(it[i]) } ?: t.canvas
        animateColorAsState(wanted, tintSpec, label = "tint$i").value
    }
    val tintBrush = Brush.horizontalGradient(tints)
    // Scrolled, the page itself goes up behind the clock (ui/PageView.kt).
    val covered by remember(current, statusTop) { androidx.compose.runtime.derivedStateOf { current.raise > statusTop / 2 } }
    // Android's clock and icons read on what really lies under them: the page's top edge, the
    // canvas in Base and under a sheet (the kit's SystemBars, with a sheet's scrim of its own).
    val under = Color(tints.map { it.red }.average().toFloat(), tints.map { it.green }.average().toFloat(), tints.map { it.blue }.average().toFloat())
    SystemBars(top = current.bright?.takeIf { covered && sheet == null && !current.empty }?.let { if (it) Color.White else Color.Black } ?: under)

    VideoBars(fullScreen, fullWide)

    BackHandler(enabled = fullScreen) { current.session?.exitFullScreen() }
    BackHandler(enabled = sheet == null && !pairOpen && !fullScreen && current.canGoBack) { current.session?.goBack() }
    // Back puts the Base layout's tab strip or menu away before it leaves a page or Still.
    BackHandler(enabled = base && (inBase.tabs || inBase.menu) && !inBase.editing && !fullScreen && sheet == null) { inBase.tabs = false; inBase.menu = false }
    BackHandler(enabled = inBase.editing && sheet == null) { inBase.editing = false }
    // The sheet follows the back swipe down, the page showing under it, and
    // springs back up if the swipe is let go short.
    BackFollow(
        enabled = sheet != null,
        onProgress = { hand.going = false; rise.snapTo(it * BACK_SHEET_TRAVEL) },
        onCancel = { scope.launch { rise.animateTo(0f, StillTokens.dropSpring.spec()) } },
        onBack = { closeSheet() },
    )
    // Another slot, or the place got a page: the start page rests again.
    LaunchedEffect(slots.current, current.empty) { if (!current.empty) over.search = false }
    // At the top the bar steps aside while the new tab page's search is lifted to where it sits.
    LaunchedEffect(over.search, barTop) { if (barTop && over.search) showBar(false) }
    BackHandler(enabled = slots.prompts.ask != null) { slots.prompts.dismiss() }

    // The slot row: Still's own at the bottom, or the Base layout's strip under its bar.
    val slotRow: @Composable (rowFollow: () -> Float?, rowReveal: () -> Float, rowEnabled: Boolean) -> Unit = { rowFollow, rowReveal, rowEnabled ->
        SlotBar(
            slots = slots.all,
            current = slots.current,
            follow = rowFollow,
            reach = reach,
            reveal = rowReveal,
            onSelect = { slideTo(it) },
            onOpenCurrent = { openSheet(slots.current) },
            // The open place's own box lifts into the search while
            // the slide is still settling: one motion, not two.
            onOpenEmpty = { index -> openPlace(index) },
            onMove = { from, to ->
                slots.move(from, to)
                // The picture in hand belonged to a place, not a page.
                picture = null
            },
            onCloseSlot = { closeSlot(it) },
            enabled = rowEnabled,
            shows = { slots.shows(it) },
        )
    }
    // Where the screen ends in the window, for the sheet's rest.
    val rootBottom = remember { floatArrayOf(0f) }
    Box(Modifier.fillMaxSize().background(t.canvas).onGloballyPositioned { rootBottom[0] = it.positionInWindow().y + it.size.height }) {
        // The page, edge to edge; the bar floats over its bottom and Gecko
        // knows, so fixed footers sit above it.
        Column(Modifier.fillMaxSize()) {
            // Tapping the status bar takes the page back to its top. The page goes over it as it scrolls.
            if (!fullScreen) Box(
                Modifier.fillMaxWidth().windowInsetsTopHeight(WindowInsets.statusBars).background(tintBrush)
                    .stillClickable(null, null) {
                        current.session?.panZoomController?.scrollToTop()
                        showBar(true)
                    }
            )
            // Base's bar, at the top or the bottom as the layout says. A sideways swipe on it
            // goes between pages as on Still's bar; up does what bar.swipeUp says.
            val baseBar: @Composable (bottom: Boolean) -> Unit = { bottom ->
                BaseBar(
                    address = current.takeIf { !it.empty }?.let { it.host.ifBlank { it.url } },
                    count = slots.all.count { !it.empty && !it.closing },
                    tabsOpen = inBase.tabs,
                    onAddress = { editBase() },
                    onCount = { inBase.editing = false; inBase.menu = false; inBase.tabs = !inBase.tabs },
                    editing = inBase.editing,
                    field = inBase.field,
                    onField = { if (it.text != inBase.field.text) inBase.typed = true; inBase.field = it },
                    onGo = { if (inBase.field.text.isNotBlank()) { inBase.editing = false; slots.go(current.index, addressFor(app, inBase.field.text)) } },
                    onStopEditing = { inBase.editing = false },
                    buttons = layout.buttons,
                    bottom = bottom,
                    canBack = current.canGoBack,
                    canForward = current.canGoForward,
                    onButton = { name ->
                        when (name) {
                            "tabs" -> { inBase.editing = false; inBase.menu = false; inBase.tabs = !inBase.tabs }
                            "menu" -> { inBase.tabs = false; inBase.menu = !inBase.menu }
                            else -> { inBase.tabs = false; act(name) }
                        }
                    },
                    modifier = Modifier.pointerInput(slideFollows) {
                        val tracker = VelocityTracker()
                        awaitEachGesture {
                            val down = awaitFirstDown(requireUnconsumed = false)
                            tracker.resetTracking()
                            tracker.addPosition(down.uptimeMillis, down.position)
                            settleStrip()
                            if (freshPicture() == null) scope.launch { capture() }
                            var axis = 0
                            var total = Offset.Zero
                            while (true) {
                                val event = awaitPointerEvent()
                                val change = event.changes.firstOrNull { it.id == down.id } ?: break
                                if (!change.pressed) break
                                total += change.positionChange()
                                tracker.follow(change)
                                if (axis == 0 && total.getDistance() > viewConfiguration.touchSlop) {
                                    axis = if (abs(total.x) > abs(total.y)) 1 else 2
                                    if (axis == 1 && slideFollows) slideStart()
                                }
                                if (axis == 0) continue
                                change.consume()
                                if (axis == 1 && slideFollows) slideMove(total.x)
                            }
                            val velocity = tracker.calculateVelocity()
                            val far = 48.dp.toPx()
                            when {
                                axis == 1 && slideFollows -> slideEnd(total.x, velocity.x)
                                axis == 1 && (abs(total.x) > far || abs(velocity.x) > 900f) -> swiped(if (total.x < 0) "bar.swipeLeft" else "bar.swipeRight")
                                axis == 2 && (total.y < -far || velocity.y < -900f) -> swiped("bar.swipeUp")
                            }
                        }
                    },
                ) { slotRow({ null }, { 1f }, true) }
            }
            if (base && !fullScreen && layout.addressTop) baseBar(false)
            Box(
                Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .onSizeChanged { pageWidth = it.width.coerceAtLeast(1) }
                    // A page pulled past its top or bottom stretches with the
                    // finger and springs back, as Android's own lists do. The
                    // page says where it stood as the finger came down
                    // (assets/still-ext/ends.js); the touch itself stays the page's.
                    .pointerInput(navBottom, pageInset) {
                        pullPage(pagePull, slots, scope, feel, navBottom, pageInset, free = { sheet == null && !fullScreen && !strip.on }) { act("reload") }
                    }
                    // The top edge, while Still's bar sits at the top and is gone: a pull down from
                    // just under the status bar brings it back. A plain tap stays the page's.
                    .pointerInput(barTop) {
                        if (!barTop) return@pointerInput
                        awaitEachGesture {
                            val down = awaitFirstDown(requireUnconsumed = false, pass = androidx.compose.ui.input.pointer.PointerEventPass.Initial)
                            if (down.position.y > 56.dp.toPx() || sheet != null || fullScreen || strip.on || compact.targetValue == 0f) return@awaitEachGesture
                            var total = Offset.Zero
                            while (true) {
                                val event = awaitPointerEvent(androidx.compose.ui.input.pointer.PointerEventPass.Initial)
                                val change = event.changes.firstOrNull { it.id == down.id } ?: break
                                if (!change.pressed) break
                                total += change.position - change.previousPosition
                                if (total.getDistance() < viewConfiguration.touchSlop) continue
                                if (total.y > 0f && total.y > abs(total.x)) {
                                    change.consume()
                                    feel.tick()
                                    showBar(true)
                                    hideSoon(2400)
                                }
                                break
                            }
                        }
                    }
                    // The bottom edge, while the bar is gone (when it is there it takes its own touches).
                    .pointerInput(navBottom, homeBar, base, barTop, slideFollows, pullFollows) {
                        awaitEachGesture {
                            val down = awaitFirstDown(requireUnconsumed = false, pass = androidx.compose.ui.input.pointer.PointerEventPass.Initial)
                            val zone = 56.dp.toPx() + navBottom
                            if (base || barTop || down.position.y < size.height - zone || down.position.y > size.height - homeBar || (sheet != null && !hand.going) || fullScreen) return@awaitEachGesture
                            // A slide still landing finishes now, as on the bar.
                            if (strip.on) settleStrip()
                            // A picture of the page now, as the bar takes one, so a slide starts from it.
                            if (freshPicture() == null) scope.launch { capture() }
                            // A plain tap is the page's (a site's own bottom bar keeps
                            // working); only a slide along the edge or a swipe up is the bar's.
                            // Along the edge it is the bar's own sideways slide: the pages
                            // ride with the thumb and letting go lands on the next one.
                            // Up it is the bar's own pull: the sheet comes up under the
                            // thumb at once, as it does from the bar, in one swipe.
                            var sliding = false
                            var pulling = false
                            var summoned = false
                            var total = Offset.Zero
                            val tracker = VelocityTracker()
                            tracker.addPosition(down.uptimeMillis, down.position)
                            while (true) {
                                val event = awaitPointerEvent(androidx.compose.ui.input.pointer.PointerEventPass.Initial)
                                val change = event.changes.firstOrNull { it.id == down.id } ?: break
                                total += change.position - change.previousPosition
                                if (!change.pressed) {
                                    // A slow frame can hand over the last of the way only now.
                                    if (sliding) change.consume() else if (pulling && pullFollows) pullSheet(-total.y)
                                    break
                                }
                                tracker.follow(change)
                                if (!summoned && total.getDistance() > viewConfiguration.touchSlop) {
                                    if (sideways(total)) {
                                        // Along the edge: the page lets go and the slide begins.
                                        sliding = true
                                        settleStrip()
                                        if (slideFollows) slideStart()
                                    } else if (total.y >= 0f) {
                                        // Down: the page's.
                                        return@awaitEachGesture
                                    } else {
                                        // Up: the page lets go and the sheet follows the thumb.
                                        pulling = true
                                    }
                                    summoned = true
                                    hideJob?.cancel()
                                    reach.origin = down.position.x
                                    if (compact.targetValue != 0f) { feel.tick(); showBar(true) }
                                }
                                if (sliding) {
                                    change.consume()
                                    if (slideFollows) slideMove(total.x)
                                } else if (pulling) {
                                    change.consume()
                                    if (pullFollows) pullSheet(-total.y)
                                }
                            }
                            if (!summoned) return@awaitEachGesture
                            val v = tracker.calculateVelocity()
                            val far = 48.dp.toPx()
                            if (sliding) {
                                if (slideFollows) slideEnd(total.x, v.x)
                                else if (abs(total.x) > far || abs(v.x) > 900f) swiped(if (total.x < 0) "bar.swipeLeft" else "bar.swipeRight")
                            }
                            if (pulling) {
                                if (pullFollows) releaseSheet(v.y)
                                else if (total.y < -far || v.y < -900f) swiped("bar.swipeUp")
                            }
                            hideSoon(1200)
                        }
                    }
            ) {
                val session = current.session
                if (session != null) {
                    // The page always has the whole height: the bar floats over
                    // it when it is there, so nothing on the page is pushed up
                    // (a site's own bottom bar) or left a gap for it (a video).
                    Box(Modifier.fillMaxSize().graphicsLayer {
                        val p = pagePull.stretch.value
                        scaleY = 1f + abs(p)
                        // The end you pull stays put; the page stretches away from it.
                        transformOrigin = TransformOrigin(0.5f, if (p >= 0f) 0f else 1f)
                    }) {
                        GeckoPage(session, current, pageInset, onView = { geckoView = it })
                    }
                    RefreshPill(pagePull) { (if (base && layout.addressTop) 0 else statusTop) + (if (barTop && compact.targetValue == 0f) (barHeight - statusTop).coerceAtLeast(0) else 0) }
                } else {
                    StartPage(
                        app,
                        searching = over.search,
                        onSearching = { over.search = it },
                        onGo = { url -> over.search = false; slots.go(current.index, url) },
                        onPair = { onPairOpen(true) },
                        onAction = { act(it) },
                    )
                }

                // The sheet is up: the page steps back behind it.
                val behind = sheet?.let { pictureOf(slots.current) }
                if (behind != null && !strip.on && !current.empty) {
                    // On the canvas, like the status bar above it: one surface around the page.
                    val raised = current.raise
                    Box(Modifier.underClock(statusTop).drawBehind {
                        val top = if (raised > 0f) 0f else statusTop.toFloat()
                        drawRect(t.canvas, Offset(0f, top), Size(size.width, size.height - top))
                    }) {
                        PagePicture(behind, Modifier.graphicsLayer {
                            val o = (1f - rise.value).coerceIn(0f, 1f)
                            val s = 1f - 0.07f * o
                            scaleX = s
                            scaleY = s
                            transformOrigin = TransformOrigin(0.5f, 0f)
                            translationY = statusTop + 10.dp.toPx() * o - raised * (1f - o)
                            shape = RoundedCornerShape((26f * o).dp)
                            clip = true
                        })
                    }
                }

                // The strip: the page you leave and the one you go to, side by side.
                if (strip.on) {
                    val to = strip.to
                    Box(Modifier.underClock(statusTop).graphicsLayer { alpha = strip.veil.value }.background(t.canvas)) {
                        val dir = when {
                            to != null -> sign((to - strip.from).toFloat())
                            else -> sign(strip.stretch.value).takeIf { it != 0f } ?: 1f
                        }
                        StripPage(app, slots.all[strip.from], pictureOf(strip.from), statusTop, base, Modifier.graphicsLayer {
                            translationX = -strip.x.value * dir * size.width
                            val s = abs(strip.stretch.value)
                            scaleX = 1f + s
                            transformOrigin = TransformOrigin(if (strip.stretch.value > 0f) 1f else 0f, 0.5f)
                        })
                        if (to != null) {
                            // An open place you are sliding to lifts its search on the way, in step with the real one.
                            StripPage(app, slots.all[to], pictureOf(to), statusTop, base, Modifier.graphicsLayer {
                                translationX = dir * size.width * (1f - strip.x.value)
                            }, searching = over.search && to == slots.current)
                        }
                    }
                }
            }
            if (base && !fullScreen && !layout.addressTop) Box(Modifier.background(t.canvas).windowInsetsPadding(WindowInsets.navigationBars.union(WindowInsets.ime))) { baseBar(true) }
        }

        val barGone = compact.value > 0.995f && compact.targetValue == 1f
        // The lines at the top: find, a site asking, a file arriving, a notice.
        // Under Still's bar when it sits at the top.
        val topClear = if (barTop && !barGone) with(density) { (barHeight - WindowInsets.statusBars.getTop(density)).coerceAtLeast(0).toDp() } else 0.dp
        if (!fullScreen) Column(
            Modifier.align(Alignment.TopCenter).statusBarsPadding().padding(top = topClear).padding(horizontal = 10.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            over.finding?.let { words ->
                key(slots.current) { FindBar(current.session, words, Modifier) { over.finding = null } }
            }
            // Leave room for the visible slot bar when a permission card
            // scrolls in landscape. The card already handles system insets.
            val clearance = if (barGone || barTop) 0.dp else with(density) { (barHeight - navBottom).coerceAtLeast(0).toDp() }
            // Permission questions and sign-ins are Still's own, whatever pack is on.
            Trusted(sheet = true) { AskLine(slots.prompts, mediaClearance = clearance) }
            DownloadLine(app.downloads, Modifier)
        }

        // The bar, floating over the page's bottom. Swipe it sideways to go
        // to the next slot (the pages ride with your finger; past the last
        // page a new slot opens), pull it up and the sheet comes with it, push
        // it down to put it away. Reading down a page puts it away too; a
        // short swipe up from just above the bottom edge brings it back.
        // Read by the bar itself, so a slide redraws the bar and not the whole screen.
        val follow: () -> Float? = { if (strip.on) strip.to?.let { strip.from + (it - strip.from) * strip.x.value } ?: strip.from.toFloat() else null }
        // Gone, it is not there at all, so the page's own bottom takes every touch.
        if (!fullScreen && !barGone && !base) Box(
            Modifier
                .align(if (barTop) Alignment.TopCenter else Alignment.BottomCenter)
                .fillMaxWidth()
                .onSizeChanged { barHeight = it.height }
                .graphicsLayer {
                    translationY = (1f - enter.value) * size.height * 1.2f * (if (barTop) -1f else 1f)
                    // The sheet rises over the bar; the bar steps aside under it.
                    if (sheet != null) alpha = rise.value.coerceIn(0f, 1f)
                }
                .pointerInput(homeBar, barTop, slideFollows, pullFollows) {
                    val tracker = VelocityTracker()
                    awaitEachGesture {
                        val down = awaitFirstDown(requireUnconsumed = false)
                        // The home bar's swipe is Android's (going home), not the bar's.
                        if (!barTop && down.position.y > size.height - homeBar) return@awaitEachGesture
                        tracker.resetTracking()
                        tracker.addPosition(down.uptimeMillis, down.position)
                        // A slide still landing finishes now, so this one starts clean.
                        settleStrip()
                        // A picture of the page now (unless it has not moved), so a slide or the sheet can start from it.
                        if (freshPicture() == null) scope.launch { capture() }
                        var axis = 0
                        var total = Offset.Zero
                        while (true) {
                            val event = awaitPointerEvent()
                            val change = event.changes.firstOrNull { it.id == down.id } ?: break
                            total += change.positionChange()
                            if (!change.pressed) {
                                if (axis == 2 && pullFollows) pullSheet(-total.y)
                                break
                            }
                            tracker.follow(change)
                            if (axis == 0 && total.getDistance() > viewConfiguration.touchSlop) {
                                axis = if (sideways(total)) 1 else 2
                                if (axis == 1 && slideFollows) slideStart()
                            }
                            if (axis == 0) continue
                            change.consume()
                            if (axis == 1) {
                                if (slideFollows) slideMove(total.x)
                            } else if (pullFollows) {
                                // Also while the bar is still coming or going: a pull is never too early.
                                pullSheet(-total.y)
                            }
                        }
                        val velocity = tracker.calculateVelocity()
                        val far = with(density) { 48.dp.toPx() }
                        if (axis == 1) {
                            if (slideFollows) slideEnd(total.x, velocity.x)
                            else if (abs(total.x) > far || abs(velocity.x) > 900f) swiped(if (total.x < 0) "bar.swipeLeft" else "bar.swipeRight")
                        } else if (axis == 2) {
                            val handSheet = sheet != null && hand.holds && !hand.going
                            when {
                                handSheet -> releaseSheet(velocity.y)
                                // Up is up wherever the bar sits (Settings names it so).
                                !pullFollows && (total.y < -far || velocity.y < -900f) -> swiped("bar.swipeUp")
                                // At the bottom a push down puts the bar away; at the top it goes by itself.
                                !barTop && (total.y > with(density) { 22.dp.toPx() } || velocity.y > 900f) -> showBar(false)
                            }
                        }
                    }
                }
        ) {
            val c = compact.value
            // The full bar: its shade fades, and each slot rises on its own
            // (SlotBar), outward from the thumb that called it.
            val scrimBrush = if (barTop) Brush.verticalGradient(0f to t.scrim, 0.72f to t.scrim.copy(alpha = 0.9f), 1f to t.scrim.copy(alpha = 0f))
                else Brush.verticalGradient(0f to t.scrim.copy(alpha = 0f), 0.28f to t.scrim.copy(alpha = 0.9f), 1f to t.scrim)
            Box(
                Modifier
                    .fillMaxWidth()
                    .drawBehind { drawRect(scrimBrush, alpha = (1f - compact.value * 1.15f).coerceIn(0f, 1f)) }
                    // Touching the bar keeps it; letting go starts the short wait before it goes.
                    .pointerInput(homeBar) {
                        awaitEachGesture {
                            val down = awaitFirstDown(requireUnconsumed = false, pass = androidx.compose.ui.input.pointer.PointerEventPass.Initial)
                            // A swipe on the home bar neither keeps the bar nor calls it back.
                            if (!barTop && down.position.y > size.height - homeBar) return@awaitEachGesture
                            hideJob?.cancel()
                            // Caught on its way out, it comes back.
                            if (compact.targetValue != 0f) showBar(true)
                            do {
                                val event = awaitPointerEvent(androidx.compose.ui.input.pointer.PointerEventPass.Initial)
                            } while (event.changes.any { it.pressed })
                            hideSoon(1600)
                        }
                    }
                    .then(if (barTop) Modifier.statusBarsPadding() else Modifier.navigationBarsPadding())
                    // 5 dp, and each slot keeps 3 dp of air either side (none once it is gone).
                    .padding(start = 5.dp, end = 5.dp, top = if (barTop) 6.dp else 14.dp, bottom = if (barTop) 14.dp else 6.dp)
            ) {
                slotRow(follow, { 1f - compact.value }, c < 0.5f)
            }
        }

        // The sheet.
        val open = sheet
        fun moveSheet(dy: Float) { scope.launch { rise.snapTo((rise.value + dy / sheetPx).coerceIn(0f, 1f)) } }
        fun settleSheet(velocity: Float) {
            // Shared sheet rule: closes past 35 % of its height or at 900 dp/s.
            val flick = with(density) { StillTokens.sheetCloseVelocity.dp.toPx() }
            // Thrown up it stays, however low it was: it may have been caught on its way out.
            if (velocity > flick || velocity > -flick * 0.35f && rise.value > StillTokens.sheetCloseFraction) closeSheet(velocity / sheetPx)
            else { hand.going = false; scope.launch { rise.animateTo(0f, StillTokens.dropSpring.spec(), initialVelocity = velocity / sheetPx) } }
        }
        val sheetDrag = rememberDraggableState { dy -> moveSheet(dy) }
        val sheetScroll = remember {
            object : NestedScrollConnection {
                override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset {
                    // Pulled down a little and now pushing up: the sheet goes back first.
                    if (available.y < 0f && rise.value > 0f) { moveSheet(available.y); return Offset(0f, available.y) }
                    return Offset.Zero
                }
                override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource): Offset {
                    // The list is at its top and the finger keeps pulling down.
                    if (available.y > 0f && source == NestedScrollSource.UserInput) { moveSheet(available.y); return Offset(0f, available.y) }
                    return Offset.Zero
                }
                override suspend fun onPreFling(available: Velocity): Velocity {
                    if (rise.value > 0f) { settleSheet(available.y); return available }
                    return Velocity.Zero
                }
            }
        }
        // Opened by a tap it rises by itself; pulled up, it is already under your finger.
        LaunchedEffect(open != null) { if (open != null && !hand.holds) { rise.snapTo(1f); rise.animateTo(0f, tween(StillTokens.sheetEnterMs, easing = StillTokens.easeDrawer)) } }
        if (open != null) {
            Box(
                Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.32f * (1f - rise.value)))
                    // Going, it takes no touches: the next pull on the bar or the edge counts at once.
                    .then(if (hand.going) Modifier else Modifier.clickable(remember { MutableInteractionSource() }, null) { closeSheet() })
            )
            Box(
                Modifier
                    .align(Alignment.BottomCenter)
                    .fillMaxWidth()
                    .fillMaxHeight(0.9f)
                    .onSizeChanged { sheetPx = it.height.coerceAtLeast(1) }
                    .graphicsLayer { translationY = rise.value * size.height }
                    // Drag it down from anywhere to put it away; a list scrolls
                    // back to its top first, then the sheet follows the finger.
                    .nestedScroll(sheetScroll)
                    .draggable(sheetDrag, Orientation.Vertical, onDragStopped = { v -> settleSheet(v) })
                    // The sheet goes on below its bottom edge: pulled past the top
                    // or landing on its spring it rises a little above the screen's
                    // bottom, and what shows under it is more sheet, never a black
                    // band. Its side lines run on down with it.
                    .drawBehind {
                        val below = size.height * 0.25f
                        drawRect(t.c.pillStrong, Offset(0f, size.height - 1f), androidx.compose.ui.geometry.Size(size.width, below))
                        val w = 1.dp.toPx()
                        val h = w / 2f
                        drawLine(t.c.line, Offset(h, size.height - 1f), Offset(h, size.height + below), w)
                        drawLine(t.c.line, Offset(size.width - h, size.height - 1f), Offset(size.width - h, size.height + below), w)
                    }
                    // Not clipped: while it rises the address bar is drawn above
                    // it, where the slot was (BarMorph). The lists clip themselves.
                    .background(t.c.pillStrong, RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp))
                    // The outline runs over the top and down the sides and off
                    // the screen: no line along the bottom edge.
                    .drawWithContent {
                        drawContent()
                        val w = 1.dp.toPx()
                        val h = w / 2f
                        val d = 2f * (28.dp.toPx() - h)
                        val edge = androidx.compose.ui.graphics.Path().apply {
                            moveTo(h, size.height)
                            lineTo(h, h + d / 2f)
                            arcTo(androidx.compose.ui.geometry.Rect(h, h, h + d, h + d), 180f, 90f, false)
                            lineTo(size.width - h - d / 2f, h)
                            arcTo(androidx.compose.ui.geometry.Rect(size.width - h - d, h, size.width - h, h + d), 270f, 90f, false)
                            lineTo(size.width - h, size.height)
                        }
                        drawPath(edge, t.c.line, style = androidx.compose.ui.graphics.drawscope.Stroke(w))
                    }
                    .clickable(remember { MutableInteractionSource() }, null) {}
                    .navigationBarsPadding()
                    .imePadding(),
                contentAlignment = Alignment.TopCenter,
            ) {
                val slot = slots.all[open.slot]
                // The slot it was opened from, if the bar was there to tap or pull.
                val pillFrom = remember(open.slot) { if (compact.value < 0.05f && enter.value > 0.95f) reach.pill(open.slot) else null }
                AddressSheet(
                    app, slot, open.tab,
                    onGo = { url -> slots.go(open.slot, url); sheet = null },
                    onOpen = { url -> slots.go(if (slot.empty) open.slot else slots.current, url); sheet = null },
                    onClose = { closeSheet() },
                    // Closing a slot is a confirmed action: a confirm in the hand.
                    onCloseSlot = { index -> Tactile.play(hapticView, Tap.Confirm); sheet = null; closeSlot(index) },
                    onPair = { sheet = null; onPairOpen(true) },
                    onPacks = { over.packs = true },
                    onFind = { words -> over.finding = words; closeSheet() },
                    onNotice = { over.notice = it },
                    morph = BarMorph(
                        from = pillFrom,
                        open = { 1f - rise.value },
                        restTop = { rootBottom[0] - sheetPx },
                        lift = { rise.value * sheetPx },
                    ),
                    neighbour = { dir -> neighbour(dir)?.let { slots.all[it] } },
                    onSelectSlot = { target ->
                        slots.select(target)
                        sheet = sheet?.copy(slot = target)
                    },
                    updatesJump = open.updatesJump,
                    holdHint = !base,
                    onProtection = { over.protecting = slot; sheet = null; showBar(false) },
                )
            }
        }

        // Long press on a link, an image or a video.
        over.pressed?.let { element ->
            key(element) {
                PressMenu(
                    element,
                    onPeek = { url -> over.peek = url },
                    onNewSlot = { url -> slots.openFromPage(current.session, url) },
                    onSave = { url -> app.downloads.fetch(url) },
                    onNotice = { text -> over.notice = Notice(text) },
                    onClose = { if (over.pressed === element) over.pressed = null },
                )
            }
        }
        // Peek: the page in a card, taking no slot until you open it in one.
        over.peek?.let { url ->
            key(url) {
                Peek(app, url, onOpen = { at -> slots.openFromApp(at) }, onClose = { if (over.peek == url) over.peek = null })
            }
        }
        over.protecting?.let { slot ->
            key(slot.index) {
                Trusted(sheet = true) { SiteProtection(app, slot, onClose = { if (over.protecting === slot) over.protecting = null }) }
            }
        }
        Protection.adBlockerPanel?.let { panel ->
            key(panel) {
                Trusted(sheet = true) { AdBlockerPanel(panel, onClose = { if (Protection.adBlockerPanel === panel) Protection.adBlockerPanel = null }) }
            }
        }
        // All five slots are in use: pick the one to replace.
        over.noRoom?.let { url ->
            key(url) {
                SlotChooser(slots.all, url, onPick = { index -> slots.open(index, url) }, onClose = { if (over.noRoom == url) over.noRoom = null })
            }
        }

        if (pairOpen) {
            Trusted(sheet = true) { PairScreen(app, pairRequest) { name ->
                onPairOpen(false)
                onPairHandled()
                app.store.welcomed = true
                app.store.changed()
                if (name != null) over.notice = Notice(app.getString(R.string.paired_with, name))
            } }
        }

        // What's new, over the page and any sheet.
        // What's new: the kit's sheet, open while the updater shows notes.
        WhatsNewSheet(app.updater.showing) { app.updater.showing = null }
        // Base, typing in place: suggestions or the page's actions under the bar.
        if (base && inBase.editing && !fullScreen) Box(
            if (layout.addressTop) Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.statusBars).padding(top = 56.dp)
            else Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.statusBars).windowInsetsPadding(WindowInsets.navigationBars).padding(bottom = 56.dp)
        ) {
            BaseEditPanel(
                app, inBase.field.text, inBase.typed, page = !current.empty,
                onOpen = { url -> inBase.editing = false; slots.go(current.index, url) },
                onSearch = { words -> inBase.editing = false; slots.go(current.index, addressFor(app, words)) },
                onFind = if (current.empty) null else ({ words -> inBase.editing = false; over.finding = words }),
                onShare = {
                    inBase.editing = false
                    context.startActivity(android.content.Intent.createChooser(android.content.Intent(android.content.Intent.ACTION_SEND).setType("text/plain").putExtra(android.content.Intent.EXTRA_TEXT, current.url), null))
                },
                onCopy = {
                    inBase.editing = false
                    context.getSystemService(android.content.ClipboardManager::class.java)?.setPrimaryClip(android.content.ClipData.newPlainText(current.title, current.url))
                    if (android.os.Build.VERSION.SDK_INT < 33) over.notice = Notice(app.getString(R.string.address_copied))
                },
                onTab = { tab -> inBase.editing = false; openSheet(slots.current, tab) },
            )
        }
        // Base's menu: the page's quick buttons, a new slot, Bookmarks, History, Share, Settings.
        if (base && inBase.menu && !fullScreen) {
            val mark = if (current.empty) null else app.store.bookmarkFor(current.url)
            BaseMenu(
                page = !current.empty,
                canForward = current.canGoForward,
                starred = mark != null,
                onForward = { current.session?.goForward() },
                onStar = {
                    if (mark != null) {
                        val title = current.title
                        val url = current.url
                        app.store.removeBookmark(mark.guid)
                        over.notice = Notice(app.getString(R.string.bookmark_removed), app.getString(R.string.undo)) { app.store.addBookmark(url, title) }
                    } else app.store.addBookmark(current.url, current.title)
                },
                onReload = { current.session?.reload() },
                onNewTab = slots.firstEmpty()?.let { free -> { openPlace(free) } },
                onBookmarks = { openTab(0) },
                onHistory = { openTab(1) },
                onShare = {
                    context.startActivity(android.content.Intent.createChooser(android.content.Intent(android.content.Intent.ACTION_SEND).setType("text/plain").putExtra(android.content.Intent.EXTRA_TEXT, current.url), null))
                },
                onSettings = { openTab(2) },
                onClose = { inBase.menu = false },
            )
        }
        if (over.packs) LocalPacks.current?.let { packs -> PacksScreen(packs) { over.packs = false } }

        // Toast: Still's shared toast, a true pill above the bar with at most
        // one action, over everything (sheets too) so it is never hidden.
        over.notice?.let { n ->
            key(n) {
                Toast(n, Modifier.align(Alignment.BottomCenter).windowInsetsPadding(WindowInsets.navigationBars.union(WindowInsets.ime)).padding(start = 16.dp, end = 16.dp, bottom = if (WindowInsets.ime.getBottom(density) > 0) 12.dp else 72.dp)) { if (over.notice === n) over.notice = null }
            }
        }
    }
}

/** The page strip while pages slide (see BrowserScreen). */
private class Strip {
    var on by mutableStateOf(false)
    var from by mutableIntStateOf(0)
    var to by mutableStateOf<Int?>(null)
    /** 0 on the page you left, 1 on the next. */
    val x = Animatable(0f)
    /** + the right edge is pushed, - the left. */
    val stretch = Animatable(0f)
    /** The pictures fade as the live page takes over. */
    val veil = Animatable(1f)
    var job by mutableStateOf<kotlinx.coroutines.Job?>(null)
}

/** What lies over the page. */
private class Over {
    /** The long-press menu. */
    var pressed by mutableStateOf<GeckoSession.ContentDelegate.ContextElement?>(null)
    var peek by mutableStateOf<String?>(null)
    /** The slot chooser, for this address. */
    var noRoom by mutableStateOf<String?>(null)
    /** The page's site protection card. */
    var protecting by mutableStateOf<Slot?>(null)
    var finding by mutableStateOf<String?>(null)
    var notice by mutableStateOf<Notice?>(null)
    /** An open place's start page is searching (its box risen to the top). */
    var search by mutableStateOf(false)
    /** The Packs page, over everything (Settings, Theme, Packs). */
    var packs by mutableStateOf(false)
}

/** The Base layout: its tab strip, its menu, and the address typed in place at the top. */
private class BaseState {
    var menu by mutableStateOf(false)
    var tabs by mutableStateOf(false)
    var editing by mutableStateOf(false)
    var field by mutableStateOf(TextFieldValue())
    var typed by mutableStateOf(false)
}

/** When the last picture of the page was taken. */
private class Taken {
    var tick by mutableIntStateOf(-1)
    var at by mutableStateOf(0L)
    /** The page was still loading: it never counts as fresh, so the finished page (and the status bar's colour) is taken again. */
    var loading by mutableStateOf(false)
}

/**
 * A video filling the screen: the system bars step away (a swipe brings
 * them back for a moment) and a wide video turns the phone sideways.
 */
@Composable
private fun VideoBars(fullScreen: Boolean, fullWide: Boolean) {
    val view = LocalView.current
    LaunchedEffect(fullScreen, fullWide) {
        val activity = view.context as? android.app.Activity ?: return@LaunchedEffect
        val bars = WindowCompat.getInsetsController(activity.window, view)
        if (fullScreen) {
            bars.systemBarsBehavior = androidx.core.view.WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            bars.hide(androidx.core.view.WindowInsetsCompat.Type.systemBars())
        } else {
            bars.show(androidx.core.view.WindowInsetsCompat.Type.systemBars())
        }
        activity.requestedOrientation =
            if (fullScreen && fullWide) android.content.pm.ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
            else android.content.pm.ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
    }
    DisposableEffect(Unit) {
        onDispose { (view.context as? android.app.Activity)?.requestedOrientation = android.content.pm.ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED }
    }
}

/** How the sheet stands to the thumb. */
private class SheetHand {
    /** Pulled up by hand, not raised by a tap. */
    var holds by mutableStateOf(false)
    /** On its way out: a new pull or tap takes it back instead of being swallowed. */
    var going by mutableStateOf(false)
    /** Where it stood when the thumb took it (1 = below the screen). */
    var from = 1f
    /** Where the thumb has it now. */
    var at = 1f
}

/** Every point of the finger, also those a slow frame gathered into one event. */
private fun VelocityTracker.follow(change: androidx.compose.ui.input.pointer.PointerInputChange) {
    change.historical.forEach { addPosition(it.uptimeMillis, it.position) }
    addPosition(change.uptimeMillis, change.position)
}

/** Still Search keeps clear of the clock itself: how much of it lies over the page. */
@Composable
private fun TellClock(app: StillApp, top: Int, fullScreen: Boolean) {
    val density = LocalDensity.current.density
    androidx.compose.runtime.SideEffect { if (!fullScreen) app.clock = top / density }
}

/** A page pulled past its end by a finger. */
private class PagePull {
    /** How far it stretches: + at its top, - at its bottom. */
    val stretch = Animatable(0f)
    /** How far a pull down is on its way to loading the page again (1 = there). */
    val refresh = Animatable(0f)
    var busy by mutableStateOf(false)
}

/** Pulled down to load again: the round Reload stays until the page has come, then goes back up. */
@Composable
private fun LoadAgain(state: PagePull, slots: app.still.browser.web.Slots) {
    LaunchedEffect(state.busy) {
        if (!state.busy) return@LaunchedEffect
        launch { state.refresh.animateTo(1f, StillTokens.dropSpring.spec()) }
        val slot = slots.currentSlot
        delay(600)
        withTimeoutOrNull(12_000) { androidx.compose.runtime.snapshotFlow { slot.loading && slots.currentSlot === slot }.first { !it } }
        state.refresh.animateTo(0f, tween(StillTokens.sheetExitMs, easing = StillTokens.easeOut))
        state.busy = false
    }
}

/**
 * A page pulled past its top or bottom stretches with the finger and springs back; pulled far
 * enough at its top, letting go loads it again ([onRefresh]). The page says where it stood as
 * the finger came down (assets/still-ext/ends.js); the touch itself stays the page's.
 */
private suspend fun androidx.compose.ui.input.pointer.PointerInputScope.pullPage(
    state: PagePull,
    slots: app.still.browser.web.Slots,
    scope: kotlinx.coroutines.CoroutineScope,
    feel: Feel,
    navBottom: Int,
    pageInset: Int,
    free: () -> Boolean,
    onRefresh: () -> Unit,
) = awaitEachGesture {
    val down = awaitFirstDown(requireUnconsumed = false, pass = androidx.compose.ui.input.pointer.PointerEventPass.Initial)
    val slot = slots.currentSlot
    slot.ends = -1
    if (!free() || slot.empty || down.position.y > size.height - 56.dp.toPx() - navBottom) return@awaitEachGesture
    scope.launch { state.stretch.stop() }
    var dir = 0
    var from = 0f
    var total = Offset.Zero
    var pulling = false
    var armed = false
    var letGo = false
    while (true) {
        val event = awaitPointerEvent(androidx.compose.ui.input.pointer.PointerEventPass.Initial)
        if (event.changes.count { it.pressed } > 1) break
        val change = event.changes.firstOrNull { it.id == down.id } ?: break
        if (!change.pressed) { letGo = true; break }
        total += change.position - change.previousPosition
        if (dir == 0) {
            if (total.getDistance() < viewConfiguration.touchSlop) continue
            if (abs(total.y) < abs(total.x) * 1.2f) break
            // Held still first: this finger selects text or carries something.
            if (change.uptimeMillis - down.uptimeMillis > viewConfiguration.longPressTimeoutMillis) break
            dir = if (total.y > 0) 1 else -1
            from = total.y   // the stretch counts from here, even when the page's answer comes a frame later
        }
        val ends = slot.ends
        // A page that cannot say (an error page, one still busy): the engine knows where it stands.
        val atEnd = if (ends >= 0) (ends and (if (dir > 0) 1 else 2)) != 0 else dir > 0 && slot.scrollY <= 0.5f && slot.view?.takesTouch == true
        if (!atEnd || !free()) {
            // The page took the finger for itself after all (a map, a game).
            if (pulling) { if (armed) { armed = false; feel.disarm() }; break }
            continue
        }
        // Behind the clock it still has a way to go: the stretch counts from its end.
        if (if (dir > 0) slot.raise > 0.5f && !slot.own else pageInset > 0 && !slot.head && slot.raise < pageInset - 0.5f) { from = total.y; continue }
        pulling = true
        val d = ((total.y - from) * dir).coerceAtLeast(0f)
        val h = size.height.toFloat()
        scope.launch { state.stretch.snapTo(dir * PULL_MAX * (1f - kotlin.math.exp(-d / (h * 0.5f)))) }
        if (dir > 0 && !state.busy) {
            val far = d / REFRESH_AT.toPx()
            scope.launch { state.refresh.snapTo(far) }
            val past = far >= if (armed) 0.88f else 1f
            if (past != armed) { armed = past; if (past) feel.arm() else feel.disarm() }
        }
    }
    if (armed && letGo) { state.busy = true; onRefresh() }
    else if (!state.busy && state.refresh.value > 0f) scope.launch { state.refresh.animateTo(0f, StillTokens.roomSpring.spec()) }
    if (state.stretch.value != 0f || pulling) scope.launch { state.stretch.animateTo(0f, pullSpring.spec()) }
}

/**
 * Pulling a page down past its top: a round Reload comes down with the finger, turning with it,
 * and lights up where letting go loads the page again. It turns on until the page is there.
 */
@Composable
private fun RefreshPill(state: PagePull, topClear: () -> Int) {
    val t = LocalStill.current
    val busy = state.busy
    val pulled = { state.refresh.value }
    val shown by remember { androidx.compose.runtime.derivedStateOf { pulled() > 0.02f } }
    if (!shown && !busy) return
    val armed by remember { androidx.compose.runtime.derivedStateOf { pulled() >= 1f } }
    val lit by androidx.compose.animation.core.animateFloatAsState(if (armed || busy) 1f else 0.45f, tween(StillTokens.pressOutMs), label = "lit")
    val turn = remember { Animatable(0f) }
    LaunchedEffect(busy) {
        if (busy) { turn.snapTo(0f); while (true) { turn.animateTo(360f, tween(900, easing = LinearEasing)); turn.snapTo(0f) } }
    }
    Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.TopCenter) {
        Box(
            Modifier
                .graphicsLayer {
                    val p = pulled()
                    // With the finger up to the line, then heavier.
                    val k = if (p <= 1f) p else 1f + 0.35f * (1f - 1f / (1f + (p - 1f)))
                    val rest = topClear() + 12.dp.toPx()
                    translationY = (rest + size.height) * k - size.height
                    alpha = (p * 2.5f).coerceIn(0f, 1f)
                    val s = 0.8f + 0.2f * p.coerceIn(0f, 1f)
                    scaleX = s; scaleY = s
                }
                .size(44.dp)
                .clip(androidx.compose.foundation.shape.CircleShape)
                .background(t.c.pillStrong)
                .border(1.dp, t.c.line, androidx.compose.foundation.shape.CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            GlyphIcon(StillGlyph.Reload, t.c.text, 21.dp, Modifier.graphicsLayer { alpha = lit; rotationZ = if (busy) 270f + turn.value else pulled().coerceAtMost(1.6f) * 270f })
        }
    }
}

@Composable
private fun GeckoPage(session: GeckoSession, slot: Slot, inset: Int, onView: (GeckoView) -> Unit) {
    AndroidView(
        factory = { context -> PageView(context).also(onView) },
        // A view going away lets go of its page, so the next view can take it.
        onRelease = { view -> view.gone(); runCatching { view.releaseSession() } },
        update = { view ->
            view.show(slot, inset)
            if (view.session !== session) {
                runCatching { view.releaseSession() }
                if (session.isOpen) {
                    view.setSession(session)
                    session.setActive(true)
                }
                view.tell()
            }
        },
        modifier = Modifier.underClock(inset),
    )
}

/** As tall as its place and [inset] pixels more, which reach up behind the status bar. */
private fun Modifier.underClock(inset: Int) = layout { measurable, constraints ->
    val height = constraints.maxHeight
    val placeable = measurable.measure(androidx.compose.ui.unit.Constraints.fixed(constraints.maxWidth, height + inset))
    layout(constraints.maxWidth, height) { placeable.place(0, -inset) }
}

/** A page's picture at its own size, from the top of its place: some are taller, for they went up behind the clock. */
@Composable
private fun PagePicture(image: ImageBitmap, modifier: Modifier) {
    Box(Modifier.fillMaxWidth().wrapContentHeight(Alignment.Top, unbounded = true)) {
        Image(image, null, modifier.fillMaxWidth().aspectRatio(image.width.toFloat() / image.height), contentScale = ContentScale.FillBounds)
    }
}

/** One page on the strip: its picture, or its icon and name when there is none yet, or the start page of an open place. */
@Composable
private fun StripPage(app: StillApp, slot: Slot, image: ImageBitmap?, statusTop: Int, base: Boolean, modifier: Modifier, searching: Boolean = false) {
    val t = LocalStill.current
    val down = with(LocalDensity.current) { statusTop.toDp() }
    Box(modifier.fillMaxSize().background(t.canvas)) {
        when {
            slot.empty -> Box(Modifier.padding(top = down)) { StartPage(app, searching = searching, standIn = true) }
            image != null -> {
                // Its own colours behind the clock, or the page itself where it has gone up there.
                val edge = slot.tint?.takeIf { !base && it.size == EDGE_STOPS }
                if (edge != null) Box(Modifier.fillMaxWidth().height(down).background(Brush.horizontalGradient(edge.map { Color(it) })))
                PagePicture(image, Modifier.graphicsLayer { translationY = statusTop - slot.raise })
            }
            else -> Column(
                Modifier.fillMaxSize(),
                verticalArrangement = Arrangement.Center,
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                SiteIcon(slot.host, slot.url, t.c.text, 40)
                Spacer(Modifier.height(14.dp))
                BasicText(slot.label, style = Type.body.copy(color = t.c.muted), maxLines = 1, modifier = Modifier.padding(horizontal = 40.dp))
            }
        }
    }
}

/** How far into a slide to an open place its search starts to rise. */
private const val OVERLAP_MS = 120L

private fun shotFile(app: StillApp, index: Int) = java.io.File(java.io.File(app.cacheDir, "shots").apply { mkdirs() }, "slot-$index.jpg")

private suspend fun keepShot(app: StillApp, index: Int, bitmap: android.graphics.Bitmap, tint: List<Int>?) = withContext(Dispatchers.IO) {
    runCatching {
        val file = shotFile(app, index)
        val part = java.io.File(file.path + ".part")
        part.outputStream().use { bitmap.compress(android.graphics.Bitmap.CompressFormat.JPEG, 88, it) }
        part.renameTo(file)
        java.io.File(file.path + ".tint").writeText(tint?.joinToString(",") ?: "")
    }
}

private fun loadShot(app: StillApp, index: Int): Pair<ImageBitmap, List<Int>?>? = runCatching {
    val file = shotFile(app, index)
    if (!file.exists()) return null
    val bitmap = android.graphics.BitmapFactory.decodeFile(file.path, android.graphics.BitmapFactory.Options().apply { inPreferredConfig = android.graphics.Bitmap.Config.RGB_565 }) ?: return null
    bitmap.prepareToDraw()
    val tint = java.io.File(file.path + ".tint").takeIf { it.exists() }?.readText()
        ?.split(",")?.mapNotNull { it.trim().toIntOrNull() }?.takeIf { it.size == EDGE_STOPS }
    bitmap.asImageBitmap() to tint
}.getOrNull()

/** How many colours the status bar carries across the page's top edge. */
private const val EDGE_STOPS = 12

/**
 * The colours along a page's top edge, left to right: each stop is the
 * average of its twelfth of the width over the first rows, so a flat header
 * gives one colour, a glow or gradient carries across, and a photo's edge
 * gives its own soft colours rather than a band that does not belong.
 * Pixels the page has not painted yet (clear) do not count: they would read
 * as black and put a dark band over a light page.
 */
private fun topEdge(bitmap: android.graphics.Bitmap, plain: Boolean): List<Int>? = runCatching {
    val w = bitmap.width
    if (w < EDGE_STOPS * 2 || bitmap.height < 8) return null
    val stops = stopsOf(EDGE_STOPS, { x, y -> bitmap.getPixel(x, y) }, { stop -> (stop * w / EDGE_STOPS) until ((stop + 1) * w / EDGE_STOPS) step 3 }, intArrayOf(1, 3, 5).asIterable()) ?: return null
    if (!plain) return stops
    // Part way down a page the edge cuts through whatever is there: the most usual colour, not stripes of it.
    val usual = stops.sortedBy { 77 * ((it shr 16) and 0xFF) + 150 * ((it shr 8) and 0xFF) + 29 * (it and 0xFF) }[stops.size / 2]
    List(EDGE_STOPS) { usual }
}.getOrNull()

/** Averages per stop over the given columns and rows, leaving out clear pixels; null when nothing is painted. */
private inline fun stopsOf(stops: Int, pixel: (Int, Int) -> Int, columns: (Int) -> Iterable<Int>, rows: Iterable<Int>): List<Int>? {
    val out = IntArray(stops)
    var painted = 0
    for (stop in 0 until stops) {
        var r = 0; var g = 0; var b = 0; var n = 0
        for (y in rows) for (x in columns(stop)) {
            val p = pixel(x, y)
            if ((p ushr 24) < 16) continue
            r += (p shr 16) and 0xFF; g += (p shr 8) and 0xFF; b += p and 0xFF; n++
        }
        if (n == 0) { out[stop] = 0; continue }
        painted++
        out[stop] = (0xFF shl 24) or ((r / n) shl 16) or ((g / n) shl 8) or (b / n)
    }
    if (painted == 0) return null
    // A stop with nothing painted takes its nearest painted neighbour.
    for (stop in 0 until stops) if (out[stop] == 0) out[stop] = (1 until stops).firstNotNullOf { d -> listOf(stop - d, stop + d).firstOrNull { it in 0 until stops && out[it] != 0 }?.let { out[it] } }
    return out.toList()
}

/** How light (0 to 1) the first [rows] rows are right behind the clock and the icons; the page's margins beside them do not count. */
private fun lightOf(bitmap: android.graphics.Bitmap, rows: Int): Float? = runCatching {
    val w = bitmap.width
    val h = rows.coerceAtMost(bitmap.height)
    var sum = 0L
    var n = 0
    for (y in h / 4 until maxOf(h / 4 + 1, h - h / 4) step maxOf(1, h / 8)) for (x in 0 until w step maxOf(1, w / 48)) {
        val at = (x + 0.5f) / w
        if (at !in 0.06f..0.2f && at !in 0.82f..0.95f) continue
        val p = bitmap.getPixel(x, y)
        if ((p ushr 24) < 16) continue
        sum += 77 * ((p shr 16) and 0xFF) + 150 * ((p shr 8) and 0xFF) + 29 * (p and 0xFF)
        n++
    }
    if (n == 0) null else sum / (n * 65280f)
}.getOrNull()

/** Two limits, so a busy picture passing by does not make the clock flicker. */
private fun brightness(light: Float, was: Boolean?): Boolean = when {
    light > 0.62f -> true
    light < 0.52f -> false
    else -> was ?: (light > 0.57f)
}

/**
 * How Gecko's own text magnifier reaches the surface a page is drawn on, looked up once
 * (GeckoView has no public getter). Asked before the page's compositor is ready, as at the
 * app's start with a page open, Gecko's native side crashes: so that is asked first.
 */
private val pageSurface: ((GeckoSession) -> android.view.Surface?)? by lazy {
    runCatching {
        val compositor = GeckoSession::class.java.getDeclaredField("mCompositor").apply { isAccessible = true }
        val ready = compositor.type.getDeclaredMethod("isReady").apply { isAccessible = true }
        val surface = compositor.type.getDeclaredMethod("getMagnifiableSurface").apply { isAccessible = true }
        val find = { session: GeckoSession ->
            val it = compositor.get(session)
            if (ready.invoke(it) == true) surface.invoke(it) as? android.view.Surface else null
        }
        find
    }.getOrNull()
}

/**
 * The page as it stands on the screen, or its [part], copied into [into] by the GPU and
 * scaled to fit. Gecko's own capturePixels() draws the page once more for it, and hands over
 * pictures with their lower part missing while the page reaches up behind the clock.
 */
private suspend fun copyPage(view: GeckoView, part: android.graphics.Rect?, into: android.graphics.Bitmap): android.graphics.Bitmap? {
    val find = pageSurface ?: return null
    val session = view.session ?: return null
    val surface = runCatching { find(session) }.getOrNull()
    if (surface == null || !surface.isValid) return null
    return suspendCancellableCoroutine { done ->
        runCatching {
            android.view.PixelCopy.request(surface, part, into, { result ->
                done.resume(into.takeIf { result == android.view.PixelCopy.SUCCESS })
            }, view.handler ?: android.os.Handler(android.os.Looper.getMainLooper()))
        }.onFailure { done.resume(null) }
    }
}

/** [lightOf] the page's top [rows] rows as they are right now, shrunk on the GPU into [into]. */
private suspend fun liveLight(view: GeckoView, rows: Int, into: android.graphics.Bitmap): Float? {
    if (view.width < into.width || view.height < rows) return null
    val shot = withTimeoutOrNull(120) { copyPage(view, android.graphics.Rect(0, 0, view.width, rows), into) } ?: return null
    return lightOf(shot, shot.height)
}

/**
 * An open place's start page: Still's mark over one search box. Tapping the
 * box (or the + of an open place) lifts that same box to the top on a spring
 * while the mark rides up and fades, and the keyboard comes with it; under it
 * your sites wait as tiles, and typing turns them into suggestions. Back, or a
 * tap on the empty space, lets it settle again.
 */
@Composable
private fun StartPage(
    app: StillApp,
    searching: Boolean = false,
    onSearching: (Boolean) -> Unit = {},
    onGo: (String) -> Unit = {},
    onPair: () -> Unit = {},
    /** A picture of the page for the strip: it moves like the real one, but never takes the keyboard or a touch. */
    standIn: Boolean = false,
    /** A swipe's action by its name in contracts/gestures.json (page.swipeUp, page.swipeDown). */
    onAction: (String) -> Unit = {},
) {
    val t = LocalStill.current
    // What the page shows, in which order (contracts/layouts.json, newtab.sections), and its swipes.
    val sections = phoneLayout().sections
    val gesture = gestures()
    val swipeUp = gesture("page.swipeUp")
    val swipeDown = gesture("page.swipeDown")
    // Still's own swipe up lifts the search with the thumb; another action acts when let go.
    val liftUp = swipeUp == "editAddress"
    val boxView = LocalView.current
    val focus = remember { FocusRequester() }
    val focusManager = LocalFocusManager.current
    val keyboard = LocalSoftwareKeyboardController.current
    val view = androidx.compose.ui.platform.LocalView.current
    var field by remember { mutableStateOf(TextFieldValue("")) }
    // Starts from rest even when the page arrives already searching, so the lift always plays.
    val lift = remember { Animatable(0f) }

    // The keyboard goes with the box, every way the box can settle. Focus
    // leaves the field before the field is switched off (a switched-off
    // field that still holds focus kept the keyboard up), and the window is
    // asked directly as well as through Compose.
    fun dropKeyboard() {
        if (standIn) return
        focusManager.clearFocus(force = true)
        keyboard?.hide()
        view.windowInsetsController?.hide(android.view.WindowInsets.Type.ime())
        (view.context.getSystemService(android.content.Context.INPUT_METHOD_SERVICE) as? android.view.inputmethod.InputMethodManager)
            ?.hideSoftInputFromWindow(view.windowToken, 0)
    }
    fun settle() { dropKeyboard(); onSearching(false) }

    LaunchedEffect(searching) {
        if (searching) {
            // What was typed before stays, with the cursor at its end.
            field = field.copy(selection = androidx.compose.ui.text.TextRange(field.text.length))
            if (!standIn) focus.requestFocus()
            lift.animateTo(1f, StillTokens.dropSpring.spec())
        } else {
            // Settling keeps the words: the box at rest still shows them.
            dropKeyboard()
            lift.animateTo(0f, StillTokens.roomSpring.spec())
        }
    }
    // Swipes follow the thumb. At rest, a swipe up carries the box toward
    // the top as far as the finger goes, with a firmer tap where letting go
    // will finish the lift (and again if it is pulled back short); a swipe
    // down only stretches the page on an elastic, heavier the further it
    // goes, and it springs back with a tick. No buzz while dragging.
    // Lifted, a swipe down (or a list pulled past its top) brings the box
    // down with the finger the same way, and past the line it settles.
    val searchingNow by androidx.compose.runtime.rememberUpdatedState(searching)
    val liftUpNow by androidx.compose.runtime.rememberUpdatedState(liftUp)
    val swipeUpNow by androidx.compose.runtime.rememberUpdatedState(swipeUp)
    val swipeDownNow by androidx.compose.runtime.rememberUpdatedState(swipeDown)
    val scope = androidx.compose.runtime.rememberCoroutineScope()
    val feel = rememberFeel()
    val density = androidx.compose.ui.platform.LocalDensity.current
    // Down from rest: how far the page gives (px), on an elastic.
    val pull = remember { Animatable(0f) }
    // How far the box travels between rest and the top (px), from the layout below.
    val travel = remember { FloatArray(1) { 1f } }
    val give = with(density) { 120.dp.toPx() }
    // One gesture's haptic state: which side of the line it is.
    class Drag { var past = false; var moved = 0f }
    val drag = remember { Drag() }
    val lineUp = 0.3f      // a lift past this finishes
    val lineDown = 0.7f    // a settle below this finishes

    fun begin() { drag.past = false; drag.moved = 0f }

    // Lifted and pulled down by [down] px: the box comes with the finger.
    fun settleBy(down: Float) {
        if (!searchingNow) return
        val p = (1f - down.coerceAtLeast(0f) / travel[0]).coerceIn(0f, 1f)
        scope.launch { lift.snapTo(p) }
        val past = p < lineDown
        if (past != drag.past) { drag.past = past; if (past) feel.arm() else feel.disarm() }
        // Brought all the way down by hand: it has settled, whether or not the
        // finger's release ever reaches us (a list under the finger can let go
        // of the drag without a fling).
        if (p <= 0.02f && searchingNow) settle()
    }

    // Back brings the lifted search down with the swipe, then settles it.
    BackFollow(
        enabled = searching && !standIn,
        onProgress = { lift.snapTo(1f - it * (1f - lineDown)) },
        onCancel = { scope.launch { lift.animateTo(1f, StillTokens.dropSpring.spec()) } },
        onBack = { settle() },
    )

    fun endSettle(velocity: Float) {
        // A quick flick can settle before the line was crossed by hand: it still clicks.
        if (lift.value < lineDown || velocity > 900f) { if (!drag.past) feel.arm(); settle() }
        else scope.launch { lift.animateTo(1f, StillTokens.dropSpring.spec(), initialVelocity = -velocity / travel[0]) }
    }

    val pullBack = remember {
        object : androidx.compose.ui.input.nestedscroll.NestedScrollConnection {
            var pulled = 0f
            override fun onPreScroll(available: Offset, source: androidx.compose.ui.input.nestedscroll.NestedScrollSource): Offset {
                if (!searchingNow) { pulled = 0f; return Offset.Zero }
                // Pushed back up while pulled: the box goes back first, then the list scrolls.
                if (pulled <= 0f || available.y >= 0f || source != androidx.compose.ui.input.nestedscroll.NestedScrollSource.UserInput) return Offset.Zero
                val take = maxOf(available.y, -pulled)
                pulled += take
                settleBy(pulled)
                return Offset(0f, take)
            }
            override fun onPostScroll(consumed: Offset, available: Offset, source: androidx.compose.ui.input.nestedscroll.NestedScrollSource): Offset {
                if (!searchingNow) { pulled = 0f; return Offset.Zero }
                if (available.y <= 0f || source != androidx.compose.ui.input.nestedscroll.NestedScrollSource.UserInput) return Offset.Zero
                if (pulled == 0f) begin()
                pulled += available.y
                settleBy(pulled)
                return Offset(0f, available.y)
            }
            override suspend fun onPreFling(available: androidx.compose.ui.unit.Velocity): androidx.compose.ui.unit.Velocity {
                if (pulled <= 0f) return androidx.compose.ui.unit.Velocity.Zero
                pulled = 0f
                endSettle(available.y)
                return available
            }
        }
    }
    val paired = app.sync.paired
    // A pack's picture for the new tab page (background/newtab), under as much canvas as the words need.
    StillBackground("newtab", Modifier.fillMaxSize()) {
    androidx.compose.foundation.layout.BoxWithConstraints(
        Modifier
            .fillMaxSize()
            .nestedScroll(pullBack)
            .pointerInput(standIn) {
                if (standIn) return@pointerInput
                val tracker = androidx.compose.ui.input.pointer.util.VelocityTracker()
                var lifting = false
                detectVerticalDragGestures(
                    onDragStart = { begin(); tracker.resetTracking(); lifting = searchingNow },
                    onVerticalDrag = { change, dy ->
                        change.consume()
                        tracker.follow(change)
                        drag.moved += dy
                        val moved = drag.moved
                        if (lifting) settleBy(moved)
                        else if (moved < 0f && !liftUpNow) {
                            // Up, when up is not the lift: the page gives on an elastic, and arms
                            // past half of it when the swipe does something.
                            scope.launch { lift.snapTo(0f) }
                            val r = give * moved / (give - moved)
                            scope.launch { pull.snapTo(r) }
                            val past = swipeUpNow != null && -r > give * 0.5f
                            if (past != drag.past) { drag.past = past; if (past) feel.arm() else feel.disarm() }
                        } else if (moved < 0f) {
                            // Up from rest: the box rises with the finger, resisting past the top.
                            scope.launch { pull.snapTo(0f) }
                            val raw = -moved / travel[0]
                            val p = if (raw <= 1f) raw else 1f + (raw - 1f) * 0.15f
                            scope.launch { lift.snapTo(p) }
                            val past = raw > lineUp
                            if (past != drag.past) { drag.past = past; if (past) feel.arm() else feel.disarm() }
                        } else {
                            // Down from rest: the page gives on an elastic, and arms past half
                            // of it when the swipe does something (page.swipeDown).
                            scope.launch { lift.snapTo(0f) }
                            val r = give * moved / (moved + give)
                            scope.launch { pull.snapTo(r) }
                            val past = swipeDownNow != null && r > give * 0.5f
                            if (past != drag.past) { drag.past = past; if (past) feel.arm() else feel.disarm() }
                        }
                    },
                    onDragEnd = {
                        val v = tracker.calculateVelocity().y
                        when {
                            lifting -> endSettle(v)
                            drag.moved < 0f && !liftUpNow -> {
                                val go = swipeUpNow?.takeIf { drag.past || v < -900f }
                                scope.launch { pull.animateTo(0f, androidx.compose.animation.core.spring(dampingRatio = 0.42f, stiffness = 420f)) }
                                if (go != null) { if (!drag.past) feel.arm(); onAction(go) } else feel.tick()
                            }
                            drag.moved < 0f -> {
                                if (lift.value > lineUp || v < -900f) {
                                    if (!drag.past) feel.arm()
                                    onSearching(true)
                                } else scope.launch { lift.animateTo(0f, StillTokens.roomSpring.spec(), initialVelocity = -v / travel[0]) }
                            }
                            else -> {
                                // Back up with a little bounce, and a tick as it lets go; past the
                                // line (or flicked) it does what page.swipeDown says.
                                val go = swipeDownNow?.takeIf { drag.past || v > 900f }
                                if (go != null) { if (!drag.past) feel.arm(); onAction(go) } else feel.tick()
                                scope.launch { pull.animateTo(0f, androidx.compose.animation.core.spring(dampingRatio = 0.42f, stiffness = 420f)) }
                            }
                        }
                    },
                    onDragCancel = {
                        scope.launch { pull.animateTo(0f, StillTokens.roomSpring.spec()) }
                        scope.launch { lift.animateTo(if (searchingNow) 1f else 0f, StillTokens.roomSpring.spec()) }
                    },
                )
            }
    ) {
        val k = lift.value
        // Keep the entire head centred above the slots while the field follows the thumb.
        val head = 52.dp + (maxHeight * 0.028f).coerceIn(12.dp, 26.dp)
        // At rest the sections stand in their order, centred together: the name, the search
        // (with Connect to Home under it while not paired) and your sites.
        val sites = remember(app.store.version) { quickSites(app) }
        val siteRows = if ("sites" in sections) minOf(2, (sites.size + 3) / 4) else 0
        val sitesHeight = if (siteRows == 0) 0.dp else TileHeight * siteRows + 6.dp * (siteRows - 1) + 14.dp
        val shown = sections.filter { it == "search" || it == "brand" || (it == "sites" && siteRows > 0) }
        // The name keeps its room under it; set after another section it gets the same room above it too.
        val brandRoom = head - 52.dp
        val brandAfter = shown.indexOf("brand") > 0
        fun heightOf(section: String) = when (section) {
            "brand" -> if (brandAfter) head + brandRoom else head
            "search" -> SearchHeight + if (paired) 0.dp else 54.dp
            else -> sitesHeight
        }
        val restHeight = shown.fold(0.dp) { sum, it -> sum + heightOf(it) }
        val stackTop = ((maxHeight - 120.dp - restHeight) / 2).coerceAtLeast(16.dp)
        val at = HashMap<String, androidx.compose.ui.unit.Dp>()
        shown.fold(stackTop) { y, it -> at[it] = if (it == "brand" && brandAfter) y + brandRoom else y; y + heightOf(it) }
        val restTop = at.getValue("search")
        travel[0] = with(density) { (restTop - 10.dp).toPx() }.coerceAtLeast(1f)
        val top = androidx.compose.ui.unit.lerp(restTop, 10.dp, k) + with(density) { pull.value.toDp() }
        val rest = (1f - k * 1.7f).coerceIn(0f, 1f)

        // The empty space puts the search away when nothing is typed.
        if (searching && !standIn) Box(Modifier.fillMaxSize().clickable(remember { MutableInteractionSource() }, null) {
            if (field.text.isBlank()) settle()
        })

        at["brand"]?.let { brandAt ->
            SearchBrand(
                Modifier.align(Alignment.TopCenter).offset(y = top + (brandAt - restTop)).graphicsLayer {
                    alpha = rest
                    scaleX = 1f - 0.18f * k; scaleY = scaleX
                }
            )
        }
        // Your sites at rest, where the order puts them; lifted, they wait under the box as before.
        val sitesAt = at["sites"]
        if (sitesAt != null && rest > 0.01f && !standIn) Box(
            Modifier.fillMaxWidth().offset(y = top + (sitesAt - restTop) + 7.dp).height(sitesHeight - 14.dp)
                .padding(horizontal = 14.dp).graphicsLayer { alpha = rest },
        ) { SiteTiles(app, onGo) }

        SearchPill(
            Modifier.align(Alignment.TopCenter).offset(y = top)
                .padding(horizontal = 16.dp).widthIn(max = SearchWidth).fillMaxWidth().height(SearchHeight)
                .then(if (searching || standIn) Modifier else Modifier.stillClickable(null, null) {
                    onSearching(true)
                }),
            focused = searching,
        ) {
            Box(Modifier.weight(1f)) {
                if (field.text.isEmpty()) SearchPlaceholder()
                BasicTextField(
                    value = field,
                    onValueChange = { field = it },
                    enabled = searching && !standIn,
                    singleLine = true,
                    textStyle = SearchTyped.copy(color = t.c.text),
                    cursorBrush = SolidColor(t.c.text),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Go, autoCorrectEnabled = false),
                    keyboardActions = KeyboardActions(onGo = { if (field.text.isNotBlank()) onGo(addressFor(app, field.text)) }),
                    modifier = Modifier.fillMaxWidth().focusRequester(focus),
                )
            }
            if (searching) RoundButton(
                StillGlyph.Close, stringResource(R.string.cancel),
                { if (field.text.isNotEmpty()) { field = TextFieldValue(""); focus.requestFocus() } else settle() },
                size = 36.dp, fill = Color.Transparent, tint = t.c.muted,
            )
        }

        if (!paired && rest > 0f) Box(
            Modifier.fillMaxWidth().offset(y = top + SearchHeight + 14.dp).graphicsLayer { alpha = rest },
            contentAlignment = Alignment.Center,
        ) { PillButton(stringResource(R.string.pair_computer), onPair, height = 40.dp) }

        // Under the risen box: your sites, then suggestions as you type.
        if (k > 0.01f || searching) Box(
            Modifier
                .fillMaxSize()
                .padding(top = top + SearchHeight + 14.dp, start = 14.dp, end = 14.dp)
                .imePadding()
                .graphicsLayer { alpha = ((k - 0.35f) / 0.65f).coerceIn(0f, 1f); translationY = (1f - k) * 24.dp.toPx() },
        ) {
            if (field.text.isNotBlank()) Suggestions(app, field.text, onOpen = onGo, onSearch = { onGo(addressFor(app, it)) }, onFind = null)
            else SiteTiles(app, onGo)
        }
    }
    }
}

/** One site tile's height: its 56 dp icon, the name under it and the padding round both. */
private val TileHeight = 98.dp

/** Your sites as tiles: bookmarks first, then the sites you open most (from every device). */
@Composable
private fun SiteTiles(app: StillApp, onOpen: (String) -> Unit) {
    val t = LocalStill.current
    val sites = remember(app.store.version) { quickSites(app) }
    if (sites.isEmpty()) return
    androidx.compose.foundation.lazy.grid.LazyVerticalGrid(
        columns = androidx.compose.foundation.lazy.grid.GridCells.Fixed(4),
        modifier = Modifier.fillMaxSize(),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        items(sites.size) { i ->
            val (url, name) = sites[i]
            val host = runCatching { android.net.Uri.parse(url).host.orEmpty() }.getOrDefault("").removePrefix("www.")
            // Just the site's own icon, large, and its name: no card around it.
            Column(
                Modifier.pressRow(RoundedCornerShape(18.dp)) { onOpen(url) }.padding(vertical = 10.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Box(Modifier.size(56.dp), contentAlignment = Alignment.Center) { SiteIcon(host, url, t.c.muted, 56) }
                Spacer(Modifier.height(6.dp))
                BasicText(name, style = Type.small.copy(color = t.c.text.copy(alpha = 0.8f)), maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(horizontal = 4.dp))
            }
        }
    }
}

/** Up to eight sites: bookmarked ones first, then the most opened. */
private fun quickSites(app: StillApp): List<Pair<String, String>> {
    val out = LinkedHashMap<String, Pair<String, String>>()
    fun hostOf(url: String) = runCatching { android.net.Uri.parse(url).host.orEmpty() }.getOrDefault("").removePrefix("www.")
    fun nameOf(host: String, title: String) = title.replace(Regex("^\\(\\d+\\+?\\)\\s*"), "").substringBefore(" - ").substringBefore(" | ").trim()
        .takeIf { it.isNotEmpty() && it.length <= 18 } ?: host.substringBefore('.').replaceFirstChar { it.uppercase() }
    app.store.bookmarks.values.filter { it.kind == "bookmark" && it.url?.startsWith("http") == true }.sortedByDescending { it.added }.forEach { mark ->
        val host = hostOf(mark.url!!)
        if (host.isNotEmpty() && host !in out) out[host] = mark.url to nameOf(host, mark.title)
    }
    val counts = HashMap<String, Int>()
    val titles = HashMap<String, String>()
    for (visit in app.store.history) {
        if (!visit.url.startsWith("http")) continue
        val host = hostOf(visit.url).ifEmpty { continue }
        counts[host] = (counts[host] ?: 0) + 1
        val path = runCatching { android.net.Uri.parse(visit.url).encodedPath.orEmpty() }.getOrDefault("")
        if ((path.isEmpty() || path == "/") && visit.title.isNotBlank()) titles[host] = visit.title
    }
    counts.entries.sortedByDescending { it.value }.forEach { (host, _) ->
        if (host !in out) out[host] = "https://$host/" to nameOf(host, titles[host].orEmpty())
    }
    return out.values.take(8)
}

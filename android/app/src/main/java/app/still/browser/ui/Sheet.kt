@file:OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)

package app.still.browser.ui

import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.draw.clipToBounds
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.roundToInt
import kotlin.math.sign
import androidx.compose.foundation.verticalScroll
import android.content.Intent
import android.text.format.DateUtils
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.Color
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.asComposeRenderEffect
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.layout.positionInParent
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.positionInWindow
import androidx.compose.foundation.horizontalScroll
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.still.browser.BuildConfig
import app.still.browser.R
import app.still.browser.StillApp
import app.still.browser.data.Visit
import app.still.browser.web.Slot
import app.still.browser.web.LocalSearch
import app.still.browser.web.StillSearch
import app.still.browser.web.OnDeviceModel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

/** What the address field turns into a page: an address, or a search. */
/** An address typed in, or null when the words are a search. */
fun addressIn(text: String): String? {
    val t = text.trim()
    if (t.isEmpty()) return null
    if (Regex("^[a-zA-Z][a-zA-Z0-9+.-]*://").containsMatchIn(t) || t.startsWith("about:")) return t
    if (!t.contains(' ') && (t.contains('.') || t.startsWith("localhost")) && !t.endsWith('.')) return "https://$t"
    return null
}

/** Where the words in the field go: the address, or a search with the chosen engine. */
fun addressFor(app: StillApp, text: String): String =
    StillSearch.utility(app, text) ?: addressIn(text) ?: if (text.isBlank()) "about:blank" else StillSearch.urlFor(app, text.trim())

/**
 * The sheet that rises from the bar: Bookmarks, History and Settings at the
 * top, and at the bottom, under the thumb, the address bar: the lit slot,
 * widened in place. Tap the bar to type (the lists turn into suggestions
 * from bookmarks and history, from every device, nearest the bar); hold it
 * and the page's actions rise above it: share, protection, copy and close.
 */
@Composable
fun AddressSheet(
    app: StillApp,
    slot: Slot,
    startTab: Int,
    onGo: (String) -> Unit,
    onOpen: (String) -> Unit,
    /** Put the sheet away (after a reload). */
    onClose: () -> Unit,
    /** Close this slot (the caller offers Undo). */
    onCloseSlot: (Int) -> Unit,
    onPair: () -> Unit,
    /** Find the words on the page instead of going anywhere. */
    onFind: ((String) -> Unit)? = null,
    /** The page's site protection: tracking protection and the ad blocker. */
    onProtection: (() -> Unit)? = null,
    /** A short line in Still's toast. */
    onNotice: (Notice) -> Unit = {},
    /** Where the bar widens from while the sheet rises. */
    morph: BarMorph = BarMorph.None,
    /** The neighbouring shown slot (+1 next, -1 previous), for swiping the bottom bar. */
    neighbour: (dir: Int) -> Slot? = { null },
    /** Switch the active slot while keeping the sheet open. */
    onSelectSlot: (Int) -> Unit = {},
    /** Non-zero counter asking the sheet to land on Settings scrolled to Updates. */
    updatesJump: Int = 0,
) {
    val t = LocalStill.current
    val context = LocalContext.current
    val view = androidx.compose.ui.platform.LocalView.current
    val feel = rememberFeel()
    val density = androidx.compose.ui.platform.LocalDensity.current
    val store = app.store
    store.version // redraw on changes
    val page = !slot.empty
    // A Still Search page shows what was searched, not its inner address.
    fun urlFor(s: Slot) = if (s.empty) "" else StillSearch.utilityName(app, s.url) ?: StillSearch.queryOf(s.url) ?: s.url
    val shownUrl = urlFor(slot)
    var field by remember { mutableStateOf(TextFieldValue(shownUrl, TextRange(0, shownUrl.length))) }
    var focused by remember { mutableStateOf(false) }
    LaunchedEffect(slot.index, shownUrl) {
        if (!focused) field = TextFieldValue(shownUrl, TextRange(0, shownUrl.length))
    }
    // Bookmarks, History and Settings are pages side by side: swipe between
    // them, or pick one above; the pill rides along with the swipe.
    val pages = androidx.compose.foundation.pager.rememberPagerState(initialPage = startTab.coerceIn(0, 2)) { 3 }
    val pageScope = rememberCoroutineScope()
    val pageHaptics = androidx.compose.ui.platform.LocalHapticFeedback.current
    var pageAnimJob by remember { mutableStateOf<kotlinx.coroutines.Job?>(null) }
    var settledTarget by remember { mutableIntStateOf(startTab.coerceIn(0, 2)) }
    var pagerDragging by remember { mutableStateOf(false) }
    var tickedPage by remember { mutableIntStateOf(startTab.coerceIn(0, 2)) }
    val bookmarksScroll = androidx.compose.foundation.lazy.rememberLazyListState()
    val historyScroll = androidx.compose.foundation.lazy.rememberLazyListState()
    val settingsScroll = androidx.compose.foundation.rememberScrollState()
    val activeListScrolling by androidx.compose.runtime.rememberUpdatedState {
        when (pages.currentPage) {
            0 -> bookmarksScroll.isScrollInProgress
            1 -> historyScroll.isScrollInProgress
            else -> settingsScroll.isScrollInProgress
        }
    }
    fun slideToPage(target: Int, spec: androidx.compose.animation.core.AnimationSpec<Float> = tween(StillTokens.segmentSlideMs, easing = StillTokens.easeInOut)) {
        val clamped = target.coerceIn(0, 2)
        settledTarget = clamped
        tickedPage = clamped
        pageAnimJob?.cancel()
        pageAnimJob = pageScope.launch { pages.animateScrollToPage(clamped, animationSpec = spec) }
    }
    // A swipe across the pages ticks once as each new page takes over.
    LaunchedEffect(pages) {
        androidx.compose.runtime.snapshotFlow { pages.currentPage }.collect { now ->
            if (pagerDragging && now != tickedPage) {
                pageHaptics.performHapticFeedback(androidx.compose.ui.hapticfeedback.HapticFeedbackType.SegmentTick)
                tickedPage = now
            } else if (!pagerDragging && !pages.isScrollInProgress) {
                settledTarget = now
                tickedPage = now
            }
        }
    }
    val focus = remember { FocusRequester() }
    val typing = focused && field.text.isNotBlank() && field.text != shownUrl
    val keyboardUp = WindowInsets.isImeVisible
    val focusManager = LocalFocusManager.current
    val keyboard = LocalSoftwareKeyboardController.current
    // The keyboard put away (back, or its own button) ends typing too.
    var keyboardWasUp by remember { mutableStateOf(false) }
    LaunchedEffect(keyboardUp) {
        if (keyboardWasUp && !keyboardUp) focusManager.clearFocus()
        keyboardWasUp = keyboardUp
    }

    // ---- Holding the bar: the page's actions rise above it.
    var holdOpen by remember { mutableStateOf(false) }
    var hot by remember { mutableIntStateOf(-1) }
    val holdRects = remember { Array(4) { androidx.compose.ui.geometry.Rect.Zero } }
    val canProtect = onProtection != null && slot.url.startsWith("http")
    val shareText = stringResource(R.string.share)
    val protectText = stringResource(R.string.protection_short)
    val copyText = stringResource(R.string.copy_address)
    val closeText = stringResource(R.string.close_page)
    val actions = if (!page) emptyList() else buildList {
        add(HoldAction(Glyph.Share, shareText) {
            context.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, slot.url), null))
        })
        if (canProtect) add(HoldAction(Glyph.Shield, protectText) { onProtection?.invoke() })
        add(HoldAction(Glyph.Copy, copyText) {
            val clip = context.getSystemService(android.content.ClipboardManager::class.java)
            clip?.setPrimaryClip(android.content.ClipData.newPlainText(slot.title, slot.url))
            // Android 13 and later show their own line for the clipboard.
            if (android.os.Build.VERSION.SDK_INT < 33) onNotice(Notice(app.getString(R.string.address_copied)))
        })
        // Closing is the only red, and only here: one deliberate hold away.
        add(HoldAction(Glyph.ClosePage, closeText, danger = true) { onCloseSlot(slot.index) })
    }
    fun hideHold() { holdOpen = false; hot = -1 }
    fun pick(i: Int) {
        val action = actions.getOrNull(i) ?: return
        hideHold()
        if (!action.danger) Haptic.tap(view)
        action.run()
    }
    fun learnt() { if (store.barHolds < 3) { store.barHolds++; store.changed() } }
    // Back puts the actions away before the sheet.
    androidx.activity.compose.BackHandler(enabled = holdOpen) { hideHold() }
    // Settings is not for typing: reaching it puts the keyboard away.
    LaunchedEffect(pages) {
        var last = pages.currentPage
        androidx.compose.runtime.snapshotFlow { pages.currentPage }.collect { now ->
            if (now == 2 && (last != 2 || settledTarget == 2)) {
                focusManager.clearFocus()
                keyboard?.hide()
            }
            last = now
        }
    }
    LaunchedEffect(updatesJump) {
        if (updatesJump == 0) return@LaunchedEffect
        focusManager.clearFocus()
        keyboard?.hide()
        if (pages.currentPage != 2 || settledTarget != 2) slideToPage(2)
    }

    // ---- The star's flight into Bookmarks.
    val flight = remember { androidx.compose.animation.core.Animatable(0f) }
    var flyFrom by remember { mutableStateOf<androidx.compose.ui.geometry.Offset?>(null) }
    val tabsAt = remember { arrayOf(androidx.compose.ui.geometry.Rect.Zero) }
    val landed = remember { androidx.compose.animation.core.Animatable(0f) }
    var rootCoords by remember { mutableStateOf<androidx.compose.ui.layout.LayoutCoordinates?>(null) }
    val mark = if (page) store.bookmarkFor(slot.url) else null

    // ---- Where the bar's place is: its left in the window, its top in the sheet.
    val spot = remember { floatArrayOf(0f, 0f) }
    var spotTop by remember { mutableStateOf(0f) }
    // ---- Swiping the bottom address pill sideways switches slots while the sheet stays open.
    val barSlideX = remember { androidx.compose.animation.core.Animatable(0f) }
    var barWidth by remember { mutableIntStateOf(0) }
    var barSlideTarget by remember { mutableStateOf<Slot?>(null) }
    var barSlideDir by remember { mutableIntStateOf(0) }
    var barSliding by remember { mutableStateOf(false) }
    var barSlideJob by remember { mutableStateOf<kotlinx.coroutines.Job?>(null) }
    var barPendingCommit by remember { mutableStateOf<Int?>(null) }
    val barGapPx = with(density) { 16.dp.toPx() }
    val latestNeighbour by androidx.compose.runtime.rememberUpdatedState(neighbour)
    val latestSelectSlot by androidx.compose.runtime.rememberUpdatedState(onSelectSlot)
    val latestFocused by androidx.compose.runtime.rememberUpdatedState(focused)
    val latestHoldOpen by androidx.compose.runtime.rememberUpdatedState(holdOpen)
    val barSlideActive = barSliding || abs(barSlideX.value) > 0.5f

    fun settleBarSlide() {
        val pending = barPendingCommit
        barSlideJob?.cancel()
        barSlideJob = null
        barPendingCommit = null
        if (pending != null) latestSelectSlot(pending)
        barSlideTarget = null
        barSlideDir = 0
        barSliding = false
        pageScope.launch { barSlideX.snapTo(0f) }
    }

    Box(Modifier.fillMaxSize().then(if (barSlideActive) Modifier.clipToBounds() else Modifier).onGloballyPositioned { rootCoords = it }) {
        Column(Modifier.fillMaxSize().padding(horizontal = 14.dp)) {
            // Grab handle
            Box(Modifier.fillMaxWidth().padding(top = 8.dp, bottom = 10.dp), contentAlignment = Alignment.Center) {
                Box(Modifier.width(36.dp).height(4.dp).clip(RoundedCornerShape(2.dp)).background(t.c.text.copy(alpha = 0.18f)))
            }
            if (typing) {
                // Suggestions sit nearest the bar, the best one right above it.
                Box(Modifier.weight(1f).fillMaxWidth()) { Suggestions(app, field.text, onOpen, { onGo(addressFor(app, it)) }, onFind.takeIf { page }, nearBar = true) }
            } else {
                Segmented(
                    listOf(stringResource(R.string.bookmarks), stringResource(R.string.history), stringResource(R.string.settings)),
                    settledTarget,
                    { i -> slideToPage(i) },
                    Modifier.fillMaxWidth().onGloballyPositioned { tabsAt[0] = it.boundsInWindow() },
                    glyphs = listOf(Glyph.Star, Glyph.History, Glyph.Settings),
                    follow = pages.currentPage + pages.currentPageOffsetFraction,
                )
                Spacer(Modifier.height(10.dp))
                // Directional-lock horizontal pager gesture: never hijacks a fast
                // horizontal-to-vertical swipe while the pager is settling, and lets
                // a clear horizontal flick break out of a coasting vertical list.
                Box(
                    Modifier
                        .weight(1f)
                        .fillMaxWidth()
                        .pointerInput(Unit) {
                            val tracker = VelocityTracker()
                            val flickPx = with(density) { 320.dp.toPx() }
                            awaitEachGesture {
                                val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
                                val vertCoasting = activeListScrolling()
                                val decisionPass = if (vertCoasting) PointerEventPass.Initial else PointerEventPass.Main
                                val slop = viewConfiguration.touchSlop * 0.85f
                                tracker.resetTracking()
                                tracker.addPosition(down.uptimeMillis, down.position)
                                var total = androidx.compose.ui.geometry.Offset.Zero
                                var horizontal = false
                                var deltas: Channel<Float>? = null
                                var dragJob: kotlinx.coroutines.Job? = null
                                var anchor = pages.currentPage
                                try {
                                    while (true) {
                                        val pass = if (horizontal) PointerEventPass.Initial else decisionPass
                                        val event = awaitPointerEvent(pass)
                                        if (event.changes.count { it.pressed } > 1) break
                                        val change = event.changes.firstOrNull { it.id == down.id } ?: break
                                        if (!change.pressed) {
                                            if (horizontal) change.consume()
                                            break
                                        }
                                        val delta = change.positionChange()
                                        if (delta == androidx.compose.ui.geometry.Offset.Zero) continue
                                        total += delta
                                        tracker.addPosition(change.uptimeMillis, change.position)
                                        if (!horizontal) {
                                            if (change.isConsumed) break
                                            if (total.getDistance() < slop) continue
                                            if (abs(total.x) <= abs(total.y) * 1.35f) break
                                            val posNow = pages.currentPage + pages.currentPageOffsetFraction
                                            val canMove = (total.x < 0f && posNow < 2f - 0.001f) || (total.x > 0f && posNow > 0.001f)
                                            if (!canMove) break
                                            horizontal = true
                                            val wasAnimating = pageAnimJob?.isActive == true
                                            anchor = if (wasAnimating) settledTarget else pages.currentPage
                                            tickedPage = pages.currentPage
                                            pageAnimJob?.cancel()
                                            val ch = Channel<Float>(Channel.UNLIMITED)
                                            deltas = ch
                                            pagerDragging = true
                                            dragJob = pageScope.launch {
                                                try {
                                                    pages.scroll(androidx.compose.foundation.MutatePriority.UserInput) {
                                                        for (d in ch) scrollBy(d)
                                                    }
                                                } finally {
                                                    pagerDragging = false
                                                }
                                            }
                                            pageAnimJob = dragJob
                                        }
                                        change.consume()
                                        deltas?.trySend(-delta.x)
                                    }
                                } finally {
                                    deltas?.close()
                                }
                                if (!horizontal) return@awaitEachGesture
                                val vx = tracker.calculateVelocity().x
                                val pos = (pages.currentPage + pages.currentPageOffsetFraction).coerceIn(0f, 2f)
                                val target = when {
                                    vx < -flickPx -> {
                                        val nextFromPos = floor(pos).toInt() + 1
                                        if (total.x < 0f) maxOf(anchor + 1, nextFromPos) else nextFromPos
                                    }
                                    vx > flickPx -> {
                                        val prevFromPos = ceil(pos).toInt() - 1
                                        if (total.x > 0f) minOf(anchor - 1, prevFromPos) else prevFromPos
                                    }
                                    pos - anchor > 0.24f -> maxOf(anchor + 1, pos.roundToInt())
                                    pos - anchor < -0.24f -> minOf(anchor - 1, pos.roundToInt())
                                    else -> pos.roundToInt()
                                }.coerceIn(0, 2)
                                settledTarget = target
                                if (target != tickedPage) {
                                    pageHaptics.performHapticFeedback(androidx.compose.ui.hapticfeedback.HapticFeedbackType.SegmentTick)
                                    tickedPage = target
                                }
                                val activeDrag = dragJob
                                pageAnimJob = pageScope.launch {
                                    activeDrag?.join()
                                    pages.animateScrollToPage(target, animationSpec = StillTokens.dropSpring.spec())
                                }
                            }
                        }
                ) {
                    androidx.compose.foundation.pager.HorizontalPager(
                        pages,
                        Modifier.fillMaxSize(),
                        beyondViewportPageCount = 2,
                        pageSpacing = 14.dp,
                        userScrollEnabled = false,
                    ) { tab ->
                        when (tab) {
                            0 -> BookmarkList(app, onOpen, bookmarksScroll)
                            1 -> HistoryList(app, onOpen, historyScroll)
                            else -> SettingsList(app, onPair, settingsScroll, updatesJump)
                        }
                    }
                }
            }
            Spacer(Modifier.height(10.dp))
            // The bar's place. While the sheet rises the bar is drawn where
            // the slot was, growing to this width (BarMorph). Swiping it
            // sideways slides to the next or previous slot in place.
            Box(
                Modifier
                    .align(Alignment.CenterHorizontally)
                    .padding(horizontal = 2.dp) // The sheet already has 14 dp gutters.
                    .widthIn(max = SearchWidth).fillMaxWidth()
                    .height(SearchHeight)
                    .onSizeChanged { barWidth = it.width }
                    .onGloballyPositioned { c ->
                        spot[0] = c.positionInWindow().x
                        // The column only pads its sides, so its y is the sheet's.
                        spot[1] = c.positionInParent().y
                        spotTop = spot[1]
                    }
                    .pointerInput(Unit) {
                        val tracker = VelocityTracker()
                        awaitEachGesture {
                            val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
                            if (latestFocused || latestHoldOpen || morph.open() < 0.95f || barWidth <= 0) return@awaitEachGesture
                            tracker.resetTracking()
                            tracker.addPosition(down.uptimeMillis, down.position)
                            var horizontal = false
                            var total = androidx.compose.ui.geometry.Offset.Zero
                            while (true) {
                                val event = awaitPointerEvent(PointerEventPass.Initial)
                                if (event.changes.count { it.pressed } > 1) break
                                val change = event.changes.firstOrNull { it.id == down.id } ?: break
                                if (!change.pressed) {
                                    if (horizontal) change.consume()
                                    break
                                }
                                if (!horizontal && (latestFocused || latestHoldOpen)) break
                                total += change.positionChange()
                                tracker.addPosition(change.uptimeMillis, change.position)
                                if (!horizontal) {
                                    if (total.getDistance() < viewConfiguration.touchSlop) continue
                                    if (abs(total.y) > abs(total.x) * 1.15f) break
                                    horizontal = true
                                    settleBarSlide()
                                    barSliding = true
                                }
                                change.consume()
                                val w = barWidth.toFloat()
                                val dir = if (total.x < 0f) 1 else -1
                                val target = latestNeighbour(dir)
                                barSlideDir = dir
                                barSlideTarget = target
                                val shown = if (target != null) {
                                    total.x.coerceIn(-(w + barGapPx), w + barGapPx)
                                } else {
                                    val d = abs(total.x) / w
                                    sign(total.x) * w * 0.14f * d / (d + 0.35f)
                                }
                                pageScope.launch { barSlideX.snapTo(shown) }
                            }
                            if (!horizontal) return@awaitEachGesture
                            val w = barWidth.toFloat()
                            val step = w + barGapPx
                            val dir = if (total.x < 0f) 1 else -1
                            val target = latestNeighbour(dir)
                            val vx = tracker.calculateVelocity().x
                            val progress = (-total.x * dir / w).coerceIn(0f, 1f)
                            val speed = -vx * dir / w
                            val reach = if (target?.empty == true) 0.34f else 0.28f
                            val go = target != null && (progress > reach || (speed > 0.75f && progress > 0.04f))
                            val animated = android.animation.ValueAnimator.areAnimatorsEnabled()
                            barSlideJob?.cancel()
                            barSlideJob = pageScope.launch {
                                if (go && target != null) {
                                    Haptic.segment(view)
                                    hideHold()
                                    if (animated) {
                                        barPendingCommit = target.index
                                        val vSlide = if (dir > 0) vx.coerceAtMost(0f) else vx.coerceAtLeast(0f)
                                        barSlideX.animateTo(-dir * step, StillTokens.stripSpring.spec(), initialVelocity = vSlide)
                                        barPendingCommit = null
                                    }
                                    latestSelectSlot(target.index)
                                    barSlideX.snapTo(0f)
                                } else if (animated) {
                                    barSlideX.animateTo(0f, StillTokens.dropSpring.spec(), initialVelocity = vx.coerceIn(-w * 2f, w * 2f))
                                } else {
                                    barSlideX.snapTo(0f)
                                }
                                barSlideTarget = null
                                barSlideDir = 0
                                barSliding = false
                            }
                        }
                    }
            ) {
                val incoming = barSlideTarget
                if (incoming != null && barSlideDir != 0 && barWidth > 0 && barSlideActive) {
                    val incomingUrl = urlFor(incoming)
                    val incomingStarred = !incoming.empty && store.bookmarkFor(incoming.url) != null
                    Box(
                        Modifier
                            .fillMaxSize()
                            .graphicsLayer { translationX = barSlideX.value + barSlideDir * (barWidth + barGapPx) }
                    ) {
                        PageBarPreview(incoming, incomingUrl, incomingStarred)
                    }
                }
                Box(
                    Modifier
                        .fillMaxSize()
                        .widenFrom(morph) { androidx.compose.ui.geometry.Offset(spot[0], spot[1]) }
                        .graphicsLayer { if (barSlideActive) translationX = barSlideX.value }
                ) {
                    PageBar(
                        slot = slot,
                        shownUrl = shownUrl,
                        field = field,
                        onField = { field = it },
                        focus = focus,
                        focused = focused,
                        onFocused = { now ->
                            if (now == focused) return@PageBar
                            focused = now
                            if (now) {
                                hideHold()
                                // Typing over the address: it is marked, ready to replace.
                                if (field.text == shownUrl) field = field.copy(selection = TextRange(0, field.text.length))
                                // Settings is not for typing; the lists that are slide along.
                                if (pages.currentPage == 2 || settledTarget == 2) slideToPage(0)
                            } else field = TextFieldValue(shownUrl, TextRange(0, shownUrl.length))
                        },
                        onGo = { if (field.text.isNotBlank()) onGo(addressFor(app, field.text)) },
                        morph = morph,
                        starred = mark != null,
                        onStar = { centre ->
                            if (mark != null) {
                                val title = slot.title
                                store.removeBookmark(mark.guid)
                                onNotice(Notice(app.getString(R.string.bookmark_removed), app.getString(R.string.undo)) { store.addBookmark(slot.url, title) })
                            } else {
                                store.addBookmark(slot.url, slot.title)
                                // A small star flies up into Bookmarks.
                                flyFrom = centre
                                pageScope.launch {
                                    flight.snapTo(0f)
                                    flight.animateTo(1f, tween(620, easing = StillTokens.easeDrawer))
                                    flyFrom = null
                                    feel.tick()
                                    landed.snapTo(1f)
                                    landed.animateTo(0f, tween(1200, easing = StillTokens.easeOut))
                                }
                            }
                        },
                        onReload = { slot.session?.reload(); onClose() },
                        actions = actions,
                        onHoldStart = {
                            feel.longPress()
                            holdOpen = true
                            hot = -1
                            learnt()
                        },
                        onHoldMove = { at ->
                            val now = hotAt(at, holdRects, actions.size, with(density) { 40.dp.toPx() })
                            if (now != hot) { if (now >= 0) Haptic.segment(view); hot = now }
                        },
                        onHoldEnd = { at ->
                            val now = at?.let { hotAt(it, holdRects, actions.size, with(density) { 40.dp.toPx() }) } ?: -1
                            // Slid onto one and let go: it runs. Let go on the bar: they stay for a tap.
                            if (now >= 0) pick(now) else hot = -1
                        },
                        onIconTap = { if (holdOpen) hideHold() else { holdOpen = true; learnt() } },
                    )
                }
            }
            // Until the hold is learnt, one quiet line says it is there.
            if (page && !focused && store.barHolds < 3) BasicText(
                stringResource(if (canProtect) R.string.bar_hold_hint else R.string.bar_hold_hint_plain),
                Modifier.fillMaxWidth().padding(top = 6.dp),
                style = Type.small.copy(color = t.c.muted.copy(alpha = t.c.muted.alpha * 0.8f), fontSize = 11.5.sp, textAlign = androidx.compose.ui.text.style.TextAlign.Center),
                maxLines = 1, overflow = TextOverflow.Ellipsis,
            )
            Spacer(Modifier.height(10.dp))
        }

        // The hold: what is above the bar dims, and the actions rise over it.
        if (page) {
            val dim by androidx.compose.animation.core.animateFloatAsState(if (holdOpen) 1f else 0f, tween(if (holdOpen) StillTokens.peekEnterMs else StillTokens.pressOutMs, easing = StillTokens.easeOutStrong), label = "dim")
            if (dim > 0f || holdOpen) Box(
                Modifier
                    .fillMaxWidth()
                    .height(with(density) { spotTop.toDp() })
            ) {
                Box(
                    Modifier
                        .fillMaxSize()
                        .graphicsLayer { alpha = dim }
                        .background(t.scrim.copy(alpha = 0.55f))
                        .then(if (holdOpen) Modifier.clickable(remember { androidx.compose.foundation.interaction.MutableInteractionSource() }, null) { hideHold() } else Modifier)
                )
                HoldRow(actions, holdOpen, hot, holdRects, onPick = { pick(it) }, Modifier.align(Alignment.BottomCenter).padding(horizontal = 14.dp).padding(bottom = 14.dp))
            }
        }

        // The star on its way, and the +1 where it lands.
        val root = rootCoords
        val from = flyFrom
        if (root != null && root.isAttached && tabsAt[0].width > 0f) {
            val tabs = tabsAt[0]
            val end = root.windowToLocal(androidx.compose.ui.geometry.Offset(tabs.left + tabs.width / 6f, tabs.center.y))
            if (from != null) {
                val start = root.windowToLocal(from)
                val bend = with(density) { 30.dp.toPx() }
                Box(Modifier.graphicsLayer {
                    val k = flight.value
                    val mid = androidx.compose.ui.geometry.Offset((start.x + end.x) / 2f + bend, (start.y + end.y) / 2f)
                    val u = 1f - k
                    val x = u * u * start.x + 2 * u * k * mid.x + k * k * end.x
                    val y = u * u * start.y + 2 * u * k * mid.y + k * k * end.y
                    val half = 8.dp.toPx()
                    translationX = x - half
                    translationY = y - half
                    val s = 1f + 0.2f * kotlin.math.sin(k * Math.PI.toFloat()) - 0.4f * k * k
                    scaleX = s
                    scaleY = s
                    alpha = 1f - 0.8f * k * k
                }) { GlyphIcon(Glyph.StarFilled, t.c.text, 16.dp) }
            }
            if (landed.value > 0f) BasicText(
                "+1",
                Modifier.graphicsLayer {
                    translationX = end.x + 12.dp.toPx()
                    translationY = end.y - 18.dp.toPx() - (1f - landed.value) * 6.dp.toPx()
                    alpha = landed.value
                },
                style = Type.small.copy(color = t.c.changed, fontWeight = androidx.compose.ui.text.font.FontWeight(650), fontSize = 11.sp),
            )
        }
    }
}

@Composable
private fun Row42(title: String, detail: String, device: String? = null, deviceKind: String? = null, onClick: () -> Unit) {
    val t = LocalStill.current
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 52.dp)
            .pressRow(RoundedCornerShape(16.dp), onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 7.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        SiteIcon(runCatching { android.net.Uri.parse(detail).host ?: "" }.getOrDefault("").removePrefix("www."), detail, t.c.muted, 28)
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            BasicText(title, style = Type.body.copy(color = t.c.text), maxLines = 1, overflow = TextOverflow.Ellipsis)
            BasicText(detail.removePrefix("https://").removePrefix("www."), style = Type.small.copy(color = t.c.muted), maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        if (device != null) {
            Spacer(Modifier.width(8.dp))
            Box(Modifier.semanticsDescription(stringResource(R.string.opened_on, device))) {
                GlyphIcon(if (deviceKind == "phone") Glyph.Phone else Glyph.Desktop, t.c.muted, 16.dp)
            }
        }
    }
}

private fun Modifier.semanticsDescription(text: String) = this.semantics { contentDescription = text }

@Composable
private fun Empty(text: String) {
    val t = LocalStill.current
    Box(Modifier.fillMaxWidth().padding(vertical = 28.dp), contentAlignment = Alignment.Center) {
        BasicText(text, style = Type.small.copy(color = t.c.muted))
    }
}

private class Match(val url: String, val title: String, val score: Double, val device: String?, val deviceKind: String?)

/**
 * Pages for the words typed, ranked like desktop Still Search's suggestions:
 * the site you are typing the name of first, then pages whose address or
 * title starts with the words, each page title once, five at most.
 */
private fun matches(app: StillApp, query: String): List<Match> {
    val lower = query.trim().lowercase()
    if (lower.isEmpty()) return emptyList()
    class Seen(var title: String, var visits: Int, var bonus: Int, var device: String?, var deviceKind: String?)
    val pages = LinkedHashMap<String, Seen>()
    for (visit in app.store.history.asReversed()) {
        if (!visit.url.startsWith("http")) continue
        if (lower !in visit.url.lowercase() && lower !in visit.title.lowercase()) continue
        val seen = pages.getOrPut(visit.url) { Seen(visit.title, 0, 0, visit.device, visit.deviceKind) }
        seen.visits++
        if (seen.title.isBlank()) seen.title = visit.title
        if (pages.size > 400) break
    }
    for (mark in app.store.bookmarks.values) {
        val url = mark.url ?: continue
        if (lower !in url.lowercase() && lower !in mark.title.lowercase()) continue
        val seen = pages.getOrPut(url) { Seen(mark.title, 0, 0, null, null) }
        seen.bonus += 120
        if (seen.title.isBlank()) seen.title = mark.title
    }
    val scored = HashMap<String, Match>()
    class Site(val root: String, val host: String, var visits: Int, var title: String)
    val sites = LinkedHashMap<String, Site>()
    for ((url, seen) in pages) {
        val uri = runCatching { android.net.Uri.parse(url) }.getOrNull() ?: continue
        val host = uri.host?.removePrefix("www.") ?: continue
        val path = uri.encodedPath.orEmpty()
        val title = seen.title.replace(Regex("^\\(\\d+\\+?\\)\\s*"), "").trim()
        var score = minOf(160.0, Math.log(seen.visits + 1.0) / Math.log(2.0) * 24) + seen.bonus
        score += when { host.startsWith(lower) -> 900; lower in host -> 500; else -> 0 }
        score += when { title.lowercase().startsWith(lower) -> 400; lower in title.lowercase() -> 250; else -> 0 }
        score -= minOf(260, path.length * 4 + uri.encodedQuery.orEmpty().length * 2)
        if (host.substringBefore('.').startsWith(lower) || host.startsWith(lower)) {
            val root = "${uri.scheme}://${uri.host}/"
            val site = sites.getOrPut(root) { Site(root, host, 0, "") }
            site.visits += seen.visits
            if ((path.isEmpty() || path == "/") && title.isNotBlank()) site.title = title
        }
        val key = "$host|${title.lowercase().ifBlank { path }}"
        if ((scored[key]?.score ?: Double.MIN_VALUE) < score) scored[key] = Match(url, title.ifBlank { host }, score, seen.device, seen.deviceKind)
    }
    for (site in sites.values) {
        val name = site.title.ifBlank { site.host.substringBefore('.').replaceFirstChar { it.uppercase() } }
        scored["${site.host}|site"] = Match(site.root, name, 1400 + minOf(300.0, Math.log(site.visits + 1.0) / Math.log(2.0) * 40), null, null)
    }
    val unique = LinkedHashMap<String, Match>()
    for (match in scored.values.sortedByDescending { it.score }) {
        val key = match.url.replace(Regex("^https?://(www\\.)?"), "").trimEnd('/')
        if (key !in unique) unique[key] = match
    }
    return unique.values.take(5)
}

/** "youtube.com/@Cytrena": the part that tells pages on one site apart. */
private fun shortUrl(url: String): String = runCatching {
    val uri = android.net.Uri.parse(url)
    "${uri.host.orEmpty().removePrefix("www.")}${android.net.Uri.decode(uri.encodedPath.orEmpty()).trimEnd('/')}"
}.getOrDefault(url)

@Composable
internal fun Suggestions(app: StillApp, query: String, onOpen: (String) -> Unit, onSearch: (String) -> Unit, onFind: ((String) -> Unit)?, nearBar: Boolean = false) {
    val t = LocalStill.current
    val words = query.trim()
    val utility = StillSearch.utility(app, words)
    val address = utility ?: addressIn(words)
    val found = remember(words, app.store.version) { if (address != null) emptyList() else matches(app, words) }
    val engine = StillSearch.engine(app)
    // Under a bar at the bottom the list starts there: what Go does sits right above it.
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 8.dp), reverseLayout = nearBar) {
        // What Go does, first: open the address, or search with the chosen engine.
        item(key = "go") {
            SuggestionRow(
                icon = {
                    when {
                        utility != null -> StillMark(24)
                        address != null -> SiteIcon(runCatching { android.net.Uri.parse(address).host.orEmpty() }.getOrDefault("").removePrefix("www."), address, t.c.muted, 26)
                        engine.id == "still" -> StillMark(24)
                        else -> SiteIcon(engine.site, "https://${engine.site}/", t.c.muted, 26)
                    }
                },
                title = highlighted(words, words, t.c.text),
                detail = if (utility != null) stringResource(R.string.open_utility) else if (address != null) stringResource(R.string.open_address) else stringResource(R.string.search_with, engine.name),
                strong = true,
            ) { if (address != null) onOpen(address) else onSearch(words) }
        }
        items(found, key = { "m" + it.url }) { match ->
            SuggestionRow(
                icon = { SiteIcon(runCatching { android.net.Uri.parse(match.url).host.orEmpty() }.getOrDefault("").removePrefix("www."), match.url, t.c.muted, 26) },
                title = highlighted(match.title, words, t.c.text),
                detail = shortUrl(match.url),
                device = match.device, deviceKind = match.deviceKind,
            ) { onOpen(match.url) }
        }
        if (onFind != null) item(key = "find") { FindRow(words) { onFind(words) } }
    }
}

/** The title with the typed words in bold, the way desktop marks them. */
private fun highlighted(title: String, words: String, color: androidx.compose.ui.graphics.Color) = androidx.compose.ui.text.buildAnnotatedString {
    val at = if (words.isBlank()) -1 else title.lowercase().indexOf(words.lowercase())
    if (at < 0) { append(title); return@buildAnnotatedString }
    append(title.substring(0, at))
    withStyle(androidx.compose.ui.text.SpanStyle(fontWeight = androidx.compose.ui.text.font.FontWeight(680), color = color)) { append(title.substring(at, at + words.length)) }
    append(title.substring(at + words.length))
}

@Composable
private fun SuggestionRow(
    icon: @Composable () -> Unit, title: androidx.compose.ui.text.AnnotatedString, detail: String,
    strong: Boolean = false, device: String? = null, deviceKind: String? = null, onClick: () -> Unit,
) {
    val t = LocalStill.current
    Row(
        Modifier
            .fillMaxWidth()
            .padding(vertical = 2.dp)
            .heightIn(min = 56.dp)
            .pressRow(RoundedCornerShape(18.dp), fill = if (strong) t.c.text.copy(alpha = 0.07f) else null, onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(28.dp), contentAlignment = Alignment.Center) { icon() }
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            BasicText(title, style = Type.body.copy(color = if (strong) t.c.text else t.c.text.copy(alpha = 0.86f)), maxLines = 1, overflow = TextOverflow.Ellipsis)
            BasicText(detail, style = Type.small.copy(color = t.c.muted), maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        if (device != null) {
            Spacer(Modifier.width(8.dp))
            Box(Modifier.semanticsDescription(stringResource(R.string.opened_on, device))) {
                GlyphIcon(if (deviceKind == "phone") Glyph.Phone else Glyph.Desktop, t.c.muted, 16.dp)
            }
        }
        if (strong) GlyphIcon(Glyph.Chevron, t.c.muted, 16.dp)
    }
}

/** The first suggestion while typing on a page: look for the words on it. */
@Composable
private fun FindRow(query: String, onClick: () -> Unit) {
    val t = LocalStill.current
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 52.dp)
            .pressRow(RoundedCornerShape(16.dp), onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 7.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(28.dp).clip(RoundedCornerShape(8.dp)).background(t.c.text.copy(alpha = 0.07f)), contentAlignment = Alignment.Center) {
            GlyphIcon(Glyph.Search, t.c.text, 16.dp)
        }
        Spacer(Modifier.width(12.dp))
        BasicText(stringResource(R.string.find_on_page, query), style = Type.body.copy(color = t.c.text), maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
private fun BookmarkList(app: StillApp, onOpen: (String) -> Unit, listState: androidx.compose.foundation.lazy.LazyListState) {
    val marks = app.store.bookmarks.values.filter { it.kind == "bookmark" && it.url != null }.sortedByDescending { it.added }
    if (marks.isEmpty()) return Empty(stringResource(R.string.no_bookmarks))
    LazyColumn(Modifier.fillMaxSize(), state = listState, contentPadding = PaddingValues(bottom = 8.dp)) {
        items(marks, key = { it.guid }) { Row42(it.title.ifBlank { it.url!! }, it.url!!) { onOpen(it.url) } }
    }
}

@Composable
private fun HistoryList(app: StillApp, onOpen: (String) -> Unit, listState: androidx.compose.foundation.lazy.LazyListState) {
    val visits: List<Visit> = app.store.history.asReversed().distinctBy { it.url }.take(300)
    if (visits.isEmpty()) return Empty(stringResource(R.string.no_history))
    LazyColumn(Modifier.fillMaxSize(), state = listState, contentPadding = PaddingValues(bottom = 8.dp)) {
        items(visits, key = { it.url + it.at }) { Row42(it.title.ifBlank { it.url }, it.url, it.device, it.deviceKind) { onOpen(it.url) } }
    }
}

/**
 * Still as the phone's browser: links from other apps then open in a free
 * slot, or Still asks which slot to replace. Android asks you itself; once
 * Still is your browser the row only says so.
 */
@Composable
private fun DefaultBrowserRow() {
    val context = LocalContext.current
    val roles = remember { context.getSystemService(android.app.role.RoleManager::class.java) }
    if (roles == null || !roles.isRoleAvailable(android.app.role.RoleManager.ROLE_BROWSER)) return
    var held by remember { mutableStateOf(roles.isRoleHeld(android.app.role.RoleManager.ROLE_BROWSER)) }
    val ask = androidx.activity.compose.rememberLauncherForActivityResult(
        androidx.activity.result.contract.ActivityResultContracts.StartActivityForResult()
    ) { held = roles.isRoleHeld(android.app.role.RoleManager.ROLE_BROWSER) }
    if (held) {
        SettingsRow(Glyph.Link, stringResource(R.string.default_browser_on), stringResource(R.string.default_browser_on_detail))
    } else {
        SettingsRow(Glyph.Link, stringResource(R.string.default_browser), stringResource(R.string.default_browser_detail), onClick = {
            // After two refusals Android stops asking; its own list of default apps still works.
            runCatching { ask.launch(roles.createRequestRoleIntent(android.app.role.RoleManager.ROLE_BROWSER)) }.onFailure {
                runCatching { ask.launch(android.content.Intent(android.provider.Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS)) }
            }
        })
    }
    Hairline()
}

@Composable
private fun SettingsList(app: StillApp, onPair: () -> Unit, scroll: androidx.compose.foundation.ScrollState, updatesJump: Int = 0) {
    val t = LocalStill.current
    val store = app.store
    val scope = rememberCoroutineScope()
    LaunchedEffect(updatesJump) {
        if (updatesJump == 0) return@LaunchedEffect
        if (scroll.maxValue > 0) {
            scroll.animateScrollTo(scroll.maxValue)
        } else {
            androidx.compose.runtime.snapshotFlow { scroll.maxValue }.first { it > 0 }
            scroll.scrollTo(scroll.maxValue)
        }
    }
    Column(Modifier.fillMaxSize().verticalScroll(scroll).padding(bottom = 12.dp)) {
        SectionTitle(stringResource(R.string.theme))
        ThemeSwatches(store.theme) { store.theme = it; store.changed() }
        val group = Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(t.c.text.copy(alpha = 0.05f))
        Spacer(Modifier.height(20.dp))
        SearchSettings(app, group)
        Spacer(Modifier.height(20.dp))
        SectionTitle(stringResource(R.string.browsing))
        Column(group) {
            DefaultBrowserRow()
            SwitchRow(Glyph.Eye, stringResource(R.string.reading_progress), stringResource(R.string.reading_progress_detail), store.readingProgress) {
                store.readingProgress = it; store.changed()
            }
            Hairline()
            SwitchRow(Glyph.Palette, stringResource(R.string.dark_pages), stringResource(R.string.dark_pages_detail), store.darkPages) {
                store.darkPages = it; store.changed()
            }
            Hairline()
            SwitchRow(Glyph.Bell, stringResource(R.string.site_notifications_setting), stringResource(R.string.site_notifications_detail), store.siteNotifications) {
                store.siteNotifications = it; store.changed()
            }
        }
        Spacer(Modifier.height(20.dp))
        SectionTitle(stringResource(R.string.computer))
        val pairing = store.pairing
        Column(group) {
            if (pairing == null) {
                SettingsRow(Glyph.Desktop, stringResource(R.string.pair_computer), null, onClick = onPair)
            } else {
                val synced = when {
                    app.sync.syncing -> stringResource(R.string.syncing)
                    app.sync.problem != null -> if (app.sync.problem == "unreachable") stringResource(R.string.unreachable) else app.sync.problem!!
                    store.lastSync == 0L -> stringResource(R.string.synced_never)
                    System.currentTimeMillis() - store.lastSync < 45000 -> stringResource(R.string.synced_just_now)
                    else -> stringResource(R.string.synced_at, DateUtils.getRelativeTimeSpanString(store.lastSync).toString().replaceFirstChar { it.lowercase() })
                }
                SettingsRow(Glyph.Desktop, stringResource(R.string.home_named, pairing.desktopName), synced, shimmer = app.sync.syncing) {
                    PillButton(stringResource(R.string.sync_now), { scope.launch { app.sync.sync() } }, height = 34.dp, enabled = !app.sync.syncing)
                }
                Hairline()
                SettingsRow(Glyph.Key, stringResource(R.string.passwords), stringResource(R.string.passwords_count, store.logins.size))
                Hairline()
                SettingsRow(Glyph.Close, stringResource(R.string.unpair), null, onClick = { scope.launch { app.sync.unpair() } })
            }
        }
        // Updates, the last group in every Still app's settings (ecosystem DESIGN.md).
        Spacer(Modifier.height(20.dp))
        SectionTitle(stringResource(R.string.app_version))
        UpdateSettings(app, group)
    }
}

/**
 * The version row (a tap checks now), "Update ready" with what is new and
 * Install, the "Update by itself" switch, and going back in a fold.
 */
@Composable
private fun UpdateSettings(app: StillApp, group: Modifier) {
    val t = LocalStill.current
    val store = app.store
    val scope = rememberCoroutineScope()
    val updater = app.updater
    val release = updater.available
    Column(group) {
        // A download for going back shows in the fold, not here.
        val updating = updater.chosen == null || updater.chosen == release
        UpdateRow(
            BuildConfig.VERSION_NAME, release, updater.checking, updater.checkFailed,
            updater.progress.takeIf { updating } ?: updater.quietProgress,
            updater.problem.takeIf { updating }, updater.ready == release && store.autoUpdate,
            check = { scope.launch { updater.checkNow() } }, install = { updater.install() },
            quiet = updater.quietProgress != null && updater.progress == null,
        )
        LaunchedEffect(Unit) { updater.notes() }
        if (updater.hasNotes) {
            Hairline()
            SettingsRow(Glyph.Star, stringResource(R.string.whats_new), null,
                onClick = { scope.launch { updater.notes()?.let { updater.showing = it } } })
        }
        Hairline()
        SwitchRow(Glyph.Sync, stringResource(R.string.update_auto), stringResource(R.string.update_auto_detail), store.autoUpdate) {
            store.autoUpdate = it; store.changed()
        }
        // Going back: from the computer as an ordinary update when it has
        // prepared one (nothing is lost), else the manual way with the kept build.
        val back = updater.back
        val previous = updater.previous
        if (back != null || previous != null) {
            Hairline()
            var open by remember { mutableStateOf(false) }
            var saved by remember { mutableStateOf<String?>(null) }
            var tried by remember { mutableStateOf(false) }
            val turn by androidx.compose.animation.core.animateFloatAsState(if (open) 180f else 0f, tween(StillTokens.peekEnterMs, easing = StillTokens.easeOutStrong), label = "fold")
            SettingsRow(Glyph.History, stringResource(R.string.update_back), null, onClick = { open = !open }) {
                GlyphIcon(Glyph.Down, t.c.muted, 16.dp, Modifier.graphicsLayer { rotationZ = turn })
            }
            androidx.compose.animation.AnimatedVisibility(open,
                enter = androidx.compose.animation.fadeIn(tween(StillTokens.peekEnterMs, easing = StillTokens.easeOutStrong)) + androidx.compose.animation.expandVertically(tween(StillTokens.peekEnterMs, easing = StillTokens.easeOutStrong), expandFrom = Alignment.Top),
                exit = androidx.compose.animation.fadeOut(tween(StillTokens.pressOutMs)) + androidx.compose.animation.shrinkVertically(tween(StillTokens.pressOutMs), shrinkTowards = Alignment.Top)) {
                Column(Modifier.fillMaxWidth().padding(start = 52.dp, end = 14.dp, bottom = 14.dp)) {
                    if (back != null) {
                        val going = updater.chosen == back
                        val progress = updater.progress.takeIf { going }
                        val note = when {
                            progress != null && progress >= 1f -> stringResource(R.string.update_installing)
                            progress != null -> stringResource(R.string.update_downloading, (progress * 100).toInt())
                            updater.problem == "allow" -> stringResource(R.string.update_allow)
                            tried && updater.problem != null -> stringResource(R.string.update_failed, if (updater.problem == "unreachable") stringResource(R.string.unreachable) else updater.problem!!)
                            else -> stringResource(R.string.update_back_ready, back.versionName)
                        }
                        if (progress != null) ShimmerText(note, Type.small.copy(color = t.c.muted))
                        else BasicText(note, style = Type.small.copy(color = t.c.muted))
                        Spacer(Modifier.height(10.dp))
                        PillButton(stringResource(R.string.update_back_go, back.versionName), { tried = true; updater.install(goBack = true) }, height = 34.dp, enabled = updater.progress == null)
                    } else if (previous != null) {
                        val note = stringResource(R.string.update_back_note, previous.second) +
                            if (store.pairing != null) " " + stringResource(R.string.update_back_synced) else ""
                        BasicText(note, style = Type.small.copy(color = t.c.muted))
                        Spacer(Modifier.height(10.dp))
                        val done = saved
                        if (done != null) BasicText(stringResource(R.string.update_back_saved, done), style = Type.small.copy(color = t.c.text))
                        else PillButton(stringResource(R.string.update_back_save), { scope.launch { saved = updater.saveBack() } }, height = 34.dp)
                    }
                }
            }
        }
    }
}

/**
 * Search, as in desktop Settings: the engine (Still Search runs on this
 * phone), then AI summaries from the same model the computer uses.
 */
@Composable
private fun SearchSettings(app: StillApp, group: Modifier) {
    val t = LocalStill.current
    val store = app.store
    LaunchedEffect(Unit) { StillSearch.refresh(app) }
    // SearXNG takes a few seconds to start; the Still row follows it.
    var local by remember { mutableStateOf(LocalSearch.state) }
    LaunchedEffect(Unit) { while (true) { local = LocalSearch.state; kotlinx.coroutines.delay(400) } }
    SectionTitle(stringResource(R.string.search))
    val engines = StillSearch.engines(app)
    val chosen = StillSearch.engine(app).id
    val detail = when {
        chosen == "still" || chosen == "searxng" -> if (chosen == "searxng" && local == LocalSearch.State.Running) stringResource(R.string.searxng_detail) else stringResource(when (local) {
            LocalSearch.State.Running -> R.string.still_search_detail
            LocalSearch.State.Starting -> R.string.still_search_starting
            else -> R.string.still_search_fallback
        })
        engines.firstOrNull { it.id == chosen }?.custom == true -> stringResource(R.string.added_on_computer)
        else -> null
    }
    EnginePicker(engines, chosen, detail) { engine ->
        store.searchEngine = engine.id
        store.changed()
        if (engine.id == "still" || engine.id == "searxng") LocalSearch.start(app)
    }
    if (chosen != "still") return
    Spacer(Modifier.height(12.dp))
    val endpoint = StillSearch.aiEndpoint(app)
    var model by remember { mutableStateOf<String?>(null) }
    val checking = stringResource(R.string.summary_checking)
    LaunchedEffect(endpoint) {
        model = null
        if (endpoint.isBlank()) return@LaunchedEffect
        model = checking
        model = checkSummaryModel(endpoint)
    }
    Column(group) {
        SwitchRow(
            Glyph.Search, stringResource(R.string.ai_summaries),
            when {
                !store.searchAi -> stringResource(R.string.ai_summaries_off)
                endpoint.isBlank() && store.gemmaDownload < 0 && OnDeviceModel.ready(app) -> stringResource(R.string.ai_summaries_phone)
                endpoint.isBlank() -> stringResource(R.string.ai_summaries_unknown)
                else -> model ?: checking
            },
            store.searchAi,
        ) { store.searchAi = it; store.changed() }
        if (store.searchAi) {
            Hairline()
            var draft by remember { mutableStateOf(store.searchEndpoint) }
            val computer = runCatching { org.json.JSONObject(store.searchConfig).optString("aiEndpoint") }.getOrDefault("")
            Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(horizontal = 14.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(24.dp), contentAlignment = Alignment.Center) { GlyphIcon(Glyph.Link, t.c.muted, 20.dp) }
                Spacer(Modifier.width(14.dp))
                Box(Modifier.weight(1f)) {
                    if (draft.isEmpty()) BasicText(computer.ifBlank { "https://your-server/" }, style = Type.body.copy(color = t.c.muted), maxLines = 1, overflow = TextOverflow.Ellipsis)
                    BasicTextField(
                        draft, { draft = it }, singleLine = true,
                        textStyle = Type.body.copy(color = t.c.text), cursorBrush = SolidColor(t.c.text),
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Done, autoCorrectEnabled = false),
                        keyboardActions = KeyboardActions(onDone = {
                            val value = draft.trim()
                            if (value.isEmpty() || value.startsWith("http")) { store.searchEndpoint = value; store.changed() }
                        }),
                        modifier = Modifier.fillMaxWidth().semanticsDescription(stringResource(R.string.summary_endpoint)),
                    )
                }
            }
            Hairline()
            PhoneModel(app)
        }
    }
}

/**
 * Gemma on the phone: summaries when the computer's model cannot answer.
 * Downloaded once (over Wi-Fi, with the phone's own progress notice),
 * kept in the app's storage, removed with one tap.
 */
@Composable
private fun PhoneModel(app: StillApp) {
    val t = LocalStill.current
    val store = app.store
    val context = LocalContext.current
    val model = OnDeviceModel
    var status by remember { mutableStateOf(model.status(app)) }
    LaunchedEffect(store.gemmaModel, store.gemmaDownload) {
        while (true) {
            status = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) { model.status(app) }
            kotlinx.coroutines.delay(if (store.gemmaDownload >= 0) 700 else 4000)
        }
    }
    val variant = model.variant(app)
    val size = { bytes: Long -> android.text.format.Formatter.formatShortFileSize(context, bytes) }
    val now = status
    val busy = now is OnDeviceModel.Status.Downloading || now is OnDeviceModel.Status.WaitingForWifi
    val detail = when (now) {
        is OnDeviceModel.Status.Missing -> stringResource(R.string.gemma_missing, size(variant.bytes))
        is OnDeviceModel.Status.NoRoom -> stringResource(R.string.gemma_no_room, size(variant.bytes), size(now.free))
        is OnDeviceModel.Status.WaitingForWifi -> stringResource(R.string.gemma_wifi)
        is OnDeviceModel.Status.Downloading -> stringResource(R.string.gemma_downloading, size(now.done), size(now.total))
        is OnDeviceModel.Status.Ready -> stringResource(if (variant.npu) R.string.gemma_ready_npu else R.string.gemma_ready)
        is OnDeviceModel.Status.Failed -> stringResource(if (now.reason == "space") R.string.gemma_failed_space else R.string.gemma_failed)
    }
    val refresh = { status = model.status(app) }
    SettingsRow(Glyph.Phone, stringResource(R.string.gemma_title, variant.label), detail, shimmer = now is OnDeviceModel.Status.Downloading) {
        when (now) {
            is OnDeviceModel.Status.Missing, is OnDeviceModel.Status.Failed ->
                PillButton(stringResource(R.string.gemma_download), { model.download(app); refresh() }, height = 34.dp)
            is OnDeviceModel.Status.Downloading, is OnDeviceModel.Status.WaitingForWifi ->
                PillButton(stringResource(R.string.gemma_stop), { model.remove(app); refresh() }, height = 34.dp)
            is OnDeviceModel.Status.Ready ->
                PillButton(stringResource(R.string.gemma_remove), { model.remove(app); status = OnDeviceModel.Status.Missing }, height = 34.dp)
            is OnDeviceModel.Status.NoRoom -> Unit
        }
    }
    if (now is OnDeviceModel.Status.Downloading) {
        val k = (now.done.toFloat() / now.total.coerceAtLeast(1)).coerceIn(0.02f, 1f)
        Box(Modifier.padding(start = 52.dp, end = 14.dp, bottom = 10.dp).fillMaxWidth().height(3.dp).clip(RoundedCornerShape(2.dp)).background(t.c.text.copy(alpha = 0.08f))) {
            Box(Modifier.fillMaxWidth(k).height(3.dp).clip(RoundedCornerShape(2.dp)).background(t.c.text.copy(alpha = 0.55f)))
        }
    }
    // The size: E2B is quicker and smaller, E4B writes better. Fixed while one downloads.
    val sizes = OnDeviceModel.Variant.entries
    Segmented(
        listOf(stringResource(R.string.gemma_e2b), stringResource(R.string.gemma_e4b)),
        sizes.indexOf(variant),
        { i -> if (!busy && sizes[i] != variant) { store.gemmaModel = sizes[i].id; store.changed(); refresh() } },
        Modifier.padding(start = 52.dp, end = 14.dp, bottom = 12.dp),
    )
    if (now is OnDeviceModel.Status.Ready) {
        Hairline()
        SwitchRow(Glyph.Phone, stringResource(R.string.gemma_first), stringResource(if (store.gemmaFirst) R.string.gemma_first_on else R.string.gemma_first_off), store.gemmaFirst) {
            store.gemmaFirst = it; store.changed()
        }
    }
}

/** Asks the summary model for one token: its name and how long it took, as desktop Settings shows. */
private suspend fun checkSummaryModel(endpoint: String): String = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
    val started = System.nanoTime()
    runCatching {
        val connection = java.net.URL(java.net.URL(endpoint), "v1/chat/completions").openConnection() as java.net.HttpURLConnection
        try {
            connection.requestMethod = "POST"
            connection.connectTimeout = 8000
            connection.readTimeout = 15000
            connection.doOutput = true
            connection.setRequestProperty("Content-Type", "application/json")
            connection.setRequestProperty("X-GridAPI-Project", "Still")
            connection.setRequestProperty("X-GridAPI-Title", "Settings check")
            connection.outputStream.use {
                it.write("""{"messages":[{"role":"user","content":"Reply with OK."}],"max_tokens":1}""".toByteArray())
            }
            if (connection.responseCode !in 200..299) return@runCatching "Not answering (error ${connection.responseCode})"
            val name = org.json.JSONObject(connection.inputStream.bufferedReader().use { it.readText() }).optString("model").ifBlank { "unknown model" }
            "%s · %.1f s".format(name, (System.nanoTime() - started) / 1e9)
        } finally {
            connection.disconnect()
        }
    }.getOrElse { "Not answering" }
}

/**
 * The engine as desktop Settings shows it: bare logos in a row, no tiles.
 * The others rest grey and faint; the chosen one takes its colour and grows
 * on a spring, and its name glides along to sit under it.
 */
@Composable
private fun EnginePicker(engines: List<StillSearch.Engine>, chosen: String, detail: String?, onPick: (StillSearch.Engine) -> Unit) {
    val t = LocalStill.current
    val haptics = androidx.compose.ui.platform.LocalHapticFeedback.current
    val centres = remember { androidx.compose.runtime.mutableStateMapOf<String, Float>() }
    val scroll = androidx.compose.foundation.rememberScrollState()
    Column(Modifier.fillMaxWidth()) {
        // Spread across the width like the theme swatches; only a long row
        // of engines added on the computer scrolls.
        val crowded = engines.size > 6
        Row(
            Modifier.fillMaxWidth().then(if (crowded) Modifier.horizontalScroll(scroll) else Modifier),
            horizontalArrangement = if (crowded) Arrangement.spacedBy(6.dp) else Arrangement.SpaceEvenly,
        ) {
            engines.forEach { engine ->
                val on = engine.id == chosen
                // Colour comes on a plain curve, size on a spring with a little give.
                val tone by androidx.compose.animation.core.animateFloatAsState(if (on) 1f else 0f, tween(220, easing = StillTokens.easeOut), label = "tone")
                val grow by androidx.compose.animation.core.animateFloatAsState(
                    if (on) 1f else 0f,
                    androidx.compose.animation.core.spring(dampingRatio = 0.55f, stiffness = 520f),
                    label = "grow",
                )
                Box(
                    Modifier
                        .size(56.dp)
                        .onGloballyPositioned { centres[engine.id] = it.positionInParent().x + it.size.width / 2f }
                        .semantics { contentDescription = engine.name; selected = on; role = Role.RadioButton }
                        .clickable(remember { androidx.compose.foundation.interaction.MutableInteractionSource() }, null) {
                            if (!on) { haptics.performHapticFeedback(androidx.compose.ui.hapticfeedback.HapticFeedbackType.SegmentTick); onPick(engine) }
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    Box(
                        Modifier.graphicsLayer {
                            val s = 1f + 0.36f * grow
                            scaleX = s; scaleY = s
                            alpha = 0.36f + 0.64f * tone
                            if (tone < 0.999f) {
                                val grey = android.graphics.ColorMatrix().apply { setSaturation(tone) }
                                renderEffect = android.graphics.RenderEffect
                                    .createColorFilterEffect(android.graphics.ColorMatrixColorFilter(grey))
                                    .asComposeRenderEffect()
                            }
                        },
                        contentAlignment = Alignment.Center,
                    ) {
                        when {
                            engine.id == "still" -> StillBars(22)
                            hasEngineLogo(engine.id) -> EngineLogo(engine.id, 26)
                            else -> SiteIcon(engine.site, "https://${engine.site}/", t.c.text, 26)
                        }
                    }
                }
            }
        }
        // The name (and what it means here) under the chosen logo, kept inside the row.
        val name = engines.firstOrNull { it.id == chosen }?.name.orEmpty()
        var width by remember { mutableStateOf(0f) }
        var captionWidth by remember { mutableStateOf(0f) }
        val x = remember { androidx.compose.animation.core.Animatable(Float.NaN) }
        val target = ((centres[chosen] ?: 0f) - scroll.value - captionWidth / 2f).coerceIn(0f, (width - captionWidth).coerceAtLeast(0f))
        // It appears in place; only a new choice makes it glide.
        var placed by remember { mutableStateOf(false) }
        val measured = chosen in centres && captionWidth > 0f && width > 0f
        LaunchedEffect(target, measured) {
            if (!placed || !measured) { x.snapTo(target); if (measured) placed = true }
            else x.animateTo(target, androidx.compose.animation.core.spring(dampingRatio = 0.8f, stiffness = 380f))
        }
        Box(Modifier.fillMaxWidth().padding(top = 2.dp).onSizeChanged { width = it.width.toFloat() }) {
            BasicText(
                name,
                style = Type.body.copy(color = t.c.text, fontWeight = androidx.compose.ui.text.font.FontWeight(600)),
                maxLines = 1,
                modifier = Modifier
                    .graphicsLayer { translationX = if (x.value.isNaN()) target else x.value }
                    .onSizeChanged { captionWidth = it.width.toFloat() },
            )
        }
        // What the choice means on this phone, quietly under the row.
        androidx.compose.animation.Crossfade(detail, animationSpec = tween(220), label = "engine detail") { shown ->
            if (shown != null) BasicText(shown, style = Type.small.copy(color = t.c.muted), modifier = Modifier.padding(start = 6.dp, top = 6.dp))
        }
    }
}

/**
 * The theme as four round swatches, as on desktop: System is split
 * diagonally into light and dark. The chosen one is whole and ringed, the
 * others step back; its name sits under the row.
 */
/**
 * The shared theme picker (.st-theme-picker): four bare swatches, System
 * split diagonally, Light, Dark, OLED. The chosen one grows 1.36 on the
 * overshoot curve with a tight 1.5 dp ring; the others rest at 55 %. Its
 * name glides along to sit centred under it.
 */
@Composable
private fun ThemeSwatches(chosen: String, onPick: (String) -> Unit) {
    val t = LocalStill.current
    val haptics = androidx.compose.ui.platform.LocalHapticFeedback.current
    val themes = listOf(
        Triple("system", R.string.theme_system, Color(0xFFF3F3F0) to Color(0xFF161716)),
        Triple("light", R.string.theme_light, Color(0xFFF3F3F0) to Color(0xFFF3F3F0)),
        Triple("dark", R.string.theme_dark, Color(0xFF2A2C2B) to Color(0xFF2A2C2B)),
        Triple("oled", R.string.theme_oled, Color.Black to Color.Black),
    )
    val index = themes.indexOfFirst { it.first == chosen }.coerceAtLeast(0)
    val name = stringResource(themes[index].second)
    androidx.compose.foundation.layout.BoxWithConstraints(Modifier.fillMaxWidth()) {
        val cell = maxWidth / themes.size
        Column(Modifier.fillMaxWidth()) {
            Row(Modifier.fillMaxWidth()) {
                themes.forEach { (id, label, colors) ->
                    val on = id == chosen
                    val grow by androidx.compose.animation.core.animateFloatAsState(if (on) 1.36f else 1f, tween(320, easing = StillTokens.easeOvershoot), label = "grow")
                    val lit by androidx.compose.animation.core.animateFloatAsState(if (on) 1f else 0f, tween(220, easing = StillTokens.easeOut), label = "lit")
                    val description = stringResource(label)
                    Box(
                        Modifier
                            .width(cell)
                            .height(64.dp)
                            .clip(RoundedCornerShape(16.dp))
                            .semantics { contentDescription = description; selected = on; role = Role.RadioButton }
                            .clickable { if (!on) { haptics.performHapticFeedback(androidx.compose.ui.hapticfeedback.HapticFeedbackType.SegmentTick); onPick(id) } },
                        contentAlignment = Alignment.Center,
                    ) {
                        Canvas(Modifier.size(34.dp).graphicsLayer { scaleX = grow; scaleY = grow; alpha = 0.55f + 0.45f * lit }) {
                            // Inset, so the ring stays inside the layer: a faded layer is drawn offscreen
                            // and clipped to its square, which cut the ring down to its corners.
                            val r = size.width / 2f - 2.dp.toPx()
                            val swatch = androidx.compose.ui.graphics.Path().apply { addOval(androidx.compose.ui.geometry.Rect(center, r)) }
                            clipPath(swatch) {
                                drawRect(colors.first)
                                drawPath(androidx.compose.ui.graphics.Path().apply {
                                    moveTo(size.width, 0f); lineTo(size.width, size.height); lineTo(0f, size.height); close()
                                }, colors.second)
                            }
                            // At rest a 1 dp edge at 30 %; chosen, a tight 1.5 dp ring in the text colour.
                            val edge = (1f + 0.5f * lit).dp.toPx() / grow
                            drawCircle(androidx.compose.ui.graphics.lerp(t.c.text.copy(alpha = 0.3f), t.c.text, lit), r + edge / 2f, center, style = Stroke(edge))
                        }
                    }
                }
            }
            // The name glides to sit under the chosen swatch.
            var nameWidth by remember { mutableIntStateOf(0) }
            val density = androidx.compose.ui.platform.LocalDensity.current
            val target = with(density) { (cell * (index + 0.5f)).toPx() - nameWidth / 2f }
            val x by androidx.compose.animation.core.animateFloatAsState(target, tween(300, easing = StillTokens.easeOutStrong), label = "caption")
            BasicText(
                name,
                style = Type.small.copy(color = t.c.text, fontSize = 14.sp, fontWeight = androidx.compose.ui.text.font.FontWeight(600)),
                modifier = Modifier
                    .padding(top = 2.dp)
                    .onSizeChanged { nameWidth = it.width }
                    .graphicsLayer { translationX = x },
            )
        }
    }
}

@Composable
internal fun SwitchRow(glyph: Glyph, title: String, detail: String?, on: Boolean, onChange: (Boolean) -> Unit) {
    // A switch answers each flip with Android's toggle feel (not the row's press tap).
    val view = androidx.compose.ui.platform.LocalView.current
    val flip = { next: Boolean -> Haptic.toggle(view, next); onChange(next) }
    SettingsRow(glyph, title, detail, tap = false, onClick = { flip(!on) }) { StillSwitch(on, flip) }
}

/**
 * Desktop's switch: a pill track, green when on, a white knob. A tap on the
 * row flips it; the knob can also be held and slid (ecosystem DESIGN.md,
 * "Switches you can grab"): held, it widens 6 dp toward the middle; dragged,
 * it follows the finger 1:1 while the track turns green with it; crossing
 * the middle ticks; on release it lands on the nearer side, or where a
 * 300 dp/s flick sends it, on the overshoot curve. One flip per gesture at
 * most, and a gesture that starts vertical is the list's scroll.
 */
@Composable
internal fun StillSwitch(on: Boolean, onChange: ((Boolean) -> Unit)? = null) {
    val t = LocalStill.current
    val view = androidx.compose.ui.platform.LocalView.current
    val density = androidx.compose.ui.platform.LocalDensity.current
    val scope = rememberCoroutineScope()
    val k = remember { androidx.compose.animation.core.Animatable(if (on) 1f else 0f) }
    var dragging by remember { mutableStateOf(false) }
    var held by remember { mutableStateOf(false) }
    LaunchedEffect(on) {
        if (!dragging) k.animateTo(if (on) 1f else 0f, tween(StillTokens.liftMs, easing = StillTokens.easeOvershoot))
    }
    val grow by androidx.compose.animation.core.animateDpAsState(if (held) 6.dp else 0.dp,
        tween(if (held) StillTokens.pressInMs else StillTokens.pressOutMs, easing = StillTokens.easeOut), label = "knob")
    val current by androidx.compose.runtime.rememberUpdatedState(on)
    val onFlip by androidx.compose.runtime.rememberUpdatedState(onChange)
    // Desktop's settings switch: off is the text at 18%, on is still-switch-on.
    val track = androidx.compose.ui.graphics.lerp(t.c.text.copy(alpha = 0.18f), t.c.switchOn, k.value.coerceIn(0f, 1f))
    Box(
        Modifier.width(44.dp).height(26.dp).clip(RoundedCornerShape(13.dp)).background(track).padding(3.dp)
            .then(if (onChange == null) Modifier else Modifier.pointerInput(Unit) {
                val travel = 18.dp.toPx()
                val flick = 300.dp.toPx()
                awaitEachGesture {
                    val down = awaitFirstDown(requireUnconsumed = false)
                    held = true
                    val start = if (current) 1f else 0f
                    val tracker = androidx.compose.ui.input.pointer.util.VelocityTracker()
                    tracker.addPosition(down.uptimeMillis, down.position)
                    var dx = 0f
                    var dy = 0f
                    var side = start > 0.5f
                    var sliding = false
                    try {
                        while (true) {
                            val event = awaitPointerEvent()
                            val change = event.changes.firstOrNull { it.id == down.id } ?: break
                            if (!change.pressed) {
                                if (sliding) {
                                    change.consume()
                                    val vx = tracker.calculateVelocity().x
                                    val next = if (kotlin.math.abs(vx) > flick) vx > 0f else k.value > 0.5f
                                    dragging = false
                                    if (next != current) onFlip?.invoke(next)
                                    else scope.launch { k.animateTo(if (next) 1f else 0f, tween(StillTokens.liftMs, easing = StillTokens.easeOvershoot)) }
                                }
                                break
                            }
                            if (change.isConsumed && !sliding) break
                            tracker.addPosition(change.uptimeMillis, change.position)
                            val delta = change.positionChange()
                            dx += delta.x
                            dy += delta.y
                            if (!sliding) {
                                // A gesture that starts vertical belongs to the list.
                                if (kotlin.math.abs(dy) > viewConfiguration.touchSlop && kotlin.math.abs(dy) > kotlin.math.abs(dx)) break
                                if (kotlin.math.abs(dx) > viewConfiguration.touchSlop / 2f) { sliding = true; dragging = true }
                            }
                            if (sliding) {
                                change.consume()
                                val now = (start + dx / travel).coerceIn(0f, 1f)
                                scope.launch { k.snapTo(now) }
                                if ((now > 0.5f) != side) { side = now > 0.5f; Haptic.segment(view) }
                            }
                        }
                    } finally {
                        held = false
                        if (dragging) {
                            dragging = false
                            scope.launch { k.animateTo(if (current) 1f else 0f, tween(StillTokens.liftMs, easing = StillTokens.easeOvershoot)) }
                        }
                    }
                }
            }),
    ) {
        val extra = with(density) { grow.toPx() }
        Box(
            Modifier
                .graphicsLayer { translationX = (18.dp.toPx() - extra) * k.value }
                .shadow(2.dp, androidx.compose.foundation.shape.CircleShape)
                .width(20.dp + grow)
                .height(20.dp)
                .clip(RoundedCornerShape(10.dp))
                .background(androidx.compose.ui.graphics.Color.White)
        )
    }
}

@Composable
fun SectionTitle(text: String) {
    val t = LocalStill.current
    BasicText(text, style = Type.section.copy(color = t.c.muted), modifier = Modifier.padding(start = 6.dp, bottom = 8.dp))
}

@Composable
internal fun Hairline() {
    val t = LocalStill.current
    Box(Modifier.fillMaxWidth().padding(start = 52.dp).height(1.dp).background(t.c.text.copy(alpha = 0.07f)))
}

@Composable
internal fun SettingsRow(glyph: Glyph, title: String, detail: String?, shimmer: Boolean = false, tap: Boolean = true, detailLines: Int = Int.MAX_VALUE, onClick: (() -> Unit)? = null, trailing: (@Composable () -> Unit)? = null) {
    val t = LocalStill.current
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 56.dp)
            .then(if (onClick != null) Modifier.pressRow(androidx.compose.ui.graphics.RectangleShape, tap = tap, onClick = onClick) else Modifier)
            .padding(horizontal = 14.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(24.dp), contentAlignment = Alignment.Center) { GlyphIcon(glyph, t.c.muted, 20.dp) }
        Spacer(Modifier.width(14.dp))
        Column(Modifier.weight(1f)) {
            BasicText(title, style = Type.body.copy(color = t.c.text, fontWeight = androidx.compose.ui.text.font.FontWeight(560)))
            if (detail != null) {
                // Balanced lines: a two-line note splits evenly, never one word alone below.
                val note = Type.small.copy(color = t.c.muted, lineBreak = androidx.compose.ui.text.style.LineBreak.Heading)
                if (shimmer) ShimmerText(detail, note)
                else BasicText(detail, style = note, maxLines = detailLines, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis)
            }
        }
        // Air between the words and the switch or chevron, so they never touch.
        if (trailing != null) { Spacer(Modifier.width(12.dp)); trailing() }
        else if (onClick != null) { Spacer(Modifier.width(12.dp)); GlyphIcon(Glyph.Chevron, t.c.muted, 16.dp) }
    }
}

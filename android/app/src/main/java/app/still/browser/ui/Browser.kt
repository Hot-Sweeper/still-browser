package app.still.browser.ui

import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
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
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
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
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import kotlin.math.abs
import kotlin.math.sign
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import app.still.browser.R
import app.still.browser.StillApp
import app.still.browser.web.Slot
import app.still.browser.web.Slots
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.mozilla.geckoview.GeckoSession
import org.mozilla.geckoview.GeckoView

private data class SheetFor(val slot: Int, val tab: Int)

@Composable
fun BrowserScreen(app: StillApp, pairRequest: PairLink?, pairOpen: Boolean, onPairOpen: (Boolean) -> Unit, onPairHandled: () -> Unit, starting: Boolean = false) {
    val t = LocalStill.current
    val slots = app.slots
    val scope = rememberCoroutineScope()
    var sheet by remember { mutableStateOf<SheetFor?>(null) }
    var barHeight by remember { mutableIntStateOf(0) }
    var toast by remember { mutableStateOf<String?>(null) }
    val current = slots.currentSlot
    val density = LocalDensity.current
    val haptics = LocalHapticFeedback.current

    // The bar is full (0) or tucked into a small pill naming the site (1)
    // while you read down a page, so the page has the whole screen.
    val compact = remember { Animatable(0f) }
    // Under the startup mark the bar waits, then rises in once it lifts.
    val enter = remember { Animatable(if (starting) 0f else 1f) }
    // Pulling the bar up lifts it, then opens the sheet.
    val lift = remember { Animatable(0f) }
    // The page follows a sideways swipe on the bar to the next slot.
    val pageX = remember { Animatable(0f) }
    var pageWidth by remember { mutableIntStateOf(1) }
    var swipeTarget by remember { mutableStateOf<Int?>(null) }
    var swiping by remember { mutableStateOf(false) }
    val rise = remember { Animatable(1f) }
    val compactPx = with(density) { 46.dp.toPx() }

    fun showBar(show: Boolean) = scope.launch {
        val target = if (show) 0f else 1f
        if (compact.targetValue != target) compact.animateTo(target, tween(StillTokens.barEntranceMs - 130, easing = StillTokens.ease))
    }

    fun openSheet(slot: Int, tab: Int = 0) { sheet = SheetFor(slot, tab) }
    fun closeSheet() = scope.launch {
        rise.animateTo(1f, tween(220, easing = StillTokens.easeOut))
        sheet = null
    }

    /** The next slot with a page in direction [dir] (+1 right, -1 left), if any. */
    fun neighbour(dir: Int): Int? {
        var i = slots.current + dir
        while (i in 0..4) { if (!slots.all[i].empty) return i; i += dir }
        return null
    }

    DisposableEffect(slots) {
        slots.listener = object : Slots.Listener {
            override fun onScroll(slot: Slot, dy: Int) {
                if (dy > 14) showBar(false) else if (dy < -14) showBar(true)
            }
            override fun onNewSlot(index: Int) { showBar(true) }
            override fun onPairLink(uri: String) { parsePairLink(uri)?.let { onPairOpen(true) } }
        }
        onDispose { slots.listener = null }
    }
    LaunchedEffect(slots.current) { showBar(true) }
    LaunchedEffect(starting) { if (!starting) enter.animateTo(1f, tween(StillTokens.barEntranceMs, easing = StillTokens.ease)) }
    // A tap on another slot: its page arrives from that side.
    // The page itself never moves (Gecko draws it on its own surface); a
    // swipe moves a snapshot of it instead, taken as the swipe starts.
    var geckoView by remember { mutableStateOf<GeckoView?>(null) }
    var shot by remember { mutableStateOf<ImageBitmap?>(null) }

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
    // A newer app on the computer: say so once.
    val updateReady = app.updater.available?.versionCode
    val updateText = stringResource(R.string.update_toast)
    LaunchedEffect(updateReady) { if (updateReady != null) toast = updateText }
    LaunchedEffect(Unit) {
        while (isActive) {
            delay(10 * 60 * 1000L)
            if (app.sync.paired) app.sync.sync()
        }
    }

    BackHandler(enabled = sheet == null && !pairOpen && current.canGoBack) { current.session?.goBack() }
    BackHandler(enabled = sheet != null) { closeSheet() }
    BackHandler(enabled = slots.prompts.ask != null) { slots.prompts.dismiss() }

    Box(Modifier.fillMaxSize().background(t.canvas)) {
        // The page, edge to edge under the status bar; the bar floats over
        // its bottom and Gecko knows, so fixed footers sit above it.
        Column(Modifier.fillMaxSize()) {
            // Tapping the status bar takes the page back to its top.
            Spacer(
                Modifier.fillMaxWidth().windowInsetsTopHeight(WindowInsets.statusBars).background(t.canvas)
                    .clickable(remember { MutableInteractionSource() }, null) {
                        current.session?.panZoomController?.scrollToTop()
                        showBar(true)
                    }
            )
            Box(Modifier.fillMaxSize().onSizeChanged { pageWidth = it.width.coerceAtLeast(1) }) {
                // Behind a swiped page: the slot it is heading to.
                val towards = swipeTarget?.let { slots.all[it] }
                if (towards != null && current.session == null) NextSlotHint(towards, pageX.value, pageWidth)
                val session = current.session
                val shift = Modifier.fillMaxSize().graphicsLayer {
                    val f = (abs(pageX.value) / pageWidth).coerceIn(0f, 1f)
                    translationX = pageX.value
                    scaleX = 1f - 0.05f * f
                    scaleY = 1f - 0.05f * f
                    alpha = 1f - 0.35f * f
                    shape = RoundedCornerShape((28 * f.coerceAtMost(0.3f) / 0.3f).dp)
                    clip = f > 0f
                }
                if (session != null) {
                    val visible = (barHeight * (1f - compact.value) + compactPx * compact.value) * enter.value
                    GeckoPage(session, maxToolbar = barHeight, visibleToolbar = visible.toInt(), onView = { geckoView = it })
                    // While swiping: the page's snapshot moves over a plain
                    // canvas that shows where you are heading.
                    val picture = shot
                    if (picture != null && (swiping || pageX.isRunning)) {
                        Box(Modifier.fillMaxSize().background(t.canvas)) {
                            towards?.let { NextSlotHint(it, pageX.value, pageWidth) }
                            Image(picture, null, shift, contentScale = ContentScale.FillBounds)
                        }
                    }
                } else {
                    Box(shift) { StartPage(app, onSearch = { openSheet(current.index) }, onPair = { onPairOpen(true) }) }
                }
            }
        }

        AskLine(slots.prompts, Modifier.align(Alignment.TopCenter).statusBarsPadding().padding(horizontal = 10.dp, vertical = 8.dp))

        // The bar, floating over the page's bottom. Swipe it sideways to go
        // to the next slot (the page follows your finger), pull it up for the
        // sheet, push it down to tuck it away. Reading down a page tucks it
        // into a small pill with the site's name; tap the pill to bring it back.
        val pull = swipeTarget?.let { (it - slots.current) * (abs(pageX.value) / pageWidth).coerceIn(0f, 1f) } ?: 0f
        Box(
            Modifier
                .align(Alignment.BottomCenter)
                .fillMaxWidth()
                .onSizeChanged { barHeight = it.height }
                .graphicsLayer { translationY = (1f - enter.value) * size.height * 1.2f - lift.value }
                .pointerInput(Unit) {
                    val tracker = VelocityTracker()
                    awaitEachGesture {
                        val down = awaitFirstDown(requireUnconsumed = false)
                        tracker.resetTracking()
                        tracker.addPosition(down.uptimeMillis, down.position)
                        var axis = 0
                        var total = Offset.Zero
                        while (true) {
                            val event = awaitPointerEvent()
                            val change = event.changes.firstOrNull { it.id == down.id } ?: break
                            if (!change.pressed) break
                            val delta = change.positionChange()
                            total += delta
                            tracker.addPosition(change.uptimeMillis, change.position)
                            if (axis == 0 && total.getDistance() > viewConfiguration.touchSlop) {
                                axis = if (abs(total.x) > abs(total.y)) 1 else 2
                                if (axis == 1) {
                                    swiping = true
                                    swipeTarget = null
                                    shot = null
                                    runCatching {
                                        geckoView?.capturePixels()?.accept({ bitmap -> if (bitmap != null && swiping) shot = bitmap.asImageBitmap() }, { })
                                    }
                                }
                            }
                            if (axis == 0) continue
                            change.consume()
                            if (axis == 1) {
                                val dir = if (total.x < 0) 1 else -1
                                val target = neighbour(dir)
                                if (target != swipeTarget) swipeTarget = target
                                // No slot that way: the page resists, like a rubber band.
                                val x = if (target != null) total.x else total.x * 0.22f / (1f + abs(total.x) / pageWidth)
                                scope.launch { pageX.snapTo(x) }
                            } else if (compact.value < 0.5f) {
                                val up = (-total.y).coerceAtLeast(0f)
                                scope.launch { lift.snapTo(up * 0.45f / (1f + up / (pageWidth * 0.6f))) }
                            }
                        }
                        val velocity = tracker.calculateVelocity()
                        if (axis == 1) {
                            val target = swipeTarget
                            val dir = if (total.x < 0) 1 else -1
                            val go = target != null && (abs(total.x) > pageWidth * 0.26f || (abs(velocity.x) > 900f && sign(velocity.x) == sign(total.x)))
                            scope.launch {
                                if (go && target != null) {
                                    haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
                                    slots.select(target)
                                    pageX.animateTo(-dir * pageWidth.toFloat(), tween(200, easing = StillTokens.easeOut), initialVelocity = velocity.x)
                                    swipeTarget = null
                                    shot = null
                                    pageX.snapTo(0f)
                                } else {
                                    pageX.animateTo(0f, StillTokens.dropSpring.spec(), initialVelocity = velocity.x)
                                    swipeTarget = null
                                    shot = null
                                }
                                swiping = false
                            }
                        } else if (axis == 2) {
                            when {
                                compact.value >= 0.5f -> if (total.y < 0) showBar(true)
                                total.y < 0 && (lift.value > with(density) { 34.dp.toPx() } || velocity.y < -900f) -> {
                                    haptics.performHapticFeedback(HapticFeedbackType.GestureThresholdActivate)
                                    openSheet(slots.current)
                                    scope.launch { lift.animateTo(0f, StillTokens.dropSpring.spec()) }
                                }
                                total.y > with(density) { 22.dp.toPx() } || velocity.y > 900f -> {
                                    scope.launch { lift.animateTo(0f, StillTokens.dropSpring.spec()) }
                                    showBar(false)
                                }
                                else -> scope.launch { lift.animateTo(0f, StillTokens.dropSpring.spec(), initialVelocity = -velocity.y) }
                            }
                        }
                    }
                }
        ) {
            val c = compact.value
            // The full bar.
            Box(
                Modifier
                    .fillMaxWidth()
                    .graphicsLayer {
                        alpha = (1f - c * 1.6f).coerceIn(0f, 1f)
                        translationY = c * size.height * 0.45f
                        val s = 1f - 0.06f * c + 0.02f * (lift.value / (pageWidth * 0.25f)).coerceIn(0f, 1f)
                        scaleX = s
                        scaleY = s
                    }
                    .background(Brush.verticalGradient(0f to t.scrim.copy(alpha = 0f), 0.28f to t.scrim.copy(alpha = 0.9f), 1f to t.scrim))
                    .navigationBarsPadding()
                    .padding(start = 8.dp, end = 8.dp, top = 14.dp, bottom = 6.dp)
            ) {
                SlotBar(
                    slots = slots.all,
                    current = slots.current,
                    pull = pull,
                    onSelect = { slots.select(it) },
                    onOpenCurrent = { openSheet(slots.current) },
                    onOpenEmpty = { openSheet(it) },
                    onLongPress = { index -> if (!slots.all[index].empty) openSheet(index) },
                    enabled = c < 0.5f,
                )
            }
            // The tucked-away bar: one small pill with the site.
            if (c > 0.01f) {
                CompactPill(
                    current, c,
                    Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(bottom = 8.dp),
                    onTap = { showBar(true) },
                )
            }
        }

        // Toast: one line above the bar.
        toast?.let { text ->
            LaunchedEffect(text) { delay(2600); toast = null }
            Box(
                Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(bottom = 72.dp)
                    .clip(RoundedCornerShape(22.dp)).background(t.c.pillStrong).border(1.dp, t.c.line, RoundedCornerShape(22.dp))
                    .padding(horizontal = 18.dp, vertical = 12.dp)
            ) { BasicText(text, style = Type.small.copy(color = t.c.text)) }
        }

        // The sheet.
        val open = sheet
        var sheetPx by remember { mutableIntStateOf(1) }
        fun moveSheet(dy: Float) { scope.launch { rise.snapTo((rise.value + dy / sheetPx).coerceIn(0f, 1f)) } }
        fun settleSheet(velocity: Float) {
            if (rise.value > 0.22f || velocity > 1100f) closeSheet()
            else scope.launch { rise.animateTo(0f, StillTokens.dropSpring.spec()) }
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
        LaunchedEffect(open) { if (open != null) { rise.snapTo(1f); rise.animateTo(0f, tween(StillTokens.sheetEnterMs, easing = StillTokens.easeDrawer)) } }
        if (open != null) {
            Box(
                Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.32f * (1f - rise.value)))
                    .clickable(remember { MutableInteractionSource() }, null) { closeSheet() }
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
                    .clip(RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp))
                    .background(t.c.pillStrong)
                    .border(1.dp, t.c.line, RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp))
                    .clickable(remember { MutableInteractionSource() }, null) {}
                    .navigationBarsPadding()
                    .imePadding(),
                contentAlignment = Alignment.TopCenter,
            ) {
                val slot = slots.all[open.slot]
                AddressSheet(
                    app, slot, open.tab,
                    onGo = { url -> slots.open(open.slot, url); sheet = null },
                    onOpen = { url -> slots.open(if (slot.empty) open.slot else slots.current, url); sheet = null },
                    onClose = { sheet = null },
                    onPair = { sheet = null; onPairOpen(true) },
                )
            }
        }

        if (pairOpen) {
            PairScreen(app, pairRequest) { name ->
                onPairOpen(false)
                onPairHandled()
                app.store.welcomed = true
                app.store.changed()
                if (name != null) toast = app.getString(R.string.paired_with, name)
            }
        }
    }
}

@Composable
private fun GeckoPage(session: GeckoSession, maxToolbar: Int, visibleToolbar: Int, onView: (GeckoView) -> Unit) {
    AndroidView(
        factory = { context -> GeckoView(context).also(onView) },
        // A view going away lets go of its page, so the next view can take it.
        onRelease = { view -> runCatching { view.releaseSession() } },
        update = { view ->
            if (view.session !== session) {
                runCatching { view.releaseSession() }
                if (session.isOpen) {
                    view.setSession(session)
                    session.setActive(true)
                }
            }
            view.setDynamicToolbarMaxHeight(maxToolbar)
            view.setVerticalClipping(-visibleToolbar)
        },
        modifier = Modifier.fillMaxSize(),
    )
}

/** Where a swipe is heading: that slot's icon and name, coming closer. */
@Composable
private fun NextSlotHint(slot: Slot, x: Float, width: Int) {
    val t = LocalStill.current
    val reveal = (abs(x) / width).coerceIn(0f, 1f)
    Column(
        Modifier.fillMaxSize().graphicsLayer {
            alpha = reveal
            translationX = x * 0.25f - (if (x < 0) -1 else 1) * width * 0.08f * (1f - reveal)
            val s = 0.92f + 0.08f * reveal
            scaleX = s
            scaleY = s
        },
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        SiteIcon(slot.host, slot.url, t.c.text, 40)
        Spacer(Modifier.height(14.dp))
        BasicText(slot.label, style = Type.body.copy(color = t.c.muted), maxLines = 1, modifier = Modifier.padding(horizontal = 40.dp))
    }
}

@Composable
private fun StartPage(app: StillApp, onSearch: () -> Unit, onPair: () -> Unit) {
    val t = LocalStill.current
    Column(
        Modifier.fillMaxSize().padding(horizontal = 24.dp).padding(bottom = 120.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        StillMark(44)
        Spacer(Modifier.height(28.dp))
        Row(
            Modifier
                .fillMaxWidth()
                .height(52.dp)
                .clip(RoundedCornerShape(26.dp))
                .background(t.c.text.copy(alpha = 0.06f))
                .border(1.dp, t.c.text.copy(alpha = 0.1f), RoundedCornerShape(26.dp))
                .clickable(onClick = onSearch)
                .padding(horizontal = 18.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            GlyphIcon(Glyph.Search, t.c.muted, 18.dp)
            Spacer(Modifier.width(10.dp))
            BasicText(stringResource(R.string.search_hint), style = Type.body.copy(color = t.c.muted))
        }
        if (!app.sync.paired) {
            Spacer(Modifier.height(14.dp))
            PillButton(stringResource(R.string.pair_computer), onPair, height = 40.dp)
        }
    }
}

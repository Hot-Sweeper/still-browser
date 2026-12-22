// The one phone sheet of every Still app (DESIGN.md, Back and Menus and sheets): a grab
// handle, follows a finger down from anywhere, closes at 35 % or 900 dp/s on the DROP
// spring, and follows the predictive back gesture before you let go.
package app.still.kit

import androidx.activity.compose.PredictiveBackHandler
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.awaitHorizontalTouchSlopOrCancellation
import androidx.compose.foundation.gestures.horizontalDrag
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.currentCompositionLocalContext
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlin.coroutines.cancellation.CancellationException

/**
 * Whether a sheet let go [offset] px down out of [height], moving at [velocity] px/s (down
 * is positive), should close: a flick down always, past [fraction] unless flicked back up.
 */
fun sheetShouldClose(offset: Float, height: Float, velocity: Float, flingPx: Float, fraction: Float = StillTokens.sheetCloseFraction): Boolean =
    velocity > flingPx || (offset > height * fraction && velocity > -flingPx)

/** How far the back gesture pulls a sheet down at full progress (a share of its height). */
const val BACK_SHEET_TRAVEL = 0.35f

/**
 * Predictive back for anything an app draws itself (its own sheet, a card, a bar): what back
 * would close follows the back swipe 1:1 through [onProgress] (0..1) and the screen behind
 * shows before you let go; let go and [onBack] runs, a short pull springs back through
 * [onCancel]. Three-button navigation simply runs [onBack]. The kit's [Sheet] does this itself.
 */
@Composable
fun BackFollow(enabled: Boolean = true, onProgress: suspend (Float) -> Unit, onCancel: () -> Unit, onBack: () -> Unit) {
    PredictiveBackHandler(enabled) { progress ->
        try {
            progress.collect { onProgress(it.progress) }
            onBack()
        } catch (c: CancellationException) {
            onCancel()
            throw c
        }
    }
}

/**
 * The whole sheet follows a finger down, not only its handle. A pull on any part moves it
 * 1:1; content that scrolls keeps scrolling and hands the pull over once it is at its top.
 * Let go past the close fraction or flicked down and it closes on the DROP spring with the
 * finger's speed, otherwise it springs back. A firmer tap when the pull arms the close, again
 * if it disarms. [offset] and [setOffset] are the pull in px (0 = resting), [height] the
 * sheet's height in px; [onDismiss] is called the moment a let go decides to close.
 */
fun Modifier.sheetDrag(
    offset: () -> Float,
    setOffset: (Float) -> Unit,
    height: () -> Int,
    onDismiss: () -> Unit,
): Modifier = composed {
    val t = LocalStill.current
    val view = LocalView.current
    val sound = !LocalTrusted.current
    val flingPx = with(LocalDensity.current) { t.shape.sheetCloseVelocity * density }
    val fraction = t.shape.sheetCloseFraction
    val drop = t.motion.dropSpring
    val scope = rememberCoroutineScope()
    val dismiss by rememberUpdatedState(onDismiss)
    val get by rememberUpdatedState(offset)
    val set by rememberUpdatedState(setOffset)
    val tall by rememberUpdatedState(height)
    val drag = remember {
        object {
            var spring: Job? = null
            var armed = false

            /** Moves the sheet by [d] px (never above rest); returns what it took. */
            fun move(d: Float): Float {
                spring?.cancel()
                val was = get()
                val now = (was + d).coerceAtLeast(0f)
                set(now)
                val past = now > tall() * fraction
                if (past != armed) Tactile.play(view, if (past) Tap.Arm else Tap.Disarm, sound)
                armed = past
                return now - was
            }

            fun settle(v: Float) {
                val h = tall().toFloat()
                val from = get()
                armed = false
                if (sheetShouldClose(from, h, v, flingPx, fraction)) {
                    dismiss()
                    spring = scope.launch { animate(from, h, v.coerceAtLeast(0f), drop.spec()) { x, _ -> set(x) } }
                } else if (from > 0f) {
                    spring = scope.launch { animate(from, 0f, v, drop.spec()) { x, _ -> set(x) } }
                }
            }
        }
    }
    val nested = remember {
        object : NestedScrollConnection {
            // Pulled down and the finger goes back up: the sheet rises first, then the content scrolls.
            override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset =
                if (source == NestedScrollSource.UserInput && available.y < 0f && get() > 0f) Offset(0f, drag.move(available.y)) else Offset.Zero

            // Content at its top and the finger keeps going down: the rest moves the sheet.
            override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource): Offset =
                if (source == NestedScrollSource.UserInput && available.y > 0f) Offset(0f, drag.move(available.y)) else Offset.Zero

            override suspend fun onPreFling(available: Velocity): Velocity {
                if (get() <= 0f) return Velocity.Zero
                drag.settle(available.y)
                return available
            }
        }
    }
    this
        .nestedScroll(nested)
        // Parts that do not scroll (the handle, the title, the edges) drag the sheet directly.
        .draggable(rememberDraggableState { d -> drag.move(d) }, Orientation.Vertical, onDragStopped = { v -> drag.settle(v) })
}

/** The grab handle: 36 by 4, the text at 22 %. */
@Composable
fun SheetHandle(modifier: Modifier = Modifier) {
    val th = LocalStill.current
    Box(modifier.fillMaxWidth().padding(top = 10.dp, bottom = 6.dp), contentAlignment = Alignment.Center) {
        Box(Modifier.size(36.dp, 4.dp).clip(RoundedCornerShape(2.dp)).background(th.c.text.copy(alpha = 0.22f)))
    }
}

/**
 * A sheet from the bottom: rises with the drawer curve, follows a finger down from anywhere
 * on it ([sheetDrag]), and the back gesture pulls it down as it goes. The lifted surface,
 * 24 dp corners, a scrim that fades with the pull. [footer] stays in reach under content
 * that scrolls (Continue). As tall as the window less a little; no wider than [maxWidth].
 * [swipeAside]: a swipe to the right takes it away too, as a page goes back (What's new):
 * it follows the finger and goes past the swipe commit share or with a flick, on the STRIP
 * spring; a firmer tap as it arms. With reduced motion it goes without travelling.
 */
@Composable
fun Sheet(
    open: Boolean,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
    maxWidth: Dp = 560.dp,
    swipeAside: Boolean = false,
    footer: (@Composable () -> Unit)? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    val layer = LocalSheetLayer.current
    if (layer == null) {
        SheetBody(open, onDismiss, modifier, maxWidth, swipeAside, footer, content)
        return
    }
    // Drawn over the whole screen by the nearest SheetHost, with this place's locals, so a
    // sheet opened from inside a list or a scrolling page still covers the window.
    val entry = remember { SheetEntry() }
    val locals = currentCompositionLocalContext
    SideEffect { entry.body = { CompositionLocalProvider(locals) { SheetBody(open, onDismiss, modifier, maxWidth, swipeAside, footer, content) } } }
    DisposableEffect(layer) {
        layer.entries += entry
        onDispose { layer.entries -= entry }
    }
}

/** Where sheets draw: the whole screen. StillThemed puts one at the root; apps need not. */
class SheetLayer internal constructor() {
    internal val entries = mutableStateListOf<SheetEntry>()
    /** What the open ones lay over the page, the last on top ([SystemBars]). */
    internal val covers = mutableStateListOf<SheetCover>()
}

internal class SheetEntry {
    var body by mutableStateOf<@Composable () -> Unit>({})
}

val LocalSheetLayer = staticCompositionLocalOf<SheetLayer?> { null }

/**
 * Holds [content] and draws every [Sheet] opened inside it above it, full screen. StillThemed
 * already wraps the app in one; a nested host is only needed for a separate window.
 */
@Composable
fun SheetHost(content: @Composable () -> Unit) {
    val layer = remember { SheetLayer() }
    Box {
        CompositionLocalProvider(LocalSheetLayer provides layer, content = content)
        for (e in layer.entries) key(e) { e.body() }
    }
}

@Composable
private fun SheetBody(
    open: Boolean,
    onDismiss: () -> Unit,
    modifier: Modifier,
    maxWidth: Dp,
    swipeAside: Boolean,
    footer: (@Composable () -> Unit)?,
    content: @Composable ColumnScope.() -> Unit,
) {
    val th = LocalStill.current
    val m = th.motion
    val k = remember { Animatable(0f) }
    // The sideways swipe: 0 at rest, 1 a whole width to the right.
    val aside = remember { Animatable(0f) }
    val view = LocalView.current
    val sound = !LocalTrusted.current
    val dismiss by rememberUpdatedState(onDismiss)
    var drag by remember { mutableFloatStateOf(0f) }
    var h by remember { mutableIntStateOf(1) }
    val scope = rememberCoroutineScope()
    val keyboard = LocalSoftwareKeyboardController.current
    val focus = LocalFocusManager.current
    val reduced = reducedMotion()
    LaunchedEffect(open) {
        // A sheet opened over a keyboard would rise behind it: the keyboard goes first.
        if (open) { focus.clearFocus(); keyboard?.hide(); drag = 0f; aside.snapTo(0f) }
        if (reduced) k.snapTo(if (open) 1f else 0f)
        else if (open) k.animateTo(1f, tween(m.sheetEnterMs, easing = m.easeDrawer))
        else k.animateTo(0f, tween(m.sheetExitMs, easing = m.easeOut))
    }
    if (!open && k.value == 0f) return
    val shade = Color.Black.copy(alpha = if (th.dark) 0.6f else 0.35f)
    fun shown() = k.value * (1f - (drag / h).coerceIn(0f, 1f)) * (1f - aside.value)
    val layer = LocalSheetLayer.current
    val navigation = WindowInsets.navigationBars
    val density = LocalDensity.current
    DisposableEffect(layer, shade, th.c.slotLifted, navigation, density) {
        val cover = SheetCover({ shade.copy(alpha = shade.alpha * shown().coerceIn(0f, 1f)) }) {
            // The sheet's own colour once it stands behind more than half of the bar.
            th.c.slotLifted.takeIf { h * k.value - drag > navigation.getBottom(density) / 2f && aside.value < 0.5f }
        }
        layer?.covers?.add(cover)
        onDispose { layer?.covers?.remove(cover) }
    }
    val sideways = if (swipeAside && open) Modifier.pointerInput(reduced) {
        awaitEachGesture {
            val down = awaitFirstDown(requireUnconsumed = false)
            val w = size.width.toFloat().coerceAtLeast(1f)
            val vt = VelocityTracker()
            vt.addPosition(down.uptimeMillis, down.position)
            // Rightward only; a vertical pull (the sheet's own drag, a list) takes the touch first.
            val first = awaitHorizontalTouchSlopOrCancellation(down.id) { c, over -> if (over > 0f) c.consume() } ?: return@awaitEachGesture
            var x = ((first.position.x - down.position.x) / w).coerceIn(0f, 1f)
            var armed = false
            fun follow() {
                val past = x >= th.shape.swipeCommitFraction
                if (past != armed) Tactile.play(view, if (past) Tap.Arm else Tap.Disarm, sound)
                armed = past
                if (!reduced) scope.launch { aside.snapTo(x) }
            }
            follow()
            horizontalDrag(first.id) { c ->
                vt.addPosition(c.uptimeMillis, c.position)
                x = (x + c.positionChange().x / w).coerceIn(0f, 1f)
                c.consume()
                follow()
            }
            val speed = vt.calculateVelocity().x / w
            val flick = speed >= th.shape.swipeCommitVelocity
            if (flick && !armed) Tactile.play(view, Tap.Arm, sound)
            scope.launch {
                if (armed || flick) {
                    if (!reduced) aside.animateTo(1f, m.stripSpring.spec(), speed)
                    // Already off screen: no second exit.
                    k.snapTo(0f)
                    dismiss()
                } else aside.animateTo(0f, m.stripSpring.spec(), speed)
            }
        }
    } else Modifier
    BoxWithConstraints(Modifier.fillMaxSize().then(sideways)) {
        val maxH = maxHeight * 0.86f
        val wide = constraints.maxWidth.toFloat()
        Box(
            Modifier.fillMaxSize().graphicsLayer { alpha = shown() }
                .background(shade)
                .clickable(remember { MutableInteractionSource() }, null, tap = Tap.None, onClick = onDismiss),
        )
        Column(
            modifier.align(Alignment.BottomCenter).widthIn(max = maxWidth).fillMaxWidth().heightIn(max = maxH)
                .onSizeChanged { h = it.height.coerceAtLeast(1) }
                .graphicsLayer { translationY = (1f - k.value) * h + drag; translationX = aside.value * wide }
                .clip(RoundedCornerShape(topStart = th.corner(24.dp), topEnd = th.corner(24.dp))).background(th.c.slotLifted)
                .sheetDrag(offset = { drag }, setOffset = { drag = it }, height = { h }, onDismiss = onDismiss)
                .navigationBarsPadding().imePadding().padding(bottom = 8.dp),
        ) {
            SheetHandle()
            // Its rows are not part of the settings group it was opened from.
            CompositionLocalProvider(LocalIconColumn provides null) {
                Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState())) { content() }
                footer?.invoke()
            }
        }
    }
    PredictiveBackHandler(enabled = open) { progress ->
        try {
            progress.collect { drag = it.progress * h * BACK_SHEET_TRAVEL }
            onDismiss()
        } catch (c: CancellationException) {
            scope.launch { animate(drag, 0f, 0f, m.dropSpring.spec()) { x, _ -> drag = x } }
            throw c
        }
    }
}

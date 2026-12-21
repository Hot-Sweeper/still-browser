// What a pack brings besides values, drawn by the kit (PACK-FORMAT.md, Images and Gestures):
// a picture behind a page that stays readable, the default cover, and the gestures and keys
// of a place doing what the person, a pack or the app chose. Each follows the app's packs
// (LocalPacks). The web's StillUI.background, cover, gestures and keys.
package app.still.kit

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Rect as PixelRect
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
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
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.input.key.KeyEvent
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isAltPressed
import androidx.compose.ui.input.key.isCtrlPressed
import androidx.compose.ui.input.key.isMetaPressed
import androidx.compose.ui.input.key.isShiftPressed
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import app.still.kit.packs.Arrange
import app.still.kit.packs.PackImage
import app.still.kit.packs.mutedOnPicture
import app.still.kit.packs.scrimFor
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlin.math.abs
import kotlin.math.sign

/* ----------------------------------------------------------- pictures */

/** A picture decoded by Android's own decoder, no longer than [long] px on its long side. */
private fun decode(bytes: ByteArray, long: Int): Bitmap? = runCatching {
    val size = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, size)
    var sample = 1
    while (maxOf(size.outWidth, size.outHeight) / (sample * 2) >= long) sample *= 2
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sample })
}.getOrNull()

private class PageArt(val of: Any, val picture: ImageBitmap, val scrim: Float, val muted: Color)

/** The theme a picture is for: OLED, dark or light. */
private fun StillTheme.context() = when { name == "oled" -> "oled"; dark -> "dark"; else -> "light" }

/**
 * A page with its canvas behind it, and a pack's picture on that canvas when one brings
 * background/[place] (declare the place in the app's contract). Give it the page's frame, in
 * place of the page's own background, not the part that scrolls. As much of the canvas lies
 * over the picture as the text on it needs, measured from the picture's own pixels, so
 * everything stays readable on any picture. In OLED it shows only when the pack made one for
 * OLED; otherwise black stays black.
 */
@Composable
fun StillBackground(place: String, modifier: Modifier = Modifier, packs: PacksState? = LocalPacks.current, content: @Composable BoxScope.() -> Unit) {
    val th = LocalStill.current
    val cx = th.context()
    val picture = remember(packs, packs?.version, place, cx) { packs?.engine?.background(place, cx) }
    val of: Any? = picture?.let { listOf(System.identityHashCode(it.bytes), cx, th.c.canvas, th.c.pill, th.c.text, th.c.muted, th.c.accent) }
    var art by remember { mutableStateOf<PageArt?>(null) }
    LaunchedEffect(of) {
        if (picture == null || of == null) { art = null; return@LaunchedEffect }
        val look = packs!!.engine.look()
        art = withContext(Dispatchers.Default) {
            val bmp = decode(picture.bytes, 2560) ?: return@withContext null
            // Small, over the canvas, so a see-through picture is judged as it looks.
            val small = Bitmap.createBitmap(48, 48, Bitmap.Config.ARGB_8888)
            android.graphics.Canvas(small).apply { drawColor(th.c.canvas.toArgb()); drawBitmap(bmp, null, PixelRect(0, 0, 48, 48), android.graphics.Paint(android.graphics.Paint.FILTER_BITMAP_FLAG)) }
            val px = IntArray(48 * 48).also { small.getPixels(it, 0, 48, 0, 0, 48, 48) }
            val scrim = scrimFor(look, cx, px.map { doubleArrayOf((it shr 16 and 255).toDouble(), (it shr 8 and 255).toDouble(), (it and 255).toDouble()) })
            PageArt(of, bmp.asImageBitmap(), scrim.toFloat(), cssColor(mutedOnPicture(look, cx)) ?: th.c.muted)
        }
    }
    val a = art?.takeIf { it.of == of }
    val reduced = reducedMotion()
    val shown = remember { Animatable(0f) }
    LaunchedEffect(a) {
        shown.snapTo(if (a == null || reduced) 1f else 0f)
        if (a != null && !reduced) shown.animateTo(1f, tween(th.motion.sheetEnterMs, easing = th.motion.easeOut))
    }
    Box(modifier.background(th.canvas)) {
        if (a != null) Box(Modifier.matchParentSize().graphicsLayer { alpha = shown.value }) {
            Image(a.picture, null, Modifier.matchParentSize(), contentScale = ContentScale.Crop)
            Box(Modifier.matchParentSize().background(th.canvas.copy(alpha = a.scrim)))
        }
        if (a == null) content()
        else CompositionLocalProvider(LocalStill provides th.copy(c = th.c.copy(muted = a.muted))) { content() }
    }
}

/** A pack's default cover, read once for every place that shows it. */
@Immutable
internal class CoverArt private constructor(val svg: PackSvgArt?, val picture: ImageBitmap?) {
    companion object {
        fun of(image: PackImage?): CoverArt? = when (image) {
            null -> null
            is PackImage.Svg -> PackSvgArt.parse(image.svg)?.let { CoverArt(it, null) }
            is PackImage.Picture -> decode(image.bytes, 640)?.let { CoverArt(null, it.asImageBitmap()) }
        }
    }
}

/** Where something has no cover of its own: [own], the app's stand-in, or a pack's (`cover`) in its place. */
@Composable
fun StillCover(modifier: Modifier = Modifier, packs: PacksState? = LocalPacks.current, own: @Composable BoxScope.() -> Unit) {
    val th = LocalStill.current
    val art = packs?.cover
    Box(modifier) {
        when {
            art?.svg != null -> Canvas(Modifier.matchParentSize()) { art.svg.draw(this, th.c.text, fill = true) }
            art?.picture != null -> Image(art.picture, null, Modifier.matchParentSize(), contentScale = ContentScale.Crop)
            else -> own()
        }
    }
}

/* ----------------------------------------------------------- gestures */

/** Which swipe a finger [dx], [dy] px along is, on its [axis]. */
internal fun swipeSide(axis: Axis, dx: Float, dy: Float): String = if (axis == Axis.Sideways) (if (dx > 0) "swipeRight" else "swipeLeft") else if (dy > 0) "swipeDown" else "swipeUp"

/** Past this many px a swipe on something [size] px long acts when let go: the look's share of it, a row's arm at most. */
internal fun swipeArm(axis: Axis, size: Float, shape: StillShape, density: Float): Float =
    minOf(size * shape.swipeCommitFraction, shape.rowSwipeArm * density * if (axis == Axis.Sideways) 1.5f else 1f)

/** Still's edge stretch: at most 7.5 % of the length, however far the finger goes. */
internal fun stretch(d: Float, size: Float): Float { val k = abs(d) / size; return sign(d) * size * .075f * k / (k + .35f) }

/** Soft rubber band past a limit. */
internal fun rubber(x: Float, limit: Float): Float = if (abs(x) <= limit) x else sign(x) * (limit + (abs(x) - limit) * .25f)

/** The action a trigger does here now, from the app's [actions]; null for nothing. */
private fun act(packs: PacksState?, trigger: String, actions: Map<String, () -> Unit>): (() -> Unit)? = packs?.engine?.gesture(trigger)?.let { actions[it] }

/** Every action a place offers, by name, for TalkBack's menu: a gesture is never the only way. */
private fun Modifier.spoken(packs: PacksState?, place: String, actions: Map<String, () -> Unit>): Modifier {
    val named = Arrange.GESTURES.mapNotNull { packs?.engine?.gesture("$place.$it") }.distinct().filter { it in actions }
    return if (named.isEmpty()) this else semantics { customActions = named.map { n -> CustomAccessibilityAction(packs!!.engine.actionTitle(n)) { actions.getValue(n)(); true } } }
}

/**
 * The gestures of one [place] (cover, mini, bar, tab, video, map, page), each doing what the
 * person, a pack or the app chose. [actions]: the names the app declares in
 * contracts/gestures.json. A swipe leans with the finger, arms with a firmer tap and acts when
 * let go past the look's commit share or with a flick; a double tap and a hold act at once. A
 * trigger with nothing on it is left to the page: scrolling and single taps stay as they are,
 * and what lies inside gets every touch first. Rows swipe with [StillSwipeRow].
 */
fun Modifier.stillGestures(place: String, actions: Map<String, () -> Unit>, enabled: Boolean = true): Modifier = composed {
    val packs = LocalPacks.current
    packs?.version
    val th = LocalStill.current
    val view = LocalView.current
    val scope = rememberCoroutineScope()
    val reduced = reducedMotion()
    val now by rememberUpdatedState(Arrange.GESTURES.mapNotNull { g -> act(packs, "$place.$g", actions)?.let { g to it } }.toMap())
    val shape by rememberUpdatedState(th.shape)
    var x by remember { mutableFloatStateOf(0f) }
    var y by remember { mutableFloatStateOf(0f) }
    if (!enabled) return@composed this
    this.spoken(packs, place, actions).graphicsLayer { translationX = x; translationY = y }.pointerInput(place) {
        var tapAt = 0L
        var tapOn = Offset.Zero
        awaitEachGesture {
            val down = awaitFirstDown(requireUnconsumed = false)
            if (now.isEmpty()) return@awaitEachGesture
            val vt = VelocityTracker()
            vt.addPosition(down.uptimeMillis, down.position)
            var axis: Axis? = null
            var armed = false
            var held = false
            var side = ""
            var d = 0f
            val hold = now["longPress"]
            while (true) {
                val event = when {
                    // The hold fired: the rest of this touch is nobody else's.
                    held -> awaitPointerEvent(PointerEventPass.Initial)
                    hold != null && axis == null -> withTimeoutOrNull((viewConfiguration.longPressTimeoutMillis - (android.os.SystemClock.uptimeMillis() - down.uptimeMillis)).coerceAtLeast(1)) { awaitPointerEvent() }
                    else -> awaitPointerEvent()
                }
                if (event == null) { held = true; Tactile.play(view, Tap.Long); hold!!(); continue }
                val c = event.changes.firstOrNull { it.id == down.id } ?: break
                if (held) { c.consume(); if (!c.pressed) break; continue }
                vt.addPosition(c.uptimeMillis, c.position)
                val off = c.position - down.position
                if (!c.pressed) {
                    if (axis == null) {
                        val twice = now["doubleTap"]
                        if (twice != null && c.uptimeMillis - tapAt < viewConfiguration.doubleTapTimeoutMillis && (c.position - tapOn).getDistance() < 40.dp.toPx()) { tapAt = 0L; Tactile.play(view, Tap.Confirm); twice() }
                        else { tapAt = c.uptimeMillis; tapOn = c.position }
                    } else {
                        val v = vt.calculateVelocity().let { if (axis == Axis.Sideways) it.x else it.y }
                        val flick = abs(v) > shape.swipeCommitVelocity * 1000f * density && sign(v) == sign(d)
                        val run = now[side]
                        if (run != null && (armed || flick)) { Tactile.play(view, Tap.Confirm); run() }
                    }
                    break
                }
                if (axis == null) {
                    if (c.isConsumed) return@awaitEachGesture
                    axis = decideAxis(off.x, off.y, viewConfiguration.touchSlop) ?: continue
                    if (now[swipeSide(axis, off.x, off.y)] == null) return@awaitEachGesture // the page's own
                }
                c.consume()
                val sideways = axis == Axis.Sideways
                val long = (if (sideways) size.width else size.height).toFloat().coerceAtLeast(1f)
                d = if (sideways) off.x else off.y
                side = swipeSide(axis, off.x, off.y)
                val on = now[side] != null
                val lean = if (on) stretch(d, long) * 2f else 0f
                if (sideways) x = lean else y = lean
                val past = on && abs(d) >= swipeArm(axis, long, shape, density)
                if (past != armed) { armed = past; Tactile.play(view, if (past) Tap.Arm else Tap.Disarm) }
            }
            if (x != 0f || y != 0f) scope.launch {
                if (reduced) { x = 0f; y = 0f } else {
                    val fx = x; val fy = y
                    Animatable(1f).animateTo(0f, th.motion.stripSpring.spec()) { x = fx * value; y = fy * value }
                }
            }
        }
    }
}

/**
 * A row that swipes: right does row.swipeRight, left row.swipeLeft, as the person, a pack or
 * the app chose. The row follows the finger with the action's icon behind it, arms at 80 dp
 * with a firmer tap (and disarms on the way back), and springs back whatever happens.
 * [actions] by the names in contracts/gestures.json, [icons] for the hint.
 */
@Composable
fun StillSwipeRow(actions: Map<String, () -> Unit>, icons: Map<String, StillGlyph>, modifier: Modifier = Modifier, enabled: Boolean = true, content: @Composable BoxScope.() -> Unit) {
    val packs = LocalPacks.current
    packs?.version
    val th = LocalStill.current
    val m = th.motion
    val view = LocalView.current
    val scope = rememberCoroutineScope()
    val density = LocalDensity.current
    val reduced = reducedMotion()
    val right = packs?.engine?.gesture("row.swipeRight")?.takeIf { it in actions }
    val left = packs?.engine?.gesture("row.swipeLeft")?.takeIf { it in actions }
    val sides by rememberUpdatedState(right to left)
    val todo by rememberUpdatedState(actions)
    val arm = with(density) { th.shape.rowSwipeArm.dp.toPx() }
    val armPx by rememberUpdatedState(arm)
    var x by remember { mutableFloatStateOf(0f) }
    val armed = abs(x) >= arm
    val swipe = if (!enabled || (right == null && left == null)) Modifier else Modifier.pointerInput(Unit) {
        var vt = VelocityTracker()
        var raw = 0f
        var was = false
        detectSliderDrag(
            onDragStart = { raw = 0f; was = false; vt = VelocityTracker() },
            onDragEnd = {
                val name = if (x > 0) sides.first else sides.second
                if (was && name != null) { Tactile.play(view, Tap.Confirm); todo[name]?.invoke() }
                val v = vt.calculateVelocity().x
                scope.launch { if (reduced) x = 0f else Animatable(x).animateTo(0f, m.dropSpring.spec(), v) { x = value } }
            },
            onDragCancel = { scope.launch { if (reduced) x = 0f else Animatable(x).animateTo(0f, m.dropSpring.spec()) { x = value } } },
        ) { c, dx ->
            c.consume()
            vt.addPosition(c.uptimeMillis, Offset(c.position.x, 0f))
            raw += dx
            x = if ((if (raw > 0) sides.first else sides.second) == null) 0f else rubber(raw, armPx * 1.35f)
            val past = abs(x) >= armPx
            if (past != was) { was = past; Tactile.play(view, if (past) Tap.Arm else Tap.Disarm) }
        }
    }
    Box(modifier.spoken(packs, "row", actions).then(swipe)) {
        if (x != 0f) {
            val name = if (x > 0) right else left
            val fill by animateColorAsState(if (armed) th.c.text else th.c.text.copy(alpha = th.shape.emptySlotFill), tween(m.peekExitMs, easing = m.easeOut), label = "hint")
            val ink by animateColorAsState(if (armed) th.canvas else th.c.muted, tween(m.peekExitMs, easing = m.easeOut), label = "ink")
            val k by animateFloatAsState(if (armed) 1.08f else .6f + (abs(x) / arm).coerceAtMost(1f) * .4f, tween(m.pressOutMs, easing = m.easeOvershoot), label = "grow")
            Box(Modifier.matchParentSize()) {
                Box(
                    Modifier.align(if (x > 0) Alignment.CenterStart else Alignment.CenterEnd).padding(vertical = 4.dp).width(with(density) { abs(x).toDp() }).fillMaxHeight()
                        .clip(rounded(10.dp)).background(fill),
                    contentAlignment = Alignment.Center,
                ) { name?.let { icons[it] }?.let { GlyphIcon(it, ink, 22.dp, Modifier.graphicsLayer { scaleX = k; scaleY = k }) } }
            }
        }
        Box(Modifier.graphicsLayer { translationX = x }, content = content)
    }
}

/* --------------------------------------------------------------- keys */

private val KEY_CODES = mapOf(
    android.view.KeyEvent.KEYCODE_SPACE to "space", android.view.KeyEvent.KEYCODE_DPAD_LEFT to "left", android.view.KeyEvent.KEYCODE_DPAD_RIGHT to "right",
    android.view.KeyEvent.KEYCODE_DPAD_UP to "up", android.view.KeyEvent.KEYCODE_DPAD_DOWN to "down", android.view.KeyEvent.KEYCODE_MOVE_HOME to "home", android.view.KeyEvent.KEYCODE_MOVE_END to "end",
    android.view.KeyEvent.KEYCODE_PAGE_UP to "pageup", android.view.KeyEvent.KEYCODE_PAGE_DOWN to "pagedown", android.view.KeyEvent.KEYCODE_INSERT to "insert", android.view.KeyEvent.KEYCODE_FORWARD_DEL to "delete",
)

/** The trigger a key press is ("key.ctrl-k"), or null for one nobody may change (back, Escape, Tab, Enter) or Still does not name. */
fun keyTrigger(e: KeyEvent): String? {
    val native = e.nativeKeyEvent
    val code = native.keyCode
    val name = KEY_CODES[code] ?: if (code in android.view.KeyEvent.KEYCODE_F1..android.view.KeyEvent.KEYCODE_F12) "f${code - android.view.KeyEvent.KEYCODE_F1 + 1}"
        else native.displayLabel.takeIf { it.code > 32 }?.toString() ?: return null
    return Arrange.keyTrigger(name, e.isCtrlPressed, e.isAltPressed, e.isShiftPressed, e.isMetaPressed)
}

/**
 * The keys (key.space, key.ctrl-k, ...) the app offers in the phone form, for a keyboard on a
 * phone or tablet. Put it on the app's root: a field or a control in focus has its keys first.
 */
fun Modifier.stillKeys(actions: Map<String, () -> Unit>): Modifier = composed {
    val packs = LocalPacks.current
    packs?.version
    val todo by rememberUpdatedState(actions)
    onKeyEvent { e ->
        if (e.type != KeyEventType.KeyDown) return@onKeyEvent false
        val run = keyTrigger(e)?.let { act(packs, it, todo) } ?: return@onKeyEvent false
        run()
        true
    }
}

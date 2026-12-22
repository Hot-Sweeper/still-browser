// Still's small controls: the glyph, round and pill buttons, the action pill with its
// busy ring, and the segmented control that can be dragged.
package app.still.kit

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.drag
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.PointerInputChange
import androidx.compose.ui.input.pointer.PointerInputScope
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import kotlin.math.abs
import kotlin.math.round
import kotlin.math.roundToInt

/** One of Still's shared icons, faded as a whole when it would overlap itself. */
@Composable
fun GlyphIcon(glyph: StillGlyph, color: Color, size: Dp = 22.dp, modifier: Modifier = Modifier) {
    // A pack's drawing may overlap itself too.
    val fade = glyphFade(color, (glyph.fill && glyph.stroke > 0f) || glyph.id in LocalStillIcons.current)
    StillIcon(glyph, if (fade < 1f) color.copy(alpha = 1f) else color, size, modifier.faded(fade))
}

/** A round button that presses to the press scale and springs back, like desktop's. */
@Composable
fun RoundButton(glyph: StillGlyph, description: String, onClick: () -> Unit, size: Dp = 44.dp, enabled: Boolean = true, tint: Color? = null, fill: Color? = null) {
    val t = LocalStill.current
    val source = remember { MutableInteractionSource() }
    Box(
        Modifier
            .size(size)
            .pressable(source)
            .clip(CircleShape)
            .background(fill ?: t.c.text.copy(alpha = 0.07f))
            .clickable(source, StillRipple, enabled = enabled, role = Role.Button, onClick = onClick)
            .semantics { contentDescription = description },
        contentAlignment = Alignment.Center,
    ) {
        GlyphIcon(glyph, (tint ?: t.c.text).copy(alpha = if (enabled) 1f else 0.35f), 20.dp)
    }
}

/** A pill button: filled for the one main action, quiet otherwise. */
@Composable
fun PillButton(text: String, onClick: () -> Unit, filled: Boolean = false, height: Dp = 40.dp, modifier: Modifier = Modifier, enabled: Boolean = true, danger: Boolean = false) {
    val t = LocalStill.current
    val source = remember { MutableInteractionSource() }
    val fg = when { filled -> t.canvas; danger -> t.danger; else -> t.c.text }
    Box(
        modifier
            .height(height)
            .pressable(source)
            .clip(RoundedCornerShape(height / 2))
            .background(if (filled) t.c.text else t.c.text.copy(alpha = 0.08f))
            .clickable(source, StillRipple, enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = 18.dp),
        contentAlignment = Alignment.Center,
    ) {
        BasicText(text, maxLines = 1, style = t.type.label.copy(color = fg.copy(alpha = if (enabled) 1f else 0.4f)))
    }
}

/**
 * A true pill with one action (Install, Undo, Add): filled for the main one. Busy, it is
 * disabled and shows a ring, filling with [progress] when it is known.
 */
@Composable
fun ActionPill(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, filled: Boolean = false, glyph: StillGlyph? = null, busy: Boolean = false, progress: Float? = null, height: Dp = 48.dp, compact: Boolean = false) {
    val th = LocalStill.current
    val source = remember { MutableInteractionSource() }
    val fg = if (filled) th.canvas else th.c.text
    Row(
        modifier.height(height).pressable(source).clip(CircleShape)
            .background(if (filled) th.c.text else th.c.text.copy(alpha = 0.09f))
            .clickable(source, StillRipple, enabled = !busy, role = Role.Button, onClick = onClick)
            .padding(horizontal = if (compact) 12.dp else 20.dp),
        horizontalArrangement = Arrangement.Center,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        when {
            busy -> Spinner(fg, 18.dp, progress)
            glyph != null -> GlyphIcon(glyph, fg, 18.dp)
        }
        if (busy || glyph != null) Spacer(Modifier.width(8.dp))
        BasicText(text, maxLines = 1, style = th.type.label.copy(color = fg, fontSize = (if (compact) 14 else 15).sp * th.type.scale))
    }
}

/** A ring: filled to [progress] when it is known, else turning. */
@Composable
fun Spinner(color: Color, size: Dp = 18.dp, progress: Float? = null) {
    val turn = if (progress == null) rememberInfiniteTransition(label = "spin").animateFloat(0f, 360f, infiniteRepeatable(tween(900, easing = LinearEasing), RepeatMode.Restart), label = "turn").value else 0f
    Canvas(Modifier.size(size)) {
        val w = this.size.minDimension * 0.11f
        val r = androidx.compose.ui.geometry.Size(this.size.width - w, this.size.height - w)
        val at = Offset(w / 2, w / 2)
        drawArc(color.copy(alpha = color.alpha * 0.22f), 0f, 360f, false, at, r, style = Stroke(w))
        if (progress != null) drawArc(color, -90f, 360f * progress.coerceIn(0f, 1f), false, at, r, style = Stroke(w, cap = StrokeCap.Round))
        else drawArc(color, turn - 90f, 90f, false, at, r, style = Stroke(w, cap = StrokeCap.Round))
    }
}

/** Which way a drag goes, decided once from its first few dp. */
enum class Axis { Sideways, Upright }

/** The axis of a drag past the touch slop; null before. Sideways only when clearly more sideways. */
fun decideAxis(dx: Float, dy: Float, slop: Float): Axis? {
    if (dx * dx + dy * dy < slop * slop) return null
    return if (abs(dx) > abs(dy) * 1.15f) Axis.Sideways else Axis.Upright
}

/**
 * A sideways drag that gives a list first refusal: a fast scroll can cross both slops in
 * one event, so it only takes the gesture when the first movement past slop is clearly
 * sideways. Taps stay with whatever is under the finger.
 */
suspend fun PointerInputScope.detectSliderDrag(
    onDragStart: (Offset) -> Unit,
    onDragEnd: () -> Unit,
    onDragCancel: () -> Unit,
    onDrag: (PointerInputChange, Float) -> Unit,
) = awaitEachGesture {
    val down = awaitFirstDown(requireUnconsumed = false)
    val slop = viewConfiguration.touchSlop
    while (true) {
        val c = awaitPointerEvent().changes.singleOrNull() ?: return@awaitEachGesture
        if (c.id != down.id || c.isConsumed || !c.pressed) return@awaitEachGesture
        val d = c.position - down.position
        when (decideAxis(d.x, d.y, slop)) {
            null -> if (awaitPointerEvent(PointerEventPass.Final).changes.any { it.isConsumed }) return@awaitEachGesture
            Axis.Upright -> return@awaitEachGesture
            Axis.Sideways -> {
                val pastSlop = d * (1f - slop / d.getDistance())
                onDragStart(c.position - pastSlop)
                onDrag(c, pastSlop.x)
                break
            }
        }
    }
    if (drag(down.id) { onDrag(it, it.positionChange().x) }) onDragEnd() else onDragCancel()
}

/**
 * How a few words share one track of [room] px (still-ui.js segments, fit): equal parts while
 * every word fits its own, else each part as wide as its word needs, with what is left shared
 * out. A place in between (a pill that glides or is dragged) lies between two parts.
 */
internal class SegmentParts(private val widths: List<Float>) {
    private val lefts = widths.runningFold(0f, Float::plus)
    private val last = widths.size - 1
    fun width(i: Int) = widths[i]
    private fun between(p: Float, of: (Int) -> Float): Float {
        val i = p.toInt().coerceIn(0, last)
        val n = (i + 1).coerceAtMost(last)
        return of(i) + (of(n) - of(i)) * (p - i).coerceIn(0f, 1f)
    }
    fun widthAt(p: Float) = between(p) { widths[it] }
    /** Past either end it goes on at that end's own width. */
    fun leftAt(p: Float) = when {
        p < 0f -> p * widths[0]
        p > last -> lefts[last] + (p - last) * widths[last]
        else -> between(p) { lefts[it] }
    }
    /** The place whose left edge is at [x]: what [leftAt] turns around. */
    fun at(x: Float): Float {
        if (x < 0f) return x / widths[0]
        for (i in 0 until last) if (x < lefts[i + 1]) return i + (x - lefts[i]) / widths[i]
        return last + (x - lefts[last]) / widths[last]
    }
    /** The part a finger at [x] is on. */
    fun under(x: Float) = (1..last).lastOrNull { x >= lefts[it] } ?: 0
}
/** The parts for words that [need] so much each, or null when they do not fit side by side: then they stand as chips. */
internal fun segmentParts(need: List<Float>, room: Float): SegmentParts? {
    val spare = room - need.sum()
    return when {
        need.max() <= room / need.size -> SegmentParts(need.map { room / need.size })
        spare >= 0f -> SegmentParts(need.map { it + spare / need.size })
        else -> null
    }
}

/**
 * Words in one pill track; a filled pill slides behind the chosen word (segment slide,
 * ease-in-out). Radii concentric: track 20, segments 17, 3 dp in. The pill can be
 * dragged: it follows the finger, ticks at each word and settles on the nearest one.
 * Equal parts while every word fits; a long word makes the parts as wide as their words, and
 * when that is too wide too they stand as chips on more lines. A word is never cut or shrunk.
 * [chosen] < 0: nothing chosen yet (the words are buttons).
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun Segmented(
    options: List<String>, chosen: Int, onSelect: (Int) -> Unit, modifier: Modifier = Modifier,
    /** Pictures in place of the words; the words stay for TalkBack. */
    glyphs: List<StillGlyph>? = null,
    /** Where pages under it stand while swiped (2.4 = most of the way from the third to the fourth). */
    follow: Float? = null,
) {
    val t = LocalStill.current
    val word = t.type.title.copy(fontSize = t.type.small.fontSize)
    val measure = rememberTextMeasurer()
    val density = LocalDensity.current
    val need = remember(options, glyphs != null, word, density) {
        with(density) { if (glyphs != null) options.map { 20.dp.toPx() } else options.map { measure.measure(it, word, maxLines = 1).size.width + 16.dp.toPx() } }
    }
    BoxWithConstraints(modifier) {
        val room = constraints.maxWidth - with(density) { 6.dp.toPx() }
        val parts = remember(need, room) { segmentParts(need, room) }
        if (parts != null) SegmentTrack(options, chosen, onSelect, glyphs, follow, parts, word)
        else FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            options.forEachIndexed { i, label -> Chip(label, i == chosen, role = Role.RadioButton) { onSelect(i) } }
        }
    }
}

@Composable
private fun SegmentTrack(options: List<String>, chosen: Int, onSelect: (Int) -> Unit, glyphs: List<StillGlyph>?, follow: Float?, parts: SegmentParts, word: TextStyle) {
    val t = LocalStill.current
    val m = t.motion
    val scope = rememberCoroutineScope()
    val view = LocalView.current
    val sound = !LocalTrusted.current
    val chosenNow by rememberUpdatedState(chosen)
    val selectNow by rememberUpdatedState(onSelect)
    val none = chosen < 0
    val position = remember { Animatable(chosen.coerceAtLeast(0).toFloat()) }
    var hidden by remember { mutableStateOf(none) }
    var dragging by remember { mutableStateOf(false) }
    LaunchedEffect(chosen, follow != null) {
        if (none) { hidden = true; return@LaunchedEffect }
        if (hidden) { position.snapTo(chosen.toFloat()); hidden = false }
        else if (follow == null && !dragging) position.animateTo(chosen.toFloat(), tween(m.segmentSlideMs, easing = m.easeInOut))
    }
    LaunchedEffect(follow) { if (follow != null && !dragging && !none) position.snapTo(follow) }
    val last = (options.size - 1).toFloat()
    val near = round(position.value).toInt().coerceIn(0, options.size - 1)
    val density = LocalDensity.current
    Box(
        Modifier
            .fillMaxWidth()
            .height(40.dp)
            .clip(RoundedCornerShape(20.dp))
            .background(t.c.text.copy(alpha = 0.08f))
            .pointerInput(parts) {
                val inset = 3.dp.toPx()
                var x = 0f // the pill's left edge, 1:1 with the finger
                var ticked = 0
                val velocity = VelocityTracker()
                detectSliderDrag(
                    onDragStart = { offset ->
                        dragging = true
                        velocity.resetTracking()
                        x = parts.leftAt(position.value)
                        ticked = round(position.value).toInt()
                        // Grabbed off the pill: it comes to the finger first.
                        val under = parts.under(offset.x - inset)
                        if (under != ticked) { x = parts.leftAt(under.toFloat()); ticked = under; scope.launch { position.animateTo(under.toFloat(), tween(m.glide(160), easing = m.easeOut)) } }
                    },
                    onDragEnd = {
                        // A throw carries on: where the pill would coast to in 0.12 s, rounded to a word.
                        val coast = velocity.calculateVelocity().x * 0.12f
                        val target = round(parts.at(parts.leftAt(position.value) + coast)).toInt().coerceIn(0, options.size - 1)
                        dragging = false
                        scope.launch { position.animateTo(target.toFloat(), m.dropSpring.spec()) }
                        if (target != chosenNow) selectNow(target)
                    },
                    onDragCancel = {
                        dragging = false
                        scope.launch { position.animateTo(chosenNow.coerceAtLeast(0).toFloat(), m.dropSpring.spec()) }
                    },
                ) { change, dx ->
                    change.consume()
                    velocity.addPosition(change.uptimeMillis, change.position)
                    x += dx
                    val at = parts.at(x)
                    // Past either end it resists, like a rubber band.
                    val shown = when {
                        at < 0f -> at * 0.25f
                        at > last -> last + (at - last) * 0.25f
                        else -> at
                    }
                    scope.launch { position.snapTo(shown) }
                    val over = round(shown).toInt().coerceIn(0, options.size - 1)
                    if (over != ticked) { ticked = over; Tactile.play(view, Tap.Segment, sound) }
                }
            }
            .padding(3.dp),
    ) {
        Box(
            Modifier
                .offset { IntOffset(parts.leftAt(position.value).roundToInt(), 0) }
                .graphicsLayer { alpha = if (hidden) 0f else 1f }
                .width(with(density) { parts.widthAt(position.value).toDp() })
                .fillMaxHeight()
                .clip(RoundedCornerShape(17.dp))
                .background(t.own(if (t.dark) t.c.text.copy(alpha = 0.22f) else t.c.pillStrong) { it.soulFill })
                .border(1.dp, t.own(if (t.dark) Color.Transparent else t.c.text.copy(alpha = 0.1f)) { it.soulEdge }, RoundedCornerShape(17.dp)),
        )
        Row(Modifier.fillMaxHeight(), horizontalArrangement = Arrangement.Start, verticalAlignment = Alignment.CenterVertically) {
            options.forEachIndexed { i, label ->
                Box(
                    Modifier
                        .width(with(density) { parts.width(i).toDp() })
                        .fillMaxHeight()
                        .clip(RoundedCornerShape(17.dp))
                        .clickable(role = Role.RadioButton, tap = if (i == chosen) Tap.None else null) { onSelect(i) }
                        .semantics { selected = i == chosen; role = Role.RadioButton; contentDescription = label },
                    contentAlignment = Alignment.Center,
                ) {
                    val color = if (hidden || i == near) t.c.text else t.c.muted
                    if (glyphs != null) GlyphIcon(glyphs[i], color, 20.dp)
                    else BasicText(label, style = word.copy(color = color), maxLines = 1, softWrap = false)
                }
            }
        }
    }
}

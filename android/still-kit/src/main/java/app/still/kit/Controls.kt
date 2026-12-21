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
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.TextAutoSize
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
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import kotlin.math.abs
import kotlin.math.round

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
 * Words in one pill track; a filled pill slides behind the chosen word (segment slide,
 * ease-in-out). Radii concentric: track 20, segments 17, 3 dp in. The pill can be
 * dragged: it follows the finger, ticks at each word and settles on the nearest one.
 * [chosen] < 0: nothing chosen yet (the words are buttons).
 */
@Composable
fun Segmented(
    options: List<String>, chosen: Int, onSelect: (Int) -> Unit, modifier: Modifier = Modifier,
    /** Pictures in place of the words; the words stay for TalkBack. */
    glyphs: List<StillGlyph>? = null,
    /** Where pages under it stand while swiped (2.4 = most of the way from the third to the fourth). */
    follow: Float? = null,
) {
    val t = LocalStill.current
    val m = t.motion
    val scope = rememberCoroutineScope()
    val view = LocalView.current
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
    BoxWithConstraints(
        modifier
            .height(40.dp)
            .clip(RoundedCornerShape(20.dp))
            .background(t.c.text.copy(alpha = 0.08f))
            .pointerInput(options.size) {
                val inset = 3.dp.toPx()
                var at = 0f
                var ticked = 0
                val velocity = VelocityTracker()
                detectSliderDrag(
                    onDragStart = { offset ->
                        dragging = true
                        velocity.resetTracking()
                        at = position.value
                        ticked = round(at).toInt()
                        // Grabbed off the pill: it comes to the finger first.
                        val segmentPx = (size.width - 2 * inset) / options.size
                        val under = ((offset.x - inset) / segmentPx).toInt().coerceIn(0, options.size - 1)
                        if (under != ticked) { at = under.toFloat(); ticked = under; scope.launch { position.animateTo(at, tween(m.glide(160), easing = m.easeOut)) } }
                    },
                    onDragEnd = {
                        // A throw carries on: where the pill would coast to in 0.12 s, rounded to a word.
                        val segmentPx = (size.width - 2 * inset) / options.size
                        val coast = velocity.calculateVelocity().x / segmentPx * 0.12f
                        val target = round(position.value + coast).toInt().coerceIn(0, options.size - 1)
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
                    val segmentPx = (size.width - 2 * inset) / options.size
                    at += dx / segmentPx
                    // Past either end it resists, like a rubber band.
                    val shown = when {
                        at < 0f -> at * 0.25f
                        at > last -> last + (at - last) * 0.25f
                        else -> at
                    }
                    scope.launch { position.snapTo(shown) }
                    val over = round(shown).toInt().coerceIn(0, options.size - 1)
                    if (over != ticked) { ticked = over; Tactile.play(view, Tap.Segment) }
                }
            }
            .padding(3.dp),
    ) {
        val segment = maxWidth / options.size
        Box(
            Modifier
                .offset(x = segment * position.value)
                .graphicsLayer { alpha = if (hidden) 0f else 1f }
                .width(segment)
                .fillMaxHeight()
                .clip(RoundedCornerShape(17.dp))
                .background(t.own(if (t.dark) t.c.text.copy(alpha = 0.22f) else t.c.pillStrong) { it.soulFill })
                .border(1.dp, t.own(if (t.dark) Color.Transparent else t.c.text.copy(alpha = 0.1f)) { it.soulEdge }, RoundedCornerShape(17.dp)),
        )
        Row(Modifier.fillMaxHeight(), horizontalArrangement = Arrangement.Start, verticalAlignment = Alignment.CenterVertically) {
            options.forEachIndexed { i, label ->
                Box(
                    Modifier
                        .width(segment)
                        .fillMaxHeight()
                        .clip(RoundedCornerShape(17.dp))
                        .clickable(role = Role.RadioButton, tap = if (i == chosen) Tap.None else null) { onSelect(i) }
                        .semantics { selected = i == chosen; role = Role.RadioButton; contentDescription = label },
                    contentAlignment = Alignment.Center,
                ) {
                    val color = if (hidden || i == near) t.c.text else t.c.muted
                    if (glyphs != null) GlyphIcon(glyphs[i], color, 20.dp)
                    // At the largest font a long word shrinks to fit its part instead of being cut.
                    else BasicText(
                        label, style = t.type.title.copy(color = color, fontSize = t.type.small.fontSize), maxLines = 1,
                        autoSize = TextAutoSize.StepBased(minFontSize = 9.sp, maxFontSize = t.type.small.fontSize, stepSize = 0.5.sp),
                        modifier = Modifier.padding(horizontal = 6.dp),
                    )
                }
            }
        }
    }
}

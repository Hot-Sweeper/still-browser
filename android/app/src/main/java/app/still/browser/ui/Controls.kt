package app.still.browser.ui

import kotlinx.coroutines.launch
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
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
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/** Glyphs drawn on a 24-unit grid with round strokes, like desktop's icons. */
enum class Glyph {
    Back, Forward, Reload, Stop, Star, StarFilled, Share, Close, Phone, Desktop, Key, Check, Chevron, Search, Clear, Download,
    Mic, Camera, Location, Bell, Play, Network, Cookie, Storage, Link, Copy, Image, Eye, NewSlot, File, Up, Down, Palette, Calendar,
    History, Settings, Trash, Shield, Blocker,
}

// Outlines from a 24-unit path, stroked like the rest.
private val outlines = mapOf(
    Glyph.Mic to "M12 3.5a3 3 0 0 0-3 3v5.5a3 3 0 0 0 6 0V6.5a3 3 0 0 0-3-3Z M18.5 11v1a6.5 6.5 0 0 1-13 0v-1 M12 18.5v2.5",
    Glyph.Camera to "M15.5 10.5 20.5 7.5v9l-5-3 M4.5 6.5h9.5a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5H4.5A1.5 1.5 0 0 1 3 16V8a1.5 1.5 0 0 1 1.5-1.5Z",
    Glyph.Location to "M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11Z M12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z",
    Glyph.Bell to "M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 1.5h-15Z M10 20.5a2 2 0 0 0 4 0",
    Glyph.Play to "M8.5 5.5v13l10-6.5Z",
    Glyph.Network to "M5 12.5a10.5 10.5 0 0 1 14 0 M8.5 16a5.5 5.5 0 0 1 7 0 M12 19.5h.01 M2 9a15 15 0 0 1 20 0",
    Glyph.Cookie to "M12 3a9 9 0 1 0 9 9 4 4 0 0 1-5-5 4 4 0 0 1-4-4Z M8.5 10.5h.01 M15.5 15.5h.01 M11 16h.01",
    Glyph.Storage to "M4.5 6.5c0-1.7 3.4-3 7.5-3s7.5 1.3 7.5 3-3.4 3-7.5 3-7.5-1.3-7.5-3Z M4.5 6.5v11c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3v-11 M4.5 12c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3",
    Glyph.Link to "M10 13.5a4.5 4.5 0 0 0 6.8.5l2.7-2.7a4.5 4.5 0 0 0-6.4-6.4l-1.5 1.5 M14 10.5a4.5 4.5 0 0 0-6.8-.5l-2.7 2.7a4.5 4.5 0 0 0 6.4 6.4l1.5-1.5",
    Glyph.Copy to "M9.5 9h9a1.5 1.5 0 0 1 1.5 1.5v9a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 8 19.5v-9A1.5 1.5 0 0 1 9.5 9Z M5 15h-.5A1.5 1.5 0 0 1 3 13.5v-9A1.5 1.5 0 0 1 4.5 3h9A1.5 1.5 0 0 1 15 4.5V5",
    Glyph.Image to "M5.5 4h13A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5v-13A1.5 1.5 0 0 1 5.5 4Z M20 15l-4.5-4.5L6 20 M9 10.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z",
    Glyph.Eye to "M2.5 12s3.5-6.5 9.5-6.5S21.5 12 21.5 12s-3.5 6.5-9.5 6.5S2.5 12 2.5 12Z M12 14.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z",
    Glyph.NewSlot to "M12 8.5v7 M8.5 12h7 M6 3.5h12A2.5 2.5 0 0 1 20.5 6v12a2.5 2.5 0 0 1-2.5 2.5H6A2.5 2.5 0 0 1 3.5 18V6A2.5 2.5 0 0 1 6 3.5Z",
    Glyph.File to "M13.5 3H7a1.5 1.5 0 0 0-1.5 1.5v15A1.5 1.5 0 0 0 7 21h10a1.5 1.5 0 0 0 1.5-1.5V8Z M13.5 3v5h5",
    Glyph.Up to "M6.5 14.5 12 9l5.5 5.5",
    Glyph.Down to "M6.5 9.5 12 15l5.5-5.5",
    Glyph.Palette to "M12 3.5a8.5 8.5 0 0 0 0 17c.9 0 1.4-.6 1.4-1.4 0-.4-.2-.7-.4-1-.2-.3-.4-.6-.4-1 0-.8.6-1.4 1.4-1.4h1.6a4.9 4.9 0 0 0 4.9-4.9c0-4-3.8-7.3-8.5-7.3Z M7.5 11.5h.01 M10 7.5h.01 M14.5 7.5h.01",
    // Desktop's panel icons (still-window.js utilityMeta), so both read the same.
    Glyph.History to "M4.5 5.8v4.4h4.4M5 10a7.5 7.5 0 1 1 .8 5.2M12 7.6V12l3.1 1.8",
    Glyph.Settings to "M12 8.6a3.4 3.4 0 1 0 0 6.8 3.4 3.4 0 0 0 0-6.8Z M19.4 13.5a7.6 7.6 0 0 0 0-3l2-1.5-2-3.4-2.3.9a7.5 7.5 0 0 0-2.6-1.5L14.1 2.6h-4.2L9.5 5a7.5 7.5 0 0 0-2.6 1.5l-2.3-.9-2 3.4 2 1.5a7.6 7.6 0 0 0 0 3l-2 1.5 2 3.4 2.3-.9A7.5 7.5 0 0 0 9.5 19l.4 2.4h4.2l.4-2.4a7.5 7.5 0 0 0 2.6-1.5l2.3.9 2-3.4Z",
    // Site protection: a shield; the ad blocker: a ring with a stroke through it.
    Glyph.Shield to "M12 3.2 5 5.9v5.6c0 4.3 2.9 7.7 7 9.3 4.1-1.6 7-5 7-9.3V5.9Z",
    Glyph.Blocker to "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17Z M6 6l12 12",
    Glyph.Calendar to "M5.5 5h13A1.5 1.5 0 0 1 20 6.5v12a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5v-12A1.5 1.5 0 0 1 5.5 5Z M4 10h16 M8.5 3v4 M15.5 3v4",
)
private val parsed = HashMap<Glyph, Path>()

@Composable
fun GlyphIcon(glyph: Glyph, color: Color, size: Dp = 20.dp, modifier: Modifier = Modifier) {
    Canvas(modifier.size(size)) {
        val u = this.size.width / 24f
        val stroke = Stroke(1.8f * u, cap = StrokeCap.Round, join = StrokeJoin.Round)
        fun path(block: Path.() -> Unit) = Path().apply(block)
        fun DrawScope.line(vararg points: Pair<Float, Float>) {
            drawPath(path { moveTo(points[0].first * u, points[0].second * u); points.drop(1).forEach { lineTo(it.first * u, it.second * u) } }, color, style = stroke)
        }
        when (glyph) {
            Glyph.Back -> line(15f to 5.5f, 8.5f to 12f, 15f to 18.5f)
            Glyph.Forward -> line(9f to 5.5f, 15.5f to 12f, 9f to 18.5f)
            Glyph.Chevron -> line(9.5f to 6f, 15.5f to 12f, 9.5f to 18f)
            Glyph.Download -> { line(12f to 4f, 12f to 15f); line(7.5f to 10.5f, 12f to 15f, 16.5f to 10.5f); line(5f to 19.5f, 19f to 19.5f) }
            Glyph.Trash -> {
                // A bin: its lid with a small handle, a body narrowing to the foot, two ribs.
                line(4.5f to 6.75f, 19.5f to 6.75f)
                line(9.25f to 6.75f, 9.25f to 4.5f, 14.75f to 4.5f, 14.75f to 6.75f)
                line(6.5f to 6.75f, 7.6f to 19.5f, 16.4f to 19.5f, 17.5f to 6.75f)
                line(10.25f to 10.5f, 10.25f to 15.75f)
                line(13.75f to 10.5f, 13.75f to 15.75f)
            }
            Glyph.Close, Glyph.Clear -> { line(6.5f to 6.5f, 17.5f to 17.5f); line(17.5f to 6.5f, 6.5f to 17.5f) }
            Glyph.Stop -> { line(7f to 7f, 17f to 17f); line(17f to 7f, 7f to 17f) }
            Glyph.Check -> line(6.5f to 12.5f, 10f to 16f, 17.5f to 8f)
            Glyph.Reload -> {
                // A circle almost closed, its end turning into the arrow's corner.
                val p = androidx.compose.ui.graphics.vector.PathParser()
                    .parsePathString("M19 12a7 7 0 1 1-2.05-4.95M16.95 3.3V7.05H13.2").toPath()
                p.transform(androidx.compose.ui.graphics.Matrix().apply { scale(u, u) })
                drawPath(p, color, style = stroke)
            }
            Glyph.Star, Glyph.StarFilled -> {
                val p = path {
                    moveTo(12f * u, 3.7f * u); lineTo(14.5f * u, 8.8f * u); lineTo(20.1f * u, 9.6f * u); lineTo(16.05f * u, 13.55f * u)
                    lineTo(17.01f * u, 19.13f * u); lineTo(12f * u, 16.5f * u); lineTo(6.99f * u, 19.13f * u); lineTo(7.95f * u, 13.55f * u)
                    lineTo(3.9f * u, 9.6f * u); lineTo(9.5f * u, 8.8f * u); close()
                }
                if (glyph == Glyph.StarFilled) drawPath(p, color) else drawPath(p, color, style = stroke)
            }
            Glyph.Share -> { line(12f to 14.5f, 12f to 3.8f); line(8f to 7.5f, 12f to 3.8f, 16f to 7.5f); line(7f to 11f, 5.5f to 11f, 5.5f to 20f, 18.5f to 20f, 18.5f to 11f, 17f to 11f) }
            Glyph.Phone -> {
                drawRoundRect(color, Offset(7f * u, 2.75f * u), androidx.compose.ui.geometry.Size(10f * u, 18.5f * u), androidx.compose.ui.geometry.CornerRadius(2.75f * u), style = stroke)
                line(10.75f to 18f, 13.25f to 18f)
            }
            Glyph.Desktop -> {
                drawRoundRect(color, Offset(3.5f * u, 4.5f * u), androidx.compose.ui.geometry.Size(17f * u, 11.5f * u), androidx.compose.ui.geometry.CornerRadius(2.5f * u), style = stroke)
                line(9f to 20f, 15f to 20f)
            }
            Glyph.Key -> {
                drawCircle(color, 3.6f * u, Offset(8.5f * u, 12f * u), style = stroke)
                line(12.1f to 12f, 20f to 12f, 20f to 15f); line(17f to 12f, 17f to 14.5f)
            }
            Glyph.Search -> { drawCircle(color, 6f * u, Offset(10.5f * u, 10.5f * u), style = stroke); line(15f to 15f, 19.5f to 19.5f) }
            else -> {
                val base = parsed.getOrPut(glyph) { androidx.compose.ui.graphics.vector.PathParser().parsePathString(outlines.getValue(glyph)).toPath() }
                val p = Path().apply { addPath(base) }
                p.transform(androidx.compose.ui.graphics.Matrix().apply { scale(u, u) })
                drawPath(p, color, style = stroke)
            }
        }
    }
}

/** A round button that presses to 0.93 and springs back, like desktop's. */
@Composable
fun RoundButton(glyph: Glyph, description: String, onClick: () -> Unit, size: Dp = 44.dp, enabled: Boolean = true, tint: Color? = null, fill: Color? = null) {
    val t = LocalStill.current
    val source = remember { MutableInteractionSource() }
    val pressed by source.collectIsPressedAsState()
    val scale by animateFloatAsState(if (pressed) StillTokens.pressScale else 1f, tween(if (pressed) StillTokens.pressInMs else StillTokens.pressOutMs, easing = StillTokens.easeOutStrong), label = "press")
    Box(
        Modifier
            .size(size)
            .scale(scale)
            .clip(CircleShape)
            .background(fill ?: t.c.text.copy(alpha = 0.07f))
            .clickable(source, null, enabled = enabled, role = Role.Button, onClick = onClick)
            .semantics { contentDescription = description },
        contentAlignment = Alignment.Center,
    ) {
        GlyphIcon(glyph, (tint ?: t.c.text).copy(alpha = if (enabled) 1f else 0.35f))
    }
}

/** A pill button: filled for the one main action, quiet otherwise. */
@Composable
fun PillButton(text: String, onClick: () -> Unit, filled: Boolean = false, height: Dp = 40.dp, modifier: Modifier = Modifier, enabled: Boolean = true) {
    val t = LocalStill.current
    val source = remember { MutableInteractionSource() }
    val pressed by source.collectIsPressedAsState()
    val scale by animateFloatAsState(if (pressed) StillTokens.pressScale else 1f, tween(if (pressed) StillTokens.pressInMs else StillTokens.pressOutMs, easing = StillTokens.easeOutStrong), label = "press")
    Box(
        modifier
            .height(height)
            .scale(scale)
            .clip(RoundedCornerShape(height / 2))
            .background(if (filled) t.c.text else t.c.text.copy(alpha = 0.08f))
            .clickable(source, null, enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = 18.dp),
        contentAlignment = Alignment.Center,
    ) {
        BasicText(text, style = Type.label.copy(color = (if (filled) t.canvas else t.c.text).copy(alpha = if (enabled) 1f else 0.4f), fontSize = Type.label.fontSize))
    }
}

/**
 * Words in one pill track; a filled pill slides behind the chosen word
 * (240 ms, ease-in-out). Radii concentric: track 20, segments 17, 3 dp in.
 * The pill can also be dragged: it follows the finger, ticks as it passes
 * each word, and settles on the nearest one.
 */
@Composable
fun Segmented(
    options: List<String>, chosen: Int, onSelect: (Int) -> Unit, modifier: Modifier = Modifier,
    /** Pictures in place of the words; the words stay for TalkBack. */
    glyphs: List<Glyph>? = null,
    /**
     * Where pages under it stand while they are swiped (2.4 = most of the
     * way from the third to the fourth): the pill rides along with them.
     */
    follow: Float? = null,
) {
    val t = LocalStill.current
    val scope = androidx.compose.runtime.rememberCoroutineScope()
    val haptics = androidx.compose.ui.platform.LocalHapticFeedback.current
    // The drag below outlives compositions: it must read today's choice.
    val chosenNow by androidx.compose.runtime.rememberUpdatedState(chosen)
    val selectNow by androidx.compose.runtime.rememberUpdatedState(onSelect)
    // chosen < 0: nothing is chosen (the words are buttons); the pill waits
    // out of sight and appears under the word picked next, without sliding.
    val none = chosen < 0
    val position = remember { Animatable(chosen.coerceAtLeast(0).toFloat()) }
    var hidden by remember { mutableStateOf(none) }
    var dragging by remember { mutableStateOf(false) }
    LaunchedEffect(chosen, follow != null) {
        if (none) { hidden = true; return@LaunchedEffect }
        if (hidden) { position.snapTo(chosen.toFloat()); hidden = false }
        else if (follow == null && !dragging) position.animateTo(chosen.toFloat(), tween(StillTokens.segmentSlideMs, easing = StillTokens.easeInOut))
    }
    // Swiped pages carry the pill; a drag on the pill itself wins.
    LaunchedEffect(follow) { if (follow != null && !dragging && !none) position.snapTo(follow) }
    val last = (options.size - 1).toFloat()
    // The word under the pill right now, so the labels follow a drag.
    val near = kotlin.math.round(position.value).toInt().coerceIn(0, options.size - 1)
    BoxWithConstraints(
        modifier
            .height(40.dp)
            .clip(RoundedCornerShape(20.dp))
            .background(t.c.text.copy(alpha = 0.08f))
            .pointerInput(options.size) {
                val inset = 3.dp.toPx()
                var at = 0f
                var ticked = 0
                val velocity = androidx.compose.ui.input.pointer.util.VelocityTracker()
                detectHorizontalDragGestures(
                    onDragStart = { offset ->
                        dragging = true
                        velocity.resetTracking()
                        at = position.value
                        ticked = kotlin.math.round(at).toInt()
                        // Grabbed off the pill: it comes to the finger first.
                        val segmentPx = (size.width - 2 * inset) / options.size
                        val under = ((offset.x - inset) / segmentPx).toInt().coerceIn(0, options.size - 1)
                        if (under != ticked) { at = under.toFloat(); ticked = under; scope.launch { position.animateTo(at, tween(160, easing = StillTokens.easeOut)) } }
                    },
                    onDragEnd = {
                        // A throw carries on: where the pill would coast to in
                        // 0.12 s, rounded to a word.
                        val segmentPx = (size.width - 2 * inset) / options.size
                        val coast = velocity.calculateVelocity().x / segmentPx * 0.12f
                        val target = kotlin.math.round(position.value + coast).toInt().coerceIn(0, options.size - 1)
                        dragging = false
                        scope.launch { position.animateTo(target.toFloat(), StillTokens.dropSpring.spec()) }
                        if (target != chosenNow) selectNow(target)
                    },
                    onDragCancel = {
                        dragging = false
                        scope.launch { position.animateTo(chosenNow.coerceAtLeast(0).toFloat(), StillTokens.dropSpring.spec()) }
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
                    val over = kotlin.math.round(shown).toInt().coerceIn(0, options.size - 1)
                    if (over != ticked) { ticked = over; haptics.performHapticFeedback(androidx.compose.ui.hapticfeedback.HapticFeedbackType.SegmentTick) }
                }
            }
            .padding(3.dp)
    ) {
        val segment = maxWidth / options.size
        Box(
            Modifier
                .offset(x = segment * position.value)
                .graphicsLayer { alpha = if (hidden) 0f else 1f }
                .width(segment)
                .fillMaxHeight()
                .clip(RoundedCornerShape(17.dp))
                .background(if (t.dark) t.c.text.copy(alpha = 0.22f) else t.c.pillStrong)
                .border(1.dp, if (t.dark) Color.Transparent else t.c.text.copy(alpha = 0.1f), RoundedCornerShape(17.dp))
        )
        Row(Modifier.fillMaxHeight(), horizontalArrangement = Arrangement.Start, verticalAlignment = Alignment.CenterVertically) {
            options.forEachIndexed { i, label ->
                Box(
                    Modifier
                        .width(segment)
                        .fillMaxHeight()
                        .clip(RoundedCornerShape(17.dp))
                        .clickable(role = Role.RadioButton) { onSelect(i) }
                        .semantics { selected = i == chosen; role = Role.RadioButton; contentDescription = label },
                    contentAlignment = Alignment.Center,
                ) {
                    val color = if (hidden || i == near) t.c.text else t.c.muted
                    if (glyphs != null) GlyphIcon(glyphs[i], color, 20.dp)
                    else BasicText(label, style = Type.title.copy(color = color, fontSize = Type.small.fontSize))
                }
            }
        }
    }
}

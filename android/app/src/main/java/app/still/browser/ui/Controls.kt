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
enum class Glyph { Back, Forward, Reload, Stop, Star, StarFilled, Share, Close, Phone, Desktop, Key, Check, Chevron, Search, Clear, Download }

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
fun Segmented(options: List<String>, chosen: Int, onSelect: (Int) -> Unit, modifier: Modifier = Modifier) {
    val t = LocalStill.current
    val scope = androidx.compose.runtime.rememberCoroutineScope()
    val haptics = androidx.compose.ui.platform.LocalHapticFeedback.current
    val position = remember { Animatable(chosen.toFloat()) }
    LaunchedEffect(chosen) { position.animateTo(chosen.toFloat(), tween(StillTokens.segmentSlideMs, easing = StillTokens.easeInOut)) }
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
                detectHorizontalDragGestures(
                    onDragStart = { offset ->
                        at = position.value
                        ticked = kotlin.math.round(at).toInt()
                        // Grabbed off the pill: it comes to the finger first.
                        val segmentPx = (size.width - 2 * inset) / options.size
                        val under = ((offset.x - inset) / segmentPx).toInt().coerceIn(0, options.size - 1)
                        if (under != ticked) { at = under.toFloat(); ticked = under; scope.launch { position.animateTo(at, tween(160, easing = StillTokens.easeOut)) } }
                    },
                    onDragEnd = {
                        val target = kotlin.math.round(position.value).toInt().coerceIn(0, options.size - 1)
                        scope.launch { position.animateTo(target.toFloat(), StillTokens.dropSpring.spec()) }
                        if (target != chosen) onSelect(target)
                    },
                    onDragCancel = { scope.launch { position.animateTo(chosen.toFloat(), StillTokens.dropSpring.spec()) } },
                ) { change, dx ->
                    change.consume()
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
                        .semantics { selected = i == chosen; role = Role.RadioButton },
                    contentAlignment = Alignment.Center,
                ) {
                    BasicText(label, style = Type.title.copy(color = if (i == near) t.c.text else t.c.muted, fontSize = Type.small.fontSize))
                }
            }
        }
    }
}

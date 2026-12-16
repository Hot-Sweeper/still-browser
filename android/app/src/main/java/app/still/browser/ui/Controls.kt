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
import androidx.compose.ui.composed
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

/**
 * Still's glyphs, by what they mean here. Each one is drawn from the shared
 * set (StillIcons.kt, copied from still-ecosystem/ui/icons), so the phone,
 * desktop and Still Music show the same icon for the same meaning.
 */
enum class Glyph(val icon: StillGlyph) {
    Back(StillGlyph.Back), Forward(StillGlyph.Forward), Reload(StillGlyph.Reload), Stop(StillGlyph.Close),
    Star(StillGlyph.Star), StarFilled(StillGlyph.StarFilled), Share(StillGlyph.Share), Close(StillGlyph.Close),
    Phone(StillGlyph.Phone), Desktop(StillGlyph.Computer), Key(StillGlyph.Key), Check(StillGlyph.Check),
    Chevron(StillGlyph.ChevronRight), Search(StillGlyph.Search), Clear(StillGlyph.Close), Download(StillGlyph.Download),
    Mic(StillGlyph.Mic), Camera(StillGlyph.Camera), Location(StillGlyph.Location), Bell(StillGlyph.Bell),
    Play(StillGlyph.Play), Network(StillGlyph.Wifi), Cookie(StillGlyph.Cookie), Storage(StillGlyph.Storage),
    Link(StillGlyph.Link), Copy(StillGlyph.Copy), Image(StillGlyph.Image), Eye(StillGlyph.Eye),
    NewSlot(StillGlyph.NewTab), File(StillGlyph.File), Up(StillGlyph.ChevronUp), Down(StillGlyph.ChevronDown),
    Palette(StillGlyph.Palette), Calendar(StillGlyph.Calendar), History(StillGlyph.History), Settings(StillGlyph.Settings),
    Trash(StillGlyph.Trash), CloseTab(StillGlyph.CloseTab), ClosePage(StillGlyph.ClosePage), Shield(StillGlyph.Shield), Blocker(StillGlyph.Blocker),
    Sync(StillGlyph.Sync), Plus(StillGlyph.Plus), Minus(StillGlyph.Minus), Edit(StillGlyph.Edit), ArrowRight(StillGlyph.ArrowRight),
}

@Composable
fun GlyphIcon(glyph: Glyph, color: Color, size: Dp = 20.dp, modifier: Modifier = Modifier) =
    StillIcon(glyph.icon, color, size, modifier)

/**
 * A row, tile or card the finger presses: the whole thing scales to .98
 * (desktop's rowPressScale) and springs back, clipped to [shape].
 */
fun Modifier.pressRow(shape: androidx.compose.ui.graphics.Shape, enabled: Boolean = true, fill: Color? = null, tap: Boolean = true, onClick: () -> Unit): Modifier = composed {
    val source = remember { MutableInteractionSource() }
    val pressed by source.collectIsPressedAsState()
    // A light tap in the hand as the row goes down (a switch row ticks instead).
    PressTap(pressed, enabled && tap)
    val scale by animateFloatAsState(if (pressed) StillTokens.rowPressScale else 1f, tween(if (pressed) StillTokens.pressInMs else StillTokens.pressOutMs, easing = StillTokens.easeOutStrong), label = "press")
    this
        .graphicsLayer { scaleX = scale; scaleY = scale }
        .clip(shape)
        .then(if (fill != null) Modifier.background(fill) else Modifier)
        .clickable(source, androidx.compose.foundation.LocalIndication.current, enabled = enabled, onClick = onClick)
}

/** A round button that presses to 0.93 and springs back, like desktop's. */
@Composable
fun RoundButton(glyph: Glyph, description: String, onClick: () -> Unit, size: Dp = 44.dp, enabled: Boolean = true, tint: Color? = null, fill: Color? = null, iconSize: Dp = 20.dp) {
    val t = LocalStill.current
    val source = remember { MutableInteractionSource() }
    val pressed by source.collectIsPressedAsState()
    PressTap(pressed, enabled)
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
        GlyphIcon(glyph, (tint ?: t.c.text).copy(alpha = if (enabled) 1f else 0.35f), iconSize)
    }
}

internal fun Modifier.pillPress(enabled: Boolean, onClick: () -> Unit): Modifier = composed {
    val source = remember { MutableInteractionSource() }
    val pressed by source.collectIsPressedAsState()
    PressTap(pressed, enabled)
    val scale by animateFloatAsState(if (pressed) StillTokens.pressScale else 1f, tween(if (pressed) StillTokens.pressInMs else StillTokens.pressOutMs, easing = StillTokens.easeOutStrong), label = "press")
    this.scale(scale).clip(CircleShape)
        .clickable(source, null, enabled = enabled, role = Role.Button, onClick = onClick)
}

/** A pill button: filled for the one main action, quiet otherwise. */
@Composable
fun PillButton(text: String, onClick: () -> Unit, filled: Boolean = false, height: Dp = 40.dp, modifier: Modifier = Modifier, enabled: Boolean = true) {
    val t = LocalStill.current
    Box(
        modifier
            .height(height)
            .pillPress(enabled, onClick)
            .background(if (filled) t.c.text else t.c.text.copy(alpha = 0.08f))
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
    val segmentView = androidx.compose.ui.platform.LocalView.current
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
                        .clickable(role = Role.RadioButton) { if (i != chosen) Haptic.segment(segmentView); onSelect(i) }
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

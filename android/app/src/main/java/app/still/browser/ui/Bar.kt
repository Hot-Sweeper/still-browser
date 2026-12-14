package app.still.browser.ui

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
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.onLongClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.still.browser.R
import app.still.browser.web.Slot
import kotlin.math.abs

/** How lit a slot is by the soul's distance: an S-curve reaching 0 at 0.83 slots. */
fun soulLight(distance: Float): Float {
    val d = abs(distance) / StillTokens.soulReach
    if (d >= 1f) return 0f
    val t = 1f - d
    return t * t * (3f - 2f * t)
}

/**
 * The five slots, at the bottom within thumb reach. The lit one (the soul)
 * is wider and shows its title; the light hands over on the page strip's
 * timing, so a jump across slots briefly lights the ones in between.
 * Drag along the row to scrub through slots.
 */
@Composable
fun SlotBar(
    slots: List<Slot>,
    current: Int,
    onSelect: (Int) -> Unit,
    onOpenCurrent: () -> Unit,
    onOpenEmpty: (Int) -> Unit,
    onLongPress: (Int) -> Unit,
    /** The close button on the slot you are on. */
    onCloseSlot: (Int) -> Unit = {},
    modifier: Modifier = Modifier,
    /** Where the page strip holds the light while pages slide (a slot position), or null at rest. */
    follow: () -> Float? = { null },
    enabled: Boolean = true,
) {
    val haptics = LocalHapticFeedback.current
    val soul = remember { Animatable(current.toFloat()) }
    // The strip carries the light while pages slide; on its own (a jump the
    // strip does not draw) the light glides there by itself. While following,
    // the light keeps up with the strip, so when the slide ends it is already
    // where the strip left it and nothing jumps back to the old slot.
    val followed = follow()
    val following = followed != null
    LaunchedEffect(following) {
        if (following) snapshotFlow { follow() }.collect { value -> if (value != null) soul.snapTo(value) }
    }
    LaunchedEffect(current, following) {
        if (following) return@LaunchedEffect
        soul.animateTo(current.toFloat(), tween(StillTokens.slideMs + 80, easing = StillTokens.ease))
    }
    val shown = followed ?: soul.value
    Row(
        modifier
            .fillMaxWidth()
            .height(48.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        slots.forEach { slot ->
            val light = soulLight(slot.index - shown)
            SlotPill(
                slot = slot,
                light = light,
                isCurrent = slot.index == current,
                modifier = Modifier.weight(1f + 1.9f * light),
                onTap = {
                    if (!enabled) return@SlotPill
                    when {
                        slot.empty -> onOpenEmpty(slot.index)
                        slot.index == current -> onOpenCurrent()
                        else -> {
                            onSelect(slot.index)
                            haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
                        }
                    }
                },
                onLongPress = {
                    haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                    onLongPress(slot.index)
                },
                onClose = {
                    if (!enabled) return@SlotPill
                    haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                    onCloseSlot(slot.index)
                },
            )
        }
    }
}

@Composable
private fun SlotPill(slot: Slot, light: Float, isCurrent: Boolean, modifier: Modifier, onTap: () -> Unit, onLongPress: () -> Unit, onClose: () -> Unit) {
    val t = LocalStill.current
    val shape = RoundedCornerShape(24.dp)
    val description = if (slot.empty) stringResource(R.string.slot_open, slot.index + 1)
    else if (isCurrent) stringResource(R.string.slot_current, slot.label, slot.index + 1)
    else stringResource(R.string.slot_page, slot.label, slot.index + 1)
    val gestures = Modifier
        .semantics(mergeDescendants = true) {
            contentDescription = description
            onClick { onTap(); true }
            onLongClick { onLongPress(); true }
        }
        .pointerInput(slot.index, slot.empty, isCurrent) { detectTapGestures(onTap = { onTap() }, onLongPress = { onLongPress() }) }

    if (slot.empty) {
        // An open place, not a slot: no fill of its own, a dashed outline, a plus.
        val outline = if (t.dark) Color.White.copy(alpha = 0.38f) else t.c.text.copy(alpha = 0.3f)
        Box(
            modifier
                .height(44.dp)
                .clip(shape)
                .background((if (t.dark) Color.White else t.c.text).copy(alpha = 0.05f))
                .then(gestures),
            contentAlignment = Alignment.Center,
        ) {
            Canvas(Modifier.matchParentSize()) {
                val stroke = 1.dp.toPx()
                drawRoundRect(
                    color = outline,
                    topLeft = Offset(stroke / 2, stroke / 2),
                    size = androidx.compose.ui.geometry.Size(size.width - stroke, size.height - stroke),
                    cornerRadius = CornerRadius(size.height / 2 - stroke / 2),
                    style = Stroke(stroke, pathEffect = PathEffect.dashPathEffect(floatArrayOf(4.dp.toPx(), 4.dp.toPx()))),
                )
            }
            PlusGlyph((if (t.dark) Color.White else t.c.text).copy(alpha = 0.8f))
        }
        return
    }

    val closeLabel = stringResource(R.string.close_slot)
    val fill = lerp(t.c.slotFill, t.c.soulFill, light)
    val edge = lerp(t.c.slotEdge, t.c.soulEdge, light)
    val titleColor = lerp(t.c.titleRest, t.c.titleLit, light)
    Box(
        modifier
            .height(44.dp)
            .clip(shape)
            .background(fill)
            .border(1.dp, edge, shape)
            .then(gestures),
        contentAlignment = Alignment.CenterStart,
    ) {
        // Loading, then how far down the page you have read: one thin line
        // along the pill's foot, between its round ends, so the pill itself
        // keeps one colour (a fill across half of it read as a glitch).
        val read by androidx.compose.animation.core.animateFloatAsState(
            if (slot.loading) 0f else slot.reading, tween(StillTokens.slideMs, easing = StillTokens.easeOut), label = "read",
        )
        val readOn = app.still.browser.StillApp.instance.store.readingProgress
        val amount = if (slot.loading) slot.progress.coerceIn(0.04f, 1f) else if (readOn && read > 0.02f) read.coerceIn(0f, 1f) else 0f
        if (amount > 0f) {
            val strength = if (slot.loading) 0.55f else 0.38f * ((read - 0.02f) / 0.06f).coerceIn(0f, 1f)
            val line = titleColor.copy(alpha = titleColor.alpha * strength * (0.4f + 0.6f * light))
            Canvas(Modifier.matchParentSize()) {
                val inset = size.height / 2
                val y = size.height - 4.dp.toPx()
                val width = (size.width - inset * 2).coerceAtLeast(0f)
                drawLine(line, Offset(inset, y), Offset(inset + width * amount, y), strokeWidth = 2.dp.toPx(), cap = androidx.compose.ui.graphics.StrokeCap.Round)
            }
        }
        // A slot you are not on is just its icon, centred; as the light
        // arrives the icon glides to the left and the title comes in after it.
        val k = ((light - 0.15f) / 0.85f).coerceIn(0f, 1f)
        androidx.compose.foundation.layout.BoxWithConstraints(Modifier.matchParentSize()) {
        val start = androidx.compose.ui.unit.lerp((maxWidth - 20.dp) / 2, 12.dp, k).coerceAtLeast(0.dp)
        Row(Modifier.fillMaxHeight().padding(start = start, end = if (isCurrent) androidx.compose.ui.unit.lerp(12.dp, 42.dp, k) else 12.dp), verticalAlignment = Alignment.CenterVertically) {
            SiteIcon(slot.host, slot.url, lerp(t.c.titleRest, t.c.titleLit, light))
            if (light > 0.15f) {
                Spacer(Modifier.width(8.dp))
                val style = Type.title.copy(
                    color = titleColor.copy(alpha = titleColor.alpha * ((light - 0.15f) / 0.85f).coerceIn(0f, 1f)),
                    fontWeight = FontWeight((520 + 100 * light).toInt()),
                )
                Box(Modifier.weight(1f)) {
                    if (slot.loading) ShimmerText(slot.label, style) else BasicText(slot.label, style = style, maxLines = 1, overflow = TextOverflow.Ellipsis, softWrap = false)
                }
            }
        }
        // Close sits at the far end of the slot you are on, opposite the icon
        // (as desktop reveals it), concentric with the pill's round end.
        if (isCurrent && k > 0.6f) {
            val closeAlpha = ((k - 0.6f) / 0.4f).coerceIn(0f, 1f)
            Box(
                Modifier
                    .align(Alignment.CenterEnd)
                    .padding(end = 4.dp)
                    .size(36.dp)
                    .graphicsLayer { alpha = closeAlpha }
                    .clip(CircleShape)
                    .semantics { contentDescription = closeLabel }
                    .clickable(onClick = onClose),
                contentAlignment = Alignment.Center,
            ) {
                GlyphIcon(Glyph.Close, titleColor.copy(alpha = titleColor.alpha * 0.75f), 14.dp)
            }
        }
        }
    }
}

/**
 * The bar tucked away while reading: one small pill with the site's icon and
 * name, a hairline of progress while it loads. Tap it for the full bar.
 */
@Composable
fun CompactPill(slot: Slot, shown: Float, modifier: Modifier, onTap: () -> Unit) {
    val t = LocalStill.current
    val shape = RoundedCornerShape(17.dp)
    Box(
        modifier
            .graphicsLayer {
                alpha = ((shown - 0.35f) / 0.65f).coerceIn(0f, 1f)
                val s = 0.86f + 0.14f * shown
                scaleX = s
                scaleY = s
                translationY = (1f - shown) * 18.dp.toPx()
            }
            .height(34.dp)
            .widthIn(min = 120.dp, max = 260.dp)
            .clip(shape)
            .background(t.c.pillStrong)
            .border(1.dp, t.c.line, shape)
            .pointerInput(slot.index) { detectTapGestures(onTap = { onTap() }) }
            .semantics { contentDescription = slot.label.ifBlank { "Still" } },
        contentAlignment = Alignment.Center,
    ) {
        Row(Modifier.padding(horizontal = 14.dp), verticalAlignment = Alignment.CenterVertically) {
            if (!slot.empty) {
                SiteIcon(slot.host, slot.url, t.c.muted, 16)
                Spacer(Modifier.width(7.dp))
            }
            BasicText(slot.host.ifBlank { slot.label }.ifBlank { "Still" }, style = Type.small.copy(color = t.c.text, fontWeight = FontWeight(560)), maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        if (slot.loading) {
            Box(Modifier.align(Alignment.BottomStart).fillMaxWidth(slot.progress.coerceIn(0.05f, 1f)).height(2.dp).background(t.c.text.copy(alpha = 0.35f)))
        }
    }
}

/** The site's icon, or its round letter until there is one. */
@Composable
fun SiteIcon(host: String, page: String, color: Color, size: Int = 20) {
    // Still Search's own page wears Still's mark.
    if (page.startsWith("moz-extension://")) {
        Box(Modifier.size(size.dp), contentAlignment = Alignment.Center) { StillMark((size * 0.86f).toInt()) }
        return
    }
    val image = app.still.browser.StillApp.instance.favicons.get(host, page)
    if (image == null) {
        Monogram(host, color, size)
        return
    }
    // Icons made for a white tab strip vanish on a dark one (and the other
    // way round). A plain one-colour glyph takes the theme's text colour; a
    // coloured icon that would still sink in gets a small plate of its own.
    val look = app.still.browser.StillApp.instance.favicons.look(host)
    val onDark = LocalStill.current.dark
    val sinks = look != null && if (onDark) look.light < 0.24f else look.light > 0.86f
    val recolour = sinks && look?.mono == true
    val plate = sinks && !recolour
    Box(Modifier.size(size.dp), contentAlignment = Alignment.Center) {
        if (plate) Box(Modifier.size((size * 0.92f).dp).clip(RoundedCornerShape((size * 0.26f).dp)).background(if (onDark) Color(0xF2F1F1EE) else Color(0xFF1D1D1E)))
        androidx.compose.foundation.Image(
            image, null,
            Modifier.size((size * if (plate) 0.62f else 0.72f).dp).clip(RoundedCornerShape((size * 0.16f).dp)),
            colorFilter = if (recolour) androidx.compose.ui.graphics.ColorFilter.tint(color, androidx.compose.ui.graphics.BlendMode.SrcIn) else null,
            filterQuality = androidx.compose.ui.graphics.FilterQuality.High,
        )
    }
}

/** A round letter for the site, the same in every theme. */
@Composable
fun Monogram(host: String, color: Color, size: Int = 20) {
    val letter = host.firstOrNull { it.isLetterOrDigit() }?.uppercaseChar()?.toString() ?: "·"
    Box(
        Modifier
            .size(size.dp)
            .clip(CircleShape)
            .background(color.copy(alpha = 0.14f)),
        contentAlignment = Alignment.Center,
    ) {
        BasicText(letter, style = Type.title.copy(color = color, fontSize = (size * 0.55f).sp, fontWeight = FontWeight(650)))
    }
}

/** A loading title shimmers until the page is ready. */
@Composable
fun ShimmerText(text: String, style: androidx.compose.ui.text.TextStyle) {
    val transition = rememberInfiniteTransition(label = "shimmer")
    val x by transition.animateFloat(-1f, 2f, infiniteRepeatable(tween(1400, easing = LinearEasing), RepeatMode.Restart), label = "x")
    val base = style.color
    val reduced = android.provider.Settings.Global.getFloat(LocalContext.current.contentResolver, android.provider.Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f
    if (reduced) {
        BasicText(text, style = style, maxLines = 1, overflow = TextOverflow.Ellipsis, softWrap = false)
        return
    }
    val brush = Brush.linearGradient(
        0f to base.copy(alpha = base.alpha * 0.55f),
        0.5f to base,
        1f to base.copy(alpha = base.alpha * 0.55f),
        start = Offset(x * 300f - 150f, 0f),
        end = Offset(x * 300f + 150f, 0f),
    )
    BasicText(text, style = style.copy(brush = brush), maxLines = 1, overflow = TextOverflow.Ellipsis, softWrap = false)
}

@Composable
fun PlusGlyph(color: Color, size: Int = 16) {
    Canvas(Modifier.size(size.dp)) {
        val w = 1.6.dp.toPx()
        val c = this.size.width / 2
        val r = this.size.width * 0.38f
        drawLine(color, Offset(c - r, c), Offset(c + r, c), w, StrokeCap.Round)
        drawLine(color, Offset(c, c - r), Offset(c, c + r), w, StrokeCap.Round)
    }
}

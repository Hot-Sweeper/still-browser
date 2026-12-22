package app.still.browser.ui

import app.still.kit.*
import app.still.kit.clickable as stillClickable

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
import androidx.compose.foundation.gestures.waitForUpOrCancellation
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInWindow
import androidx.compose.ui.layout.positionInParent
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.zIndex
import kotlinx.coroutines.launch
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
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
import androidx.compose.runtime.key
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
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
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
 * A thumb at the bottom edge: where the bar's slots rise from, and where
 * they lean while the thumb slides along it, the way a dock follows the
 * pointer. The bar writes where its slots sit, so the edge can tell which
 * slot is under the thumb.
 */
class BarReach {
    /** The thumb's x in the window (px) while it slides along the edge, or null. */
    var x by mutableStateOf<Float?>(null)
    /** Where the slots rise from (window px), or null for the middle. */
    var origin by mutableStateOf<Float?>(null)
    internal var rowLeft = 0f
    internal var rowTop = 0f
    internal var rowHeight = 0f
    internal var gap = 0f
    internal val lefts = FloatArray(5)
    internal val widths = FloatArray(5)

    /** The slot under window x [at], or null past either end of the row. */
    fun slotAt(at: Float): Int? {
        val x = at - rowLeft
        if (widths[4] <= 0f || x < lefts[0] - gap || x > lefts[4] + widths[4] + gap) return null
        return (0..4).minBy { abs(lefts[it] + widths[it] / 2 - x) }
    }

    /** Where slot [index]'s pill is in the window, or null before the row is laid out. */
    fun pill(index: Int): androidx.compose.ui.geometry.Rect? {
        if (index !in 0..4 || widths[index] <= 0f || rowHeight <= 0f) return null
        // A pill is 44 dp in the 48 dp row, centred.
        val h = rowHeight * 44f / 48f
        val top = rowTop + (rowHeight - h) / 2f
        return androidx.compose.ui.geometry.Rect(rowLeft + lefts[index], top, rowLeft + lefts[index] + widths[index], top + h)
    }
}

/**
 * The five slots, at the bottom within thumb reach. The lit one (the soul)
 * is wider and shows its title; the light hands over on the page strip's
 * timing, so a jump across slots briefly lights the ones in between.
 * Hold a slot to pick it up, then slide it to another place: the others
 * step aside, and it settles where you let go.
 */
@Composable
fun SlotBar(
    slots: List<Slot>,
    current: Int,
    onSelect: (Int) -> Unit,
    onOpenCurrent: () -> Unit,
    onOpenEmpty: (Int) -> Unit,
    /** A slot was carried from one place to another. */
    onMove: (from: Int, to: Int) -> Unit,
    /** The close button on the slot you are on. */
    onCloseSlot: (Int) -> Unit = {},
    modifier: Modifier = Modifier,
    /** Where the page strip holds the light while pages slide (a slot position), or null at rest. */
    follow: () -> Float? = { null },
    enabled: Boolean = true,
    /** The thumb at the bottom edge, if the bar follows one. */
    reach: BarReach = remember { BarReach() },
    /** How far the bar has come in (0 gone, 1 there); each slot rises in its own part of it. */
    reveal: () -> Float = { 1f },
    /** Whether the row shows a slot: every page, then the one open place. */
    shows: (Slot) -> Boolean = { true },
) {
    val feel = rememberFeel()
    val barView = androidx.compose.ui.platform.LocalView.current
    val scope = rememberCoroutineScope()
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

    // ---- Carrying a slot. Where each pill sat when it was picked up, the
    // one in your hand, where it would land, and how far the others step aside.
    val lefts = reach.lefts
    val widths = reach.widths
    var held by remember { mutableStateOf<Int?>(null) }
    var landing by remember { mutableIntStateOf(-1) }
    val heldX = remember { Animatable(0f) }
    val lift = remember { Animatable(0f) }
    val aside = remember { List(5) { Animatable(0f) } }
    val density = LocalDensity.current
    val gap = with(density) { 6.dp.toPx() }
    reach.gap = gap
    val rise = with(density) { 56.dp.toPx() }
    val leanPx = with(density) { 7.dp.toPx() }
    val leanReach = with(density) { 64.dp.toPx() }
    val drag = remember { FloatArray(1) }   // how far the finger has carried it
    // Pages are carried only among pages: the open place stays after them.
    val lastPage = (slots.count { !it.empty && !it.closing } - 1).coerceAtLeast(0)

    fun asideFor(i: Int, from: Int, to: Int): Float {
        val step = widths[from] + gap
        return when {
            i == from -> 0f
            from < to && i in (from + 1)..to -> -step
            to < from && i in to until from -> step
            else -> 0f
        }
    }
    fun pickUp(index: Int) {
        held = index
        landing = index
        drag[0] = 0f
        feel.longPress()
        scope.launch { heldX.snapTo(0f) }
        scope.launch { lift.animateTo(1f, tween(240, easing = StillTokens.ease)) }
    }
    fun carry(dx: Float) {
        val from = held ?: return
        drag[0] += dx
        val dragged = drag[0]
        // It follows the finger, and pushes back softly past either end.
        val min = lefts[0] - lefts[from]
        val max = (lefts[lastPage] + widths[lastPage]) - (lefts[from] + widths[from])
        // The open place can be picked up, but it has no other place: it
        // only gives a little under the finger and flies back on release.
        if (slots[from].empty) {
            scope.launch { heldX.snapTo(dragged * 0.22f) }
            return
        }
        val x = when {
            dragged < min -> min + (dragged - min) * 0.22f
            dragged > max -> max + (dragged - max) * 0.22f
            else -> dragged
        }
        val centre = lefts[from] + widths[from] / 2 + x
        var to = from
        for (i in from + 1..lastPage) if (centre > lefts[i] + widths[i] / 2) to = i
        for (i in from - 1 downTo 0) if (centre < lefts[i] + widths[i] / 2) to = i
        scope.launch { heldX.snapTo(x) }
        if (to != landing) {
            landing = to
            feel.tick()
            for (i in 0..4) if (i != from) scope.launch { aside[i].animateTo(asideFor(i, from, to), StillTokens.roomSpring.spec()) }
        }
    }
    fun drop() {
        val from = held ?: return
        val to = landing
        scope.launch {
            // Into its new place, then the row takes the new order in one frame.
            val place = if (to > from) lefts[to] + widths[to] - widths[from] else lefts[to]
            launch { lift.animateTo(0f, StillTokens.dropSpring.spec()) }
            heldX.animateTo(place - lefts[from], StillTokens.dropSpring.spec())
            if (to != from) {
                feel.tick()
                val now = when {
                    current == from -> to
                    current in (from + 1)..to -> current - 1
                    current in to until from -> current + 1
                    else -> current
                }
                onMove(from, to)
                soul.snapTo(now.toFloat())
            }
            aside.forEach { it.snapTo(0f) }
            heldX.snapTo(0f)
            lift.snapTo(0f)
            held = null
            landing = -1
        }
    }

    Row(
        modifier
            .fillMaxWidth()
            .height(48.dp)
            .onGloballyPositioned {
                val at = it.positionInWindow()
                reach.rowLeft = at.x
                reach.rowTop = at.y
                reach.rowHeight = it.size.height.toFloat()
            },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        slots.forEach { slot -> key(slot) {
            // The row is elastic: a slot it starts to show grows in on the
            // room spring and the others make room; one that goes (a closed
            // page) draws in to nothing and the pages after it close up.
            val presence by androidx.compose.animation.core.animateFloatAsState(
                if (shows(slot)) 1f else 0f, StillTokens.roomSpring.spec(), label = "presence")
            val light = soulLight(slot.index - shown)
            val place = slot.index
            val isHeld = held == place
            // Leaning toward a thumb sliding along the edge, on a quick spring.
            val thumb = reach.x
            val leanTo = if (thumb == null || widths[4] <= 0f) 0f else {
                val d = (lefts[place] + widths[place] / 2) - (thumb - reach.rowLeft)
                kotlin.math.exp(-(d / leanReach) * (d / leanReach))
            }
            val lean by androidx.compose.animation.core.animateFloatAsState(leanTo, StillTokens.followSpring.spec(), label = "lean")
            SlotPill(
                slot = slot,
                light = light,
                isCurrent = slot.index == current,
                modifier = Modifier
                    .weight(((1f + 1.9f * light) * presence).coerceAtLeast(0.0001f))
                    // 6 dp between slots, as 3 dp either side, gone with the slot.
                    .padding(horizontal = 3.dp * presence.coerceIn(0f, 1f))
                    .onPlaced { if (held == null) { lefts[place] = it.positionInParent().x; widths[place] = it.size.width.toFloat() } }
                    .zIndex(if (isHeld) 1f else 0f)
                    // Outside the layer, so the finger is measured against the
                    // row and not against the pill that moves under it.
                    .slotPress(
                        enabled = enabled && presence > 0.5f && shows(slot) && (held == null || isHeld),
                        onTap = {
                            when {
                                // Opening the sheet or an open place: a light tap.
                                slot.empty -> { Tactile.play(barView, Tap.Press); onOpenEmpty(slot.index) }
                                slot.index == current -> { Tactile.play(barView, Tap.Press); onOpenCurrent() }
                                else -> {
                                    onSelect(slot.index)
                                    Tactile.play(barView, Tap.Segment)
                                }
                            }
                        },
                        // The open place lifts too, but always flies back to its place.
                        onPickUp = { pickUp(place) },
                        onCarry = { carry(it) },
                        onDrop = { drop() },
                    )
                    .graphicsLayer {
                        // Rising in: the slots nearest where the bar was called come
                        // first, the rest follow outward, each on its own share of the entrance.
                        val row = lefts[4] + widths[4]
                        val from = reach.origin?.let { it - reach.rowLeft } ?: (row / 2)
                        val far = if (row > 0f) (kotlin.math.abs(lefts[place] + widths[place] / 2 - from) / row).coerceIn(0f, 1f) else 0f
                        val k = StillTokens.ease.transform(((reveal() - 0.42f * far) / 0.58f).coerceIn(0f, 1f))
                        alpha = (k * 1.4f).coerceAtMost(1f) * presence.coerceIn(0f, 1f)
                        translationY = (1f - k) * rise - lean * leanPx
                        if (isHeld) {
                            translationX = heldX.value
                            val s = 1f + 0.035f * lift.value
                            scaleX = s
                            scaleY = s
                        } else {
                            translationX = aside[place].value
                            val s = 1f + 0.05f * lean
                            scaleX = s
                            scaleY = s
                        }
                    },
                onTap = {
                    if (!enabled) return@SlotPill
                    when {
                        slot.empty -> onOpenEmpty(slot.index)
                        slot.index == current -> onOpenCurrent()
                        else -> onSelect(slot.index)
                    }
                },
                onMoveBy = { step -> val to = (place + step).coerceIn(0, lastPage); if (to != place && !slot.empty) { feel.tick(); onMove(place, to) } },
                onClose = {
                    if (!enabled) return@SlotPill
                    Tactile.play(barView, Tap.Confirm)
                    onCloseSlot(slot.index)
                },
            )
        } }
    }
}

@Composable
private fun SlotPill(
    slot: Slot,
    light: Float,
    isCurrent: Boolean,
    modifier: Modifier,
    onTap: () -> Unit,
    onMoveBy: (Int) -> Unit,
    onClose: () -> Unit,
) {
    val t = LocalStill.current
    val shape = RoundedCornerShape(24.dp)
    val description = if (slot.empty) stringResource(R.string.slot_open, slot.index + 1)
    else if (isCurrent) stringResource(R.string.slot_current, slot.label, slot.index + 1)
    else stringResource(R.string.slot_page, slot.label, slot.index + 1)
    val moveLeft = stringResource(R.string.slot_move_left)
    val moveRight = stringResource(R.string.slot_move_right)
    val gestures = Modifier
        .semantics(mergeDescendants = true) {
            contentDescription = description
            onClick { onTap(); true }
            customActions = listOfNotNull(
                CustomAccessibilityAction(moveLeft) { onMoveBy(-1); true }.takeIf { slot.index > 0 },
                CustomAccessibilityAction(moveRight) { onMoveBy(1); true }.takeIf { slot.index < 4 },
            )
        }

    // Closing morphs the slot into its open place (and Undo morphs it back):
    // the page's pill draws in and fades while the place's dashed outline
    // draws itself around and its plus turns in from the close cross.
    // The slot's last look is kept, so it can fade as itself once cleared.
    val last = remember(slot) { arrayOfNulls<SlotLook>(1) }
    if (!slot.empty && !slot.closing) last[0] = SlotLook(slot.host, slot.url, slot.label)
    val gone = remember(slot) { Animatable(if (slot.empty) 1f else 0f) }
    val goneTarget = if (slot.empty || slot.closing) 1f else 0f
    LaunchedEffect(goneTarget) {
        gone.animateTo(goneTarget, tween(if (goneTarget == 1f) StillTokens.barEntranceMs else StillTokens.sheetEnterMs, easing = StillTokens.easeOutStrong))
    }
    val g = gone.value
    val look = if (!slot.empty) SlotLook(slot.host, slot.url, slot.label) else last[0]

    Box(modifier.height(44.dp).then(gestures), contentAlignment = Alignment.Center) {
        if (g > 0f) OpenPlace(g)
        if (g < 1f && look != null) FilledSlot(slot, look, light, isCurrent, g, shape, onClose)
    }
}

/** What a slot showed: kept so a closing slot fades as itself. */
private data class SlotLook(val host: String, val url: String, val label: String)

/**
 * An open place, not a slot: desktop's pill at 70% (so a little more of the
 * page shows through than on a slot), a dashed outline, a plus. [g] 0..1
 * brings it in: the fill fades up, the outline draws itself around from the
 * top and the plus turns in from a cross.
 */
@Composable
private fun OpenPlace(g: Float) {
    val t = LocalStill.current
    val outline = if (t.dark) Color.White.copy(alpha = 0.38f) else t.c.text.copy(alpha = 0.3f)
    val shape = RoundedCornerShape(24.dp)
    Box(
        Modifier
            .fillMaxWidth()
            .height(44.dp)
            .graphicsLayer { alpha = g.coerceIn(0f, 1f) }
            .clip(shape)
            .background(t.c.pill.copy(alpha = t.c.pill.alpha * 0.7f)),
        contentAlignment = Alignment.Center,
    ) {
        Canvas(Modifier.matchParentSize()) {
            val stroke = 1.dp.toPx()
            val dash = PathEffect.dashPathEffect(floatArrayOf(4.dp.toPx(), 4.dp.toPx()))
            val ring = androidx.compose.ui.graphics.Path().apply {
                addRoundRect(androidx.compose.ui.geometry.RoundRect(
                    stroke / 2, stroke / 2, size.width - stroke / 2, size.height - stroke / 2,
                    CornerRadius(size.height / 2 - stroke / 2),
                ))
            }
            if (g >= 0.999f) {
                drawPath(ring, outline, style = Stroke(stroke, pathEffect = dash))
            } else {
                val measure = androidx.compose.ui.graphics.PathMeasure().apply { setPath(ring, false) }
                val drawn = androidx.compose.ui.graphics.Path()
                measure.getSegment(0f, measure.length * g.coerceIn(0f, 1f), drawn, true)
                drawPath(drawn, outline, style = Stroke(stroke, pathEffect = dash))
            }
        }
        Box(Modifier.graphicsLayer {
            val s = 0.6f + 0.4f * g
            scaleX = s
            scaleY = s
            rotationZ = 45f * (1f - g)
        }) {
            PlusGlyph((if (t.dark) Color.White else t.c.text).copy(alpha = 0.8f))
        }
    }
}

/** A slot with its page: fill, light, icon and title, reading line and close. [g] 0..1 draws it away. */
@Composable
private fun BoxScope.FilledSlot(slot: Slot, look: SlotLook, light: Float, isCurrent: Boolean, g: Float, shape: RoundedCornerShape, onClose: () -> Unit) {
    val t = LocalStill.current
    val closeLabel = stringResource(R.string.close_slot)
    // As on desktop, the light lies on top of the slot's own fill (it does
    // not replace it), so a lit slot is as solid as the others, only brighter.
    val fill = t.c.soulFill.copy(alpha = t.c.soulFill.alpha * light).compositeOver(t.c.slotFill)
    val edge = lerp(t.c.slotEdge, t.c.soulEdge, light)
    val titleColor = lerp(t.c.titleRest, t.c.titleLit, light)
    Box(
        Modifier
            .matchParentSize()
            .graphicsLayer {
                // Closing: the slot draws in and fades as its place appears.
                alpha = 1f - g
                val s = 1f - 0.1f * g
                scaleX = s
                scaleY = s
            }
            .clip(shape)
            .background(fill)
            .border(1.dp, edge, shape),
        contentAlignment = Alignment.CenterStart,
    ) {
        // Loading, then how far down the page you have read: a thin bar along
        // the pill's foot, between its round ends, so the pill itself keeps
        // one colour. A faint track shows where the end is; the fill moves on
        // the ring spring, so it runs rather than jumps. A load runs on to the
        // end and fades; reading fades in after it on the same track.
        val readOn = app.still.browser.StillApp.instance.store.readingProgress
        val loadFill = remember(slot) { Animatable(0f) }
        val loadAlpha = remember(slot) { Animatable(0f) }
        val readFill = remember(slot) { Animatable(slot.reading) }
        val readAlpha = remember(slot) { Animatable(0f) }
        val loading = slot.loading
        LaunchedEffect(slot, loading) {
            if (loading) {
                loadFill.snapTo(0f); loadAlpha.snapTo(1f)
            } else if (loadAlpha.value > 0f) {
                loadFill.animateTo(1f, StillTokens.ringSpring.spec())
                loadAlpha.animateTo(0f, tween(StillTokens.slideMs, easing = StillTokens.easeOut))
            }
        }
        LaunchedEffect(slot, loading) {
            if (!loading) return@LaunchedEffect
            snapshotFlow { slot.progress.coerceIn(0.06f, 1f) }.collect { launch { loadFill.animateTo(it, StillTokens.ringSpring.spec()) } }
        }
        val reading = if (readOn && !loading) slot.reading.coerceIn(0f, 1f) else 0f
        LaunchedEffect(reading) { readFill.animateTo(reading, StillTokens.ringSpring.spec()) }
        LaunchedEffect(reading > 0.02f, loadAlpha.value == 0f) {
            readAlpha.animateTo(if (reading > 0.02f && loadAlpha.value == 0f) 1f else 0f, tween(StillTokens.slideMs, easing = StillTokens.easeOut))
        }
        val show = maxOf(loadAlpha.value, readAlpha.value)
        if (show > 0f) {
            val ink = titleColor.copy(alpha = titleColor.alpha * (0.4f + 0.6f * light))
            Canvas(Modifier.matchParentSize()) {
                val inset = size.height / 2
                val y = size.height - 4.dp.toPx()
                val width = (size.width - inset * 2).coerceAtLeast(0f)
                val stroke = 2.dp.toPx()
                val cap = androidx.compose.ui.graphics.StrokeCap.Round
                if (light > 0.01f) drawLine(ink.copy(alpha = ink.alpha * 0.12f * show * light), Offset(inset, y), Offset(inset + width, y), strokeWidth = stroke, cap = cap)
                if (loadAlpha.value > 0f) drawLine(ink.copy(alpha = ink.alpha * 0.6f * loadAlpha.value), Offset(inset, y), Offset(inset + width * loadFill.value.coerceIn(0f, 1f), y), strokeWidth = stroke, cap = cap)
                else drawLine(ink.copy(alpha = ink.alpha * 0.45f * readAlpha.value), Offset(inset, y), Offset(inset + width * readFill.value.coerceIn(0f, 1f), y), strokeWidth = stroke, cap = cap)
            }
        }
        // A slot you are not on is just its icon, centred; as the light
        // arrives the icon glides to the left and the title comes in after it.
        val k = ((light - 0.15f) / 0.85f).coerceIn(0f, 1f)
        androidx.compose.foundation.layout.BoxWithConstraints(Modifier.matchParentSize()) {
        val start = androidx.compose.ui.unit.lerp((maxWidth - 20.dp) / 2, 12.dp, k).coerceAtLeast(0.dp)
        Row(Modifier.fillMaxHeight().padding(start = start, end = if (isCurrent) androidx.compose.ui.unit.lerp(12.dp, 42.dp, k) else 12.dp), verticalAlignment = Alignment.CenterVertically) {
            SiteIcon(look.host, look.url, lerp(t.c.titleRest, t.c.titleLit, light))
            if (light > 0.15f) {
                Spacer(Modifier.width(8.dp))
                val style = Type.title.copy(
                    color = titleColor.copy(alpha = titleColor.alpha * ((light - 0.15f) / 0.85f).coerceIn(0f, 1f)),
                    fontWeight = FontWeight((520 + 100 * light).toInt()),
                )
                Box(Modifier.weight(1f)) {
                    if (slot.loading) ShimmerText(look.label, style) else BasicText(look.label, style = style, maxLines = 1, overflow = TextOverflow.Ellipsis, softWrap = false)
                }
            }
        }
        // Close sits at the far end of the slot you are on, opposite the icon
        // (as desktop reveals it), concentric with the pill's round end.
        if (isCurrent && k > 0.6f && !slot.empty && !slot.closing) {
            val closeAlpha = ((k - 0.6f) / 0.4f).coerceIn(0f, 1f)
            Box(
                Modifier
                    .align(Alignment.CenterEnd)
                    .padding(end = 4.dp)
                    .size(36.dp)
                    .graphicsLayer { alpha = closeAlpha }
                    .clip(CircleShape)
                    .semantics { contentDescription = closeLabel }
                    // The kit's clickable: closing a slot answers in the hand like every control.
                    .stillClickable(role = androidx.compose.ui.semantics.Role.Button, onClick = onClose),
                contentAlignment = Alignment.Center,
            ) {
                GlyphIcon(StillGlyph.Close, titleColor.copy(alpha = titleColor.alpha * 0.75f), 14.dp)
            }
        }
        }
    }
}

/**
 * A tap, or a hold that picks the slot up: then every move of the finger
 * carries it until it is let go (or the touch is taken away).
 */
@Composable
private fun Modifier.slotPress(enabled: Boolean, onTap: () -> Unit, onPickUp: () -> Unit, onCarry: (Float) -> Unit, onDrop: () -> Unit): Modifier {
    val tap by rememberUpdatedState(onTap)
    val pickUp by rememberUpdatedState(onPickUp)
    val carry by rememberUpdatedState(onCarry)
    val drop by rememberUpdatedState(onDrop)
    return pointerInput(enabled) {
        if (!enabled) return@pointerInput
        awaitEachGesture {
            val down = awaitFirstDown(requireUnconsumed = false)
            var up: androidx.compose.ui.input.pointer.PointerInputChange? = null
            val ended = withTimeoutOrNull(viewConfiguration.longPressTimeoutMillis) { up = waitForUpOrCancellation(); true }
            if (ended != null) {
                up?.let { it.consume(); tap() }
                return@awaitEachGesture
            }
            pickUp()
            try {
                while (true) {
                    val event = awaitPointerEvent()
                    val change = event.changes.firstOrNull { it.id == down.id } ?: break
                    val dx = change.position.x - change.previousPosition.x
                    change.consume()
                    if (!change.pressed) break
                    if (dx != 0f) carry(dx)
                }
            } finally {
                drop()
            }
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

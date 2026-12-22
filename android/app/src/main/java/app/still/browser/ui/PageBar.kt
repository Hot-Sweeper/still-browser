package app.still.browser.ui

import app.still.kit.*
import app.still.kit.clickable as stillClickable

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.onLongClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.still.browser.web.Slot
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlin.math.abs
import kotlin.math.roundToInt

/**
 * Where the page bar comes from: the lit slot it widens out of, in place,
 * and how far it has got. The bar lives in the sheet, but while the sheet
 * is still rising it stays where the slot was and only grows to its width,
 * so it reads as the slot you tapped becoming the address bar.
 */
class BarMorph(
    /** The slot's pill in the window (px), or null when it was not on screen. */
    val from: Rect?,
    /** 0 still the slot, 1 the bar. */
    val open: () -> Float,
    /** Where the sheet's top rests in the window (px). */
    val restTop: () -> Float,
    /** How far the sheet is below its rest right now (px). */
    val lift: () -> Float,
) {
    companion object {
        val None = BarMorph(null, { 1f }, { 0f }, { 0f })
    }
}

/** One of the page's actions that rise above the bar when it is held. */
class HoldAction(val glyph: StillGlyph, val label: String, val danger: Boolean = false, val run: () -> Unit)

/**
 * The bar's place: lays the bar out at the slot's size and position while
 * the sheet rises ([BarMorph]), at its own once the sheet is there.
 * [spot] is where the place sits: its left in the window and its top in the sheet.
 */
internal fun Modifier.widenFrom(morph: BarMorph, spot: () -> Offset): Modifier = layout { measurable, constraints ->
    val from = morph.from
    val k = morph.open().coerceIn(0f, 1f)
    if (from == null || k >= 1f || !constraints.hasBoundedWidth || !constraints.hasBoundedHeight) {
        val p = measurable.measure(constraints)
        return@layout layout(p.width, p.height) { p.place(0, 0) }
    }
    val fullW = constraints.maxWidth
    val fullH = constraints.maxHeight
    val w = (from.width + (fullW - from.width) * k).roundToInt().coerceIn(1, fullW)
    val h = (from.height + (fullH - from.height) * k).roundToInt().coerceIn(1, fullH)
    val p = measurable.measure(Constraints.fixed(w, h))
    layout(fullW, fullH) {
        p.placeWithLayer(0, 0) {
            val now = morph.open().coerceIn(0f, 1f)
            val at = spot()
            val restTop = morph.restTop() + at.y
            translationX = (1f - now) * (from.left - at.x)
            translationY = (1f - now) * (from.top - restTop) - morph.lift()
        }
    }
}

/**
 * The address bar at the bottom of the sheet: the lit slot, widened. The
 * site's icon, the address (the host strong, the rest quiet), then the star
 * and reload. A tap types; holding it raises the page's actions above it
 * (see [HoldRow]): slide onto one and let go, or let go and tap one.
 */
@Composable
internal fun PageBar(
    slot: Slot,
    shownUrl: String,
    field: TextFieldValue,
    onField: (TextFieldValue) -> Unit,
    focus: FocusRequester,
    focused: Boolean,
    onFocused: (Boolean) -> Unit,
    onGo: () -> Unit,
    morph: BarMorph,
    starred: Boolean,
    onStar: (centre: Offset) -> Unit,
    onReload: () -> Unit,
    /** The page's actions, for the hold and for TalkBack; empty for an open place. */
    actions: List<HoldAction>,
    onHoldStart: () -> Unit,
    /** The finger while held, in the window. */
    onHoldMove: (Offset) -> Unit,
    /** Let go: where (in the window), or null when the touch was taken away. */
    onHoldEnd: (Offset?) -> Unit,
    onIconTap: () -> Unit,
    /** Beside the address, in this order (contracts/layouts.json, still, bar.buttons): bookmark, reload, share, back, forward. */
    buttons: List<String> = PhoneLayout.Still.buttons,
    onShare: () -> Unit = {},
) {
    val t = LocalStill.current
    val view = androidx.compose.ui.platform.LocalView.current
    val scope = rememberCoroutineScope()
    val page = !slot.empty
    val pop = remember { Animatable(1f) }
    val spin = remember { Animatable(0f) }
    val starCentre = remember { floatArrayOf(0f, 0f) }
    val pressDescription = androidx.compose.ui.res.stringResource(app.still.browser.R.string.page_actions)
    // The touch outlives compositions: it must call today's handlers.
    val holdStart by androidx.compose.runtime.rememberUpdatedState(onHoldStart)
    val holdMove by androidx.compose.runtime.rememberUpdatedState(onHoldMove)
    val holdEnd by androidx.compose.runtime.rememberUpdatedState(onHoldEnd)

    SearchPill(
        Modifier.fillMaxSize(),
        focused = focused,
        site = if (!page) null else ({
            Box(
                Modifier.size(36.dp).clip(CircleShape)
                    .then(if (!focused) Modifier.stillClickable(null, null) { onIconTap() } else Modifier)
                    .semantics { contentDescription = pressDescription },
                contentAlignment = Alignment.Center,
            ) { SiteIcon(slot.host, slot.url, t.c.text) }
        }),
    ) {
        Box(Modifier.weight(1f).fillMaxSize(), contentAlignment = Alignment.CenterStart) {
            // While it widens the slot's title gives way to the address.
            val title = slot.label
            if (page && !focused && title.isNotEmpty()) BasicText(
                title,
                Modifier.graphicsLayer { alpha = 1f - morph.open().coerceIn(0f, 1f) },
                style = Type.title.copy(color = t.c.titleLit),
                maxLines = 1, overflow = TextOverflow.Ellipsis, softWrap = false,
            )
            if (!focused) {
                val shown = if (page) addressLine(shownUrl, t.c.text, t.c.muted) else null
                Box(Modifier.fillMaxWidth().graphicsLayer {
                    val k = morph.open().coerceIn(0f, 1f)
                    alpha = if (page) ((k - 0.35f) / 0.65f).coerceIn(0f, 1f) else 1f
                    translationY = (1f - alpha) * 6.dp.toPx()
                }) {
                    // The address is Still's: no pack's font or colour on it.
                    if (shown != null) Trusted { BasicText(shown, style = SearchTyped, maxLines = 1, overflow = TextOverflow.Ellipsis, softWrap = false) }
                    else SearchPlaceholder()
                }
            } else if (field.text.isEmpty()) {
                SearchPlaceholder()
            }
            // The field is always there, so it can take the keyboard; it shows
            // only while you type.
            BasicTextField(
                value = field,
                onValueChange = onField,
                singleLine = true,
                textStyle = SearchTyped.copy(color = t.c.text),
                cursorBrush = SolidColor(t.c.text),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Go, autoCorrectEnabled = false),
                keyboardActions = KeyboardActions(onGo = { onGo() }),
                modifier = Modifier
                    .fillMaxWidth()
                    .graphicsLayer { alpha = if (focused) 1f else 0f }
                    .focusRequester(focus)
                    .onFocusChanged { onFocused(it.isFocused) },
            )
            // Not typing yet: the bar itself takes the touch. A tap types, a
            // hold raises the page's actions, a drag is the sheet's.
            if (!focused) Box(
                Modifier
                    .matchParentSize()
                    .semantics {
                        contentDescription = shownUrl.ifEmpty { " " }
                        onClick { focus.requestFocus(); true }
                        if (actions.isNotEmpty()) {
                            onLongClick(pressDescription) { onIconTap(); true }
                            customActions = actions.map { a -> CustomAccessibilityAction(a.label) { a.run(); true } }
                        }
                    }
                    .barTouch(
                        canHold = actions.isNotEmpty(),
                        onTap = { focus.requestFocus() },
                        onHoldStart = { holdStart() },
                        onHoldMove = { holdMove(it) },
                        onHoldEnd = { holdEnd(it) },
                    )
            )
        }
        // Star and reload, or a clear while typing. They arrive once the bar is wide.
        Row(
            Modifier.graphicsLayer { alpha = ((morph.open().coerceIn(0f, 1f) - 0.5f) / 0.5f).coerceIn(0f, 1f) },
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (focused) {
                if (field.text.isNotEmpty()) BarIcon(StillGlyph.Close, androidx.compose.ui.res.stringResource(app.still.browser.R.string.cancel), t.c.muted) {
                    onField(TextFieldValue(""))
                }
            } else if (page) for (button in buttons) when (button) {
                "bookmark" -> BarIcon(
                    if (starred) StillGlyph.StarFilled else StillGlyph.Star,
                    androidx.compose.ui.res.stringResource(if (starred) app.still.browser.R.string.bookmarked else app.still.browser.R.string.bookmark),
                    t.c.titleLit,
                    Modifier
                        .onGloballyPositioned { val b = it.boundsInWindow(); starCentre[0] = b.center.x; starCentre[1] = b.center.y }
                        .graphicsLayer { scaleX = pop.value; scaleY = pop.value },
                ) {
                    scope.launch {
                        pop.snapTo(1f)
                        pop.animateTo(1.35f, tween(StillTokens.pressOutMs / 2, easing = StillTokens.easeOutStrong))
                        pop.animateTo(1f, tween(StillTokens.liftMs, easing = StillTokens.easeOvershoot))
                    }
                    onStar(Offset(starCentre[0], starCentre[1]))
                }
                "reload" -> if (slot.loading) BarIcon(StillGlyph.Close, androidx.compose.ui.res.stringResource(app.still.browser.R.string.stop), t.c.titleLit) {
                    slot.session?.stop()
                } else BarIcon(StillGlyph.Reload, androidx.compose.ui.res.stringResource(app.still.browser.R.string.reload), t.c.titleLit, Modifier.graphicsLayer { rotationZ = spin.value }) {
                    scope.launch { spin.snapTo(0f); spin.animateTo(360f, tween(600, easing = StillTokens.ease)) }
                    onReload()
                }
                "share" -> BarIcon(StillGlyph.Share, androidx.compose.ui.res.stringResource(app.still.browser.R.string.share), t.c.titleLit) { onShare() }
                "back" -> BarIcon(StillGlyph.Back, androidx.compose.ui.res.stringResource(app.still.browser.R.string.back), t.c.titleLit.copy(alpha = if (slot.canGoBack) 1f else 0.35f)) {
                    if (slot.canGoBack) slot.session?.goBack()
                }
                "forward" -> BarIcon(StillGlyph.Forward, androidx.compose.ui.res.stringResource(app.still.browser.R.string.forward), t.c.titleLit.copy(alpha = if (slot.canGoForward) 1f else 0.35f)) {
                    if (slot.canGoForward) slot.session?.goForward()
                }
            }
        }
    }
}

/** Read-only twin of [PageBar] drawn beside it while swiping to a neighbouring slot. */
@Composable
internal fun PageBarPreview(slot: Slot, shownUrl: String, starred: Boolean, buttons: List<String> = PhoneLayout.Still.buttons) {
    val t = LocalStill.current
    val page = !slot.empty
    SearchPill(
        Modifier.fillMaxSize(),
        focused = false,
        site = if (!page) null else ({
            Box(Modifier.size(36.dp).clip(CircleShape), contentAlignment = Alignment.Center) {
                SiteIcon(slot.host, slot.url, t.c.text)
            }
        }),
    ) {
        Box(Modifier.weight(1f).fillMaxSize(), contentAlignment = Alignment.CenterStart) {
            if (page) {
                Trusted { BasicText(addressLine(shownUrl, t.c.text, t.c.muted), style = SearchTyped, maxLines = 1, overflow = TextOverflow.Ellipsis, softWrap = false) }
            } else {
                SearchPlaceholder()
            }
        }
        if (page) Row(verticalAlignment = Alignment.CenterVertically) {
            for (button in buttons) Box(Modifier.size(40.dp), contentAlignment = Alignment.Center) {
                val glyph = when (button) {
                    "bookmark" -> if (starred) StillGlyph.StarFilled else StillGlyph.Star
                    "reload" -> if (slot.loading) StillGlyph.Close else StillGlyph.Reload
                    "share" -> StillGlyph.Share
                    "back" -> StillGlyph.Back
                    else -> StillGlyph.Forward
                }
                GlyphIcon(glyph, t.c.titleLit, 20.dp)
            }
        }
    }
}

/** The address as the bar shows it: the host strong, the rest quiet. */
private fun addressLine(url: String, strong: Color, quiet: Color) = buildAnnotatedString {
    val plain = url.removePrefix("https://").removePrefix("http://").removePrefix("www.")
    val cut = plain.indexOf('/').takeIf { it > 0 && url.contains("://") } ?: plain.length
    withStyle(SpanStyle(color = strong, fontWeight = FontWeight(620))) { append(plain.substring(0, cut)) }
    withStyle(SpanStyle(color = quiet, fontWeight = FontWeight(450))) { append(plain.substring(cut)) }
}

@Composable
private fun BarIcon(glyph: StillGlyph, description: String, tint: Color, modifier: Modifier = Modifier, onClick: () -> Unit) {
    Box(
        Modifier
            .size(40.dp)
            .clip(CircleShape)
            .stillClickable(null, null, role = androidx.compose.ui.semantics.Role.Button, onClick = onClick)
            .semantics { contentDescription = description },
        contentAlignment = Alignment.Center,
    ) {
        GlyphIcon(glyph, tint, 20.dp, modifier)
    }
}

/**
 * The bar's touch: a tap, a hold (then every move until it is let go), or
 * a drag that is left to the sheet.
 */
private fun Modifier.barTouch(
    canHold: Boolean,
    onTap: () -> Unit,
    onHoldStart: () -> Unit,
    onHoldMove: (Offset) -> Unit,
    onHoldEnd: (Offset?) -> Unit,
): Modifier {
    var coords: LayoutCoordinates? = null
    return onGloballyPositioned { coords = it }.pointerInput(canHold) {
        awaitEachGesture {
            val down = awaitFirstDown(requireUnconsumed = false)
            // 0 held, 1 a tap, 2 a drag (the sheet's)
            var outcome = 0
            withTimeoutOrNull(viewConfiguration.longPressTimeoutMillis) {
                while (true) {
                    val change = awaitPointerEvent().changes.firstOrNull { it.id == down.id }
                    if (change == null || !change.pressed) { outcome = 1; change?.consume(); break }
                    if ((change.position - down.position).getDistance() > viewConfiguration.touchSlop) { outcome = 2; break }
                }
            }
            when {
                outcome == 1 -> onTap()
                outcome == 2 -> Unit
                !canHold -> {
                    // An open place has nothing to hold: letting go types.
                    val up = waitForUpOrCancellationCompat(down.id)
                    if (up) onTap()
                }
                else -> {
                    onHoldStart()
                    var ended = false
                    try {
                        while (true) {
                            val change = awaitPointerEvent().changes.firstOrNull { it.id == down.id } ?: break
                            change.consume()
                            val inWindow = coords?.localToWindow(change.position) ?: change.position
                            if (!change.pressed) { ended = true; onHoldEnd(inWindow); break }
                            onHoldMove(inWindow)
                        }
                    } finally {
                        if (!ended) onHoldEnd(null)
                    }
                }
            }
        }
    }
}

/** Waits for the finger to lift (true) or the touch to be taken away (false). */
private suspend fun androidx.compose.ui.input.pointer.AwaitPointerEventScope.waitForUpOrCancellationCompat(id: androidx.compose.ui.input.pointer.PointerId): Boolean {
    while (true) {
        val change = awaitPointerEvent().changes.firstOrNull { it.id == id } ?: return false
        if (!change.pressed) { change.consume(); return true }
    }
}

/**
 * The page's actions, risen above the held bar: round buttons with their
 * names, one after another on the overshoot. The one under the finger
 * grows; the close is the only red.
 */
@Composable
internal fun HoldRow(actions: List<HoldAction>, open: Boolean, hot: Int, rects: Array<Rect>, onPick: (Int) -> Unit, modifier: Modifier = Modifier) {
    val t = LocalStill.current
    Row(modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceEvenly, verticalAlignment = Alignment.Top) {
        actions.forEachIndexed { i, action ->
            val shown = remember { Animatable(0f) }
            LaunchedEffect(open) {
                if (open) { delay(30L * i); shown.animateTo(1f, tween(StillTokens.peekEnterMs, easing = StillTokens.easeOvershoot)) }
                else shown.animateTo(0f, tween(StillTokens.pressOutMs, easing = StillTokens.easeOutStrong))
            }
            val grow by animateFloatAsState(if (hot == i) 1.14f else 1f, tween(140, easing = StillTokens.easeOutStrong), label = "hot")
            val ink = if (action.danger) t.danger else t.c.text
            Column(
                Modifier
                    .width(72.dp)
                    .onGloballyPositioned { if (i < rects.size) rects[i] = it.boundsInWindow() }
                    .graphicsLayer {
                        val k = shown.value
                        alpha = k.coerceIn(0f, 1f)
                        translationY = (1f - k) * 14.dp.toPx()
                        val s = 0.8f + 0.2f * k
                        scaleX = s
                        scaleY = s
                    }
                    .then(if (open) Modifier.clickable(remember { MutableInteractionSource() }, null) { onPick(i) } else Modifier)
                    .semantics { contentDescription = action.label },
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Box(
                    Modifier
                        .size(52.dp)
                        .graphicsLayer { scaleX = grow; scaleY = grow }
                        .clip(CircleShape)
                        .background(
                            if (action.danger) t.danger.copy(alpha = if (hot == i) 0.24f else 0.13f)
                            else t.c.text.copy(alpha = if (hot == i) 0.16f else 0.09f).compositeOver(t.c.pillStrong)
                        )
                        .border(1.dp, t.c.text.copy(alpha = 0.1f), CircleShape),
                    contentAlignment = Alignment.Center,
                ) {
                    GlyphIcon(action.glyph, ink, 22.dp)
                }
                Spacer(Modifier.height(6.dp))
                BasicText(
                    action.label,
                    style = Type.small.copy(color = if (hot == i) ink else t.c.muted, fontWeight = FontWeight(600), fontSize = 11.5.sp, textAlign = TextAlign.Center),
                    maxLines = 1, softWrap = false,
                )
            }
        }
    }
}

/**
 * Which action the finger is over, forgivingly: anywhere in the band of
 * the row (and a little around it), the nearest one across.
 */
internal fun hotAt(at: Offset, rects: Array<Rect>, count: Int, slack: Float): Int {
    if (count == 0) return -1
    val used = rects.take(count)
    val top = used.minOf { it.top } - slack
    val bottom = used.maxOf { it.bottom } + slack / 2
    if (at.y < top || at.y > bottom) return -1
    return used.indices.minBy { abs(used[it].center.x - at.x) }
}

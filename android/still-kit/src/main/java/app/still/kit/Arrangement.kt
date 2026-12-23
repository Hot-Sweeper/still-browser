// The person's own layout and gestures as settings rows (PACK-FORMAT.md, Layouts and
// Gestures): an ordered list, a pick of many, and the two groups that show what the app
// offers. Their value beats every pack's; Put back returns to what the packs and Still give.
// The web's StillUI.reorder, listRow, pickRow, layoutGroup and gesturesGroup.
package app.still.kit

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.detectDragGesturesAfterLongPress
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isAltPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.toggleableState
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex
import app.still.kit.packs.Arrange
import app.still.kit.packs.ArrangeRow
import app.still.kit.packs.ChoiceRow
import app.still.kit.packs.MemberRow
import kotlinx.coroutines.launch

/** Where an item lifted from [from] and moved [offset] px stands among items [heights] tall, [gap] apart. */
internal fun reorderTarget(heights: List<Float>, gap: Float, from: Int, offset: Float): Int {
    val tops = heights.runningFold(0f) { y, h -> y + h + gap }
    fun mid(i: Int) = tops[i] + heights[i] / 2f
    // The edge that goes first passes the middle of the others: so a tall one gets above a short one too.
    val top = tops[from] + offset
    var t = from
    if (offset < 0) while (t > 0 && top < mid(t - 1)) t--
    else while (t < heights.lastIndex && top + heights[from] > mid(t + 1)) t++
    return t
}
/** How far that item travels to stand at [to], the others having made room. */
internal fun reorderTravel(heights: List<Float>, gap: Float, from: Int, to: Int): Float =
    if (to > from) (from + 1..to).sumOf { (heights[it] + gap).toDouble() }.toFloat() else -(to until from).sumOf { (heights[it] + gap).toDouble() }.toFloat()

/**
 * A column whose [movable] items change places. A long press lifts one, or a pull on its grip
 * at once (put the grip modifier given to [item] on it): it follows the finger 1:1, the others
 * make room on Still's ease with a tick at each new place, and let go it settles on the DROP
 * spring before [onMove] hears its new place among the movable ones. Alt with the arrow keys
 * moves the one in focus, the arrows alone on the grip; TalkBack has Move up and Move down.
 * [grow]: how far a lifted item may reach past each side, inside a card that clips.
 */
@Composable
fun <T : Any> Reorder(
    items: List<T>, id: (T) -> String, onMove: (T, Int) -> Unit, modifier: Modifier = Modifier, gap: Dp = 0.dp,
    movable: (T) -> Boolean = { true }, grow: Dp = Dp.Infinity, item: @Composable (item: T, lifted: Boolean, grip: Modifier) -> Unit,
) {
    val th = LocalStill.current
    val m = th.motion
    val view = LocalView.current
    val scope = rememberCoroutineScope()
    val reduced = reducedMotion()
    val gapPx = with(LocalDensity.current) { gap.toPx() }
    val growPx = with(LocalDensity.current) { grow.toPx() }
    val heights = remember { mutableStateMapOf<String, Int>() }
    var lifted by remember { mutableStateOf<String?>(null) }
    var dy by remember { mutableFloatStateOf(0f) }
    var target by remember { mutableIntStateOf(-1) }
    val settle = remember { Animatable(0f) }
    val moving by rememberUpdatedState(items.filter(movable))
    val moved by rememberUpdatedState(onMove)
    fun tall() = moving.map { (heights[id(it)] ?: 0).toFloat() }
    fun at(k: String) = moving.indexOfFirst { id(it) == k }
    fun rest() { lifted = null; dy = 0f; target = -1 }

    fun start(k: String) { scope.launch { settle.snapTo(0f) }; lifted = k; dy = 0f; target = at(k); Tactile.play(view, Tap.Lift) }
    fun pull(k: String, by: Float) {
        if (lifted != k) return
        dy += by
        val t = reorderTarget(tall(), gapPx, at(k), dy)
        if (t != target) { target = t; Tactile.play(view, Tap.Tick) }
    }
    fun drop(k: String, keep: Boolean) {
        if (lifted != k) return
        val from = at(k)
        val to = if (keep) target else from
        target = to
        scope.launch {
            val goal = reorderTravel(tall(), gapPx, from, to) - dy
            if (reduced) settle.snapTo(goal) else settle.animateTo(goal, m.dropSpring.spec())
            val what = moving.getOrNull(from)
            rest()
            settle.snapTo(0f)
            if (what != null && to != from) moved(what, to)
        }
    }
    fun step(k: String, by: Int): Boolean {
        val from = at(k)
        val to = from + by
        if (from < 0 || to !in moving.indices) return false
        Tactile.play(view, Tap.Tick)
        moved(moving[from], to)
        return true
    }

    val up = stringResource(R.string.still_packs_move_up)
    val down = stringResource(R.string.still_packs_move_down)
    Column(modifier, verticalArrangement = Arrangement.spacedBy(gap)) {
        for (x in items) key(id(x)) {
            val k = id(x)
            val can = movable(x) && moving.size > 1
            val mine = lifted == k
            val from = lifted?.let(::at) ?: -1
            val me = at(k)
            val room = if (mine || from < 0 || me < 0 || target < 0) 0f else ((heights[lifted!!] ?: 0) + gapPx).let { h -> if (me in (from + 1)..target) -h else if (me in target until from) h else 0f }
            val shown by animateFloatAsState(room, if (lifted == null || reduced) snap() else tween(m.liftMs, easing = m.ease), label = "room")
            val big by animateFloatAsState(if (mine && !reduced) th.shape.liftScale else 1f, tween(m.liftMs, easing = m.ease), label = "lift")
            fun arrows(plain: Boolean) = Modifier.onKeyEvent { e ->
                if (e.type != KeyEventType.KeyDown || (!plain && !e.isAltPressed)) false
                else when (e.key) {
                    Key.DirectionUp -> { step(k, -1); true }
                    Key.DirectionDown -> { step(k, 1); true }
                    Key.MoveHome -> { step(k, -at(k)); true }
                    Key.MoveEnd -> { step(k, moving.lastIndex - at(k)); true }
                    else -> false
                }
            }
            val grip = if (!can) Modifier else arrows(plain = true).focusable().pointerInput(k) {
                detectVerticalDragGestures(onDragStart = { start(k) }, onDragEnd = { drop(k, true) }, onDragCancel = { drop(k, false) }) { c, d -> c.consume(); pull(k, d) }
            }
            Box(
                Modifier.fillMaxWidth().zIndex(if (mine) 1f else 0f).onSizeChanged { heights[k] = it.height }
                    .graphicsLayer {
                        // Let go, the list has its new order in the same frame, so nothing stays shifted.
                        translationY = if (mine) dy + settle.value else if (lifted == null) 0f else shown
                        minOf(big, 1f + 2f * growPx / size.width.coerceAtLeast(1f)).let { scaleX = it; scaleY = it }
                    }
                    .then(if (!can) Modifier else arrows(plain = false).semantics {
                        customActions = listOfNotNull(
                            if (me > 0) CustomAccessibilityAction(up) { step(k, -1) } else null,
                            if (me < moving.lastIndex) CustomAccessibilityAction(down) { step(k, 1) } else null,
                        )
                    }.pointerInput(k) {
                        detectDragGesturesAfterLongPress(onDragStart = { start(k) }, onDragEnd = { drop(k, true) }, onDragCancel = { drop(k, false) }) { c, d -> c.consume(); pull(k, d.y) }
                    }),
            ) { item(x, mine, grip) }
        }
    }
}

/**
 * The parts of something in order ([value]: the shown ones; the hidden come after them): drag
 * to move one, its switch hides it, one that is required stays. [max]: how many fit at most.
 */
@Composable
fun ListRow(title: String, detail: String?, members: List<MemberRow>, value: List<String>, max: Int? = null, onChange: (List<String>) -> Unit) {
    val th = LocalStill.current
    val res = LocalContext.current.resources
    val names = members.map { it.value }
    val list = value.filter { it in names }
    var said by remember { mutableStateOf("") }
    val order = (list + names.filter { it !in list }).map { v -> members.first { it.value == v } }
    Column(Modifier.fillMaxWidth()) {
        SettingsRow(null, title, detail)
        Reorder(order, { it.value }, { m, to ->
            onChange(list.filter { it != m.value }.toMutableList().apply { add(to.coerceIn(0, size), m.value) })
            said = res.getString(R.string.still_order_moved, m.title, to + 1, list.size)
        }, Modifier.padding(bottom = 8.dp), movable = { it.value in list }, grow = 5.dp) { m, lifted, grip ->
            val on = m.value in list
            val at = list.indexOf(m.value)
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 6.dp).then(if (lifted) Modifier.shadows(th.c.slotLiftedShadow, rounded(10.dp)) else Modifier).clip(rounded(10.dp))
                    .then(if (lifted) Modifier.background(th.c.slotLifted).border(1.dp, th.c.slotLiftedEdge, rounded(10.dp)) else Modifier)
                    .heightIn(min = 48.dp * th.shape.densityScale).padding(end = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                // In the icons' column, or with its lines where the plain rows' words start.
                Spacer(Modifier.startIn(8.dp, 2.dp))
                val move = stringResource(R.string.still_order_grip, m.title, at + 1, list.size)
                Box(Modifier.size(24.dp, 44.dp).then(if (on && list.size > 1) grip.semantics { contentDescription = move } else Modifier), contentAlignment = Alignment.Center) {
                    if (on && list.size > 1) GlyphIcon(StillGlyph.Grip, th.c.muted, 18.dp)
                }
                Spacer(Modifier.width(14.dp))
                BasicText(m.title, Modifier.weight(1f), style = th.type.body.copy(color = if (on) th.c.text else th.c.muted, fontWeight = FontWeight(if (on) 560 else 450)))
                Spacer(Modifier.width(SettingsGap))
                if (m.required) BasicText(stringResource(R.string.still_order_stays), style = th.type.small.copy(color = th.quiet))
                else {
                    val full = !on && max != null && list.size >= max
                    val show = stringResource(R.string.still_order_show, m.title)
                    // Back where it usually is, not at the end.
                    val flip = { next: Boolean -> if (next != on && !full) onChange(if (next) Arrange.arrange(names, listOf(m.value), names, null, list).list else list.filter { it != m.value }) }
                    Box(
                        Modifier.heightIn(min = 44.dp).clip(CircleShape).graphicsLayer { alpha = if (full) 0.4f else 1f }
                            .clickable(null, null, enabled = !full, role = Role.Switch, tap = Tactile.flip(!on)) { flip(!on) }
                            .semantics { contentDescription = show; toggleableState = ToggleableState(on); if (full) disabled() },
                        contentAlignment = Alignment.Center,
                    ) { StillSwitch(on, flip) }
                }
            }
        }
        BasicText(said, Modifier.semantics { liveRegion = LiveRegionMode.Polite }.size(1.dp), style = th.type.small.copy(color = th.c.text.copy(alpha = 0f)))
    }
}

/** One of many: the value at the row's end, all of them in a sheet. */
@Composable
fun PickRow(glyph: StillGlyph?, title: String, detail: String?, options: List<String>, chosen: Int, onSelect: (Int) -> Unit) {
    val th = LocalStill.current
    var open by remember { mutableStateOf(false) }
    SettingsRow(glyph, title, detail, onClick = { open = true }, chevron = false) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            BasicText(options.getOrElse(chosen) { "" }, Modifier.widthIn(max = 180.dp), style = th.type.small.copy(color = th.c.muted), maxLines = 1, overflow = TextOverflow.Ellipsis)
            Spacer(Modifier.width(6.dp))
            GlyphIcon(StillGlyph.ChevronDown, th.c.muted, 16.dp)
        }
    }
    CompositionLocalProvider(LocalOwnNote provides null) {
        Sheet(open, { open = false }) {
            BasicText(title, Modifier.padding(start = 22.dp, end = 22.dp, bottom = 8.dp), style = th.type.sheetTitle.copy(color = th.c.text))
            options.forEachIndexed { i, label ->
                SettingsRow({ if (i == chosen) GlyphIcon(StillGlyph.Check, th.c.text, 20.dp) }, label, null, choice = i == chosen, chevron = false, tap = if (i == chosen) Tap.None else Tap.Segment,
                    onClick = { open = false; if (i != chosen) onSelect(i) })
            }
        }
    }
}

/** What the person made different, under its own words, and one row that takes all of it back. */
@Composable
private fun OwnRows(packs: PacksState, toasts: StillToasts, rows: List<ArrangeRow>, waiting: (String) -> String? = { null }, backLine: String = stringResource(R.string.still_put_back_line), kept: (ArrangeRow) -> Any? = { it.value }, set: (String, Any?) -> String?) {
    val view = LocalView.current
    val undo = stringResource(R.string.still_undo)
    val back = stringResource(R.string.still_is_back)
    packs.version
    rows.forEachIndexed { i, o ->
        if (i > 0) Hairline()
        key(o.key) {
            val note = o.line.ifBlank { null }
            val usual = o.choices?.firstOrNull { it.value == o.usual && it.value != o.value }?.title
            val own = if (!o.changed) null else if (usual != null) stringResource(R.string.still_yours_usually, usual) else stringResource(R.string.still_yours)
            fun put(v: Any?) { set(o.key, v)?.let { toasts.error(it) } }
            val why = waiting(o.key)?.ifBlank { null }
            CompositionLocalProvider(LocalOwnNote provides own) {
                if (why != null) WaitingRow(o.title, why)
                else when (o.type) {
                    "list" -> ListRow(o.title, note, o.members.orEmpty(), (o.value as? List<*>).orEmpty().filterIsInstance<String>(), o.max?.toInt()) { put(it) }
                    "number" -> SliderRow(null, o.title, note, (o.value as? Number)?.toFloat() ?: 0f, o.min?.toFloat() ?: 0f, o.max?.toFloat() ?: 1f, default = (o.usual as? Number)?.toFloat()) { put(it.toDouble()) }
                    "choice" -> {
                        val cs = o.choices.orEmpty()
                        val at = cs.indexOfFirst { it.value == o.value }
                        if (cs.size > 3) PickRow(null, o.title, note, cs.map { it.title }, at) { put(cs[it].value) }
                        else ChipsRow(null, o.title, note, cs.map { it.title }, at) { put(cs[it].value) }
                    }
                    else -> SwitchRow(null, o.title, note, o.value == true) { put(it) }
                }
            }
        }
    }
    val had = rows.filter { it.changed }
    if (had.isNotEmpty()) {
        Hairline()
        // Its icon at the end, as on the web: the group keeps no column for one row that comes and goes.
        SettingsRow(null, stringResource(R.string.still_put_back), backLine, tap = Tap.None, trailing = { GlyphIcon(StillGlyph.History, LocalStill.current.c.muted, 16.dp) }, onClick = {
            val was = had.map { it.key to kept(it) }
            for (o in had) set(o.key, null)
            Tactile.play(view, Tap.Confirm)
            toasts.show(back, undo) { for ((k, v) in was) set(k, v) }
        })
    }
}

/**
 * The layout in use as the person's own rows: a list to order, a position to pick, a switch, a
 * slider; whatever the app's contract gives a title. Draws nothing when the app offers nothing.
 * [waiting]: why an option (its key in the contract) does nothing right now, in one short line
 * ("Swipe hides the tabs"), or null. Its row is then quiet and cannot be pressed.
 */
@Composable
fun LayoutGroup(packs: PacksState, toasts: StillToasts, title: String = stringResource(R.string.still_layout), waiting: (key: String) -> String? = { null }) {
    packs.version
    val rows = packs.engine.arrangement()
    if (rows.isNotEmpty()) SettingsGroup(title) { OwnRows(packs, toasts, rows, waiting, stringResource(R.string.still_put_back_layout), { packs.engine.ownLayoutOption(it.key) }) { k, v -> packs.engine.setLayoutOption(k, v) } }
}

/** The gestures and keys the app offers, each with what it does. Draws nothing when the app offers none. */
@Composable
fun GesturesGroup(packs: PacksState, toasts: StillToasts, title: String = stringResource(R.string.still_gestures)) {
    packs.version
    val rows = packs.engine.gestures().map { g -> ArrangeRow(g.trigger, "choice", g.title, "", g.choices.map { ChoiceRow(it.value, it.title) }, null, null, null, g.value, g.usual, g.from, g.changed) }
    if (rows.isNotEmpty()) SettingsGroup(title) { OwnRows(packs, toasts, rows) { k, v -> packs.engine.setUserGesture(k, v as? String) } }
}

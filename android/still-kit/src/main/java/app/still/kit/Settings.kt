// Settings pages and rows, the same in every Still app: groups on one quiet card, rows
// whose words wrap before their control, switch, action, info, chips, slider, colour and
// choice rows, the More fold, and the theme swatches.
package app.still.kit

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.setProgress
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.toggleableState
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.LineBreak
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.constrainWidth
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.offset
import kotlin.math.abs
import kotlin.math.round

/**
 * A group of settings on one quiet card: 16 dp corners, the text at emptySlotFill (5 %),
 * 20 dp apart. [line]: what the group gives you, muted under its title. The words stand 38 dp
 * in when a row has an icon; a group in which no row has one keeps no empty column for it.
 */
@Composable
fun SettingsGroup(title: String?, line: String? = null, modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    val th = LocalStill.current
    Column(modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(top = 20.dp)) {
        if (title != null) SectionTitle(title)
        if (line != null) BasicText(line, Modifier.padding(start = 6.dp, end = 6.dp, bottom = 10.dp).offset(y = (-4).dp), style = th.type.small.copy(color = th.c.muted))
        val column = remember { IconColumn() }
        CompositionLocalProvider(LocalIconColumn provides column) {
            Column(Modifier.fillMaxWidth().clip(rounded(16.dp)).background(th.c.text.copy(alpha = th.shape.emptySlotFill)), content = content)
        }
    }
}

/** Whether a row of a group has an icon. Read while measuring only, so the words stand right in the first frame. */
internal class IconColumn {
    private var rows by mutableIntStateOf(0)
    val kept get() = rows > 0
    fun add() { rows++ }
    fun remove() { rows-- }
}

/** The group's column for icons; null outside a [SettingsGroup] (a card, a sheet), where rows always keep it. */
internal val LocalIconColumn = staticCompositionLocalOf<IconColumn?> { null }

/** Starts [kept] in while the rows here keep a column for icons, else [bare]. */
@Composable
internal fun Modifier.startIn(kept: Dp, bare: Dp): Modifier {
    val column = LocalIconColumn.current
    return layout { m, c ->
        val x = (if (column?.kept != false) kept else bare).roundToPx()
        val p = m.measure(c.offset(horizontal = -x))
        layout(c.constrainWidth(p.width + x), p.height) { p.placeRelative(x, 0) }
    }
}

/** Starts where a settings row's words start: for what an app draws itself under a row of a [SettingsGroup]. */
@Composable
fun Modifier.underWords(): Modifier = startIn(52.dp, 14.dp)

@Composable
fun SectionTitle(text: String, modifier: Modifier = Modifier) {
    val t = LocalStill.current
    BasicText(text, style = t.type.section.copy(color = if (t.dark) t.c.muted else t.c.accent), modifier = modifier.padding(start = 6.dp, bottom = 8.dp))
}

/** The line between rows on a card, starting under the words. */
@Composable
fun Hairline() {
    val t = LocalStill.current
    Box(Modifier.fillMaxWidth().underWords().height(1.dp).background(t.c.text.copy(alpha = 0.07f)))
}

/** Room between a settings row's words and its control: the words wrap before it. */
val SettingsGap = 12.dp

/** Where a test finds a settings row's parts. */
object SettingsTags {
    const val WORDS = "settings-words"
    const val CONTROL = "settings-control"
}

/** A row's note: muted, balanced lines (a two-line note splits evenly, never one word alone below). */
@Composable
fun noteStyle(): TextStyle {
    val t = LocalStill.current
    return t.type.small.copy(color = if (t.dark) t.c.muted else t.c.accent, lineBreak = LineBreak.Heading)
}

@Composable
fun SettingsRow(
    glyph: StillGlyph?, title: String, detail: String?, shimmer: Boolean = false, onClick: (() -> Unit)? = null, tap: Tap? = null,
    /** A chevron when the row leads somewhere and has no control of its own; false for an action that happens in place. */
    chevron: Boolean = onClick != null,
    /** The row is a switch, on or off (TalkBack hears it as one). */
    switch: Boolean? = null,
    trailing: (@Composable () -> Unit)? = null,
) {
    val t = LocalStill.current
    RowBody(glyph?.let { { GlyphIcon(it, t.c.muted, 20.dp) } }, title, detail, shimmer, onClick, tap, chevron, switch, trailing = trailing)
}

/**
 * Every settings row: icon, then the words in a column that takes the room left and wraps
 * inside it, then [SettingsGap], then the control. The words never run under the control,
 * at any font size and in any language. The whole row is the control; its press is
 * Still's row press (row press scale, the one highlight set in on the card). Its height
 * follows the look's density.
 */
@Composable
fun SettingsRow(
    icon: @Composable () -> Unit, title: String, detail: String?, shimmer: Boolean = false, onClick: (() -> Unit)? = null, tap: Tap? = null,
    chevron: Boolean = onClick != null, switch: Boolean? = null, choice: Boolean? = null,
    supporting: (@Composable (TextStyle) -> Unit)? = null,
    trailing: (@Composable () -> Unit)? = null,
) = RowBody(icon, title, detail, shimmer, onClick, tap, chevron, switch, choice, supporting, trailing)

/** A setting that does nothing right now: its name, quiet, and why, in one short line. Nothing on it can be pressed. */
@Composable
internal fun WaitingRow(title: String, why: String) = RowBody(null, title, why, quiet = true)

@Composable
private fun RowBody(
    icon: (@Composable () -> Unit)?, title: String, detail: String?, shimmer: Boolean = false, onClick: (() -> Unit)? = null, tap: Tap? = null,
    chevron: Boolean = false, switch: Boolean? = null, choice: Boolean? = null,
    supporting: (@Composable (TextStyle) -> Unit)? = null,
    trailing: (@Composable () -> Unit)? = null,
    quiet: Boolean = false,
) {
    val t = LocalStill.current
    val column = LocalIconColumn.current
    if (icon != null && column != null) DisposableEffect(column) { column.add(); onDispose { column.remove() } }
    val source = remember { MutableInteractionSource() }
    // A switch row says Android's toggle haptic for the way it flips.
    val feel = tap ?: switch?.let { Tactile.flip(!it) }
    val pressed by source.collectIsPressedAsState()
    val host = if (switch != null && onClick != null) SwitchHost(pressed, onClick) else null
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 56.dp * t.shape.densityScale)
            .then(if (onClick != null) Modifier.pressable(source, t.shape.rowPressScale) else Modifier)
            .then(if (onClick != null) Modifier.clickable(source, SettingsPress, role = if (choice != null) Role.RadioButton else if (switch != null) Role.Switch else Role.Button, tap = feel, onClick = onClick) else Modifier)
            .then(if (choice != null) Modifier.semantics { selected = choice } else Modifier)
            .then(if (switch != null) Modifier.semantics { toggleableState = ToggleableState(switch) } else Modifier)
            .then(if (quiet) Modifier.semantics(mergeDescendants = true) { disabled() } else Modifier)
            .padding(horizontal = 14.dp, vertical = 8.dp * t.shape.densityScale),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (icon != null) {
            Box(Modifier.size(24.dp), contentAlignment = Alignment.Center) { icon() }
            Spacer(Modifier.width(14.dp))
        } else Spacer(Modifier.startIn(38.dp, 0.dp))
        Column(Modifier.weight(1f).testTag(SettingsTags.WORDS)) {
            BasicText(title, style = t.type.body.copy(color = if (quiet) t.c.muted else t.c.text, fontWeight = FontWeight(if (quiet) 450 else 560)))
            if (detail != null || supporting != null) {
                val note = noteStyle()
                if (detail != null) { if (shimmer) ShimmerText(detail, note) else BasicText(detail, style = note) }
                supporting?.invoke(note)
            }
            LocalOwnNote.current?.let { BasicText(it, style = noteStyle().copy(color = t.c.changed)) }
        }
        val end: (@Composable () -> Unit)? = trailing ?: if (chevron) ({ GlyphIcon(StillGlyph.ChevronRight, t.c.muted, 16.dp) }) else null
        if (end != null) {
            Spacer(Modifier.width(SettingsGap))
            Box(Modifier.testTag(SettingsTags.CONTROL), contentAlignment = Alignment.Center) {
                CompositionLocalProvider(LocalSwitchHost provides host) { end() }
            }
        }
    }
}

/** The line a row says about the person's own value, under its words (the Layout and Gestures rows). */
internal val LocalOwnNote = compositionLocalOf<String?> { null }

/** A switch row: the whole row flips it, and the knob can be grabbed. */
@Composable
fun SwitchRow(glyph: StillGlyph?, title: String, detail: String?, on: Boolean, onChange: (Boolean) -> Unit) {
    SettingsRow(glyph, title, detail, onClick = { onChange(!on) }, switch = on) { StillSwitch(on) }
}

/** A row that does something in place (no chevron) or opens a page ([opens]). */
@Composable
fun ActionRow(glyph: StillGlyph?, title: String, detail: String? = null, opens: Boolean = true, danger: Boolean = false, onClick: () -> Unit) {
    val t = LocalStill.current
    if (!danger) SettingsRow(glyph, title, detail, onClick = onClick, chevron = opens)
    else RowBody(glyph?.let { { GlyphIcon(it, t.danger, 20.dp) } }, title, detail, onClick = onClick, chevron = opens)
}

/** A row that only says something. */
@Composable
fun InfoRow(glyph: StillGlyph?, title: String, detail: String? = null) = SettingsRow(glyph, title, detail)

/** A setting with a few choices: the row's words, and Still's segmented control under them. */
@Composable
fun ChoiceRow(glyph: StillGlyph?, title: String, detail: String?, options: List<String>, chosen: Int, onSelect: (Int) -> Unit) {
    Column(Modifier.fillMaxWidth()) {
        SettingsRow(glyph, title, detail)
        Segmented(options, chosen, { if (it != chosen) onSelect(it) }, Modifier.fillMaxWidth().underWords().padding(end = 14.dp, bottom = 14.dp))
    }
}

/**
 * A few words to choose from: up to three as chips under the row's words (the chosen one
 * filled), more as the segmented control. A tick on each change (still-ui.js chipsRow).
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ChipsRow(glyph: StillGlyph?, title: String, detail: String?, options: List<String>, chosen: Int, onSelect: (Int) -> Unit) {
    if (options.size > 3) { ChoiceRow(glyph, title, detail, options, chosen, onSelect); return }
    val th = LocalStill.current
    Column(Modifier.fillMaxWidth()) {
        SettingsRow(glyph, title, detail)
        FlowRow(Modifier.underWords().padding(end = 12.dp, bottom = 14.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            options.forEachIndexed { i, label ->
                val on = i == chosen
                Chip(label, on, role = Role.RadioButton) { if (!on) onSelect(i) }
            }
        }
    }
}

/** One chip: a true pill, filled when [on]. Pressed state for toggles, a choice for radios. */
@Composable
fun Chip(label: String, on: Boolean, enabled: Boolean = true, role: Role = Role.Checkbox, onClick: () -> Unit) {
    val th = LocalStill.current
    val source = remember { MutableInteractionSource() }
    Box(
        Modifier.height(40.dp).pressable(source).clip(CircleShape)
            .background(if (on) th.c.text else th.c.text.copy(alpha = 0.08f))
            .clickable(source, StillRipple, enabled = enabled, role = role, tap = if (role == Role.RadioButton && on) Tap.None else Tap.Segment, onClick = onClick)
            .semantics { selected = on }
            .padding(horizontal = 16.dp),
        contentAlignment = Alignment.Center,
    ) {
        BasicText(label, maxLines = 1, style = th.type.label.copy(color = (if (on) th.canvas else th.c.text).copy(alpha = if (enabled) 1f else 0.4f), fontSize = th.type.small.fontSize * 1.12f))
    }
}

/**
 * An amount as the reader's language writes it, without ending zeros: 1.25 and 1,250, in German
 * 1,25 and 1.250 (still-ui.js num). [group] = false where the number is a name, not an amount: a year, a port.
 */
fun numberText(v: Number, locale: java.util.Locale = java.util.Locale.getDefault(), group: Boolean = true): String =
    java.text.DecimalFormat(if (group) "#,##0.####" else "0.####", java.text.DecimalFormatSymbols.getInstance(locale)).format(v.toDouble()).let { if (it == "-0") "0" else it }

/**
 * A number on a track (still-ui.js sliderRow): the row's words with the value at the end,
 * the track under them. A tick at each step, a firmer one at the ends and at [default].
 * The thumb follows the finger 1:1 once the drag is clearly sideways (a list scrolls first).
 */
@Composable
fun SliderRow(
    glyph: StillGlyph?, title: String, detail: String?, value: Float, min: Float, max: Float,
    step: Float? = null, default: Float? = null, format: (Float) -> String = { v -> numberText(v) },
    onChange: (Float) -> Unit,
) {
    val th = LocalStill.current
    val view = LocalView.current
    val sound = !LocalTrusted.current
    val st = step ?: ((max - min) / 100f)
    var shown by remember { mutableFloatStateOf(value) }
    var dragging by remember { mutableStateOf(false) }
    if (!dragging) shown = value
    val change by rememberUpdatedState(onChange)
    fun snapTo(v: Float) = (min + round((v - min) / st) * st).coerceIn(min, max)
    fun set(v: Float) {
        val n = snapTo(v)
        if (n == shown) return
        shown = n
        val firm = n == min || n == max || (default != null && abs(n - default) < st / 2)
        Tactile.play(view, if (firm) Tap.Arm else Tap.Tick, sound)
        change(n)
    }
    Column(Modifier.fillMaxWidth()) {
        SettingsRow(glyph, title, detail, trailing = { BasicText(format(shown), style = th.type.small.copy(color = th.c.muted)) })
        var width by remember { mutableIntStateOf(1) }
        val frac = ((shown - min) / (max - min)).coerceIn(0f, 1f)
        val thumb = 22.dp
        Box(
            Modifier.fillMaxWidth().underWords().padding(end = 14.dp, bottom = 14.dp).height(32.dp)
                .onSizeChanged { width = it.width.coerceAtLeast(1) }
                .semantics {
                    contentDescription = title
                    progressBarRangeInfo = ProgressBarRangeInfo(shown, min..max, ((max - min) / st).toInt().coerceAtLeast(1) - 1)
                    setProgress { v -> set(v); true }
                }
                .pointerInput(min, max, st) {
                    detectTapGestures { p -> set(min + (p.x / size.width).coerceIn(0f, 1f) * (max - min)) }
                }
                .pointerInput(min, max, st) {
                    var raw = 0f
                    detectSliderDrag(
                        onDragStart = { p -> dragging = true; raw = min + (p.x / size.width).coerceIn(0f, 1f) * (max - min); set(raw) },
                        onDragEnd = { dragging = false },
                        onDragCancel = { dragging = false },
                    ) { c, dx -> c.consume(); raw = (raw + dx / size.width * (max - min)).coerceIn(min, max); set(raw) }
                },
            contentAlignment = Alignment.CenterStart,
        ) {
            Box(Modifier.fillMaxWidth().height(4.dp).clip(CircleShape).background(th.c.text.copy(alpha = 0.14f)))
            Box(Modifier.fillMaxWidth(frac).height(4.dp).clip(CircleShape).background(th.c.text))
            val px = with(LocalDensity.current) { (width - thumb.toPx()) * frac / density }
            Box(Modifier.offset(x = px.dp).shadow(2.dp, CircleShape).size(thumb).clip(CircleShape).background(Color.White))
        }
    }
}

/** A colour: the row's words with the swatch at the end; a tap opens the colour sheet. */
@Composable
fun ColorRow(glyph: StillGlyph?, title: String, detail: String?, color: Color, onClick: () -> Unit) {
    val th = LocalStill.current
    SettingsRow(glyph, title, detail, onClick = onClick, chevron = false) {
        Box(Modifier.size(26.dp).clip(CircleShape).background(color).border(1.dp, th.c.text.copy(alpha = 0.3f), CircleShape))
    }
}

/** An in-place fold. Its note names what is under it before it opens. */
@Composable
fun MoreSettings(note: String?, title: String = stringResource(R.string.still_more), rows: @Composable () -> Unit) {
    var open by rememberSaveable { mutableStateOf(false) }
    val th = LocalStill.current
    val turn by animateFloatAsState(if (open) 180f else 0f, tween(if (reducedMotion()) 0 else th.motion.pressOutMs, easing = th.motion.easeOut), label = "more")
    SettingsRow({ StillIcon(StillGlyph.More, th.c.muted, 20.dp) }, title, if (open) null else note, onClick = { open = !open }, chevron = false) {
        val state = stringResource(if (open) R.string.still_fold_open else R.string.still_fold_closed)
        GlyphIcon(StillGlyph.ChevronDown, th.c.muted, 16.dp, Modifier.semantics { stateDescription = state }.graphicsLayer { rotationZ = turn })
    }
    if (open) {
        Hairline()
        rows()
    }
}

/** A loading line shimmers until it is ready (still at once with reduced motion). */
@Composable
fun ShimmerText(text: String, style: TextStyle) {
    if (reducedMotion()) { BasicText(text, style = style, maxLines = 1, overflow = TextOverflow.Ellipsis, softWrap = false); return }
    val x by rememberInfiniteTransition(label = "shimmer").animateFloat(-1f, 2f, infiniteRepeatable(tween(1400, easing = LinearEasing), RepeatMode.Restart), label = "x")
    val base = style.color
    val brush = Brush.linearGradient(
        0f to base.copy(alpha = base.alpha * 0.55f), 0.5f to base, 1f to base.copy(alpha = base.alpha * 0.55f),
        start = Offset(x * 300f - 150f, 0f), end = Offset(x * 300f + 150f, 0f),
    )
    BasicText(text, style = style.copy(brush = brush), maxLines = 1, overflow = TextOverflow.Ellipsis, softWrap = false)
}

/**
 * The theme as four round swatches: System split diagonally into light and dark; the
 * chosen one grows (1.36, Still's overshoot) and is ringed, the others step back, and its
 * name glides to sit under it. The swatches show the look's own canvases.
 */
@Composable
fun ThemeSwatches(chosen: String, onPick: (String) -> Unit) {
    val t = LocalStill.current
    val m = t.motion
    val view = LocalView.current
    val look = t.look
    val light = look.light.canvas
    val dark = look.dark.canvas
    val themes = listOf(
        Triple("system", R.string.still_theme_system, light to dark),
        Triple("light", R.string.still_theme_light, light to light),
        Triple("dark", R.string.still_theme_dark, dark to dark),
        Triple("oled", R.string.still_theme_oled, Color.Black to Color.Black),
    )
    val index = themes.indexOfFirst { it.first == chosen }.coerceAtLeast(0)
    val name = stringResource(themes[index].second)
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val cell = maxWidth / themes.size
        Column(Modifier.fillMaxWidth()) {
            Row(Modifier.fillMaxWidth()) {
                themes.forEach { (id, label, colors) ->
                    val on = id == chosen
                    val grow by animateFloatAsState(if (on) 1.36f else 1f, tween(m.glide(320), easing = m.easeOvershoot), label = "grow")
                    val lit by animateFloatAsState(if (on) 1f else 0f, tween(m.glide(220), easing = m.easeOut), label = "lit")
                    val description = stringResource(label)
                    Box(
                        Modifier.width(cell).height(64.dp).clip(rounded(16.dp))
                            .semantics { contentDescription = description; selected = on; role = Role.RadioButton }
                            .clickable(tap = Tap.None) { if (!on) { Tactile.play(view, Tap.Segment); onPick(id) } },
                        contentAlignment = Alignment.Center,
                    ) {
                        Canvas(Modifier.size(34.dp).graphicsLayer { scaleX = grow; scaleY = grow; alpha = 0.55f + 0.45f * lit }) {
                            val r = size.width / 2f - 2.dp.toPx()
                            val swatch = Path().apply { addOval(Rect(center, r)) }
                            clipPath(swatch) {
                                drawRect(colors.first)
                                drawPath(Path().apply { moveTo(size.width, 0f); lineTo(size.width, size.height); lineTo(0f, size.height); close() }, colors.second)
                            }
                            // At rest a 1 dp edge at 30 %; chosen, a tight 1.5 dp ring in the text colour.
                            val edge = (1f + 0.5f * lit).dp.toPx() / grow
                            drawCircle(lerp(t.c.text.copy(alpha = 0.3f), t.c.text, lit), r + edge / 2f, center, style = Stroke(edge))
                        }
                    }
                }
            }
            var nameWidth by remember { mutableIntStateOf(0) }
            val density = LocalDensity.current
            val target = with(density) { (cell * (index + 0.5f)).toPx() - nameWidth / 2f }
            val x by animateFloatAsState(target, tween(m.glide(300), easing = m.easeOutStrong), label = "caption")
            BasicText(name, style = t.type.small.copy(color = t.c.text, fontWeight = FontWeight(600)),
                modifier = Modifier.padding(top = 2.dp).onSizeChanged { nameWidth = it.width }.graphicsLayer { translationX = x })
        }
    }
}

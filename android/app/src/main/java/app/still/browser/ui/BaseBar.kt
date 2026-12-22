package app.still.browser.ui

import app.still.kit.*
import app.still.kit.clickable as stillClickable
import app.still.browser.R
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.TextFieldValue
import app.still.browser.StillApp
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/**
 * The Base layout's bar (Base pack, still-ecosystem PACK-FORMAT.md, Layouts): the layout
 * people know from Chrome on Android, in Still's look. Still's mark (or the pack's logo), the
 * address as a pill (a tap types in place), then the buttons the layout puts beside it
 * (contracts/layouts.json, base, bar.buttons): the count of open pages in a rounded square,
 * the menu, and any of new slot, back, forward, reload and bookmarks. The count opens a strip
 * of the pages by the bar, Still's own slot row. At the top or the bottom ([bottom]).
 */
@Composable
internal fun BaseBar(
    address: String?,
    count: Int,
    tabsOpen: Boolean,
    onAddress: () -> Unit,
    onCount: () -> Unit,
    /** Typing in the address, in place (as other browsers do). */
    editing: Boolean = false,
    field: TextFieldValue = TextFieldValue(),
    onField: (TextFieldValue) -> Unit = {},
    onGo: () -> Unit = {},
    onStopEditing: () -> Unit = {},
    buttons: List<String> = PhoneLayout.Base.buttons,
    bottom: Boolean = false,
    canBack: Boolean = false,
    canForward: Boolean = false,
    onButton: (String) -> Unit = { if (it == "tabs") onCount() },
    modifier: Modifier = Modifier,
    tabs: @Composable () -> Unit,
) {
    val t = LocalStill.current
    val m = t.motion
    val strip: @Composable () -> Unit = {
        AnimatedVisibility(
            tabsOpen,
            enter = expandVertically(tween(m.sheetEnterMs, easing = m.easeDrawer), expandFrom = if (bottom) Alignment.Bottom else Alignment.Top) + fadeIn(tween(m.sheetEnterMs)),
            exit = shrinkVertically(tween(m.sheetExitMs, easing = m.easeOut), shrinkTowards = if (bottom) Alignment.Bottom else Alignment.Top) + fadeOut(tween(m.sheetExitMs)),
        ) {
            Box(Modifier.fillMaxWidth().padding(start = 5.dp, end = 5.dp, top = if (bottom) 8.dp else 0.dp, bottom = if (bottom) 0.dp else 8.dp)) { tabs() }
        }
    }
    Column(modifier.fillMaxWidth().background(t.canvas)) {
        if (bottom) strip()
        Row(Modifier.fillMaxWidth().height(56.dp).padding(start = 12.dp, end = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            StillLogo(22)
            Spacer(Modifier.width(12.dp))
            val shape = RoundedCornerShape(20.dp)
            if (editing) {
                val focus = remember { FocusRequester() }
                LaunchedEffect(Unit) { focus.requestFocus() }
                Box(
                    Modifier.weight(1f).height(40.dp).clip(shape).background(t.c.text.copy(alpha = 0.1f)).padding(horizontal = 16.dp),
                    contentAlignment = Alignment.CenterStart,
                ) {
                    if (field.text.isEmpty()) BasicText(stringResource(R.string.search_hint), maxLines = 1, style = t.type.body.copy(color = t.c.muted))
                    BasicTextField(
                        field, onField, singleLine = true,
                        textStyle = t.type.body.copy(color = t.c.text), cursorBrush = SolidColor(t.c.text),
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Go),
                        keyboardActions = KeyboardActions(onGo = { onGo() }),
                        modifier = Modifier.fillMaxWidth().focusRequester(focus),
                    )
                }
                Spacer(Modifier.width(6.dp))
                RoundButton(StillGlyph.Close, stringResource(R.string.cancel), onStopEditing, size = 40.dp)
                Spacer(Modifier.width(6.dp))
                return@Row
            }
            Box(
                Modifier.weight(1f).height(40.dp)
                    .pressRow(shape, fill = t.c.text.copy(alpha = 0.07f), onClick = onAddress)
                    .padding(horizontal = 16.dp),
                contentAlignment = Alignment.CenterStart,
            ) {
                // The address is Still's: no pack's font on it.
                Trusted {
                    BasicText(
                        address ?: stringResource(R.string.search_hint),
                        maxLines = 1, overflow = TextOverflow.Ellipsis,
                        style = LocalStill.current.type.body.copy(color = if (address != null) t.c.text else t.c.muted),
                    )
                }
            }
            Spacer(Modifier.width(4.dp))
            for (button in buttons) when (button) {
                "tabs" -> TabCount(count, tabsOpen) { onButton("tabs") }
                "menu" -> BaseButton(StillGlyph.More, stringResource(R.string.base_menu), turn = 90f) { onButton("menu") }
                "newTab" -> BaseButton(StillGlyph.NewTab, stringResource(R.string.menu_new_slot_plain)) { onButton("newTab") }
                "back" -> BaseButton(StillGlyph.Back, stringResource(R.string.back), enabled = canBack) { onButton("back") }
                "forward" -> BaseButton(StillGlyph.Forward, stringResource(R.string.forward), enabled = canForward) { onButton("forward") }
                "reload" -> BaseButton(StillGlyph.Reload, stringResource(R.string.reload)) { onButton("reload") }
                "bookmarks" -> BaseButton(StillGlyph.Star, stringResource(R.string.bookmarks)) { onButton("bookmarks") }
            }
        }
        if (!bottom) strip()
    }
}

/** The count: a rounded square, as other browsers draw it, lit while the strip is open. */
@Composable
private fun TabCount(count: Int, open: Boolean, onClick: () -> Unit) {
    val t = LocalStill.current
    val label = pluralStringResource(R.plurals.base_pages, count, count)
    Box(
        Modifier.size(44.dp).clip(RoundedCornerShape(12.dp))
            .stillClickable(remember { MutableInteractionSource() }, StillRipple, role = Role.Button, onClick = onClick)
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        Box(
            Modifier.size(24.dp).clip(RoundedCornerShape(7.dp))
                .background(if (open) t.c.text else Color.Transparent)
                .border(1.8.dp, t.c.text, RoundedCornerShape(7.dp)),
            contentAlignment = Alignment.Center,
        ) {
            BasicText(count.toString(), style = t.type.small.copy(color = if (open) t.canvas else t.c.text, fontSize = 12.sp, fontWeight = FontWeight(650)))
        }
    }
}

/** One of Base's buttons: a glyph in a round touch target, no fill (Chrome's bar has none). */
@Composable
private fun BaseButton(glyph: StillGlyph, label: String, enabled: Boolean = true, turn: Float = 0f, onClick: () -> Unit) {
    val t = LocalStill.current
    Box(
        Modifier.size(44.dp).clip(androidx.compose.foundation.shape.CircleShape)
            .stillClickable(remember { MutableInteractionSource() }, StillRipple, enabled = enabled, role = Role.Button, onClick = onClick)
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        GlyphIcon(glyph, t.c.text.copy(alpha = if (enabled) 1f else 0.35f), 20.dp, Modifier.graphicsLayer { rotationZ = turn })
    }
}

/**
 * Under the Base bar while typing: what Go does and the pages that match, nearest the bar;
 * before anything is typed, the page's own actions and the way to Bookmarks, History and
 * Settings (Base has no bottom bar to pull them from).
 */
@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
internal fun BaseEditPanel(
    app: StillApp,
    query: String,
    typed: Boolean,
    page: Boolean,
    onOpen: (String) -> Unit,
    onSearch: (String) -> Unit,
    onFind: ((String) -> Unit)?,
    onShare: () -> Unit,
    onCopy: () -> Unit,
    onTab: (Int) -> Unit,
) {
    val t = LocalStill.current
    Column(Modifier.fillMaxSize().background(t.canvas).imePadding()) {
        if (typed && query.isNotBlank()) {
            Box(Modifier.padding(horizontal = 12.dp)) { Suggestions(app, query, onOpen, onSearch, onFind) }
            return@Column
        }
        // Every chip in sight, wrapping to a second line when the words are long (German).
        androidx.compose.foundation.layout.FlowRow(
            Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (page) {
                BaseChip(StillGlyph.Share, stringResource(R.string.share), onShare)
                BaseChip(StillGlyph.Copy, stringResource(R.string.copy_address), onCopy)
            }
            BaseChip(StillGlyph.Star, stringResource(R.string.bookmarks)) { onTab(0) }
            BaseChip(StillGlyph.History, stringResource(R.string.history)) { onTab(1) }
            BaseChip(StillGlyph.Settings, stringResource(R.string.settings)) { onTab(2) }
        }
    }
}

@Composable
private fun BaseChip(glyph: StillGlyph, label: String, onClick: () -> Unit) {
    val t = LocalStill.current
    Row(
        Modifier.heightIn(min = 40.dp).semantics(mergeDescendants = true) { role = Role.Button }
            .pressRow(RoundedCornerShape(20.dp), fill = t.c.text.copy(alpha = 0.07f), onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 9.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        GlyphIcon(glyph, t.c.text, 18.dp)
        Spacer(Modifier.width(8.dp))
        BasicText(label, maxLines = 1, style = t.type.body.copy(color = t.c.text))
    }
}

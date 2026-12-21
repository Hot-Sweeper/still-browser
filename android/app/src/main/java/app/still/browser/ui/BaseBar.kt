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
 * people know from other browsers, in Still's look. Still's mark (or the pack's logo), the
 * address as a pill (a tap goes to the address sheet, or Still Search on an open place), and
 * the count of open pages in a rounded square; the count opens a strip of the pages under the
 * bar, Still's own slot row. No bottom bar in this layout.
 */
@Composable
internal fun BaseBar(
    address: String?,
    count: Int,
    tabsOpen: Boolean,
    onAddress: () -> Unit,
    onCount: () -> Unit,
    /** Typing in the address, in place at the top (as other browsers do). */
    editing: Boolean = false,
    field: TextFieldValue = TextFieldValue(),
    onField: (TextFieldValue) -> Unit = {},
    onGo: () -> Unit = {},
    onStopEditing: () -> Unit = {},
    tabs: @Composable () -> Unit,
) {
    val t = LocalStill.current
    val m = t.motion
    Column(Modifier.fillMaxWidth().background(t.canvas)) {
        Row(Modifier.fillMaxWidth().height(56.dp).padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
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
                return@Row
            }
            Box(
                Modifier.weight(1f).height(40.dp)
                    .pressRow(shape, fill = t.c.text.copy(alpha = 0.07f), onClick = onAddress)
                    .padding(horizontal = 16.dp),
                contentAlignment = Alignment.CenterStart,
            ) {
                BasicText(
                    address ?: stringResource(R.string.search_hint),
                    maxLines = 1, overflow = TextOverflow.Ellipsis,
                    style = t.type.body.copy(color = if (address != null) t.c.text else t.c.muted),
                )
            }
            Spacer(Modifier.width(10.dp))
            // The count: a rounded square, as other browsers draw it, lit while the strip is open.
            val label = pluralStringResource(R.plurals.base_pages, count, count)
            Box(
                Modifier.size(40.dp).clip(RoundedCornerShape(12.dp))
                    .stillClickable(remember { MutableInteractionSource() }, StillRipple, role = Role.Button, onClick = onCount)
                    .semantics { contentDescription = label },
                contentAlignment = Alignment.Center,
            ) {
                Box(
                    Modifier.size(24.dp).clip(RoundedCornerShape(7.dp))
                        .background(if (tabsOpen) t.c.text else Color.Transparent)
                        .border(1.8.dp, t.c.text, RoundedCornerShape(7.dp)),
                    contentAlignment = Alignment.Center,
                ) {
                    BasicText(count.toString(), style = t.type.small.copy(color = if (tabsOpen) t.canvas else t.c.text, fontSize = 12.sp, fontWeight = FontWeight(650)))
                }
            }
        }
        AnimatedVisibility(
            tabsOpen,
            enter = expandVertically(tween(m.sheetEnterMs, easing = m.easeDrawer)) + fadeIn(tween(m.sheetEnterMs)),
            exit = shrinkVertically(tween(m.sheetExitMs, easing = m.easeOut)) + fadeOut(tween(m.sheetExitMs)),
        ) {
            Box(Modifier.fillMaxWidth().padding(start = 5.dp, end = 5.dp, bottom = 8.dp)) { tabs() }
        }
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

package app.still.browser.ui

import androidx.compose.foundation.verticalScroll
import android.content.Intent
import android.text.format.DateUtils
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.still.browser.BuildConfig
import app.still.browser.R
import app.still.browser.StillApp
import app.still.browser.data.Visit
import app.still.browser.web.Slot
import kotlinx.coroutines.launch

/** What the address field turns into a page: an address, or a search. */
fun addressFor(text: String): String {
    val t = text.trim()
    if (t.isEmpty()) return "about:blank"
    if (Regex("^[a-zA-Z][a-zA-Z0-9+.-]*://").containsMatchIn(t) || t.startsWith("about:")) return t
    if (!t.contains(' ') && (t.contains('.') || t.startsWith("localhost")) && !t.endsWith('.')) return "https://$t"
    return "https://duckduckgo.com/?q=" + java.net.URLEncoder.encode(t, "UTF-8")
}

/**
 * The sheet that rises from the bar: the address field with the slot's
 * actions, and under it Bookmarks, History and Settings. Typing turns the
 * list into suggestions from bookmarks and history (both from every device).
 */
@Composable
fun AddressSheet(
    app: StillApp,
    slot: Slot,
    startTab: Int,
    onGo: (String) -> Unit,
    onOpen: (String) -> Unit,
    onClose: () -> Unit,
    onPair: () -> Unit,
    /** Find the words on the page instead of going anywhere. */
    onFind: ((String) -> Unit)? = null,
    /** A bookmark was just added for this url (the caller offers Undo). */
    onBookmarked: ((String) -> Unit)? = null,
    /** The sheet has settled, so the keyboard may come up without shaking it. */
    focusReady: Boolean = true,
) {
    val t = LocalStill.current
    val context = LocalContext.current
    val store = app.store
    store.version // redraw on changes
    var field by remember { mutableStateOf(TextFieldValue(if (slot.empty) "" else slot.url, TextRange(0, if (slot.empty) 0 else slot.url.length))) }
    var tab by rememberSaveable { mutableIntStateOf(startTab) }
    val focus = remember { FocusRequester() }
    LaunchedEffect(focusReady) { if (focusReady && startTab == 0 && slot.empty) focus.requestFocus() }
    val typing = field.text.isNotBlank() && field.text != slot.url

    Column(Modifier.fillMaxSize().padding(horizontal = 14.dp)) {
        // Grab handle
        Box(Modifier.fillMaxWidth().padding(top = 8.dp, bottom = 12.dp), contentAlignment = Alignment.Center) {
            Box(Modifier.width(36.dp).height(4.dp).clip(RoundedCornerShape(2.dp)).background(t.c.text.copy(alpha = 0.18f)))
        }
        if (!slot.empty) {
            Row(Modifier.fillMaxWidth().padding(bottom = 12.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                RoundButton(Glyph.Back, stringResource(R.string.back), { slot.session?.goBack(); onClose() }, enabled = slot.canGoBack)
                RoundButton(Glyph.Forward, stringResource(R.string.forward), { slot.session?.goForward(); onClose() }, enabled = slot.canGoForward)
                if (slot.loading) RoundButton(Glyph.Stop, stringResource(R.string.stop), { slot.session?.stop() })
                else RoundButton(Glyph.Reload, stringResource(R.string.reload), { slot.session?.reload(); onClose() })
                val mark = store.bookmarkFor(slot.url)
                RoundButton(
                    if (mark != null) Glyph.StarFilled else Glyph.Star,
                    stringResource(if (mark != null) R.string.bookmarked else R.string.bookmark),
                    {
                        if (mark != null) store.removeBookmark(mark.guid)
                        else { store.addBookmark(slot.url, slot.title); onBookmarked?.invoke(slot.url) }
                    },
                )
                RoundButton(Glyph.Share, stringResource(R.string.share), {
                    context.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, slot.url), null))
                })
                RoundButton(Glyph.Close, stringResource(R.string.close_slot), { app.slots.clear(slot.index); onClose() })
            }
        }

        // The field: a 48 dp pill; its clear button sits concentric with the end.
        Row(
            Modifier
                .fillMaxWidth()
                .height(48.dp)
                .clip(RoundedCornerShape(24.dp))
                .background(t.c.text.copy(alpha = 0.06f))
                .border(1.dp, t.c.text.copy(alpha = 0.1f), RoundedCornerShape(24.dp))
                .padding(start = 16.dp, end = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            GlyphIcon(Glyph.Search, t.c.muted, 18.dp)
            Spacer(Modifier.width(10.dp))
            Box(Modifier.weight(1f)) {
                if (field.text.isEmpty()) BasicText(stringResource(R.string.search_hint), style = Type.body.copy(color = t.c.muted), maxLines = 1)
                BasicTextField(
                    value = field,
                    onValueChange = { field = it },
                    singleLine = true,
                    textStyle = Type.body.copy(color = t.c.text),
                    cursorBrush = SolidColor(t.c.text),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Go, autoCorrectEnabled = false),
                    keyboardActions = KeyboardActions(onGo = { if (field.text.isNotBlank()) onGo(addressFor(field.text)) }),
                    modifier = Modifier.fillMaxWidth().focusRequester(focus),
                )
            }
            if (field.text.isNotEmpty()) RoundButton(Glyph.Clear, stringResource(R.string.cancel), { field = TextFieldValue(""); focus.requestFocus() }, size = 36.dp, fill = androidx.compose.ui.graphics.Color.Transparent, tint = t.c.muted)
        }
        Spacer(Modifier.height(12.dp))

        // The lists run to the bottom of the sheet.
        if (typing) {
            Box(Modifier.weight(1f).fillMaxWidth()) { Suggestions(app, field.text, onOpen, onFind.takeIf { !slot.empty }) }
        } else {
            Segmented(
                listOf(stringResource(R.string.bookmarks), stringResource(R.string.history), stringResource(R.string.settings)),
                tab, { tab = it }, Modifier.fillMaxWidth(),
            )
            Spacer(Modifier.height(10.dp))
            Box(Modifier.weight(1f).fillMaxWidth()) {
                when (tab) {
                    0 -> BookmarkList(app, onOpen)
                    1 -> HistoryList(app, onOpen)
                    else -> SettingsList(app, onPair)
                }
            }
        }
    }
}

@Composable
private fun Row42(title: String, detail: String, device: String? = null, deviceKind: String? = null, onClick: () -> Unit) {
    val t = LocalStill.current
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 52.dp)
            .clip(RoundedCornerShape(16.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 7.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        SiteIcon(runCatching { android.net.Uri.parse(detail).host ?: "" }.getOrDefault("").removePrefix("www."), detail, t.c.muted, 28)
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            BasicText(title, style = Type.body.copy(color = t.c.text), maxLines = 1, overflow = TextOverflow.Ellipsis)
            BasicText(detail.removePrefix("https://").removePrefix("www."), style = Type.small.copy(color = t.c.muted), maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        if (device != null) {
            Spacer(Modifier.width(8.dp))
            Box(Modifier.semanticsDescription(stringResource(R.string.opened_on, device))) {
                GlyphIcon(if (deviceKind == "phone") Glyph.Phone else Glyph.Desktop, t.c.muted, 16.dp)
            }
        }
    }
}

private fun Modifier.semanticsDescription(text: String) = this.semantics { contentDescription = text }

@Composable
private fun Empty(text: String) {
    val t = LocalStill.current
    Box(Modifier.fillMaxWidth().padding(vertical = 28.dp), contentAlignment = Alignment.Center) {
        BasicText(text, style = Type.small.copy(color = t.c.muted))
    }
}

@Composable
private fun Suggestions(app: StillApp, query: String, onOpen: (String) -> Unit, onFind: ((String) -> Unit)?) {
    val q = query.trim().lowercase()
    val bookmarks = app.store.bookmarks.values.filter { it.url != null && (it.title.lowercase().contains(q) || it.url.lowercase().contains(q)) }.take(4)
    val history = app.store.history.asReversed().asSequence()
        .filter { (it.title.lowercase().contains(q) || it.url.lowercase().contains(q)) && bookmarks.none { b -> b.url == it.url } }
        .distinctBy { it.url }.take(8).toList()
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 8.dp)) {
        if (onFind != null) item(key = "find") { FindRow(query.trim()) { onFind(query.trim()) } }
        items(bookmarks, key = { "b" + it.guid }) { Row42(it.title.ifBlank { it.url!! }, it.url!!) { onOpen(it.url) } }
        items(history, key = { "h" + it.url }) { Row42(it.title.ifBlank { it.url }, it.url, it.device, it.deviceKind) { onOpen(it.url) } }
    }
}

/** The first suggestion while typing on a page: look for the words on it. */
@Composable
private fun FindRow(query: String, onClick: () -> Unit) {
    val t = LocalStill.current
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 52.dp)
            .clip(RoundedCornerShape(16.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 7.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(28.dp).clip(RoundedCornerShape(8.dp)).background(t.c.text.copy(alpha = 0.07f)), contentAlignment = Alignment.Center) {
            GlyphIcon(Glyph.Search, t.c.text, 16.dp)
        }
        Spacer(Modifier.width(12.dp))
        BasicText(stringResource(R.string.find_on_page, query), style = Type.body.copy(color = t.c.text), maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
private fun BookmarkList(app: StillApp, onOpen: (String) -> Unit) {
    val marks = app.store.bookmarks.values.filter { it.kind == "bookmark" && it.url != null }.sortedByDescending { it.added }
    if (marks.isEmpty()) return Empty(stringResource(R.string.no_bookmarks))
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 8.dp)) {
        items(marks, key = { it.guid }) { Row42(it.title.ifBlank { it.url!! }, it.url!!) { onOpen(it.url) } }
    }
}

@Composable
private fun HistoryList(app: StillApp, onOpen: (String) -> Unit) {
    val visits: List<Visit> = app.store.history.asReversed().distinctBy { it.url }.take(300)
    if (visits.isEmpty()) return Empty(stringResource(R.string.no_history))
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 8.dp)) {
        items(visits, key = { it.url + it.at }) { Row42(it.title.ifBlank { it.url }, it.url, it.device, it.deviceKind) { onOpen(it.url) } }
    }
}

@Composable
private fun SettingsList(app: StillApp, onPair: () -> Unit) {
    val t = LocalStill.current
    val store = app.store
    val scope = rememberCoroutineScope()
    Column(Modifier.fillMaxSize().verticalScroll(androidx.compose.foundation.rememberScrollState()).padding(bottom = 12.dp)) {
        SectionTitle(stringResource(R.string.theme))
        val themes = listOf("system", "light", "dark", "oled")
        Segmented(
            listOf(stringResource(R.string.theme_system), stringResource(R.string.theme_light), stringResource(R.string.theme_dark), stringResource(R.string.theme_oled)),
            themes.indexOf(store.theme).coerceAtLeast(0), { store.theme = themes[it]; store.changed() }, Modifier.fillMaxWidth(),
        )
        Spacer(Modifier.height(20.dp))
        SectionTitle(stringResource(R.string.computer))
        val group = Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(t.c.text.copy(alpha = 0.05f))
        val pairing = store.pairing
        Column(group) {
            if (pairing == null) {
                SettingsRow(Glyph.Desktop, stringResource(R.string.pair_computer), null, onClick = onPair)
            } else {
                val synced = when {
                    app.sync.syncing -> stringResource(R.string.syncing)
                    app.sync.problem != null -> if (app.sync.problem == "unreachable") stringResource(R.string.unreachable) else app.sync.problem!!
                    store.lastSync == 0L -> stringResource(R.string.synced_never)
                    System.currentTimeMillis() - store.lastSync < 45000 -> stringResource(R.string.synced_just_now)
                    else -> stringResource(R.string.synced_at, DateUtils.getRelativeTimeSpanString(store.lastSync).toString().replaceFirstChar { it.lowercase() })
                }
                SettingsRow(Glyph.Desktop, pairing.desktopName, synced, shimmer = app.sync.syncing) {
                    PillButton(stringResource(R.string.sync_now), { scope.launch { app.sync.sync() } }, height = 34.dp, enabled = !app.sync.syncing)
                }
                Hairline()
                SettingsRow(Glyph.Key, stringResource(R.string.passwords), stringResource(R.string.passwords_count, store.logins.size))
                Hairline()
                SettingsRow(Glyph.Close, stringResource(R.string.unpair), null, onClick = { scope.launch { app.sync.unpair() } })
            }
        }
        // This app, kept current from the computer.
        Spacer(Modifier.height(20.dp))
        SectionTitle(stringResource(R.string.app_version))
        val updater = app.updater
        val release = updater.available
        Column(group) {
            if (release == null) {
                SettingsRow(Glyph.Check, stringResource(R.string.up_to_date, BuildConfig.VERSION_NAME), null)
            } else {
                val progress = updater.progress
                val detail = when {
                    progress != null && progress >= 1f -> stringResource(R.string.update_installing)
                    progress != null -> stringResource(R.string.update_downloading, (progress * 100).toInt())
                    updater.problem == "allow" -> stringResource(R.string.update_allow)
                    updater.ready == release && updater.problem == null -> stringResource(R.string.update_waiting, release.versionName)
                    updater.problem != null -> stringResource(R.string.update_failed, if (updater.problem == "unreachable") stringResource(R.string.unreachable) else updater.problem!!)
                    else -> stringResource(R.string.update_detail, release.versionName, android.text.format.Formatter.formatShortFileSize(LocalContext.current, release.size))
                }
                SettingsRow(Glyph.Download, stringResource(R.string.update_ready), detail, shimmer = progress != null) {
                    PillButton(stringResource(R.string.update_button), { scope.launch { updater.install() } }, height = 34.dp, enabled = progress == null)
                }
                if (progress != null) {
                    Box(Modifier.padding(start = 52.dp, end = 14.dp, bottom = 10.dp).fillMaxWidth().height(3.dp).clip(RoundedCornerShape(2.dp)).background(t.c.text.copy(alpha = 0.08f))) {
                        Box(Modifier.fillMaxWidth(progress.coerceIn(0.02f, 1f)).height(3.dp).clip(RoundedCornerShape(2.dp)).background(t.c.text.copy(alpha = 0.55f)))
                    }
                }
            }
        }
    }
}

@Composable
fun SectionTitle(text: String) {
    val t = LocalStill.current
    BasicText(text, style = Type.section.copy(color = t.c.muted), modifier = Modifier.padding(start = 6.dp, bottom = 8.dp))
}

@Composable
private fun Hairline() {
    val t = LocalStill.current
    Box(Modifier.fillMaxWidth().padding(start = 52.dp).height(1.dp).background(t.c.text.copy(alpha = 0.07f)))
}

@Composable
private fun SettingsRow(glyph: Glyph, title: String, detail: String?, shimmer: Boolean = false, onClick: (() -> Unit)? = null, trailing: (@Composable () -> Unit)? = null) {
    val t = LocalStill.current
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 56.dp)
            .then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier)
            .padding(horizontal = 14.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(24.dp), contentAlignment = Alignment.Center) { GlyphIcon(glyph, t.c.muted, 20.dp) }
        Spacer(Modifier.width(14.dp))
        Column(Modifier.weight(1f)) {
            BasicText(title, style = Type.body.copy(color = t.c.text, fontWeight = androidx.compose.ui.text.font.FontWeight(560)))
            if (detail != null) {
                if (shimmer) ShimmerText(detail, Type.small.copy(color = t.c.muted))
                else BasicText(detail, style = Type.small.copy(color = t.c.muted))
            }
        }
        if (trailing != null) trailing()
        else if (onClick != null) GlyphIcon(Glyph.Chevron, t.c.muted, 16.dp)
    }
}

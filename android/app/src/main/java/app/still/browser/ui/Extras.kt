package app.still.browser.ui

import app.still.kit.*

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import app.still.browser.R
import app.still.browser.StillApp
import app.still.browser.web.Downloads
import app.still.browser.web.Protection
import app.still.browser.web.Slot
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.mozilla.geckoview.GeckoResult
import org.mozilla.geckoview.GeckoSession
import org.mozilla.geckoview.GeckoSessionSettings
import org.mozilla.geckoview.GeckoView

private fun hostOf(url: String) = runCatching { android.net.Uri.parse(url).host ?: "" }.getOrDefault("").removePrefix("www.")

/**
 * A card over the page with a plain 32% dim, as desktop's Peek: it rises
 * 18 dp from 96.5% over 320 ms and leaves 8 dp down to 98% in 160 ms.
 * [closing] plays the exit, then calls [onGone].
 */
@Composable
private fun Floating(
    closing: Boolean,
    onDismiss: () -> Unit,
    onGone: () -> Unit,
    drag: Boolean = true,
    content: @Composable BoxScope.(enter: Float, card: Modifier) -> Unit,
) {
    val enter = remember { Animatable(0f) }
    LaunchedEffect(closing) {
        if (!closing) enter.animateTo(1f, tween(StillTokens.peekEnterMs, easing = StillTokens.ease))
        else { enter.animateTo(0f, tween(StillTokens.peekExitMs, easing = androidx.compose.animation.core.FastOutLinearInEasing)); onGone() }
    }
    // The shared sheet: down by hand from anywhere on the card (not on a
    // card that holds a web page), or with the back swipe; past 35 % of its
    // height or at 900 dp/s it goes, short of that it springs back on DROP.
    val scope = rememberCoroutineScope()
    val density = androidx.compose.ui.platform.LocalDensity.current
    val down = remember { Animatable(0f) }
    var height by remember { mutableIntStateOf(1) }
    fun settle(velocity: Float) {
        val flick = with(density) { StillTokens.sheetCloseVelocity.dp.toPx() }
        if (down.value > StillTokens.sheetCloseFraction * height || velocity > flick) onDismiss()
        else scope.launch { down.animateTo(0f, StillTokens.dropSpring.spec(), initialVelocity = velocity) }
    }
    val dragState = rememberDraggableState { dy -> scope.launch { down.snapTo((down.value + dy).coerceAtLeast(0f)) } }
    BackFollow(
        enabled = !closing,
        onProgress = { down.snapTo(it * BACK_SHEET_TRAVEL * height) },
        onCancel = { scope.launch { down.animateTo(0f, StillTokens.dropSpring.spec()) } },
        onBack = onDismiss,
    )
    val card = Modifier
        .onSizeChanged { height = it.height.coerceAtLeast(1) }
        .graphicsLayer { translationY = down.value }
        .then(if (drag) Modifier.draggable(dragState, Orientation.Vertical, onDragStopped = { v -> settle(v) }) else Modifier)
    Box(Modifier.fillMaxSize()) {
        Box(
            Modifier.fillMaxSize().graphicsLayer { alpha = enter.value * (1f - (down.value / height).coerceIn(0f, 1f)) }
                .background(Color.Black.copy(alpha = 0.32f))
                .clickable(remember { MutableInteractionSource() }, null, onClick = onDismiss)
        )
        content(enter.value, card)
    }
}

private fun Modifier.rising(enter: Float, closing: Boolean) = graphicsLayer {
    alpha = enter
    if (closing) {
        translationY = 8.dp.toPx() * (1f - enter)
        val s = 0.98f + 0.02f * enter
        scaleX = s; scaleY = s
    } else {
        translationY = 18.dp.toPx() * (1f - enter)
        val s = 0.965f + 0.035f * enter
        scaleX = s; scaleY = s
    }
}

/** What a long press offers for a link, an image or a video. */
@Composable
fun PressMenu(
    element: GeckoSession.ContentDelegate.ContextElement,
    onPeek: (String) -> Unit, onNewSlot: (String) -> Unit, onSave: (String) -> Unit, onNotice: (String) -> Unit, onClose: () -> Unit,
) {
    val t = LocalStill.current
    val context = androidx.compose.ui.platform.LocalContext.current
    var closing by remember { mutableStateOf(false) }
    val link = element.linkUri?.takeIf { it.isNotBlank() && !it.startsWith("javascript:") }
    val media = element.srcUri?.takeIf { it.isNotBlank() }
    val copiedText = stringResource(R.string.copied)
    fun copy(text: String) {
        val clipboard = context.getSystemService(android.content.ClipboardManager::class.java)
        clipboard.setPrimaryClip(android.content.ClipData.newPlainText(text, text))
        // Android 13 and later shows its own confirmation.
        if (android.os.Build.VERSION.SDK_INT < 33) onNotice(copiedText)
    }
    fun share(text: String) {
        val send = android.content.Intent(android.content.Intent.ACTION_SEND).setType("text/plain").putExtra(android.content.Intent.EXTRA_TEXT, text)
        context.startActivity(android.content.Intent.createChooser(send, null))
    }
    fun then(block: () -> Unit): () -> Unit = { block(); closing = true }

    val rows = buildList<Triple<StillGlyph, Int, () -> Unit>> {
        if (link != null) {
            // Peek at links (contracts/settings.json peek_links): yours, a pack's, or Still's.
            val web = link.startsWith("http://") || link.startsWith("https://")
            if (web && app.still.browser.StillApp.instance.store.peekLinks) add(Triple(StillGlyph.Eye, R.string.menu_peek, then { onPeek(link) }))
            add(Triple(StillGlyph.NewTab, R.string.menu_new_slot, then { onNewSlot(link) }))
            add(Triple(StillGlyph.Copy, R.string.menu_copy_link, then { copy(link) }))
            add(Triple(StillGlyph.Share, R.string.menu_share_link, then { share(link) }))
        }
        if (media != null && element.type == GeckoSession.ContentDelegate.ContextElement.TYPE_IMAGE) {
            add(Triple(StillGlyph.Download, R.string.menu_save_image, then { onSave(media) }))
            add(Triple(StillGlyph.Image, R.string.menu_open_image, then { onNewSlot(media) }))
            add(Triple(StillGlyph.Copy, R.string.menu_copy_image, then { copy(media) }))
        } else if (media != null && !media.startsWith("blob:")) {
            add(Triple(StillGlyph.Download, R.string.menu_save_media, then { onSave(media) }))
            add(Triple(StillGlyph.Copy, R.string.menu_copy_link, then { copy(media) }))
        }
    }
    if (rows.isEmpty()) { LaunchedEffect(Unit) { onClose() }; return }
    val title = (element.linkText ?: element.title ?: element.altText)?.trim()?.takeIf { it.isNotBlank() }
    val address = link ?: media.orEmpty()

    Floating(closing, onDismiss = { closing = true }, onGone = onClose) { enter, card ->
        Column(
            Modifier
                .align(Alignment.BottomCenter)
                .navigationBarsPadding()
                .padding(10.dp)
                .rising(enter, closing)
                .then(card)
                .fillMaxWidth()
                .clip(RoundedCornerShape(28.dp))
                .background(t.c.pillStrong)
                .border(1.dp, t.c.line, RoundedCornerShape(28.dp))
                .clickable(remember { MutableInteractionSource() }, null) {}
                .padding(8.dp),
        ) {
            SheetHandle()
            Row(Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                SiteIcon(hostOf(address), address, t.c.muted, 28)
                Spacer(Modifier.width(12.dp))
                Column(Modifier.weight(1f)) {
                    if (title != null) BasicText(title, style = Type.body.copy(color = t.c.text), maxLines = 1, overflow = TextOverflow.Ellipsis)
                    BasicText(address.removePrefix("https://").removePrefix("www."), style = Type.small.copy(color = t.c.muted), maxLines = 2, overflow = TextOverflow.Ellipsis)
                }
            }
            Box(Modifier.fillMaxWidth().padding(horizontal = 10.dp).height(1.dp).background(t.c.line))
            Spacer(Modifier.height(4.dp))
            rows.forEach { (glyph, label, action) ->
                Row(
                    Modifier.fillMaxWidth().height(52.dp).pressRow(RoundedCornerShape(20.dp), onClick = action).padding(horizontal = 14.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    GlyphIcon(glyph, t.c.text, 20.dp)
                    Spacer(Modifier.width(14.dp))
                    BasicText(stringResource(label), style = Type.body.copy(color = t.c.text))
                }
            }
        }
    }
}

/**
 * Peek: a page in a card over the current slot, taking none of the five.
 * Its bar holds the site, "Open in slot" and close; pull the bar down to put
 * it away. Open in slot loads it in a free slot, then the card grows 3.5%
 * and fades as the slot shows the same page.
 */
@Composable
fun Peek(app: StillApp, url: String, onOpen: (String) -> Unit, onClose: () -> Unit) {
    val t = LocalStill.current
    val scope = rememberCoroutineScope()
    var closing by remember { mutableStateOf(false) }
    var title by remember { mutableStateOf("") }
    var at by remember { mutableStateOf(url) }
    var progress by remember { mutableStateOf(0f) }
    val handOver = remember { Animatable(0f) }
    val pull = remember { Animatable(0f) }
    val session = remember {
        GeckoSession(GeckoSessionSettings.Builder().usePrivateMode(false).build()).apply {
            navigationDelegate = object : GeckoSession.NavigationDelegate {
                override fun onLocationChange(session: GeckoSession, url: String?, perms: MutableList<GeckoSession.PermissionDelegate.ContentPermission>, hasUserGesture: Boolean) {
                    if (url != null && url != "about:blank") at = url
                }
                // A link that wants a new window stays in the card.
                override fun onNewSession(session: GeckoSession, uri: String): GeckoResult<GeckoSession>? {
                    if (uri.startsWith("http://") || uri.startsWith("https://")) session.load(GeckoSession.Loader().uri(uri).referrer(session))
                    return null
                }
            }
            contentDelegate = object : GeckoSession.ContentDelegate {
                override fun onTitleChange(session: GeckoSession, newTitle: String?) { title = newTitle.orEmpty() }
                override fun onCloseRequest(session: GeckoSession) { closing = true }
                override fun onExternalResponse(session: GeckoSession, response: org.mozilla.geckoview.WebResponse) { app.downloads.save(response) }
            }
            progressDelegate = object : GeckoSession.ProgressDelegate {
                override fun onProgressChange(session: GeckoSession, value: Int) { progress = value / 100f }
            }
            permissionDelegate = app.slots.permissions
            promptDelegate = app.slots.prompts
            open(app.runtime)
            // The page's link, with that page's rights and no more.
            val page = app.slots.currentSlot.session?.takeIf { it.isOpen }
            load(GeckoSession.Loader().uri(url).apply { if (page != null) referrer(page) else flags(GeckoSession.LOAD_FLAGS_EXTERNAL) })
        }
    }
    DisposableEffect(Unit) { onDispose { runCatching { session.close() } } }

    Floating(closing, onDismiss = { closing = true }, onGone = onClose, drag = false) { enter, card ->
        val pullDrag = rememberDraggableState { dy -> scope.launch { pull.snapTo((pull.value + dy).coerceAtLeast(0f)) } }
        Column(
            Modifier
                .statusBarsPadding()
                .navigationBarsPadding()
                .padding(start = 10.dp, end = 10.dp, top = 18.dp, bottom = 10.dp)
                .rising(enter, closing)
                .then(card)
                .graphicsLayer {
                    translationY += pull.value
                    val h = handOver.value
                    val s = 1f + 0.035f * h
                    scaleX *= s; scaleY *= s
                    alpha *= 1f - h
                }
                .fillMaxSize()
                .clip(RoundedCornerShape(24.dp))
                .background(t.c.pillStrong)
                .border(1.dp, t.c.line, RoundedCornerShape(24.dp)),
        ) {
            Row(
                Modifier.fillMaxWidth().height(60.dp)
                    .draggable(pullDrag, Orientation.Vertical, onDragStopped = { v ->
                        if (pull.value > 120f || v > 1200f) closing = true
                        else pull.animateTo(0f, StillTokens.dropSpring.spec())
                    })
                    .padding(start = 14.dp, end = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                SiteIcon(hostOf(at), at, t.c.muted, 24)
                Spacer(Modifier.width(10.dp))
                Column(Modifier.weight(1f)) {
                    BasicText(title.ifBlank { hostOf(at) }, style = Type.label.copy(color = t.c.text, fontSize = Type.small.fontSize), maxLines = 1, overflow = TextOverflow.Ellipsis)
                    BasicText(hostOf(at), style = Type.small.copy(color = t.c.muted), maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                Spacer(Modifier.width(8.dp))
                PillButton(stringResource(R.string.open_in_slot), {
                    scope.launch {
                        onOpen(at)
                        handOver.animateTo(1f, tween(240, easing = StillTokens.easeOut))
                        onClose()
                    }
                }, filled = true, height = 38.dp)
                Spacer(Modifier.width(6.dp))
                RoundButton(StillGlyph.Close, stringResource(R.string.close_peek), { closing = true }, size = 38.dp)
            }
            // A hairline of progress while the page loads.
            Box(Modifier.fillMaxWidth().height(2.dp)) {
                if (progress in 0.01f..0.99f) Box(Modifier.fillMaxWidth(progress).height(2.dp).background(t.c.text.copy(alpha = 0.35f)))
            }
            // Drawn on a texture so the card can round, move and fade it.
            AndroidView(
                factory = { context -> GeckoView(context).apply { setViewBackend(GeckoView.BACKEND_TEXTURE_VIEW); setSession(session) } },
                onRelease = { view -> runCatching { view.releaseSession() } },
                modifier = Modifier.fillMaxSize().clip(RoundedCornerShape(bottomStart = 24.dp, bottomEnd = 24.dp)),
            )
        }
    }
}

/** All five slots are in use: which one should the page replace? */
@Composable
fun SlotChooser(slots: List<Slot>, url: String, onPick: (Int) -> Unit, onClose: () -> Unit) {
    val t = LocalStill.current
    var closing by remember { mutableStateOf(false) }
    Floating(closing, onDismiss = { closing = true }, onGone = onClose) { enter, card ->
        Column(
            Modifier
                .align(Alignment.BottomCenter)
                .navigationBarsPadding()
                .padding(10.dp)
                .rising(enter, closing)
                .then(card)
                .fillMaxWidth()
                .clip(RoundedCornerShape(28.dp))
                .background(t.c.pillStrong.copy(alpha = 1f))
                .border(1.dp, t.c.line, RoundedCornerShape(28.dp))
                .clickable(remember { MutableInteractionSource() }, null) {}
                .padding(8.dp),
        ) {
            SheetHandle()
            Row(Modifier.fillMaxWidth().padding(start = 12.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f).padding(vertical = 10.dp)) {
                    BasicText(stringResource(R.string.chooser_title), style = Type.sheetTitle.copy(color = t.c.text))
                    Spacer(Modifier.height(4.dp))
                    BasicText(bolded(stringResource(R.string.chooser_body, "\uE000"), hostOf(url)), style = Type.small.copy(color = t.c.muted))
                }
                RoundButton(StillGlyph.Close, stringResource(R.string.cancel), { closing = true }, size = 40.dp, fill = Color.Transparent, tint = t.c.muted)
            }
            slots.forEach { slot ->
                Row(
                    Modifier.fillMaxWidth().height(54.dp)
                        .pressRow(RoundedCornerShape(20.dp)) { onPick(slot.index); closing = true }
                        .padding(horizontal = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    SiteIcon(slot.host, slot.url, t.c.muted, 26)
                    Spacer(Modifier.width(12.dp))
                    BasicText(slot.label, style = Type.body.copy(color = t.c.text), modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
                    BasicText("${slot.index + 1}", style = Type.small.copy(color = t.c.muted))
                }
            }

        }
    }
}

/** Find on the page: a pill at the top with the words, "3 of 12", previous, next and close. */
@Composable
fun FindBar(session: GeckoSession?, start: String, modifier: Modifier, onClose: () -> Unit) {
    val t = LocalStill.current
    var query by remember { mutableStateOf(start) }
    var current by remember { mutableIntStateOf(0) }
    var total by remember { mutableIntStateOf(-1) }
    val focus = remember { FocusRequester() }
    val finder = session?.finder
    fun show(result: GeckoSession.FinderResult?) { current = result?.current ?: 0; total = result?.total ?: 0 }
    LaunchedEffect(finder) {
        finder?.displayFlags = GeckoSession.FINDER_DISPLAY_HIGHLIGHT_ALL or GeckoSession.FINDER_DISPLAY_DRAW_LINK_OUTLINE
    }
    LaunchedEffect(query) {
        if (query.isBlank()) { finder?.clear(); total = -1; return@LaunchedEffect }
        delay(140)
        finder?.find(query, 0)?.accept({ show(it) }, { show(null) })
    }
    LaunchedEffect(Unit) { if (start.isBlank()) focus.requestFocus() }
    DisposableEffect(finder) { onDispose { runCatching { finder?.clear() } } }
    // Back fades the bar down with the swipe, then closes it.
    val scope = rememberCoroutineScope()
    val back = remember { Animatable(0f) }
    BackFollow(
        onProgress = { back.snapTo(it) },
        onCancel = { scope.launch { back.animateTo(0f, StillTokens.dropSpring.spec()) } },
        onBack = onClose,
    )
    Row(
        modifier
            .graphicsLayer { alpha = 1f - 0.6f * back.value; translationY = 12.dp.toPx() * back.value }
            .fillMaxWidth()
            .height(52.dp)
            .clip(RoundedCornerShape(26.dp))
            .background(t.c.pillStrong)
            .border(1.dp, t.c.line, RoundedCornerShape(26.dp))
            .padding(start = 16.dp, end = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        GlyphIcon(StillGlyph.Search, t.c.muted, 18.dp)
        Spacer(Modifier.width(10.dp))
        Box(Modifier.weight(1f)) {
            BasicTextField(
                query, { query = it }, singleLine = true,
                textStyle = Type.body.copy(color = t.c.text), cursorBrush = SolidColor(t.c.text),
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                keyboardActions = KeyboardActions(onSearch = { finder?.find(null, 0)?.accept({ show(it) }, { }) }),
                modifier = Modifier.fillMaxWidth().focusRequester(focus),
            )
        }
        if (total >= 0) {
            BasicText(
                if (total == 0) stringResource(R.string.find_none) else stringResource(R.string.find_count, current, total),
                style = Type.small.copy(color = t.c.muted, fontFeatureSettings = "tnum"),
                modifier = Modifier.padding(horizontal = 6.dp),
            )
        }
        RoundButton(StillGlyph.ChevronUp, stringResource(R.string.find_previous), { finder?.find(null, GeckoSession.FINDER_FIND_BACKWARDS)?.accept({ show(it) }, { }) }, size = 38.dp, fill = Color.Transparent, enabled = total > 0)
        RoundButton(StillGlyph.ChevronDown, stringResource(R.string.find_next), { finder?.find(null, 0)?.accept({ show(it) }, { }) }, size = 38.dp, fill = Color.Transparent, enabled = total > 0)
        RoundButton(StillGlyph.Close, stringResource(R.string.find_close), onClose, size = 38.dp, fill = Color.Transparent, tint = t.c.muted)
    }
}

/** A file arriving: one line at the top with a ring of progress, then Open. */
@Composable
fun DownloadLine(downloads: Downloads, modifier: Modifier) {
    val item = downloads.shown ?: return
    val done = item.done
    LaunchedEffect(item, done, item.failed) {
        if (done || item.failed) { delay(6000); if (downloads.shown === item) downloads.shown = null }
    }
    val size = { bytes: Long -> android.text.format.Formatter.formatShortFileSize(StillApp.instance, bytes) }
    val words = when {
        item.failed -> stringResource(R.string.download_failed)
        done -> stringResource(R.string.download_saved)
        item.total > 0 -> stringResource(R.string.download_of, size(item.received), size(item.total))
        else -> "${stringResource(R.string.downloading)} · ${size(item.received)}"
    }
    val text = androidx.compose.ui.text.buildAnnotatedString {
        withStyle(androidx.compose.ui.text.SpanStyle(fontWeight = androidx.compose.ui.text.font.FontWeight(650))) { append(item.name) }
        append("\n")
        append(words)
    }
    Line(
        key = item, glyph = if (done) StillGlyph.Check else StillGlyph.Download, text = text, modifier = modifier,
        onClose = { downloads.shown = null },
        button = if (done) stringResource(R.string.open) else null,
        progress = if (!done && !item.failed && item.total > 0) item.received.toFloat() / item.total else null,
    ) { downloads.open(item); downloads.shown = null }
}

/** A short confirmation (Bookmarked, Slot closed), with at most one action (Undo) or a tap on the pill. */
data class Notice(val text: String, val button: String? = null, val action: (() -> Unit)? = null, val onTap: (() -> Unit)? = null)

/**
 * Still's toast (.st-toast): a true pill at the bottom centre on the slot
 * edge, the words, and one quiet action pill. It stays 3200 ms, 6000 ms when
 * it has an action, and rises in on Still's strong ease-out.
 */
@Composable
fun Toast(notice: Notice, modifier: Modifier, onGone: () -> Unit) {
    val t = LocalStill.current
    val hasAction = notice.button != null || notice.onTap != null
    LaunchedEffect(notice) {
        delay((if (hasAction) StillTokens.toastWithActionMs else StillTokens.toastMs).toLong())
        onGone()
    }
    val enter = remember { androidx.compose.animation.core.Animatable(0f) }
    LaunchedEffect(Unit) { enter.animateTo(1f, tween(StillTokens.peekEnterMs, easing = StillTokens.easeOutStrong)) }
    val pill = RoundedCornerShape(percent = 50)
    val fill = t.c.pillStrong.copy(alpha = 1f)
    val surface = if (notice.onTap != null) {
        Modifier.pressRow(pill, fill = fill) { notice.onTap.invoke(); onGone() }
    } else {
        Modifier.clip(pill).background(fill)
    }
    Row(
        modifier
            .graphicsLayer { alpha = enter.value; translationY = 8.dp.toPx() * (1f - enter.value) }
            .heightIn(min = 44.dp)
            .then(surface)
            .border(1.dp, t.c.slotActiveEdge, pill)
            .padding(start = 18.dp, end = if (notice.button != null) 5.dp else 18.dp, top = 5.dp, bottom = 5.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        BasicText(notice.text, style = Type.small.copy(color = t.c.text), maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
        if (notice.button != null) {
            Spacer(Modifier.width(10.dp))
            PillButton(notice.button, { notice.action?.invoke(); onGone() }, height = 34.dp)
        }
    }
}

/**
 * The page's site protection, as desktop's site panel: one opaque card with
 * the site in its header and a round close beside it, then Still's settings
 * rows straight on the card. Tracking protection is a switch (the whole row; the page loads again
 * with the change), the ad blocker opens uBlock Origin's own controls.
 */
@Composable
fun SiteProtection(app: StillApp, slot: Slot, onClose: () -> Unit) {
    val t = LocalStill.current
    var closing by remember { mutableStateOf(false) }
    val permission = slot.tracking
    // Shown at once on a tap; the permission catches up after the reload.
    var off by remember(permission) { mutableStateOf(Protection.trackingOff(permission)) }
    val blocker = Protection.adBlocker
    Floating(closing, onDismiss = { closing = true }, onGone = onClose) { enter, card ->
        Column(
            Modifier
                .align(Alignment.BottomCenter)
                .navigationBarsPadding()
                .padding(10.dp)
                .rising(enter, closing)
                .then(card)
                .fillMaxWidth()
                .clip(RoundedCornerShape(28.dp))
                .background(t.c.pillStrong.copy(alpha = 1f))
                .border(1.dp, t.c.line, RoundedCornerShape(28.dp))
                .clickable(remember { MutableInteractionSource() }, null) {}
                .padding(start = 12.dp, end = 12.dp, top = 8.dp, bottom = 12.dp),
        ) {
            SheetHandle()
            Row(Modifier.fillMaxWidth().padding(start = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f).padding(vertical = 8.dp)) {
                    BasicText(stringResource(R.string.site_protection), style = Type.sheetTitle.copy(color = t.c.text))
                    Spacer(Modifier.height(2.dp))
                    BasicText(slot.host, style = Type.small.copy(color = t.c.muted), maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                RoundButton(StillGlyph.Close, stringResource(R.string.close), { closing = true }, size = 40.dp, fill = Color.Transparent, tint = t.c.muted)
            }
            Spacer(Modifier.height(4.dp))
            // The rows sit on the card itself: no card inside the card.
            Column(Modifier.fillMaxWidth()) {
                SwitchRow(
                    StillGlyph.Shield,
                    stringResource(R.string.tracking_protection),
                    stringResource(if (off) R.string.tracking_protection_off else R.string.tracking_protection_on, slot.host),
                    on = !off && permission != null,
                ) { on ->
                    val p = permission ?: return@SwitchRow
                    off = !on
                    Protection.setTrackingOff(app.runtime, p, !on)
                    slot.session?.reload()
                }
                Hairline()
                SettingsRow(
                    StillGlyph.Blocker,
                    stringResource(R.string.ad_blocker),
                    stringResource(if (blocker != null) R.string.ad_blocker_on else R.string.ad_blocker_coming),
                    onClick = if (blocker != null) ({ Protection.openAdBlocker(slot.session); closing = true }) else null,
                )
            }
        }
    }
}

/** uBlock Origin's own panel for the page, in a card: its power button pauses it for the site. */
@Composable
fun AdBlockerPanel(session: GeckoSession, onClose: () -> Unit) {
    val t = LocalStill.current
    var closing by remember { mutableStateOf(false) }
    DisposableEffect(session) {
        session.contentDelegate = object : GeckoSession.ContentDelegate {
            override fun onCloseRequest(session: GeckoSession) { closing = true }
        }
        onDispose { runCatching { session.close() } }
    }
    Floating(closing, onDismiss = { closing = true }, onGone = onClose, drag = false) { enter, card ->
        Column(
            Modifier
                .align(Alignment.BottomCenter)
                .navigationBarsPadding()
                .padding(10.dp)
                .rising(enter, closing)
                .then(card)
                .fillMaxWidth()
                .heightIn(max = 620.dp)
                .clip(RoundedCornerShape(28.dp))
                .background(t.c.pillStrong)
                .border(1.dp, t.c.line, RoundedCornerShape(28.dp))
                .clickable(remember { MutableInteractionSource() }, null) {},
        ) {
            Row(Modifier.fillMaxWidth().height(56.dp).padding(start = 20.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                BasicText(stringResource(R.string.ad_blocker), style = Type.sheetTitle.copy(color = t.c.text), modifier = Modifier.weight(1f))
                RoundButton(StillGlyph.Close, stringResource(R.string.close), { closing = true }, size = 38.dp)
            }
            AndroidView(
                factory = { context -> GeckoView(context).apply { setViewBackend(GeckoView.BACKEND_TEXTURE_VIEW); setSession(session); Protection.notATab(session) } },
                onRelease = { view -> runCatching { view.releaseSession() } },
                modifier = Modifier.fillMaxWidth().height(560.dp).clip(RoundedCornerShape(bottomStart = 28.dp, bottomEnd = 28.dp)),
            )
        }
    }
}

/**
 * Base's menu (its ⋮ button), as people know it from other browsers, in Still's card: a row of
 * the page's quick buttons (forward, bookmark, reload), then a new slot, Bookmarks, History,
 * Share and Settings. Settings is always here, whatever else the bar shows.
 */
@Composable
internal fun BaseMenu(
    page: Boolean,
    canForward: Boolean,
    starred: Boolean,
    onForward: () -> Unit,
    onStar: () -> Unit,
    onReload: () -> Unit,
    onNewTab: (() -> Unit)?,
    onBookmarks: () -> Unit,
    onHistory: () -> Unit,
    onShare: () -> Unit,
    onSettings: () -> Unit,
    onClose: () -> Unit,
) {
    val t = LocalStill.current
    var closing by remember { mutableStateOf(false) }
    fun then(block: () -> Unit): () -> Unit = { block(); closing = true }
    Floating(closing, onDismiss = { closing = true }, onGone = onClose) { enter, card ->
        Column(
            Modifier
                .align(Alignment.BottomCenter)
                .navigationBarsPadding()
                .padding(10.dp)
                .rising(enter, closing)
                .then(card)
                .fillMaxWidth()
                .clip(RoundedCornerShape(28.dp))
                .background(t.c.pillStrong)
                .border(1.dp, t.c.line, RoundedCornerShape(28.dp))
                .clickable(remember { MutableInteractionSource() }, null) {}
                .padding(8.dp),
        ) {
            SheetHandle()
            if (page) {
                Row(Modifier.fillMaxWidth().padding(horizontal = 6.dp, vertical = 6.dp), horizontalArrangement = Arrangement.SpaceEvenly) {
                    RoundButton(StillGlyph.Forward, stringResource(R.string.forward), then(onForward), size = 48.dp, enabled = canForward)
                    RoundButton(if (starred) StillGlyph.StarFilled else StillGlyph.Star, stringResource(if (starred) R.string.bookmarked else R.string.bookmark), then(onStar), size = 48.dp)
                    RoundButton(StillGlyph.Reload, stringResource(R.string.reload), then(onReload), size = 48.dp)
                }
                Box(Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 4.dp).height(1.dp).background(t.c.line))
            }
            val rows = buildList<Triple<StillGlyph, Int, () -> Unit>> {
                onNewTab?.let { add(Triple(StillGlyph.NewTab, R.string.menu_new_slot_plain, then(it))) }
                add(Triple(StillGlyph.Star, R.string.bookmarks, then(onBookmarks)))
                add(Triple(StillGlyph.History, R.string.history, then(onHistory)))
                if (page) add(Triple(StillGlyph.Share, R.string.share, then(onShare)))
                add(Triple(StillGlyph.Settings, R.string.settings, then(onSettings)))
            }
            rows.forEach { (glyph, label, action) ->
                Row(
                    Modifier.fillMaxWidth().height(52.dp).pressRow(RoundedCornerShape(20.dp), onClick = action).padding(horizontal = 14.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    GlyphIcon(glyph, t.c.text, 20.dp)
                    Spacer(Modifier.width(14.dp))
                    BasicText(stringResource(label), style = Type.body.copy(color = t.c.text))
                }
            }
        }
    }
}

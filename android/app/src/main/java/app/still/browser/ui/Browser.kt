package app.still.browser.ui

import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsTopHeight
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import app.still.browser.R
import app.still.browser.StillApp
import app.still.browser.web.Slot
import app.still.browser.web.Slots
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.mozilla.geckoview.GeckoSession
import org.mozilla.geckoview.GeckoView

private data class SheetFor(val slot: Int, val tab: Int)

@Composable
fun BrowserScreen(app: StillApp, pairRequest: PairLink?, pairOpen: Boolean, onPairOpen: (Boolean) -> Unit, onPairHandled: () -> Unit, starting: Boolean = false) {
    val t = LocalStill.current
    val slots = app.slots
    val scope = rememberCoroutineScope()
    var sheet by remember { mutableStateOf<SheetFor?>(null) }
    var barHeight by remember { mutableIntStateOf(0) }
    // Under the startup mark the bar waits, then drops in once it lifts.
    val hidden = remember { Animatable(if (starting) 1f else 0f) }
    var toast by remember { mutableStateOf<String?>(null) }
    val current = slots.currentSlot

    fun showBar(show: Boolean) = scope.launch {
        val target = if (show) 0f else 1f
        if (hidden.targetValue != target) hidden.animateTo(target, tween(StillTokens.barEntranceMs - 130, easing = StillTokens.ease))
    }

    DisposableEffect(slots) {
        slots.listener = object : Slots.Listener {
            override fun onScroll(slot: Slot, dy: Int) {
                if (dy > 14) showBar(false) else if (dy < -14) showBar(true)
            }
            override fun onNewSlot(index: Int) { showBar(true) }
            override fun onPairLink(uri: String) { parsePairLink(uri)?.let { onPairOpen(true) } }
        }
        onDispose { slots.listener = null }
    }
    LaunchedEffect(slots.current, starting) { if (!starting) showBar(true) }

    // Sync: on start, when coming back to the app, a few seconds after you
    // save a bookmark or password, and every ten minutes while open.
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(lifecycle) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME && app.sync.paired) scope.launch { app.sync.sync() }
        }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer) }
    }
    LaunchedEffect(app.store.syncDirty) {
        if (app.store.syncDirty > 0 && app.sync.paired) {
            delay(4000)
            app.sync.sync()
        }
    }
    LaunchedEffect(Unit) {
        while (isActive) {
            delay(10 * 60 * 1000L)
            if (app.sync.paired) app.sync.sync()
        }
    }

    BackHandler(enabled = sheet == null && !pairOpen && current.canGoBack) { current.session?.goBack() }
    BackHandler(enabled = sheet != null) { sheet = null }
    BackHandler(enabled = slots.prompts.ask != null) { slots.prompts.dismiss() }

    Box(Modifier.fillMaxSize().background(t.canvas)) {
        // The page, edge to edge under the status bar; the bar floats over
        // its bottom and Gecko knows, so fixed footers sit above it.
        Column(Modifier.fillMaxSize()) {
            Spacer(Modifier.fillMaxWidth().windowInsetsTopHeight(WindowInsets.statusBars).background(t.canvas))
            Box(Modifier.fillMaxSize()) {
                val session = current.session
                if (session != null) {
                    GeckoPage(session, maxToolbar = barHeight, visibleToolbar = (barHeight * (1f - hidden.value)).toInt())
                } else {
                    StartPage(app, onSearch = { sheet = SheetFor(current.index, 0) }, onPair = { onPairOpen(true) })
                }
            }
        }

        AskLine(slots.prompts, Modifier.align(Alignment.TopCenter).statusBarsPadding().padding(horizontal = 10.dp, vertical = 8.dp))

        // The bar.
        Box(
            Modifier
                .align(Alignment.BottomCenter)
                .fillMaxWidth()
                .onSizeChanged { barHeight = it.height }
                .graphicsLayer { translationY = hidden.value * barHeight }
                .background(t.scrim)
                .navigationBarsPadding()
                .padding(horizontal = 8.dp, vertical = 6.dp)
        ) {
            SlotBar(
                slots = slots.all,
                current = slots.current,
                onSelect = { slots.select(it) },
                onOpenCurrent = { sheet = SheetFor(slots.current, 0) },
                onOpenEmpty = { sheet = SheetFor(it, 0) },
                onLongPress = { index -> if (!slots.all[index].empty) sheet = SheetFor(index, 0) },
            )
        }

        // Toast: one line above the bar.
        toast?.let { text ->
            LaunchedEffect(text) { delay(2600); toast = null }
            Box(
                Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(bottom = 72.dp)
                    .clip(RoundedCornerShape(22.dp)).background(t.c.pillStrong).border(1.dp, t.c.line, RoundedCornerShape(22.dp))
                    .padding(horizontal = 18.dp, vertical = 12.dp)
            ) { BasicText(text, style = Type.small.copy(color = t.c.text)) }
        }

        // The sheet.
        val open = sheet
        val rise = remember { Animatable(1f) }
        LaunchedEffect(open) { if (open != null) { rise.snapTo(1f); rise.animateTo(0f, tween(StillTokens.sheetEnterMs, easing = StillTokens.easeDrawer)) } }
        if (open != null) {
            Box(
                Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.32f * (1f - rise.value)))
                    .clickable(remember { MutableInteractionSource() }, null) { sheet = null }
            )
            Box(
                Modifier
                    .align(Alignment.BottomCenter)
                    .fillMaxWidth()
                    .fillMaxHeight(0.9f)
                    .graphicsLayer { translationY = rise.value * size.height }
                    .clip(RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp))
                    .background(t.c.pillStrong)
                    .border(1.dp, t.c.line, RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp))
                    .clickable(remember { MutableInteractionSource() }, null) {}
                    .navigationBarsPadding()
                    .imePadding(),
                contentAlignment = Alignment.TopCenter,
            ) {
                val slot = slots.all[open.slot]
                AddressSheet(
                    app, slot, open.tab,
                    onGo = { url -> slots.open(open.slot, url); sheet = null },
                    onOpen = { url -> slots.open(if (slot.empty) open.slot else slots.current, url); sheet = null },
                    onClose = { sheet = null },
                    onPair = { sheet = null; onPairOpen(true) },
                )
            }
        }

        if (pairOpen) {
            PairScreen(app, pairRequest) { name ->
                onPairOpen(false)
                onPairHandled()
                app.store.welcomed = true
                app.store.changed()
                if (name != null) toast = app.getString(R.string.paired_with, name)
            }
        }
    }
}

@Composable
private fun GeckoPage(session: GeckoSession, maxToolbar: Int, visibleToolbar: Int) {
    AndroidView(
        factory = { context -> GeckoView(context) },
        update = { view ->
            if (view.session !== session) {
                view.releaseSession()
                view.setSession(session)
            }
            view.setDynamicToolbarMaxHeight(maxToolbar)
            view.setVerticalClipping(-visibleToolbar)
        },
        modifier = Modifier.fillMaxSize(),
    )
}

@Composable
private fun StartPage(app: StillApp, onSearch: () -> Unit, onPair: () -> Unit) {
    val t = LocalStill.current
    Column(
        Modifier.fillMaxSize().padding(horizontal = 24.dp).padding(bottom = 120.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        StillMark(44)
        Spacer(Modifier.height(28.dp))
        Row(
            Modifier
                .fillMaxWidth()
                .height(52.dp)
                .clip(RoundedCornerShape(26.dp))
                .background(t.c.text.copy(alpha = 0.06f))
                .border(1.dp, t.c.text.copy(alpha = 0.1f), RoundedCornerShape(26.dp))
                .clickable(onClick = onSearch)
                .padding(horizontal = 18.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            GlyphIcon(Glyph.Search, t.c.muted, 18.dp)
            Spacer(Modifier.width(10.dp))
            BasicText(stringResource(R.string.search_hint), style = Type.body.copy(color = t.c.muted))
        }
        if (!app.sync.paired) {
            Spacer(Modifier.height(14.dp))
            PillButton(stringResource(R.string.pair_computer), onPair, height = 40.dp)
        }
    }
}

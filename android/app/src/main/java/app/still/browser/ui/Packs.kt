package app.still.browser.ui

import app.still.kit.*
import app.still.kit.clickable as stillClickable
import app.still.browser.R
import app.still.browser.data.Store
import app.still.kit.packs.PackImage
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch

/**
 * What Still on the phone lets packs change: the contracts in contracts/ (settings, layouts,
 * gestures, images, slots), merged by the stillContract build step into assets/still-contract.json,
 * the same files the computer reads. Never what keeps you safe: the address, the lock, permission
 * questions, sign-ins, blocking and the protections stay Still's own (firefox/SECURITY.md).
 */
fun stillContract(context: android.content.Context): String? =
    runCatching { context.assets.open("still-contract.json").use { it.readBytes().decodeToString() } }.getOrNull()

/**
 * The kit's phone sync (packs and settings with the person's computers, still-ecosystem
 * plans/HOME-SYNC.md) and the toasts its Disconnect undoes in. Separate from Still's own
 * Home pairing (SyncClient), which keeps tabs, passwords and cookies.
 */
class Devices(val sync: app.still.kit.sync.PhoneSync?, val toasts: StillToasts)
val LocalDevices = staticCompositionLocalOf<Devices?> { null }

/**
 * The phone layout as the packs and you chose it (contracts/layouts.json, phone): Still's own
 * (the slot bar floating at the bottom) or Base (the address bar with tabs and a menu, as people
 * know it from Chrome), where the address sits, the buttons beside it in their order and the new
 * tab page's sections.
 */
data class PhoneLayout(
    val base: Boolean,
    /** The address (Still's slot bar, Base's address bar) at the top of the screen. */
    val addressTop: Boolean,
    /** By the address, in this order: Still's sheet bar (bookmark, reload, share, back, forward), Base's bar (newTab, tabs, back, forward, reload, bookmarks, menu). */
    val buttons: List<String>,
    /** The new tab page, in this order: brand, search, sites. */
    val sections: List<String>,
) {
    companion object {
        val Still = PhoneLayout(base = false, addressTop = false, buttons = listOf("bookmark", "reload"), sections = listOf("brand", "search"))
        val Base = PhoneLayout(base = true, addressTop = true, buttons = listOf("tabs", "menu"), sections = listOf("brand", "search"))
        private val STILL_BUTTONS = setOf("bookmark", "reload", "share", "back", "forward")
        private val BASE_BUTTONS = setOf("newTab", "tabs", "back", "forward", "reload", "bookmarks", "menu")

        fun of(engine: app.still.kit.packs.StillPacks?): PhoneLayout {
            val l = runCatching { engine?.layout() }.getOrNull() ?: return Still
            val base = l.name == "base"
            val usual = if (base) Base else Still
            val o = l.options
            fun strings(k: String) = (o[k] as? List<*>)?.filterIsInstance<String>()?.distinct()
            val buttons = strings("bar.buttons")?.filter { it in (if (base) BASE_BUTTONS else STILL_BUTTONS) }
                // Base keeps its menu: Settings is always in it.
                ?.let { if (base && "menu" !in it) it.take(3) + "menu" else it } ?: usual.buttons
            val sections = strings("newtab.sections")?.filter { it == "brand" || it == "search" || it == "sites" }
                ?.let { if ("search" in it) it else it + "search" } ?: usual.sections
            return PhoneLayout(base, (o["address.position"] ?: if (base) "top" else "bottom") == "top", buttons, sections)
        }
    }
}

/** The layout in use, read again whenever the packs or you change it. */
@Composable
fun phoneLayout(): PhoneLayout {
    val packs = LocalPacks.current ?: return PhoneLayout.Still
    packs.version
    return remember(packs.version) { PhoneLayout.of(packs.engine) }
}

/** The Base layout: the address bar with tabs and a menu, no floating slot bar. */
@Composable
fun baseLayout(): Boolean = phoneLayout().base

/** What a gesture on the phone does (contracts/gestures.json, phone), or null for nothing. */
@Composable
fun gestures(): (String) -> String? {
    val packs = LocalPacks.current
    packs?.version
    return { trigger -> runCatching { packs?.engine?.gesture(trigger) }.getOrNull() ?: if (packs == null) STILL_GESTURES[trigger] else null }
}

/** Still's own gestures, for a preview without packs. */
private val STILL_GESTURES = mapOf("bar.swipeLeft" to "nextTab", "bar.swipeRight" to "previousTab", "bar.swipeUp" to "sheet", "page.swipeUp" to "editAddress")

/** A pack's own logo as a cleaned SVG, or null for Still's mark. */
@Composable
fun packLogo(): String? {
    val packs = LocalPacks.current ?: return null
    packs.version
    return (packs.engine.image("logo") as? PackImage.Svg)?.svg
}

/** Still's five bars, or a pack's logo in their place. */
@Composable
fun StillLogo(size: Int) {
    val svg = packLogo()
    if (svg != null) PackSvg(svg, LocalStill.current.c.text, size.dp) else StillBars(size)
}

/**
 * The settings a pack may change (contracts/settings.json), kept by the packs engine as on the
 * computer: your own choice wins over every pack, a pack's default fills in where you chose
 * nothing, then Still's own. The Store keeps the value in use for the parts of Still that read
 * it without the UI (the cookie bridge, the page scripts).
 */
object Packed {
    /** The packable settings and where the Store keeps their value in use. */
    private val KEYS: List<Triple<String, (Store) -> Boolean, (Store, Boolean) -> Unit>> = listOf(
        Triple("pages_follow_theme", { it.darkPages }, { st, v -> st.darkPages = v }),
        Triple("reading_progress", { it.readingProgress }, { st, v -> st.readingProgress = v }),
        Triple("peek_links", { it.peekLinks }, { st, v -> st.peekLinks = v }),
    )
    val keys: List<String> get() = KEYS.map { it.first }

    /**
     * Once, at the first start with the packs engine keeping these: what you chose before (the
     * Store's "chosen", or a switch you turned off before packs came) becomes your own choice
     * there, so it survives and wins over any pack.
     */
    fun move(packs: PacksState, store: Store) {
        if (store.packedMoved) return
        moveChoices(packs.engine, store.chosen, KEYS.associate { (key, get, _) -> key to get(store) })
        store.chosen.clear()
        store.packedMoved = true
        store.changed()
    }

    /**
     * [now]: each packable switch as the Store had it; [chosen]: the ones you set by hand.
     * Those, and any that differ from what the packs give (set before packs came), become
     * your own choices in [engine]. One you already have there stays.
     */
    internal fun moveChoices(engine: app.still.kit.packs.StillPacks, chosen: Set<String>, now: Map<String, Boolean>) {
        for ((key, value) in now) {
            val mine = runCatching { engine.resolved.settings[key]?.from == "user" }.getOrDefault(false)
            if (mine) continue
            val theirs = engine.setting(key) as? Boolean ?: true
            if (key in chosen || value != theirs) runCatching { engine.setUserSetting(key, value) }
        }
    }

    /** The values in use into the Store, after any change of the packs or your own. */
    fun apply(packs: PacksState, store: Store) {
        var changed = false
        for ((key, get, set) in KEYS) {
            val v = packs.engine.setting(key) as? Boolean ?: true
            if (get(store) != v) { set(store, v); changed = true }
        }
        if (changed) store.changed()
    }

    /** Your own choice for [key]; null takes it back (the pack's or Still's again). */
    fun set(packs: PacksState, store: Store, key: String, v: Boolean?) {
        runCatching { packs.engine.setUserSetting(key, v) }
        apply(packs, store)
    }

    /** The name of the pack that decides [key] now, or null when you or Still do. */
    fun from(packs: PacksState, key: String): String? {
        val id = runCatching { packs.engine.resolved.settings[key]?.from }.getOrNull() ?: return null
        if (id == "user" || id == app.still.kit.packs.Look.STILL_ID) return null
        return packs.engine.row(id)?.name ?: id
    }

    /** You chose [key] yourself. */
    fun yours(packs: PacksState, key: String): Boolean = runCatching { packs.engine.resolved.settings[key]?.from == "user" }.getOrDefault(false)
}

/**
 * The Packs page over everything: the kit's page under a title with a back button. It
 * slides in from the right; back (predictive, following the swipe) or the button closes it.
 */
@Composable
fun PacksScreen(packs: PacksState, onClose: () -> Unit) {
    val t = LocalStill.current
    val toasts = rememberStillToasts()
    val scope = rememberCoroutineScope()
    val reduced = reducedMotion()
    val k = remember { Animatable(if (reduced) 1f else 0f) }
    LaunchedEffect(Unit) { k.animateTo(1f, tween(t.motion.sheetEnterMs, easing = t.motion.easeDrawer)) }
    fun close() = scope.launch {
        if (!reduced) k.animateTo(0f, tween(t.motion.sheetExitMs, easing = t.motion.easeOut))
        onClose()
    }
    BackFollow(
        onProgress = { k.snapTo(1f - it * BACK_SHEET_TRAVEL) },
        onCancel = { scope.launch { k.animateTo(1f, t.motion.dropSpring.spec()) } },
        onBack = { close() },
    )
    Box(
        Modifier.fillMaxSize()
            .graphicsLayer { translationX = (1f - k.value) * size.width; alpha = (k.value * 2f).coerceAtMost(1f) }
            .background(t.canvas)
            // Touches stay on the page, never reach Still under it.
            .stillClickable(remember { MutableInteractionSource() }, null, tap = Tap.None) {},
    ) {
        Column(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding()) {
            Row(Modifier.fillMaxWidth().height(56.dp).padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                RoundButton(StillGlyph.Back, stringResource(R.string.close), { close() }, size = 44.dp, fill = androidx.compose.ui.graphics.Color.Transparent)
                Spacer(Modifier.width(6.dp))
                BasicText(stringResource(app.still.kit.R.string.still_packs), Modifier.semantics { heading() }, style = t.type.sheetTitle.copy(color = t.c.text))
            }
            Column(Modifier.fillMaxWidth().weight(1f).verticalScroll(rememberScrollState()).padding(bottom = 24.dp)) {
                // Layout and gestures are in Settings (the Layout group), so not again here.
                PacksPage(packs, toasts, arrange = false, sync = LocalDevices.current?.sync)
            }
        }
        ToastHost(toasts)
    }
}

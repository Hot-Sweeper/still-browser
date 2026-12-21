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
 * What Still on the phone lets packs change (still-ecosystem plans/PACK-FORMAT.md): its two
 * layouts, new defaults for the two switches every Still shares, and the logo. The look comes
 * from the look contract the kit knows. The same keys as desktop (firefox packs-page.js).
 */
const val STILL_PHONE_CONTRACT = """{"version":1,
"layouts":[{"name":"still","forms":["phone"]},{"name":"base","forms":["phone"]}],
"settings":[{"key":"pages_follow_theme","type":"switch","default":true},{"key":"reading_progress","type":"switch","default":true}],
"images":["logo"]}"""

/** The packs in use, for anything under the theme root. */
val LocalPacks = staticCompositionLocalOf<PacksState?> { null }

/**
 * The kit's phone sync (packs and settings with the person's computers, still-ecosystem
 * plans/HOME-SYNC.md) and the toasts its Disconnect undoes in. Separate from Still's own
 * Home pairing (SyncClient), which keeps tabs, passwords and cookies.
 */
class Devices(val sync: app.still.kit.sync.PhoneSync?, val toasts: StillToasts)
val LocalDevices = staticCompositionLocalOf<Devices?> { null }

/** The Base layout: the address bar at the top with a tab count, no bottom bar. */
@Composable
fun baseLayout(): Boolean {
    val packs = LocalPacks.current ?: return false
    packs.version
    return packs.engine.layout().name == "base"
}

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
 * A pack only changes defaults: a switch you set yourself keeps your value
 * ([Store.chosen]); the others follow the packs, then Still's own default.
 */
fun applyPackSettings(packs: PacksState, store: Store) {
    var changed = false
    fun follow(key: String, get: () -> Boolean, set: (Boolean) -> Unit) {
        if (key in store.chosen) return
        val value = packs.engine.setting(key) as? Boolean ?: true
        if (get() != value) { set(value); changed = true }
    }
    follow("pages_follow_theme", { store.darkPages }, { store.darkPages = it })
    follow("reading_progress", { store.readingProgress }, { store.readingProgress = it })
    if (changed) store.changed()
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
                PacksPage(packs, toasts)
            }
        }
        ToastHost(toasts)
    }
}

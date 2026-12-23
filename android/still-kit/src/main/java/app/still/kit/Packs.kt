// Packs in Compose: the engine bound to the app (its packs/ folder, device checks, the look
// as theme values, the pack font), the Packs row for Settings, Theme, and the Packs page
// (DESIGN.md, Packs; the web's StillUI.packsPage).
package app.still.kit

import android.content.Context
import android.graphics.BitmapFactory
import android.graphics.Paint
import android.graphics.Typeface
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.Stable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.layout.positionInWindow
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import app.still.kit.packs.FileMarketStore
import app.still.kit.packs.FolderPackStore
import app.still.kit.packs.InspectResult
import app.still.kit.packs.Json
import app.still.kit.packs.Look
import app.still.kit.packs.Market
import app.still.kit.packs.MarketClient
import app.still.kit.packs.MarketEntry
import app.still.kit.packs.MarketHttp
import app.still.kit.packs.MarketList
import app.still.kit.packs.MarketUpdate
import app.still.kit.packs.MarketWords
import app.still.kit.packs.OptionRow
import app.still.kit.packs.PackChecks
import app.still.kit.packs.PackFont
import app.still.kit.packs.PackLimits
import app.still.kit.packs.PackRow
import app.still.kit.packs.PackText
import app.still.kit.packs.PackZip
import app.still.kit.packs.StillPacks
import app.still.kit.packs.UrlMarketHttp
import app.still.kit.sync.PhoneSync
import java.io.File
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** What only the device can check: a font's letters (Android's own font loader) and a sound's length. */
class AndroidPackChecks(private val context: Context) : PackChecks {
    override fun fontCovers(bytes: ByteArray, letters: String): Boolean? {
        val f = File(context.cacheDir, "still-pack-check-${System.nanoTime()}")
        return try {
            f.writeBytes(bytes)
            val tf = Typeface.Builder(f).build() ?: return null
            if (tf == Typeface.DEFAULT) return null
            val paint = Paint().apply { typeface = tf }
            letters.all { paint.hasGlyph(it.toString()) }
        } catch (_: Exception) { null } finally { f.delete() }
    }
}

/**
 * The engine bound to Compose: [look] and [font] follow every change, [version] bumps on
 * every event so the Packs page redraws. Give [look] and [font] to [StillThemed].
 */
@Stable
class PacksState(val engine: StillPacks, private val context: Context) {
    var version by mutableIntStateOf(0); private set
    var look by mutableStateOf(StillLook.of(engine.look())); private set
    var font by mutableStateOf<FontFamily?>(null); private set
    /** The words the last change says, for a polite announcement (a pack moved). */
    var said by mutableStateOf(""); internal set
    /** The icons a pack replaces, drawn wherever the kit draws one (StillThemed provides them). */
    var icons by mutableStateOf<Map<String, StillIconArt>>(emptyMap()); private set
    /** A pack's default cover, ready to draw ([StillCover]); null for the app's own. */
    internal var cover by mutableStateOf<CoverArt?>(null); private set
    private val off = engine.on { e ->
        version++
        if ("look" in e.changed) { look = StillLook.of(engine.look()); font = loadFont() }
        if ("images" in e.changed) { icons = loadIcons(); cover = CoverArt.of(engine.image("cover")) }
        if ("sounds" in e.changed) Sounds.load(context, engine)
    }

    init { font = loadFont(); icons = loadIcons(); cover = CoverArt.of(engine.image("cover")); Sounds.load(context, engine) }

    private fun loadIcons(): Map<String, StillIconArt> = engine.resolved.images.mapNotNull { (k, v) ->
        if (!k.startsWith("icons/")) null else v.svg?.let { PackSvgArt.parse(it, mono = true) }?.let { k.removePrefix("icons/") to it }
    }.toMap()

    private fun loadFont(): FontFamily? {
        val f = engine.font() ?: return null
        return runCatching {
            val dir = File(context.cacheDir, "still-pack-fonts").apply { mkdirs() }
            fun fileOf(f: PackFont) = File(dir, "${PackZip.sha256(f.bytes).take(24)}.${f.path.substringAfterLast('.')}").also { if (!it.isFile) it.writeBytes(f.bytes) }
            val file = fileOf(f)
            val bold = engine.fontBold()?.let(::fileOf) ?: file
            FontFamily(Font(file, FontWeight.Normal), Font(file, FontWeight(500)), Font(bold, FontWeight(560)), Font(bold, FontWeight(600)), Font(bold, FontWeight(650)), Font(bold, FontWeight(700)))
        }.getOrNull()
    }

    /** The card that stays in its place for a moment, while its pack comes on or goes; whoever draws the page then reads it. */
    internal var held by mutableStateOf<HeldCard?>(null)

    /** Packs the person removed on this phone's Packs page, and when: their Undo is the toast's. */
    internal val removedHere = HashMap<String, Long>()
    internal fun remove(id: String): Boolean = engine.remove(id).also { if (it) engine.removed().firstOrNull { r -> r.id == id }?.let { r -> removedHere[id] = r.at } }

    internal fun dispose() { off(); if (StillPage.packs === this) StillPage.packs = null }
}

/** The app's packs, as the web's page engine: the last [rememberStillPacks], read by [StillThemed]. */
internal object StillPage { var packs by mutableStateOf<PacksState?>(null) }

/** The packs the parts of the kit follow (StillThemed provides them); null in a preview. */
val LocalPacks = staticCompositionLocalOf<PacksState?> { null }

/**
 * The app's packs, kept in its private files/packs/ (PACK-FORMAT.md, Where packs live).
 * [contract]: the app's contract JSON (layouts, settings, images, gestures), null for the defaults.
 * This phone's own yes to packs' modules is kept in the no-backup files, so no other phone inherits it.
 */
@Composable
fun rememberStillPacks(app: String, appName: String, form: String = "phone", contract: String? = null): PacksState {
    val context = LocalContext.current.applicationContext
    val lang = LocalContext.current.resources.configuration.locales[0].language
    // The engine speaks the app's language; a new language makes a new engine (as on the web).
    val state = remember(app, lang) {
        val c = contract?.let { runCatching { Json.parse(it) as? Map<String, Any?> }.getOrNull() }
        PacksState(StillPacks(app, appName, form, c, FolderPackStore(File(context.filesDir, "packs"), File(context.noBackupFilesDir, "still-packs-approvals.json")), lang, AndroidPackChecks(context)), context).also { StillPage.packs = it }
    }
    state.engine.setForm(form)
    DisposableEffect(state) { onDispose { state.dispose() } }
    return state
}

/** Settings, Theme: the Packs row, its note naming what is on ("Ember, Calm and Still"). */
@Composable
fun PacksRow(packs: PacksState, onOpen: () -> Unit) {
    packs.version
    // What it is for, and the packs in use once there is one besides Still.
    val used = packs.engine.describe()
    val line = if (used == packs.engine.list().last().name) stringResource(R.string.still_packs_row) else stringResource(R.string.still_packs_row_in_use, used)
    SettingsRow(StillGlyph.Palette, stringResource(R.string.still_packs), line, onClick = onOpen)
}

/**
 * The marketplace for the Packs page (PACK-FORMAT.md, Marketplace): [index] null leaves Browse
 * packs out; [http] stands in for the network in previews and tests. The list is kept with its
 * ETag in the app's no-backup files, so it never travels in a backup.
 */
@Composable
fun rememberPacksMarket(packs: PacksState, index: String? = Market.INDEX, http: MarketHttp = UrlMarketHttp): MarketClient? {
    val context = LocalContext.current.applicationContext
    return remember(index, http, packs.engine.lang) {
        index?.let { MarketClient(it, http, FileMarketStore(File(context.noBackupFilesDir, "still-packs-market.json")), words = MarketWords.of(packs.engine.lang)) }
    }
}

/**
 * What the pack cards need from the page: newer versions in the marketplace and what is downloading,
 * the pack Undo just brought [back] (it comes into view), and whether a Remove is still settling.
 */
private class CardHooks(
    val updates: Map<String, MarketUpdate>, val busy: Collection<String>, val back: MutableState<String?>, val closing: Boolean,
    val place: PagePlace, val onRemoved: () -> Unit, val onRestore: (String, String) -> Unit, val onUpdate: (MarketEntry) -> Unit,
)
private const val REMOVE_WAIT_MS = 700L

/** The card whose switch somebody just pressed, and how far below the top of what shows of the page it stood. */
internal class HeldCard(val id: String, val at: Float) {
    /** The first frame it was seen in; it is let go [HOLD_NS] later. */
    var since = 0L
}
private const val HOLD_NS = 900_000_000L

/** Where this drawing of the Packs page is, to keep a card where it was while a pack's layout, font and spacing draw the page anew. */
private class PagePlace(private val packs: PacksState) {
    var page: LayoutCoordinates? = null
    /** Pack id to its card, or its row under Available. */
    val cards = HashMap<String, LayoutCoordinates>()
    private fun shown() = page?.takeIf { it.isAttached }?.boundsInWindow()?.takeIf { it.height > 0f }
    fun hold(id: String) {
        val top = shown()?.top ?: return
        val card = cards[id]
        if (card?.isAttached == true) packs.held = HeldCard(id, card.positionInWindow().y - top)
    }
    /** What has to come into view so that the card stands where it stood, in its own coordinates; null when it does. */
    fun astray(held: HeldCard): Rect? {
        val now = shown() ?: return null
        val card = cards[held.id]
        if (card?.isAttached != true || abs(card.positionInWindow().y - now.top - held.at) < 2f) return null
        // As tall as the view, less a hair, so there is one place to scroll to.
        return Rect(0f, 1f - held.at, card.size.width.toFloat(), now.height - 1f - held.at)
    }
}
/** A pack with code waits for its review sheet. */
private class Review(val info: InspectResult, val bytes: ByteArray, val entry: MarketEntry)

@Composable
private fun partWord(part: String) = stringResource(when (part) {
    "look" -> R.string.still_part_look
    "layouts" -> R.string.still_part_layouts
    "settings" -> R.string.still_part_settings
    "gestures" -> R.string.still_part_gestures
    "images" -> R.string.still_part_images
    "sounds" -> R.string.still_part_sounds
    else -> R.string.still_part_modules
})

/** What Follow shared packs does here. Android keeps each app's files apart: without a connected device nothing reaches the other apps. */
@Composable
private fun followLine(follow: Boolean, sync: PhoneSync?): String {
    val connected = sync?.status?.collectAsState()?.value?.devices?.isNotEmpty() == true
    return stringResource(if (!follow) R.string.still_packs_own_line else if (connected) R.string.still_packs_follow_line else R.string.still_packs_follow_alone)
}

/** Packs another device added whose file never came: they would wait for good. Not there without one. */
@Composable
private fun MissingPacks(sync: PhoneSync, packs: StillPacks) {
    val view = LocalView.current
    val scope = rememberCoroutineScope()
    val st by sync.status.collectAsState()
    if (st.missing.isNotEmpty()) SettingsGroup(null) {
        st.missing.forEachIndexed { i, (id, name) ->
            if (i > 0) Hairline()
            key(id) {
                SettingsRow(StillGlyph.Alert, name, stringResource(if (packs.row(id) != null) R.string.still_packs_missing_newer else R.string.still_packs_missing), trailing = {
                    PillButton(stringResource(R.string.still_sync_remove), { Tactile.play(view, Tap.Confirm, sound = false); scope.launch { sync.removeMissing(id) } }, height = 36.dp, danger = true)
                })
            }
        }
    }
}

/**
 * The Packs page's content, for the app's own page chrome (title, back): Follow shared
 * packs, the list where the top wins (each pack a card: its switch row with swatches, its
 * options, Parts, notes with a Why fold, Share and Remove), packs not used here under a
 * fold, and Add from file with Undo for packs removed on another device in the last ten minutes (what is removed here has its Undo in the toast). A long press
 * lifts a pack to move it; TalkBack has Move up and Move down. [toasts]: where the page's
 * short notes go. [market]: Browse packs (null leaves it out), there only while the marketplace is open. Its list is asked for only when
 * Browse packs is pressed; an add from it checks the
 * index's size and sha256, then goes the normal way, a pack with code through its review sheet.
 * [arrange]: the person's own layout and gestures under the list ([LayoutGroup], [GesturesGroup]);
 * false when the app shows them on a page of its own. [sync]: from [rememberPhoneSync], so a pack
 * whose file came from none of the devices is named here, with Remove, and a phone with no connected device says how packs
 * from its other Still apps arrive. [waiting]: as in [LayoutGroup].
 */
@OptIn(ExperimentalLayoutApi::class, ExperimentalFoundationApi::class)
@Composable
fun PacksPage(packs: PacksState, toasts: StillToasts, modifier: Modifier = Modifier, market: MarketClient? = rememberPacksMarket(packs), arrange: Boolean = true, sync: PhoneSync? = null, waiting: (key: String) -> String? = { null }) {
    val th = LocalStill.current
    val view = LocalView.current
    val context = LocalContext.current
    val engine = packs.engine
    packs.version
    val rows = engine.list()
    var required by remember { mutableStateOf<String?>(null) }
    var requiredThen by remember { mutableStateOf<((Boolean) -> Unit)?>(null) }
    var color by remember { mutableStateOf<Pair<String, OptionRow>?>(null) }
    var sharing by remember { mutableStateOf<String?>(null) }
    val undo = stringResource(R.string.still_undo)
    val res = context.resources
    val scope = rememberCoroutineScope()
    var browsing by rememberSaveable { mutableStateOf(false) }
    var listing by remember { mutableStateOf<MarketList?>(null) }
    var loading by remember { mutableStateOf(false) }
    val updates = remember { mutableStateMapOf<String, MarketUpdate>() }
    val busy = remember { mutableStateListOf<String>() }
    var review by remember { mutableStateOf<Review?>(null) }
    val hooksBack = remember { mutableStateOf<String?>(null) }
    val place = remember(packs) { PagePlace(packs) }
    // After a Remove the cards close up: the next pack's Remove waits a moment, so a second tap does not reach it.
    var closing by remember { mutableIntStateOf(0) }
    LaunchedEffect(closing) { if (closing > 0) { delay(REMOVE_WAIT_MS); closing = 0 } }

    fun refused(reason: String?) { Tactile.play(view, Tap.Reject); toasts.error(res.getString(R.string.still_packs_not_added, reason ?: "")) }
    // After any add: the refusal, or the toast with Undo (after the required sheet).
    fun added(r: app.still.kit.packs.AddResult) {
        if (!r.ok) { refused(r.reason); return }
        Tactile.play(view, Tap.Confirm)
        val id = r.id!!
        val say = { on: Boolean ->
            if (r.updated) toasts.show(res.getString(if (r.same) R.string.still_packs_same else R.string.still_packs_updated, r.name, engine.row(id)?.version ?: ""))
            else toasts.undoable(if (on) res.getString(R.string.still_packs_added, r.name, r.summary) else res.getString(R.string.still_packs_added_off, r.name), undo, r.undo)
        }
        if (r.required.isNotEmpty()) { required = id; requiredThen = say } else say(true)
    }

    // Undo of a Remove: its toast goes, the pack is back where it was and in view.
    fun restore(id: String, name: String) {
        if (toasts.shown?.text == res.getString(R.string.still_packs_removed, name)) toasts.dismiss()
        if (engine.restore(id)) hooksBack.value = id
    }
    /* ----- the marketplace */
    fun installed() = (engine.list() + engine.available()).filter { !it.builtin && it.version != null }.associate { it.id to it.version!! }
    // Newer versions of what is installed, from the list as last read: this look asks nothing of the internet.
    LaunchedEffect(market) {
        val m = market ?: return@LaunchedEffect
        val have = installed()
        val found = withContext(Dispatchers.IO) { runCatching { m.updates(have, ask = false) }.getOrDefault(emptyList()) }
        updates.clear()
        for (u in found) updates[u.id] = u
    }
    // Browse opened: the list kept from before at once, then asked for again (if changed).
    LaunchedEffect(browsing, market) {
        val m = market ?: return@LaunchedEffect
        if (!browsing) return@LaunchedEffect
        listing = m.cached()
        loading = true
        val got = withContext(Dispatchers.IO) { m.browse() }
        listing = got
        loading = false
        for (u in Market.updates(got.packs, installed())) updates[u.id] = u
    }
    fun install(bytes: ByteArray, e: MarketEntry) {
        val r = engine.add(bytes, "market")
        if (r.ok) updates.remove(r.id)
        busy.remove(e.id)
        added(r)
    }
    // Download, check against the index, then the normal add. A pack with code shows the review sheet first.
    fun fromMarket(e: MarketEntry) {
        val m = market ?: return
        if (e.id in busy) return
        busy += e.id
        scope.launch {
            val d = withContext(Dispatchers.IO) { m.download(e) }
            if (!d.ok) { busy.remove(e.id); refused(d.reason); return@launch }
            val info = engine.inspect(d.bytes!!)
            if (!info.ok) { busy.remove(e.id); refused(info.reason); return@launch }
            if (info.modules.isNotEmpty() || e.modules) review = Review(info, d.bytes, e) else install(d.bytes, e)
        }
    }
    val hooks = CardHooks(updates, busy, hooksBack, closing > 0, place, { closing++ }, { id, name -> restore(id, name) }) { fromMarket(it) }

    val save = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/zip")) { uri ->
        val id = sharing ?: return@rememberLauncherForActivityResult
        sharing = null
        if (uri == null) return@rememberLauncherForActivityResult
        val zip = engine.exportPack(id) ?: return@rememberLauncherForActivityResult
        runCatching { context.contentResolver.openOutputStream(uri)?.use { it.write(zip) } }
    }
    val open = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        for (uri in uris) {
            val bytes = runCatching { context.contentResolver.openInputStream(uri)?.use { s -> s.readAtMost(PackLimits.TOTAL + 1) } }.getOrNull() ?: continue
            val name = uri.lastPathSegment.orEmpty()
            val r = if (name.endsWith(".json", ignoreCase = true)) runCatching { Json.parse(String(bytes)) as? Map<String, Any?> }.getOrNull()?.let { engine.addManifest(it) } ?: engine.add(bytes)
                else engine.add(bytes)
            added(r)
        }
    }

    val used = rows.filter { it.usedHere || it.id == Look.STILL_ID }
    val unused = rows.filter { !it.usedHere && it.id != Look.STILL_ID }
    Column(modifier.fillMaxWidth().onPlaced { place.page = it }.pointerInput(packs) {
        // A finger on the page moves it from here on.
        awaitEachGesture { awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial); packs.held = null }
    }) {
        // Which one wins is a question only once there are two to choose from; Still is always under them.
        val several = used.count { it.id != Look.STILL_ID } > 1
        BasicText(stringResource(if (several) R.string.still_packs_note else R.string.still_packs_note_first), Modifier.padding(start = 22.dp, end = 22.dp, top = 4.dp), style = noteStyle())
        SettingsGroup(null) {
            SwitchRow(StillGlyph.Sync, stringResource(R.string.still_packs_follow), followLine(engine.follow, sync), engine.follow) { engine.follow = it }
        }
        Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(top = 20.dp)) {
            if (several) SectionTitle(stringResource(R.string.still_packs_list))
            ReorderList(packs, used, toasts, hooks, onRequired = { required = it; requiredThen = null }, onColor = { id, o -> color = id to o }, onShare = { p -> sharing = p.id; save.launch("${p.id}-${p.version}.stillpack") })
        }
        val available = engine.available()
        if (available.isNotEmpty()) {
            SettingsGroup(stringResource(R.string.still_packs_available), stringResource(R.string.still_packs_available_line)) {
                available.forEachIndexed { i, p ->
                    if (i > 0) Hairline()
                    key(p.id) {
                        Box(Modifier.onPlaced { place.cards[p.id] = it }) {
                            SwitchRow(StillGlyph.Palette, p.name, p.description.ifBlank { null }, false) { if (p.asked) { place.hold(p.id); engine.setOn(p.id, true) } else { required = p.id; requiredThen = null } }
                        }
                    }
                }
            }
        }
        if (sync != null) MissingPacks(sync, packs.engine)
        if (unused.isNotEmpty()) {
            Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(top = 20.dp)) {
                var show by rememberSaveable { mutableStateOf(false) }
                Column(Modifier.fillMaxWidth().clip(rounded(16.dp)).background(th.c.text.copy(alpha = th.shape.emptySlotFill))) {
                    SettingsRow(StillGlyph.More, stringResource(R.string.still_packs_unused, unused.size), null, onClick = { show = !show }, chevron = false,
                        trailing = { GlyphIcon(StillGlyph.ChevronDown, th.c.muted, 16.dp, Modifier.graphicsLayer { rotationZ = if (show) 180f else 0f }) })
                }
                if (show) for (p in unused) key(p.id) {
                    Spacer(Modifier.height(10.dp))
                    PackCard(packs, p, toasts, hooks, onRequired = { required = it; requiredThen = null }, onColor = { id, o -> color = id to o }, onShare = { sharing = p.id; save.launch("${p.id}-${p.version}.stillpack") })
                }
            }
        }
        if (arrange) { LayoutGroup(packs, toasts, waiting = waiting); GesturesGroup(packs, toasts) }
        SettingsGroup(stringResource(R.string.still_packs_add)) {
            SettingsRow(StillGlyph.Plus, stringResource(R.string.still_packs_add_file), stringResource(R.string.still_packs_add_line), onClick = { open.launch(arrayOf("application/zip", "application/octet-stream", "application/json")) }, chevron = false)
            if (market?.open == true) {
                Hairline()
                SettingsRow(StillGlyph.Search, stringResource(R.string.still_packs_browse), stringResource(R.string.still_packs_browse_line), onClick = { browsing = !browsing }, tap = Tap.Tick, chevron = false,
                    trailing = { GlyphIcon(StillGlyph.ChevronDown, th.c.muted, 16.dp, Modifier.graphicsLayer { rotationZ = if (browsing) 180f else 0f }) })
            }
            // What was removed here has its Undo in the toast; a row only for what went another way (another device).
            for (r in engine.removed()) if (packs.removedHere[r.id] != r.at) {
                Hairline()
                SettingsRow(StillGlyph.Trash, stringResource(R.string.still_packs_removed, r.name), null) {
                    ActionPill(undo, { restore(r.id, r.name); Tactile.play(view, Tap.Confirm) }, height = 36.dp, compact = true)
                }
            }
        }
        if (market != null && browsing) MarketSection(market, packs, listing, loading, installed(), busy) { fromMarket(it) }
        // A polite line says where a moved pack landed.
        BasicText(packs.said, Modifier.semantics { liveRegion = LiveRegionMode.Polite }.size(1.dp), style = th.type.small.copy(color = th.c.text.copy(alpha = 0f)))
    }

    // Before a pack with required options first applies: those options. Continue turns it on; Cancel, back or
    // a tap outside leaves it in the list, off.
    val req = required
    val reqRow = req?.let { engine.row(it) }
    fun answer(on: Boolean) {
        val id = required ?: return
        required = null
        if (on) { place.hold(id); engine.setOn(id, true) }
        requiredThen?.invoke(on); requiredThen = null
    }
    Sheet(open = reqRow != null, onDismiss = { answer(false) }, footer = {
        Row(Modifier.fillMaxWidth().padding(horizontal = 22.dp, vertical = 12.dp)) {
            PillButton(stringResource(R.string.still_cancel), { answer(false) }, height = 48.dp, modifier = Modifier.weight(1f))
            Spacer(Modifier.width(8.dp))
            PillButton(stringResource(R.string.still_continue), { answer(true) }, filled = true, height = 48.dp, modifier = Modifier.weight(1f))
        }
    }) {
        val p = reqRow ?: return@Sheet
        Column(Modifier.fillMaxWidth().padding(horizontal = 22.dp)) {
            BasicText(p.name, style = th.type.heading.copy(color = th.c.text))
            BasicText(stringResource(R.string.still_packs_by, p.author ?: "", p.version ?: ""), Modifier.padding(top = 4.dp), style = noteStyle())
            if (p.description.isNotBlank()) BasicText(p.description, Modifier.padding(top = 10.dp), style = th.type.body.copy(color = th.c.text))
            BasicText(stringResource(R.string.still_packs_required), Modifier.padding(top = 14.dp, bottom = 10.dp), style = th.type.section.copy(color = th.c.muted))
        }
        Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp).clip(rounded(16.dp)).background(th.c.text.copy(alpha = th.shape.emptySlotFill))) {
            p.options.filter { it.required }.forEachIndexed { i, o ->
                if (i > 0) Hairline()
                OptionRowView(engine, p.id, o, toasts) { color = p.id to o }
            }
        }
    }

    // A pack with code: what it replaces and what it reaches, before it is added. Closing it any way adds nothing.
    ReviewSheet(review?.info, packs.engine, onCancel = {
        review?.let { r -> review = null; busy.remove(r.entry.id) }
    }, onAdd = {
        review?.let { r -> review = null; install(r.bytes, r.entry) }
    })

    val c = color
    ColorSheet(c != null, c?.second?.title ?: "", c?.second?.let { it.note ?: it.line.ifBlank { null } }, (c?.let { (id, o) -> engine.options(id).firstOrNull { it.key == o.key }?.value } as? String) ?: "",
        c?.second?.default as? String, { v -> c?.let { (id, o) -> engine.setOption(id, o.key, v)?.let { toasts.show(it) } } }, { color = null })
}


/** The packs, top first, Still last: a long press lifts one ([Reorder]). */
@Composable
private fun ReorderList(packs: PacksState, rows: List<PackRow>, toasts: StillToasts, hooks: CardHooks, onRequired: (String) -> Unit, onColor: (String, OptionRow) -> Unit, onShare: (PackRow) -> Unit) {
    val res = LocalContext.current.resources
    val movable = rows.count { it.canMove }
    Reorder(rows, { it.id }, { p, to -> packs.engine.move(p.id, to); packs.said = res.getString(R.string.still_packs_moved, p.name, to + 1, movable) }, gap = 10.dp, movable = { it.canMove }) { p, lifted, _ ->
        PackCard(packs, p, toasts, hooks, onRequired, onColor, { onShare(p) }, lifted = lifted)
    }
}

/** One pack as a card: its switch row, options, Parts, notes, actions. Still: one info row. */
@OptIn(ExperimentalLayoutApi::class, ExperimentalFoundationApi::class)
@Composable
private fun PackCard(packs: PacksState, p: PackRow, toasts: StillToasts, hooks: CardHooks, onRequired: (String) -> Unit, onColor: (String, OptionRow) -> Unit, onShare: () -> Unit, lifted: Boolean = false) {
    val th = LocalStill.current
    val view = LocalView.current
    val engine = packs.engine
    val res = LocalContext.current.resources
    val fill = if (lifted) th.c.slotLifted else th.c.text.copy(alpha = th.shape.emptySlotFill)
    val intoView = remember { BringIntoViewRequester() }
    LaunchedEffect(hooks.back.value) { if (hooks.back.value == p.id) { hooks.back.value = null; withFrameNanos { }; intoView.bringIntoView() } }
    val held = packs.held?.takeIf { it.id == p.id }
    LaunchedEffect(held) {
        while (held != null && packs.held === held) {
            val now = withFrameNanos { it }
            if (held.since == 0L) held.since = now
            if (now - held.since > HOLD_NS) packs.held = null else hooks.place.astray(held)?.let { intoView.bringIntoView(it) }
        }
    }
    Column(Modifier.fillMaxWidth().onPlaced { hooks.place.cards[p.id] = it }.bringIntoViewRequester(intoView).clip(rounded(16.dp)).background(fill)) {
        if (p.id == Look.STILL_ID) {
            InfoRow(StillGlyph.Theme, p.name, p.description.ifBlank { stringResource(R.string.still_packs_still_line) })
            return@Column
        }
        SettingsRow(StillGlyph.Palette, p.name, p.description.ifBlank { null }, onClick = {
            if (!p.on && engine.row(p.id)?.asked == false) onRequired(p.id) else { hooks.place.hold(p.id); engine.setOn(p.id, !p.on) }
        }, switch = p.on) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                if (p.on) for (s in p.swatches) {
                    val c = cssColor(s) ?: continue
                    Box(Modifier.padding(end = 4.dp).size(12.dp).clip(CircleShape).background(c))
                }
                if (p.on && p.swatches.isNotEmpty()) Spacer(Modifier.width(6.dp))
                StillSwitch(p.on)
            }
        }
        val shown = p.options.filter { !it.more }
        val more = p.options.filter { it.more }
        for (o in shown) { Hairline(); OptionRowView(engine, p.id, o, toasts) { onColor(p.id, o) } }
        if (more.isNotEmpty()) {
            Hairline()
            MoreSettings(null) { more.forEachIndexed { i, o -> if (i > 0) Hairline(); OptionRowView(engine, p.id, o, toasts) { onColor(p.id, o) } } }
        }
        // Parts only when there is a choice: one part off is the pack off.
        if (p.parts.size > 1) {
            Hairline()
            SettingsRow(null, stringResource(R.string.still_packs_parts), null)
            FlowRow(Modifier.padding(start = 52.dp, end = 12.dp, bottom = 14.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                for (part in p.parts) Chip(partWord(part.part), part.on, enabled = !part.later) { engine.setPart(p.id, part.part, !part.on) }
            }
            if (p.parts.any { it.later }) BasicText(stringResource(R.string.still_packs_modules_later), Modifier.padding(start = 52.dp, end = 16.dp, bottom = 12.dp), style = noteStyle())
        }
        val lines = p.notes.toMutableList()
        if (p.left.isNotEmpty()) lines += pluralStringResource(R.plurals.still_packs_left_out, p.left.size, p.left.size)
        if (lines.isNotEmpty()) {
            Hairline()
            var why by rememberSaveable(p.id) { mutableStateOf(false) }
            // Why something was left out is a warning: no pack redraws it.
            Trusted { LeftOut(p, lines, why) { why = !why } }
        }
        if (p.canRemove) {
            Hairline()
            Row(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                val modules = p.parts.any { it.part == "modules" }
                if (modules) CheckNumber(p.code, Modifier.weight(1f)) else Spacer(Modifier.weight(1f))
                hooks.updates[p.id]?.let { up ->
                    PillButton(stringResource(R.string.still_packs_update_to, up.to), { hooks.onUpdate(up.entry) }, filled = true, height = 36.dp, enabled = p.id !in hooks.busy)
                    Spacer(Modifier.width(8.dp))
                }
                PillButton(stringResource(R.string.still_packs_share), onShare, height = 36.dp)
                Spacer(Modifier.width(8.dp))
                PillButton(stringResource(R.string.still_packs_remove), {
                    if (packs.remove(p.id)) {
                        Tactile.play(view, Tap.Confirm)
                        hooks.onRemoved()
                        toasts.show(res.getString(R.string.still_packs_removed, p.name), res.getString(R.string.still_undo)) { hooks.onRestore(p.id, p.name) }
                    }
                }, height = 36.dp, danger = true, enabled = !hooks.closing)
            }
        }
    }
}

/** What was left out of a pack, or falls back to Still, and why under a fold. */
@Composable
private fun LeftOut(p: PackRow, lines: List<String>, why: Boolean, onWhy: () -> Unit) {
    val th = LocalStill.current
    Column(Modifier.padding(start = 52.dp, end = 16.dp, top = 10.dp, bottom = 10.dp)) {
        BasicText(lines.joinToString(". ") + ".", style = noteStyle())
        if (p.left.isNotEmpty()) {
            BasicText(stringResource(R.string.still_packs_why), Modifier.padding(top = 6.dp).clip(rounded(8.dp)).clickable(role = Role.Button) { onWhy() }.padding(vertical = 4.dp),
                style = th.type.small.copy(color = th.c.text, fontWeight = FontWeight(600)))
            if (why) for (d in p.left) Row(Modifier.padding(top = 6.dp)) {
                GlyphIcon(StillGlyph.Alert, th.c.muted, 14.dp, Modifier.padding(top = 2.dp))
                Spacer(Modifier.width(8.dp))
                BasicText(androidx.compose.ui.text.buildAnnotatedString {
                    pushStyle(androidx.compose.ui.text.SpanStyle(fontWeight = FontWeight(600))); append(d.thing); pop(); append(" "); append(d.why)
                }, style = noteStyle())
            }
            // Paths and exact reasons, for whoever makes the pack.
            if (why) {
                var authors by rememberSaveable(p.id) { mutableStateOf(false) }
                BasicText(stringResource(R.string.still_packs_authors), Modifier.padding(top = 8.dp).clip(rounded(8.dp)).clickable(role = Role.Button) { authors = !authors }.padding(vertical = 4.dp), style = noteStyle())
                if (authors) androidx.compose.foundation.text.selection.SelectionContainer {
                    Column { for (d in p.left) BasicText("${d.where} ${d.reason}", Modifier.padding(top = 6.dp), style = noteStyle().copy(fontFamily = FontFamily.Monospace)) }
                }
            }
        }
    }
}

/** What a pack writes about itself as one short line: no line breaks, nothing unseen that turns text around. */
internal fun plainLine(v: String?, max: Int): String {
    val s = v.orEmpty().replace(Regex("[\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}\\s\u115f\u1160\u3164\uffa0]+"), " ").trim()
    return if (s.length > max) "${s.take(max - 1).trimEnd()}\u2026" else s
}

/** The code a pack's modules are known by, with a word for what it is for: two devices that show the same number run the same code. */
@Composable
private fun CheckNumber(code: String?, modifier: Modifier) {
    val th = LocalStill.current
    Column(modifier) {
        BasicText(stringResource(R.string.still_packs_check_number), style = th.type.small.copy(color = th.c.muted))
        BasicText(PackZip.shortPrint(code), style = th.type.small.copy(color = th.c.muted, fontFamily = FontFamily.Monospace))
    }
}

/**
 * The question about the code of a pack that is here, for the kit that runs it (nothing asks it on a phone yet:
 * a pack with modules counts without them). It stays as it was drawn while the pack changes under it (a sync, another
 * screen), and a yes holds for exactly that. Changed meanwhile, nothing is allowed: it says so and shows the new pack.
 */
@Composable
internal fun ReviewHere(id: String?, engine: StillPacks, onClose: () -> Unit, onYes: (String) -> Unit) {
    var shown by remember(id) { mutableStateOf(id?.let(engine::review)) }
    var again by remember(id) { mutableStateOf(false) }
    ReviewSheet(shown, engine, arrived = true, onCancel = onClose, again = again) {
        if (id == null) return@ReviewSheet
        if (engine.approve(id, shown?.code.orEmpty())) { onClose(); onYes(id) }
        else { shown = engine.review(id); again = true; if (shown == null) onClose() }
    }
}

/**
 * Before a pack with code is added: who made it, what it replaces, what it reaches. Always in
 * Still's own look ([Trusted]): the pack it asks about may be the one that is on. [arrived]: it is
 * here already, and only its code is asked about.
 */
@Composable
internal fun ReviewSheet(info: InspectResult?, engine: StillPacks, arrived: Boolean = false, onCancel: () -> Unit, again: Boolean = false, onAdd: () -> Unit) = Trusted(sheet = true) {
    val th = LocalStill.current
    // Asked again: Turn on rests a second, so a second tap meant for the first question never answers this one.
    var rested by remember(info) { mutableStateOf(!again) }
    LaunchedEffect(info) { if (again) { delay(1000); rested = true } }
    Sheet(open = info != null, onDismiss = onCancel, footer = {
        Row(Modifier.fillMaxWidth().padding(horizontal = 22.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            CheckNumber(info?.code, Modifier.weight(1f))
            PillButton(stringResource(R.string.still_cancel), onCancel, height = 44.dp)
            Spacer(Modifier.width(8.dp))
            PillButton(stringResource(if (arrived) R.string.still_packs_turn_on else if (info?.installed != null) R.string.still_packs_update else R.string.still_packs_get), { if (rested) onAdd() }, filled = true, height = 44.dp, enabled = rested)
        }
    }) {
        if (info == null) return@Sheet
        // The author's own sentence, in quotation marks, so it never reads as Still's word; marks inside it become single ones.
        val what = plainLine(info.description, 140).replace(QUOTES, "'")
        Column(Modifier.fillMaxWidth().padding(horizontal = 22.dp)) {
            BasicText(plainLine(info.name, 40), style = th.type.heading.copy(color = th.c.text))
            BasicText(stringResource(R.string.still_packs_by, plainLine(info.author, 40), plainLine(info.version, 20)), Modifier.padding(top = 4.dp), style = noteStyle())
            if (again) BasicText(stringResource(R.string.still_packs_changed_meanwhile), Modifier.padding(top = 10.dp).semantics { liveRegion = LiveRegionMode.Polite }, style = th.type.body.copy(color = th.c.text))
            if (what.isNotEmpty()) BasicText(stringResource(R.string.still_packs_quote, what), Modifier.padding(top = 10.dp), style = th.type.body.copy(color = th.c.text))
            BasicText(stringResource(R.string.still_packs_has_code), Modifier.padding(top = 14.dp, bottom = 10.dp), style = th.type.section.copy(color = th.c.muted))
        }
        Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp).clip(rounded(16.dp)).background(th.c.text.copy(alpha = th.shape.emptySlotFill))) {
            info.modules.forEachIndexed { i, m ->
                if (i > 0) Hairline()
                val app = m.slot.substringBefore('.')
                val part = m.slot.substringAfter('.', "")
                InfoRow(StillGlyph.File, stringResource(R.string.still_packs_replaces, if (m.slot in engine.slotNames) engine.slotTitle(m.slot) else slotWord(part) ?: engine.slotTitle(m.slot), Market.appTitle(app)))
            }
            if (info.modules.isNotEmpty()) Hairline()
            val hosts = info.modules.flatMap { it.hosts }.distinct()
            InfoRow(StillGlyph.Globe, if (hosts.isEmpty()) stringResource(R.string.still_packs_reaches_nothing) else stringResource(R.string.still_packs_reaches, hosts.joinToString(", ")))
        }
        Column(Modifier.fillMaxWidth().padding(horizontal = 22.dp).padding(top = 12.dp)) {
            BasicText(stringResource(R.string.still_packs_code_stays_off), style = noteStyle())
            BasicText(stringResource(if (arrived) R.string.still_packs_arrived else R.string.still_packs_from_market), Modifier.padding(top = 6.dp), style = noteStyle())
        }
    }
}

private val QUOTES = Regex("[\"\u201c\u201d\u201e\u201f\u00ab\u00bb\uff02\u2033\u275d\u275e\u301d-\u301f]")

@Composable
private fun slotWord(part: String): String? = when (part) {
    "tabs" -> stringResource(R.string.still_packs_slot_tabs)
    "player" -> stringResource(R.string.still_packs_slot_player)
    "library" -> stringResource(R.string.still_packs_slot_library)
    "toast" -> stringResource(R.string.still_packs_slot_toast)
    "sheet" -> stringResource(R.string.still_packs_slot_sheet)
    "settings.rows" -> stringResource(R.string.still_packs_slot_settings_rows)
    else -> null
}

/** Browse packs: one quiet line when there is nothing to show (looking, offline, empty), then the packs, this app's first. */
@Composable
private fun MarketSection(market: MarketClient, packs: PacksState, listing: MarketList?, loading: Boolean, installed: Map<String, String>, busy: List<String>, onGet: (MarketEntry) -> Unit) {
    val entries = listing?.packs.orEmpty()
    val line = when {
        loading && entries.isEmpty() -> stringResource(R.string.still_packs_looking)
        listing?.line != null -> listing.line
        !loading && listing != null && entries.isEmpty() -> stringResource(R.string.still_packs_empty)
        else -> null
    }
    SettingsGroup(null) {
        if (line != null) BasicText(line, Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 14.dp).semantics { liveRegion = LiveRegionMode.Polite }, style = noteStyle())
        // Packs for this app first, the rest after, each in the index's order.
        entries.sortedByDescending { packs.engine.app in it.apps }.forEachIndexed { i, e ->
            if (i > 0 || line != null) Hairline()
            key(e.id) { MarketCard(market, packs, e, installed[e.id], e.id in busy) { onGet(e) } }
        }
    }
}

/** One pack of the marketplace: its preview, name and version, its words, who made it and its size, the apps, Has code; Add, Added or Update. */
@Composable
private fun MarketCard(market: MarketClient, packs: PacksState, e: MarketEntry, have: String?, working: Boolean, onGet: () -> Unit) {
    val th = LocalStill.current
    val engine = packs.engine
    val newer = have != null && Market.compareVersions(e.version, have) > 0
    var pic by remember(e.id) { mutableStateOf<ImageBitmap?>(null) }
    LaunchedEffect(e.id) {
        if (e.previews.isNotEmpty()) pic = withContext(Dispatchers.IO) {
            market.preview(e).takeIf { it.ok }?.bytes?.let { b -> runCatching { BitmapFactory.decodeByteArray(b, 0, b.size)?.asImageBitmap() }.getOrNull() }
        }
    }
    val size = if (e.size < 1024 * 1024) stringResource(R.string.still_packs_kb, maxOf(1, (e.size / 1024.0).roundToInt()))
        else stringResource(R.string.still_packs_mb, String.format(LocalContext.current.resources.configuration.locales[0], "%.1f", e.size / 1024.0 / 1024.0))
    val apps = if (Market.APPS.all { it in e.apps }) stringResource(R.string.still_packs_every_app)
        else stringResource(R.string.still_packs_works_in, PackText.andList(e.apps.map { Market.appTitle(it) }, engine.words.and))
    val label = stringResource(when { working -> R.string.still_packs_getting; newer -> R.string.still_packs_update; have != null -> R.string.still_packs_got; else -> R.string.still_packs_get })
    Row(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.width(64.dp).aspectRatio(8f / 5f).clip(rounded(8.dp)).background(th.c.text.copy(alpha = th.shape.emptySlotFill)), contentAlignment = Alignment.Center) {
            val p = pic
            if (p != null) Image(p, null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
            else BasicText(e.name.take(1), style = th.type.body.copy(color = th.c.muted, fontWeight = FontWeight(650)))
        }
        Spacer(Modifier.width(14.dp))
        Column(Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.Bottom) {
                BasicText(e.name, Modifier.weight(1f, fill = false), style = th.type.body.copy(color = th.c.text, fontWeight = FontWeight(560)))
                Spacer(Modifier.width(8.dp))
                BasicText(e.version, style = th.type.small.copy(color = th.c.muted))
            }
            val desc = e.description(engine.lang)
            if (desc.isNotBlank()) BasicText(desc, style = noteStyle())
            BasicText(stringResource(R.string.still_packs_made_by, e.author, size), style = noteStyle())
            BasicText(apps, style = noteStyle())
            if (e.modules) Trusted {
                Row(Modifier.padding(top = 2.dp), verticalAlignment = Alignment.CenterVertically) {
                    GlyphIcon(StillGlyph.Alert, th.c.text, 14.dp)
                    Spacer(Modifier.width(6.dp))
                    BasicText(stringResource(R.string.still_packs_has_code), style = noteStyle().copy(color = th.c.text))
                }
            }
        }
        Spacer(Modifier.width(SettingsGap))
        val action = "$label, ${e.name}"
        PillButton(label, onGet, filled = have == null || newer, height = 36.dp, enabled = !working && (have == null || newer), modifier = Modifier.semantics { contentDescription = action })
    }
}

/** One option as its row: a colour swatch, a slider, chips (or segments for more than three), or a switch. */
@Composable
private fun OptionRowView(engine: StillPacks, id: String, o: OptionRow, toasts: StillToasts, openColor: () -> Unit) {
    val note = o.note ?: o.line.ifBlank { null }
    fun set(v: Any?) { engine.setOption(id, o.key, v)?.let { toasts.error(it) } }
    when (o.type) {
        "color" -> ColorRow(null, o.title, note, cssColor(o.value as? String) ?: LocalStill.current.c.text, openColor)
        "number" -> {
            val unit = when (o.unit) { "%" -> " %"; null -> ""; else -> " ${o.unit}" }
            SliderRow(null, o.title, note, (o.value as Number).toFloat(), o.min!!.toFloat(), o.max!!.toFloat(), o.step?.toFloat(), (o.default as? Number)?.toFloat(),
                format = { v -> numberText(v) + unit }) { set(it.toDouble()) }
        }
        "choice" -> {
            val cs = o.choices ?: emptyList()
            ChipsRow(null, o.title, note, cs.map { it.title }, cs.indexOfFirst { it.value == o.value }) { set(cs[it].value) }
        }
        "list" -> ListRow(o.title, note, o.members.orEmpty(), (o.value as? List<*>).orEmpty().filterIsInstance<String>()) { set(it) }
        else -> SwitchRow(null, o.title, note, o.value == true) { set(it) }
    }
}

/** Reads at most [limit] bytes. InputStream.readNBytes needs Android 13; the kit runs from Android 12. */
private fun java.io.InputStream.readAtMost(limit: Int): ByteArray {
    val out = java.io.ByteArrayOutputStream()
    val buf = ByteArray(64 * 1024)
    var total = 0
    while (total < limit) {
        val n = read(buf, 0, minOf(buf.size, limit - total))
        if (n < 0) break
        out.write(buf, 0, n)
        total += n
    }
    return out.toByteArray()
}

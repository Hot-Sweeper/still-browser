// Packs in Compose: the engine bound to the app (its packs/ folder, device checks, the look
// as theme values, the pack font), the Packs row for Settings, Theme, and the Packs page
// (DESIGN.md, Packs; the web's StillUI.packsPage).
package app.still.kit

import android.content.Context
import android.graphics.Paint
import android.graphics.Typeface
import android.media.MediaDataSource
import android.media.MediaMetadataRetriever
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectDragGesturesAfterLongPress
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex
import app.still.kit.packs.Json
import app.still.kit.packs.Look
import app.still.kit.packs.OptionRow
import app.still.kit.packs.PackChecks
import app.still.kit.packs.PackLimits
import app.still.kit.packs.PackRow
import app.still.kit.packs.PackZip
import app.still.kit.packs.FolderPackStore
import app.still.kit.packs.PackText
import app.still.kit.packs.StillPacks
import kotlinx.coroutines.launch
import java.io.File
import kotlin.math.roundToInt

/** What only the device can check: a font's letters (Android's own font loader) and a sound's length. */
class AndroidPackChecks(private val context: Context) : PackChecks {
    override fun fontCovers(bytes: ByteArray, letters: String): Boolean {
        val f = File(context.cacheDir, "still-pack-check-${System.nanoTime()}")
        return try {
            f.writeBytes(bytes)
            val tf = Typeface.Builder(f).build() ?: return false
            if (tf == Typeface.DEFAULT) return false
            val paint = Paint().apply { typeface = tf }
            letters.all { paint.hasGlyph(it.toString()) }
        } catch (_: Exception) { false } finally { f.delete() }
    }

    override fun soundSeconds(bytes: ByteArray): Double {
        val r = MediaMetadataRetriever()
        return try {
            r.setDataSource(object : MediaDataSource() {
                override fun readAt(position: Long, buffer: ByteArray, offset: Int, size: Int): Int {
                    if (position >= bytes.size) return -1
                    val n = minOf(size.toLong(), bytes.size - position).toInt()
                    System.arraycopy(bytes, position.toInt(), buffer, offset, n)
                    return n
                }
                override fun getSize() = bytes.size.toLong()
                override fun close() {}
            })
            (r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toDoubleOrNull() ?: Double.POSITIVE_INFINITY) / 1000.0
        } catch (_: Exception) { Double.POSITIVE_INFINITY } finally { r.release() }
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
    private val off = engine.on { e ->
        version++
        if ("look" in e.changed) { look = StillLook.of(engine.look()); font = loadFont() }
    }

    init { font = loadFont() }

    private fun loadFont(): FontFamily? {
        val f = engine.font() ?: return null
        return runCatching {
            val dir = File(context.cacheDir, "still-pack-fonts").apply { mkdirs() }
            val file = File(dir, "${PackZip.sha256(f.bytes).take(24)}.${f.path.substringAfterLast('.')}")
            if (!file.isFile) file.writeBytes(f.bytes)
            FontFamily(Font(file, FontWeight.Normal), Font(file, FontWeight(560)), Font(file, FontWeight(600)), Font(file, FontWeight(650)))
        }.getOrNull()
    }

    internal fun dispose() = off()
}

/**
 * The app's packs, kept in its private files/packs/ (PACK-FORMAT.md, Where packs live).
 * [contract]: the app's contract JSON (layouts, settings, images), null for the defaults.
 */
@Composable
fun rememberStillPacks(app: String, appName: String, form: String = "phone", contract: String? = null): PacksState {
    val context = LocalContext.current.applicationContext
    val lang = LocalContext.current.resources.configuration.locales[0].language
    // The engine speaks the app's language; a new language makes a new engine (as on the web).
    val state = remember(app, lang) {
        val c = contract?.let { runCatching { Json.parse(it) as? Map<String, Any?> }.getOrNull() }
        PacksState(StillPacks(app, appName, form, c, FolderPackStore(File(context.filesDir, "packs")), lang, AndroidPackChecks(context)), context)
    }
    state.engine.setForm(form)
    DisposableEffect(state) { onDispose { state.dispose() } }
    return state
}

/** Settings, Theme: the Packs row, its note naming what is on ("Ember, Calm and Still"). */
@Composable
fun PacksRow(packs: PacksState, onOpen: () -> Unit) {
    packs.version
    SettingsRow(StillGlyph.Palette, stringResource(R.string.still_packs), packs.engine.describe(), onClick = onOpen)
}

@Composable
private fun partWord(part: String) = stringResource(when (part) {
    "look" -> R.string.still_part_look
    "layouts" -> R.string.still_part_layouts
    "settings" -> R.string.still_part_settings
    "images" -> R.string.still_part_images
    "sounds" -> R.string.still_part_sounds
    else -> R.string.still_part_modules
})

/**
 * The Packs page's content, for the app's own page chrome (title, back): Follow shared
 * packs, the list where the top wins (each pack a card: its switch row with swatches, its
 * options, Parts, notes with a Why fold, Share and Remove), packs not used here under a
 * fold, and Add from file with Undo for packs removed in the last ten minutes. A long press
 * lifts a pack to move it; TalkBack has Move up and Move down. [toasts]: where the page's
 * short notes go.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun PacksPage(packs: PacksState, toasts: StillToasts, modifier: Modifier = Modifier) {
    val th = LocalStill.current
    val view = LocalView.current
    val context = LocalContext.current
    val engine = packs.engine
    packs.version
    val rows = engine.list()
    var required by remember { mutableStateOf<String?>(null) }
    var requiredThen by remember { mutableStateOf<(() -> Unit)?>(null) }
    var color by remember { mutableStateOf<Pair<String, OptionRow>?>(null) }
    var sharing by remember { mutableStateOf<String?>(null) }
    val undo = stringResource(R.string.still_undo)
    val res = context.resources

    val save = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/zip")) { uri ->
        val id = sharing ?: return@rememberLauncherForActivityResult
        sharing = null
        if (uri == null) return@rememberLauncherForActivityResult
        val zip = engine.exportPack(id) ?: return@rememberLauncherForActivityResult
        runCatching { context.contentResolver.openOutputStream(uri)?.use { it.write(zip) } }
    }
    val open = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        for (uri in uris) {
            val bytes = runCatching { context.contentResolver.openInputStream(uri)?.use { s -> s.readNBytes(PackLimits.TOTAL + 1) } }.getOrNull() ?: continue
            val name = uri.lastPathSegment.orEmpty()
            val r = if (name.endsWith(".json", ignoreCase = true)) runCatching { Json.parse(String(bytes)) as? Map<String, Any?> }.getOrNull()?.let { engine.addManifest(it) } ?: engine.add(bytes)
                else engine.add(bytes)
            if (!r.ok) { Tactile.play(view, Tap.Reject); toasts.show(res.getString(R.string.still_packs_not_added, r.reason ?: "")); continue }
            Tactile.play(view, Tap.Confirm)
            val id = r.id!!
            val say = {
                val row = engine.list().firstOrNull { it.id == id }
                if (r.updated) toasts.show(res.getString(R.string.still_packs_updated, r.name, row?.version ?: ""))
                else toasts.undoable(res.getString(R.string.still_packs_added, r.name, r.summary), undo, { engine.remove(id) })
            }
            if (r.required.isNotEmpty()) { required = id; requiredThen = say } else say()
        }
    }

    val used = rows.filter { it.usedHere || it.id == Look.STILL_ID }
    val unused = rows.filter { !it.usedHere && it.id != Look.STILL_ID }
    Column(modifier.fillMaxWidth()) {
        BasicText(stringResource(R.string.still_packs_note), Modifier.padding(start = 22.dp, end = 22.dp, top = 4.dp), style = noteStyle())
        SettingsGroup(null) {
            SwitchRow(StillGlyph.Sync, stringResource(R.string.still_packs_follow), stringResource(R.string.still_packs_follow_line), engine.follow) { engine.follow = it }
        }
        Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(top = 20.dp)) {
            SectionTitle(stringResource(R.string.still_packs_list))
            ReorderList(packs, used, toasts, onRequired = { required = it; requiredThen = null }, onColor = { id, o -> color = id to o }, onShare = { p -> sharing = p.id; save.launch("${p.id}-${p.version}.stillpack") })
        }
        if (unused.isNotEmpty()) {
            Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(top = 20.dp)) {
                var show by rememberSaveable { mutableStateOf(false) }
                Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(th.c.text.copy(alpha = th.shape.emptySlotFill))) {
                    SettingsRow(StillGlyph.More, stringResource(R.string.still_packs_unused, unused.size), null, onClick = { show = !show }, chevron = false,
                        trailing = { GlyphIcon(StillGlyph.ChevronDown, th.c.muted, 16.dp, Modifier.graphicsLayer { rotationZ = if (show) 180f else 0f }) })
                }
                if (show) for (p in unused) key(p.id) {
                    Spacer(Modifier.height(10.dp))
                    PackCard(packs, p, toasts, onRequired = { required = it; requiredThen = null }, onColor = { id, o -> color = id to o }, onShare = { sharing = p.id; save.launch("${p.id}-${p.version}.stillpack") })
                }
            }
        }
        SettingsGroup(stringResource(R.string.still_packs_add)) {
            SettingsRow(StillGlyph.Plus, stringResource(R.string.still_packs_add_file), stringResource(R.string.still_packs_add_line), onClick = { open.launch(arrayOf("application/zip", "application/octet-stream", "application/json")) }, chevron = false)
            for (r in engine.removed()) {
                Hairline()
                SettingsRow(StillGlyph.Trash, stringResource(R.string.still_packs_removed, r.name), null) {
                    ActionPill(undo, { engine.restore(r.id); Tactile.play(view, Tap.Confirm) }, height = 36.dp, compact = true)
                }
            }
        }
        // A polite line says where a moved pack landed.
        BasicText(packs.said, Modifier.semantics { liveRegion = LiveRegionMode.Polite }.size(1.dp), style = th.type.small.copy(color = th.c.text.copy(alpha = 0f)))
    }

    // Before a pack with required options first applies: those options, and Continue. Closing it any way keeps them.
    val req = required
    val reqRow = req?.let { id -> rows.firstOrNull { it.id == id } }
    Sheet(open = reqRow != null, onDismiss = {
        val id = required ?: return@Sheet
        required = null
        engine.setOn(id, true)
        requiredThen?.invoke(); requiredThen = null
    }, footer = {
        PillButton(stringResource(R.string.still_continue), {
            val id = required ?: return@PillButton
            required = null
            engine.setOn(id, true)
            requiredThen?.invoke(); requiredThen = null
        }, filled = true, height = 48.dp, modifier = Modifier.fillMaxWidth().padding(horizontal = 22.dp, vertical = 12.dp))
    }) {
        val p = reqRow ?: return@Sheet
        Column(Modifier.fillMaxWidth().padding(horizontal = 22.dp)) {
            BasicText(p.name, style = th.type.heading.copy(color = th.c.text))
            BasicText(stringResource(R.string.still_packs_by, p.author ?: "", p.version ?: ""), Modifier.padding(top = 4.dp), style = noteStyle())
            if (p.description.isNotBlank()) BasicText(p.description, Modifier.padding(top = 10.dp), style = th.type.body.copy(color = th.c.text))
            BasicText(stringResource(R.string.still_packs_required), Modifier.padding(top = 14.dp, bottom = 10.dp), style = th.type.section.copy(color = th.c.muted))
        }
        Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp).clip(RoundedCornerShape(16.dp)).background(th.c.text.copy(alpha = th.shape.emptySlotFill))) {
            p.options.filter { it.required }.forEachIndexed { i, o ->
                if (i > 0) Hairline()
                OptionRowView(engine, p.id, o, toasts) { color = p.id to o }
            }
        }
    }

    val c = color
    ColorSheet(c != null, c?.second?.title ?: "", c?.second?.let { it.note ?: it.line.ifBlank { null } }, (c?.let { (id, o) -> engine.options(id).firstOrNull { it.key == o.key }?.value } as? String) ?: "",
        c?.second?.default as? String, { v -> c?.let { (id, o) -> engine.setOption(id, o.key, v)?.let { toasts.show(it) } } }, { color = null })
}


/**
 * The packs, top first, Still last. A long press lifts a pack: it follows the finger 1:1,
 * the others make room on Still's ease with a tick at each new place, and on release it
 * settles on the DROP spring before the list takes the new order.
 */
@Composable
private fun ReorderList(packs: PacksState, rows: List<PackRow>, toasts: StillToasts, onRequired: (String) -> Unit, onColor: (String, OptionRow) -> Unit, onShare: (PackRow) -> Unit) {
    val th = LocalStill.current
    val m = th.motion
    val view = LocalView.current
    val scope = rememberCoroutineScope()
    val heights = remember { mutableStateMapOf<String, Int>() }
    var lifted by remember { mutableStateOf<String?>(null) }
    var dy by remember { mutableFloatStateOf(0f) }
    var target by remember { mutableIntStateOf(-1) }
    val settle = remember { Animatable(0f) }
    val gap = with(androidx.compose.ui.platform.LocalDensity.current) { 10.dp.toPx() }
    val movable = rows.filter { it.canMove }
    val res = LocalContext.current.resources
    fun place(from: Int, offset: Float): Int {
        // Where the lifted pack's middle is now, among the others' middles.
        var at = from
        val h = (heights[movable[from].id] ?: 0) + gap
        if (offset > 0) { var run = 0f; for (i in from + 1 until movable.size) { run += (heights[movable[i].id] ?: 0) + gap; if (offset > run - ((heights[movable[i].id] ?: 0) + gap) / 2f) at = i } }
        else { var run = 0f; for (i in from - 1 downTo 0) { run += (heights[movable[i].id] ?: 0) + gap; if (-offset > run - ((heights[movable[i].id] ?: 0) + gap) / 2f) at = i } }
        return at.also { if (h < 0) error("") }
    }
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        rows.forEachIndexed { index, p ->
            key(p.id) {
                val from = movable.indexOfFirst { it.id == lifted }
                val shift = if (lifted != null && lifted != p.id && p.canMove && from >= 0 && target >= 0) {
                    val me = movable.indexOfFirst { it.id == p.id }
                    val lh = ((heights[lifted!!] ?: 0) + gap)
                    when {
                        from < target && me in (from + 1)..target -> -lh
                        from > target && me in target until from -> lh
                        else -> 0f
                    }
                } else 0f
                val shown by androidx.compose.animation.core.animateFloatAsState(shift, tween(m.liftMs, easing = m.ease), label = "room")
                val mine = lifted == p.id
                val moveUp = stringResource(R.string.still_packs_move_up)
                val moveDown = stringResource(R.string.still_packs_move_down)
                val i = movable.indexOfFirst { it.id == p.id }
                Box(
                    Modifier.fillMaxWidth().zIndex(if (mine) 1f else 0f)
                        .onSizeChanged { heights[p.id] = it.height }
                        .graphicsLayer {
                            translationY = if (mine) dy + settle.value else shown
                            val s = if (mine) th.shape.liftScale else 1f
                            scaleX = s; scaleY = s
                        }
                        .then(if (!p.canMove) Modifier else Modifier.semantics {
                            customActions = listOfNotNull(
                                if (i > 0) CustomAccessibilityAction(moveUp) { packs.engine.move(p.id, i - 1); true } else null,
                                if (i < movable.size - 1) CustomAccessibilityAction(moveDown) { packs.engine.move(p.id, i + 1); true } else null,
                            )
                        }.pointerInput(p.id, movable.size) {
                            detectDragGesturesAfterLongPress(
                                onDragStart = { lifted = p.id; dy = 0f; target = movable.indexOfFirst { it.id == p.id }; Tactile.play(view, Tap.Lift); scope.launch { settle.snapTo(0f) } },
                                onDrag = { c, d ->
                                    c.consume()
                                    dy += d.y
                                    val f = movable.indexOfFirst { it.id == p.id }
                                    val t = place(f, dy)
                                    if (t != target) { target = t; Tactile.play(view, Tap.Tick) }
                                },
                                onDragEnd = {
                                    val f = movable.indexOfFirst { it.id == p.id }
                                    val t = target
                                    // Where its new place is, from where it was lifted.
                                    var to = 0f
                                    if (t > f) for (k in f + 1..t) to += (heights[movable[k].id] ?: 0) + gap
                                    if (t < f) for (k in t until f) to -= (heights[movable[k].id] ?: 0) + gap
                                    scope.launch {
                                        settle.snapTo(0f)
                                        val start = dy
                                        settle.animateTo(to - start, m.dropSpring.spec())
                                        lifted = null; dy = 0f; target = -1; settle.snapTo(0f)
                                        if (t != f && t >= 0) {
                                            packs.engine.move(p.id, t)
                                            packs.said = res.getString(R.string.still_packs_moved, p.name, t + 1, movable.size)
                                        }
                                    }
                                },
                                onDragCancel = { scope.launch { settle.animateTo(-dy, m.dropSpring.spec()); lifted = null; dy = 0f; target = -1; settle.snapTo(0f) } },
                            )
                        }),
                ) {
                    PackCard(packs, p, toasts, onRequired, onColor, { onShare(p) }, lifted = mine)
                }
            }
        }
    }
}

/** One pack as a card: its switch row, options, Parts, notes, actions. Still: one info row. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun PackCard(packs: PacksState, p: PackRow, toasts: StillToasts, onRequired: (String) -> Unit, onColor: (String, OptionRow) -> Unit, onShare: () -> Unit, lifted: Boolean = false) {
    val th = LocalStill.current
    val view = LocalView.current
    val engine = packs.engine
    val res = LocalContext.current.resources
    val fill = if (lifted) th.c.slotLifted else th.c.text.copy(alpha = th.shape.emptySlotFill)
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(fill)) {
        if (p.id == Look.STILL_ID) {
            InfoRow(StillGlyph.Theme, p.name, p.description.ifBlank { stringResource(R.string.still_packs_still_line) })
            return@Column
        }
        SettingsRow(null, p.name, p.description.ifBlank { null }, onClick = {
            val now = engine.list().firstOrNull { it.id == p.id }
            if (!p.on && now?.asked == false) onRequired(p.id) else engine.setOn(p.id, !p.on)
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
            Column(Modifier.padding(start = 52.dp, end = 16.dp, top = 10.dp, bottom = 10.dp)) {
                BasicText(lines.joinToString(". ") + ".", style = noteStyle())
                if (p.left.isNotEmpty()) {
                    BasicText(stringResource(R.string.still_packs_why), Modifier.padding(top = 6.dp).clip(RoundedCornerShape(8.dp)).clickable(role = Role.Button) { why = !why }.padding(vertical = 4.dp),
                        style = th.type.small.copy(color = th.c.text, fontWeight = FontWeight(600)))
                    if (why) for (d in p.left) Row(Modifier.padding(top = 6.dp)) {
                        GlyphIcon(StillGlyph.Alert, th.c.muted, 14.dp, Modifier.padding(top = 2.dp))
                        Spacer(Modifier.width(8.dp))
                        BasicText(androidx.compose.ui.text.buildAnnotatedString {
                            pushStyle(androidx.compose.ui.text.SpanStyle(fontWeight = FontWeight(600))); append(d.where); pop(); append(" "); append(d.reason)
                        }, style = noteStyle())
                    }
                }
            }
        }
        if (p.canRemove) {
            Hairline()
            Row(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                val modules = p.parts.any { it.part == "modules" }
                BasicText(if (modules) PackZip.shortPrint(p.fingerprint) else "", Modifier.weight(1f), style = th.type.small.copy(color = th.c.muted, fontFamily = FontFamily.Monospace))
                PillButton(stringResource(R.string.still_packs_share), onShare, height = 36.dp)
                Spacer(Modifier.width(8.dp))
                PillButton(stringResource(R.string.still_packs_remove), {
                    if (engine.remove(p.id)) {
                        Tactile.play(view, Tap.Confirm)
                        toasts.show(res.getString(R.string.still_packs_removed, p.name), res.getString(R.string.still_undo)) { engine.restore(p.id) }
                    }
                }, height = 36.dp, danger = true)
            }
        }
    }
}

/** One option as its row: a colour swatch, a slider, chips (or segments for more than three), or a switch. */
@Composable
private fun OptionRowView(engine: StillPacks, id: String, o: OptionRow, toasts: StillToasts, openColor: () -> Unit) {
    val note = o.note ?: o.line.ifBlank { null }
    fun set(v: Any?) { engine.setOption(id, o.key, v)?.let { toasts.show(it) } }
    when (o.type) {
        "color" -> ColorRow(null, o.title, note, cssColor(o.value as? String) ?: LocalStill.current.c.text, openColor)
        "number" -> {
            val unit = when (o.unit) { "%" -> " %"; null -> ""; else -> " ${o.unit}" }
            SliderRow(null, o.title, note, (o.value as Number).toFloat(), o.min!!.toFloat(), o.max!!.toFloat(), o.step?.toFloat(), (o.default as? Number)?.toFloat(),
                format = { v -> "${((v * 10000).roundToInt() / 10000f).let { if (it == it.toInt().toFloat()) it.toInt().toString() else it.toString() }}$unit" }) { set(it.toDouble()) }
        }
        "choice" -> {
            val cs = o.choices ?: emptyList()
            ChipsRow(null, o.title, note, cs.map { it.title }, cs.indexOfFirst { it.value == o.value }) { set(cs[it].value) }
        }
        else -> SwitchRow(null, o.title, note, o.value == true) { set(it) }
    }
}

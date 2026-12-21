// What's new (DESIGN.md, What's new): what an update changed, shown once the first time
// the new version opens and again from Settings, Updates. A release carries whatsnew.json:
// { version, date, summary, new: [{ title, line, media?: { src, alt, kind }, demo?: "switch" }],
//   changed: [{ title, was, now, line }], removed: [{ title, line }] }
// Words may come per language: { "de": { "title": ... } } inside an item.
package app.still.kit

import android.content.Context
import android.graphics.BitmapFactory
import android.widget.VideoView
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import app.still.kit.packs.Json
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File

data class WhatsNewNotes(
    val version: String,
    val date: String,
    val summary: String,
    val new: List<Item>,
    val changed: List<Change>,
    val removed: List<Item>,
) {
    /** A picture or a silent clip beside a feature: a file kept with the notes. */
    data class Media(val file: File, val alt: String, val video: Boolean)
    /** [demo]: a built-in trial ("switch"); never code from the notes. */
    data class Item(val title: String, val line: String, val media: Media? = null, val demo: String? = null)
    data class Change(val title: String, val was: String, val now: String, val line: String)

    val isEmpty get() = new.isEmpty() && changed.isEmpty() && removed.isEmpty() && summary.isBlank()

    companion object {
        private val MEDIA = Regex("[A-Za-z0-9][A-Za-z0-9._-]{0,80}\\.(jpg|jpeg|png|webp|mp4|webm)")
        private val DEMOS = setOf("switch")

        /** Reads notes; media sources are file names in [dir]. Null when it is not notes at all. */
        fun parse(json: String, dir: File?, language: String = "en"): WhatsNewNotes? {
            val o = runCatching { Json.parse(json) as? Map<*, *> }.getOrNull() ?: return null
            fun Map<*, *>.word(key: String): String = ((this[language] as? Map<*, *>)?.get(key) as? String) ?: (this[key] as? String) ?: ""
            fun items(key: String) = ((o[key] as? List<*>) ?: emptyList<Any?>()).filterIsInstance<Map<*, *>>().filter { it.word("title").isNotBlank() }
            fun media(m: Any?): Media? {
                if (m !is Map<*, *> || dir == null) return null
                val name = mediaName(m["src"] as? String ?: "") ?: return null
                val video = (m["kind"] as? String) == "video" || name.endsWith(".mp4") || name.endsWith(".webm")
                return File(dir, name).takeIf { it.isFile }?.let { Media(it, m["alt"] as? String ?: "", video) }
            }
            val notes = WhatsNewNotes(
                o["version"] as? String ?: "", o["date"] as? String ?: "", o.word("summary"),
                items("new").map { Item(it.word("title"), it.word("line"), media(it["media"]), (it["demo"] as? String)?.takeIf { d -> d in DEMOS }) },
                items("changed").map { Change(it.word("title"), it.word("was"), it.word("now"), it.word("line")) },
                items("removed").map { Item(it.word("title"), it.word("line")) },
            )
            return notes.takeIf { !it.isEmpty }
        }

        /** The name a media source may be kept under: a plain name beside whatsnew.json (or in whatsnew/), never above it. */
        fun mediaName(src: String): String? {
            val name = src.removePrefix("whatsnew/")
            return name.takeIf { MEDIA.matches(it) && !it.contains("..") }
        }

        /** The media sources a notes file names, for the updater to fetch beside it. */
        fun mediaSources(json: String): List<String> {
            val o = runCatching { Json.parse(json) as? Map<*, *> }.getOrNull() ?: return emptyList()
            return listOf("new", "changed").flatMap { k -> ((o[k] as? List<*>) ?: emptyList<Any?>()).mapNotNull { ((it as? Map<*, *>)?.get("media") as? Map<*, *>)?.get("src") as? String } }
                .filter { it.isNotBlank() && mediaName(it) != null }
        }
    }
}

/**
 * The kept notes, per version, in filesDir/whatsnew/<versionCode>/ (the updater writes
 * whatsnew.json and its media there with the update), shown once per version.
 */
object WhatsNewStore {
    fun dir(context: Context, versionCode: Int) = File(context.filesDir, "whatsnew/$versionCode")

    /** This version's notes, when an update brought them. */
    fun current(context: Context, versionCode: Int): WhatsNewNotes? = runCatching {
        val dir = dir(context, versionCode)
        val file = File(dir, "whatsnew.json")
        if (!file.isFile) null else WhatsNewNotes.parse(file.readText(), dir, context.resources.configuration.locales[0].language)
    }.getOrNull()

    /**
     * The first open of a new version: its notes, once. Marked seen as it shows, so it never
     * comes back (also when the app is closed with the sheet open). Older notes are cleared.
     */
    fun due(context: Context, versionCode: Int): WhatsNewNotes? {
        val prefs = context.getSharedPreferences("still", Context.MODE_PRIVATE)
        if (prefs.getInt("whatsnew-seen", 0) >= versionCode) return null
        prefs.edit().putInt("whatsnew-seen", versionCode).apply()
        File(context.filesDir, "whatsnew").listFiles()?.filter { (it.name.toIntOrNull() ?: 0) < versionCode }?.forEach { it.deleteRecursively() }
        return current(context, versionCode)
    }
}

/**
 * The phone's What's new: the one sheet, leading with the first new feature (its picture,
 * clip or a working switch that changes nothing), the other features and changes folded
 * under their headings with counts, removals always shown with a red strike. Continue stays
 * in reach; a swipe down or to the right, Back or the scrim close it too. Parts rise in one
 * after another.
 */
@Composable
fun WhatsNewSheet(notes: WhatsNewNotes?, onClose: () -> Unit) {
    val last = remember { mutableStateOf<WhatsNewNotes?>(null) }
    if (notes != null) last.value = notes
    Sheet(open = notes != null, onDismiss = onClose, swipeAside = true, footer = {
        PillButton(stringResource(R.string.still_continue), onClose, filled = true, height = 48.dp, modifier = Modifier.fillMaxWidth().padding(horizontal = 22.dp, vertical = 12.dp))
    }) {
        last.value?.let { WhatsNewContent(it) }
    }
}

/** A part of the sheet rising in: 80 ms, then 45 ms after the one before, on the drawer curve; at once with reduced motion. */
@Composable
private fun Rise(i: Int, reduced: Boolean, content: @Composable () -> Unit) {
    val m = LocalStill.current.motion
    val k = remember { Animatable(if (reduced) 1f else 0f) }
    LaunchedEffect(Unit) { if (!reduced) k.animateTo(1f, tween(m.sheetEnterMs, delayMillis = 80 + i * 45, easing = m.easeDrawer)) }
    Box(Modifier.graphicsLayer { alpha = k.value; translationY = (1f - k.value) * 10.dp.toPx() }) { content() }
}

@Composable
private fun WhatsNewContent(notes: WhatsNewNotes) {
    val th = LocalStill.current
    val ty = th.type
    val view = LocalView.current
    val reduced = reducedMotion()
    var order = 0
    val next = { (order++).coerceAtMost(10) }
    val muted = ty.body.copy(color = th.c.muted, fontSize = ty.body.fontSize * 0.94f, lineHeight = ty.body.lineHeight * 0.98f)
    Column(Modifier.fillMaxWidth().padding(horizontal = 22.dp).padding(top = 8.dp, bottom = 6.dp).testTag("whatsnew"), verticalArrangement = Arrangement.spacedBy(22.dp)) {
        val lead = notes.new.firstOrNull()
        Rise(next(), reduced) {
            Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    BasicText(stringResource(R.string.still_wn_kicker), Modifier.weight(1f), style = ty.section.copy(color = th.c.muted))
                    if (notes.version.isNotBlank()) BasicText(notes.version, style = ty.section.copy(color = th.c.muted))
                }
                if (lead?.demo == "switch") {
                    // A real control with throwaway state: it never writes a setting.
                    var on by remember(notes.version) { mutableStateOf(false) }
                    val flip = { next: Boolean -> Tactile.play(view, Tactile.flip(next)); on = next }
                    Box(Modifier.fillMaxWidth().height(144.dp).clip(RoundedCornerShape(14.dp)).background(th.c.text.copy(alpha = th.shape.emptySlotFill))
                        .semantics { contentDescription = lead.title }
                        .toggleable(on, role = Role.Switch, onValueChange = flip), contentAlignment = Alignment.Center) {
                        Box(Modifier.graphicsLayer { scaleX = 2f; scaleY = 2f }) { StillSwitch(on, flip) }
                    }
                } else lead?.media?.let { ReleaseMedia(it, reduced) }
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    BasicText(lead?.title ?: notes.summary.ifBlank { stringResource(R.string.still_wn_kicker) }, Modifier.semantics { heading() },
                        style = ty.heading.copy(color = th.c.text, fontSize = 26.sp * ty.scale, lineHeight = 30.sp * ty.scale, letterSpacing = (-0.5).sp))
                    if (lead != null) lead.line.ifBlank { notes.summary }.takeIf { it.isNotBlank() }?.let { BasicText(it, style = muted) }
                }
            }
        }
        val groups = listOf(
            Triple(R.string.still_wn_new_more, notes.new.drop(1).map { WhatsNewNotes.Change(it.title, "", "", it.line) }, "new"),
            Triple(R.string.still_wn_changed, notes.changed, "changed"),
            Triple(R.string.still_wn_removed, notes.removed.map { WhatsNewNotes.Change(it.title, "", "", it.line) }, "removed"),
        )
        for ((label, items, kind) in groups) if (items.isNotEmpty()) Rise(next(), reduced) {
            Column(Modifier.testTag("wn-$kind")) {
                val fold = kind != "removed"
                var expanded by remember(notes, kind) { mutableStateOf(!fold) }
                Row(Modifier.fillMaxWidth().then(if (fold) Modifier.heightIn(min = 48.dp).clickable { expanded = !expanded } else Modifier), verticalAlignment = Alignment.CenterVertically) {
                    BasicText(stringResource(label), Modifier.weight(1f), style = ty.section.copy(color = th.c.text))
                    if (fold) {
                        BasicText(items.size.toString(), style = ty.body.copy(color = th.c.muted))
                        Box(Modifier.graphicsLayer { rotationZ = if (expanded) -90f else 90f }) { GlyphIcon(StillGlyph.ArrowRight, th.c.muted, 16.dp) }
                    }
                }
                if (expanded) for ((index, item) in items.withIndex()) Column(Modifier.fillMaxWidth().padding(vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    val struck = SpanStyle(textDecoration = TextDecoration.LineThrough)
                    BasicText(
                        if (kind == "removed") buildAnnotatedString { withStyle(struck.copy(color = th.danger)) { append(item.title) } } else buildAnnotatedString { append(item.title) },
                        style = ty.body.copy(color = th.c.text, fontWeight = FontWeight(600)),
                    )
                    if (kind == "changed" && (item.was.isNotBlank() || item.now.isNotBlank())) {
                        val wasWord = stringResource(R.string.still_wn_was, item.was)
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            if (item.was.isNotBlank()) BasicText(buildAnnotatedString { withStyle(struck) { append(item.was) } }, Modifier.weight(1f, fill = false).semantics { contentDescription = wasWord }, style = muted)
                            if (item.was.isNotBlank() && item.now.isNotBlank()) Box(Modifier.padding(horizontal = 6.dp)) { GlyphIcon(StillGlyph.ArrowRight, th.c.muted, 14.dp) }
                            if (item.now.isNotBlank()) BasicText(item.now, Modifier.weight(1f, fill = false), style = muted.copy(color = th.c.text))
                        }
                    }
                    if (kind == "new") notes.new[index + 1].media?.let { ReleaseMedia(it, reduced) }
                    if (item.line.isNotBlank()) BasicText(item.line, style = muted)
                }
            }
        }
    }
}

/** A picture, or a silent clip on a loop (a still frame with reduced motion). */
@Composable
private fun ReleaseMedia(media: WhatsNewNotes.Media, reduced: Boolean) {
    val shape = RoundedCornerShape(14.dp)
    val frame = Modifier.fillMaxWidth().aspectRatio(16f / 10f).clip(shape).semantics { contentDescription = media.alt }
    if (media.video) {
        AndroidView({ ctx ->
            VideoView(ctx).apply {
                setVideoPath(media.file.path)
                setOnPreparedListener { p -> p.isLooping = true; p.setVolume(0f, 0f); if (reduced) p.seekTo(0) else p.start() }
            }
        }, frame)
        return
    }
    val bitmap = produceState<ImageBitmap?>(null, media.file) {
        value = withContext(Dispatchers.IO) { runCatching { BitmapFactory.decodeFile(media.file.path)?.asImageBitmap() }.getOrNull() }
    }.value
    if (bitmap != null) Image(bitmap, media.alt, frame, contentScale = ContentScale.Fit)
}

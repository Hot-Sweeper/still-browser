package app.still.browser.ui

import android.graphics.BitmapFactory
import android.widget.VideoView
import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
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
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import app.still.browser.R
import app.still.browser.sync.WhatsNewItem
import app.still.browser.sync.WhatsNewMedia
import app.still.browser.sync.WhatsNewNotes
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * What's new, the phone's form of `StillUI.whatsNew` (ecosystem `ui/`): the
 * draggable bottom sheet with a muted "What's new", the version, one
 * feature to see or try with a green New
 * tag, then New, Changed and Removed rows. Colour always comes with a word
 * and a glyph. Parts rise in one after another; with reduced motion they
 * are simply there. Continue, a swipe down, Back or the scrim close it.
 */
@Composable
fun WhatsNewSheet(notes: WhatsNewNotes, onClose: () -> Unit) {
    val t = LocalStill.current
    val density = LocalDensity.current
    val view = LocalView.current
    val scope = rememberCoroutineScope()
    val reduced = android.provider.Settings.Global.getFloat(LocalContext.current.contentResolver, android.provider.Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f
    // 1 is fully down, 0 is up: the sheet rises on the drawer curve.
    val rise = remember { Animatable(1f) }
    var heightPx by remember { mutableIntStateOf(1) }
    var closing by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        if (reduced) rise.snapTo(0f) else rise.animateTo(0f, tween(StillTokens.sheetEnterMs, easing = StillTokens.easeDrawer))
    }
    fun close(velocity: Float = 0f) {
        if (closing) return
        closing = true
        scope.launch {
            if (reduced) rise.snapTo(1f) else rise.animateTo(1f, tween(StillTokens.sheetExitMs, easing = StillTokens.easeDrawer), initialVelocity = velocity / heightPx)
            onClose()
        }
    }
    BackHandler { close() }
    val drag = rememberDraggableState { dy -> scope.launch { rise.snapTo((rise.value + dy / heightPx).coerceIn(0f, 1f)) } }
    fun settle(velocity: Float) {
        // Shared sheet rule: closes past 35 % of its height or at 900 dp/s.
        val flick = with(density) { StillTokens.sheetCloseVelocity.dp.toPx() }
        if (rise.value > StillTokens.sheetCloseFraction || velocity > flick) close(velocity)
        else scope.launch { rise.animateTo(0f, StillTokens.dropSpring.spec()) }
    }

    val newColor = t.c.switchOn
    val changedColor = t.c.changed
    val removedColor = t.c.danger
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val tallest = maxHeight * 0.9f
        Box(
            Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.32f * (1f - rise.value)))
                .clickable(remember { MutableInteractionSource() }, null) { close() }
        )
        Column(
            Modifier
                .align(Alignment.BottomCenter)
                .fillMaxWidth()
                .heightIn(max = tallest)
                .onSizeChanged { heightPx = it.height.coerceAtLeast(1) }
                .graphicsLayer { translationY = rise.value * size.height }
                .draggable(drag, Orientation.Vertical, onDragStopped = { v -> settle(v) })
                .clip(RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp))
                .background(t.c.pillStrong)
                .sheetEdge(t.c.line)
                .clickable(remember { MutableInteractionSource() }, null) {}
                .navigationBarsPadding(),
        ) {
            var order = 0
            Column(
                Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()).padding(start = 22.dp, end = 22.dp, top = 30.dp, bottom = 4.dp),
                verticalArrangement = Arrangement.spacedBy(22.dp),
            ) {
                val lead = notes.new.firstOrNull()
                Rise(order++, reduced) {
                    Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                            BasicText(stringResource(R.string.whats_new), Modifier.weight(1f), style = Type.small.copy(color = t.c.muted))
                            BasicText(stringResource(R.string.whats_new_title, notes.version), style = Type.small.copy(color = t.c.muted))
                        }
                        if (lead?.demo == "switch") {
                            // A real control with throwaway state. Dragging never writes to Settings.
                            var on by remember(notes.version) { mutableStateOf(false) }
                            val flip = { next: Boolean -> Haptic.toggle(view, next); on = next }
                            Box(Modifier.fillMaxWidth().height(144.dp).clip(RoundedCornerShape(14.dp))
                                .background(t.c.text.copy(alpha = 0.05f))
                                .semantics { contentDescription = lead.title }
                                .toggleable(on, role = androidx.compose.ui.semantics.Role.Switch, onValueChange = flip),
                                contentAlignment = Alignment.Center) {
                                Box(Modifier.graphicsLayer { scaleX = 2f; scaleY = 2f }) { StillSwitch(on, flip) }
                            }
                        } else lead?.media?.let { Media(it, reduced, 16f / 10f, 14) }
                        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            if (lead != null) Row(verticalAlignment = Alignment.CenterVertically) {
                                GlyphIcon(Glyph.Plus, newColor, 16.dp)
                                Spacer(Modifier.width(6.dp))
                                BasicText(stringResource(R.string.whats_new_new), style = Type.small.copy(color = t.c.text))
                            }
                            BasicText(lead?.title ?: notes.summary.ifBlank { stringResource(R.string.whats_new) },
                                style = Type.heading.copy(color = t.c.text, fontSize = 26.sp, lineHeight = 30.sp, fontWeight = FontWeight(650)))
                            if (lead != null) lead.line.ifBlank { notes.summary }.takeIf { it.isNotBlank() }?.let {
                                BasicText(it, style = Type.body.copy(color = t.c.muted, fontSize = 14.sp, lineHeight = 21.sp))
                            }
                        }
                    }
                }
                val groups = listOf(
                    Triple(R.string.whats_new_new_more, notes.new.drop(1), Pair(Glyph.Plus, newColor)),
                    Triple(R.string.whats_new_changed, notes.changed, Pair(Glyph.Edit, changedColor)),
                    Triple(R.string.whats_new_removed, notes.removed, Pair(Glyph.Minus, removedColor)),
                )
                for ((label, items, look) in groups) {
                    if (items.isEmpty()) continue
                    Rise(order++, reduced) {
                        Column {
                            val fold = items.size > 2 && look.first != Glyph.Minus
                            var expanded by remember(label, notes) { mutableStateOf(!fold) }
                            Row(Modifier.fillMaxWidth().then(if (fold) Modifier.heightIn(min = 48.dp)
                                .clickable { Haptic.tap(view); expanded = !expanded } else Modifier),
                                verticalAlignment = Alignment.CenterVertically) {
                                GlyphIcon(look.first, look.second, 16.dp)
                                Spacer(Modifier.width(6.dp))
                                BasicText(stringResource(label), Modifier.weight(1f), style = Type.small.copy(color = t.c.text, fontWeight = FontWeight(650)))
                                if (fold) {
                                    BasicText(items.size.toString(), style = Type.small.copy(color = t.c.muted))
                                    Box(Modifier.graphicsLayer { rotationZ = if (expanded) -90f else 90f }) { GlyphIcon(Glyph.ArrowRight, t.c.muted, 16.dp) }
                                }
                            }
                            if (expanded) for (item in items) Item(item, removed = look.first == Glyph.Minus, reduced = reduced)
                        }
                    }
                }
            }
            Box(Modifier.fillMaxWidth().padding(start = 22.dp, end = 22.dp, top = 14.dp, bottom = 16.dp)) {
                PillButton(stringResource(R.string.whats_new_continue), { Haptic.tap(view); close() }, filled = true, height = 52.dp, modifier = Modifier.fillMaxWidth())
            }
        }
    }
}

/** One row: the name, the old way struck through and the new way, a line why. */
@Composable
private fun Item(item: WhatsNewItem, removed: Boolean, reduced: Boolean) {
    val t = LocalStill.current
    Row(Modifier.fillMaxWidth().padding(vertical = 8.dp)) {
        Spacer(Modifier.width(22.dp))
        Column(Modifier.weight(1f).padding(top = 1.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            BasicText(item.title, style = Type.body.copy(color = t.c.text, fontSize = 13.5.sp, lineHeight = 19.sp, fontWeight = FontWeight(600),
                textDecoration = if (removed) TextDecoration.LineThrough else null))
            if (item.was.isNotBlank() || item.now.isNotBlank()) {
                val wasLabel = stringResource(R.string.whats_new_was, item.was)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.Center) {
                    if (item.was.isNotBlank()) BasicText(item.was, style = Type.small.copy(color = t.c.muted, textDecoration = TextDecoration.LineThrough),
                        modifier = Modifier.semantics { contentDescription = wasLabel })
                    if (item.was.isNotBlank() && item.now.isNotBlank()) Box(Modifier.height(17.dp), contentAlignment = Alignment.Center) { GlyphIcon(Glyph.ArrowRight, t.c.muted, 13.dp) }
                    if (item.now.isNotBlank()) BasicText(item.now, style = Type.small.copy(color = t.c.text))
                }
            }
            if (item.line.isNotBlank()) BasicText(item.line, style = Type.small.copy(color = t.c.muted))
            item.media?.let { Spacer(Modifier.height(6.dp)); Media(it, reduced, 16f / 9f, 12) }
        }
    }
}

/** A real screenshot or a short silent loop, cropped to its frame. */
@Composable
private fun Media(media: WhatsNewMedia, reduced: Boolean, ratio: Float, radius: Int) {
    val t = LocalStill.current
    Box(
        Modifier.fillMaxWidth().aspectRatio(ratio).clip(RoundedCornerShape(radius.dp)).background(t.c.text.copy(alpha = 0.05f))
            .semantics { contentDescription = media.alt },
    ) {
        if (media.video) {
            AndroidView(
                factory = { context ->
                    VideoView(context).apply {
                        setVideoPath(media.file.path)
                        setOnPreparedListener { player ->
                            player.isLooping = true
                            player.setVolume(0f, 0f)
                            if (reduced) player.seekTo(1) else player.start()
                        }
                    }
                },
                modifier = Modifier.fillMaxSize(),
            )
        } else {
            val picture = remember(media.file) { runCatching { BitmapFactory.decodeFile(media.file.path)?.asImageBitmap() }.getOrNull() }
            if (picture != null) Image(picture, media.alt, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
        }
        // The frame's hairline, as on the web (inset 1 px edge).
        Box(Modifier.fillMaxSize().sheetFrame(t.c.slotEdge, radius))
    }
}

/** Each part rises 10 dp into place, one after another (80 ms, then 45 ms apart). */
@Composable
private fun Rise(index: Int, reduced: Boolean, content: @Composable () -> Unit) {
    val k = remember { Animatable(if (reduced) 1f else 0f) }
    LaunchedEffect(Unit) {
        if (reduced) return@LaunchedEffect
        delay(80L + index.coerceAtMost(10) * 45L)
        k.animateTo(1f, tween(StillTokens.sheetEnterMs, easing = StillTokens.easeDrawer))
    }
    Box(Modifier.graphicsLayer { alpha = k.value; translationY = (1f - k.value) * 10.dp.toPx() }) { content() }
}

/** The sheet's outline over the top and down the sides, none along the bottom (as the address sheet). */
private fun Modifier.sheetEdge(color: Color) = drawWithContent {
    drawContent()
    val w = 1.dp.toPx()
    val h = w / 2f
    val d = 2f * (28.dp.toPx() - h)
    val edge = androidx.compose.ui.graphics.Path().apply {
        moveTo(h, size.height)
        lineTo(h, h + d / 2f)
        arcTo(androidx.compose.ui.geometry.Rect(h, h, h + d, h + d), 180f, 90f, false)
        lineTo(size.width - h - d / 2f, h)
        arcTo(androidx.compose.ui.geometry.Rect(size.width - h - d, h, size.width - h, h + d), 270f, 90f, false)
        lineTo(size.width - h, size.height)
    }
    drawPath(edge, color, style = Stroke(w))
}

/** A picture's hairline frame, inset like the web's 1 px edge. */
private fun Modifier.sheetFrame(color: Color, radius: Int) = drawWithContent {
    drawContent()
    val w = 1.dp.toPx()
    val r = radius.dp.toPx()
    drawRoundRect(color, topLeft = Offset(w / 2f, w / 2f), size = androidx.compose.ui.geometry.Size(size.width - w, size.height - w),
        cornerRadius = androidx.compose.ui.geometry.CornerRadius(r - w / 2f), style = Stroke(w))
}

package app.still.browser.ui

import app.still.kit.*

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.displayCutoutPadding
import androidx.compose.ui.unit.Constraints
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.selection.toggleable
import androidx.compose.runtime.key
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import app.still.browser.R
import app.still.browser.web.Ask
import app.still.browser.web.Asked
import androidx.compose.ui.graphics.graphicsLayer
import app.still.browser.web.Prompts
import org.mozilla.geckoview.GeckoSession.PromptDelegate

/**
 * A page asking something: saving a password is one line at the top, like
 * desktop ("Asking: one line"): an icon bubble, the site in bold, then at
 * most Not now and one filled button. Everything else is a card.
 */
@Composable
fun AskLine(prompts: Prompts, modifier: Modifier = Modifier, mediaClearance: androidx.compose.ui.unit.Dp = 0.dp) {
    when (val ask = prompts.ask) {
        null -> Unit
        is Ask.SaveLogin -> {
            val template = stringResource(R.string.save_password, "\uE000")
            Line(ask, StillGlyph.Key, bolded(template, ask.host), modifier, onClose = { prompts.dismiss() }, stringResource(R.string.save)) {
                ask.request.options.firstOrNull()?.let { prompts.answer(ask.request.confirm(it)) } ?: prompts.dismiss()
            }
        }
        is Ask.Permission -> {
            val (glyph, words) = when (ask.asked) {
                Asked.Location -> StillGlyph.Location to R.string.ask_location
                Asked.Notifications -> StillGlyph.Bell to R.string.ask_notifications
                Asked.Camera -> StillGlyph.Camera to R.string.ask_camera
                Asked.Microphone -> StillGlyph.Mic to R.string.ask_microphone
                Asked.CameraAndMicrophone -> StillGlyph.Camera to R.string.ask_camera_microphone
                Asked.Storage -> StillGlyph.Storage to R.string.ask_storage
                Asked.ProtectedMedia -> StillGlyph.Play to R.string.ask_drm
                Asked.LocalNetwork -> StillGlyph.Wifi to R.string.ask_local_network
                Asked.StorageAccess -> StillGlyph.Cookie to R.string.ask_storage_access
                Asked.Popup -> StillGlyph.NewTab to R.string.ask_popup
            }
            if (ask.asked == Asked.Camera || ask.asked == Asked.Microphone || ask.asked == Asked.CameraAndMicrophone) {
                key(ask) {
                    MediaPermission(prompts, ask, glyph, stringResource(words, "").trim(), modifier.padding(bottom = mediaClearance))
                }
                return
            }
            val template = stringResource(words, "\uE000", "\uE001")
            Line(ask, glyph, bolded(template, ask.host, ask.on.orEmpty()), modifier, onClose = { prompts.decide(ask, false) }, stringResource(R.string.allow)) {
                prompts.decide(ask, true)
            }
        }
        else -> AskCard(prompts, ask, modifier)
    }
}

/** Let long origins wrap without competing with the two actions for width. */
@Composable
private fun MediaPermission(prompts: Prompts, ask: Ask.Permission, glyph: StillGlyph, message: String, modifier: Modifier) {
    val t = LocalStill.current
    val view = LocalView.current
    var persist by remember { mutableStateOf(false) }
    val flip = { next: Boolean -> Tactile.play(view, Tactile.flip(next)); persist = next }
    val shape = RoundedCornerShape(36.dp)
    val no = stringResource(R.string.not_now)
    val yes = stringResource(R.string.allow)
    val measure = rememberTextMeasurer()
    val density = LocalDensity.current
    val enter = remember { androidx.compose.animation.core.Animatable(0f) }
    androidx.compose.runtime.LaunchedEffect(Unit) {
        enter.animateTo(1f, androidx.compose.animation.core.tween(320, easing = StillTokens.easeOutStrong))
    }
    Box(modifier.fillMaxWidth().displayCutoutPadding().navigationBarsPadding().imePadding(), contentAlignment = Alignment.TopCenter) {
        Column(
            Modifier.widthIn(max = 440.dp).fillMaxWidth()
                .graphicsLayer { alpha = enter.value; translationY = -14.dp.toPx() * (1f - enter.value) }
                .clip(shape).background(t.c.pillStrong).border(1.dp, t.c.line, shape)
                .verticalScroll(rememberScrollState()).padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(Modifier.padding(6.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Box(Modifier.size(44.dp).background(t.c.text.copy(alpha = 0.08f), CircleShape), contentAlignment = Alignment.Center) {
                    GlyphIcon(glyph, t.c.text, 22.dp)
                }
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    BasicText(ask.host, style = Type.sheetTitle.copy(color = t.c.text))
                    BasicText(message, style = Type.body.copy(color = t.c.text.copy(alpha = 0.76f)))
                }
            }
            Row(
                Modifier.fillMaxWidth().heightIn(min = 48.dp).clip(RoundedCornerShape(24.dp))
                    .toggleable(persist, role = Role.Switch, onValueChange = flip)
                    .padding(horizontal = 10.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                BasicText(stringResource(R.string.remember_media), style = Type.body.copy(color = t.c.text), modifier = Modifier.weight(1f))
                StillSwitch(persist, flip)
            }
            BoxWithConstraints(Modifier.fillMaxWidth()) {
                // Measure translated labels at the actual system font scale.
                val sizes = listOf(no, yes).map { measure.measure(it, style = Type.label).size }
                val needed = with(density) { sizes.maxOf { it.width }.toDp() } + 38.dp
                val sideBySide = needed * 2 + 8.dp <= maxWidth
                val labelWidth = with(density) { (maxWidth - 36.dp).roundToPx().coerceAtLeast(1) }
                val labelHeight = if (sideBySide) sizes.maxOf { it.height } else listOf(no, yes).maxOf {
                    measure.measure(it, style = Type.label, constraints = Constraints(maxWidth = labelWidth)).size.height
                }
                val height = maxOf(48.dp, with(density) { labelHeight.toDp() } + 16.dp)
                val decline = { prompts.decide(ask, false) }
                val accept = { prompts.decide(ask, true, persist) }
                if (sideBySide) {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        PillButton(no, decline, height = height, modifier = Modifier.weight(1f))
                        PillButton(yes, accept, filled = true, height = height, modifier = Modifier.weight(1f))
                    }
                } else {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        PillButton(no, decline, height = height, modifier = Modifier.fillMaxWidth())
                        PillButton(yes, accept, filled = true, height = height, modifier = Modifier.fillMaxWidth())
                    }
                }
            }
        }
    }
}

/**
 * One line at the top, as on desktop: an icon bubble for what it is about,
 * the words with the site in bold, a quiet close and at most one filled
 * button. It drops in from above (320 ms) each time something new asks.
 */
@Composable
fun Line(
    key: Any, glyph: StillGlyph, text: AnnotatedString, modifier: Modifier, onClose: (() -> Unit)?,
    button: String? = null, progress: Float? = null, onButton: () -> Unit = {},
) {
    val t = LocalStill.current
    val enter = remember(key) { androidx.compose.animation.core.Animatable(0f) }
    androidx.compose.runtime.LaunchedEffect(key) { enter.animateTo(1f, androidx.compose.animation.core.tween(320, easing = StillTokens.easeOutStrong)) }
    Row(
        modifier
            .graphicsLayer {
                val e = enter.value
                alpha = e
                translationY = -14.dp.toPx() * (1f - e)
                val s = 0.97f + 0.03f * e
                scaleX = s
                scaleY = s
            }
            .fillMaxWidth()
            .heightIn(min = 52.dp)
            .clip(RoundedCornerShape(26.dp))
            .background(t.c.pillStrong)
            .border(1.dp, t.c.line, RoundedCornerShape(26.dp))
            .padding(start = 6.dp, end = 6.dp, top = 6.dp, bottom = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(40.dp), contentAlignment = Alignment.Center) {
            Box(Modifier.matchParentSize().clip(CircleShape).background(t.c.text.copy(alpha = 0.08f)))
            // A download fills a ring around its icon as it arrives.
            if (progress != null) {
                val ring = t.c.text
                androidx.compose.foundation.Canvas(Modifier.matchParentSize()) {
                    val w = 2.dp.toPx()
                    drawArc(ring.copy(alpha = 0.14f), 0f, 360f, false, topLeft = androidx.compose.ui.geometry.Offset(w / 2, w / 2), size = androidx.compose.ui.geometry.Size(size.width - w, size.height - w), style = androidx.compose.ui.graphics.drawscope.Stroke(w))
                    drawArc(ring, -90f, 360f * progress.coerceIn(0f, 1f), false, topLeft = androidx.compose.ui.geometry.Offset(w / 2, w / 2), size = androidx.compose.ui.geometry.Size(size.width - w, size.height - w), style = androidx.compose.ui.graphics.drawscope.Stroke(w, cap = androidx.compose.ui.graphics.StrokeCap.Round))
                }
            }
            GlyphIcon(glyph, t.c.text, 18.dp)
        }
        Spacer(Modifier.width(10.dp))
        BasicText(text, style = Type.small.copy(color = t.c.text), modifier = Modifier.weight(1f), maxLines = 3, overflow = TextOverflow.Ellipsis)
        if (onClose != null) RoundButton(StillGlyph.Close, stringResource(R.string.not_now), onClose, size = 40.dp, fill = androidx.compose.ui.graphics.Color.Transparent, tint = t.c.muted)
        if (button != null) PillButton(button, onButton, filled = true, height = 40.dp)
    }
}

/** Words from a string resource with its <b> sites filled in and set in bold. */
fun bolded(template: String, vararg values: String): AnnotatedString = buildAnnotatedString {
    // The resource marks each site with <b>; Compose reads the plain text, with
    // private-use \uE000, \uE001 standing in for the first and second value.
    val plain = android.text.Html.fromHtml(template, 0).toString()
    var rest = plain
    while (rest.isNotEmpty()) {
        val at = rest.indexOfFirst { it.code - 0xE000 in values.indices }
        if (at < 0) { append(rest); break }
        append(rest.substring(0, at))
        withStyle(SpanStyle(fontWeight = FontWeight(650))) { append(values[rest[at].code - 0xE000]) }
        rest = rest.substring(at + 1)
    }
}

@Composable
private fun AskCard(prompts: Prompts, ask: Ask, modifier: Modifier) {
    val t = LocalStill.current
    Column(
        modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(28.dp))
            .background(t.c.pillStrong)
            .border(1.dp, t.c.line, RoundedCornerShape(28.dp))
            .padding(10.dp),
    ) {
        when (ask) {
            is Ask.PickLogin -> {
                BasicText(stringResource(R.string.sign_in_as, ask.host), style = Type.small.copy(color = t.c.muted), modifier = Modifier.padding(10.dp))
                Column(Modifier.heightIn(max = 320.dp).verticalScroll(rememberScrollState())) {
                    ask.request.options.forEach { option ->
                        Row(
                            Modifier.fillMaxWidth().height(48.dp).pressRow(RoundedCornerShape(18.dp)) { prompts.answer(ask.request.confirm(option)) }.padding(horizontal = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Monogram(option.value.username.ifBlank { "?" }, t.c.text, 24)
                            Spacer(Modifier.width(12.dp))
                            BasicText(option.value.username.ifBlank { "(no name)" }, style = Type.body.copy(color = t.c.text), maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                    }
                }
                Row(Modifier.fillMaxWidth().padding(top = 4.dp), horizontalArrangement = Arrangement.End) {
                    PillButton(stringResource(R.string.cancel), { prompts.dismiss() }, height = 40.dp)
                }
            }
            is Ask.Choice -> {
                val choices = ask.prompt.choices.flatMap { c -> if (c.items != null) c.items!!.toList() else listOf(c) }.filter { !it.separator }
                Column(Modifier.heightIn(max = 420.dp).verticalScroll(rememberScrollState())) {
                    choices.forEach { choice ->
                        Row(
                            Modifier.fillMaxWidth().height(48.dp)
                                .pressRow(RoundedCornerShape(18.dp), enabled = !choice.disabled) { prompts.answer(ask.prompt.confirm(choice)) }
                                .padding(horizontal = 14.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            BasicText(choice.label, style = Type.body.copy(color = t.c.text.copy(alpha = if (choice.disabled) 0.4f else 1f)), modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
                            if (choice.selected) GlyphIcon(StillGlyph.Check, t.c.text, 18.dp)
                        }
                    }
                }
            }
            is Ask.Alert -> {
                BasicText(ask.message, style = Type.body.copy(color = t.c.text), modifier = Modifier.padding(12.dp))
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                    PillButton(stringResource(R.string.ok), { prompts.answer(ask.prompt.dismiss()) }, filled = true, height = 40.dp)
                }
            }
            is Ask.Confirm -> {
                BasicText(ask.message, style = Type.body.copy(color = t.c.text), modifier = Modifier.padding(12.dp))
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End)) {
                    PillButton(stringResource(R.string.cancel), { prompts.answer(ask.prompt.confirm(PromptDelegate.ButtonPrompt.Type.NEGATIVE)) }, height = 40.dp)
                    PillButton(stringResource(R.string.ok), { prompts.answer(ask.prompt.confirm(PromptDelegate.ButtonPrompt.Type.POSITIVE)) }, filled = true, height = 40.dp)
                }
            }
            is Ask.Text -> {
                var value by remember(ask) { mutableStateOf(ask.value) }
                BasicText(ask.message, style = Type.body.copy(color = t.c.text), modifier = Modifier.padding(12.dp))
                Box(Modifier.fillMaxWidth().height(46.dp).clip(RoundedCornerShape(23.dp)).background(t.c.text.copy(alpha = 0.06f)).padding(horizontal = 16.dp), contentAlignment = Alignment.CenterStart) {
                    BasicTextField(value, { value = it }, singleLine = true, textStyle = Type.body.copy(color = t.c.text), cursorBrush = SolidColor(t.c.text), modifier = Modifier.fillMaxWidth())
                }
                Spacer(Modifier.height(10.dp))
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End)) {
                    PillButton(stringResource(R.string.cancel), { prompts.dismiss() }, height = 40.dp)
                    PillButton(stringResource(R.string.ok), { prompts.answer(ask.prompt.confirm(value)) }, filled = true, height = 40.dp)
                }
            }
            is Ask.Colour -> ColourCard(prompts, ask)
            is Ask.SaveLogin, is Ask.Permission -> Unit
        }
    }
}

@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
/** A colour field: the page's own swatches (or a calm set), the current colour first, and a hex field. */
@Composable
private fun ColourCard(prompts: Prompts, ask: Ask.Colour) {
    val t = LocalStill.current
    val swatchView = androidx.compose.ui.platform.LocalView.current
    val swatches = (listOf(ask.value) + ask.choices.ifEmpty {
        listOf("#000000", "#5f6368", "#ffffff", "#e53935", "#fb8c00", "#fdd835", "#43a047", "#00897b", "#1e88e5", "#3949ab", "#8e24aa", "#d81b60")
    }).map { it.lowercase() }.distinct()
    var hex by remember(ask) { mutableStateOf(ask.value.lowercase()) }
    BasicText(stringResource(R.string.pick_colour), style = Type.small.copy(color = t.c.muted), modifier = Modifier.padding(10.dp))
    androidx.compose.foundation.layout.FlowRow(
        Modifier.fillMaxWidth().padding(horizontal = 6.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        swatches.forEach { value ->
            val colour = runCatching { androidx.compose.ui.graphics.Color(android.graphics.Color.parseColor(value)) }.getOrNull() ?: return@forEach
            Box(
                Modifier.size(40.dp).clip(CircleShape).background(colour)
                    .border(if (value == hex) 3.dp else 1.dp, if (value == hex) t.c.text else t.c.line, CircleShape)
                    .clickable { if (hex != value) Tactile.play(swatchView, Tap.Segment); hex = value },
            )
        }
    }
    Spacer(Modifier.height(12.dp))
    Box(Modifier.fillMaxWidth().height(46.dp).clip(RoundedCornerShape(23.dp)).background(t.c.text.copy(alpha = 0.06f)).padding(horizontal = 16.dp), contentAlignment = Alignment.CenterStart) {
        BasicTextField(hex, { hex = it.trim().lowercase().take(7) }, singleLine = true, textStyle = Type.body.copy(color = t.c.text), cursorBrush = SolidColor(t.c.text), modifier = Modifier.fillMaxWidth())
    }
    Spacer(Modifier.height(10.dp))
    val valid = Regex("^#[0-9a-f]{6}$").matches(hex)
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End)) {
        PillButton(stringResource(R.string.cancel), { prompts.dismiss() }, height = 40.dp)
        PillButton(stringResource(R.string.set), { prompts.answer(ask.prompt.confirm(hex)) }, filled = true, height = 40.dp, enabled = valid)
    }
}

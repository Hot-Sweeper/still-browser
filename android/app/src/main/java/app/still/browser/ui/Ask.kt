package app.still.browser.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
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
import app.still.browser.web.Prompts
import org.mozilla.geckoview.GeckoSession.PromptDelegate

/**
 * A page asking something: saving a password is one line at the top, like
 * desktop ("Asking: one line"): an icon bubble, the site in bold, then at
 * most Not now and one filled button. Everything else is a card.
 */
@Composable
fun AskLine(prompts: Prompts, modifier: Modifier = Modifier) {
    val t = LocalStill.current
    when (val ask = prompts.ask) {
        null -> Unit
        is Ask.SaveLogin -> {
            val template = stringResource(R.string.save_password, "\u0000")
            Row(
                modifier
                    .fillMaxWidth()
                    .heightIn(min = 52.dp)
                    .clip(RoundedCornerShape(26.dp))
                    .background(t.c.pillStrong)
                    .border(1.dp, t.c.line, RoundedCornerShape(26.dp))
                    .padding(start = 6.dp, end = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(Modifier.size(40.dp).clip(CircleShape).background(t.c.text.copy(alpha = 0.08f)), contentAlignment = Alignment.Center) {
                    GlyphIcon(Glyph.Key, t.c.text, 18.dp)
                }
                Spacer(Modifier.width(10.dp))
                BasicText(bolded(template, ask.host), style = Type.small.copy(color = t.c.text), modifier = Modifier.weight(1f), maxLines = 2, overflow = TextOverflow.Ellipsis)
                RoundButton(Glyph.Close, stringResource(R.string.not_now), { prompts.dismiss() }, size = 40.dp, fill = androidx.compose.ui.graphics.Color.Transparent, tint = t.c.muted)
                PillButton(stringResource(R.string.save), { ask.request.options.firstOrNull()?.let { prompts.answer(ask.request.confirm(it)) } ?: prompts.dismiss() }, filled = true, height = 40.dp)
            }
        }
        else -> AskCard(prompts, ask, modifier)
    }
}

private fun bolded(template: String, value: String): AnnotatedString = buildAnnotatedString {
    // The string resource marks the site with <b>; Compose reads the plain text.
    val parts = android.text.Html.fromHtml(template, 0).toString().split("\u0000")
    append(parts.getOrElse(0) { "" })
    withStyle(SpanStyle(fontWeight = FontWeight(650))) { append(value) }
    append(parts.getOrElse(1) { "" })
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
                            Modifier.fillMaxWidth().height(48.dp).clip(RoundedCornerShape(18.dp)).clickable { prompts.answer(ask.request.confirm(option)) }.padding(horizontal = 12.dp),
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
                            Modifier.fillMaxWidth().height(48.dp).clip(RoundedCornerShape(18.dp))
                                .clickable(enabled = !choice.disabled) { prompts.answer(ask.prompt.confirm(choice)) }
                                .padding(horizontal = 14.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            BasicText(choice.label, style = Type.body.copy(color = t.c.text.copy(alpha = if (choice.disabled) 0.4f else 1f)), modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
                            if (choice.selected) GlyphIcon(Glyph.Check, t.c.text, 18.dp)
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
            is Ask.SaveLogin -> Unit
        }
    }
}

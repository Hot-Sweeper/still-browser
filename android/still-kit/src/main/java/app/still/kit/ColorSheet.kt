// The colour sheet (still-ui.js colorSheet, .st-color): a pack's colour option opens it.
// The pack's own colour, the one chosen and Still's palette as swatches, a colour code
// field, and Done. Content, not chrome: the pack decides where the colour goes and the
// contrast floor checks the result.
package app.still.kit

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import app.still.kit.packs.PackColors

/** A CSS colour (#rgb, #rrggbb, rgb(), rgba()) as a Compose colour, or null. */
fun cssColor(v: String?): Color? = StillLook.argb(v?.takeIf { PackColors.parse(it) != null })

/**
 * The colour sheet: [value] chosen now, [default] the pack's own. [onChange] on each pick;
 * the sheet stays open until Done, a swipe down, Back or the scrim.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ColorSheet(open: Boolean, title: String, note: String?, value: String, default: String?, onChange: (String) -> Unit, onClose: () -> Unit, palette: List<String> = StillPalette) {
    val th = LocalStill.current
    val view = LocalView.current
    Sheet(open, onClose, footer = {
        PillButton(stringResource(R.string.still_done), onClose, filled = true, height = 48.dp, modifier = Modifier.fillMaxWidth().padding(horizontal = 22.dp, vertical = 12.dp))
    }) {
        val list = (listOfNotNull(default, value) + palette).filter { PackColors.parse(it) != null }.distinctBy { it.lowercase() }
        var code by remember(value) { mutableStateOf(value) }
        Column(Modifier.fillMaxWidth().padding(horizontal = 22.dp).padding(top = 6.dp, bottom = 6.dp)) {
            BasicText(title, style = th.type.sheetTitle.copy(color = th.c.text))
            if (!note.isNullOrBlank()) BasicText(note, Modifier.padding(top = 4.dp), style = noteStyle())
            FlowRow(Modifier.fillMaxWidth().padding(top = 16.dp), horizontalArrangement = Arrangement.spacedBy(10.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                val standard = stringResource(R.string.still_color_standard)
                for (c in list) {
                    val on = c.equals(value, ignoreCase = true)
                    val lit by animateFloatAsState(if (on) 1f else 0f, tween(th.motion.glide(220), easing = th.motion.easeOut), label = "lit")
                    val say = if (default != null && c.equals(default, ignoreCase = true)) "$standard, $c" else c
                    Box(
                        Modifier.size(48.dp).clip(CircleShape)
                            .semantics { contentDescription = say; selected = on; role = Role.RadioButton }
                            .clickable(tap = Tap.None) { if (!on) { Tactile.play(view, Tap.Tick); code = c; onChange(c) } },
                        contentAlignment = Alignment.Center,
                    ) {
                        val fill = cssColor(c) ?: Color.Transparent
                        Canvas(Modifier.size(36.dp).graphicsLayer { val s = 1f + 0.12f * lit; scaleX = s; scaleY = s }) {
                            val r = size.width / 2f - 2.dp.toPx()
                            drawCircle(fill, r)
                            val edge = (1f + 0.5f * lit).dp.toPx()
                            drawCircle(androidx.compose.ui.graphics.lerp(th.c.text.copy(alpha = 0.3f), th.c.text, lit), r + edge / 2f, style = Stroke(edge))
                        }
                    }
                }
            }
            BasicText(stringResource(R.string.still_color_code), Modifier.padding(top = 18.dp, bottom = 6.dp), style = noteStyle())
            Box(Modifier.fillMaxWidth().height(46.dp).clip(rounded(12.dp)).background(th.c.text.copy(alpha = 0.07f)).padding(horizontal = 12.dp), contentAlignment = Alignment.CenterStart) {
                BasicTextField(code, { s ->
                    val v = s.trim().take(7)
                    code = v
                    if (Regex("^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$").matches(v) && !v.equals(value, ignoreCase = true)) onChange(v.lowercase())
                }, Modifier.fillMaxWidth(), singleLine = true, textStyle = th.type.body.copy(color = th.c.text), cursorBrush = SolidColor(th.c.text),
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.None, autoCorrectEnabled = false))
            }
        }
    }
}

// Copy into the app and change the package, as for StillIcons.kt.
package app.still.browser.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.inset
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.LineBreak
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/** The host supplies Still's press and haptic modifiers on the row OR the pill.
 * Pass a disabled action modifier while progress is present. */
@Composable
fun StillUpdateRow(
    title: String, note: String?, icon: @Composable () -> Unit,
    font: FontFamily, text: Color, secondary: Color, canvas: Color,
    modifier: Modifier = Modifier, action: String? = null, actionModifier: Modifier = Modifier,
    progress: Float? = null, notes: String? = null,
) {
    Row(
        modifier.fillMaxWidth().heightIn(min = 56.dp).padding(horizontal = 14.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(24.dp), contentAlignment = Alignment.Center) { icon() }
        Spacer(Modifier.width(14.dp))
        Column(Modifier.weight(1f)) {
            BasicText(title, style = TextStyle(text, 15.sp, FontWeight(560), fontFamily = font, lineHeight = 21.sp))
            val small = TextStyle(secondary, 12.5.sp, FontWeight(450), fontFamily = font,
                lineHeight = 17.sp, lineBreak = LineBreak.Heading)
            if (!notes.isNullOrBlank()) BasicText(notes, style = small, maxLines = 3, overflow = TextOverflow.Ellipsis)
            if (!note.isNullOrBlank()) BasicText(note, style = small)
        }
        if (action != null) {
            Spacer(Modifier.width(12.dp))
            Row(
                actionModifier.heightIn(min = 36.dp).clip(CircleShape).background(text).padding(horizontal = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (progress != null) {
                    Canvas(Modifier.size(18.dp)) {
                        val width = size.minDimension * .11f
                        inset(width / 2) {
                            drawCircle(canvas.copy(alpha = .22f), style = Stroke(width))
                            drawArc(canvas, 0f, 360f * progress.coerceIn(0f, 1f), false,
                                style = Stroke(width, cap = StrokeCap.Round))
                        }
                    }
                    Spacer(Modifier.width(8.dp))
                }
                BasicText(action, maxLines = 1, style = TextStyle(canvas, 14.sp, FontWeight(600), fontFamily = font))
            }
        }
    }
}

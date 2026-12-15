package app.still.browser.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontVariation
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp

/** The resolved theme: Still's tokens plus the few phone-only surfaces. */
data class StillTheme(
    val name: String,
    val c: StillColors,
    val dark: Boolean,
    /** The canvas behind everything (pure black in OLED). */
    val canvas: Color,
    /** The bar's scrim under the slots. */
    val scrim: Color,
)

/** Something wrong or destructive (closing a slot): desktop's prompt error colour. */
val StillTheme.danger: Color get() = if (dark) Color(0xFFEF6B62) else Color(0xFFC0362C)

val LocalStill = staticCompositionLocalOf { theme("oled", true) }

fun theme(name: String, systemDark: Boolean): StillTheme = when (name) {
    "light" -> StillTheme("light", StillTokens.light, false, Color(0xFFF7F7F5), Color(0xFFEDEDEA))
    "dark" -> StillTheme("dark", StillTokens.dark, true, Color(0xFF111312), Color(0xFF0B0C0B))
    "system" -> if (systemDark) theme("dark", true).copy(name = "system") else theme("light", false).copy(name = "system")
    else -> StillTheme("oled", StillTokens.oled, true, Color.Black, Color.Black)
}

@OptIn(androidx.compose.ui.text.ExperimentalTextApi::class)
// One copy of Inter for the app and its built-in pages (error.css loads it too).
private fun inter(weight: Int) = Font("still-pages/inter.ttf", app.still.browser.StillApp.instance.assets, FontWeight(weight), variationSettings = FontVariation.Settings(FontVariation.weight(weight)))

val Inter = FontFamily(inter(400), inter(500), inter(600), inter(620), inter(650), inter(700))

object Type {
    val title = TextStyle(fontFamily = Inter, fontSize = 13.sp, fontWeight = FontWeight(560), letterSpacing = (-0.1).sp)
    val body = TextStyle(fontFamily = Inter, fontSize = 15.sp, fontWeight = FontWeight(450), lineHeight = 21.sp)
    val small = TextStyle(fontFamily = Inter, fontSize = 12.5.sp, fontWeight = FontWeight(450), lineHeight = 17.sp)
    val heading = TextStyle(fontFamily = Inter, fontSize = 24.sp, fontWeight = FontWeight(620), letterSpacing = (-0.6).sp, lineHeight = 29.sp)
    val label = TextStyle(fontFamily = Inter, fontSize = 15.sp, fontWeight = FontWeight(600))
    val section = TextStyle(fontFamily = Inter, fontSize = 13.sp, fontWeight = FontWeight(650))
    val code = TextStyle(fontFamily = FontFamily.Monospace, fontSize = 22.sp, fontWeight = FontWeight(600), letterSpacing = 2.sp)
}

@Composable
fun StillThemed(name: String, content: @Composable () -> Unit) {
    CompositionLocalProvider(LocalStill provides theme(name, isSystemInDarkTheme()), content = content)
}

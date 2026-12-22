// The look as Compose values: Still's tokens, or what the packs resolved to, per theme
// context (OLED, dark, light), with motion, shape, the type scale, the font and the feel.
// LocalStill hands the resolved theme down the tree; every kit component reads it.
package app.still.kit

import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.LocalTextSelectionColors
import androidx.compose.foundation.text.selection.TextSelectionColors
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontVariation
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import app.still.kit.packs.Look
import app.still.kit.packs.PackColors
import app.still.kit.packs.ResolvedLook
import kotlin.math.roundToInt

/** Everything a pack can change about how an app looks and feels, in Compose types. */
@Immutable
data class StillLook(
    val oled: StillColors,
    val dark: StillColors,
    val light: StillColors,
    val motion: StillMotion,
    val shape: StillShape,
    /** 0.9 to 1.2; 1 is Still's 13 px chrome scale. */
    val typeScale: Float,
    /** "inter", or a pack font's path (the font itself comes from StillPacks.font()). */
    val font: String,
    /** light, normal or firm. */
    val haptics: String,
) {
    fun colors(context: String): StillColors = when (context) { "light" -> light; "dark" -> dark; else -> oled }

    companion object {
        /** Still alone: today's tokens. The JVM tests prove the Still pack resolves to exactly this. */
        val Still = StillLook(StillTokens.oled, StillTokens.dark, StillTokens.light, StillTokens.motion, StillTokens.shape, StillTokens.typeScale, StillTokens.font, StillTokens.haptics)

        /** The look the pack engine resolved, in the same types as [Still]. */
        fun of(look: ResolvedLook): StillLook {
            fun colors(cx: String) = StillTokenNames.colors(
                { key -> argb(look.color(cx, key)) ?: argb(Look.STILL_COLORS.getValue(cx)[key] as String)!! },
                { key -> shadows(look.colors[cx]?.get(key)?.value as? String ?: Look.STILL_COLORS.getValue(cx)[key] as String) },
            )
            val motion = StillTokenNames.motion(
                { name -> (look.motion[name]?.value as? Number)?.toInt() ?: 0 },
                { name ->
                    val s = look.motion[name]?.value as? Map<*, *>
                    StillSpring((s?.get("omega") as? Number)?.toFloat() ?: 0f, (s?.get("zeta") as? Number)?.toFloat() ?: 1f)
                },
                { name ->
                    val c = (look.motion[name]?.value as? List<*>)?.map { (it as Number).toFloat() } ?: listOf(0f, 0f, 1f, 1f)
                    CubicBezierEasing(c[0], c[1], c[2], c[3])
                },
            )
            val shape = StillTokenNames.shape(
                { name -> (look.shape[name]?.value as? Number)?.toFloat() ?: 0f },
                { name -> look.shape[name]?.value as? String ?: StillTokens.density },
            )
            return StillLook(
                colors("oled"), colors("dark"), colors("light"), motion, shape,
                (look.type["scale"]?.value as? Number)?.toFloat() ?: 1f,
                look.type["font"]?.value as? String ?: "inter",
                look.feel["haptics"]?.value as? String ?: "normal",
            )
        }

        private val TRIPLE = Regex("^(\\d+),\\s*(\\d+),\\s*(\\d+)$")

        /** A colour as the token generator writes it (alpha and channels rounded the same way). */
        internal fun argb(v: String?): Color? {
            if (v == null) return null
            val s = v.trim()
            val c: DoubleArray = TRIPLE.matchEntire(s)?.let { m -> doubleArrayOf(m.groupValues[1].toDouble(), m.groupValues[2].toDouble(), m.groupValues[3].toDouble(), 1.0) }
                ?: PackColors.parse(s) ?: return null
            fun x(n: Double) = Math.round(n).toInt().coerceIn(0, 255)
            return Color((x(c[3] * 255).toLong() shl 24) or (x(c[0]).toLong() shl 16) or (x(c[1]).toLong() shl 8) or x(c[2]).toLong())
        }

        internal fun shadows(v: String): List<StillShadow> {
            if (v.trim() == "0 0 0 transparent") return emptyList()
            return PackColors.parseShadow(v)?.map { l ->
                fun x(n: Double) = Math.round(n).toInt().coerceIn(0, 255)
                val c = l.color
                StillShadow(l.x.toFloat(), l.y.toFloat(), l.blur.toFloat(), Color((x(c[3] * 255).toLong() shl 24) or (x(c[0]).toLong() shl 16) or (x(c[1]).toLong() shl 8) or x(c[2]).toLong()))
            } ?: emptyList()
        }
    }
}

/** Still's type, at the look's scale. Inter at the 13 px chrome scale. */
@Immutable
class StillType(val scale: Float = 1f, val family: FontFamily = Inter) {
    val title = TextStyle(fontFamily = family, fontSize = (13 * scale).sp, fontWeight = FontWeight(560), letterSpacing = (-0.1 * scale).sp)
    val body = TextStyle(fontFamily = family, fontSize = (15 * scale).sp, fontWeight = FontWeight(450), lineHeight = (21 * scale).sp)
    val small = TextStyle(fontFamily = family, fontSize = (12.5 * scale).sp, fontWeight = FontWeight(450), lineHeight = (17 * scale).sp)
    val heading = TextStyle(fontFamily = family, fontSize = (24 * scale).sp, fontWeight = FontWeight(650), letterSpacing = (-0.6 * scale).sp, lineHeight = (29 * scale).sp)
    /** A sheet's or card's own title: Still's heading weight, dialog spacing (-0.01em). */
    val sheetTitle = TextStyle(fontFamily = family, fontSize = (15 * scale).sp, fontWeight = FontWeight(650), letterSpacing = (-0.15 * scale).sp)
    val label = TextStyle(fontFamily = family, fontSize = (15 * scale).sp, fontWeight = FontWeight(600))
    val section = TextStyle(fontFamily = family, fontSize = (13 * scale).sp, fontWeight = FontWeight(650))
    val code = TextStyle(fontFamily = FontFamily.Monospace, fontSize = (22 * scale).sp, fontWeight = FontWeight(600), letterSpacing = (2 * scale).sp)
    /** The wordmark, as the shared .st-search-brand on desktop. */
    val brand = TextStyle(fontFamily = family, fontWeight = FontWeight(650), letterSpacing = (-0.04).em)

    override fun equals(other: Any?) = other is StillType && other.scale == scale && other.family == family
    override fun hashCode() = scale.hashCode() * 31 + family.hashCode()
}

@OptIn(androidx.compose.ui.text.ExperimentalTextApi::class)
private fun inter(weight: Int) = Font(R.font.still_inter, FontWeight(weight), variationSettings = FontVariation.Settings(FontVariation.weight(weight)))

/** Inter, variable, at the weights Still uses. */
val Inter = FontFamily(inter(400), inter(450), inter(500), inter(560), inter(580), inter(600), inter(620), inter(650), inter(700))

/** Still's type at scale 1, for code outside a theme. Inside one, use LocalStill.current.type. */
val Type = StillType()

/** The resolved theme: the look's colours for one context, plus motion, shape, type and feel. */
@Immutable
data class StillTheme(
    /** oled, dark, light or system. */
    val name: String,
    val c: StillColors,
    val dark: Boolean,
    /** The canvas behind everything (pure black in OLED). */
    val canvas: Color,
    /** The bar's scrim under the slots: a step off the canvas. */
    val scrim: Color,
    val look: StillLook = StillLook.Still,
    val type: StillType = Type,
) {
    val motion: StillMotion get() = look.motion
    val shape: StillShape get() = look.shape
    val haptics: String get() = look.haptics
    /** The only red: deleting, errors (still-danger). */
    val danger: Color get() = c.danger
    /** The red while it is pressed. */
    val dangerPress: Color get() = c.dangerPress
}

/** [at] as the look rounds corners (shape.radius): 0 is square. */
fun StillTheme.corner(at: Dp): Dp = at * shape.radius
@Composable
fun rounded(at: Dp): RoundedCornerShape = RoundedCornerShape(LocalStill.current.corner(at))

/**
 * A pill or a round button [height] tall: half its height as the look rounds corners, a true pill
 * from 1 up, however tall larger text makes it. What is round by what it is (switch, slider knob,
 * swatches, progress ring) stays a CircleShape.
 */
@Composable
fun pill(height: Dp): RoundedCornerShape = LocalStill.current.let { if (it.shape.radius >= 1f) CircleShape else RoundedCornerShape(it.corner(height / 2)) }

/**
 * Quiet small words: a row's second line, a group's title. The muted colour, a pack's as it is, never its accent.
 * Still's own muted is pale for small words in Light on a phone, so there they are Still's darker grey.
 */
val StillTheme.quiet: Color get() = if (!dark && c.muted == StillTokens.light.muted) StillTokens.light.accent else c.muted

/** A colour the kit mixes itself ([was]) where a token has a say too: [was] while [of] is Still's own, the pack's once it is not. */
internal fun StillTheme.own(was: Color, of: (StillColors) -> Color): Color =
    of(c).let { now -> if (now == of(if (!dark) StillTokens.light else if (name == "oled") StillTokens.oled else StillTokens.dark)) was else now }

/**
 * A time of the kit's own that no token names, stretched as the look stretches the token it
 * sits by: [ms] at Still's [still], in step with the look's [now].
 */
internal fun inStep(ms: Int, now: Int, still: Int): Int = if (now == still) ms else (ms * now / still.toFloat()).roundToInt()
/** Short glides (a swatch growing, a knob widening): in step with the segment slide. */
internal fun StillMotion.glide(ms: Int): Int = inStep(ms, segmentSlideMs, StillTokens.segmentSlideMs)
/** Folds: in step with the press letting go. */
internal fun StillMotion.fold(ms: Int): Int = inStep(ms, pressOutMs, StillTokens.pressOutMs)

val LocalStill = staticCompositionLocalOf { theme("oled", true) }

/** The theme [name] (oled, dark, light, system) of [look]. */
fun theme(name: String, systemDark: Boolean, look: StillLook = StillLook.Still, type: StillType = Type): StillTheme = when (name) {
    // The scrim sits a step off the canvas: Still's own step, or the pack's canvas itself.
    "light" -> look.light.let { c -> StillTheme("light", c, false, c.canvas, if (c.canvas == StillTokens.light.canvas) Color(0xFFEDEDEA) else c.canvas, look, type) }
    "dark" -> look.dark.let { c -> StillTheme("dark", c, true, c.canvas, if (c.canvas == StillTokens.dark.canvas) Color(0xFF0B0C0B) else c.canvas, look, type) }
    "system" -> if (systemDark) theme("dark", true, look, type).copy(name = "system") else theme("light", false, look, type).copy(name = "system")
    else -> look.oled.let { c -> StillTheme("oled", c, true, c.canvas, c.canvas, look, type) }
}

/**
 * The kit's theme root: hands [name]'s theme of [look] down the tree, selected text in the
 * theme's own colours (never Android's blue), and the look's haptic strength to [Tactile].
 * [font] is a pack font's family, when the look names one ([rememberStillPacks] loads it).
 * [packs] (the app's own, by itself) brings the rest a pack may bring: every icon of the
 * shared set, the six sounds, and what [StillBackground], [StillCover] and the gestures read.
 */
@Composable
fun StillThemed(name: String, look: StillLook = StillLook.Still, font: FontFamily? = null, packs: PacksState? = StillPage.packs, content: @Composable () -> Unit) {
    val still = theme(name, isSystemInDarkTheme(), look, StillType(look.typeScale, font ?: Inter))
    SideEffect { Tactile.strength = look.haptics }
    val selection = TextSelectionColors(handleColor = still.c.text, backgroundColor = still.c.text.copy(alpha = .28f))
    val m = look.motion
    CompositionLocalProvider(
        LocalStill provides still, LocalTextSelectionColors provides selection, LocalPacks provides packs,
        LocalStillIcons provides (packs?.icons ?: emptyMap()), LocalStillIconMotion provides StillIconMotion(m.glide(300), m.ease),
    ) {
        // Sheets cover the screen even when opened from inside a list (one host per app).
        if (LocalSheetLayer.current == null) SheetHost(content) else content()
    }
}

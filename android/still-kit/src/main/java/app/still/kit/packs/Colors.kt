// Colours as ui/still-packs.js reads them: the forms the spec allows, WCAG contrast,
// the hue gap between on and danger, and box shadows.
package app.still.kit.packs

import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow

/** [r, g, b, a]: r, g, b 0 to 255, a 0 to 1. */
typealias Rgba = DoubleArray

object PackColors {
    private val HEX = Regex("^#([0-9a-f]{3}|[0-9a-f]{6})$")
    private const val N = "(\\d{1,3}(?:\\.\\d+)?|\\.\\d+)"
    private val RGB = Regex("^rgba?\\(\\s*$N\\s*,\\s*$N\\s*,\\s*$N\\s*(?:,\\s*$N\\s*)?\\)$")

    /** Only #rgb, #rrggbb, rgb(), rgba() and transparent; null for anything else. */
    fun parse(input: Any?): Rgba? {
        if (input !is String) return null
        val s = input.trim().lowercase()
        if (s == "transparent") return doubleArrayOf(0.0, 0.0, 0.0, 0.0)
        HEX.matchEntire(s)?.let { m ->
            val x = m.groupValues[1].let { if (it.length == 3) it.map { c -> "$c$c" }.joinToString("") else it }
            return doubleArrayOf(x.substring(0, 2).toInt(16).toDouble(), x.substring(2, 4).toInt(16).toDouble(), x.substring(4, 6).toInt(16).toDouble(), 1.0)
        }
        val m = RGB.matchEntire(s) ?: return null
        val c = (1..3).map { m.groupValues[it].toDouble() }
        val a = m.groups[4]?.value?.toDouble() ?: 1.0
        if (c.any { it > 255 } || a > 1) return null
        return doubleArrayOf(c[0], c[1], c[2], a)
    }

    private fun lin(v0: Double): Double { val v = v0 / 255; return if (v <= 0.04045) v / 12.92 else ((v + 0.055) / 1.055).pow(2.4) }
    private fun luminance(c: Rgba) = 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2])

    /** A colour laid over an opaque one. */
    fun over(fg: Rgba, bg: Rgba): Rgba = doubleArrayOf(
        fg[0] * fg[3] + bg[0] * (1 - fg[3]), fg[1] * fg[3] + bg[1] * (1 - fg[3]), fg[2] * fg[3] + bg[2] * (1 - fg[3]), 1.0)

    /** WCAG contrast of a (possibly see-through) colour on an opaque background. */
    fun contrast(fg: Rgba, bg: Rgba): Double {
        val a = luminance(over(fg, bg)); val b = luminance(bg)
        return (max(a, b) + 0.05) / (min(a, b) + 0.05)
    }

    private fun hueChroma(c: Rgba): Pair<Double, Double> {
        val (r, g, b) = Triple(c[0], c[1], c[2])
        val mx = max(r, max(g, b)) / 255; val mn = min(r, min(g, b)) / 255; val ch = mx - mn
        if (ch == 0.0) return 0.0 to 0.0
        val rr = r / 255; val gg = g / 255; val bb = b / 255
        var h = if (mx == rr) ((gg - bb) / ch) % 6 else if (mx == gg) (bb - rr) / ch + 2 else (rr - gg) / ch + 4
        h *= 60
        return ((h + 360) % 360) to ch
    }

    /** On and danger stay apart: both clearly coloured, 60 degrees of hue between them. */
    fun huesApart(a: Rgba, b: Rgba): Boolean {
        val (hx, cx) = hueChroma(a); val (hy, cy) = hueChroma(b)
        if (cx < 0.2 || cy < 0.2) return false
        val d = abs(hx - hy)
        return min(d, 360 - d) >= 60
    }

    fun isBlack(v: Any?): Boolean = parse(v)?.let { it[0] == 0.0 && it[1] == 0.0 && it[2] == 0.0 && it[3] == 1.0 } ?: false

    /** Splits a CSS list at top level commas. */
    private fun topSplit(s: String): List<String> {
        val out = ArrayList<String>(); var depth = 0; val cur = StringBuilder()
        for (ch in s) {
            if (ch == '(') depth++
            if (ch == ')') depth--
            if (ch == ',' && depth == 0) { out += cur.toString().trim(); cur.clear() } else cur.append(ch)
        }
        out += cur.toString().trim()
        return out
    }

    class ShadowLayer(val x: Double, val y: Double, val blur: Double, val spread: Double, val color: Rgba)

    private val SHADOW_BAD = Regex("url\\(|var\\(|gradient|inset", RegexOption.IGNORE_CASE)
    private val SHADOW_COLOR = Regex("(rgba?\\([^)]*\\)|#[0-9a-f]{3,6}\\b|transparent)", RegexOption.IGNORE_CASE)
    private val LENGTH = Regex("^-?(\\d+(\\.\\d+)?|\\.\\d+)(px)?$")
    private val ZERO = Regex("^-?0$")

    /** A box shadow as layers, or null. */
    fun parseShadow(s: Any?): List<ShadowLayer>? {
        if (s !is String || SHADOW_BAD.containsMatchIn(s)) return null
        val layers = ArrayList<ShadowLayer>()
        for (part in topSplit(s)) {
            val m = SHADOW_COLOR.find(part) ?: return null
            val color = parse(m.groupValues[1])
            val lens = part.replaceFirst(m.groupValues[1], " ").trim().split(Regex("\\s+")).filter { it.isNotEmpty() }
            if (color == null || lens.size < 2 || lens.size > 4) return null
            val px = lens.map { l -> if (LENGTH.matches(l) && (l == "0" || l.endsWith("px") || ZERO.matches(l))) l.removeSuffix("px").toDouble() else Double.NaN }
            if (px.any { it.isNaN() }) return null
            layers += ShadowLayer(px[0], px[1], px.getOrElse(2) { 0.0 }, px.getOrElse(3) { 0.0 }, color)
        }
        return layers
    }
}

/**
 * The colours that mean something in a trusted row on a pack's canvas (PACK-FORMAT.md, Trusted
 * parts): Still's own, moved towards black or white only as far as [canvas] needs (4.5:1, or
 * the colour's own contrast on Still's canvas where that is lower). The twin of trustedColors
 * in ui/still-packs.js; both read fixtures/trusted.json.
 */
object TrustedColors {
    val MEANING = listOf("still-switch-on", "still-danger", "still-danger-press", "still-changed")

    fun of(canvas: Rgba, context: String): Map<String, String> {
        val still = Look.STILL_COLORS.getValue(context)
        val home = PackColors.parse(still["still-canvas"])!!
        val end = if (PackColors.contrast(doubleArrayOf(255.0, 255.0, 255.0, 1.0), canvas) >= PackColors.contrast(doubleArrayOf(0.0, 0.0, 0.0, 1.0), canvas)) 255.0 else 0.0
        return MEANING.associateWith { key ->
            val own = PackColors.parse(still[key])!!
            val floor = min(4.5, PackColors.contrast(own, home))
            for (i in 0..20) {
                val c = DoubleArray(4) { n -> if (n == 3) 1.0 else Math.round(own[n] + (end - own[n]) * (i / 20.0)).toDouble() }
                if (PackColors.contrast(c, canvas) + 1e-9 >= floor) return@associateWith if (i == 0) still[key] as String else "#%02x%02x%02x".format(c[0].toInt(), c[1].toInt(), c[2].toInt())
            }
            if (end > 0) "#ffffff" else "#000000"
        }
    }
}

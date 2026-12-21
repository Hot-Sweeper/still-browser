// A pack's pictures on screen. SVGs arrive cleaned by the engine (shapes only, no scripts,
// no links, nothing outside themselves), so this draws just those shapes: paths, circles,
// ellipses, rects, lines, polylines, polygons and groups, with fills, strokes, opacity,
// transforms and gradients. currentColor takes the tint. PNG and WebP decode through
// Android's own decoder.
package app.still.kit

import android.graphics.BitmapFactory
import android.util.Xml
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Matrix
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathFillType
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Fill
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.still.kit.packs.PackImage
import org.xmlpull.v1.XmlPullParser
import java.io.StringReader
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin
import kotlin.math.tan

/** A cleaned SVG as shapes to draw. */
class PackSvgArt private constructor(val viewBox: Rect, private val shapes: List<Shape>, private val paints: Map<String, Gradient>) : StillIconArt {
    private class Shape(val path: Path, val matrix: Matrix, val fill: String?, val stroke: String?, val strokeWidth: Float, val cap: StrokeCap, val join: StrokeJoin, val opacity: Float, val fillOpacity: Float, val strokeOpacity: Float)
    private class Gradient(val radial: Boolean, val stops: List<Pair<Float, Color>>, val user: Boolean, val a: Map<String, String>)

    override fun draw(scope: DrawScope, tint: Color) = draw(scope, tint, fill = false)

    /** [fill]: covers the whole space (cut at the edges) instead of fitting inside it. */
    fun draw(scope: DrawScope, tint: Color, fill: Boolean) = with(scope) {
        val sx = size.width / viewBox.width
        val sy = size.height / viewBox.height
        val s = if (fill) maxOf(sx, sy) else minOf(sx, sy)
        withTransform({
            if (fill) clipRect()
            translate((size.width - viewBox.width * s) / 2f, (size.height - viewBox.height * s) / 2f)
            scale(s, s, Offset.Zero)
            translate(-viewBox.left, -viewBox.top)
        }) {
            for (sh in shapes) {
                val p = Path().apply { addPath(sh.path); transform(sh.matrix) }
                fun brush(v: String?, alpha: Float): Brush? {
                    if (v == null || v == "none") return null
                    if (v == "currentColor") return androidx.compose.ui.graphics.SolidColor(tint.copy(alpha = tint.alpha * alpha))
                    Regex("^url\\(#([\\w-]+)\\)$").matchEntire(v)?.let { m -> return paints[m.groupValues[1]]?.let { gradient(it, p.getBounds(), alpha) } }
                    return cssColor(v)?.let { c -> androidx.compose.ui.graphics.SolidColor(c.copy(alpha = c.alpha * alpha)) }
                }
                brush(sh.fill, sh.opacity * sh.fillOpacity)?.let { drawPath(p, it, style = Fill) }
                brush(sh.stroke, sh.opacity * sh.strokeOpacity)?.let { drawPath(p, it, style = Stroke(sh.strokeWidth * sh.matrix.scaleOf(), cap = sh.cap, join = sh.join)) }
            }
        }
    }

    private fun Matrix.scaleOf(): Float { val v = values; return kotlin.math.sqrt(kotlin.math.abs(v[Matrix.ScaleX] * v[Matrix.ScaleY] - v[Matrix.SkewX] * v[Matrix.SkewY])) }

    private fun gradient(g: Gradient, box: Rect, alpha: Float): Brush {
        fun n(k: String, d: Float): Float {
            val raw = g.a[k] ?: return if (g.user) (if (k == "x2") box.right else if (k == "x1") box.left else d) else d
            val pct = raw.endsWith("%")
            val x = raw.removeSuffix("%").toFloatOrNull() ?: return d
            return if (pct) x / 100f else x
        }
        fun bx(f: Float) = if (g.user) f else box.left + f * box.width
        fun by(f: Float) = if (g.user) f else box.top + f * box.height
        val stops = g.stops.map { (o, c) -> o to c.copy(alpha = c.alpha * alpha) }.toTypedArray()
        if (stops.size < 2) return androidx.compose.ui.graphics.SolidColor(stops.firstOrNull()?.second ?: Color.Transparent)
        return if (g.radial) Brush.radialGradient(*stops, center = Offset(bx(n("cx", .5f)), by(n("cy", .5f))), radius = (if (g.user) n("r", .5f) else n("r", .5f) * maxOf(box.width, box.height)).coerceAtLeast(0.01f))
        else Brush.linearGradient(*stops, start = Offset(bx(n("x1", 0f)), by(n("y1", 0f))), end = Offset(bx(n("x2", 1f)), by(n("y2", 0f))))
    }

    companion object {
        /** [mono]: an icon or a logo, drawn in one colour, so a shape that names no fill takes the tint and not SVG's black. */
        fun parse(svg: String, mono: Boolean = false): PackSvgArt? = runCatching { read(svg, if (mono) "currentColor" else "#000") }.getOrNull()

        private fun read(svg: String, unfilled: String): PackSvgArt {
            val x = Xml.newPullParser()
            x.setInput(StringReader(svg))
            val shapes = ArrayList<Shape>()
            val paints = HashMap<String, Gradient>()
            var viewBox = Rect(0f, 0f, 24f, 24f)
            class Ctx(val m: Matrix, val a: Map<String, String>)
            val stack = ArrayList<Ctx>()
            var grad: Triple<String, Boolean, Map<String, String>>? = null
            val gradStops = ArrayList<Pair<Float, Color>>()
            fun inherit(k: String) = stack.asReversed().firstNotNullOfOrNull { it.a[k] }
            while (x.next() != XmlPullParser.END_DOCUMENT) {
                when (x.eventType) {
                    XmlPullParser.START_TAG -> {
                        val a = (0 until x.attributeCount).associate { x.getAttributeName(it) to x.getAttributeValue(it) }
                        val parent = stack.lastOrNull()?.m ?: Matrix()
                        val m = Matrix().apply { setFrom(parent); a["transform"]?.let { timesAssign(transformOf(it)) } }
                        when (x.name) {
                            "svg" -> {
                                a["viewBox"]?.split(Regex("[\\s,]+"))?.mapNotNull { it.toFloatOrNull() }?.takeIf { it.size == 4 && it[2] > 0 && it[3] > 0 }?.let { viewBox = Rect(it[0], it[1], it[0] + it[2], it[1] + it[3]) }
                                    ?: run { val w = a["width"]?.toFloatOrNull(); val h = a["height"]?.toFloatOrNull(); if (w != null && h != null && w > 0 && h > 0) viewBox = Rect(0f, 0f, w, h) }
                            }
                            "linearGradient", "radialGradient" -> { grad = Triple(a["id"] ?: "", x.name == "radialGradient", a); gradStops.clear() }
                            "stop" -> {
                                val off = a["offset"]?.let { if (it.endsWith("%")) it.removeSuffix("%").toFloatOrNull()?.div(100f) else it.toFloatOrNull() } ?: 0f
                                val c = cssColor(a["stop-color"] ?: "#000") ?: Color.Black
                                gradStops += off.coerceIn(0f, 1f) to c.copy(alpha = c.alpha * (a["stop-opacity"]?.toFloatOrNull() ?: 1f))
                            }
                            else -> {
                                val path = shapeOf(x.name, a)
                                stack += Ctx(m, a)
                                if (path != null) {
                                    fun v(k: String) = a[k] ?: inherit(k)
                                    path.fillType = if (v("fill-rule") == "evenodd") PathFillType.EvenOdd else PathFillType.NonZero
                                    shapes += Shape(
                                        path, m, v("fill") ?: unfilled, v("stroke"), v("stroke-width")?.toFloatOrNull() ?: 1f,
                                        when (v("stroke-linecap")) { "round" -> StrokeCap.Round; "square" -> StrokeCap.Square; else -> StrokeCap.Butt },
                                        when (v("stroke-linejoin")) { "round" -> StrokeJoin.Round; "bevel" -> StrokeJoin.Bevel; else -> StrokeJoin.Miter },
                                        stack.fold(1f) { o, c -> o * (c.a["opacity"]?.toFloatOrNull() ?: 1f) },
                                        v("fill-opacity")?.toFloatOrNull() ?: 1f, v("stroke-opacity")?.toFloatOrNull() ?: 1f,
                                    )
                                }
                                continue
                            }
                        }
                        stack += Ctx(m, if (x.name == "svg") a else emptyMap())
                    }
                    XmlPullParser.END_TAG -> {
                        if ((x.name == "linearGradient" || x.name == "radialGradient") && grad != null) {
                            val (id, radial, a) = grad!!
                            if (id.isNotEmpty()) paints[id] = Gradient(radial, gradStops.toList(), a["gradientUnits"] == "userSpaceOnUse", a)
                            grad = null
                        }
                        if (stack.isNotEmpty()) stack.removeAt(stack.size - 1)
                    }
                }
            }
            return PackSvgArt(viewBox, shapes, paints)
        }

        private fun f(a: Map<String, String>, k: String) = a[k]?.removeSuffix("px")?.toFloatOrNull() ?: 0f

        private fun shapeOf(tag: String, a: Map<String, String>): Path? = when (tag) {
            "path" -> a["d"]?.let { runCatching { PathParser().parsePathString(it).toPath() }.getOrNull() }
            "circle" -> Path().apply { val r = f(a, "r"); addOval(Rect(Offset(f(a, "cx"), f(a, "cy")), r)) }
            "ellipse" -> Path().apply { val cx = f(a, "cx"); val cy = f(a, "cy"); addOval(Rect(cx - f(a, "rx"), cy - f(a, "ry"), cx + f(a, "rx"), cy + f(a, "ry"))) }
            "rect" -> Path().apply {
                val r = Rect(f(a, "x"), f(a, "y"), f(a, "x") + f(a, "width"), f(a, "y") + f(a, "height"))
                val rx = a["rx"]?.toFloatOrNull() ?: a["ry"]?.toFloatOrNull() ?: 0f
                val ry = a["ry"]?.toFloatOrNull() ?: rx
                if (rx > 0f) addRoundRect(androidx.compose.ui.geometry.RoundRect(r, androidx.compose.ui.geometry.CornerRadius(rx, ry))) else addRect(r)
            }
            "line" -> Path().apply { moveTo(f(a, "x1"), f(a, "y1")); lineTo(f(a, "x2"), f(a, "y2")) }
            "polyline", "polygon" -> Path().apply {
                val n = (a["points"] ?: "").split(Regex("[\\s,]+")).mapNotNull { it.toFloatOrNull() }
                for (i in 0 until n.size / 2) if (i == 0) moveTo(n[0], n[1]) else lineTo(n[2 * i], n[2 * i + 1])
                if (tag == "polygon") close()
            }
            else -> null
        }

        /** matrix(), translate(), scale(), rotate(), skewX(), skewY(), in order. */
        private fun transformOf(s: String): Matrix {
            val out = Matrix()
            for (m in Regex("(matrix|translate|scale|rotate|skewX|skewY)\\s*\\(([^)]*)\\)").findAll(s)) {
                val n = m.groupValues[2].split(Regex("[\\s,]+")).mapNotNull { it.toFloatOrNull() }
                val t = Matrix()
                when (m.groupValues[1]) {
                    "matrix" -> if (n.size == 6) t.values.apply {
                        this[Matrix.ScaleX] = n[0]; this[Matrix.SkewY] = n[1]; this[Matrix.SkewX] = n[2]; this[Matrix.ScaleY] = n[3]; this[Matrix.TranslateX] = n[4]; this[Matrix.TranslateY] = n[5]
                    }
                    "translate" -> t.translate(n.getOrElse(0) { 0f }, n.getOrElse(1) { 0f })
                    "scale" -> t.scale(n.getOrElse(0) { 1f }, n.getOrElse(1) { n.getOrElse(0) { 1f } })
                    "rotate" -> { val cx = n.getOrElse(1) { 0f }; val cy = n.getOrElse(2) { 0f }; t.translate(cx, cy); t.rotateZ(n.getOrElse(0) { 0f }); t.translate(-cx, -cy) }
                    "skewX" -> t.values[Matrix.SkewX] = tan(n.getOrElse(0) { 0f } * PI.toFloat() / 180f)
                    "skewY" -> t.values[Matrix.SkewY] = tan(n.getOrElse(0) { 0f } * PI.toFloat() / 180f)
                }
                out.timesAssign(t)
            }
            return out
        }

        @Suppress("unused") private fun deg(r: Float) = Offset(cos(r), sin(r))
    }
}

/** A pack's one-colour SVG (its logo, an icon) in [tint]. */
@Composable
fun PackSvg(svg: String, tint: Color, size: Dp = 22.dp, modifier: Modifier = Modifier) {
    val art = remember(svg) { PackSvgArt.parse(svg, mono = true) } ?: return
    Canvas(modifier.size(size)) { art.draw(this, tint) }
}

/** A pack's picture or SVG. A picture is decoded by Android's own decoder, never handed on as-is. */
@Composable
fun PackPicture(image: PackImage, tint: Color, modifier: Modifier = Modifier, contentScale: ContentScale = ContentScale.Crop, description: String? = null) {
    when (image) {
        is PackImage.Svg -> {
            val art = remember(image.svg) { PackSvgArt.parse(image.svg) } ?: return
            Canvas(modifier) { art.draw(this, tint) }
        }
        is PackImage.Picture -> {
            val bmp = remember(image) { runCatching { BitmapFactory.decodeByteArray(image.bytes, 0, image.bytes.size)?.asImageBitmap() }.getOrNull() } ?: return
            Image(bmp, description, modifier, contentScale = contentScale)
        }
    }
}

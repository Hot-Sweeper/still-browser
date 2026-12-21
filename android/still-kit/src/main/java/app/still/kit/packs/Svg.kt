// SVG from a pack, cleaned on install as ui/still-packs.js cleans it: rebuilt from shapes,
// paths, groups and gradients only, so nothing the file carried survives except those.
package app.still.kit.packs

object PackSvg {
    private val TAGS = setOf("svg", "g", "path", "circle", "ellipse", "rect", "line", "polyline", "polygon", "defs", "lineargradient", "radialgradient", "stop")
    private val ATTRS = setOf("viewbox", "width", "height", "d", "x", "y", "x1", "y1", "x2", "y2", "cx", "cy", "r", "rx", "ry", "fx", "fy", "points", "transform", "fill", "fill-rule", "fill-opacity", "clip-rule", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin", "stroke-miterlimit", "stroke-dasharray", "stroke-dashoffset", "stroke-opacity", "opacity", "id", "offset", "stop-color", "stop-opacity", "gradientunits", "gradienttransform", "spreadmethod", "vector-effect")
    private val CASE = mapOf("viewbox" to "viewBox", "lineargradient" to "linearGradient", "radialgradient" to "radialGradient", "gradientunits" to "gradientUnits", "gradienttransform" to "gradientTransform", "spreadmethod" to "spreadMethod")

    private val ENTITY = Regex("<!ENTITY|<!DOCTYPE[^>]*\\[", RegexOption.IGNORE_CASE)
    private val XML = Regex("<\\?xml[^>]*\\?>", RegexOption.IGNORE_CASE)
    private val COMMENT = Regex("<!--[\\s\\S]*?-->")
    private val DOCTYPE = Regex("<!DOCTYPE[^>]*>", RegexOption.IGNORE_CASE)
    private val TAG = Regex("<\\s*(/)?\\s*([a-zA-Z][\\w:.-]*)((?:\\s+[^\\s=>/]+(?:\\s*=\\s*(?:\"[^\"]*\"|'[^']*'|[^\\s>]+))?)*)\\s*(/)?\\s*>|([^<]+)|(<)")
    private val ATTR = Regex("([^\\s=>/]+)(?:\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s>]+)))?")
    private val UNSAFE = Regex("[<>]|javascript:|data:|expression|@import", RegexOption.IGNORE_CASE)
    private val URL = Regex("url\\(", RegexOption.IGNORE_CASE)
    private val LOCAL_URL = Regex("^url\\(\\s*#([\\w-]+)\\s*\\)$")
    private val AMP = Regex("&(?!(amp|lt|gt|quot|#\\d+);)")
    private val VIEWBOX = Regex("viewBox=\"([^\"]*)\"")

    /** The clean markup, or why it cannot be used. */
    sealed class Result {
        class Clean(val svg: String) : Result()
        class Refused(val why: String) : Result()
    }

    private class Open(val tag: String, val keep: Boolean)

    /** [mono]: drawn in currentColor only. [grid]: the viewBox must be 0 0 grid grid. */
    fun clean(source: ByteArray, mono: Boolean = false, grid: Int? = null, words: PackWords = PackWords.EN): Result = clean(String(source, Charsets.UTF_8), mono, grid, words)

    fun clean(s: String, mono: Boolean = false, grid: Int? = null, words: PackWords = PackWords.EN): Result {
        if (ENTITY.containsMatchIn(s)) return Result.Refused(words.svgEntities)
        val body = DOCTYPE.replaceFirst(COMMENT.replace(XML.replaceFirst(s, ""), ""), "")
        val out = ArrayList<String>()
        val stack = ArrayList<Open>()
        val ids = HashSet<String>()
        val refs = ArrayList<String>()
        var root = false
        var why: String? = null
        for (m in TAG.findAll(body)) {
            if (why != null) break
            if (m.groups[6] != null) { why = words.svgBroken; break }
            if (m.groups[5] != null) continue // text inside shapes is dropped
            val close = m.groups[1] != null
            val tag = m.groupValues[2].lowercase()
            val self = m.groups[4] != null
            if (close) {
                val top = stack.removeLastOrNull()
                if (top == null || top.tag != tag) { why = words.svgBroken; break }
                if (top.keep) out += "</${CASE[tag] ?: tag}>"
                continue
            }
            val keep = tag in TAGS && stack.all { it.keep }
            if (!root) { if (tag != "svg") { why = words.svgStart; break }; root = true }
            if (keep) {
                val attrs = ArrayList<String>()
                for (a in ATTR.findAll(m.groupValues[3])) {
                    val name = a.groupValues[1].lowercase()
                    val v = (a.groups[2]?.value ?: a.groups[3]?.value ?: a.groups[4]?.value ?: "").trim()
                    if (name !in ATTRS) continue
                    if (UNSAFE.containsMatchIn(v)) continue
                    if (URL.containsMatchIn(v)) {
                        val r = LOCAL_URL.matchEntire(v)
                        if (r == null || name !in listOf("fill", "stroke")) continue
                        refs += r.groupValues[1]
                    }
                    if (name == "id") ids += v
                    if (mono && name in listOf("fill", "stroke", "stop-color") && v.lowercase() !in listOf("none", "currentcolor")) {
                        why = words.svgColour(v); break
                    }
                    attrs += "${CASE[name] ?: name}=\"${AMP.replace(v, "&amp;").replace("\"", "&quot;")}\""
                }
                if (tag == "svg" && stack.isEmpty()) {
                    val vb = VIEWBOX.find(attrs.joinToString(" "))
                    if (grid != null && (vb == null || vb.groupValues[1].trim().split(Regex("[\\s,]+")).joinToString(" ") { Json.num(it.toDoubleOrNull() ?: Double.NaN).let { n -> if (n == "null") "NaN" else n } } != "0 0 $grid $grid")) {
                        why = words.svgGrid(grid); break
                    }
                    attrs.add(0, "xmlns=\"http://www.w3.org/2000/svg\"")
                }
                out += "<${CASE[tag] ?: tag}${if (attrs.isNotEmpty()) " ${attrs.joinToString(" ")}" else ""}${if (self) "/>" else ">"}"
                if (!self) stack += Open(tag, true)
            } else if (!self) stack += Open(tag, false)
        }
        if (why == null && stack.isNotEmpty()) why = words.svgBroken
        if (why == null && refs.any { it !in ids }) why = words.svgOutside
        return if (why != null) Result.Refused(why) else Result.Clean(out.joinToString(""))
    }
}

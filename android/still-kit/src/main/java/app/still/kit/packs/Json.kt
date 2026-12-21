// A small JSON reader and writer with JavaScript's value model, so the Kotlin pack engine
// reads a manifest exactly as ui/still-packs.js does: numbers are Doubles, objects keep
// their key order, and a key that is absent differs from one that holds null.
// Plain Kotlin, no Android: the engine's JVM tests use it as the app does.
package app.still.kit.packs

class JsonError(message: String) : Exception(message)

object Json {
    /** Objects are LinkedHashMap<String, Any?>, arrays List<Any?>, numbers Double. */
    fun parse(text: String): Any? {
        val p = Parser(text)
        p.space()
        val v = p.value()
        p.space()
        if (p.i != text.length) throw JsonError("Unexpected text at ${p.i}")
        return v
    }

    fun stringify(v: Any?): String = StringBuilder().also { write(it, v) }.toString()

    private fun write(out: StringBuilder, v: Any?) {
        when (v) {
            null -> out.append("null")
            is Boolean -> out.append(v)
            is Number -> out.append(num(v.toDouble()))
            is String -> quote(out, v)
            is OptionRef -> { out.append("{\"option\":"); quote(out, v.option); out.append('}') }
            is Map<*, *> -> {
                out.append('{')
                var first = true
                for ((k, x) in v) {
                    if (x === Undefined) continue
                    if (!first) out.append(',')
                    first = false
                    quote(out, k.toString()); out.append(':'); write(out, x)
                }
                out.append('}')
            }
            is Iterable<*> -> {
                out.append('[')
                v.forEachIndexed { i, x -> if (i > 0) out.append(','); write(out, x) }
                out.append(']')
            }
            is DoubleArray -> write(out, v.toList())
            else -> quote(out, v.toString())
        }
    }

    private fun quote(out: StringBuilder, s: String) {
        out.append('"')
        for (c in s) when {
            c == '"' -> out.append("\\\"")
            c == '\\' -> out.append("\\\\")
            c == '\n' -> out.append("\\n")
            c == '\r' -> out.append("\\r")
            c == '\t' -> out.append("\\t")
            c == '\b' -> out.append("\\b")
            c == '\u000c' -> out.append("\\f")
            c < ' ' -> out.append("\\u%04x".format(c.code))
            else -> out.append(c)
        }
        out.append('"')
    }

    /** A number as JavaScript writes it: 1, 1.25, 0.5. */
    fun num(d: Double): String {
        if (d.isNaN() || d.isInfinite()) return "null"
        if (d == Math.floor(d) && Math.abs(d) < 1e15) return d.toLong().toString()
        val s = d.toString()
        val e = s.indexOf('E')
        if (e < 0) return s
        val mant = s.substring(0, e).removeSuffix(".0")
        val exp = s.substring(e + 1).toInt()
        return "${mant}e${if (exp > 0) "+" else ""}$exp"
    }

    private class Parser(val s: String) {
        var i = 0

        fun space() { while (i < s.length && s[i] in " \t\n\r") i++ }

        fun value(): Any? {
            if (i >= s.length) throw JsonError("Unexpected end")
            return when (val c = s[i]) {
                '{' -> obj()
                '[' -> arr()
                '"' -> str()
                't' -> word("true", true)
                'f' -> word("false", false)
                'n' -> word("null", null)
                else -> if (c == '-' || c in '0'..'9') number() else throw JsonError("Unexpected '$c' at $i")
            }
        }

        private fun word(w: String, v: Any?): Any? {
            if (!s.startsWith(w, i)) throw JsonError("Unexpected text at $i")
            i += w.length
            return v
        }

        private fun obj(): Map<String, Any?> {
            val out = LinkedHashMap<String, Any?>()
            i++
            space()
            if (i < s.length && s[i] == '}') { i++; return out }
            while (true) {
                space()
                if (i >= s.length || s[i] != '"') throw JsonError("Expected a name at $i")
                val k = str()
                space()
                if (i >= s.length || s[i] != ':') throw JsonError("Expected ':' at $i")
                i++
                space()
                // A repeated name: the last one counts, as in JavaScript, but it keeps its first place.
                out[k] = value()
                space()
                if (i >= s.length) throw JsonError("Unexpected end")
                if (s[i] == ',') { i++; continue }
                if (s[i] == '}') { i++; return out }
                throw JsonError("Expected ',' or '}' at $i")
            }
        }

        private fun arr(): List<Any?> {
            val out = ArrayList<Any?>()
            i++
            space()
            if (i < s.length && s[i] == ']') { i++; return out }
            while (true) {
                space()
                out += value()
                space()
                if (i >= s.length) throw JsonError("Unexpected end")
                if (s[i] == ',') { i++; continue }
                if (s[i] == ']') { i++; return out }
                throw JsonError("Expected ',' or ']' at $i")
            }
        }

        private fun str(): String {
            val b = StringBuilder()
            i++
            while (true) {
                if (i >= s.length) throw JsonError("Unterminated string")
                val c = s[i++]
                when {
                    c == '"' -> return b.toString()
                    c == '\\' -> {
                        if (i >= s.length) throw JsonError("Unterminated string")
                        when (val e = s[i++]) {
                            '"' -> b.append('"'); '\\' -> b.append('\\'); '/' -> b.append('/')
                            'b' -> b.append('\b'); 'f' -> b.append('\u000c'); 'n' -> b.append('\n')
                            'r' -> b.append('\r'); 't' -> b.append('\t')
                            'u' -> {
                                if (i + 4 > s.length) throw JsonError("Bad escape")
                                b.append(s.substring(i, i + 4).toIntOrNull(16)?.toChar() ?: throw JsonError("Bad escape"))
                                i += 4
                            }
                            else -> throw JsonError("Bad escape '\\$e'")
                        }
                    }
                    c < ' ' -> throw JsonError("Control character in string")
                    else -> b.append(c)
                }
            }
        }

        private fun number(): Double {
            val start = i
            if (s[i] == '-') i++
            if (i < s.length && s[i] == '0') i++
            else if (i < s.length && s[i] in '1'..'9') while (i < s.length && s[i].isDigit()) i++
            else throw JsonError("Bad number at $start")
            if (i < s.length && s[i] == '.') {
                i++
                if (i >= s.length || !s[i].isDigit()) throw JsonError("Bad number at $start")
                while (i < s.length && s[i].isDigit()) i++
            }
            if (i < s.length && (s[i] == 'e' || s[i] == 'E')) {
                i++
                if (i < s.length && (s[i] == '+' || s[i] == '-')) i++
                if (i >= s.length || !s[i].isDigit()) throw JsonError("Bad number at $start")
                while (i < s.length && s[i].isDigit()) i++
            }
            return s.substring(start, i).toDouble()
        }
    }
}

/** JavaScript's undefined, where it differs from null: a value left out. */
object Undefined { override fun toString() = "undefined" }

/* JavaScript's view of a value, for the engine's rules. */
internal fun isObj(v: Any?): Boolean = v is Map<*, *>
internal fun isNum(v: Any?): Boolean = v is Double && v.isFinite() || (v is Number && v !is Double && v.toDouble().isFinite())
internal fun isInteger(v: Any?): Boolean = isNum(v) && (v as Number).toDouble().let { it == Math.floor(it) }
internal fun asDouble(v: Any?): Double = (v as Number).toDouble()

@Suppress("UNCHECKED_CAST")
internal fun Any?.obj(): MutableMap<String, Any?> = this as MutableMap<String, Any?>
internal fun Map<*, *>.has(k: String) = containsKey(k) && this[k] !== Undefined
/** o[k], undefined when absent. */
internal fun Map<*, *>.at(k: String): Any? = if (containsKey(k)) this[k] else Undefined

/** JSON.stringify(v), with undefined as JavaScript prints it in a template. */
internal fun js(v: Any?): String = if (v === Undefined) "undefined" else Json.stringify(v)

/** `${v}` in a JavaScript template. */
internal fun tpl(v: Any?): String = when (v) {
    Undefined -> "undefined"
    null -> "null"
    is Number -> Json.num(v.toDouble())
    is Map<*, *>, is OptionRef -> "[object Object]"
    is List<*> -> v.joinToString(",") { if (it == null || it === Undefined) "" else tpl(it) }
    else -> v.toString()
}

/** a === b for JSON values. */
internal fun same(a: Any?, b: Any?): Boolean = when {
    a is Number && b is Number -> a.toDouble() == b.toDouble()
    else -> a == b
}

/** Deep copy of plain JSON values. */
internal fun copyJson(v: Any?): Any? = when (v) {
    is Map<*, *> -> LinkedHashMap<String, Any?>().also { m -> for ((k, x) in v) m[k.toString()] = copyJson(x) }
    is List<*> -> v.mapTo(ArrayList()) { copyJson(it) }
    else -> v
}

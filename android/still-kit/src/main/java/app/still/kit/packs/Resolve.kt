// resolveStack and the colour guards, as in ui/still-packs.js: the stack top first
// (your own changes, the packs, Still last), per key the first pack that sets it,
// then the contrast floor and the on and danger guards on the stacked result.
package app.still.kit.packs

/** One layer of the stack. [options] are the person's option values for this pack. */
class Layer(
    val pack: Pack,
    val on: Boolean = true,
    val parts: Map<String, Boolean> = emptyMap(),
    val options: Map<String, Any?> = emptyMap(),
    val user: Boolean = false,
    /** The person's own arrangement for this form (layout option to value) and gestures (trigger to action). */
    val arrange: Map<String, Any?> = emptyMap(),
    val gestures: Map<String, Any?> = emptyMap(),
)

/** A resolved value and the pack it came from (STILL_ID for Still, "user" for your own). */
data class From(val value: Any?, val from: String)

/** A resolved colour: [css] as written (Still may refer to another token), [value] the same after options. */
data class Picked(val css: Any?, val value: Any?, val from: String)

/** A colour that fell through to the next pack or Still, and why. [kind]: faint, text, nearOn or nearDanger. */
data class ColorNote(val key: String, val context: String, val value: Any?, val why: String, val kind: String = "faint")

class ResolvedLook(
    /** oled, dark, light: key to the colour picked. */
    val colors: Map<String, Map<String, Picked>>,
    val motion: Map<String, From?>,
    val shape: Map<String, From?>,
    val type: Map<String, From?>,
    val feel: Map<String, From?>,
) {
    /** A colour as #rrggbb or rgba(), references to other tokens followed. */
    fun color(context: String, key: String): String? {
        var v = colors[context]?.get(key)?.value as? String ?: return null
        val seen = HashSet<String>()
        while (true) {
            val r = REF.matchEntire(v) ?: return v
            if (!seen.add(r.groupValues[1])) return null
            v = colors[context]?.get(r.groupValues[1])?.value as? String ?: Look.STILL_COLORS[context]?.get(r.groupValues[1]) as? String ?: return null
        }
    }

    internal fun json(): Map<String, Any?> = linkedMapOf(
        "colors" to colors.mapValues { (_, m) -> m.mapValues { (_, p) -> linkedMapOf("css" to p.css, "value" to p.value, "from" to p.from) } },
        "motion" to motion.mapValues { it.value?.json() }, "shape" to shape.mapValues { it.value?.json() },
        "type" to type.mapValues { it.value?.json() }, "feel" to feel.mapValues { it.value?.json() },
    )

    private companion object { val REF = Regex("^\\{([\\w-]+)\\}$") }
}

internal fun From.json() = linkedMapOf("value" to value, "from" to from)

class ResolvedLayout(val name: String, val from: String, val options: Map<String, From>) {
    internal fun json(): Map<String, Any?> = linkedMapOf("name" to name, "from" to from, "options" to options.mapValues { it.value.json() })
}

/** An image or sound a pack gives: [path] in the pack, [svg] cleaned for SVG images, [picture] png or webp. */
class ResolvedFile(val path: String, val svg: String?, val picture: String?, val w: Int, val h: Int, val from: String) {
    internal fun json(): Map<String, Any?> = linkedMapOf("path" to path, "svg" to svg, "picture" to picture, "w" to w, "h" to h, "from" to from)
}

class Resolved(
    val look: ResolvedLook,
    val layout: ResolvedLayout,
    val settings: Map<String, From>,
    val images: Map<String, ResolvedFile>,
    val sounds: Map<String, ResolvedFile>,
    /** Pack id to the colours of it that fell through. */
    val notes: Map<String, List<ColorNote>>,
    /** Trigger to the action's name, "none" for nothing. Only what the app offers in this form. */
    val gestures: Map<String, From> = emptyMap(),
    /** Page to theme to its picture: dark and light, OLED only when a pack brings one for OLED. */
    val backgrounds: Map<String, Map<String, ResolvedFile?>> = emptyMap(),
)

/* A background (images, background/<place>): the picture, then as much of the canvas over it
   as Still's text needs. Muted text steps halfway to the text colour there, since a picture
   is never as even as a canvas. */

private fun ResolvedLook.rgba(cx: String, key: String): Rgba = PackColors.parse(color(cx, key))!!

/** Muted text on a picture, as rgb(). */
fun mutedOnPicture(look: ResolvedLook, cx: String): String {
    val canvas = look.rgba(cx, "still-canvas")
    val m = PackColors.over(look.rgba(cx, "still-muted"), canvas)
    val t = PackColors.over(look.rgba(cx, "still-text"), canvas)
    return "rgb(${(0..2).joinToString(", ") { Math.round((m[it] + t[it]) / 2).toString() }})"
}

/**
 * How much of the canvas goes over a picture so every text stays readable on it and on a pill
 * lying on it: 0 (none) to 1, in steps of .05. [pixels]: [r, g, b] of the picture made small.
 * The floor is 4.5:1, or the colour's own contrast on the canvas where that is lower.
 */
fun scrimFor(look: ResolvedLook, cx: String, pixels: List<DoubleArray>): Double {
    val canvas = look.rgba(cx, "still-canvas")
    val pill = look.rgba(cx, "still-pill")
    val texts = listOf(look.rgba(cx, "still-text"), PackColors.parse(mutedOnPicture(look, cx))!!, look.rgba(cx, "still-accent"))
        .map { c -> c to minOf(4.5, PackColors.contrast(c, canvas), PackColors.contrast(c, PackColors.over(pill, canvas))) }
    for (i in 0 until 20) {
        val a = i / 20.0
        if (pixels.all { p ->
                val bg = PackColors.over(doubleArrayOf(canvas[0], canvas[1], canvas[2], a), doubleArrayOf(p[0], p[1], p[2], 1.0))
                texts.all { (c, floor) -> PackColors.contrast(c, bg) + 1e-9 >= floor && PackColors.contrast(c, PackColors.over(pill, bg)) + 1e-9 >= floor }
            }) return a
    }
    return 1.0
}

object PackResolver {
    internal fun optionValue(layer: Layer, key: String): Any? {
        val o = layer.pack.options.firstOrNull { it.key == key } ?: return Undefined
        if (!layer.options.containsKey(key)) return o.default
        val v = layer.options[key]
        return (fits(o.spec, v) as? Fit.Ok)?.let { o.given(if (o.type == "list") v else it.value) } ?: o.default
    }

    internal fun deref(layer: Layer, v: Any?): Any? = if (v is OptionRef) optionValue(layer, v.option) else v

    internal fun entryHolds(layer: Layer, e: Map<String, Any?>, app: String?, form: String?): Boolean {
        if (e["elsewhere"] == true) return false
        val f = e["for"] as? Map<*, *>
        val apps = f?.get("apps") as? List<*>
        val forms = f?.get("forms") as? List<*>
        if (apps != null && app != null && app !in apps) return false
        if (forms != null && form != null && form !in forms) return false
        val w = e["when"] as? Map<*, *>
        if (w != null && !same(optionValue(layer, w["option"] as String), w["is"])) return false
        return true
    }

    fun resolve(stack: List<Layer>, app: String?, form: String = "desktop", contract: Map<String, Any?>? = null, words: PackWords = PackWords.EN): Resolved =
        resolve(stack, app, form, Contract.of(contract), words)

    fun resolve(stack: List<Layer>, app: String?, form: String, c: Contract, words: PackWords = PackWords.EN): Resolved {
        val live = stack.filter { it.on }
        val notes = LinkedHashMap<String, MutableList<ColorNote>>()
        val report = { layer: Layer, n: ColorNote -> notes.getOrPut(layer.pack.id) { ArrayList() }.add(n); Unit }
        fun partOn(l: Layer, p: String) = l.user || (l.pack.builtin && l.pack.id == Look.STILL_ID) || (l.parts[p] ?: Look.PART_ON.getValue(p))
        // A list as it shows here: what must stay, whoever wrote it, and the parts its writer could not know.
        // Where a pack's option stands for it, the option's own parts are known.
        fun shown(l: Layer, spec: Spec?, raw: Any?): Any? {
            val v = deref(l, raw)
            if (spec?.type != "list" || v !is List<*>) return v
            if (l.user) return Arrange.arrange(spec, v, Arrange.newToPerson(spec, v)).list
            val isNew = Arrange.newToPack(spec, l.pack.made)
            val offered = (raw as? OptionRef)?.let { r -> l.pack.options.firstOrNull { it.key == r.option }?.members?.map { it.value } }.orEmpty()
            return Arrange.arrange(spec, v) { isNew(it) && it !in offered }.list
        }
        // The first one here that says something counts: packs from the top down, and inside a pack its entries from
        // the last up, so a later entry changes what an earlier one said.
        fun entries(part: String): List<Pair<Layer, Map<String, Any?>>> {
            val out = ArrayList<Pair<Layer, Map<String, Any?>>>()
            for (l in live) if (partOn(l, part)) for (e in l.pack.part(part).asReversed()) if (entryHolds(l, e, app, form)) out += l to e
            return out
        }

        // Look: colours per context, then motion, shape, type and feel.
        val lookEntries = entries("look")
        val colors = LinkedHashMap<String, Map<String, Picked>>()
        for (cx in Look.CONTEXTS) {
            val cand = LinkedHashMap<String, MutableList<Cand>>()
            for (l in live) {
                if (!partOn(l, "look")) continue
                val mine = lookEntries.filter { it.first === l }.map { it.second }
                val seen = HashSet<String>()
                // Inside one pack, OLED takes what it leaves out from the same pack's dark.
                val order = if (cx == "oled") listOf("oled", "dark") else listOf(cx)
                for (from in order) for (e in mine) for ((k, raw) in ((e["colors"] as? Map<*, *>)?.get(from) as? Map<*, *>) ?: emptyMap<Any?, Any?>()) {
                    val key = k.toString()
                    if (!seen.add(key)) continue
                    cand.getOrPut(key) { ArrayList() } += Cand(l, raw, from, deref(l, raw))
                }
            }
            colors[cx] = pickColors(cx, cand, report, words)
        }
        fun firstOf(group: String, key: String): From? {
            for ((l, e) in lookEntries) {
                val g = e[group] as? Map<*, *> ?: continue
                if (!g.containsKey(key)) continue
                val v = deref(l, g[key])
                if (v !== Undefined) {
                    val value = if (group == "motion" && v is Map<*, *>) linkedMapOf("omega" to deref(l, v.at("omega")), "zeta" to deref(l, v.at("zeta"))) else v
                    return From(value, l.pack.id)
                }
            }
            return null
        }
        val motion = LinkedHashMap<String, From?>()
        for (k in Look.MOTION_KIND.keys) motion[k] = firstOf("motion", k)
        val shape = LinkedHashMap<String, From?>()
        for (k in Look.STILL_LOOK["shape"].obj().keys) shape[k] = firstOf("shape", k)
        val type = LinkedHashMap<String, From?>()
        for (k in listOf("font", "scale")) type[k] = firstOf("type", k)
        // The bold one of the very entry the font came from.
        type["font"]?.takeIf { it.value != "inter" }?.let { font ->
            val bold = lookEntries.first { (it.second["type"] as? Map<*, *>)?.containsKey("font") == true }.second["type"].obj()["fontBold"]
            if (bold != null) type["fontBold"] = From(bold, font.from)
        }
        val feel = linkedMapOf("haptics" to firstOf("feel", "haptics"))

        // Layout: one per app and form.
        var layoutName: String? = null
        var layoutFrom = Look.STILL_ID
        val layoutOptions = LinkedHashMap<String, From>()
        for ((l, e) in entries("layouts")) {
            val nm = deref(l, e["layout"])
            val offered = c.layouts.firstOrNull { it.name == nm && form in it.forms } ?: continue
            if (layoutName == null) { layoutName = nm as String; layoutFrom = l.pack.id }
            if (layoutName != nm) continue
            for ((k, raw) in (e["options"] as? Map<*, *>) ?: emptyMap<Any?, Any?>()) {
                val key = k.toString()
                // One entry may be for both forms: what this form lacks, or takes otherwise, stays out here.
                val spec = offered.options[key] ?: continue
                if (!layoutOptions.containsKey(key) && fits(spec, deref(l, raw)) is Fit.Ok) layoutOptions[key] = From(shown(l, spec, raw), l.pack.id)
            }
            // Base is the app's own arrangement whole: nothing from a pack below it shines through.
            if (l.pack.id == Look.BASE_ID && l.pack.builtin) for ((k, spec) in offered.options) if (!layoutOptions.containsKey(k) && spec.default !== Undefined) layoutOptions[k] = From(spec.default, Look.BASE_ID)
        }
        if (layoutName == null) { layoutName = c.layouts.firstOrNull { form in it.forms }?.name ?: "still"; layoutFrom = Look.STILL_ID }
        val chosen = c.layouts.firstOrNull { it.name == layoutName && form in it.forms }
        for ((k, spec) in chosen?.options ?: emptyMap()) if (!layoutOptions.containsKey(k) && spec.default !== Undefined) layoutOptions[k] = From(spec.default, Look.STILL_ID)

        // The person's own arrangement beats every pack, whichever pack picked the layout.
        for (l in live) for ((k, v) in l.arrange) {
            val spec = chosen?.options?.get(k) ?: continue
            if (l.user && fits(spec, v) is Fit.Ok) layoutOptions[k] = From(shown(l, spec, v), "user")
        }

        // Settings defaults; a setting the person changed keeps their value.
        val settings = LinkedHashMap<String, From>()
        for ((l, e) in entries("settings")) for ((k, raw) in (e["values"] as? Map<*, *>) ?: emptyMap<Any?, Any?>()) {
            val key = k.toString()
            if (!settings.containsKey(key)) settings[key] = From(shown(l, c.settings[key], raw), if (l.user) "user" else l.pack.id)
        }
        for ((k, spec) in c.settings) if (!settings.containsKey(k) && spec.default !== Undefined) settings[k] = From(spec.default, Look.STILL_ID)

        // Gestures and keys: the person's, then the packs', then the app's own.
        val gestures = LinkedHashMap<String, From>()
        for (g in c.gestures) {
            if (form !in g.forms || gestures.containsKey(g.trigger)) continue
            fun take(value: Any?, from: String, among: List<String>) { if (!gestures.containsKey(g.trigger) && value in among) gestures[g.trigger] = From(value, from) }
            for (l in live) if (l.user) take(l.gestures[g.trigger], "user", g.choices)
            for ((l, e) in entries("gestures")) { val vs = e["values"] as? Map<*, *>; if (vs != null && vs.containsKey(g.trigger)) take(deref(l, vs[g.trigger]), l.pack.id, g.packable) }
            take(g.default, Look.STILL_ID, g.choices)
        }

        fun file(f: Map<*, *>, from: String) = ResolvedFile(f["path"] as String, f["svg"] as? String, f["picture"] as? String, (f["w"] as? Number)?.toInt() ?: 0, (f["h"] as? Number)?.toInt() ?: 0, from)
        // A background per theme: dark and light, and OLED when the pack asks for it.
        val backgrounds = LinkedHashMap<String, MutableMap<String, ResolvedFile?>>()
        for (n in c.images) if (PackValidator.BACKGROUND.matches(n)) backgrounds[n.substring(11)] = LinkedHashMap<String, ResolvedFile?>().apply { for (cx in Look.CONTEXTS) put(cx, null) }
        for ((l, e) in entries("images")) for ((k, f) in (e["files"] as? Map<*, *>) ?: emptyMap<Any?, Any?>()) {
            val place = backgrounds[k.toString().removePrefix("background/").takeIf { it != k }] ?: continue
            for (cx in (e["contexts"] as? List<*>) ?: listOf("dark", "light")) if (place[cx] == null) place[cx as String] = file(f as Map<*, *>, l.pack.id)
        }

        fun files(part: String): Map<String, ResolvedFile> {
            val out = LinkedHashMap<String, ResolvedFile>()
            for ((l, e) in entries(part)) for ((k, f0) in (e["files"] as? Map<*, *>) ?: emptyMap<Any?, Any?>()) {
                val key = k.toString()
                if (!out.containsKey(key)) out[key] = file(f0 as Map<*, *>, l.pack.id)
            }
            return out
        }

        return Resolved(
            ResolvedLook(colors, motion, shape, type, feel),
            ResolvedLayout(layoutName, layoutFrom, layoutOptions),
            settings, files("images"), files("sounds"), notes, gestures, backgrounds,
        )
    }

    internal class Cand(val layer: Layer, val raw: Any?, val from: String, val value: Any?)

    /* The colour guards and the contrast floor, on the stacked result. Candidates run top to
       bottom and end with Still's own value, which is always taken: the floor is 4.5:1 (on and
       danger 3:1), or Still's own contrast where Still itself sits lower. */
    private fun pickColors(cx: String, cand: MutableMap<String, MutableList<Cand>>, report: (Layer, ColorNote) -> Unit, W: PackWords): Map<String, Picked> {
        val out = LinkedHashMap<String, Picked>()
        val log = ArrayList<Pair<Layer, ColorNote>>()
        fun note(layer: Layer, n: ColorNote) { log += layer to n }
        val still = Look.STILL_COLORS.getValue(cx)
        val where = W.context.getValue(cx)
        fun isStill(c: Cand) = c.layer.pack.id == Look.STILL_ID
        fun take(key: String, ok: (Any?) -> String? = { null }, list: List<Cand> = cand[key] ?: emptyList()): Picked {
            for (c in list) {
                if (isStill(c)) return Picked(c.raw, c.value, Look.STILL_ID)
                val why = ok(c.value)
                if (why == null) return Picked(c.value, c.value, c.layer.pack.id)
                note(c.layer, ColorNote(key, cx, c.value, why, if (why == W.nearOn) "nearOn" else "faint"))
            }
            return Picked(still[key], still[key], Look.STILL_ID)
        }
        val refRe = Regex("^\\{([\\w-]+)\\}$")
        fun real(v: Any?, seen: MutableSet<String> = HashSet()): Rgba? {
            val r = refRe.matchEntire((v as? String) ?: "") ?: return PackColors.parse(v)
            if (!seen.add(r.groupValues[1])) return null
            return real(out[r.groupValues[1]]?.value ?: still[r.groupValues[1]], seen)
        }
        fun parse(v: Any?) = PackColors.parse(v)!!
        // OLED stays true black: a pack's dark canvas never reaches OLED.
        if (cx == "oled") cand["still-canvas"]?.let { l -> cand["still-canvas"] = l.filter { isStill(it) || (it.from == "oled" && PackColors.isBlack(it.value)) }.toMutableList() }
        val special = listOf("still-canvas", "still-pill") + Look.FLOOR_KEYS + Look.GUARDED
        for (key in cand.keys) if (key !in special) out[key] = take(key)
        val stillCanvas = parse(still["still-canvas"])
        val stillPill = PackColors.over(parse(still["still-pill"]), stillCanvas)
        fun lowest(c: Rgba, bgs: List<Rgba>) = bgs.minOf { PackColors.contrast(c, it) }
        // Backgrounds, then what sits on them. When Still's own text would be too faint on a
        // pack's canvas or pill, those backgrounds step down instead.
        var skip = 0
        while (true) {
            val mark = log.size
            for (key in listOf("still-canvas", "still-pill")) {
                val list = (cand[key] ?: emptyList()).filter { isStill(it) || PackColors.parse(it.value) != null }
                out[key] = take(key, { null }, list.drop(minOf(skip, maxOf(0, list.size - 1))))
            }
            val canvas = real(out.getValue("still-canvas").value)!!
            val pill = PackColors.over(real(out.getValue("still-pill").value)!!, canvas)
            var fine = true
            for (key in Look.FLOOR_KEYS) {
                val floor = minOf(4.5, lowest(parse(still[key]), listOf(stillCanvas, stillPill)))
                out[key] = take(key, { v ->
                    val low = lowest(parse(v), listOf(canvas, pill))
                    if (low + 1e-9 >= floor) null else W.faint(where, low, floor)
                })
                if (out.getValue(key).from == Look.STILL_ID && lowest(parse(still[key]), listOf(canvas, pill)) + 1e-9 < floor) fine = false
            }
            if (fine || (out.getValue("still-canvas").from == Look.STILL_ID && out.getValue("still-pill").from == Look.STILL_ID)) break
            while (log.size > mark) log.removeAt(log.size - 1)
            for (key in listOf("still-canvas", "still-pill")) {
                val c = (cand[key] ?: emptyList()).firstOrNull { it.layer.pack.id == out.getValue(key).from && !isStill(it) }
                if (c != null) note(c.layer, ColorNote(key, cx, c.value, W.textFaint(where), "text"))
            }
            skip++
        }
        // On and danger: visible (3:1 on the canvas) and apart (a hue gap). When Still's danger
        // would clash with a pack's on, that on steps down.
        val canvas = real(out.getValue("still-canvas").value)!!
        fun visible(key: String): (Any?) -> String? = { v ->
            val floor = minOf(3.0, PackColors.contrast(parse(still[key]), stillCanvas))
            val k = PackColors.contrast(parse(v), canvas)
            if (k + 1e-9 >= floor) null else W.faint(where, k, floor)
        }
        val onList = cand["still-switch-on"] ?: emptyList()
        var from = 0
        while (true) {
            val mark = log.size
            out["still-switch-on"] = take("still-switch-on", visible("still-switch-on"), onList.drop(from))
            val on = parse(out.getValue("still-switch-on").value)
            var clash = false
            for (key in listOf("still-danger", "still-danger-press")) {
                out[key] = take(key, { v -> visible(key)(v) ?: if (PackColors.huesApart(parse(v), on)) null else W.nearOn })
                if (out.getValue(key).from == Look.STILL_ID && !PackColors.huesApart(parse(still[key]), on)) clash = true
            }
            if (!clash || out.getValue("still-switch-on").from == Look.STILL_ID) break
            while (log.size > mark) log.removeAt(log.size - 1)
            val at = onList.indexOfFirst { it.layer.pack.id == out.getValue("still-switch-on").from }
            note(onList[at].layer, ColorNote("still-switch-on", cx, onList[at].value, W.nearDanger, "nearDanger"))
            from = at + 1
        }
        val seen = HashSet<String>()
        for ((layer, n) in log) if (seen.add("${layer.pack.id}|${n.key}|${tpl(n.value)}")) report(layer, n)
        return out
    }

    /** Number.prototype.toFixed(1). */
    internal fun fixed1(x: Double): String = java.math.BigDecimal(x).setScale(1, java.math.RoundingMode.HALF_UP).toPlainString()
}

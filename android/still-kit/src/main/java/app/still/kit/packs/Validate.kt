// validatePack, as in ui/still-packs.js: every value checked against its type and range.
// A bad value is left out with a reason (the next pack down supplies it); only a broken
// manifest is refused, with one plain line. Part entries stay JSON-shaped maps, as on the
// web, so the resolver reads them the same way.
package app.still.kit.packs

import app.still.kit.StillGlyph

/** A choice of a choice option. */
class PackChoice(val value: String, val title: Any?)

/** An option a pack lets the person adjust. */
class PackOption(
    val key: String,
    val type: String,
    val title: Any?,
    val line: Any?,
    val required: Boolean,
    val more: Boolean,
    /** The raw "for": which apps and forms show it. */
    val forWhom: Any?,
    val min: Double? = null,
    val max: Double? = null,
    val step: Double? = null,
    val unit: String? = null,
    val choices: List<PackChoice>? = null,
    val default: Any? = null,
    /** A list option's parts, and the ones it keeps. */
    val members: List<PackChoice>? = null,
    val keep: List<String> = emptyList(),
) {
    internal val spec get() = if (type == "list") Spec("list", members = members?.map { it.value }, required = keep, default = default ?: Undefined) else Spec(type, min, max, choices?.map { it.value })
    /** The value a person gave it, as it shows: a list also has the parts a newer version of the pack brought. */
    internal fun given(v: Any?): Any? = if (type == "list") Arrange.arrange(spec, v, Arrange.newToPerson(spec, v)).list else v
}

/** One value left out: [thing] and [why] in plain words for whoever uses the pack, [where] and [reason] exactly, for whoever makes it. */
data class LeftOut(val where: String, val reason: String, val thing: String = "", val why: String = "")

/** A checked pack. Part entries are maps with for, when, elsewhere and the part's values. */
class Pack(
    val format: Int,
    val id: String,
    val name: String,
    val version: String,
    val description: Any?,
    val author: String,
    val homepage: String?,
    val license: String?,
    val updates: String?,
    val needs: Map<String, Any?>,
    val preview: List<String>,
    val options: List<PackOption>,
    val look: List<MutableMap<String, Any?>>,
    val layouts: List<MutableMap<String, Any?>>,
    val settings: List<MutableMap<String, Any?>>,
    val gestures: List<MutableMap<String, Any?>>,
    val images: List<MutableMap<String, Any?>>,
    val sounds: List<MutableMap<String, Any?>>,
    val modules: List<PackModule>,
    val builtin: Boolean,
    /** Until which day its maker knew the apps ([Arrange.newToPack]). */
    val made: String? = null,
) {
    fun part(name: String): List<Map<String, Any?>> = when (name) {
        "look" -> look; "layouts" -> layouts; "settings" -> settings; "gestures" -> gestures; "images" -> images; "sounds" -> sounds
        else -> emptyList()
    }
}

/** What an entry for every app names and this app lacks: another app may well have it, so nobody using the pack is told. */
class Elsewhere(val where: String, val reason: String)

class Validated(val pack: Pack, val dropped: MutableList<LeftOut>, val notes: List<String>, private val app: String?, private val words: PackWords, val elsewhere: List<Elsewhere> = emptyList()) {
    /** What it brings to this app in this [form] and how much was left out, counted the same everywhere it is said. */
    fun summary(form: String?, sounds: Boolean = true): String = PackValidator.summarise(pack, dropped, app, form, words, sounds)
}

/** A sound's length in seconds, read from its Ogg pages (Opus or Vorbis), as the web kit reads it; null when it is not such a file. */
internal object PackSounds {
    fun seconds(b: ByteArray): Double? {
        val v = java.nio.ByteBuffer.wrap(b).order(java.nio.ByteOrder.LITTLE_ENDIAN)
        fun named(at: Int, name: String) = name.indices.all { b[at + it].toInt() == name[it].code }
        var at = 0; var end = 0L; var rate = 0L; var skip = 0L
        while (at + 27 <= b.size) {
            if (!named(at, "OggS")) return null
            val segs = b[at + 26].toInt() and 0xff
            val head = at + 27 + segs
            if (head > b.size) return null
            val size = (0 until segs).sumOf { b[at + 27 + it].toInt() and 0xff }
            if (head + size > b.size) return null
            if (rate == 0L) {
                if (size >= 19 && named(head, "OpusHead")) { rate = 48000; skip = v.getShort(head + 10).toLong() and 0xffff }
                else if (size >= 30 && b[head].toInt() == 1 && named(head + 1, "vorbis")) rate = v.getInt(head + 12).toLong() and 0xffffffffL
                if (rate == 0L) return null
            }
            // -1: no packet ends on this page.
            v.getLong(at + 6).let { if (it >= 0) end = it }
            at = head + size
        }
        return if (rate > 0 && end > skip) (end - skip) / rate.toDouble() else null
    }
}

/** Who is reading: [app] and its name for the words, its contract, and whether this is a built-in pack. */
class PackContext(
    val app: String? = null,
    appName: String? = null,
    val contract: Map<String, Any?>? = null,
    val builtin: Boolean = false,
    /** It is on this phone already: a name Still no longer takes is left out, the pack stays. */
    val installed: Boolean = false,
    /** The engine's words (PackWords.of(lang), or an app's own). */
    val words: PackWords = PackWords.EN,
) {
    val appName: String = appName ?: words.thisApp
    internal val normal: Contract by lazy { Contract.of(contract) }
}

object PackValidator {
    private val ID = Regex("^[a-z0-9]+(?:[.-][a-z0-9]+)*$")
    private val SEMVER = Regex("^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(?:-[0-9a-z.-]+)?(?:\\+[0-9a-z.-]+)?$", RegexOption.IGNORE_CASE)
    private val OPTION_KEY = Regex("^[a-z0-9]+(?:\\.[a-z0-9]+)*$")
    private val APP_ID = Regex("^still(?:-[a-z0-9]+)*$")
    private val HTTPS_STRICT = Regex("^https://\\S+$")
    private val SPDX = Regex("^[A-Za-z0-9.+\\-() ]{1,64}$")
    private val REF = Regex("^\\{[\\w-]+\\}$")
    private val SOUND = Regex("\\.(ogg|opus)$")
    private val OPEN_PARTS = Regex("^(layouts|settings|gestures|images)")
    private val ICONS = StillGlyph.entries.map { it.id }.toSet() // Still's own set (ui/icons/icons.json)
    private val PREVIEW = Regex("\\.(png|webp|svg)$")

    private class ImageFormat(val types: List<String>, val mono: Boolean = false, val grid: Int? = null)
    private val IMAGE_FORMATS = mapOf(
        "logo" to ImageFormat(listOf("svg"), mono = true),
        "cover" to ImageFormat(listOf("png", "webp", "svg")),
    )
    // background/<place>: any page the app names in its contract.
    internal val BACKGROUND = Regex("^background/[a-z0-9]+(?:-[a-z0-9]+)*$")
    private fun imageFormat(name: String) = when {
        name.startsWith("icons/") -> ImageFormat(listOf("svg"), mono = true, grid = 24)
        BACKGROUND.matches(name) -> ImageFormat(listOf("png", "webp"))
        else -> IMAGE_FORMATS[name]
    }

    /** Throws [PackError] with one plain line when the manifest cannot be used at all. */
    fun validate(manifest: Any?, files: Map<String, ByteArray> = emptyMap(), ctx: PackContext = PackContext()): Validated {
        val c = ctx.normal
        val appName = ctx.appName
        val W = ctx.words
        val builtin = ctx.builtin
        val dropped = ArrayList<LeftOut>()
        val elsewhere = ArrayList<Elsewhere>()
        var open = false // the entry at hand is for every app: a name this one lacks may be another's (as ui/still-packs.js)
        val notes = ArrayList<String>()
        if (manifest !is Map<*, *>) refuse { it.notJsonObject }
        val m = manifest
        val titles = ((m["options"] as? List<*>) ?: emptyList<Any?>()).filterIsInstance<Map<*, *>>().filter { it["key"] is String && PackText.ok(it["title"], 32) }.associate { it["key"] as String to PackText.of(it["title"], W.lang) }
        fun drop(where: String, reason: String, kind: String = "value") { dropped += LeftOutWords.of(where, reason, kind, c, W, titles) }
        fun lack(where: String, reason: String, kind: String = "none") { if (open && kind != "desktop" && kind != "phone") elsewhere += Elsewhere(where, reason) else drop(where, reason, kind) }
        val format = m.at("format")
        if (!isInteger(format) || asDouble(format) < 1) refuse { it.format }
        if (asDouble(format) > Look.PACK_FORMAT) refuse { it.newerApp(appName) }
        val id = m["id"]
        if (id !is String || !ID.matches(id) || id.length < 3 || id.length > 64) refuse { it.id }
        if (id.startsWith("app.still.") && !builtin) refuse { it.reservedId }
        val name = m["name"]
        // What a pack calls itself and its maker. A pack that is here already never goes for it: it stays, without the name.
        val nameSaid = if (builtin) null else PackNames.problem(name, PackNames.What.Name)
        val authorSaid = if (builtin) null else PackNames.problem(m["author"], PackNames.What.Author)
        fun refuseName(field: String, why: PackNames.Problem): Nothing = refuse {
            when (why) {
                PackNames.Problem.Hidden -> it.hiddenLetters(field)
                PackNames.Problem.Claim -> it.claims(field)
                else -> if (field == "name") it.name else it.author
            }
        }
        if (nameSaid != null && !(ctx.installed && nameSaid != PackNames.Problem.Empty)) refuseName("name", nameSaid)
        name as String
        val version = m["version"]
        if (version !is String || !SEMVER.matches(version)) refuse { it.version }
        if (m["description"] != null && m.has("description") && !PackText.ok(m["description"], 140)) drop("description", W.description)
        val author = m["author"]
        if (authorSaid != null && !(ctx.installed && author is String)) refuseName("author", authorSaid)
        author as String
        for (f in listOf("homepage", "updates")) if (m[f] != null && !(m[f] is String && HTTPS_STRICT.matches(m[f] as String))) drop(f, W.https)
        if (m["license"] != null && !(m["license"] is String && SPDX.matches(m["license"] as String))) drop("license", W.spdx)

        // Contract versions the pack was made for.
        val needs: Map<String, Any?> = (m["needs"] as? Map<*, *>)?.entries?.associate { it.key.toString() to it.value } ?: emptyMap()
        val app = ctx.app
        for ((k, v) in needs) {
            if (!isInteger(v)) continue
            val have = if (k == "look") Look.CONTRACT.toDouble() else if (k == app) c.version else null
            if (have == null) continue
            if (asDouble(v) > have) notes += W.someNewer(appName)
            else if (asDouble(v) < have) notes += W.older(appName)
        }
        // Older in one place and newer in another: what is missing here is what counts.
        if (W.someNewer(appName) in notes) { notes.clear(); notes += W.someNewer(appName) }

        // Options first: parts refer to them.
        val options = ArrayList<PackOption>()
        val optionByKey = LinkedHashMap<String, PackOption>()
        for ((i, o) in ((m["options"] as? List<*>) ?: emptyList<Any?>()).withIndex()) {
            val where = "options[$i]"
            if (o !is Map<*, *> || o["key"] !is String || !OPTION_KEY.matches(o["key"] as String)) { drop(where, W.optionKey); continue }
            val key = o["key"] as String
            if (optionByKey.containsKey(key)) { drop("option \"$key\"", W.optionTwice); continue }
            val type = o.at("type")
            if (type !in listOf("color", "number", "choice", "switch", "list")) { drop("option \"$key\"", W.optionKind(type)); continue }
            if (!PackText.ok(o["title"], 32)) { drop("option \"$key\"", W.optionTitle); continue }
            if (o["line"] != null && !PackText.ok(o["line"], 80)) { drop("option \"$key\"", W.optionLine); continue }
            var min: Double? = null; var max: Double? = null; var step: Double? = null; var unit: String? = null
            var choices: List<PackChoice>? = null
            var members: List<PackChoice>? = null; var keep = emptyList<String>()
            if (type == "number") {
                if (!isNum(o["min"]) || !isNum(o["max"]) || asDouble(o["min"]) >= asDouble(o["max"])) { drop("option \"$key\"", W.optionMinMax); continue }
                if (o["step"] != null && !(isNum(o["step"]) && asDouble(o["step"]) > 0)) { drop("option \"$key\"", W.optionStep); continue }
                min = asDouble(o["min"]); max = asDouble(o["max"]); step = (o["step"] as? Number)?.toDouble()
                unit = (o["unit"] as? String)?.takeIf { it in listOf("px", "ms", "%") }
            }
            if (type == "choice") {
                val cs = (o["choices"] as? List<*>) ?: emptyList<Any?>()
                val vals = cs.map { (it as? Map<*, *>)?.at("value") ?: Undefined }
                if (cs.size < 2 || cs.size > 6 || vals.any { it !is String || it.isEmpty() } || vals.toSet().size != vals.size || cs.any { !PackText.ok((it as Map<*, *>)["title"], 32) }) {
                    drop("option \"$key\"", W.optionList); continue
                }
                choices = cs.map { PackChoice((it as Map<*, *>)["value"] as String, it["title"]) }
            }
            if (type == "list") {
                val ms = (o["members"] as? List<*>) ?: emptyList<Any?>()
                val vals = ms.map { (it as? Map<*, *>)?.at("value") ?: Undefined }
                val kept = if (o["keep"] == null) emptyList<Any?>() else o["keep"] as? List<*>
                if (ms.size < 2 || ms.size > 24 || vals.any { it !is String || it.isEmpty() } || vals.toSet().size != vals.size || ms.any { !PackText.ok((it as Map<*, *>)["title"], 32) } || kept == null || kept.any { it !in vals }) {
                    drop("option \"$key\"", W.optionMembers); continue
                }
                members = ms.map { PackChoice((it as Map<*, *>)["value"] as String, it["title"]) }
                keep = kept.map { it as String }
            }
            val opt0 = PackOption(key, type as String, o["title"], if (o["line"] == null) "" else o["line"], o["required"] == true, o["more"] == true, o.at("for").takeIf { it !== Undefined }, min, max, step, unit, choices, null, members, keep)
            val dflt = o.at("default")
            val ok = fits(opt0.spec, dflt, W)
            val bad = if (ok is Fit.Why) ok.why else (ok as Fit.Ok).fixed.firstOrNull()
            if (dflt === Undefined || bad != null) {
                drop("option \"$key\"", if (dflt !== Undefined) W.optionDefault(bad!!) else W.optionNoDefault); continue
            }
            val opt = PackOption(opt0.key, opt0.type, opt0.title, opt0.line, opt0.required, opt0.more, opt0.forWhom, min, max, step, unit, choices, dflt, members, keep)
            options += opt
            optionByKey[key] = opt
        }

        // A value or { option } at a place with a spec: the clean value, or Undefined when left out.
        val badOptions = LinkedHashMap<String, String>()
        fun place(where: String, raw: Any?, spec: Spec, kind: String = "value"): Any? {
            if (raw is Map<*, *> && raw.has("option")) {
                val opt = optionByKey[raw["option"] as? String ?: "\u0000${tpl(raw["option"])}"]
                if (opt == null) { drop(where, W.undeclared(tpl(raw.at("option")))); return Undefined }
                val why = optionFits(opt, spec, W)
                if (why != null) { badOptions[opt.key] = why; drop(where, why); return Undefined }
                return OptionRef(opt.key)
            }
            return when (val r = spec.check?.invoke(raw) ?: fits(spec, raw, W)) {
                is Fit.Why -> { if (r.names > 0) lack(where, r.why, kind) else drop(where, r.why, kind); Undefined }
                is Fit.Ok -> { for ((i, f) in r.fixed.withIndex()) if (i < r.names) lack(where, f, kind) else drop(where, f, kind); r.value }
            }
        }
        // Why something is not there: only the other form has it (desktop, phone), or nothing does.
        fun lacking(forms: List<*>, has: (String) -> Boolean) = listOf("desktop", "phone").firstOrNull { it !in forms && has(it) } ?: "none"
        // for and when: kept as they are after a check; unknown apps are fine.
        fun applies(entry: Map<*, *>, where: String): MutableMap<String, Any?>? {
            val e = LinkedHashMap<String, Any?>()
            open = OPEN_PARTS.containsMatchIn(where) && (entry["for"] as? Map<*, *>)?.get("apps") == null
            if (entry["for"] != null) {
                val f = entry["for"]
                val badApps = f is Map<*, *> && f["apps"] != null && !(f["apps"] is List<*> && (f["apps"] as List<*>).all { it is String && APP_ID.matches(it) })
                val badForms = f is Map<*, *> && f["forms"] != null && !(f["forms"] is List<*> && (f["forms"] as List<*>).all { it == "phone" || it == "desktop" })
                if (f !is Map<*, *> || badApps || badForms) { drop(where, W.forBad); return null }
                e["for"] = linkedMapOf("apps" to (f["apps"] as? List<*>)?.map { it as String }, "forms" to (f["forms"] as? List<*>)?.map { it as String })
            }
            if (entry["when"] != null) {
                val w = entry["when"]
                val opt = (w as? Map<*, *>)?.let { optionByKey[it["option"] as? String ?: ""] }
                if (opt == null) { drop(where, W.whenBad); return null }
                if (opt.type == "list" || fits(opt.spec, w.at("is"), W) is Fit.Why) { drop(where, W.whenNever(opt.key)); return null }
                e["when"] = linkedMapOf("option" to opt.key, "is" to w["is"])
            }
            return e
        }
        fun meantHere(e: Map<String, Any?>): Boolean {
            val apps = (e["for"] as? Map<*, *>)?.get("apps") as? List<*>
            return apps == null || app == null || app in apps
        }

        // Look and sounds: the same names in every app, so whatever is wrong there is wrong everywhere.
        val look = ArrayList<MutableMap<String, Any?>>()
        for ((i, entry) in ((m["look"] as? List<*>) ?: emptyList<Any?>()).withIndex()) {
            val where = "look[$i]"
            if (entry !is Map<*, *>) { drop(where, W.notObject); continue }
            val e = applies(entry, where) ?: continue
            val colorsIn = entry["colors"]
            if (colorsIn is Map<*, *>) {
                val colors = LinkedHashMap<String, Any?>()
                e["colors"] = colors
                for ((cx0, values) in colorsIn) {
                    val cx = cx0.toString()
                    if (cx !in Look.CONTEXTS) continue
                    if (values !is Map<*, *>) { drop("$where.colors.$cx", W.notObject); continue }
                    val out = LinkedHashMap<String, Any?>()
                    colors[cx] = out
                    for ((k0, raw) in values) {
                        val key = k0.toString()
                        val at = "$where.colors.$cx.$key"
                        if (key !in Look.COLOR_KEYS) continue // unknown names are skipped quietly
                        if (key in Look.NOT_A_COLOR && !builtin) { drop(at, W.notPackColor, "never"); continue }
                        if (raw is String && REF.matches(raw)) {
                            if (!builtin) { drop(at, W.tokenRef, "never"); continue }
                            out[key] = raw
                            continue
                        }
                        if (key.endsWith("-shadow")) {
                            val want = PackColors.parseShadow(Look.STILL_COLORS.getValue(cx)[key])
                            val v = place(at, raw, Spec("shadow", label = key, check = { s ->
                                val got = PackColors.parseShadow(s)
                                when {
                                    got == null -> Fit.Why(W.notShadow)
                                    builtin -> Fit.Ok(s)
                                    want == null || got.size != want.size || got.indices.any { j -> got[j].x != want[j].x || got[j].y != want[j].y || got[j].spread != want[j].spread } ->
                                        Fit.Why(W.shadowShape)
                                    got.any { it.blur < 0 || it.blur > 40 } -> Fit.Why(W.blur)
                                    else -> Fit.Ok(s)
                                }
                            }))
                            if (v !== Undefined) out[key] = v
                            continue
                        }
                        if (key in Look.NOT_A_COLOR) { out[key] = raw; continue }
                        val v = place(at, raw, Spec("color", label = key))
                        if (v === Undefined) continue
                        if (key == "still-canvas" && v is String && PackColors.parse(v)!![3] != 1.0) { drop(at, W.canvasSolid); continue }
                        if (key == "still-canvas" && cx == "oled" && v is String && !PackColors.isBlack(v)) { drop(at, W.oledBlack, "oled"); continue }
                        out[key] = v
                    }
                }
            }
            val motionIn = entry["motion"]
            if (motionIn is Map<*, *>) {
                val motion = LinkedHashMap<String, Any?>()
                e["motion"] = motion
                for ((k0, raw) in motionIn) {
                    val key = k0.toString()
                    val kind = Look.MOTION_KIND[key] ?: continue
                    val at = "$where.motion.$key"
                    val still = Look.STILL_LOOK["motion"].obj()[key]
                    when (kind) {
                        "duration" -> {
                            val s = asDouble(still)
                            val v = place(at, raw, if (builtin) Spec("number", 0.0, 1e6, label = key) else Spec("number", s * 0.5, s * 2, label = "$key (ms)"))
                            if (v !== Undefined) motion[key] = v
                        }
                        "spring" -> {
                            if (raw !is Map<*, *>) { drop(at, W.spring); continue }
                            val sp = still.obj()
                            val om = place("$at.omega", raw["omega"] ?: sp["omega"], if (builtin) Spec("number", 0.0, 1e3, label = "omega") else Spec("number", minOf(8.0, asDouble(sp["omega"])), maxOf(40.0, asDouble(sp["omega"])), label = "$key omega"))
                            val ze = place("$at.zeta", raw["zeta"] ?: sp["zeta"], if (builtin) Spec("number", 0.0, 10.0, label = "zeta") else Spec("number", minOf(0.6, asDouble(sp["zeta"])), maxOf(1.2, asDouble(sp["zeta"])), label = "$key zeta"))
                            if (om === Undefined || ze === Undefined) continue
                            motion[key] = linkedMapOf<String, Any?>("omega" to om, "zeta" to ze)
                        }
                        else -> {
                            val v = place(at, raw, Spec("easing", label = key, check = { c ->
                                val ok = c is List<*> && c.size == 4 && c.all { isNum(it) } && c.map { asDouble(it) }.let { n ->
                                    n[0] in 0.0..1.0 && n[2] in 0.0..1.0 && (builtin || (n[1] in -0.5..1.6 && n[3] in -0.5..1.6))
                                }
                                if (ok) Fit.Ok(c) else Fit.Why(W.curve)
                            }))
                            if (v !== Undefined) motion[key] = v
                        }
                    }
                }
            }
            val shapeIn = entry["shape"]
            if (shapeIn is Map<*, *>) {
                val shape = LinkedHashMap<String, Any?>()
                e["shape"] = shape
                for ((k0, raw) in shapeIn) {
                    val key = k0.toString()
                    val at = "$where.shape.$key"
                    if (key == "density") {
                        val v = place(at, raw, Spec("choice", choices = Look.DENSITY.keys.toList(), label = "density"))
                        if (v !== Undefined) shape["density"] = v
                        continue
                    }
                    val r = Look.SHAPE_RANGES[key]
                    if (r == null) { if (builtin && isNum(raw)) shape[key] = raw; continue }
                    val v = place(at, raw, Spec("number", r.first, r.second, label = key))
                    if (v !== Undefined) shape[key] = v
                }
            }
            val typeIn = entry["type"]
            if (typeIn is Map<*, *>) {
                val type = LinkedHashMap<String, Any?>()
                e["type"] = type
                if (typeIn.containsKey("scale")) {
                    val v = place("$where.type.scale", typeIn["scale"], Spec("number", 0.9, 1.2, label = W.typeScale))
                    if (v !== Undefined) type["scale"] = v
                }
                // The bold one belongs to the font beside it: without that it is nothing.
                for (k in listOf("font", "fontBold")) if (typeIn.containsKey(k)) {
                    val f = typeIn[k]
                    if (f == "inter" && k == "font") type["font"] = "inter"
                    else if (!c.fonts) { if (meantHere(e)) drop("$where.type.$k", W.keepsFonts(appName), "fonts") }
                    else if (f !is String || !f.startsWith("fonts/") || !files.containsKey(f)) drop("$where.type.$k", W.fontFile, "file")
                    else if (k == "fontBold" && (type["font"] as? String)?.startsWith("fonts/") != true) drop("$where.type.$k", W.fontBoldAlone, "file")
                    else {
                        val covers = PackZip.fontCovers(files.getValue(f))
                        if (covers == false) drop("$where.type.$k", W.fontLetters(f), "letters")
                        else type[k] = f
                        if (covers == null) type["unchecked"] = ((type["unchecked"] as? List<*>) ?: emptyList<Any?>()) + k
                    }
                }
            }
            val feelIn = entry["feel"]
            if (feelIn is Map<*, *> && feelIn.containsKey("haptics")) {
                val feel = LinkedHashMap<String, Any?>()
                e["feel"] = feel
                val v = place("$where.feel.haptics", feelIn["haptics"], Spec("choice", choices = Look.HAPTICS, label = "haptics"))
                if (v !== Undefined) feel["haptics"] = v
            }
            look += e
        }

        // Layouts, settings, gestures, images, sounds: only the entries meant for this app are checked
        // against its contract; the rest wait for their own app.
        val layouts = ArrayList<MutableMap<String, Any?>>()
        for ((i, entry) in ((m["layouts"] as? List<*>) ?: emptyList<Any?>()).withIndex()) {
            val where = "layouts[$i]"
            if (entry !is Map<*, *>) { drop(where, W.notObject); continue }
            val e = applies(entry, where) ?: continue
            if (!meantHere(e)) { e["elsewhere"] = true; layouts += e; continue }
            val forms = ((e["for"] as? Map<*, *>)?.get("forms") as? List<*>) ?: listOf("desktop", "phone")
            val offered = c.layouts.filter { l -> forms.any { it in l.forms } }
            val names = offered.map { it.name }.distinct()
            val nm = place("$where.layout", entry.at("layout"), Spec("choice", choices = names, label = W.layoutOf(appName)), lacking(forms) { f -> c.layouts.any { it.name == entry["layout"] && f in it.forms } })
            if (nm === Undefined) continue
            e["layout"] = nm
            val opts = LinkedHashMap<String, Any?>()
            e["options"] = opts
            // The same layout may offer other options per form: a key is taken when one of the entry's
            // forms has it, and counts only there (Resolve.kt).
            fun named(l: LayoutSpec) = nm !is String || l.name == nm
            val ls = offered.filter(::named)
            for ((k0, raw) in (entry["options"] as? Map<*, *>) ?: emptyMap<Any?, Any?>()) {
                val key = k0.toString()
                val specs = ls.mapNotNull { it.options[key] }
                fun takes(s: Spec) = if (raw is Map<*, *> && raw.has("option")) optionByKey[raw["option"]]?.let { optionFits(it, s, W) == null } ?: false else fits(s, raw, W) is Fit.Ok
                val spec = specs.firstOrNull(::takes) ?: specs.firstOrNull()
                if (Look.isNever(key, "option")) { drop("$where.options.$key", W.unsafe, "never"); continue }
                if (spec == null) { lack("$where.options.$key", W.noLayoutOption(appName, key), lacking(forms) { f -> c.layouts.any { named(it) && f in it.forms && key in it.options } }); continue }
                val v = place("$where.options.$key", raw, spec.copy(W.layoutOption(key)))
                if (v !== Undefined) opts[key] = v
            }
            layouts += e
        }
        val settings = ArrayList<MutableMap<String, Any?>>()
        for ((i, entry) in ((m["settings"] as? List<*>) ?: emptyList<Any?>()).withIndex()) {
            val where = "settings[$i]"
            if (entry !is Map<*, *> || entry["values"] !is Map<*, *>) { drop(where, W.needsValues); continue }
            val e = applies(entry, where) ?: continue
            if (!meantHere(e)) { e["elsewhere"] = true; settings += e; continue }
            val values = LinkedHashMap<String, Any?>()
            e["values"] = values
            for ((k0, raw) in entry["values"] as Map<*, *>) {
                val key = k0.toString()
                val spec = c.settings[key]
                val at = "$where.values.$key"
                if (Look.isNever(key) || (spec != null && !spec.packable)) { drop(at, W.unsafe, "never"); continue }
                if (spec == null) { lack(at, W.noSetting(appName, key)); continue }
                val v = place(at, raw, spec.copy(W.setting(key)))
                if (v !== Undefined) values[key] = v
            }
            settings += e
        }
        val gestures = ArrayList<MutableMap<String, Any?>>()
        for ((i, entry) in ((m["gestures"] as? List<*>) ?: emptyList<Any?>()).withIndex()) {
            val where = "gestures[$i]"
            if (entry !is Map<*, *> || entry["values"] !is Map<*, *>) { drop(where, W.needsValues); continue }
            val e = applies(entry, where) ?: continue
            val values = LinkedHashMap<String, Any?>()
            e["values"] = values
            val here = meantHere(e)
            val forms = ((e["for"] as? Map<*, *>)?.get("forms") as? List<*>) ?: listOf("desktop", "phone")
            for ((k0, raw) in entry["values"] as Map<*, *>) {
                val trigger = k0.toString()
                val at = "$where.values.$trigger"
                val kind = Arrange.triggerKind(trigger)
                // Back, Escape and the system's own: refused whatever app it is for.
                if (kind == "never") { drop(at, W.neverTrigger, "never"); continue }
                if (!here) continue
                if (kind == null) { drop(at, W.notTrigger(trigger), "unknown"); continue }
                val offered = c.gestures.filter { g -> g.trigger == trigger && g.forms.any { it in forms } }
                if (offered.isEmpty()) { lack(at, W.noGesture(appName, trigger), lacking(forms) { f -> c.gestures.any { it.trigger == trigger && f in it.forms } }); continue }
                if (raw is String && Look.isNever(raw, "action")) { drop(at, W.unsafe, "never"); continue }
                val v = place(at, raw, Spec("choice", choices = offered[0].packable.filter { a -> offered.all { a in it.packable } }, label = W.gesture(trigger)), "none")
                if (v !== Undefined) values[trigger] = v
            }
            if (!here) e["elsewhere"] = true
            gestures += e
        }
        val images = ArrayList<MutableMap<String, Any?>>()
        val sounds = ArrayList<MutableMap<String, Any?>>()
        fun offersImage(n: String) = n in c.images || (n.startsWith("icons/") && "icons/*" in c.images && (c.iconNames == null || n.substring(6) in c.iconNames))
        val cleaned = HashMap<String, PackSvg.Result>()
        for ((i, entry) in ((m["images"] as? List<*>) ?: emptyList<Any?>()).withIndex()) {
            val where = "images[$i]"
            if (entry !is Map<*, *> || entry["files"] !is Map<*, *>) { drop(where, W.needsFiles); continue }
            val e = applies(entry, where) ?: continue
            val out = LinkedHashMap<String, Any?>()
            e["files"] = out
            // Which themes its backgrounds are for. OLED only when it says so: black stays black otherwise.
            if (entry["contexts"] != null) {
                val cs = entry["contexts"] as? List<*>
                if (!cs.isNullOrEmpty() && cs.all { it in Look.CONTEXTS }) e["contexts"] = cs.toList() else drop("$where.contexts", W.contextsBad)
            }
            val here = meantHere(e)
            for ((n0, path) in entry["files"] as Map<*, *>) {
                val nm = n0.toString()
                val at = "$where.files.$nm"
                val fmt = imageFormat(nm)
                if (fmt == null) { drop(at, W.imageName(nm), "unknown"); continue }
                val icon = if (nm.startsWith("icons/")) nm.substring(6) else null
                if (here && icon != null && icon !in ICONS && c.iconNames?.contains(icon) != true) { drop(at, W.noIcon(icon), "unknown"); continue }
                if (here && !offersImage(nm)) { lack(at, W.notShown(appName, nm)); continue }
                if (path !is String || !files.containsKey(path)) { drop(at, W.notInPack(tpl(path)), "file"); continue }
                val ext = path.substringAfterLast('.')
                if (ext !in fmt.types) { drop(at, W.takes(nm, fmt.types), "file"); continue }
                if (ext == "svg") {
                    val key = "$path|${fmt.mono}|${fmt.grid}"
                    val r = cleaned.getOrPut(key) { PackSvg.clean(files.getValue(path), fmt.mono, fmt.grid, W) }
                    if (r is PackSvg.Result.Refused) { drop(at, "$path ${r.why}", "file"); continue }
                    out[nm] = linkedMapOf("path" to path, "svg" to (r as PackSvg.Result.Clean).svg)
                } else {
                    val size = PackZip.pictureSize(files.getValue(path))
                    if (size == null || size.third != ext) { drop(at, W.notPicture(path, ext), "file"); continue }
                    val long = maxOf(size.first, size.second)
                    if (long > PackLimits.IMAGE_PX) { drop(at, W.pixels(path, long, PackLimits.IMAGE_PX), "big"); continue }
                    out[nm] = linkedMapOf("path" to path, "picture" to ext, "w" to size.first.toDouble(), "h" to size.second.toDouble())
                }
            }
            images += e
        }
        for ((i, entry) in ((m["sounds"] as? List<*>) ?: emptyList<Any?>()).withIndex()) {
            val where = "sounds[$i]"
            if (entry !is Map<*, *> || entry["files"] !is Map<*, *>) { drop(where, W.needsFiles); continue }
            val e = applies(entry, where) ?: continue
            val out = LinkedHashMap<String, Any?>()
            e["files"] = out
            for ((m0, path) in entry["files"] as Map<*, *>) {
                val moment = m0.toString()
                val at = "$where.files.$moment"
                if (moment !in Look.SOUND_MOMENTS) { drop(at, W.soundMoment(moment), "unknown"); continue }
                if (path !is String || !files.containsKey(path) || !SOUND.containsMatchIn(path)) { drop(at, W.soundFile(tpl(path)), "file"); continue }
                val secs = PackSounds.seconds(files.getValue(path))
                if (secs == null) { drop(at, W.soundBad(path), "file"); continue }
                if (secs > PackLimits.SOUND_SECONDS + 0.05) { drop(at, W.soundLong(path, PackLimits.SOUND_SECONDS), "long"); continue }
                out[moment] = linkedMapOf("path" to path)
            }
            sounds += e
        }
        // Modules: one that breaks a rule is left out, the rest of the pack stays.
        ModuleCheck.undeclaredWasm(m["modules"], files)?.let { p -> refuse { it.wasmUndeclared(p) } }
        val modules = ModuleCheck.modules(m["modules"], files, W) { where, reason -> drop(where, reason, "code") }

        // An option whose range does not fit a place it stands for is refused, and with it every use of it.
        val refused = badOptions.keys.toList()
        val keep = options.filter { it.key !in refused }
        for (k in refused) drop("option \"$k\"", W.refused(badOptions[k]))
        val preview = ((m["preview"] as? List<*>) ?: emptyList<Any?>()).filter { it is String && files.containsKey(it) && PREVIEW.containsMatchIn(it) }.map { it as String }

        var lookOut: List<MutableMap<String, Any?>> = look
        var layoutsOut: List<MutableMap<String, Any?>> = layouts
        var settingsOut: List<MutableMap<String, Any?>> = settings
        var gesturesOut: List<MutableMap<String, Any?>> = gestures
        var imagesOut: List<MutableMap<String, Any?>> = images
        var soundsOut: List<MutableMap<String, Any?>> = sounds
        if (refused.isNotEmpty()) {
            // A refused option stays at its default, so a "when" on it is settled now: the entry
            // applies when the default matches, and is dropped otherwise (as ui/still-packs.js).
            val fixed = options.filter { it.key in refused }.associate { it.key to it.default }
            fun settle(list: List<MutableMap<String, Any?>>) = list.filter { e ->
                val w = e["when"] as? Map<*, *>
                val k = w?.get("option") as? String
                if (w == null || k == null || !fixed.containsKey(k)) return@filter true
                if (!same(fixed[k], w["is"])) return@filter false
                e.remove("when")
                true
            }
            lookOut = settle(look); layoutsOut = settle(layouts); settingsOut = settle(settings); gesturesOut = settle(gestures); imagesOut = settle(images); soundsOut = settle(sounds)
            // Unusable option uses disappear with the option (the web engine's unuse).
            fun unuse(o: MutableMap<String, Any?>) {
                for (k in o.keys.toList()) {
                    val v = o[k]
                    if ((v is OptionRef && v.option in refused) || (v is Map<*, *> && v["option"] in refused)) o.remove(k)
                    else if (v is MutableMap<*, *>) unuse(v.obj())
                }
            }
            for (part in listOf(lookOut, layoutsOut, settingsOut, gesturesOut)) part.forEach { unuse(it) }
        }

        val pack = Pack(
            format = asDouble(format).toInt(), id = id, name = if (nameSaid != null) W.noName else name.trim(), version = version,
            description = if (PackText.ok(m["description"], 140)) m["description"] else "", author = if (authorSaid != null) W.noAuthor else author.trim(),
            homepage = (m["homepage"] as? String)?.takeIf { it.startsWith("https://") },
            license = m["license"] as? String,
            updates = (m["updates"] as? String)?.takeIf { it.startsWith("https://") },
            needs = needs, preview = preview, options = keep,
            look = lookOut, layouts = layoutsOut, settings = settingsOut, gestures = gesturesOut, images = imagesOut, sounds = soundsOut, modules = modules, builtin = builtin,
            made = (m["made"] as? String)?.takeIf(Arrange::isDay),
        )
        return Validated(pack, dropped, notes.distinct(), app, W, elsewhere)
    }

    /** Which parts a pack has for this app (and form, when given). */
    fun partsHere(pack: Pack, app: String?, form: String?): List<String> {
        fun here(e: Map<String, Any?>): Boolean {
            val f = e["for"] as? Map<*, *>
            val apps = f?.get("apps") as? List<*>
            val forms = f?.get("forms") as? List<*>
            return (f == null || ((apps == null || app == null || app in apps) && (forms == null || form == null || form in forms))) && e["elsewhere"] != true
        }
        return Look.PARTS.filter { p -> if (p == "modules") pack.modules.any { it.isFor(app, form) } else pack.part(p).any { here(it) && hasValues(p, it) } }
    }

    private fun hasValues(part: String, e: Map<String, Any?>): Boolean = when (part) {
        "look" -> listOf("colors", "motion", "shape", "type", "feel").any { (e[it] as? Map<*, *>)?.isNotEmpty() == true }
        "layouts" -> e.containsKey("layout")
        "settings", "gestures" -> (e["values"] as? Map<*, *>)?.isNotEmpty() == true
        else -> (e["files"] as? Map<*, *>)?.isNotEmpty() == true
    }

    /** Whether an option is one of this app's, in this form (null: any). */
    internal fun optionHere(o: PackOption, app: String?, form: String?): Boolean {
        val f = o.forWhom as? Map<*, *> ?: return true
        fun takes(what: String, here: String?) = here == null || (f[what] as? List<*>)?.contains(here) ?: true
        return takes("apps", app) && takes("forms", form)
    }

    internal fun summarise(pack: Pack, dropped: List<LeftOut>, app: String?, form: String?, W: PackWords, sounds: Boolean = true): String {
        val bits = partsHere(pack, app, null).map { if (it == "sounds" && !sounds) W.off(W.part.getValue(it)) else W.part.getValue(it) }.toMutableList()
        // Only the options this app shows, in the form it has now.
        pack.options.count { optionHere(it, app, form) }.let { if (it > 0) bits += W.options(it) }
        var s = if (bits.isNotEmpty()) PackText.andList(bits, W.and) else W.nothing
        if (dropped.isNotEmpty()) s += ". ${W.leftOut(dropped.size)}"
        return s
    }
}

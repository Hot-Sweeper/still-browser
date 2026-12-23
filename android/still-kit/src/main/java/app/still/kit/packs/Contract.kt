// What a pack may set: the look contract (built from the Still pack, so a pack and
// tokens.json speak the same words) and an app's own contract (its layouts, settings,
// gestures and images, contracts/*.json in the app). Mirrors ui/still-packs.js.
package app.still.kit.packs

/** A pack's reference to one of its options, in place of a value. */
data class OptionRef(val option: String)

object Look {
    const val PACK_FORMAT = 1
    const val CONTRACT = 1
    const val STILL_ID = "app.still.still"
    const val BASE_ID = "app.still.base"
    val CONTEXTS = listOf("oled", "dark", "light")
    val PARTS = listOf("look", "layouts", "settings", "gestures", "images", "sounds", "modules")
    internal val PART_ON = mapOf("look" to true, "layouts" to true, "settings" to true, "gestures" to true, "images" to true, "sounds" to false, "modules" to false)
    val SOUND_MOMENTS = listOf("tick", "toggle-on", "toggle-off", "confirm", "toast", "error")
    internal val NEVER_PACKABLE = listOf("block", "blocking", "agent", "agents", "plugin", "plugins", "home", "update", "updates", "permission", "permissions", "trust", "protection", "security", "privacy", "module", "modules", "approve", "approval", "approvals")
    private val HUMPS = Regex("([a-z0-9])([A-Z])")
    private val CAPITALS = Regex("([A-Z])([A-Z][a-z])")
    private val NO_LETTER = Regex("[^a-z]+")
    private val HOME_PAGE = listOf("home.sections", "home.order", "home.shown", "home.columns", "home.rows", "home.style", "home.size")
    /** Whether a setting, a layout option or an action is about safety: one word of its name is enough (update-check, autoUpdate, module.approve).
     *  "home" is the person's own server, except where it can only be the Home page: the action `home` and these layout options of that page (HOME_PAGE). */
    internal fun isNever(key: String, kind: String? = null) = (if (kind == "action" && key == "home" || kind == "option" && key in HOME_PAGE) "" else key)
        .replace(HUMPS, "$1 $2").replace(CAPITALS, "$1 $2").lowercase(java.util.Locale.ROOT).split(NO_LETTER).any { it in NEVER_PACKABLE }
    val DENSITY = mapOf("compact" to 0.86, "regular" to 1.0, "roomy" to 1.16)
    val HAPTICS = listOf("light", "normal", "firm")
    internal const val UNDO_MS = 10L * 60 * 1000

    /** The built-in packs' manifests, as JSON values. */
    val STILL_PACK: Map<String, Any?> by lazy { Json.parse(BuiltinPacks.STILL).obj() }
    val BASE_PACK: Map<String, Any?> by lazy { Json.parse(BuiltinPacks.BASE).obj() }

    internal val STILL_LOOK: Map<String, Any?> by lazy { (STILL_PACK["look"] as List<*>)[0].obj() }
    /** Still's colours per context; OLED takes what it leaves out from dark. */
    val STILL_COLORS: Map<String, Map<String, Any?>> by lazy {
        val c = STILL_LOOK["colors"].obj()
        mapOf("dark" to c["dark"].obj(), "light" to c["light"].obj(), "oled" to LinkedHashMap(c["dark"].obj()).apply { putAll(c["oled"].obj()) })
    }
    internal val COLOR_KEYS: List<String> by lazy { STILL_COLORS.getValue("light").keys.toList() }
    internal val NOT_A_COLOR = setOf("still-agent-rgb")
    internal val GUARDED = listOf("still-switch-on", "still-danger", "still-danger-press")
    internal val FLOOR_KEYS = listOf("still-text", "still-muted", "still-accent")
    /** Every motion key with its kind: duration, spring or easing. */
    internal val MOTION_KIND: Map<String, String> by lazy {
        STILL_LOOK["motion"].obj().mapValues { (_, v) -> if (v is List<*>) "easing" else if (v is Map<*, *>) "spring" else "duration" }
    }
    internal val SHAPE_RANGES = mapOf("radius" to (0.0 to 1.5), "pressScale" to (0.88 to 1.0), "rowPressScale" to (0.94 to 1.0), "liftScale" to (1.0 to 1.08))

    /** What look contract 1 lets a pack set, by group. */
    val colors: List<String> get() = COLOR_KEYS.filter { it !in NOT_A_COLOR }
    val motion: List<String> get() = MOTION_KIND.keys.toList()
}

/** One place a value can go: its type and range. */
class Spec(
    val type: String,
    val min: Double? = null,
    val max: Double? = null,
    val choices: List<Any?>? = null,
    /** Undefined when the app gives none. */
    val default: Any? = Undefined,
    val key: String? = null,
    val packable: Boolean = true,
    val label: String = "",
    val check: ((Any?) -> Fit)? = null,
    /** A list's parts, and the ones that must stay. */
    val members: List<String>? = null,
    val required: List<String>? = null,
    /** What its row says: the app's words ({ en, de }), and each value's. Without a title it is not a row. */
    val title: Any? = null,
    val line: Any? = null,
    val names: Map<String, Any?> = emptyMap(),
    /** The day a list's member came to the app, for those that came later ([Arrange.newToPack]). */
    val since: Map<String, String> = emptyMap(),
) {
    fun copy(label: String = this.label, key: String? = this.key, packable: Boolean = this.packable) =
        Spec(type, min, max, choices, default, key, packable, label, check, members, required, title, line, names, since)
}

/** A value that fits its place, or why it does not. */
sealed class Fit {
    /** [fixed]: what was put right on the way (a list's unknown, missing or surplus parts). */
    class Ok(val value: Any?, val fixed: List<String> = emptyList(), val names: Int = 0) : Fit()
    class Why(val why: String, val names: Int = 0) : Fit()
}

/** [like], on the layout base: the apps people know it from, { en, de }, for Base's line on the Packs page. */
class LayoutSpec(val name: String, val forms: List<String>, val options: Map<String, Spec>, val like: Any? = null)

/** Something a gesture or a key may do. [packable]: a pack may put it on one (never what is about safety). */
class ActionSpec(val name: String, val title: Any?, val line: Any?, val packable: Boolean)

/** A gesture or key the app offers, and what it may do: "none" always may. */
class GestureSpec(val trigger: String, val forms: List<String>, val choices: List<String>, val packable: List<String>, val default: String, val title: Any?)

/** An app's contract, normalised. */
class Contract(
    val version: Double,
    val layouts: List<LayoutSpec>,
    val settings: Map<String, Spec>,
    val images: List<String>,
    val iconNames: List<String>?,
    val actions: Map<String, ActionSpec> = emptyMap(),
    val gestures: List<GestureSpec> = emptyList(),
    /** Slot id to its name for a person (contracts/slots.json, title), as the contract holds it. */
    val slotTitles: Map<String, Any?> = emptyMap(),
    /** False: the app keeps its own fonts ("fonts": false in its contract), so a pack's is left out. */
    val fonts: Boolean = true,
) {
    companion object {
        /** [json]: the app's contract as JSON (layouts, settings, images, actions, gestures); null for the defaults. */
        fun of(json: Map<String, Any?>?): Contract {
            val c = json ?: emptyMap()
            fun specOf(o: Map<*, *>): Spec {
                val dflt = o.at("default")
                fun valueOf(it: Any?) = if (it is Map<*, *>) it.at("value") else it
                // What a row says: the app's words, or the shared names of the usual positions.
                val named = (o["choices"] as? List<*>) ?: (o["members"] as? List<*>) ?: emptyList<Any?>()
                val names = named.associate { v -> tpl(valueOf(v)).let { it to ((v as? Map<*, *>)?.get("title") ?: Arrange.PLACES[it] ?: it) } }
                return when (o["type"]) {
                    "choice" -> Spec("choice", choices = (o["choices"] as? List<*> ?: emptyList<Any?>()).map(::valueOf), default = dflt, title = o["title"], line = o["line"], names = names)
                    "number" -> Spec("number", min = (o["min"] as? Number)?.toDouble(), max = (o["max"] as? Number)?.toDouble(), default = dflt, title = o["title"], line = o["line"])
                    "switch", "color", "text" -> Spec(o["type"] as String, default = dflt, title = o["title"], line = o["line"])
                    "list" -> {
                        val members = named.map { tpl(valueOf(it)) }
                        val required = ((o["required"] as? List<*>) ?: emptyList<Any?>()).filterIsInstance<String>().filter { it in members }
                        val max = (o["max"] as? Number)?.toDouble()
                        val since = named.mapNotNull { m -> (((m as? Map<*, *>)?.get("since") ?: o["since"]) as? String)?.takeIf(Arrange::isDay)?.let { tpl(valueOf(m)) to it } }.toMap()
                        val usual = ((o["default"] as? List<*>)?.filterIsInstance<String>()) ?: members
                        Spec("list", max = max, default = Arrange.arrange(members, required, usual, max?.toInt(), usual).list, members = members, required = required, title = o["title"], line = o["line"], names = names, since = since)
                    }
                    else -> Spec("none")
                }
            }
            val layouts = ((c["layouts"] as? List<*>) ?: listOf(mapOf("name" to "still", "forms" to listOf("desktop", "phone")))).filterIsInstance<Map<*, *>>().map { l ->
                LayoutSpec(
                    l["name"].toString(),
                    (l["forms"] as? List<*>)?.map { it.toString() } ?: listOf("desktop", "phone"),
                    ((l["options"] as? List<*>) ?: emptyList<Any?>()).filterIsInstance<Map<*, *>>().associate { o -> o["key"].toString() to specOf(o).copy(key = o["key"].toString()) },
                    l["like"],
                )
            }
            val settings = LinkedHashMap<String, Spec>()
            for (s in ((c["settings"] as? List<*>) ?: emptyList<Any?>()).filterIsInstance<Map<*, *>>()) {
                val key = s["key"].toString()
                settings[key] = specOf(s).copy(key = key, packable = s["packable"] != false && !Look.isNever(key))
            }
            val images = (c["images"] as? List<*>)?.map { it.toString() } ?: listOf("logo", "cover", "icons/*")
            val icons = (c["iconNames"] as? List<*>)?.map { it.toString() }
            // Gestures and keys: what the app lets a trigger do. An action about safety is never one
            // a pack can put on a gesture, and "none" always is.
            val actions = LinkedHashMap<String, ActionSpec>()
            for (a in ((c["actions"] as? List<*>) ?: emptyList<Any?>()).filterIsInstance<Map<*, *>>()) {
                val nm = a["name"] as? String ?: continue
                actions[nm] = ActionSpec(nm, a["title"] ?: nm, a["line"], a["packable"] != false && !Look.isNever(nm, "action"))
            }
            val gestures = ((c["gestures"] as? List<*>) ?: emptyList<Any?>()).filterIsInstance<Map<*, *>>().filter { Arrange.triggerKind(it["trigger"]) in listOf("gesture", "key") }.map { g ->
                val names = (((g["actions"] as? List<*>)?.map { it.toString() } ?: actions.keys.toList()) + "none").distinct().filter { it == "none" || it in actions }
                GestureSpec(
                    g["trigger"] as String, (g["forms"] as? List<*>)?.map { it.toString() } ?: listOf("desktop", "phone"), names,
                    names.filter { it == "none" || actions.getValue(it).packable }, (g["default"] as? String)?.takeIf { it in names } ?: "none", g["title"],
                )
            }
            return Contract((c["version"] as? Number)?.toDouble() ?: 1.0, layouts, settings, images, icons, actions, gestures,
                ((c["slots"] as? List<*>) ?: emptyList<Any?>()).filterIsInstance<Map<*, *>>().filter { it["title"] != null }.associate { it["id"].toString() to it["title"] }, c["fonts"] != false)
        }

        fun parse(json: String): Contract = of(Json.parse(json).obj())
    }
}

/* ------------------------------------------------------------- values */

internal fun fits(spec: Spec, v: Any?, w: PackWords = PackWords.EN): Fit = when (spec.type) {
    "color" -> if (PackColors.parse(v) != null) Fit.Ok(v) else Fit.Why(w.notColor(v))
    "number" -> when {
        !isNum(v) -> Fit.Why(w.notNumber(v))
        (spec.min != null && asDouble(v) < spec.min) || (spec.max != null && asDouble(v) > spec.max) -> Fit.Why(w.outside(tpl(v), tpl(spec.min ?: Undefined), tpl(spec.max ?: Undefined)))
        else -> Fit.Ok(v)
    }
    "choice" -> if (spec.choices.orEmpty().any { same(it, v) }) Fit.Ok(v) else Fit.Why(w.notOneOf(v, spec.choices.orEmpty().joinToString(", ") { tpl(it) }), if (v is String) 1 else 0)
    "switch" -> if (v is Boolean) Fit.Ok(v) else Fit.Why(w.notSwitch(v))
    // An ordered list: what the app lacks goes, what must stay comes back (Arrange).
    "list" -> if (v !is List<*> || v.any { it !is String }) Fit.Why(w.notList) else Arrange.arrange(spec, v).let { a ->
        Fit.Ok(a.list, a.unknown.map { w.notMember(it) } + a.added.map { w.mustStay(it) } + a.cut.map { w.listMax(it, spec.max?.toInt() ?: 0) }, a.unknown.size)
    }
    "text" -> if (v is String && v.length <= 200) Fit.Ok(v) else Fit.Why(w.notShortText)
    else -> Fit.Why(w.notSettable)
}

/** Does an option's whole range fit a place? null when it does. */
internal fun optionFits(opt: PackOption, spec: Spec, w: PackWords = PackWords.EN): String? {
    if (spec.type == "shadow" || spec.type == "easing" || spec.type == "font") return w.optionCannot(spec.label)
    if (opt.type != spec.type) return w.optionType(opt.key, opt.type, spec.label, spec.type)
    if (spec.type == "number" && ((spec.min != null && opt.min!! < spec.min) || (spec.max != null && opt.max!! > spec.max)))
        return w.optionRange(opt.key, tpl(opt.min), tpl(opt.max), spec.label, tpl(spec.min ?: Undefined), tpl(spec.max ?: Undefined))
    if (spec.type == "choice") {
        val bad = opt.choices.orEmpty().map { it.value }.filter { v -> spec.choices.orEmpty().none { same(it, v) } }
        if (bad.isNotEmpty()) return w.optionChoices(opt.key, bad.joinToString(", "), spec.label)
    }
    if (spec.type == "list") {
        val bad = opt.members.orEmpty().map { it.value }.filter { it !in spec.members.orEmpty() }
        if (bad.isNotEmpty()) return w.optionChoices(opt.key, bad.joinToString(", "), spec.label)
    }
    return null
}

/* -------------------------------------------------------------- words */

object PackText {
    /** A string or { en, de, ... } in the person's language. */
    fun of(v: Any?, lang: String = "en"): String = when (v) {
        is String -> v
        is Map<*, *> -> (v[lang] as? String) ?: (v["en"] as? String) ?: v.values.firstOrNull { it is String } as? String ?: ""
        else -> ""
    }

    private val LANG = Regex("^[a-z]{2}(-[a-z]{2})?$", RegexOption.IGNORE_CASE)
    internal fun ok(v: Any?, max: Int): Boolean = when (v) {
        is String -> v.isNotEmpty() && v.length <= max
        is Map<*, *> -> v.isNotEmpty() && v.all { (k, s) -> LANG.matches(k.toString()) && s is String && s.isNotEmpty() && s.length <= max }
        else -> false
    }

    internal fun plural(n: Int, one: String, many: String) = "$n ${if (n == 1) one else many}"
    /** "A, B and C"; [and] in the person's words (PackWords.and). */
    fun andList(xs: List<String>, and: String = "and"): String =
        if (xs.size < 2) xs.joinToString("") else "${xs.dropLast(1).joinToString(", ")} $and ${xs.last()}"
}

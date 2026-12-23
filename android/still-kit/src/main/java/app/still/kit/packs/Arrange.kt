// Arrangement, gestures and keys (plans/PACK-FORMAT.md, Layouts and Gestures): the shared
// words every app declares with. An ordered list of parts whose required members stay and whose
// new ones show although an older list does not name them, the usual positions with their names, and the triggers a gesture or a key can have. Back,
// Escape and the system's own gestures are not in it, and never can be. The twin of
// ui/still-arrange.js, run against the same fixtures (arrange.json).
package app.still.kit.packs

/** What a list value means at a place: the order on screen, and what was put right. */
class Arranged(val list: List<String>, val unknown: List<String>, val added: List<String>, val cut: List<String>)

object Arrange {
    /**
     * Order is the order on screen; a member left out is hidden. Members the app does not have
     * and doubles go. A required member that is missing comes back after the last part it
     * usually follows, so nothing can remove Settings or back.
     * [isNew]: whoever wrote the list could not know this one ([newToPack], [newToPerson]). It
     * goes to its usual place too, when the app usually shows it and there is room: it never
     * pushes out what the list says.
     */
    fun arrange(members: List<String>, required: List<String>, default: List<String>, max: Int?, value: List<*>?, isNew: ((String) -> Boolean)? = null): Arranged {
        val must = required.filter { it in members }
        val list = ArrayList<String>(); val unknown = ArrayList<String>(); val added = ArrayList<String>(); val cut = ArrayList<String>()
        for (m in value.orEmpty()) {
            val s = m.toString()
            if (m !is String || m !in members) { if (s !in unknown) unknown += s } else if (m !in list) list += m
        }
        val shown = default.filter { it in members }
        val usual = shown + members.filter { it !in shown }
        fun put(m: String) { val before = usual.subList(0, usual.indexOf(m)); list.add(list.indexOfLast { it in before } + 1, m) }
        for (m in usual) if (m in must && m !in list) { put(m); added += m }
        // Too many: the last ones that may go, go.
        var i = list.size - 1
        while (max != null && max > 0 && list.size > maxOf(max, must.size) && i >= 0) { if (list[i] !in must) cut.add(0, list.removeAt(i)); i-- }
        if (isNew != null) for (m in shown) if (m !in list && m !in cut && isNew(m) && !(max != null && max > 0 && list.size >= max)) put(m)
        return Arranged(list, unknown, added, cut)
    }

    internal fun arrange(spec: Spec, value: Any?, isNew: ((String) -> Boolean)? = null): Arranged = arrange(
        spec.members.orEmpty(), spec.required.orEmpty(), (spec.default as? List<*>).orEmpty().filterIsInstance<String>(), spec.max?.toInt(), value as? List<*>, isNew)

    /* New parts (PACK-FORMAT.md, New parts of an app). A list hides what it does not name, but
       only what its writer could know. A member says in the app's contract since which day it is
       there (none: always), a pack says until which day its maker knew the apps (made), and a
       person's list says what it hides. */

    /** What says nothing of its day, a pack or a person's list, knew what was there on this one. */
    const val LISTS_FROM = "2026-12-23"
    private val DAY = Regex("^\\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\\d|3[01])$")
    /** A day as contracts and packs write it: 2027-01-10. */
    fun isDay(d: Any?): Boolean = d is String && DAY.matches(d)
    /** isNew for a pack's list: members that came after the day it was made. */
    internal fun newToPack(spec: Spec, made: String? = null): (String) -> Boolean = { m -> (spec.since[m] ?: "") > (made ?: LISTS_FROM) }

    /* A person's list as it is kept: the shown ones in order, then what they hid as "-name", or
       a lone "-" when they hid nothing. A list without any of these is from before, and is read
       like a pack's from that day. An app from before drops the marks as names it does not know. */
    private fun marked(list: List<*>) = list.any { it is String && it.startsWith("-") }
    private fun bare(x: Any?) = x.toString().removePrefix("-")
    /** isNew for a person's list: members it neither shows nor hides. */
    internal fun newToPerson(spec: Spec, value: Any?): (String) -> Boolean {
        val list = (value as? List<*>).orEmpty()
        if (!marked(list)) return newToPack(spec)
        val said = list.map(::bare).toSet()
        return { it !in said }
    }
    /**
     * The list to keep when a person set one: [value] (what they see now, or a kept list) for this
     * spec. [kept]: the list kept until now, or null. Names in it this app does not have are a
     * newer app's: they stay, shown ones after what they followed.
     */
    internal fun keepList(spec: Spec, value: List<*>, kept: List<*>? = null): List<String> {
        val members = spec.members.orEmpty()
        val out = ArrayList(arrange(spec, value, if (marked(value)) newToPerson(spec, value) else null).list)
        val hidden = members.filterTo(ArrayList()) { it !in out }
        var at = -1
        for (x in (if (marked(value) || kept == null) value else kept)) {
            val name = bare(x)
            if (name in members) at = maxOf(at, out.indexOf(name))
            else if (x.toString().startsWith("-")) { if (name.isNotEmpty() && name !in hidden && name !in out) hidden += name }
            else if (name !in out) out.add(++at, name)
        }
        return out + if (hidden.isEmpty()) listOf("-") else hidden.map { "-$it" }
    }

    private fun say(en: String, de: String): Map<String, String> = mapOf("en" to en, "de" to de)

    /** The usual values of a layout's choices, named. An app's own title wins; a value named here needs none. */
    val PLACES: Map<String, Map<String, String>> = mapOf(
        "top" to say("Top", "Oben"), "bottom" to say("Bottom", "Unten"),
        "left" to say("Left", "Links"), "right" to say("Right", "Rechts"),
        "side" to say("Side", "Seite"), "hidden" to say("Hidden", "Aus"),
        "floating" to say("Floating", "Schwebend"), "slides" to say("Slides in", "Gleitet ein"),
        "over" to say("Over it", "Darüber"), "fixed" to say("Fixed", "Fest"),
        "bar" to say("Bar", "Leiste"), "sheet" to say("Sheet", "Blatt"), "full" to say("Full screen", "Ganzer Bildschirm"),
        "list" to say("List", "Liste"), "grid" to say("Grid", "Raster"),
        "selector" to say("At the top", "Oben"), "sidebar" to say("Sidebar", "Seitenleiste"),
        "on" to say("On", "An"), "off" to say("Off", "Aus"), "none" to say("Nothing", "Nichts"),
    )

    /* ---------------------------------------------------- triggers, named
       <place>.<gesture> for the finger and the pointer, key.<key> for keys. */
    private val PLACE = linkedMapOf(
        "row" to ("a row" to "eine Zeile"), "cover" to ("the cover" to "das Cover"), "mini" to ("the mini player" to "den Mini-Player"),
        "bar" to ("the bar" to "die Leiste"), "tab" to ("a tab" to "einen Tab"), "video" to ("the video" to "das Video"),
        "map" to ("the map" to "die Karte"), "page" to ("the page" to "die Seite"),
    )
    private fun dative(p: String) = p.replace(Regex("^den "), "dem ").replace(Regex("^die "), "der ").replace(Regex("^das "), "dem ").replace(Regex("^eine "), "einer ").replace(Regex("^einen "), "einem ")
    private val GESTURE = linkedMapOf<String, Pair<(String) -> String, (String) -> String>>(
        "swipeLeft" to Pair({ p -> "Swipe $p left" }, { p -> "$p nach links wischen" }),
        "swipeRight" to Pair({ p -> "Swipe $p right" }, { p -> "$p nach rechts wischen" }),
        "swipeUp" to Pair({ p -> "Swipe $p up" }, { p -> "$p nach oben wischen" }),
        "swipeDown" to Pair({ p -> "Swipe $p down" }, { p -> "$p nach unten wischen" }),
        "doubleTap" to Pair({ p -> "Double tap $p" }, { p -> "$p doppelt tippen" }),
        "longPress" to Pair({ p -> "Hold $p" }, { p -> "$p gedrückt halten" }),
        "doubleClick" to Pair({ p -> "Double click $p" }, { p -> "$p doppelt klicken" }),
        "middleClick" to Pair({ p -> "Middle click $p" }, { p -> "$p mit der mittleren Taste klicken" }),
        "wheel" to Pair({ p -> "Wheel over $p" }, { p -> "Mausrad über ${dative(p)}" }),
    )
    val GESTURES: List<String> = GESTURE.keys.toList()
    val GESTURE_PLACES: List<String> = PLACE.keys.toList()
    private val KEY_NAMES = mapOf(
        "space" to ("Space" to "Leertaste"), "left" to ("Left arrow" to "Pfeil links"), "right" to ("Right arrow" to "Pfeil rechts"), "up" to ("Up arrow" to "Pfeil hoch"), "down" to ("Down arrow" to "Pfeil runter"),
        "home" to ("Home" to "Pos1"), "end" to ("End" to "Ende"), "pageup" to ("Page up" to "Bild auf"), "pagedown" to ("Page down" to "Bild ab"), "insert" to ("Insert" to "Einfg"), "delete" to ("Delete" to "Entf"),
        "comma" to ("," to ","), "period" to ("." to "."), "slash" to ("/" to "/"), "minus" to ("-" to "-"), "plus" to ("+" to "+"),
    )
    private val KEY = Regex("^key\\.(ctrl-)?(alt-)?(shift-)?([a-z0-9]+)$")
    private val PLAIN = Regex("^([a-z0-9]|f([1-9]|1[0-2]))$")
    private val NEVER = Regex("^(back|escape|system|edge|home|recents)(\\.|$)", RegexOption.IGNORE_CASE)
    /** Never anyone's to change: back, Escape, moving focus and pressing what has it, the system's keys and gestures, a window's own close and quit. */
    private val NEVER_KEYS = setOf("escape", "esc", "back", "browserback", "tab", "enter", "return", "meta", "super", "win", "cmd", "os", "menu", "power", "recents")
    private val META = setOf("meta", "super", "win", "cmd", "os")
    private val NEVER_COMBOS = setOf("alt-left", "alt-right", "alt-home", "alt-f4", "alt-space", "ctrl-w", "ctrl-q", "ctrl-alt-delete")

    /** What a trigger is: "gesture", "key", "never" (back, Escape, the system's own) or null (not a trigger Still knows). */
    fun triggerKind(t: Any?): String? {
        if (t !is String) return null
        if (NEVER.containsMatchIn(t)) return "never"
        if (t.startsWith("key.", ignoreCase = true)) {
            val parts = t.substring(4).lowercase().split('-')
            if (parts.last() in NEVER_KEYS || parts.any { it in META } || parts.joinToString("-") in NEVER_COMBOS) return "never"
            val k = KEY.matchEntire(t)?.groupValues?.get(4) ?: return null
            return if (PLAIN.matches(k) || k in KEY_NAMES) "key" else null
        }
        val p = t.split('.')
        return if (p.size == 2 && p[0] in PLACE && p[1] in GESTURE) "gesture" else null
    }

    /** A trigger in words: "Swipe a row left", "Ctrl K", "L key". */
    fun triggerTitle(t: String, lang: String = "en"): String {
        val de = lang == "de"
        fun of(p: Pair<String, String>) = if (de) p.second else p.first
        when (triggerKind(t)) {
            "gesture" -> {
                val (p, g) = t.split('.')
                val say = GESTURE.getValue(g)
                return (if (de) say.second else say.first)(of(PLACE.getValue(p))).replaceFirstChar { it.uppercase() }
            }
            "key" -> {
                val (c, a, s, k) = KEY.matchEntire(t)!!.destructured
                // A lone letter needs the word: "L key".
                if (c.isEmpty() && a.isEmpty() && s.isEmpty() && k.length == 1) return if (de) "Taste ${k.uppercase()}" else "${k.uppercase()} key"
                return listOfNotNull(
                    (if (de) "Strg" else "Ctrl").takeIf { c.isNotEmpty() }, "Alt".takeIf { a.isNotEmpty() }, (if (de) "Umschalt" else "Shift").takeIf { s.isNotEmpty() },
                    KEY_NAMES[k]?.let { of(it) } ?: k.uppercase(),
                ).joinToString(" ")
            }
            else -> return t
        }
    }

    /**
     * The trigger a key press is ("key.ctrl-k"), or null (a key nobody may change, or one Still
     * does not name). [key]: the character or the name used here ("space", "left", "pageup").
     */
    fun keyTrigger(key: String, ctrl: Boolean = false, alt: Boolean = false, shift: Boolean = false, meta: Boolean = false): String? {
        if (meta || key.isEmpty()) return null
        val sign = mapOf(" " to "space", "," to "comma", "." to "period", "/" to "slash", "-" to "minus", "+" to "plus")
        val k = sign[key] ?: key.lowercase()
        // Shift made the sign itself ("+"): it is not a modifier then.
        val sh = shift && !(key.length == 1 && key != " " && !key[0].isLetterOrDigit())
        val t = "key.${if (ctrl) "ctrl-" else ""}${if (alt) "alt-" else ""}${if (sh) "shift-" else ""}$k"
        return if (triggerKind(t) == "key") t else null
    }
}

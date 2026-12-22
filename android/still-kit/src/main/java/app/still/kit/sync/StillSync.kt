// Still sync: the merge core, the Kotlin twin of ui/still-sync.js (plans/HOME-SYNC.md).
// Pure functions, no I/O, no crypto, no Android: the same answers as the JavaScript for
// every case in ui/sync/fixtures (SyncFixturesTest). Values use the pack engine's JSON
// model (app.still.kit.packs.Json): maps, lists, Doubles, Strings, Booleans, null.
//
// A field is one value that changes on its own, with the hybrid logical clock stamp of
// its last change ("<wall 12 hex>-<count 4 hex>-<device 16 hex>"); stamps compare as
// strings and the newest wins per field. A removal is a field too: a tombstone, kept for good.
// A missing field says nothing: only a tombstone removes.
// Everything a peer sends passes fieldOk (known paths, ids that pass their rules, values
// of the right kind) before it is merged; sig is the origin device's signature over
// fieldMessage (SyncKeys checks it).
package app.still.kit.sync

import app.still.kit.packs.Json
import app.still.kit.packs.Own
import app.still.kit.packs.Undefined
import app.still.kit.packs.copyJson

/** What two devices say to each other (the session, the exchange). */
const val SYNC_PROTOCOL = 2
/** A stamp further ahead of this device's own clock waits until its time comes. */
const val MAX_AHEAD_MS = 10L * 60 * 1000
/** Two devices whose clocks agree to within MAX_AHEAD_MS sync; a stamp further ahead than this cannot come from a clock that was right ([SyncStore.heal]). */
const val HEAL_MS = 2 * MAX_AHEAD_MS
/** An exchange with more wrong signatures than this is read no further: an honest device passes on none. */
const val MAX_FORGED = 100
/** The packs every app brings itself: in the lists, never installed. */
val BUILT_IN = listOf("app.still.base", "app.still.still")
const val PACKS_STATE = "packs-state"
private const val COUNT_MAX = 0xffff
const val REVOKED = "revoked"
/** devices|<device>: whom that device is connected to, with their public keys. */
const val DEVICES = "devices"
val RECORD_TYPES = listOf(PACKS_STATE, "settings", "profile", REVOKED, DEVICES)
/** How deep a value may nest. */
const val VALUE_DEPTH = 8
/** Parts that sync. modules never does: each device approves modules itself. */
val SYNCED_PARTS = listOf("look", "layouts", "settings", "gestures", "images", "sounds")
/** What pack/<id> carries. The fingerprint, the files and the manifest stay on each device. */
val PACK_KEYS = listOf("file", "source", "added")
/** More removals than this in one batch (or every pack, when more than one) wait for the person. */
const val HOLD_REMOVALS = 2
/** Names that would reach a JavaScript prototype: never a path segment or a key, here too. */
private val FORBIDDEN = setOf("__proto__", "constructor", "prototype")

/** One field: a value, or a removal (gone), with the stamp of its last change; seq is local only, sig travels. */
data class Field(val v: Any?, val at: String, val gone: Boolean = false, val seq: Long = 0, val sig: String? = null) {
    val live get() = !gone

    /** As it travels: { v, at } or { gone: true, at }, with sig when it has one. */
    fun wire(): Map<String, Any?> = (if (gone) linkedMapOf<String, Any?>("gone" to true, "at" to at) else linkedMapOf("v" to copyJson(v), "at" to at)).also { w -> sig?.let { w["sig"] = it } }

    companion object {
        /** A field from JSON, or null when it is not one (no stamp, no value, a sig that is not text). */
        fun from(raw: Any?): Field? {
            if (raw !is Map<*, *>) return null
            val at = raw["at"] as? String ?: return null
            if (Stamp.parse(at) == null) return null
            val sig = if (raw.containsKey("sig")) raw["sig"] as? String ?: return null else null
            if (raw.containsKey("gone")) return if (raw["gone"] == true) Field(null, at, gone = true, sig = sig) else null
            if (!raw.containsKey("v")) return null
            return Field(copyJson(raw["v"]), at, sig = sig)
        }

        fun fieldsFrom(raw: Any?): LinkedHashMap<String, Field> {
            val out = LinkedHashMap<String, Field>()
            if (raw is Map<*, *>) for ((k, x) in raw) Field.from(x)?.let { out[k.toString()] = it }
            return out
        }
    }
}

fun wireOf(fields: Map<String, Field>): LinkedHashMap<String, Any?> = LinkedHashMap<String, Any?>().also { m -> for (k in fields.keys.sorted()) m[k] = fields.getValue(k).wire() }

/* ------------------------------------------------------------------ clock */

data class Clock(val l: Long = 0, val c: Int = 0)

data class Stamp(val l: Long, val c: Int, val device: String) {
    override fun toString() = format(l, c, device)

    companion object {
        private val RE = Regex("^([0-9a-f]{12})-([0-9a-f]{4})-([0-9a-f]{16})$")
        fun isDeviceId(s: String) = Regex("^[0-9a-f]{16}$").matches(s)
        fun format(l: Long, c: Int, device: String) = "${java.lang.Long.toHexString(l).padStart(12, '0')}-${Integer.toHexString(c).padStart(4, '0')}-$device"
        fun parse(s: String?): Stamp? {
            val m = RE.matchEntire(s ?: return null) ?: return null
            return Stamp(m.groupValues[1].toLong(16), m.groupValues[2].toInt(16), m.groupValues[3])
        }
        /** The wall time (ms) a stamp was made at. */
        fun wall(s: String?): Long = parse(s)?.l ?: 0
    }
}

object Hlc {
    private fun bump(l: Long, c: Int) = if (c > COUNT_MAX) Clock(l + 1, 0) else Clock(l, c)

    /** A local change: the clock moves past both its last stamp and the wall clock. */
    fun tick(clock: Clock, wall: Long): Clock {
        val l = maxOf(clock.l, wall)
        return bump(l, if (l == clock.l) clock.c + 1 else 0)
    }

    /** A stamp heard from another device: the clock moves past it too. */
    fun receive(clock: Clock, stamp: String?, wall: Long): Clock {
        val r = Stamp.parse(stamp) ?: return clock
        val l = maxOf(clock.l, r.l, wall)
        val c = when {
            l == clock.l && l == r.l -> maxOf(clock.c, r.c) + 1
            l == clock.l -> clock.c + 1
            l == r.l -> r.c + 1
            else -> 0
        }
        return bump(l, c)
    }
}

/** A clock for one device. now() is the wall clock. [reset]: forget a state from when the wall clock was wrong. */
class SyncClock(val device: String, private val now: () -> Long = System::currentTimeMillis, state: Clock = Clock()) {
    init { require(Stamp.isDeviceId(device)) { "A device id is 16 hex letters" } }
    var state: Clock = state
        private set
    /** [at]: when it was done, now when not said (never later than now, and always after everything this clock saw). */
    fun stamp(at: Long = Long.MAX_VALUE): String { state = Hlc.tick(state, minOf(at, now())); return Stamp.format(state.l, state.c, device) }
    fun receive(stamp: String) { state = Hlc.receive(state, stamp, now()) }
    fun reset() { state = Clock() }
}

/* ------------------------------------------------------------------ keys and values */

private fun seg(s: String) = s.replace("%", "%25").replace("/", "%2F")
private fun unseg(s: String) = s.replace("%2F", "/").replace("%25", "%")
/** A field's path from its parts: key("list", "shared", "ink", "on") is list/shared/ink/on. */
fun key(vararg parts: String) = parts.joinToString("/") { seg(it) }
fun splitKey(k: String) = k.split('/').map { unseg(it) }

/** JSON with sorted keys, so equal values always read the same (as JavaScript writes it). */
fun canonical(v: Any?): String = when (v) {
    is Map<*, *> -> v.keys.map { it.toString() }.sorted().filter { v[it] !== app.still.kit.packs.Undefined }
        .joinToString(",", "{", "}") { "${Json.stringify(it)}:${canonical(v[it])}" }
    is Iterable<*> -> v.joinToString(",", "[", "]") { canonical(it) }
    is Number -> Json.num(v.toDouble())
    null -> "null"
    else -> Json.stringify(v)
}

private fun sameValue(a: Any?, b: Any?) = canonical(a) == canonical(b)
private fun body(f: Field) = if (f.gone) "{\"gone\":true}" else "{\"v\":${canonical(f.v)}}"
private fun Field?.isLive() = this != null && !gone
/** Half of a surrogate pair: no text, and written differently by different languages, so a signature over it could not hold. */
private fun broken(s: String): Boolean {
    var i = 0
    while (i < s.length) {
        if (s[i].isHighSurrogate() && i + 1 < s.length && s[i + 1].isLowSurrogate()) i++
        else if (s[i].isSurrogate()) return true
        i++
    }
    return false
}
/** A value every device reads and writes the same: whole text, finite numbers, no prototype names, not deep. */
private fun sound(v: Any?, n: Int = VALUE_DEPTH): Boolean = when (v) {
    null, is Boolean -> true
    is String -> !broken(v)
    is Number -> v.toDouble().isFinite()
    is Map<*, *> -> n > 0 && v.all { (k, x) -> k.toString().let { !broken(it) && it !in FORBIDDEN } && sound(x, n - 1) }
    is List<*> -> n > 0 && v.all { sound(it, n - 1) }
    else -> false
}
private fun safePath(p: String) = p.isNotEmpty() && p.length <= 512 && !broken(p) && splitKey(p).none { it in FORBIDDEN || it.isEmpty() }

/* ------------------------------------------------------------------ what a record may hold */

private fun rule(re: Regex, min: Int, max: Int): (Any?) -> Boolean = { s -> s is String && s.length in min..max && re.matches(s) && s !in FORBIDDEN }
/** The pack id rule of the pack engine (3 to 64 letters). */
val isPackId = rule(Regex("^[a-z0-9]+(?:[.-][a-z0-9]+)*$"), 3, 64)
val isAppId = rule(Regex("^still(?:-[a-z0-9]+)*$"), 5, 64)
private val isOptionKey = rule(Regex("^[a-z0-9]+(?:\\.[a-z0-9]+)*$"), 1, 64)
private val isSettingKey = rule(Regex("^[A-Za-z0-9]+(?:[._-][A-Za-z0-9]+)*$"), 1, 64)
private val isEntry = rule(Regex("^[A-Za-z0-9][A-Za-z0-9._:-]*$"), 1, 128)
private val isProfileName = rule(Regex("^[a-z0-9]+(?:-[a-z0-9]+)*$"), 1, 40)
/** A raw public key as base64url. */
private fun isKey(s: Any?) = s is String && Regex("^[A-Za-z0-9_-]{43}$").matches(s)
private fun isSha(s: Any?) = s is String && Regex("^[0-9a-f]{64}$").matches(s)
private fun isList(s: String) = s == "shared" || isAppId(s)
private fun finite(v: Any?) = v is Number && v.toDouble().isFinite()
private fun onlyKeys(v: Any?, keys: List<String>) = v is Map<*, *> && v.keys.all { it.toString() in keys }
private const val MAX_VALUE = 16 * 1024
/** The profile name kept for a person's own layout, arrangement, gestures and keys (profile|<app>/own). */
const val OWN = "own"
private fun isOwn(type: String, key: String) = type == "profile" && key.substringAfter('/') == OWN
private val FORMS = listOf("desktop", "phone")

/** Whether a record (type and key) is one this core knows. */
fun recordOk(type: String, key: String): Boolean = when (type) {
    PACKS_STATE, REVOKED -> key == ""
    DEVICES -> Stamp.isDeviceId(key)
    "settings" -> isAppId(key)
    "profile" -> key.split('/').let { it.size == 2 && isAppId(it[0]) && isProfileName(it[1]) }
    else -> false
}

private fun pathOk(type: String, key: String, p: List<String>): Boolean = when (type) {
    PACKS_STATE -> {
        val a = p[0]; val b = p.getOrNull(1); val c = p.getOrNull(2); val d = p.getOrNull(3); val e = p.getOrNull(4)
        when {
            a == "apps" -> p.size == 3 && isAppId(b) && c == "follow"
            a == "pack" -> p.size == 2 && isPackId(b)
            a != "list" || b == null || !isList(b) || !isPackId(c) -> false
            p.size == 4 -> d in listOf("place", "on", "asked")
            else -> p.size == 5 && ((d == "part" && e in SYNCED_PARTS) || (d == "option" && isOptionKey(e)))
        }
    }
    "settings" -> p.size == 1 && isSettingKey(p[0])
    "profile" -> when {
        !isOwn(type, key) -> p.size in 1..4 && p.all { isEntry(it) }
        p[0] == "layout" -> p.size == 2 && p[1] in FORMS
        p[0] == "arrange" -> p.size == 3 && p[1] in FORMS && isSettingKey(p[2])
        else -> p[0] == "gesture" && p.size == 2 && isSettingKey(p[1])
    }
    REVOKED -> p.size == 2 && p[0] == "device" && Stamp.isDeviceId(p[1])
    DEVICES -> p.size == 1 && Stamp.isDeviceId(p[0]) && p[0] != key
    else -> false
}

/** A list value: short names. */
private fun isNames(v: Any?, max: Int): Boolean = v is List<*> && v.size <= max && v.all { it is String && it.isNotEmpty() && it.length <= 64 }

/** A setting or a layout option: on or off, a number, a short text, or a list of names. */
private fun isPlain(v: Any?, max: Int = 256) = isNames(v, max) || v is Boolean || finite(v) || (v is String && v.length <= 200)
private fun isLayout(v: Any?): Boolean = onlyKeys(v, listOf("layout", "options")) && (v as Map<*, *>).let { m ->
    (m["layout"] as? String)?.let { it.isNotEmpty() && it.length <= 64 } == true &&
        (!m.containsKey("options") || (m["options"] as? Map<*, *>)?.let { o -> o.size <= 64 && o.all { (k, x) -> isSettingKey(k.toString()) && isPlain(x) } } == true)
}

private fun valueOk(type: String, key: String, p: List<String>, v: Any?): Boolean {
    if (!sound(v) || canonical(v).length > MAX_VALUE) return false
    if (type == PACKS_STATE) {
        val what = if (p[0] == "list") p[3] else if (p[0] == "apps") "follow" else p[0]
        return when (what) {
            "follow", "on", "asked", "part" -> v is Boolean
            "place" -> finite(v)
            "option" -> v == null || isPlain(v, 24)
            "pack" -> onlyKeys(v, PACK_KEYS) && (v as Map<*, *>).let { m ->
                isSha(m["file"]) && (!m.containsKey("source") || (m["source"] as? String)?.let { it.length <= 20 } == true) && (!m.containsKey("added") || finite(m["added"]))
            }
            else -> false
        }
    }
    if (type == "settings") return isPlain(v)
    if (isOwn(type, key)) return when (p[0]) { "layout" -> isLayout(v); "arrange" -> isPlain(v); else -> v is String && v.isNotEmpty() && v.length <= 64 }
    if (type == REVOKED) return onlyKeys(v, listOf("name")) && (v as Map<*, *>).let { !it.containsKey("name") || (it["name"] as? String)?.let { n -> n.length <= 80 } == true }
    if (type == DEVICES) return onlyKeys(v, listOf("x", "s")) && (v as Map<*, *>).let { isKey(it["x"]) && isKey(it["s"]) }
    return true
}

/** Whether a field may be in this record: a known path, the right kind of value, a valid stamp. A revocation and a connection are never removed, and only a device itself says whom it is connected to. */
fun fieldOk(type: String, key: String, path: String, f: Field?): Boolean {
    if (f == null || !recordOk(type, key) || !safePath(path)) return false
    val p = splitKey(path)
    if (!pathOk(type, key, p)) return false
    if (type == DEVICES && Stamp.parse(f.at)?.device != key) return false
    if (f.gone) return type != REVOKED && type != DEVICES
    return valueOk(type, key, p, f.v)
}

/** What a field's signature covers: the record, the path, the stamp and the value (or the removal). */
fun fieldMessage(type: String, key: String, path: String, f: Field) = "still-field/1\n$type\n$key\n$path\n${f.at}\n${body(f)}"

fun holdRemovals(count: Int, installed: Int) = count > HOLD_REMOVALS || (count > 1 && count >= installed)

object StillSync {
    /** Whether field b wins over field a: the newer stamp; on an equal stamp (never in practice), the larger value. */
    fun wins(b: Field, a: Field?): Boolean {
        if (a == null) return true
        if (b.at != a.at) return b.at > a.at
        return body(b) > body(a)
    }

    class Merged(val fields: LinkedHashMap<String, Field>, val changed: List<String>, val refused: List<String>)

    /** Merge fields (as JSON) into others. Per field, the newest stamp wins; broken ones are refused. */
    fun mergeFields(local: Map<String, Field>, remote: Map<String, Any?>): Merged {
        val fields = LinkedHashMap(local)
        val changed = ArrayList<String>()
        val refused = ArrayList<String>()
        for (path in remote.keys.sorted()) {
            val r = Field.from(remote[path])
            if (r == null || !safePath(path)) { refused += path; continue }
            if (wins(r, local[path])) { fields[path] = r.copy(seq = 0); changed += path }
        }
        return Merged(fields, changed, refused)
    }

    /**
     * What changed here, stamped at: values as they are now (path to value) against base, the
     * values as this device last knew them. New or different: a change, unless the record says
     * the same already; no longer there: a removal. The record is never the measure of what is
     * missing here.
     */
    fun diffValues(fields: Map<String, Field>, values: Map<String, Any?>, base: Map<String, Any?>, at: String): LinkedHashMap<String, Field> {
        val changes = LinkedHashMap<String, Field>()
        for (path in values.keys.sorted()) {
            if (base.containsKey(path) && sameValue(base[path], values[path])) continue
            val f = fields[path]
            if (!f.isLive() || !sameValue(f!!.v, values[path])) changes[path] = Field(copyJson(values[path]), at)
        }
        for (path in base.keys.sorted()) if (!values.containsKey(path) && fields[path].isLive()) changes[path] = Field(null, at, gone = true)
        return changes
    }

    /** The live values of a record's fields. */
    fun valuesOf(fields: Map<String, Field>): LinkedHashMap<String, Any?> =
        LinkedHashMap<String, Any?>().also { m -> for (p in fields.keys.sorted()) fields.getValue(p).let { if (it.live) m[p] = copyJson(it.v) } }

    /* -------------------------------------------------------------- places */

    private fun longestRising(places: List<Double>): Set<Int> {
        val n = places.size
        val len = IntArray(n) { 1 }
        val prev = IntArray(n) { -1 }
        for (i in 0 until n) for (j in 0 until i) if (places[j] < places[i] && len[j] + 1 > len[i]) { len[i] = len[j] + 1; prev[i] = j }
        var best = -1
        for (i in 0 until n) if (best < 0 || len[i] > len[best]) best = i
        val keep = HashSet<Int>()
        var i = best
        while (i >= 0) { keep += i; i = prev[i] }
        return keep
    }

    /** Places for an order: packs that kept their relative order keep their place; the others get one between their neighbours. */
    fun assignPlaces(order: List<String>, existing: Map<String, Any?>): LinkedHashMap<String, Double> {
        fun has(id: String) = existing[id].let { it is Double && it.isFinite() }
        val known = order.withIndex().filter { has(it.value) }
        val keepIdx = longestRising(known.map { existing.getValue(it.value) as Double })
        val kept = keepIdx.map { known[it].index }.toSet()
        val out = LinkedHashMap<String, Double>()
        var lo: Double? = null
        for (i in order.indices) {
            val id = order[i]
            if (i in kept) { val p = existing.getValue(id) as Double; out[id] = p; lo = p; continue }
            var hi: Double? = null
            for (j in i + 1 until order.size) if (j in kept) { hi = existing.getValue(order[j]) as Double; break }
            val place = when {
                lo == null && hi == null -> 1.0
                lo == null -> hi!! - 1
                hi == null -> lo + 1
                else -> (lo + hi) / 2
            }
            if ((lo != null && !(place > lo)) || (hi != null && !(place < hi))) {
                return LinkedHashMap<String, Double>().also { m -> order.forEachIndexed { k, x -> m[x] = (k + 1).toDouble() } }
            }
            out[id] = place
            lo = place
        }
        return out
    }

    /** The order of a list from its places: by place, then by id. */
    fun orderFromPlaces(places: Map<String, Double>): List<String> = places.keys.sortedWith { a, b ->
        val d = places.getValue(a) - places.getValue(b)
        if (d != 0.0) (if (d < 0) -1 else 1) else a.compareTo(b)
    }

    /* -------------------------------------------------------------- packs-state */

    private fun Map<*, *>.o(k: String): Map<*, *>? = this[k] as? Map<*, *>

    private fun listsOf(state: Map<*, *>): List<Pair<String, Map<*, *>>> {
        val out = ArrayList<Pair<String, Map<*, *>>>()
        state.o("shared")?.let { out += "shared" to it }
        val apps = state.o("apps") ?: emptyMap<String, Any?>()
        for (app in apps.keys.map { it.toString() }.sorted()) {
            val a = apps[app] as? Map<*, *> ?: continue
            if (a["order"] is List<*> || a["packs"] is Map<*, *>) out += app to a
        }
        return out
    }

    private fun sortedKeys(m: Map<*, *>?) = m?.keys?.map { it.toString() }?.sorted() ?: emptyList()

    /** The list a path belongs to: shared (with the installed packs), or an app. */
    private fun listOfPath(path: String) = splitKey(path).let { if (it[0] == "pack") "shared" else it.getOrNull(1) ?: "" }
    private fun inLists(values: Map<String, Any?>, lists: Collection<String>) = values.filterKeys { listOfPath(it) in lists }
    /** Whether a pack is here, for the lists: installed, or one every app brings itself. */
    private fun isHere(installed: Map<*, *>?, id: String?) = id in BUILT_IN || installed?.containsKey(id) == true
    /** The pack a path is about, or null. */
    private fun packOfPath(path: String) = splitKey(path).let { if (it[0] == "pack") it[1] else if (it[0] == "list") it[2] else null }
    /** The lists this state speaks for. */
    private fun listsHere(state: Map<*, *>): List<String> =
        (if (state["shared"] is Map<*, *>) listOf("shared") else emptyList()) + state.o("apps").let { a -> sortedKeys(a).filter { a!![it] is Map<*, *> } }

    /** packs/state.json as flat values. had(path): the place a pack had, kept where it can be. */
    fun packsValues(state: Map<*, *>, had: (String) -> Any? = { null }): LinkedHashMap<String, Any?> {
        val v = LinkedHashMap<String, Any?>()
        val apps = state.o("apps")
        for (app in sortedKeys(apps)) {
            val a = apps!![app] as? Map<*, *> ?: continue
            (a["follow"] as? Boolean)?.let { v[key("apps", app, "follow")] = it }
        }
        for ((name, l) in listsOf(state)) {
            val raw = l["order"] as? List<*> ?: emptyList<Any?>()
            val order = raw.withIndex().filter { (i, id) -> id is String && raw.indexOf(id) == i }.map { it.value as String }
            val existing = LinkedHashMap<String, Any?>()
            for (id in order) {
                (had(key("list", name, id, "place")) as? Number)?.let { existing[id] = it.toDouble() }
            }
            val places = assignPlaces(order, existing)
            for (id in order) v[key("list", name, id, "place")] = places[id]
            val packs = l.o("packs")
            for (id in sortedKeys(packs)) {
                val e = packs!![id] as? Map<*, *> ?: continue
                (e["on"] as? Boolean)?.let { v[key("list", name, id, "on")] = it }
                (e["asked"] as? Boolean)?.let { v[key("list", name, id, "asked")] = it }
                val parts = e.o("parts")
                for (p in sortedKeys(parts)) if (p != "modules") v[key("list", name, id, "part", p)] = parts!![p]
                val options = e.o("options")
                for (o in sortedKeys(options)) v[key("list", name, id, "option", o)] = options!![o]
            }
        }
        val installed = state.o("installed")
        for (id in sortedKeys(installed)) {
            val rec = installed!![id] as? Map<*, *> ?: continue
            val kept = LinkedHashMap<String, Any?>()
            for (k in PACK_KEYS) if (rec.containsKey(k)) kept[k] = copyJson(rec[k])
            v[key("pack", id)] = kept
        }
        return v
    }

    /**
     * The packs and lists as this device last left them: what the person changed since is told
     * against this. A list not in [lists] (a new device, an app that just came or came back) is
     * fresh: nothing of it is sent until another device was heard; then it joins: what the others
     * have wins, and what no device has is added. An old removal is no device having it.
     */
    class PacksBase(val lists: List<String>, val v: Map<String, Any?>) {
        fun json(): Map<String, Any?> = linkedMapOf("lists" to lists, "v" to v)
        companion object {
            @Suppress("UNCHECKED_CAST")
            fun from(raw: Any?): PacksBase? = (raw as? Map<*, *>)?.let { m -> PacksBase((m["lists"] as? List<*>).orEmpty().filterIsInstance<String>(), m["v"] as? Map<String, Any?> ?: emptyMap()) }
        }
    }
    class PacksDiff(val changes: LinkedHashMap<String, Field>, val base: PacksBase)

    /** This device's changes to packs/state.json since base, all stamped at. join: right after another device was heard, the fresh lists join. */
    fun diffPacksState(fields: Map<String, Field>, state: Map<*, *>, base: PacksBase?, at: String, join: Boolean = false): PacksDiff {
        val here = listsHere(state)
        val known = here.filter { it in base?.lists.orEmpty() }
        val was = inLists(base?.v.orEmpty(), known)
        val values = packsValues(state) { path -> if (listOfPath(path) in known) was[path] else fields[path]?.takeIf { it.live }?.v }
        val changes = diffValues(fields, inLists(values, known), was, at)
        // A pack that is not here any more: its own removal says it all.
        val installed = state["installed"] as? Map<*, *>
        changes.entries.removeAll { (path, f) -> f.gone && path.startsWith("list/") && !isHere(installed, packOfPath(path)) }
        if (!join) return PacksDiff(changes, PacksBase(known, inLists(values, known)))
        // A pack no device has (any more) joins with all this device says about it.
        fun has(path: String) = fields[path].isLive()
        fun newPack(id: String?) = id != null && id !in BUILT_IN && values.containsKey(key("pack", id)) && !has(key("pack", id))
        for (path in values.keys.sorted()) {
            if (listOfPath(path) in known || (has(path) && (!newPack(packOfPath(path)) || sameValue(fields.getValue(path).v, values[path])))) continue
            changes[path] = Field(copyJson(values[path]), at)
        }
        return PacksDiff(changes, PacksBase((listOf("shared") + here).distinct(), values))
    }

    /** base without some packs: the person keeps what other devices removed, so it is all said anew. */
    fun forgetPacks(base: PacksBase, ids: Collection<String>) =
        PacksBase(base.lists, base.v.filterKeys { packOfPath(it) !in ids })

    /** base without some lists: they are fresh again. */
    fun withoutLists(base: PacksBase?, names: Collection<String>) = base?.let { PacksBase(it.lists - names.toSet(), it.v.filterKeys { p -> listOfPath(p) !in names }) }

    /** The pack files the record names: sha256 to the ids of the packs it says are in it. */
    fun filesOf(fields: Map<String, Field>): Map<String, List<String>> = fields.keys.sorted().filter { it.startsWith("pack/") && fields[it].isLive() && fieldOk(PACKS_STATE, "", it, fields[it]) }
        .groupBy({ (fields.getValue(it).v as Map<*, *>)["file"] as String }) { packOfPath(it)!! }

    class Applied(
        val state: LinkedHashMap<String, Any?>, val base: PacksBase, val pending: List<String>, val need: List<String>,
        val removed: List<String>, val held: List<String>, val locked: List<String>,
    )

    private class Word(val what: String, val sub: String?, val f: Field)

    /**
     * The record into packs/state.json (as ui/still-sync.js applyPacksState): what it says is here
     * changes, what it says is gone goes, and what it has no word on stays as it is. [lists]: the
     * lists that take part (base.lists; the others are still fresh); only apps that are here get
     * anything. A pack whose file is not among [files] waits, and until it arrives an older version
     * here stays. [checked]: sha256 to { id, fingerprint, modules } or { refused: true }, what this
     * device found when it checked each file as if dropped; [approved]: id to fingerprint, this
     * device's own module approvals: a pack with modules not approved for its fingerprint is
     * locked, off here. Removals go into the Undo list at [now]; more than HOLD_REMOVALS at once (or
     * every pack) are held until the person answers ([confirm]: the ids they agreed to remove), and
     * what was held before ([heldBefore]) stays held, however few are left of it.
     */
    @Suppress("UNCHECKED_CAST")
    fun applyPacksState(
        fields: Map<String, Field>, state: Map<*, *>, lists: Collection<String>? = null, files: Collection<String> = emptyList(),
        now: Long = System.currentTimeMillis(), confirm: Collection<String> = emptyList(), checked: Map<*, *>? = null,
        approved: Map<*, *> = emptyMap<String, Any?>(), heldBefore: Collection<String> = emptyList(),
    ): Applied {
        val known = lists ?: (listOf("shared") + listsHere(state))
        val have = files.toSet()
        val next = (copyJson(state) as? LinkedHashMap<String, Any?>) ?: LinkedHashMap()
        val paths = fields.keys.sorted().filter { fieldOk(PACKS_STATE, "", it, fields.getValue(it)) && listOfPath(it) in known }.map { splitKey(it) to fields.getValue(it) }
        val goneIds = paths.filter { (p, f) -> p[0] == "pack" && f.gone }.map { it.first[1] }.toSet()
        val mineAll = state.o("installed") ?: emptyMap<String, Any?>()
        val before = sortedKeys(mineAll).filter { isPackId(it) && mineAll[it] is Map<*, *> }

        // Removals: into the Undo list, or held when there are too many at once.
        val goneHere = before.filter { it in goneIds }
        val unconfirmed = goneHere.filter { it !in confirm }
        val held = if (holdRemovals(unconfirmed.size, before.size)) unconfirmed else unconfirmed.filter { it in heldBefore }
        val removed = goneHere.filter { it !in held }

        // Installed packs.
        val pending = ArrayList<String>()
        val need = ArrayList<String>()
        val installed = LinkedHashMap((next["installed"] as? Map<String, Any?>).orEmpty())
        for (id in removed) installed.remove(id)
        for ((p, f) in paths) {
            if (p[0] != "pack" || !f.live) continue
            val id = p[1]
            val v = f.v as Map<*, *>
            val rec = LinkedHashMap<String, Any?>()
            for (k in PACK_KEYS) if (v.containsKey(k)) rec[k] = copyJson(v[k])
            val file = rec["file"] as String
            val check = checked?.get(file) as? Map<*, *>
            if (file !in have) {
                if (check != null && (check["refused"] == true || check["id"] != id)) continue // no pack, or another one: never asked for again
                pending += id
                if (file !in need) need += file
                continue
            }
            if (checked != null && (check == null || check["refused"] == true || check["id"] != id)) continue
            val mine = mineAll[id] as? Map<*, *>
            if (mine != null && mine["file"] == file) for (k in sortedKeys(mine)) if (k !in PACK_KEYS && k !in FORBIDDEN) rec[k] = copyJson(mine[k])
            if (check != null) {
                if (check.containsKey("fingerprint")) rec["fingerprint"] = copyJson(check["fingerprint"])
                rec["modules"] = check["modules"] == true
            }
            installed[id] = rec
        }
        if (next["installed"] is Map<*, *> || installed.isNotEmpty()) next["installed"] = installed

        // Modules not approved here: the pack stays off on this device.
        val locked = installed.keys.sorted().filter { id ->
            val r = installed[id] as? Map<*, *>
            r != null && r["modules"] == true && !(approved.containsKey(id) && r["fingerprint"] is String && approved[id] == r["fingerprint"])
        }

        // Lists: what the record says about each pack in each of them.
        val told = LinkedHashMap<String, LinkedHashMap<String, ArrayList<Word>>>()
        for ((p, f) in paths) {
            if (p[0] != "list") continue
            val words = told.getOrPut(p[1]) { LinkedHashMap() }
            words.getOrPut(p[2]) { ArrayList() } += Word(p[3], p.getOrNull(4), f)
        }
        fun listOut(name: String, here: Map<*, *>): LinkedHashMap<String, Any?> {
            val packs = java.util.TreeMap<String, Any?>()
            val places = LinkedHashMap<String, Double>()
            val herePacks = here.o("packs") ?: emptyMap<String, Any?>()
            val hereOrder = (here["order"] as? List<*>).orEmpty()
            val words = told.getValue(name)
            val stays = ArrayList<String>()
            for (id in (words.keys + herePacks.keys.map { it.toString() } + hereOrder.filterIsInstance<String>()).distinct()) {
                if (id in FORBIDDEN || id in removed) continue
                val say = if (isHere(installed, id) && id !in held) words[id].orEmpty() else emptyList()
                val place = say.firstOrNull { it.what == "place" }?.f
                val about = say.filter { it.what != "place" }
                if (about.any { it.f.live } || (herePacks.containsKey(id) && about.isEmpty() && place?.gone != true)) {
                    // No word on it being on: the list was never told to turn it on (StillPacks, told).
                    val e = linkedMapOf<String, Any?>("parts" to LinkedHashMap<String, Any?>(), "options" to LinkedHashMap<String, Any?>())
                    (herePacks[id] as? Map<*, *>)?.let { e.putAll(copyJson(it) as Map<String, Any?>) }
                    for (w in about) {
                        val o = when (w.what) { "part" -> e["parts"]; "option" -> e["options"]; else -> e } as MutableMap<String, Any?>
                        if (w.f.live) o[w.sub ?: w.what] = copyJson(w.f.v) else o.remove(w.sub ?: w.what)
                    }
                    packs[id] = e
                }
                if (place != null && place.live) places[id] = (place.v as Number).toDouble() else if (place == null && id in hereOrder) stays += id
            }
            val order = ArrayList(orderFromPlaces(places))
            // No word on its place: where it is here.
            for (id in stays.sortedBy { hereOrder.indexOf(it) }) order.add(minOf(hereOrder.indexOf(id), order.size), id)
            return linkedMapOf("order" to order, "packs" to LinkedHashMap(packs))
        }
        if (told.containsKey("shared")) next["shared"] = LinkedHashMap((next["shared"] as? Map<String, Any?>).orEmpty()).also { it.putAll(listOut("shared", state.o("shared") ?: emptyMap<String, Any?>())) }

        // The apps here: Follow shared packs, and an app's own list.
        for (app in sortedKeys(next.o("apps"))) {
            val out = next.o("apps")!![app] as? MutableMap<String, Any?> ?: continue
            val f = if (app in known) fields[key("apps", app, "follow")] else null
            if (f.isLive() && f!!.v is Boolean) out["follow"] = f.v else if (f?.gone == true) out.remove("follow")
            if (!told.containsKey(app)) continue
            val l = listOut(app, LinkedHashMap(out))
            out.remove("order")
            out.remove("packs")
            if ((l["order"] as List<*>).isNotEmpty() || (l["packs"] as Map<*, *>).isNotEmpty()) out.putAll(l)
        }

        // Locked packs are off here, in every list.
        for (l in listOf(next["shared"]) + next.o("apps")?.values.orEmpty()) {
            val packs = (l as? Map<*, *>)?.get("packs") as? Map<String, Any?> ?: continue
            for (id in locked) (packs[id] as? MutableMap<String, Any?>)?.set("on", false)
        }

        // The Undo list, as the engine's own Remove writes it.
        if (removed.isNotEmpty()) {
            val undo = ArrayList<Any?>((next["removed"] as? List<*>) ?: emptyList<Any?>())
            val hereLists = listsOf(state).filter { (name, l) -> name == "shared" || l["order"] is List<*> }
            for (id in removed) {
                val snap = LinkedHashMap<String, Any?>()
                for ((name, l) in hereLists) {
                    val e = (l["packs"] as? Map<*, *>)?.get(id) as? Map<*, *> ?: continue
                    snap[name] = linkedMapOf("index" to maxOf(0, ((l["order"] as? List<*>) ?: emptyList<Any?>()).indexOf(id)), "entry" to copyJson(e))
                }
                val rec = mineAll[id] as Map<*, *>
                val tomb = fields[key("pack", id)]
                val entry = linkedMapOf<String, Any?>("id" to id, "at" to now, "installed" to copyJson(rec), "lists" to snap, "name" to ((rec["name"] as? String) ?: id))
                if (tomb != null && tomb.gone) Stamp.parse(tomb.at)?.let { entry["by"] = it.device }
                undo.removeAll { (it as? Map<*, *>)?.get("id") == id }
                undo += entry
            }
            next["removed"] = undo
        }
        val values = packsValues(next) { path -> fields[path]?.takeIf { it.live }?.v }
        return Applied(next, PacksBase(listsHere(next).filter { it in known }, inLists(values, known)), pending, need, removed, held, locked)
    }

    /* -------------------------------------------------------------- profiles */

    /** An object of synced values as flat values, one level. */
    fun flatValues(obj: Map<String, Any?>): LinkedHashMap<String, Any?> =
        LinkedHashMap<String, Any?>().also { m -> for (k in obj.keys.sorted()) m[seg(k)] = copyJson(obj[k]) }

    /** The object back from a record's fields. */
    fun objectOf(fields: Map<String, Field>): LinkedHashMap<String, Any?> =
        LinkedHashMap<String, Any?>().also { m -> for ((k, v) in valuesOf(fields)) m[unseg(k)] = v }

    /* -------------------------------------------------------------- settings and own
       What a person set in one app, for that app on their other devices (ui/still-sync.js,
       settings and own): settings|<app> holds a field per setting; profile|<app>/own holds
       layout/<form>, arrange/<form>/<option> and gesture/<trigger>. Here one path names either:
       setting/<key>, or the own path as it is. What changed is told against base, the values as
       this device last left them ({ made, values: { path: { v } } }, {} for none), never against
       the record: a value another device's newer app knows and this one does not is no removal
       here. made is the app's own mark on its data (user.made), written once when it is new:
       another mark than base has, and all is fresh; the same mark and values gone, and the person
       reset them. A value the contract does not take any more (an app update) stays here and in
       base, so what the person picks next is a change. */

    /** The record and its path a value of a person's own sits in: type, key, path. */
    fun ownRecord(app: String, path: String) = if (path.startsWith("setting/")) Triple("settings", app, path.substring(8)) else Triple("profile", "$app/$OWN", path)

    /** One app's own fields from the store, by path. */
    fun ownFields(store: SyncStore, app: String): Map<String, Field> = LinkedHashMap<String, Field>().also { out ->
        store.records[SyncStore.recordId("settings", app)]?.fields?.forEach { (p, f) -> out["setting/$p"] = f }
        store.records[SyncStore.recordId("profile", "$app/$OWN")]?.fields?.forEach { (p, f) -> out[p] = f }
    }

    private val ownPlaces = mapOf("setting" to "settings", "layout" to "layout", "arrange" to "arrange", "gesture" to "gestures")
    private fun ownPlace(path: String): List<String> = splitKey(path).let { p -> listOf(ownPlaces.getValue(p[0])) + p.drop(1) }

    /** The value at a path of a person's own ({ settings, layout, arrange, gestures }), or Undefined. */
    fun ownGet(user: Map<*, *>?, path: String): Any? {
        var v: Any? = user
        for (k in ownPlace(path)) { val m = v as? Map<*, *> ?: return Undefined; if (!m.containsKey(k)) return Undefined; v = m[k] }
        return v
    }

    @Suppress("UNCHECKED_CAST")
    private fun ownSet(user: MutableMap<String, Any?>, path: String, value: Any?) {
        val place = ownPlace(path)
        var o = user
        for (k in place.dropLast(1)) {
            if (o[k] !is Map<*, *>) { if (value === Undefined) return; o[k] = LinkedHashMap<String, Any?>() }
            o = o[k] as MutableMap<String, Any?>
        }
        if (value === Undefined) o.remove(place.last()) else o[place.last()] = copyJson(value)
    }

    private fun sameRaw(a: Any?, b: Any?) = if (a === Undefined || b === Undefined) a === b else sameValue(a, b)
    private fun Own.taken(path: String, v: Any?) = if (v === Undefined) Undefined else check(path, v)
    /** What another device sent, with what of a layout stays on this device (an option marked local) as it was here. */
    private fun withHere(own: Own, path: String, raw: Any?, value: Any?): Any? {
        val had = raw as? Map<*, *> ?: return value
        val sent = value as? Map<*, *> ?: return value
        val options = had["options"] as? Map<*, *> ?: return value
        if (!path.startsWith("layout/") || had["layout"] != sent["layout"]) return value
        val taken = (own.taken(path, raw) as? Map<*, *>)?.get("options") as? Map<*, *>
        val stays = options.filterKeys { taken?.containsKey(it) != true }
        return if (stays.isEmpty()) value else LinkedHashMap(sent).also { it["options"] = stays + (sent["options"] as? Map<*, *>).orEmpty() }
    }
    /** Whether a value the contract takes is one a record can hold. */
    private fun travels(path: String, v: Any?) = ownRecord("still", path).let { (type, k, p) -> valueOk(type, k, splitKey(p), v) }
    private fun scope(own: Own) = own.paths.filter { p -> ownRecord("still", p).let { (type, k, path) -> pathOk(type, k, splitKey(path)) } }

    /** What changed, and the values as they are now, to tell the next change against. */
    class OwnDiff(val changes: LinkedHashMap<String, Field>, val base: LinkedHashMap<String, Any?>)

    /**
     * What the person changed in one app since [base], stamped [at]. A path seen for the first
     * time is fresh: [join], right after hearing from another device, adds what the record has no
     * value for; what the others have wins.
     */
    fun diffOwn(fields: Map<String, Field>, user: Map<*, *>?, base: Map<*, *>?, at: String, own: Own, join: Boolean = false): OwnDiff {
        val changes = LinkedHashMap<String, Field>()
        val next = LinkedHashMap<String, Any?>()
        val made = user?.get("made") as? String
        val before = if (base?.get("made") == made) base?.get("values") as? Map<*, *> else null
        for (path in scope(own)) {
            val raw = ownGet(user, path)
            val value = own.taken(path, raw)
            val was = before?.get(path) as? Map<*, *>
            val fresh = was?.get("fresh") == true
            if (raw !== Undefined && (value === Undefined || !travels(path, value))) { // not a value of this contract, or none that can travel: it stays here, and is no removal
                next[path] = linkedMapOf<String, Any?>("v" to copyJson(raw)).also { if (was == null || fresh) it["fresh"] = true }
                continue
            }
            val moved = was != null && !sameRaw(if (was.containsKey("v")) was["v"] else Undefined, raw) && !(fresh && raw === Undefined)
            val f = fields[path]
            val entry = LinkedHashMap<String, Any?>()
            if (raw !== Undefined) entry["v"] = copyJson(raw)
            next[path] = entry
            if (moved) {
                if (raw === Undefined) { if (f.isLive()) changes[path] = Field(null, at, gone = true) } else if (!f.isLive() || !sameValue(f!!.v, value)) changes[path] = Field(copyJson(value), at)
            } else if (was == null || fresh) {
                if (!join) entry["fresh"] = true
                else if (!f.isLive() && value !== Undefined) changes[path] = Field(copyJson(value), at)
            }
        }
        return OwnDiff(changes, linkedMapOf("made" to made, "values" to next))
    }

    class OwnApplied(val user: LinkedHashMap<String, Any?>, val base: LinkedHashMap<String, Any?>)

    /**
     * The record into a person's own. A value this contract does not take leaves what is here, and
     * so does a value here that cannot travel, or one still fresh in [base] (as diffOwn gave it).
     */
    @Suppress("UNCHECKED_CAST")
    fun applyOwn(fields: Map<String, Field>, user: Map<*, *>?, own: Own, base: Map<*, *>? = null): OwnApplied {
        val next = copyJson(user ?: LinkedHashMap<String, Any?>()) as LinkedHashMap<String, Any?>
        val values = LinkedHashMap<String, Any?>()
        for (path in scope(own)) {
            val f = fields[path]
            val was = (base?.get("values") as? Map<*, *>)?.get(path) as? Map<*, *>
            if (was?.get("fresh") == true) { values[path] = copyJson(was); continue }
            val here = own.taken(path, ownGet(next, path))
            if (here !== Undefined && !travels(path, here)) { values[path] = linkedMapOf("v" to copyJson(ownGet(next, path))); continue }
            if (f.isLive()) {
                val value = own.taken(path, f!!.v)
                val raw = ownGet(next, path)
                if (value !== Undefined && !sameRaw(here, value)) ownSet(next, path, withHere(own, path, raw, value))
            } else if (f != null) ownSet(next, path, Undefined)
            val raw = ownGet(next, path)
            values[path] = if (raw === Undefined) LinkedHashMap<String, Any?>() else linkedMapOf("v" to copyJson(raw))
        }
        return OwnApplied(next, linkedMapOf("made" to next["made"] as? String, "values" to values))
    }
}

/* ------------------------------------------------------------------ store
   What a device keeps: every record, and seq, which counts every field taken in, its
   own and others'. A peer asks for "everything after 41". Such a count is a cursor,
   "<count's name>-<seq>": the device gives its count a new random name (id) at every
   start, so a count from before a power cut or a backup put back never passes for this
   one; it reads as 0, and everything is said again. */

object Cursor {
    private val FORM = Regex("^[0-9a-f]{16}-[0-9]{1,15}$")
    /** A cursor as it travels; "" is none yet. */
    fun ok(c: Any?) = c is String && (c == "" || FORM.matches(c))
    private fun n(c: String) = c.substring(17).toLong()
    /** Whether all up to cursor b is known to whoever knows all up to cursor a. */
    fun reaches(a: String, b: String) = b == "" || n(b) == 0L || (a.take(16) == b.take(16) && n(b) <= n(a))
}

class SyncRecord(val type: String, val key: String, var fields: LinkedHashMap<String, Field> = LinkedHashMap())

class SyncStore(var seq: Long = 0, val records: LinkedHashMap<String, SyncRecord> = LinkedHashMap(), val id: String = "0".repeat(16)) {
    fun cursor(at: Long = seq) = "$id-$at"
    /** The seq a cursor stands for in this store: 0 when it names another count. */
    fun seqOf(c: String): Long = if (Cursor.ok(c) && c.startsWith("$id-")) c.substring(17).toLong().let { if (it <= seq) it else 0 } else 0

    class Took(val changed: List<String>, val refused: List<String>)

    /** This device's own changes (as JSON), whatever its clock says (a wrong one is put right by [heal]). An unknown record type, and every field fieldOk refuses, stays out. */
    fun merge(type: String, key: String, fields: Map<String, Any?>): Took {
        if (!recordOk(type, key)) return Took(emptyList(), fields.keys.sorted())
        val ok = LinkedHashMap<String, Any?>()
        val refused = ArrayList<String>()
        for (path in fields.keys.sorted()) if (fieldOk(type, key, path, Field.from(fields[path]))) ok[path] = fields[path] else refused += path
        val rec = records.getOrPut(recordId(type, key)) { SyncRecord(type, key) }
        val m = StillSync.mergeFields(rec.fields, ok)
        for (path in m.changed) m.fields[path] = m.fields.getValue(path).copy(seq = ++seq)
        rec.fields = m.fields
        return Took(m.changed, (refused + m.refused).sorted())
    }

    /** Every field taken in after since, as records to send: [{ type, key, fields }]. */
    fun changesSince(since: Long = 0): List<Map<String, Any?>> {
        val out = ArrayList<Map<String, Any?>>()
        for (id in records.keys.sorted()) {
            val rec = records.getValue(id)
            val fields = LinkedHashMap<String, Any?>()
            for (path in rec.fields.keys.sorted()) rec.fields.getValue(path).let { if (it.seq > since) fields[path] = it.wire() }
            if (fields.isNotEmpty()) out += linkedMapOf("type" to rec.type, "key" to rec.key, "fields" to fields)
        }
        return out
    }

    private fun put(type: String, key: String, path: String, f: Field) {
        records.getOrPut(recordId(type, key)) { SyncRecord(type, key) }.fields[path] = f.copy(seq = ++seq)
    }

    /* -------------------------------------------------------------- who counts
       Every field is signed by the device its stamp names. A device counts when this one is
       connected to it, or when a device that counts is (devices|<device>, with the keys), and
       nobody Disconnected it. So a made-up device counts only through the device that made it up,
       and goes with it (ui/still-sync.js, who counts). */

    /** [keys]: every device that counts, me first; [known]: every id one of them names, Disconnected or not; [gone]: the Disconnected ones. */
    class Counted(val keys: LinkedHashMap<String, PublicKeys>, val known: MutableSet<String>, val gone: Set<String>)

    private fun fieldsOf(type: String, key: String = ""): Map<String, Field> = records[recordId(type, key)]?.fields ?: emptyMap()
    private fun keysOf(f: Field) = (f.v as Map<*, *>).let { PublicKeys(it["x"] as String, it["s"] as String) }

    fun counted(me: SyncMe): Counted {
        val out = Counted(linkedMapOf(me.id to me.keys), linkedSetOf(me.id), fieldsOf(REVOKED).keys.mapTo(HashSet()) { splitKey(it)[1] })
        val todo = ArrayDeque(listOf(me.id))
        while (todo.isNotEmpty()) for ((id, f) in fieldsOf(DEVICES, todo.removeFirst()).toSortedMap()) out.name(id, f, todo)
        return out
    }
    private fun Counted.name(id: String, f: Field, todo: ArrayDeque<String>) {
        known += id
        if (id !in gone && !keys.containsKey(id)) { keys[id] = keysOf(f); todo += id }
    }

    /** Room for what nothing here uses: per device that made it, and for all of them. */
    class Limits(val fields: Int = 10000, val bytes: Long = 3L * 1024 * 1024, val allFields: Int = 30000, val allBytes: Long = 6L * 1024 * 1024)
    private class Count(var fields: Int = 0, var bytes: Long = 0)

    private inner class Room(val me: String, val uses: Uses, val limits: Limits) {
        val by = HashMap<String, Count>()
        val all = Count()
        init { for (r in records.values) for ((path, f) in r.fields) count(r.type, r.key, path, f, 1) }

        fun count(type: String, key: String, path: String, f: Field, n: Int): Count? {
            val dev = Stamp.parse(f.at)!!.device
            if (dev == me || type == REVOKED || uses(type, key, path, f)) return null
            val c = by.getOrPut(dev) { Count() }
            val size = path.length + (if (f.gone) 0 else canonical(f.v).length)
            for (x in listOf(c, all)) { x.fields += n; x.bytes += n * size }
            return c
        }
        /** Counts f where had was. */
        fun take(type: String, key: String, path: String, f: Field, had: Field?): Count? { if (had != null) count(type, key, path, had, -1); return count(type, key, path, f, 1) }
        /** Whether it has room there. */
        fun fits(type: String, key: String, path: String, f: Field, had: Field?): Boolean {
            val c = take(type, key, path, f, had)
            val ok = c == null || (c.fields <= limits.fields && c.bytes <= limits.bytes && all.fields <= limits.allFields && all.bytes <= limits.allBytes)
            count(type, key, path, f, -1)
            if (had != null) count(type, key, path, had, 1)
            return ok
        }
    }

    /** What [take] did. [waiting]: a field came too far ahead of the clock, so ask for it again; [newest]: the newest stamp taken. */
    class Heard(var changed: Int = 0, var refused: Int = 0, var waiting: Boolean = false, var newest: String? = null)

    /**
     * Take records from another device. A field stays out when the device that made it does not
     * count, its signature does not hold, it is not what a record may hold, or there is no room
     * for it. One stamped too far ahead waits. First who is connected to whom, then who is
     * Disconnected, then the rest (ui/still-sync.js, takeRecords).
     */
    fun take(me: SyncMe, sent: List<*>, now: Long, check: SyncCheck, uses: Uses, limits: Limits = Limits()): Heard {
        val out = Heard()
        val room = Room(me.id, uses, limits)
        var who = counted(me)
        var forged = 0
        fun one(type: String, key: String, path: String, raw: Any?): Field? {
            if (forged > MAX_FORGED) { out.refused++; return null }
            val had = fieldsOf(type, key)[path]
            val f = Field.from(raw)
            if (f == null || !fieldOk(type, key, path, f)) { out.refused++; return null }
            if (!StillSync.wins(f, had)) return null
            val by = who.keys[Stamp.parse(f.at)!!.device]
            val ok = by != null && f.sig != null &&
                (type != DEVICES || keysOf(f).let { check.idOf(it.x, it.s) } == path) &&
                (type != REVOKED || splitKey(path)[1] in who.known) &&
                room.fits(type, key, path, f, had) && // before the signature: a flood costs no arithmetic
                check.signed(by.s, fieldMessage(type, key, path, f), f.sig).also { if (!it) forged++ }
            if (!ok) { out.refused++; return null }
            if (Stamp.wall(f.at) > now + MAX_AHEAD_MS) { out.waiting = true; return null }
            room.take(type, key, path, f, had)
            put(type, key, path, f)
            out.changed++
            if (out.newest.let { it == null || f.at > it }) out.newest = f.at
            return f
        }
        class Rec(val type: String, val key: String, val fields: Map<*, *>)
        val list = sent.mapNotNull { r ->
            val m = r as? Map<*, *> ?: return@mapNotNull null
            Rec(m["type"] as? String ?: return@mapNotNull null, m["key"] as? String ?: return@mapNotNull null, m["fields"] as? Map<*, *> ?: return@mapNotNull null).takeIf { recordOk(it.type, it.key) }
        }
        fun each(r: Rec) { for (path in r.fields.keys.map { it.toString() }.sorted()) one(r.type, r.key, path, r.fields[path]) }
        // A connection counts once the device that says so does, so follow them from here.
        val todo = ArrayDeque(who.keys.keys)
        while (todo.isNotEmpty()) {
            val by = todo.removeFirst()
            for (r in list) if (r.type == DEVICES && r.key == by) for (id in r.fields.keys.map { it.toString() }.sorted()) one(DEVICES, by, id, r.fields[id])?.let { who.name(id, it, todo) }
        }
        for (r in list) if (r.type == REVOKED) each(r)
        who = counted(me)
        for (r in list) if (r.type != REVOKED && r.type != DEVICES) each(r)
        return out
    }

    /** A field as this device's own word: a new stamp and signature. */
    private fun again(r: SyncRecord, path: String, f: Field, at: String, sign: (String) -> String) {
        val mine = f.copy(at = at, sig = null)
        put(r.type, r.key, path, mine.copy(sig = sign(fieldMessage(r.type, r.key, path, mine))))
    }

    /**
     * After a Disconnect: what a device that no longer counts made is this device's word now
     * (signed again, with the time it was made, so a newer change elsewhere still wins) where
     * something here uses it, and dropped where nothing does. Every device does this for what it
     * keeps, so all end up with the same values. Returns how many fields were dropped.
     */
    fun settle(me: SyncMe, uses: Uses, sign: (String) -> String): Int {
        val who = counted(me)
        var dropped = 0
        for (id in records.keys.sorted()) {
            val r = records.getValue(id)
            for (path in r.fields.keys.sorted()) {
                val f = r.fields.getValue(path)
                val st = Stamp.parse(f.at)!!
                if (who.keys.containsKey(st.device)) continue
                val keep = if (r.type == REVOKED) splitKey(path)[1] in who.known else r.type != DEVICES && uses(r.type, r.key, path, f)
                if (keep) again(r, path, f, Stamp.format(st.l, st.c, me.id), sign) else { r.fields.remove(path); dropped++ }
            }
            if (r.fields.isEmpty()) records.remove(id)
        }
        return dropped
    }

    /**
     * After this phone's clock was ahead: a clock state, and fields here, more than HEAL_MS ahead
     * of the wall clock would win over every change to come. The clock starts again at now, and
     * those fields are stamped again, now. Only while another device's clock says the same time:
     * alone, a clock that is behind now looks just like one that was ahead before.
     */
    fun heal(me: SyncMe, clock: SyncClock, now: Long, sign: (String) -> String): Int {
        val limit = now + HEAL_MS
        val ahead = ArrayList<Pair<SyncRecord, String>>()
        var newest: String? = null
        for (id in records.keys.sorted()) for (path in records.getValue(id).fields.keys.sorted()) {
            val at = records.getValue(id).fields.getValue(path).at
            if (Stamp.wall(at) > limit) ahead += records.getValue(id) to path else if (newest.let { it == null || at > it }) newest = at
        }
        if (clock.state.l > limit) { clock.reset(); newest?.let { clock.receive(it) } }
        for ((r, path) in ahead) {
            if (r.type == DEVICES && r.key != me.id) r.fields.remove(path) // its own device's word only: it says it again
            else again(r, path, r.fields.getValue(path), clock.stamp(), sign)
        }
        return ahead.size
    }

    companion object { fun recordId(type: String, key: String = "") = "$type|$key" }
}

/** This device, for who counts: its id and its public keys. */
class SyncMe(val id: String, val keys: PublicKeys)

/** Signatures and ids, as [SyncStore.take] asks for them (keys and signatures as they travel, base64url). */
interface SyncCheck {
    fun signed(publicKey: String, message: String, sig: String): Boolean
    fun idOf(x: String, s: String): String?
}

/** Whether something here uses a field: type, key, path, field. */
typealias Uses = (String, String, String, Field) -> Boolean

/** [contracts]: what the contracts of the apps here take; [lists]: the apps with a pack list here; [packs]: the packs this device has or had, with their option keys; [unread]: apps here whose data cannot be read now, so all about them counts. */
fun usesOf(contracts: Map<String, Own> = emptyMap(), lists: Collection<String> = emptyList(), packs: Map<String, Collection<String>> = emptyMap(), unread: Collection<String> = emptyList()): Uses {
    val here = lists.toSet() + unread + "shared"
    return uses@{ type, k, path, f ->
        if (type == "settings" || (type == "profile" && k.substringAfter('/') == OWN)) {
            if (k.substringBefore('/') in unread) return@uses true
            val own = contracts[k.substringBefore('/')] ?: return@uses false
            val p = if (type == "settings") "setting/$path" else path
            return@uses p in own.paths && (f.gone || own.check(p, f.v) !== Undefined)
        }
        if (type != PACKS_STATE) return@uses false
        val p = splitKey(path)
        if (p[0] == "apps") return@uses p[1] in here
        val id = if (p[0] == "pack") p[1] else p[2]
        if (id in BUILT_IN) return@uses p[0] == "list" && p[1] in here && p[3] != "option"
        val options = packs[id] ?: return@uses false
        (p[0] == "pack" || p[1] in here) && (p.getOrNull(3) != "option" || p[4] in options)
    }
}

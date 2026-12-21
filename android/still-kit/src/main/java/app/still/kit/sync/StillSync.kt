// Still sync: the merge core, the Kotlin twin of ui/still-sync.js (plans/HOME-SYNC.md).
// Pure functions, no I/O, no crypto, no Android: the same answers as the JavaScript for
// every case in ui/sync/fixtures (SyncFixturesTest). Values use the pack engine's JSON
// model (app.still.kit.packs.Json): maps, lists, Doubles, Strings, Booleans, null.
//
// A field is one value that changes on its own, with the hybrid logical clock stamp of
// its last change ("<wall 12 hex>-<count 4 hex>-<device 16 hex>"); stamps compare as
// strings and the newest wins per field. A removal is a field too: a tombstone, 30 days.
// Everything a peer sends passes fieldOk (known paths, ids that pass their rules, values
// of the right kind) before it is merged; sig is the origin device's signature over
// fieldMessage (SyncKeys checks it).
package app.still.kit.sync

import app.still.kit.packs.Json
import app.still.kit.packs.copyJson

const val SYNC_PROTOCOL = 1
const val DAY_MS = 24L * 60 * 60 * 1000
const val TOMBSTONE_DAYS = 30
/** A stamp further ahead of this device's own clock is refused. */
const val MAX_AHEAD_MS = 10L * 60 * 1000
const val PACKS_STATE = "packs-state"
private const val COUNT_MAX = 0xffff
private const val BASE_ID = "app.still.base"
const val REVOKED = "revoked"
val RECORD_TYPES = listOf(PACKS_STATE, "settings", "profile", REVOKED)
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
            if (raw["gone"] == true) return Field(null, at, gone = true, sig = sig)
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

/** A clock for one device. now() is the wall clock. */
class SyncClock(val device: String, private val now: () -> Long = System::currentTimeMillis, state: Clock = Clock()) {
    init { require(Stamp.isDeviceId(device)) { "A device id is 16 hex letters" } }
    var state: Clock = state
        private set
    fun stamp(): String { state = Hlc.tick(state, now()); return Stamp.format(state.l, state.c, device) }
    fun receive(stamp: String) { state = Hlc.receive(state, stamp, now()) }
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
private fun safePath(p: String) = p.isNotEmpty() && p.length <= 512 && splitKey(p).none { it in FORBIDDEN || it.isEmpty() }

/* ------------------------------------------------------------------ what a record may hold */

private fun rule(re: Regex, min: Int, max: Int): (Any?) -> Boolean = { s -> s is String && s.length in min..max && re.matches(s) && s !in FORBIDDEN }
/** The pack id rule of the pack engine (3 to 64 letters). */
val isPackId = rule(Regex("^[a-z0-9]+(?:[.-][a-z0-9]+)*$"), 3, 64)
val isAppId = rule(Regex("^still(?:-[a-z0-9]+)*$"), 5, 64)
private val isOptionKey = rule(Regex("^[a-z0-9]+(?:\\.[a-z0-9]+)*$"), 1, 64)
private val isSettingKey = rule(Regex("^[A-Za-z0-9]+(?:[._-][A-Za-z0-9]+)*$"), 1, 64)
private val isEntry = rule(Regex("^[A-Za-z0-9][A-Za-z0-9._:-]*$"), 1, 128)
private val isProfileName = rule(Regex("^[a-z0-9]+(?:-[a-z0-9]+)*$"), 1, 40)
private fun isSha(s: Any?) = s is String && Regex("^[0-9a-f]{64}$").matches(s)
private fun isList(s: String) = s == "shared" || isAppId(s)
private fun finite(v: Any?) = v is Number && v.toDouble().isFinite()
private fun onlyKeys(v: Any?, keys: List<String>) = v is Map<*, *> && v.keys.all { it.toString() in keys }
private const val MAX_VALUE = 16 * 1024

/** Whether a record (type and key) is one this core knows. */
fun recordOk(type: String, key: String): Boolean = when (type) {
    PACKS_STATE, REVOKED -> key == ""
    "settings" -> isAppId(key)
    "profile" -> key.split('/').let { it.size == 2 && isAppId(it[0]) && isProfileName(it[1]) }
    else -> false
}

private fun pathOk(type: String, p: List<String>): Boolean = when (type) {
    PACKS_STATE -> {
        val a = p[0]; val b = p.getOrNull(1); val c = p.getOrNull(2); val d = p.getOrNull(3); val e = p.getOrNull(4)
        when {
            a == "apps" -> p.size == 3 && isAppId(b) && c == "follow"
            a == "pack" -> p.size == 2 && isPackId(b)
            a == "user" && b == "arrange" -> p.size == 4 && c in listOf("desktop", "phone") && isSettingKey(d)
            a == "user" && b == "gesture" -> p.size == 3 && isSettingKey(c)
            a == "user" -> p.size == 3 && ((b == "setting" && isSettingKey(c)) || (b == "layout" && c in listOf("desktop", "phone")))
            a != "list" || b == null || !isList(b) || !isPackId(c) -> false
            p.size == 4 -> d in listOf("place", "on", "asked")
            else -> p.size == 5 && ((d == "part" && e in SYNCED_PARTS) || (d == "option" && isOptionKey(e)))
        }
    }
    "settings" -> p.size == 1 && isSettingKey(p[0])
    "profile" -> p.size in 1..4 && p.all { isEntry(it) }
    REVOKED -> p.size == 2 && p[0] == "device" && Stamp.isDeviceId(p[1])
    else -> false
}

/** A list value: up to 24 short names. */
private fun isNames(v: Any?): Boolean = v is List<*> && v.size <= 24 && v.all { it is String && it.isNotEmpty() && it.length <= 64 }

private fun valueOk(type: String, p: List<String>, v: Any?): Boolean {
    if (canonical(v).length > MAX_VALUE) return false
    if (type == PACKS_STATE) {
        val what = if (p[0] == "list") p[3] else if (p[0] == "apps") "follow" else p[0]
        return when (what) {
            "follow", "on", "asked", "part" -> v is Boolean
            "place" -> finite(v)
            "option" -> isNames(v) || v == null || v is Boolean || finite(v) || (v is String && v.length <= 200)
            "pack" -> onlyKeys(v, PACK_KEYS) && (v as Map<*, *>).let { m ->
                isSha(m["file"]) && (!m.containsKey("source") || (m["source"] as? String)?.let { it.length <= 20 } == true) && (!m.containsKey("added") || finite(m["added"]))
            }
            "user" -> when (p[1]) {
                "layout" -> v is Map<*, *>
                "gesture" -> v is String && v.isNotEmpty() && v.length <= 64
                "arrange" -> isNames(v) || v is Boolean || finite(v) || (v is String && v.length <= 200)
                else -> true
            }
            else -> false
        }
    }
    if (type == REVOKED) return onlyKeys(v, listOf("name")) && (v as Map<*, *>).let { !it.containsKey("name") || (it["name"] as? String)?.let { n -> n.length <= 80 } == true }
    return true
}

/** Whether a field may be in this record: a known path, the right kind of value, a valid stamp. A revocation is never removed. */
fun fieldOk(type: String, key: String, path: String, f: Field?): Boolean {
    if (f == null || !recordOk(type, key) || !safePath(path)) return false
    val p = splitKey(path)
    if (!pathOk(type, p)) return false
    if (f.gone) return type != REVOKED
    return valueOk(type, p, f.v)
}

/** What a field's signature covers: the record, the path, the stamp and the value (or the removal). */
fun fieldMessage(type: String, key: String, path: String, f: Field) = "still-field/$SYNC_PROTOCOL\n$type\n$key\n$path\n${f.at}\n${body(f)}"

fun holdRemovals(count: Int, installed: Int) = count > HOLD_REMOVALS || (count > 1 && count >= installed)

object StillSync {
    /** Whether field b wins over field a: the newer stamp; on an equal stamp (never in practice), the larger value. */
    fun wins(b: Field, a: Field?): Boolean {
        if (a == null) return true
        if (b.at != a.at) return b.at > a.at
        return body(b) > body(a)
    }

    class Merged(val fields: LinkedHashMap<String, Field>, val changed: List<String>, val refused: List<String>)

    /**
     * Merge another device's fields (as JSON, the way they arrive) into this one's. Per field,
     * the newest stamp wins; fields stamped after notAfter (wall ms) are refused, and so are broken ones.
     */
    fun mergeFields(local: Map<String, Field>, remote: Map<String, Any?>, notAfter: Long = System.currentTimeMillis() + MAX_AHEAD_MS): Merged {
        val fields = LinkedHashMap(local)
        val changed = ArrayList<String>()
        val refused = ArrayList<String>()
        for (path in remote.keys.sorted()) {
            val r = Field.from(remote[path])
            if (r == null || !safePath(path) || Stamp.wall(r.at) > notAfter) { refused += path; continue }
            if (wins(r, local[path])) { fields[path] = r.copy(seq = 0); changed += path }
        }
        return Merged(fields, changed, refused)
    }

    /** Drop tombstones older than the window, so removals are forgotten only once every device had time to hear them. */
    fun prune(fields: Map<String, Field>, now: Long, days: Int = TOMBSTONE_DAYS): LinkedHashMap<String, Field> {
        val before = now - days * DAY_MS
        val out = LinkedHashMap<String, Field>()
        for (path in fields.keys.sorted()) {
            val f = fields.getValue(path)
            if (f.gone && Stamp.wall(f.at) < before) continue
            out[path] = f
        }
        return out
    }

    /** Back after longer than the window: keep only what changed since the last sync. */
    fun rejoin(fields: Map<String, Field>, lastSynced: Long): LinkedHashMap<String, Field> {
        val out = LinkedHashMap<String, Field>()
        for (path in fields.keys.sorted()) if (Stamp.wall(fields.getValue(path).at) > lastSynced) out[path] = fields.getValue(path)
        return out
    }

    /**
     * What changed: flat values against the record. New or different values get stamp at;
     * live fields no longer there become tombstones unless keep(path). join: only values the
     * record has never seen are added (a device syncing for the first time).
     */
    fun diffValues(fields: Map<String, Field>, values: Map<String, Any?>, at: String, keep: (String) -> Boolean = { false }, join: Boolean = false): LinkedHashMap<String, Field> {
        val changes = LinkedHashMap<String, Field>()
        for (path in values.keys.sorted()) {
            val f = fields[path]
            val change = if (join) !fields.containsKey(path) else !f.isLive() || !sameValue(f!!.v, values[path])
            if (change) changes[path] = Field(copyJson(values[path]), at)
        }
        if (join) return changes
        for (path in fields.keys.sorted()) {
            if (fields[path].isLive() && !values.containsKey(path) && !keep(path)) changes[path] = Field(null, at, gone = true)
        }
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

    /** packs/state.json as flat values; places keep what the record already has where they can. local: setting keys that stay here. */
    fun packsValues(state: Map<*, *>, fields: Map<String, Field>, local: Collection<String> = emptyList()): LinkedHashMap<String, Any?> {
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
                val f = fields[key("list", name, id, "place")]
                if (f.isLive() && f!!.v is Double) existing[id] = f.v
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
        val user = state.o("user")
        val settings = user?.o("settings")
        for (k in sortedKeys(settings)) if (k !in local) v[key("user", "setting", k)] = settings!![k]
        val layout = user?.o("layout")
        for (form in sortedKeys(layout)) v[key("user", "layout", form)] = layout!![form]
        val arrange = user?.o("arrange")
        for (form in sortedKeys(arrange)) { val a = arrange!![form] as? Map<*, *>; for (k in sortedKeys(a)) v[key("user", "arrange", form, k)] = a!![k] }
        val gestures = user?.o("gestures")
        for (t in sortedKeys(gestures)) v[key("user", "gesture", t)] = gestures!![t]
        return v
    }

    /** The pack a path is about, or null: pack/<id> and list/<list>/<id>/... */
    fun packOfPath(path: String): String? {
        val p = splitKey(path)
        if (p[0] == "pack" && p.size == 2) return p[1]
        if (p[0] == "list" && p.size >= 4) return p[2]
        return null
    }
    private fun isOnPath(path: String) = splitKey(path).let { it[0] == "list" && it.size == 4 && it[3] == "on" }
    private fun settingOf(path: String) = splitKey(path).let { if (it[0] == "user" && it.size == 3 && it[1] == "setting") it[2] else null }

    /**
     * This device's changes to packs/state.json, stamped at. Left alone, neither sent nor turned
     * into removals: pending (waiting for their file), held (removals waiting for the person), the
     * on of locked packs (modules not approved here), local setting keys.
     */
    fun diffPacksState(
        fields: Map<String, Field>, state: Map<*, *>, at: String, pending: Collection<String> = emptyList(), join: Boolean = false,
        held: Collection<String> = emptyList(), locked: Collection<String> = emptyList(), local: Collection<String> = emptyList(),
    ): LinkedHashMap<String, Field> {
        val wait = (pending + held).toSet()
        val lock = locked.toSet()
        fun leave(path: String) = packOfPath(path) in wait || (packOfPath(path) in lock && isOnPath(path)) || settingOf(path)?.let { it in local } == true
        val values = packsValues(state, fields, local)
        values.keys.toList().forEach { if (leave(it)) values.remove(it) }
        return diffValues(fields, values, at, keep = ::leave, join = join)
    }

    class Applied(
        val state: LinkedHashMap<String, Any?>, val pending: List<String>, val need: List<String>,
        val removed: List<String> = emptyList(), val held: List<String> = emptyList(), val locked: List<String> = emptyList(),
    )

    private class ListAcc { val places = LinkedHashMap<String, Double>(); val packs = LinkedHashMap<String, LinkedHashMap<String, Any?>>() }

    /**
     * packs/state.json from the record (as ui/still-sync.js applyPacksState). A section the record
     * knows nothing of stays as this device has it, unless whole. A pack whose file is not among
     * files waits. checked: sha256 to { id, fingerprint, modules } or { refused: true }, what this
     * device found when it checked each file as if dropped; approved: id to fingerprint, this
     * device's own module approvals: a pack with modules not approved for its fingerprint is
     * locked, off here. Removals go into the Undo list at now; more than HOLD_REMOVALS at once (or
     * every pack) are held until the person answers (confirm: the ids they agreed to remove).
     */
    fun applyPacksState(
        fields: Map<String, Field>, state: Map<*, *>, files: Collection<String> = emptyList(), whole: Boolean = false,
        now: Long = System.currentTimeMillis(), confirm: Collection<String> = emptyList(), checked: Map<*, *>? = null,
        approved: Map<*, *> = emptyMap<String, Any?>(), local: Collection<String> = emptyList(),
    ): Applied {
        val have = files.toSet()
        @Suppress("UNCHECKED_CAST")
        val next = (copyJson(state) as? LinkedHashMap<String, Any?>) ?: LinkedHashMap()
        val paths = fields.keys.sorted().filter { fieldOk(PACKS_STATE, "", it, fields.getValue(it)) }.map { Triple(it, splitKey(it), fields.getValue(it)) }
        val goneIds = paths.filter { (_, p, f) -> p[0] == "pack" && f.gone }.map { it.second[1] }.toSet()
        val mineAll = state["installed"] as? Map<*, *> ?: emptyMap<String, Any?>()
        val before = sortedKeys(mineAll).filter { isPackId(it) && mineAll[it] is Map<*, *> }

        val pending = ArrayList<String>()
        val need = ArrayList<String>()
        val touched = whole || paths.any { it.second[0] == "pack" }
        if (touched) {
            val installed = LinkedHashMap<String, Any?>()
            for ((_, p, f) in paths) {
                if (p[0] != "pack" || !f.live) continue
                val id = p[1]
                val v = f.v as Map<*, *>
                val rec = LinkedHashMap<String, Any?>()
                for (k in PACK_KEYS) if (v.containsKey(k)) rec[k] = copyJson(v[k])
                val file = rec["file"] as String
                val check = checked?.get(file) as? Map<*, *>
                if (file !in have) {
                    if (check?.get("refused") == true) continue
                    pending += id
                    if (file !in need) need += file
                    continue
                }
                if (checked != null && (check == null || check["refused"] == true || check["id"] != id)) continue
                val mine = mineAll[id] as? Map<*, *>
                if (mine != null && jsGet(mine, "file") == jsGet(rec, "file")) for (k in sortedKeys(mine)) if (k !in PACK_KEYS && k !in FORBIDDEN) rec[k] = copyJson(mine[k])
                if (check != null) {
                    if (check.containsKey("fingerprint")) rec["fingerprint"] = copyJson(check["fingerprint"])
                    rec["modules"] = check["modules"] == true
                }
                installed[id] = rec
            }
            next["installed"] = installed
        }

        // Removals: into the Undo list, or held when there are too many at once.
        @Suppress("UNCHECKED_CAST")
        val nextInstalled = next["installed"] as? MutableMap<String, Any?>
        val goneHere = if (touched) before.filter { nextInstalled?.containsKey(it) != true && it !in pending } else emptyList()
        val unconfirmed = goneHere.filter { it !in confirm }
        val held = if (holdRemovals(unconfirmed.size, before.size)) unconfirmed else emptyList()
        val removed = goneHere.filter { it !in held }
        for (id in held) nextInstalled!![id] = copyJson(mineAll[id])

        // Modules not approved here: the pack stays off on this device.
        val inst = next["installed"] as? Map<*, *> ?: emptyMap<String, Any?>()
        val locked = sortedKeys(inst).filter { id ->
            val r = inst[id] as? Map<*, *>
            r != null && r["modules"] == true && !(approved.containsKey(id) && r["fingerprint"] is String && approved[id] == r["fingerprint"])
        }

        val lists = LinkedHashMap<String, ListAcc>()
        for ((_, p, f) in paths) {
            if (p[0] != "list") continue
            val name = p[1]; val id = p[2]; val what = p[3]; val sub = p.getOrNull(4)
            val l = lists.getOrPut(name) { ListAcc() }
            if (!f.live || id in goneIds) continue
            if (what == "place") { l.places[id] = (f.v as Number).toDouble(); continue }
            val e = l.packs.getOrPut(id) { linkedMapOf("parts" to LinkedHashMap<String, Any?>(), "options" to LinkedHashMap<String, Any?>()) }
            @Suppress("UNCHECKED_CAST")
            when {
                what == "on" || what == "asked" -> e[what] = f.v
                what == "part" && sub != null -> (e["parts"] as MutableMap<String, Any?>)[sub] = f.v
                what == "option" && sub != null -> (e["options"] as MutableMap<String, Any?>)[sub] = copyJson(f.v)
            }
        }
        val localApps = state["apps"] as? Map<*, *>
        fun localList(name: String): Map<*, *>? = (if (name == "shared") state["shared"] else localApps?.get(name)) as? Map<*, *>
        fun listOut(name: String, l: ListAcc): LinkedHashMap<String, Any?> {
            val here = localList(name)
            val herePacks = here?.get("packs") as? Map<*, *> ?: emptyMap<String, Any?>()
            val packs = LinkedHashMap<String, Any?>()
            for (id in l.packs.keys.sorted()) {
                val e = l.packs.getValue(id)
                @Suppress("UNCHECKED_CAST")
                val parts = LinkedHashMap(e["parts"] as Map<String, Any?>)
                val le = herePacks[id] as? Map<*, *>
                val leParts = le?.get("parts") as? Map<*, *>
                if (leParts != null && leParts.containsKey("modules")) parts["modules"] = copyJson(leParts["modules"])
                packs[id] = linkedMapOf<String, Any?>("on" to ((e["on"] as? Boolean) ?: (id != BASE_ID)), "parts" to parts, "options" to e["options"]).also { o ->
                    (e["asked"] as? Boolean)?.let { o["asked"] = it }
                }
            }
            val order = ArrayList(orderFromPlaces(l.places))
            // A held removal keeps its place and entry as they are here.
            val hereOrder = here?.get("order") as? List<*> ?: emptyList<Any?>()
            val keep = held.filter { hereOrder.contains(it) || herePacks.containsKey(it) }
                .sortedBy { hereOrder.indexOf(it).let { i -> if (i < 0) Long.MAX_VALUE else i.toLong() } }
            for (id in keep) {
                val at = hereOrder.indexOf(id)
                if (id !in order) order.add(if (at < 0) order.size else minOf(at, order.size), id)
                if (herePacks.containsKey(id)) packs[id] = copyJson(herePacks[id])
            }
            return linkedMapOf("order" to order, "packs" to packs)
        }
        if (whole && !lists.containsKey("shared")) lists["shared"] = ListAcc()
        lists["shared"]?.let { next["shared"] = listOut("shared", it) }

        val follows = LinkedHashMap<String, Field>()
        for ((_, p, f) in paths) if (p[0] == "apps") follows[p[1]] = f
        val appNames = (follows.keys + lists.keys.filter { it != "shared" }).toSortedSet()
        if (whole) next["apps"] = LinkedHashMap<String, Any?>()
        if (appNames.isNotEmpty()) {
            @Suppress("UNCHECKED_CAST")
            val apps = (next["apps"] as? MutableMap<String, Any?>) ?: LinkedHashMap<String, Any?>().also { next["apps"] = it }
            for (app in appNames) {
                val out = LinkedHashMap<String, Any?>()
                val f = follows[app]
                val mine = localApps?.get(app) as? Map<*, *>
                if (f.isLive()) out["follow"] = f!!.v
                else if (f == null && !whole && mine != null && mine.containsKey("follow")) out["follow"] = mine["follow"]
                val l = lists[app]
                val lo = l?.let { listOut(app, it) }
                if (lo != null && ((lo["order"] as List<*>).isNotEmpty() || (lo["packs"] as Map<*, *>).isNotEmpty())) out.putAll(lo)
                else if (l == null && !whole && mine != null) for (k in listOf("order", "packs")) if (mine.containsKey(k)) out[k] = copyJson(mine[k])
                apps[app] = out
            }
        }

        // Locked packs are off here, in every list.
        val allLists = listOf(next["shared"]) + ((next["apps"] as? Map<*, *>)?.values ?: emptyList())
        for (l in allLists) {
            @Suppress("UNCHECKED_CAST")
            val packs = (l as? Map<*, *>)?.get("packs") as? Map<String, Any?> ?: continue
            for (id in locked) {
                @Suppress("UNCHECKED_CAST")
                (packs[id] as? MutableMap<String, Any?>)?.set("on", false)
            }
        }

        val userPaths = paths.filter { (_, p, _) -> p[0] == "user" }
        if (userPaths.isNotEmpty() || whole) {
            @Suppress("UNCHECKED_CAST")
            val user = (next["user"] as? MutableMap<String, Any?>) ?: LinkedHashMap()
            val settings = LinkedHashMap<String, Any?>()
            val layout = LinkedHashMap<String, Any?>()
            val arrange = LinkedHashMap<String, Any?>()
            val gestures = LinkedHashMap<String, Any?>()
            var hasSettings = false
            var hasLayout = false
            var hasArrange = false
            var hasGestures = false
            for ((_, p, f) in userPaths) {
                if (p[1] == "setting") { if (p[2] in local) continue; hasSettings = true; if (f.live) settings[p[2]] = copyJson(f.v) }
                if (p[1] == "layout") { hasLayout = true; if (f.live) layout[p[2]] = copyJson(f.v) }
                @Suppress("UNCHECKED_CAST")
                if (p[1] == "arrange") { hasArrange = true; if (f.live) (arrange.getOrPut(p[2]) { LinkedHashMap<String, Any?>() } as MutableMap<String, Any?>)[p[3]] = copyJson(f.v) }
                if (p[1] == "gesture") { hasGestures = true; if (f.live) gestures[p[2]] = f.v }
            }
            val hereSettings = (state["user"] as? Map<*, *>)?.get("settings") as? Map<*, *>
            for (k in local) if (hereSettings?.containsKey(k) == true) settings[k] = copyJson(hereSettings[k])
            if (hasSettings || whole) user["settings"] = settings
            if (hasLayout || whole) user["layout"] = layout
            if (hasArrange || (whole && user["arrange"] is Map<*, *>)) user["arrange"] = arrange
            if (hasGestures || (whole && user["gestures"] is Map<*, *>)) user["gestures"] = gestures
            next["user"] = user
        }

        // The Undo list, as the engine's own Remove writes it.
        if (removed.isNotEmpty()) {
            val undo = ArrayList<Any?>((next["removed"] as? List<*>) ?: emptyList<Any?>())
            val hereLists = listsOf(state).filter { (name, l) -> name == "shared" || l["order"] is List<*> }
            for (id in removed) {
                val snap = LinkedHashMap<String, Any?>()
                for ((name, l) in hereLists) {
                    val e = (l["packs"] as? Map<*, *>)?.get(id) as? Map<*, *>
                    val entry = e?.let { copyJson(it) } ?: linkedMapOf<String, Any?>("on" to true, "parts" to LinkedHashMap<String, Any?>(), "options" to LinkedHashMap<String, Any?>())
                    snap[name] = linkedMapOf("index" to maxOf(0, ((l["order"] as? List<*>) ?: emptyList<Any?>()).indexOf(id)), "entry" to entry)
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
        return Applied(next, pending, need, removed, held, locked)
    }

    /** o[k] as JavaScript reads it: absent differs from null. */
    private object Absent
    private fun jsGet(m: Map<*, *>, k: String): Any? = if (m.containsKey(k)) m[k] else Absent

    /* -------------------------------------------------------------- settings and profiles */

    /** An object of synced values as flat values, one level. */
    fun flatValues(obj: Map<String, Any?>): LinkedHashMap<String, Any?> =
        LinkedHashMap<String, Any?>().also { m -> for (k in obj.keys.sorted()) m[seg(k)] = copyJson(obj[k]) }

    /** The object back from a record's fields. */
    fun objectOf(fields: Map<String, Field>): LinkedHashMap<String, Any?> =
        LinkedHashMap<String, Any?>().also { m -> for ((k, v) in valuesOf(fields)) m[unseg(k)] = v }

    /** Setting keys a contract keeps on the device: { settings: [{ key, local: true }] }. */
    fun localSettings(contract: Map<*, *>): List<String> =
        ((contract["settings"] as? List<*>) ?: emptyList<Any?>()).mapNotNull { s -> (s as? Map<*, *>)?.takeIf { it["local"] == true }?.get("key") as? String }.sorted()

    /** The settings that sync, as flat values: the contract's keys, without the local ones (volume, window size). */
    fun syncedSettings(contract: Map<*, *>, values: Map<String, Any?>): LinkedHashMap<String, Any?> {
        val keys = ((contract["settings"] as? List<*>) ?: emptyList<Any?>()).mapNotNull { s -> (s as? Map<*, *>)?.takeIf { it["local"] != true }?.get("key") as? String }.toSet()
        return flatValues(values.filter { (k, v) -> k in keys && isSettingKey(k) && v !== app.still.kit.packs.Undefined })
    }
}

/* ------------------------------------------------------------------ store
   What a device keeps: every record, and seq, which counts every field taken in, its
   own and others'. A peer asks for "everything after 41". */

class SyncRecord(val type: String, val key: String, var fields: LinkedHashMap<String, Field> = LinkedHashMap())

class SyncStore(var seq: Long = 0, val records: LinkedHashMap<String, SyncRecord> = LinkedHashMap()) {
    class Took(val changed: List<String>, val refused: List<String>)

    /** Take fields in (a local change or a peer's, as JSON). An unknown record type, and every field fieldOk refuses, stays out. */
    fun merge(type: String, key: String, fields: Map<String, Any?>, notAfter: Long = System.currentTimeMillis() + MAX_AHEAD_MS): Took {
        if (!recordOk(type, key)) return Took(emptyList(), fields.keys.sorted())
        val ok = LinkedHashMap<String, Any?>()
        val refused = ArrayList<String>()
        for (path in fields.keys.sorted()) if (fieldOk(type, key, path, Field.from(fields[path]))) ok[path] = fields[path] else refused += path
        val rec = records.getOrPut(recordId(type, key)) { SyncRecord(type, key) }
        val m = StillSync.mergeFields(rec.fields, ok, notAfter)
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

    fun prune(now: Long, days: Int = TOMBSTONE_DAYS) { for (rec in records.values) rec.fields = StillSync.prune(rec.fields, now, days) }

    companion object { fun recordId(type: String, key: String = "") = "$type|$key" }
}

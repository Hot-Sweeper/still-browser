// Still sync on a phone (plans/HOME-SYNC.md, Phones): the asker. A phone never listens; it
// asks the person's computers (their one still-sync service each, behind `tailscale serve`)
// when the app opens, after a change, and from a cheap periodic job while Home is on.
//
// Each Still app on a phone is its own device ("Still Music on Pixel"): its own keys in its
// private sync folder (sealed with a Keystore key on Android), its own records, connected once.
// peers.json and store.json name the device they belong to: beside other keys (the app's data
// moved to a new phone) they count for nothing, and the phone says it is not connected.
// It keeps the app's packs folder (files/packs: state.json and files/<fingerprint>.stillpack,
// FolderPackStore) in step the way ui/sync/folder.mjs keeps a computer's: the records name a
// pack's file by the sha256 of the .stillpack, the app keeps it by fingerprint.
//
// Plain JVM and coroutines: the kit's JVM tests drive it against the real Node service.
//
//   val sync = PhoneSync(PhoneSyncConfig(dir, packs, "still-music", "Still Music on Pixel"), box = KeystoreBox())
//   sync.connect("ares")            // status.connect: asking, then code "482 913"
//   sync.confirmConnect()           // both press Connect: done, Home on
//   sync.syncNow()                  // records both ways, then pack files by sha256
//   sync.disconnect(id, undoMs)     // kept on disk, done when the Undo window ends, and
//                                   // sent until the computer confirmed it, Home off too
package app.still.kit.sync

import app.still.kit.packs.Json
import app.still.kit.packs.PackZip
import app.still.kit.packs.StillPacks
import app.still.kit.packs.copyJson
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.io.File

/** A connected device as the Devices group shows it. lastSync: ms, or null before the first. error: not reached last time. */
data class SyncDevice(val id: String, val name: String, val kind: String, val lastSync: Long?, val error: String? = null)

/**
 * Connect, as the phone asks: phase finding (looking for the name), code (both screens show
 * it), waiting (pressed Connect here, the other side not yet), done, failed (reason: the
 * service's words, plus not-found for a name that does not answer). [name] is what the other
 * device calls itself; [host] its whole address ("ares.tail1234.ts.net"), shown beside it.
 * [others]: with reason disconnected, the devices that need Connect again too when this phone
 * comes back with new keys.
 */
data class ConnectState(val phase: String, val code: String? = null, val name: String? = null, val kind: String? = null, val reason: String? = null,
    val host: String? = null, val others: List<String> = emptyList())

/** Removals held for the person: "3 packs were removed on Space Station. Remove them here too?" */
data class HeldRemovals(val ids: List<String>, val names: List<String>, val by: String?)

data class PhoneSyncStatus(
    val device: String = "",
    val home: Boolean = false,
    val devices: List<SyncDevice> = emptyList(),
    val connect: ConnectState? = null,
    val held: HeldRemovals? = null,
    /** Disconnects whose window ended but that the other device has not confirmed yet (a quiet line). */
    val disconnecting: List<Pair<String, String>> = emptyList(),
    /** Packs with modules that arrived from another device and stay off until approved here. */
    val locked: List<String> = emptyList(),
    val syncing: Boolean = false,
    val lastSync: Long? = null,
    /** This phone was Disconnected on another device: Connect makes it new keys. */
    val disconnected: Boolean = false,
    /** The periodic job has work: Home on, or a Disconnect the other device has not confirmed. */
    val job: Boolean = false,
    /** Not connected: the devices of before belong to other keys (the app's data moved to this phone). */
    val moved: Boolean = false,
    /** Devices that need Connect again because this phone got new keys, by name. */
    val again: List<String> = emptyList(),
)

/** What a pack file is, checked exactly as a dropped file: its id, fingerprint, modules and name, or refused. */
class PackCheck(val id: String? = null, val fingerprint: String? = null, val modules: Boolean = false, val name: String? = null) {
    /** The fingerprint names a file on this phone: only 64 hex letters, never a path. */
    val ok get() = id != null && fingerprint != null && SHA.matches(fingerprint)
    internal companion object { val SHA = Regex("^[0-9a-f]{64}$") }
}

/** The synced settings of the app (a `settings` record): its contract and its values now. */
interface SyncedSettings {
    val contract: Map<String, Any?>
    fun values(): Map<String, Any?>
    /** Values another device changed; only the contract's keys that are not local come. */
    fun apply(values: Map<String, Any?>)
}

/**
 * [dir]: the app's files/sync. [packs]: its files/packs (null: no packs). [name]: how the other
 * devices list it ("Still Music on Pixel"). [contract]: the app's contract; only settings it names
 * and does not mark `local: true` sync, so without one (or with a key it does not know) the
 * setting stays here. [localSettings]: more setting keys that stay here.
 */
data class PhoneSyncConfig(
    val dir: File,
    val packs: File?,
    val app: String,
    val name: String,
    val kind: String = "phone",
    val localSettings: List<String> = emptyList(),
    val contract: Map<String, Any?>? = null,
) {
    /** The setting keys that sync: those the contract names and does not mark local. */
    val syncedSettings: Set<String> get() = (contract?.get("settings") as? List<*>).orEmpty()
        .mapNotNull { s -> (s as? Map<*, *>)?.takeIf { it["local"] != true }?.get("key") as? String }.toSet() - localSettings.toSet()
}

/** Throws [KeysLater] when the device's keys are there but cannot be opened now: nothing was changed, make it again later. */
class PhoneSync(
    config: PhoneSyncConfig,
    private val box: SecretBox,
    private val transport: SyncTransport = UrlTransport(),
    private val now: () -> Long = System::currentTimeMillis,
    /**
     * This phone's own module approvals (pack id to fingerprint). Sync only reads what the app
     * says. null: nobody can say (the periodic job, without the app): what the app said last
     * holds, and a pack that is on here stays on.
     */
    private var approvals: (() -> Map<String, String>)? = { emptyMap() },
    /** The validator every app runs on a dropped file. */
    private val checkPack: (ByteArray) -> PackCheck = defaultCheck(config.app),
    /** The phone's tailnet suffix ("tail1234.ts.net"), so a machine name is enough. */
    private val tailnet: () -> String? = { null },
    /** The packs folder changed under the app: it reads it again (StillPacks.reload). */
    var onPacks: () -> Unit = {},
    private var settings: SyncedSettings? = null,
    /** Where steps on the packs folder run: the app's main thread, where its engine writes too. */
    private val folderContext: CoroutineDispatcher = Dispatchers.IO,
    private val io: CoroutineDispatcher = Dispatchers.IO,
    /** Plain http hosts a test allows (127.0.0.1, the emulator's 10.0.2.2). A release build has none ([debugHosts]). */
    private val testHosts: Set<String> = emptySet(),
) {
    companion object {
        const val PAIR_MS = 2 * 60 * 1000L
        const val UNDO_MAX_MS = 30 * 1000L
        val RETRY_MS = longArrayOf(1000, 2000, 5000, 15000, 60000)
        /** Waits between tries to tell a computer it was Disconnected; the last one repeats. */
        val LEAVE_RETRY_MS = longArrayOf(1000, 2000, 5000, 15000, 60000, 5 * 60_000L, 30 * 60_000L, 6 * 3600_000L)
        /** After this long it is only told when the person connects it again. */
        const val LEAVE_DAYS = 30
        private val SHA = PackCheck.SHA

        fun defaultCheck(app: String): (ByteArray) -> PackCheck = { bytes ->
            try {
                val r = StillPacks(app).add(bytes, "sync")
                if (r.ok) PackCheck(r.id, r.fingerprint, r.modules, r.name) else PackCheck()
            } catch (_: Exception) { PackCheck() }
        }
    }

    /** The app's own words; a process the job started takes them from the app when it comes ([appSays]). */
    var config: PhoneSyncConfig = config
        private set

    private val files = object {
        val device = File(config.dir, "device.sealed")
        val peers = File(config.dir, "peers.json")
        val store = File(config.dir, "store.json")
        val pending = File(config.dir, "pending.json")
        val leaving = File(config.dir, "leaving.json")
        val former = File(config.dir, "former.sealed")
        val settings = File(config.dir, "settings.json")
    }

    private val scope = CoroutineScope(SupervisorJob() + io)
    private val lock = Mutex()
    private val _status = MutableStateFlow(PhoneSyncStatus())
    val status: StateFlow<PhoneSyncStatus> = _status

    private lateinit var me: DeviceKeys
    private val peers = LinkedHashMap<String, MutableMap<String, Any?>>() // id -> { name, kind, x, s, url, theirs, mine, lastSync, paired }
    private var store = SyncStore()
    private val keys = LinkedHashMap<String, Map<String, Any?>>() // relayed devices' public keys
    private lateinit var clock: SyncClock
    private var lastSync = 0L
    private var pendingFiles = listOf<String>()
    private var need = listOf<String>()
    private val checked = LinkedHashMap<String, MutableMap<String, Any?>>() // sha256 -> { id, fingerprint, modules, name, arrived } or { refused }
    private var held = HeldRemovals(emptyList(), emptyList(), null)
    private var locked = listOf<String>()
    private var home = false
    private val errors = LinkedHashMap<String, String>()
    private val pending: MutableMap<String, MutableMap<String, Any?>> = java.util.concurrent.ConcurrentHashMap() // id -> { name, until, tries, next }
    /** Disconnected here, not confirmed by the other device yet: id -> { as (whose keys it knows), name, x, s, url, since, tries, last, next }. */
    private val leaving: MutableMap<String, MutableMap<String, Any?>> = java.util.concurrent.ConcurrentHashMap()
    /** This phone's keys from before it got new ones, kept only while [leaving] still needs them. */
    private val formers = LinkedHashMap<String, DeviceKeys>()
    /** Devices this phone Disconnected itself and connected again: id -> the stamp of that revocation, which counts no more here. */
    private val back = LinkedHashMap<String, String>()
    private var again = LinkedHashMap<String, String>() // id -> name: need Connect again after new keys
    private var moved = false
    private var approved: Map<String, String> = emptyMap() // what the app said last
    /** Being connected again right now: nothing may tell it Disconnect. */
    @Volatile private var holding: String? = null
    private var planned: Job? = null
    private var connectState: ConnectState? = null
    private var asking: Asking? = null
    private var syncing = false

    init {
        config.dir.mkdirs()
        load()
        publish()
        plan()
    }

    /* ------------------------------------------------------------ files */

    @Suppress("UNCHECKED_CAST")
    private fun readJson(f: File): Map<String, Any?>? = try { if (f.isFile) Json.parse(f.readText()) as? Map<String, Any?> else null } catch (_: Exception) { null }

    private fun writeAtomic(f: File, bytes: ByteArray) {
        f.parentFile?.mkdirs()
        val tmp = File(f.parentFile, ".${f.name}.${System.nanoTime()}.tmp")
        java.io.FileOutputStream(tmp).use { o -> o.write(bytes); o.fd.sync() }
        if (!tmp.renameTo(f)) { f.delete(); if (!tmp.renameTo(f)) { tmp.delete(); throw java.io.IOException("could not write ${f.name}") } }
    }
    private fun writeJson(f: File, v: Any?) = writeAtomic(f, (Json.stringify(v) + "\n").toByteArray())

    private fun num(v: Any?) = (v as? Number)?.toLong() ?: 0L

    /** A sealed file's secrets; null when there is none or it is proven unusable. A Keystore that does not answer: [KeysLater], the file stays. */
    private fun unseal(f: File): Map<*, *>? {
        if (!f.exists()) return null
        val plain = try { box.open(f.readBytes()) } catch (_: KeysGone) { return null } catch (e: Exception) { throw KeysLater(e) }
        return try { Json.parse(String(plain)) as? Map<*, *> } catch (_: Exception) { null }
    }

    @Suppress("UNCHECKED_CAST")
    private fun load() {
        val opened = unseal(files.device)?.let { DeviceKeys.of(it) }
        if (opened == null) newIdentity() else me = opened
        clock = SyncClock(me.id, now)
        val saved = readJson(files.store)
        val said = readJson(files.settings)
        home = said?.get("home") == true
        moved = said?.get("moved") == true
        (said?.get("again") as? Map<*, *>)?.forEach { (id, n) -> if (id is String && n is String) again[id] = n }
        // Peers count only beside the keys they were connected with: a new phone that got this
        // app's files, but not its Keystore key, is another device and not connected.
        val kept = readJson(files.peers)
        val named = kept?.get("peers") as? Map<String, Any?>
        val list = (named ?: kept).orEmpty().filter { (id, p) -> Stamp.isDeviceId(id) && p is Map<*, *> }
        // The first form named no device: its keys still open here, and the records are not another's.
        val ours = if (named != null) kept["device"] == me.id else opened != null && (saved == null || saved["device"] == me.id)
        if (!ours && list.isNotEmpty()) return forgetMoved()
        for ((id, p) in list) peers[id] = LinkedHashMap(p as Map<String, Any?>)
        if (saved != null && saved["device"] == me.id) {
            store = SyncStore(num(saved["seq"]))
            (saved["records"] as? Map<*, *>)?.forEach { (id, r) ->
                val m = r as? Map<*, *> ?: return@forEach
                val type = m["type"] as? String ?: return@forEach
                val key = m["key"] as? String ?: return@forEach
                val fields = LinkedHashMap<String, Field>()
                (m["fields"] as? Map<*, *>)?.forEach { (p, f) -> Field.from(f)?.let { x -> fields[p.toString()] = x.copy(seq = num((f as Map<*, *>)["seq"])) } }
                store.records[id.toString()] = SyncRecord(type, key, fields)
            }
            (saved["clock"] as? Map<*, *>)?.let { clock = SyncClock(me.id, now, Clock(num(it["l"]), num(it["c"]).toInt())) }
            lastSync = num(saved["lastSync"])
            pendingFiles = (saved["pending"] as? List<*>).orEmpty().filterIsInstance<String>()
            need = (saved["need"] as? List<*>).orEmpty().filterIsInstance<String>()
            (saved["checked"] as? Map<*, *>)?.forEach { (sha, c) ->
                if (sha is String && c is Map<*, *> && (c["fingerprint"] as? String)?.let { SHA.matches(it) } != false) checked[sha] = LinkedHashMap(c as Map<String, Any?>)
            }
            (saved["held"] as? Map<*, *>)?.let { h -> held = HeldRemovals((h["ids"] as? List<*>).orEmpty().filterIsInstance<String>(), emptyList(), h["by"] as? String) }
            locked = (saved["locked"] as? List<*>).orEmpty().filterIsInstance<String>()
            (saved["keys"] as? Map<*, *>)?.forEach { (id, x) -> if (id is String && x is Map<*, *>) keys[id] = x as Map<String, Any?> }
            (saved["back"] as? Map<*, *>)?.forEach { (id, at) -> if (id is String && at is String) back[id] = at }
            approved = (saved["approved"] as? Map<*, *>).orEmpty().entries.filter { it.key is String && it.value is String }.associate { it.key as String to it.value as String }
        }
        readJson(files.pending)?.forEach { (id, p) ->
            if (peers.containsKey(id) && p is Map<*, *>) pending[id] = linkedMapOf("name" to ((p["name"] as? String) ?: id).take(80), "until" to num(p["until"]).toDouble(), "tries" to num(p["tries"]).toDouble())
        }
        unseal(files.former)?.forEach { (id, m) -> if (id is String && m is Map<*, *>) DeviceKeys.of(m)?.takeIf { it.id == id }?.let { formers[id] = it } }
        readJson(files.leaving)?.forEach { (id, l) ->
            if (!Stamp.isDeviceId(id) || l !is Map<*, *> || whoFor(l) == null) return@forEach
            // Connected again after that Disconnect (a quit in between): nothing to tell it.
            if (l["as"] == me.id && peers.containsKey(id) && !pending.containsKey(id)) return@forEach
            // Tried again at once after a start; how often it failed still counts.
            leaving[id] = LinkedHashMap(l as Map<String, Any?>).also { it.remove("next") }
        }
    }

    /** The files of another device (its data was moved here): not connected, and said so. Nothing of it is used. */
    private fun forgetMoved() {
        home = false
        moved = true
        again.clear()
        saveSettings()
        files.former.delete()
        saveLeaving(); savePending(); saveStore(); savePeers()
    }

    private fun newIdentity() {
        val k = DeviceKeys.create()
        val sealed = try { box.seal(Json.stringify(k.secrets()).toByteArray()) } catch (e: Exception) { throw KeysLater(e) }
        writeAtomic(files.device, sealed)
        me = k
    }

    /** The keys a waiting Disconnect speaks with: this phone's now, or the ones that device knew. */
    private fun whoFor(l: Map<*, *>): DeviceKeys? = if (l["as"] == me.id) me else formers[l["as"]]

    private fun saveStore() {
        val records = LinkedHashMap<String, Any?>()
        for ((id, r) in store.records) {
            val fields = LinkedHashMap<String, Any?>()
            for ((p, f) in r.fields) fields[p] = LinkedHashMap(f.wire()).also { it["seq"] = f.seq.toDouble() }
            records[id] = linkedMapOf("type" to r.type, "key" to r.key, "fields" to fields)
        }
        writeJson(files.store, linkedMapOf(
            "v" to 2.0, "device" to me.id, "seq" to store.seq.toDouble(), "clock" to linkedMapOf("l" to clock.state.l.toDouble(), "c" to clock.state.c.toDouble()),
            "lastSync" to lastSync.toDouble(), "pending" to pendingFiles, "need" to need, "checked" to checked,
            "held" to linkedMapOf("ids" to held.ids, "by" to held.by), "locked" to locked, "keys" to keys, "back" to back, "approved" to approved, "records" to records,
        ))
    }
    private fun savePeers() = writeJson(files.peers, linkedMapOf("v" to 2.0, "device" to me.id, "peers" to peers))
    private fun savePending() = writeJson(files.pending, pending)
    private fun saveSettings() = writeJson(files.settings, linkedMapOf("home" to home, "moved" to moved, "again" to again))
    private fun saveLeaving() = writeJson(files.leaving, leaving)
    /** The former keys still needed, sealed as the device's own; the file goes with the last of them. */
    private fun saveFormers() {
        val used = leaving.values.map { it["as"] }.toSet()
        formers.keys.retainAll { it in used }
        if (formers.isEmpty()) files.former.delete()
        else writeAtomic(files.former, box.seal(Json.stringify(formers.mapValues { it.value.secrets() }).toByteArray()))
    }

    /**
     * The app speaks for itself: its contract, approvals and settings count from now on, also
     * when the periodic job made this instance before the app was there.
     */
    fun appSays(config: PhoneSyncConfig, approvals: (() -> Map<String, String>)?, settings: SyncedSettings? = null) {
        this.config = config.copy(dir = this.config.dir, packs = this.config.packs)
        this.approvals = approvals
        this.settings = settings
    }

    /* ------------------------------------------------------------ status */

    private fun publish() {
        try { publishNow() } catch (_: ConcurrentModificationException) { /* a step is changing it: the next publish shows it */ }
    }

    private fun publishNow() {
        val shown = peers.filterKeys { it !in pending }.map { (id, p) ->
            SyncDevice(id, p["name"] as? String ?: id, p["kind"] as? String ?: "computer", num(p["lastSync"]).takeIf { it > 0 }, errors[id])
        }
        val t = now()
        val late = pending.filter { (_, p) -> num(p["until"]) <= t || num(p["tries"]) > 0 }.map { (id, p) -> id to (p["name"] as String) } +
            leaving.filter { (_, l) -> num(l["tries"]) > 0 && !given(l) }.map { (id, l) -> id to (l["name"] as? String ?: id) }
        val byName = held.by?.let { b -> peers[b]?.get("name") as? String }
        _status.value = PhoneSyncStatus(
            device = me.id, home = home && shown.isNotEmpty(), devices = shown, connect = connectState,
            held = if (held.ids.isEmpty()) null else HeldRemovals(held.ids, held.ids.map { nameOf(it) }, byName),
            disconnecting = late, locked = locked, syncing = syncing, lastSync = lastSync.takeIf { it > 0 },
            disconnected = me.id in revoked(),
            job = homeOn || pending.isNotEmpty() || leaving.values.any { !given(it) },
            moved = moved && shown.isEmpty(), again = again.values.toList(),
        )
    }

    private fun nameOf(id: String) = checked.values.firstOrNull { it["id"] == id && it["name"] is String }?.get("name") as? String ?: id

    /* ------------------------------------------------------------ records */

    private fun revocations(): Map<String, Field> = store.records[SyncStore.recordId(REVOKED)]?.fields.orEmpty().filter { it.value.live }.mapKeys { splitKey(it.key)[1] }

    /** Every Disconnected device, without those this phone Disconnected itself and the person connected again since. */
    private fun revoked(): Set<String> = revocations().filter { (id, f) -> back[id] != f.at }.keys

    /** Whether this phone itself Disconnected it: then the person may connect it again here, with both screens' code. */
    private fun revokedHere(id: String) = Stamp.parse(revocations()[id]?.at)?.device == me.id

    /** What goes to [id]: everything, but never the old Disconnect of that very device (connected again since). */
    private fun recordsFor(id: String, records: List<Map<String, Any?>>): List<Map<String, Any?>> = records.mapNotNull { r ->
        if (r["type"] != REVOKED || !back.containsKey(id)) return@mapNotNull r
        val fields = (r["fields"] as Map<*, *>).filterKeys { it != key("device", id) }
        if (fields.isEmpty()) null else LinkedHashMap(r).also { it["fields"] = fields }
    }

    private fun forgetRevoked() {
        for (id in revoked()) { peers.remove(id); outgoing.remove(id); pending.remove(id) }
    }

    private fun signed(type: String, key: String, changes: Map<String, Field>): Map<String, Any?> =
        changes.mapValues { (p, f) -> f.copy(sig = SyncKeys.b64(me.sign(fieldMessage(type, key, p, f).toByteArray()))).wire() }

    private fun packsRecord(): Map<String, Field> = store.records[SyncStore.recordId(PACKS_STATE)]?.fields ?: emptyMap()

    private fun key32(v: Any?) = v is String && SyncKeys.unb64(v)?.size == 32

    /**
     * Records from a peer: every field must carry a valid signature of the device its stamp
     * names (the sender, or one it relays whose keys come along and give that id). Revoked
     * devices, far future stamps and whatever the core refuses stay out. Revocations first.
     */
    private fun take(records: List<Map<*, *>>, offered: Map<*, *>): Int {
        val notAfter = now() + MAX_AHEAD_MS
        fun keyOf(dev: String): ByteArray? {
            if (dev == me.id) return me.sPub
            peers[dev]?.let { return SyncKeys.unb64(it["s"] as String) }
            keys[dev]?.let { return SyncKeys.unb64(it["s"] as String) }
            val o = offered[dev] as? Map<*, *> ?: return null
            if (key32(o["x"]) && key32(o["s"]) && SyncKeys.deviceId(SyncKeys.unb64(o["x"] as String)!!, SyncKeys.unb64(o["s"] as String)!!) == dev) {
                keys[dev] = linkedMapOf("x" to o["x"], "s" to o["s"])
                return SyncKeys.unb64(o["s"] as String)
            }
            return null
        }
        var changed = 0
        val ordered = records.filter { it["type"] == REVOKED } + records.filter { it["type"] != REVOKED }
        for (r in ordered) {
            val type = r["type"] as String
            val key = r["key"] as String
            val gone = revoked()
            val ok = LinkedHashMap<String, Any?>()
            for ((p, raw) in r["fields"] as Map<*, *>) {
                val f = Field.from(raw) ?: continue
                val dev = Stamp.parse(f.at)?.device ?: continue
                if (dev in gone) continue
                val pub = keyOf(dev) ?: continue
                val sig = f.sig?.let { SyncKeys.unb64(it) } ?: continue
                if (SyncKeys.verify(pub, fieldMessage(type, key, p.toString(), f).toByteArray(), sig)) ok[p.toString()] = raw
            }
            val res = store.merge(type, key, ok, notAfter)
            for (p in res.changed) clock.receive(store.records.getValue(SyncStore.recordId(type, key)).fields.getValue(p).at)
            changed += res.changed.size
            if (type == REVOKED && res.changed.isNotEmpty()) forgetRevoked()
        }
        return changed
    }

    private fun keysFor(records: List<Map<String, Any?>>): Map<String, Any?> {
        val out = LinkedHashMap<String, Any?>()
        for (r in records) for (f in (r["fields"] as Map<*, *>).values) {
            val dev = Stamp.parse((f as Map<*, *>)["at"] as? String)?.device ?: continue
            if (out.containsKey(dev)) continue
            when {
                dev == me.id -> out[dev] = linkedMapOf("x" to me.xB64, "s" to me.sB64)
                peers.containsKey(dev) -> out[dev] = linkedMapOf("x" to peers.getValue(dev)["x"], "s" to peers.getValue(dev)["s"])
                keys.containsKey(dev) -> out[dev] = keys[dev]
            }
        }
        return out
    }

    /* ------------------------------------------------------------ the packs folder */

    private val packsDir get() = config.packs
    private fun packFile(fp: String) = File(File(packsDir, "files"), "$fp.stillpack")
    private val shaOf = HashMap<String, Triple<Long, Long, String>>() // fingerprint -> (size, mtime, sha256)

    private fun fileSha(fp: String): String? {
        val f = packFile(fp)
        if (!f.isFile) return null
        shaOf[fp]?.let { (size, mtime, sha) -> if (size == f.length() && mtime == f.lastModified()) return sha }
        val sha = PackZip.sha256(f.readBytes())
        shaOf[fp] = Triple(f.length(), f.lastModified(), sha)
        return sha
    }

    /** Every file the app keeps, checked once (heavy: runs on io, before a folder step). */
    private fun checkAll() {
        val dir = File(packsDir ?: return, "files")
        for (f in dir.listFiles().orEmpty()) {
            val fp = f.name.removeSuffix(".stillpack").takeIf { f.name.endsWith(".stillpack") && SHA.matches(it) } ?: continue
            val sha = fileSha(fp) ?: continue
            if (checked.containsKey(sha)) continue
            val c = checkPack(f.readBytes())
            checked[sha] = if (c.ok && c.fingerprint == fp) linkedMapOf("id" to c.id, "fingerprint" to c.fingerprint, "modules" to c.modules, "name" to c.name) else linkedMapOf("refused" to true)
        }
    }

    /** The files this phone has, by sha256: those it keeps, and those it took whose pack is here under its fingerprint. */
    private fun haveFiles(): List<String> {
        val out = LinkedHashSet<String>()
        for ((sha, c) in checked) {
            val fp = c["fingerprint"] as? String ?: continue
            if (c["refused"] != true && packFile(fp).isFile) out += sha
        }
        return out.sorted()
    }

    /** A file from another device: kept only with the right bytes and only when it passes the check, as it arrived. */
    private fun keepFile(sha: String, bytes: ByteArray): Boolean {
        if (PackZip.sha256(bytes) != sha) return false
        val c = checkPack(bytes)
        if (!c.ok) { checked[sha] = linkedMapOf("refused" to true); return false }
        val f = packFile(c.fingerprint!!)
        if (!f.isFile) writeAtomic(f, bytes)
        checked[sha] = linkedMapOf("id" to c.id, "fingerprint" to c.fingerprint, "modules" to c.modules, "name" to c.name, "arrived" to true)
        return true
    }

    private var real: MutableMap<String, Any?> = LinkedHashMap() // state.json as the last pull read it
    private var realText: String? = null
    private var view: MutableMap<String, Any?> = LinkedHashMap() // the state the records speak
    private val skipped = HashSet<String>() // installed packs the pull could not speak for
    private var unchecked = false // one of them only because its file came after checkAll

    /** The app's state.json into the view: installed by file (sha256), only the lists sync knows. */
    @Suppress("UNCHECKED_CAST")
    private fun pull() {
        val dir = packsDir ?: return
        realText = File(dir, "state.json").takeIf { it.isFile }?.readText()
        real = (try { realText?.let { Json.parse(it) } } catch (_: Exception) { null } as? Map<String, Any?>)?.let { LinkedHashMap(it) } ?: LinkedHashMap()
        val record = packsRecord()
        val installed = LinkedHashMap<String, Any?>()
        skipped.clear()
        unchecked = false
        for ((id, r0) in (real["installed"] as? Map<String, Any?>).orEmpty()) {
            val r = r0 as? Map<*, *> ?: continue
            val fp = (r["fingerprint"] as? String)?.takeIf { SHA.matches(it) }
            // The record's file when it is this very pack (the app may keep another copy of it).
            val said = (record[key("pack", id)]?.takeIf { it.live }?.v as? Map<*, *>)?.get("file") as? String
            val file = fp?.let { said?.takeIf { s -> checked[s]?.get("fingerprint") == fp && packFile(fp).isFile } ?: fileSha(fp) }
            // Checked first (checkAll); a file this phone cannot read is neither synced nor removed.
            if (file != null && !checked.containsKey(file)) unchecked = true
            if (fp == null || file == null || checked[file]?.get("refused") == true || !checked.containsKey(file)) { skipped += id; continue }
            installed[id] = linkedMapOf<String, Any?>("file" to file).also { m -> for (k in listOf("source", "added")) if (r.containsKey(k)) m[k] = copyJson(r[k]); m["fingerprint"] = fp }
        }
        val apps = LinkedHashMap<String, Any?>()
        for ((app, l) in (real["apps"] as? Map<String, Any?>).orEmpty()) {
            val list = l as? Map<*, *> ?: continue
            apps[app] = LinkedHashMap<String, Any?>().also { a -> for (k in listOf("follow", "order", "packs")) if (list.containsKey(k)) a[k] = copyJson(list[k]) }
        }
        view = linkedMapOf("v" to 1.0, "shared" to copyJson(real["shared"] ?: linkedMapOf("order" to listOf<Any?>(), "packs" to LinkedHashMap<String, Any?>())), "apps" to apps, "installed" to installed, "removed" to ArrayList<Any?>())
        real["user"]?.let { view["user"] = copyJson(it) }
    }

    /** The view back into state.json, written only when something changed; the app reads it again. False: the file changed since the pull. */
    @Suppress("UNCHECKED_CAST")
    private fun push(): Boolean {
        val dir = packsDir ?: return true
        val prev = real
        val out = LinkedHashMap<String, Any?>(copyJson(prev) as Map<String, Any?>)
        out["v"] = 1.0
        view["shared"]?.let { out["shared"] = copyJson(it) }
        val installed = LinkedHashMap<String, Any?>()
        val had = (prev["installed"] as? Map<String, Any?>).orEmpty()
        for ((id, r0) in (view["installed"] as? Map<String, Any?>).orEmpty()) {
            val r = r0 as? Map<*, *> ?: continue
            val file = r["file"] as? String ?: continue
            val fp = (r["fingerprint"] as? String)?.takeIf { SHA.matches(it) && packFile(it).isFile }
                ?: (checked[file]?.get("fingerprint") as? String)?.takeIf { checked[file]?.get("refused") != true && packFile(it).isFile } ?: continue
            val rec = linkedMapOf<String, Any?>("fingerprint" to fp).also { m -> for (k in listOf("source", "added")) if (r.containsKey(k)) m[k] = copyJson(r[k]) }
            val before = had[id] as? Map<*, *>
            // New here, or another file than this phone had: it came from another device.
            installed[id] = if (before != null && before["fingerprint"] == fp) LinkedHashMap(copyJson(before) as Map<String, Any?>).also { it.putAll(rec) } else rec.also { it["arrived"] = true }
        }
        // Packs the pull left out (a file this phone could not read): they stay as they are.
        for (id in skipped) if (!installed.containsKey(id)) had[id]?.let { installed[id] = copyJson(it) }
        out["installed"] = installed
        val removed = ArrayList((prev["removed"] as? List<Any?>).orEmpty())
        for (e in (view["removed"] as? List<*>).orEmpty()) {
            val m = e as? Map<*, *> ?: continue
            val inst = m["installed"] as? Map<*, *>
            removed.removeAll { (it as? Map<*, *>)?.get("id") == m["id"] }
            removed += LinkedHashMap(copyJson(m) as Map<String, Any?>).also { x ->
                x["installed"] = linkedMapOf<String, Any?>().also { i -> for (k in listOf("fingerprint", "source", "added")) if (inst?.containsKey(k) == true) i[k] = copyJson(inst[k]) }
                (x["at"] as? Number)?.let { x["at"] = it.toDouble() }
            }
        }
        out["removed"] = removed
        val apps = LinkedHashMap<String, Any?>((prev["apps"] as? Map<String, Any?>).orEmpty())
        for ((app, a0) in (view["apps"] as? Map<String, Any?>).orEmpty()) {
            val a = a0 as? Map<*, *> ?: continue
            val list = LinkedHashMap<String, Any?>(((apps[app] as? Map<String, Any?>).orEmpty()).filterKeys { it !in listOf("follow", "order", "packs") })
            for (k in listOf("follow", "order", "packs")) if (a.containsKey(k)) list[k] = copyJson(a[k])
            apps[app] = list
        }
        out["apps"] = apps
        view["user"]?.let { out["user"] = copyJson(it) }
        if (canonical(out) == canonical(prev)) return true
        // Compare and swap: the app's engine writes on the same thread, so the file is as pulled.
        val now = File(dir, "state.json").takeIf { it.isFile }?.readText()
        if (now != realText) return false
        writeAtomic(File(dir, "state.json"), Json.stringify(out).toByteArray())
        real = out
        realText = File(dir, "state.json").readText()
        try { onPacks() } catch (_: Exception) {}
        return true
    }

    /**
     * One step on the packs folder: read it into the view, this phone's own changes into the
     * records, work, write what changed. The changes come first in every step: the app may have
     * added a pack or flipped a switch while this waited for the network, and what the records do
     * not know yet, applying them would take away again. [mine] false: not now (the records
     * were just cut down to what counts, so all else here would look new).
     */
    private suspend fun <T> onFolder(mine: Boolean = true, again: Int = 3, fn: () -> T): T {
        withContext(io) { checkAll() }
        class Done(val out: T)
        val done = withContext(folderContext) {
            pull()
            if (unchecked && again > 0) return@withContext null // a pack added since checkAll: check it first
            if (mine && lastSync != 0L) refresh()
            val out = fn()
            // The file changed under this step (an engine outside the folder thread): its
            // changes go into the records first, then the records come back, then write.
            for (i in 0 until 3) {
                if (push()) break
                pull()
                refresh()
                applyPacks()
            }
            Done(out)
        }
        return if (done != null) done.out else onFolder(mine, again - 1, fn)
    }

    /** Setting keys that stay on this phone: all but the ones the app's contract lets sync, so nobody has to list them. */
    private fun localNow(): List<String> {
        val synced = config.syncedSettings
        val here = ((view["user"] as? Map<*, *>)?.get("settings") as? Map<*, *>).orEmpty().keys.map { it.toString() }
        val there = packsRecord().keys.map { splitKey(it) }.filter { it.size == 3 && it[0] == "user" && it[1] == "setting" }.map { it[2] }
        return (config.localSettings + here + there).distinct().filter { it !in synced }
    }

    /** The approvals that count now: the app's, or without it the last it said and every pack that is on here as it is. */
    private fun approvedNow(): Map<String, String> {
        val said = approvals?.let { ask -> runCatching { ask() }.getOrNull() }
        if (said != null) { approved = LinkedHashMap(said); return approved }
        val out = LinkedHashMap(approved)
        val lists = listOf(view["shared"]) + (view["apps"] as? Map<*, *>).orEmpty().values
        val on = lists.flatMap { l -> ((l as? Map<*, *>)?.get("packs") as? Map<*, *>).orEmpty().entries.filter { (it.value as? Map<*, *>)?.get("on") == true }.map { it.key.toString() } }
        for (id in on) (((view["installed"] as? Map<*, *>)?.get(id) as? Map<*, *>)?.get("fingerprint") as? String)?.let { out[id] = it }
        return out
    }

    /** A pack the pull could not speak for is no removal: what the records say of it stays. */
    private fun leftAlone(view: Map<*, *>, join: Boolean) =
        StillSync.diffPacksState(packsRecord(), view, clock.stamp(), pendingFiles + skipped.filter { packsRecord()[key("pack", it)]?.live == true }, join, held.ids, locked, localNow())

    /** This phone's own changes into the records. */
    private fun refresh(join: Boolean = false) {
        val dir = packsDir
        if (dir != null && File(dir, "state.json").isFile) {
            val changes = leftAlone(view, join)
            if (changes.isNotEmpty()) store.merge(PACKS_STATE, "", signed(PACKS_STATE, "", changes), now() + MAX_AHEAD_MS)
        }
        val s = settings ?: return
        val k = SyncStore.recordId("settings", config.app)
        val values = StillSync.syncedSettings(s.contract, s.values())
        val changes = StillSync.diffValues(store.records[k]?.fields ?: emptyMap(), values, clock.stamp(), join = join)
        if (changes.isNotEmpty()) store.merge("settings", config.app, signed("settings", config.app, changes), now() + MAX_AHEAD_MS)
    }

    /** The records back into the view (and the app's settings). */
    private fun applyPacks(whole: Boolean = false, confirm: List<String> = emptyList()) {
        if (packsDir != null) {
            val r = StillSync.applyPacksState(packsRecord(), view, haveFiles(), whole, now(), confirm, checked, approvedNow(), localNow())
            pendingFiles = r.pending
            need = r.need
            val tomb = r.held.mapNotNull { packsRecord()[key("pack", it)] }.firstOrNull { it.gone }
            held = HeldRemovals(r.held, emptyList(), if (r.held.isNotEmpty()) Stamp.parse(tomb?.at)?.device else null)
            locked = r.locked
            view = r.state
        }
        val s = settings ?: return
        val rec = store.records[SyncStore.recordId("settings", config.app)] ?: return
        val synced = StillSync.syncedSettings(s.contract, StillSync.objectOf(rec.fields))
        val mine = StillSync.syncedSettings(s.contract, s.values())
        if (canonical(synced) != canonical(mine)) try { s.apply(StillSync.objectOf(rec.fields.filterKeys { it in synced.keys })) } catch (_: Exception) {}
    }

    /* ------------------------------------------------------------ sessions (Noise KK) */

    private class Session(val sid: String, val kOut: ByteArray, val kIn: ByteArray, var seq: Long = 0)
    private val outgoing = HashMap<String, Session>()

    private fun urlOf(id: String) = SyncAddress.origin(peers[id]?.get("url") as? String, testHosts) ?: throw SyncError(404, "no-address")

    @Suppress("UNCHECKED_CAST")
    private fun postJson(url: String, step: String, body: Map<String, Any?>): Pair<Int, Map<String, Any?>> {
        val a = transport.send("$url$SYNC_API/$step", mapOf("content-type" to "application/json"), Json.stringify(body).toByteArray())
        val out = try { Json.parse(String(a.body)) as? Map<String, Any?> } catch (_: Exception) { null } ?: emptyMap()
        if (a.status !in 200..299) throw SyncError(a.status, out["error"] as? String ?: "refused")
        return a.status to out
    }

    /** A session with [id] at [url], as [who]. */
    private fun session(url: String, id: String, x: String, who: DeviceKeys): Session {
        val hs = NoiseKK(true, SYNC_PROLOGUE, who.x, SyncKeys.unb64(x)!!)
        val m1 = hs.write(Json.stringify(linkedMapOf("t" to now().toDouble())).toByteArray())
        val (_, res) = postJson(url, "session", linkedMapOf("v" to SYNC_PROTOCOL.toDouble(), "from" to who.id, "to" to id, "m" to SyncKeys.b64(m1)))
        val ready = try { Json.parse(String(hs.read(SyncKeys.unb64(res["m"] as String)!!))) as? Map<*, *> } catch (_: Exception) { null }
        val sid = ready?.get("session") as? String ?: throw SyncError(403, "not-them")
        val split = hs.split()
        return Session(sid, split.send.k!!, split.receive.k!!)
    }

    /** A sealed request inside a session; the answer opened. null: the session is over (401). */
    private fun send(url: String, s: Session, route: String, body: ByteArray): HttpAnswer? {
        val seq = ++s.seq
        val path = "$SYNC_API/$route"
        val sealed = CipherState.encrypt(s.kOut, seq, Pairing.t("still-req", "POST", path, s.sid), body)
        val a = transport.send(url + path, mapOf("content-type" to "application/octet-stream", "still-session" to s.sid, "still-seq" to seq.toString()), sealed)
        if (a.status == 401) return null
        val plain = try { CipherState.decrypt(s.kIn, seq, Pairing.t("still-res", "POST", path, s.sid, a.status.toString()), a.body) } catch (_: Exception) { throw SyncError(502, "not-sealed") }
        return HttpAnswer(a.status, plain)
    }

    /** A request to a connected device, in the session it has or a new one. */
    private fun call(id: String, route: String, body: ByteArray, again: Boolean = true): HttpAnswer {
        val them = peers[id] ?: throw SyncError(404, "not-paired")
        val s = outgoing[id] ?: session(urlOf(id), id, them["x"] as String, me).also { outgoing[id] = it }
        send(urlOf(id), s, route, body)?.let { return it }
        outgoing.remove(id)
        return if (again) call(id, route, body, false) else throw SyncError(401, "session")
    }

    @Suppress("UNCHECKED_CAST")
    private fun callJson(id: String, route: String, body: Map<String, Any?>): Pair<Int, Map<String, Any?>> {
        val a = call(id, route, Json.stringify(body).toByteArray())
        return a.status to ((try { Json.parse(String(a.body)) as? Map<String, Any?> } catch (_: Exception) { null }) ?: emptyMap())
    }

    /* ------------------------------------------------------------ sync */

    /** Sync with one connected device, both ways: records, then the pack files either side lacks. Under [lock]. */
    @Suppress("UNCHECKED_CAST")
    private suspend fun syncWith(id: String): Int {
        if (me.id in revoked()) throw SyncError(403, "disconnected")
        val them = peers[id] ?: throw SyncError(404, "not-paired")
        val first = lastSync == 0L
        val away = !first && now() - lastSync > TOMBSTONE_DAYS * DAY_MS
        class Out(val mine: Long, val records: List<Map<String, Any?>>, val since: Long)
        val out = onFolder {
            if (away) for (r in store.records.values) r.fields = StillSync.rejoin(r.fields, lastSync)
            val records = if (first) emptyList() else recordsFor(id, store.changesSince(if (away) 0 else num(them["mine"])))
            Out(store.seq, records, if (first || away) 0 else num(them["theirs"]))
        }
        val (status, res) = withContext(io) { callJson(id, "exchange", linkedMapOf("since" to out.since.toDouble(), "records" to out.records, "keys" to keysFor(out.records))) }
        if (status != 200) throw SyncError(status, res["error"] as? String ?: "exchange")
        val records = (res["records"] as? List<*>)?.map { r ->
            val m = r as? Map<*, *> ?: throw SyncError(400, "bad-request")
            if (m["type"] !is String || m["key"] !is String || m["fields"] !is Map<*, *>) throw SyncError(400, "bad-request")
            m
        } ?: emptyList()
        val received = onFolder(mine = !away) {
            val got = take(records, (res["keys"] as? Map<*, *>).orEmpty())
            val mineNow = if (first) store.seq else out.mine
            if (first) refresh(join = true)
            store.prune(now())
            applyPacks(whole = away)
            peers[id]?.let { p -> p["theirs"] = num(res["seq"]).toDouble(); p["mine"] = mineNow.toDouble(); p["lastSync"] = now().toDouble() }
            lastSync = now()
            saveStore()
            savePeers()
            got
        }
        if (!peers.containsKey(id)) return received // revoked in this very exchange
        if (first) return received + syncWith(id)
        // Files: fetch what this phone lacks, hand over what the other side asked for.
        var got = 0
        withContext(io) {
            for (sha in need.toList()) {
                val a = runCatching { call(id, "file/get/$sha", ByteArray(0)) }.getOrNull() ?: continue
                if (a.status == 200 && keepFile(sha, a.body)) got++ // never kept: the wrong bytes, or a file that fails the check
            }
            for (sha in (res["want"] as? List<*>).orEmpty().filterIsInstance<String>().filter { SHA.matches(it) }) {
                val fp = checked[sha]?.get("fingerprint") as? String ?: continue
                val bytes = packFile(fp).takeIf { it.isFile }?.readBytes()?.takeIf { PackZip.sha256(it) == sha } ?: continue
                runCatching { call(id, "file/put/$sha", bytes) }
            }
        }
        if (got > 0) onFolder { applyPacks(); saveStore() }
        return received
    }

    /** Sync with every connected device that answers. Nothing at all while Home is off. */
    suspend fun syncNow(): Boolean {
        if (!home || peers.isEmpty()) return false
        return lock.withLock {
            syncing = true
            publish()
            var any = false
            try {
                for (id in peers.keys.toList()) {
                    if (id in pending) continue
                    try { syncWith(id); errors.remove(id); any = true } catch (e: Exception) { errors[id] = (e as? SyncError)?.code ?: "unreachable" }
                }
            } finally {
                syncing = false
                publish()
            }
            any
        }
    }

    /** Sync soon, from anywhere: after a change, when the app comes to the front. A Disconnect still to tell goes first, Home on or off. */
    fun syncSoon(): Job = scope.launch { runCatching { tellLeaving(true) }; runCatching { syncNow() } }

    /** One round of the periodic job: what [syncSoon] does, waited for. */
    suspend fun runJob() { tellLeaving(true); syncNow() }

    /* ------------------------------------------------------------ Home */

    val homeOn get() = home && peers.isNotEmpty()

    /** Home on: sync now and from the periodic job. Off: no network at all, but for a Disconnect the other device has not confirmed. */
    suspend fun setHome(on: Boolean) {
        lock.withLock { home = on; withContext(io) { saveSettings() }; publish() }
        if (on) syncNow()
    }

    /* ------------------------------------------------------------ held removals */

    /** The person's answer: remove them here too (into Undo), or keep them (everywhere again). */
    suspend fun answerHeld(remove: Boolean) {
        lock.withLock {
            val ids = held.ids
            if (ids.isEmpty()) return@withLock
            onFolder {
                if (remove) applyPacks(confirm = ids) else { held = HeldRemovals(emptyList(), emptyList(), null); refresh() }
                saveStore()
            }
            publish()
        }
        syncNow()
    }

    /* ------------------------------------------------------------ Connect (asking) */

    /** The person's side of one pairing: the code to compare, then confirm or cancel. */
    inner class Asking(val code: String, val id: String, val name: String, val kind: String, private val url: String, private val pairing: String, private val them: Map<String, Any?>, private val k: ByteArray, private val transcript: ByteArray) {
        @Volatile var cancelled = false

        /** After the person pressed Connect here: waits up to two minutes for the other side. */
        suspend fun confirm(every: Long = 250, within: Long = PAIR_MS) {
            val until = System.currentTimeMillis() + within
            val proof = SyncKeys.b64(Pairing.proofAsker(k, transcript))
            // From here on nothing tells it an older Disconnect: that would undo this one.
            lock.withLock { holding = id }
            try {
            while (true) {
                if (cancelled) throw SyncError(410, "cancelled")
                val (status, r) = withContext(io) { postJson(url, "pair/confirm", linkedMapOf("pairing" to pairing, "proof" to proof)) }
                if (status == 200) {
                    if (!Pairing.same(SyncKeys.unb64(r["proof"] as? String ?: ""), Pairing.proofAnswerer(k, transcript))) throw SyncError(403, "not-them")
                    lock.withLock {
                        peers[id] = linkedMapOf("name" to name.take(80), "kind" to kind.take(20), "x" to them["x"], "s" to them["s"], "url" to url, "theirs" to 0.0, "mine" to 0.0, "lastSync" to 0.0, "paired" to now().toDouble())
                        // The person connected it again, with the code on both screens: this phone's own Disconnect of it is over.
                        if (revokedHere(id)) back[id] = revocations().getValue(id).at
                        pending.remove(id); outgoing.remove(id); errors.remove(id)
                        leaving.remove(id)
                        again.remove(id)
                        moved = false
                        withContext(io) { saveStore(); savePeers(); saveSettings(); savePending(); saveLeaving(); saveFormers() }
                    }
                    return
                }
                if (System.currentTimeMillis() > until) throw SyncError(408, "timeout")
                delay(every)
            }
            } finally { holding = null; plan() }
        }
    }

    /** Ask the device showing Connect a device at [url] (an origin). */
    suspend fun ask(url: String): Asking = withContext(io) {
        val (_, hello) = postJson(url, "pair/hello", linkedMapOf("id" to me.id, "name" to config.name, "kind" to config.kind, "x" to me.xB64, "s" to me.sB64))
        val hx = hello["x"] as? String ?: ""; val hs = hello["s"] as? String ?: ""; val hid = hello["id"] as? String ?: ""
        if (!key32(hx) || !key32(hs) || SyncKeys.deviceId(SyncKeys.unb64(hx)!!, SyncKeys.unb64(hs)!!) != hid) throw SyncError(400, "bad-key")
        // Disconnected on another device: only new keys could come back. Disconnected on this one: the person may take it back.
        if (hid in revoked() && !revokedHere(hid)) throw SyncError(403, "disconnected")
        // It still lists this phone under keys from before: it hears that Disconnect first, so it never keeps two entries.
        lock.withLock { leaving[hid]?.takeIf { it["as"] != me.id }?.let { tell(hid, it, url); told(hid) } }
        val pairing = hello["pairing"] as? String ?: throw SyncError(400, "bad-request")
        val nI = Pairing.nonce()
        val (_, n) = postJson(url, "pair/nonce", linkedMapOf("pairing" to pairing, "nonce" to SyncKeys.b64(nI)))
        val nR = SyncKeys.unb64(n["nonce"] as? String ?: "") ?: throw SyncError(400, "bad-nonce")
        val them = PublicKeys(hx, hs)
        if (!Pairing.same(Pairing.commit(them, me.public, nR), SyncKeys.unb64(hello["commit"] as? String ?: ""))) throw SyncError(403, "commit")
        val k = Pairing.key(me.x, me.xB64, hx)
        Asking(Pairing.code(me.public, them, nI, nR), hid, (hello["name"] as? String) ?: "Device", (hello["kind"] as? String) ?: "computer", url, pairing,
            linkedMapOf("x" to hx, "s" to hs), k, Pairing.transcript(me.public, them, nI, nR))
    }

    /** The first address among [SyncAddress.candidates] that answers as a Still peer. */
    private fun find(typed: String): String? {
        for (url in SyncAddress.candidates(typed, runCatching { tailnet() }.getOrNull(), testHosts)) {
            val a = runCatching { transport.send("$url$SYNC_API/hello", emptyMap(), null) }.getOrNull() ?: continue
            val b = runCatching { Json.parse(String(a.body)) as? Map<*, *> }.getOrNull()
            if (a.status == 200 && b?.get("still") == "sync") return url
        }
        return null
    }

    private fun reasonOf(e: Throwable) = when ((e as? SyncError)?.status) {
        429 -> "busy"
        403 -> if (e is SyncError && e.code == "disconnected") "disconnected" else "refused"
        404 -> if (e is SyncError && e.code == "not-found") "not-found" else "not-open"
        408 -> "time"
        410 -> "cancelled"
        else -> "unreachable"
    }

    private var connectJob: Job? = null
    /** The address that knows this phone as Disconnected: Try again there comes with new keys. Another address never does. */
    private var freshFor: String? = null

    /** Connect, from a computer's Tailscale name ("ares", "ares.tail1234.ts.net") or address. */
    fun connect(typed: String): Job {
        connectJob?.cancel()
        asking?.cancelled = true
        asking = null
        connectState = ConnectState("finding", name = typed.trim())
        publish()
        val mine = connectState
        return scope.launch(start = kotlinx.coroutines.CoroutineStart.LAZY) {
            var url: String? = null
            try {
                url = withContext(io) { find(typed) } ?: throw SyncError(404, "not-found")
                // Disconnected on another device: this phone can only come back with new keys.
                if (me.id in revoked() || freshFor == url) lock.withLock { withContext(io) { fresh() }; freshFor = null }
                val a = ask(url)
                if (connectState !== mine) { a.cancelled = true; return@launch }
                asking = a
                connectState = ConnectState("code", a.code, a.name, a.kind, host = SyncAddress.host(url))
            } catch (e: Exception) {
                val why = reasonOf(e)
                // The computer knows this phone as Disconnected: Try again connects it as a new device.
                if (why == "disconnected") freshFor = url
                val others = if (why == "disconnected") peers.values.filter { it["url"] != url }.map { it["name"] as? String ?: "" } else emptyList()
                if (connectState === mine) connectState = ConnectState("failed", name = mine?.name, reason = why, others = others)
            }
            publish()
        }.also { connectJob = it; it.start() }
    }

    /** The person compared the codes and pressed Connect here. */
    fun confirmConnect(): Job? {
        val c = connectState ?: return null
        val a = asking ?: return null
        if (c.phase != "code") return null
        connectState = c.copy(phase = "waiting")
        publish()
        val mine = connectState
        return scope.launch {
            try {
                a.confirm()
                if (connectState === mine) connectState = c.copy(phase = "done")
                lock.withLock { home = true; withContext(io) { saveSettings() } }
                publish()
                syncNow()
            } catch (e: Exception) {
                if (connectState === mine) connectState = c.copy(phase = "failed", reason = reasonOf(e))
            }
            asking = null
            publish()
        }
    }

    fun cancelConnect() {
        connectJob?.cancel()
        asking?.cancelled = true
        asking = null
        freshFor = null
        connectState = null
        publish()
    }

    /**
     * New keys and no records: a phone Disconnected elsewhere starts again as a new device. The
     * other devices know only the old keys, so they need Connect again too: said in the status
     * ([PhoneSyncStatus.again]), and each is told to drop the old entry with the old keys.
     */
    private fun fresh() {
        for ((id, p) in peers) { leave(id, p); again[id] = p["name"] as? String ?: id }
        formers[me.id] = me
        saveLeaving(); saveFormers(); saveSettings()
        newIdentity()
        clock = SyncClock(me.id, now)
        peers.clear(); store = SyncStore(); keys.clear(); checked.clear(); outgoing.clear(); pending.clear(); errors.clear(); back.clear()
        lastSync = 0; pendingFiles = emptyList(); need = emptyList(); held = HeldRemovals(emptyList(), emptyList(), null); locked = emptyList()
        saveStore(); savePeers(); savePending()
        plan()
    }

    /* ------------------------------------------------------------ Disconnect */

    /**
     * Disconnect, kept on disk at once with its Undo window (at most 30 s): done when the window
     * ends, so leaving the app cannot lose it; the next start does what a quit left behind.
     */
    suspend fun disconnect(id: String, undoMs: Long) {
        lock.withLock {
            val p = peers[id] ?: return
            if (!pending.containsKey(id)) pending[id] = linkedMapOf("name" to (p["name"] as? String ?: id), "until" to (now() + undoMs.coerceIn(0, UNDO_MAX_MS)).toDouble(), "tries" to 0.0)
            withContext(io) { savePending() }
            publish()
        }
        if (undoMs <= 0) commit(id) else plan()
    }

    /** Undo within the window. */
    suspend fun undoDisconnect(id: String) {
        lock.withLock {
            if (pending.remove(id) != null) withContext(io) { savePending() }
            publish()
        }
        plan()
    }

    /** No Undo can come any more (the toast left): every waiting Disconnect now. */
    fun flush(): Job = scope.launch { for (id in pending.keys.toList()) commit(id) }

    /**
     * The window is over: the signed revocation into the records (the other devices take it at
     * their next sync), the device out of the list, and the word to the device itself queued on
     * disk before anything else, so nothing after this can lose it.
     */
    private suspend fun commit(id: String) {
        lock.withLock {
            val p = pending[id] ?: return
            try {
                withContext(io) {
                    peers[id]?.let { them ->
                        leave(id, them)
                        saveLeaving()
                        if (id !in revoked()) {
                            val f = Field(linkedMapOf("name" to (them["name"] as? String ?: id).take(80)), clock.stamp())
                            store.merge(REVOKED, "", signed(REVOKED, "", mapOf(key("device", id) to f)), now() + MAX_AHEAD_MS)
                        }
                        saveStore()
                    }
                    forgetRevoked()
                    errors.remove(id)
                    pending.remove(id)
                    savePeers()
                    savePending()
                }
            } catch (_: Exception) {
                val tries = num(p["tries"]) + 1
                p["tries"] = tries.toDouble()
                p["next"] = (now() + RETRY_MS[minOf(tries.toInt() - 1, RETRY_MS.size - 1)]).toDouble()
                if (peers.containsKey(id)) pending[id] = p
                runCatching { withContext(io) { savePending() } }
            } finally { publish() }
        }
        tellLeaving()
        if (homeOn) scope.launch { runCatching { syncNow() } } // the revocation spreads to the other devices
    }

    private fun leave(id: String, p: Map<String, Any?>) {
        leaving[id] = linkedMapOf("as" to me.id, "name" to (p["name"] as? String ?: id).take(80), "x" to p["x"], "s" to p["s"], "url" to p["url"], "since" to now().toDouble(), "tries" to 0.0)
    }

    /** Tried for long enough: it stays on disk and is told when the person connects it again, but no timer and no job try any more. */
    private fun given(l: Map<String, Any?>) = now() - num(l["since"]) > LEAVE_DAYS * DAY_MS

    /** Tells one device it was Disconnected, with the keys it knows. Returns once it confirmed, or no longer knows this phone. */
    private fun tell(id: String, l: Map<String, Any?>, at: String? = null) {
        val who = whoFor(l) ?: return
        val url = at ?: SyncAddress.origin(l["url"] as? String, testHosts) ?: throw SyncError(404, "no-address")
        val s = try { session(url, id, l["x"] as String, who) } catch (e: SyncError) { if (e.status == 403 && e.code == "not-paired") return; throw e }
        val a = send(url, s, "disconnect", "{}".toByteArray()) ?: throw SyncError(401, "session")
        if (a.status != 200) throw SyncError(a.status, "disconnect")
    }

    private fun told(id: String) { leaving.remove(id); saveLeaving(); saveFormers() }

    /**
     * Every Disconnect the other device has not confirmed, one try each when it is due: waits of
     * [LEAVE_RETRY_MS], for [LEAVE_DAYS] days. Home on or off: the person asked for it. [eager]
     * (the app comes to the front, the job): also before it is due, but once a minute at most.
     */
    private suspend fun tellLeaving(eager: Boolean = false) {
        for (id in leaving.keys.toList()) lock.withLock {
            val l = leaving[id] ?: return@withLock
            val t = now()
            if (id == holding || given(l) || (num(l["next"]) > t && !(eager && t - num(l["last"]) >= 60_000))) return@withLock
            withContext(io) {
                try { tell(id, l); told(id) } catch (_: Exception) {
                    val tries = num(l["tries"]) + 1
                    l["tries"] = tries.toDouble()
                    l["last"] = t.toDouble()
                    l["next"] = (t + LEAVE_RETRY_MS[minOf(tries.toInt() - 1, LEAVE_RETRY_MS.size - 1)]).toDouble()
                    runCatching { saveLeaving() }
                }
            }
            publish()
        }
        plan()
    }

    /** One timer, for the next Disconnect to do or to tell. */
    private fun plan() {
        planned?.cancel()
        val whenOf = { p: Map<String, Any?> -> maxOf(num(p["until"]), num(p["next"])) }
        val next = (pending.values.map(whenOf) + leaving.filter { (id, l) -> id != holding && !given(l) }.values.map(whenOf)).minOrNull() ?: return
        planned = scope.launch {
            delay(maxOf(20, next - now()))
            // On its own: a newer plan stops this timer, never the work it started.
            scope.launch {
                for ((id, p) in pending.entries.toList()) if (whenOf(p) <= now()) commit(id)
                tellLeaving()
            }
        }
    }

    /** Stop timers (tests; an app keeps one for its process). Waiting Disconnects stay on disk. */
    fun close() { scope.coroutineContext[Job]?.cancel() }
}

/**
 * What a log may say about a failure: each exception's class and message, down its causes, with
 * anything that could be an address, a code or key material left out.
 */
fun failureWords(e: Throwable): String = generateSequence(e) { it.cause }.take(5).joinToString(", from ") { x ->
    x.javaClass.simpleName + (x.message?.let { ": " + SECRETIVE.replace(it, "(left out)").take(200) } ?: "")
}
private val SECRETIVE = Regex("[a-z]+://\\S+|[A-Za-z0-9.-]+\\.ts\\.net\\S*|\\b\\d{1,3}(\\.\\d{1,3}){3}\\S*|\\b\\d{3} ?\\d{3}\\b|[A-Za-z0-9_+/=-]{32,}")

/**
 * The one PhoneSync of an app's process, whoever comes first: the app, which says its contract,
 * approvals and settings each time it asks, or the periodic job in a process the app did not
 * start, from what the app said last (sync/app.json). The app always has the last word.
 * [log]: hears why sync could not start (the app logs it with [failureWords]).
 */
class PhoneSyncHolder(private val log: (Throwable) -> Unit = {}, private val open: (PhoneSyncConfig, (() -> Map<String, String>)?, SyncedSettings?) -> PhoneSync) {
    private var one: PhoneSync? = null
    /** The keys could not be opened last time, and may be later: ask again. */
    @Volatile var later = false
        private set

    private fun said(dir: File) = File(dir, "app.json")

    private fun start(config: PhoneSyncConfig, approvals: (() -> Map<String, String>)?, settings: SyncedSettings?): PhoneSync? = try {
        open(config, approvals, settings).also { one = it; later = false }
    } catch (e: Exception) { later = true; log(e); null }

    @Synchronized
    fun app(config: PhoneSyncConfig, appName: String, approvals: () -> Map<String, String>, settings: SyncedSettings? = null): PhoneSync? {
        runCatching {
            config.dir.mkdirs()
            val contract = linkedMapOf("settings" to config.syncedSettings.map { linkedMapOf("key" to it) })
            said(config.dir).writeText(Json.stringify(linkedMapOf("app" to config.app, "appName" to appName, "local" to config.localSettings, "contract" to contract)))
        }.onFailure(log)
        one?.let { it.appSays(config, approvals, settings); return it }
        return start(config, approvals, settings)
    }

    /** [name]: how other devices list this phone, from the app's name. null: the app never set sync up, or [later]. */
    @Suppress("UNCHECKED_CAST")
    @Synchronized
    fun job(dir: File, packs: File?, name: (String) -> String): PhoneSync? {
        one?.let { return it }
        later = false
        if (!said(dir).isFile) return null
        val m = runCatching { Json.parse(said(dir).readText()) as? Map<*, *> }.onFailure(log).getOrNull() ?: return null
        val app = m["app"] as? String ?: return null
        val local = (m["local"] as? List<*>).orEmpty().filterIsInstance<String>()
        return start(PhoneSyncConfig(dir, packs, app, name(m["appName"] as? String ?: app), "phone", local, m["contract"] as? Map<String, Any?>), null, null)
    }
}

/**
 * Where a phone keeps sync: the app's no backup folder, which Android leaves out of every backup
 * and every transfer to a new phone, whatever the app's own rules say. The keys are of use on
 * this phone only. A kit before this kept it in files/sync: moved once.
 */
fun syncFolder(files: File, noBackup: File): File {
    val dir = File(noBackup, "sync")
    val old = File(files, "sync")
    if (!dir.exists() && File(old, "device.sealed").isFile && !old.renameTo(dir)) return old
    return dir
}

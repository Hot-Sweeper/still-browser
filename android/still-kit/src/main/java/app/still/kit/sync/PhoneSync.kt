// Still sync on a phone (plans/HOME-SYNC.md, Phones): the asker. A phone never listens; it
// asks the person's computers (their one still-sync service each, behind `tailscale serve`)
// when the app opens, after a change, and from a cheap periodic job while Home is on.
//
// Each Still app on a phone is its own device ("Still Music on Pixel"): its own keys in its
// private sync folder (sealed with a Keystore key on Android), its own records, connected once.
// peers.json and store.json name the device they belong to: beside other keys (the app's data
// moved to a new phone) they count for nothing, and the phone says it is not connected. One that
// is no JSON any more goes aside (.broken); without peers.json the phone says so too.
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
import app.still.kit.packs.JsonError
import app.still.kit.packs.Own
import app.still.kit.packs.PackZip
import app.still.kit.packs.StillPacks
import app.still.kit.packs.copyJson
import kotlinx.coroutines.CancellationException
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
 * service's words, plus not-found for a name that does not answer; disconnected: this phone was
 * Disconnected on another device; they-disconnected: that computer was, and has to come back with
 * new keys first). [name] is what the other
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
    /** This phone was Disconnected on another device: Connect, and Try again there, makes it new keys. */
    val disconnected: Boolean = false,
    /** The periodic job has work: Home on, or a Disconnect the other device has not confirmed. */
    val job: Boolean = false,
    /** Not connected: the devices of before belong to other keys (the app's data moved to this phone). */
    val moved: Boolean = false,
    /** Devices that need Connect again because this phone got new keys, by name. */
    val again: List<String> = emptyList(),
    /** Not connected: the list of devices was damaged on this phone. */
    val lost: Boolean = false,
    /** Pack files wait because those here take all the room there is for them. */
    val full: Boolean = false,
    /** Why sync stands still here: "list" (state.json is damaged), "disk" (it is full), "files" (they cannot be written). */
    val trouble: List<String> = emptyList(),
    /** Packs whose file came from no device though they were asked since, id to name: they would wait for good ([PhoneSync.removeMissing]). */
    val missing: List<Pair<String, String>> = emptyList(),
)

/** What a pack file is, checked exactly as a dropped file: its id, fingerprint, modules, name and option keys, or refused. */
class PackCheck(val id: String? = null, val fingerprint: String? = null, val modules: Boolean = false, val name: String? = null, val options: List<String> = emptyList()) {
    /** The fingerprint names a file on this phone: only 64 hex letters, never a path. */
    val ok get() = id != null && fingerprint != null && SHA.matches(fingerprint)
    internal companion object { val SHA = Regex("^[0-9a-f]{64}$") }
}

/**
 * [dir]: the app's files/sync. [packs]: its files/packs (null: no packs). [name]: how the other
 * devices list it ("Still Music on Pixel"). [contract]: the app's contract; of what the person set
 * (settings, layouts, gestures and keys) only what it offers and does not mark `local: true`
 * syncs, so without one all of it stays here. [localSettings]: more setting keys that stay here.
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
    /** What of a person's own choices syncs, and which values are taken (packs/Own.kt). null: nothing. */
    val own: Own? by lazy { Own.of(contract, localSettings) }
    /** The setting keys that sync. */
    val syncedSettings: Set<String> get() = own?.paths.orEmpty().filter { it.startsWith("setting/") }.map { it.substring(8) }.toSet()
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
    /** Where the packs folder is written and the app is asked: the app's main thread, where its engine writes too. */
    private val folderContext: CoroutineDispatcher = Dispatchers.IO,
    private val io: CoroutineDispatcher = Dispatchers.IO,
    /** Plain http hosts a test allows (127.0.0.1, the emulator's 10.0.2.2). A release build has none ([debugHosts]). */
    private val testHosts: Set<String> = emptySet(),
    private val maxFiles: Long = MAX_FILES,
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
        /** Another device's own files cannot be written: its answer names the error (ENOSPC, EROFS). */
        private val DISK = Regex("^E[A-Z]+$")
        private const val DAY_MS = 24 * 3600_000L
        /** Pack files kept here: past this no more are taken from other devices. */
        const val MAX_FILES = 1024L * 1024 * 1024
        /** One sync moves pack files no longer than this; the next one goes on. */
        private const val FILES_MS = 10 * 60 * 1000L
        /** Rounds one sync may take: what only joined after hearing from the other goes out in the next. */
        private const val ROUNDS = 3
        /** A pack file nobody names stays this long: the app may be about to name it. */
        private const val UNNAMED_MS = 10 * 60 * 1000L
        /** A pack file not here this long after it was first missed, and after another sync, is said to be missing. */
        private const val MISSING_MS = 10 * 60 * 1000L
        /** What a stop in the middle of a write leaves behind goes after this long. */
        private const val TMP_MS = 3600_000L
        private val TMP = Regex("^\\..+\\.[0-9]+\\.tmp$")
        private fun newCount() = ByteArray(8).also { java.security.SecureRandom().nextBytes(it) }.joinToString("") { "%02x".format(it) }
        /** Tries at the app's folder in one step, when the app writes meanwhile. */
        private const val TRIES = 3

        fun defaultCheck(app: String): (ByteArray) -> PackCheck = { bytes ->
            try {
                val r = StillPacks(app).add(bytes, "sync")
                if (!r.ok) PackCheck() else PackCheck(r.id, r.fingerprint, r.modules, r.name, optionsOf(bytes))
            } catch (_: Exception) { PackCheck() }
        }

        private fun optionsOf(zip: ByteArray): List<String> {
            val m = Json.parse(String(PackZip.normalise(PackZip.read(zip)).getValue("still-pack.json"), Charsets.UTF_8).removePrefix("\uFEFF")) as? Map<*, *>
            return (m?.get("options") as? List<*>).orEmpty().mapNotNull { (it as? Map<*, *>)?.get("key") as? String }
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
        val shut = File(config.dir, "shut.json")
        val settings = File(config.dir, "settings.json")
    }

    private val scope = CoroutineScope(SupervisorJob() + io)
    /** What this phone keeps, one step at a time. Never held while the network answers: a Disconnect waits for no other device. */
    private val lock = Mutex()
    /** One sync at a time, across the network. Taken before [lock], never inside it. */
    private val turn = Mutex()
    /** One word of a Disconnect at a time, across the network. Taken before [lock], never inside it. */
    private val telling = Mutex()
    private val _status = MutableStateFlow(PhoneSyncStatus())
    val status: StateFlow<PhoneSyncStatus> = _status

    private lateinit var me: DeviceKeys
    private val peers = LinkedHashMap<String, MutableMap<String, Any?>>() // id -> { name, kind, x, s, url, theirs, mine, lastSync, paired }
    private var store = SyncStore(id = newCount())
    private lateinit var clock: SyncClock
    private var lastSync = 0L
    private var need = listOf<String>()
    private var since = mapOf<String, Long>() // sha256 -> when this phone began to wait for that file
    /**
     * The devices the person Disconnected on this phone: id -> { name, x, s, at, sig }, with the word as
     * it was signed then. They stay out whatever keys this phone has ([vouch]), so they are kept apart
     * from everything that belongs to its keys.
     */
    private val shut = LinkedHashMap<String, Map<String, Any?>>()
    /** Why nothing goes on here: this phone's own files, and the app's folder ([PhoneSyncStatus.trouble]). */
    private var stuckOwn: String? = null
    private var stuckFolder: String? = null
    private val checked = LinkedHashMap<String, MutableMap<String, Any?>>() // sha256 -> { id, fingerprint, modules, name, options, arrived or other (not the pack its record names) } or { refused }
    private var held = HeldRemovals(emptyList(), emptyList(), null)
    private var locked = listOf<String>()
    private var home = false
    /** The app's folder as this phone last left it (StillSync.diffPacksState and diffOwn): what the person changed since is told against this. */
    private class Base(val packs: StillSync.PacksBase? = null, val own: Map<String, Any?>? = null)
    private var base = Base()
    private val errors = LinkedHashMap<String, String>()
    private val pending: MutableMap<String, MutableMap<String, Any?>> = java.util.concurrent.ConcurrentHashMap() // id -> { name, until, tries, next }
    /** Disconnected here, not confirmed by the other device yet: id -> { as (whose keys it knows), name, x, s, url, since, tries, last, next }. */
    private val leaving: MutableMap<String, MutableMap<String, Any?>> = java.util.concurrent.ConcurrentHashMap()
    /** This phone's keys from before it got new ones, kept only while [leaving] still needs them. */
    private val formers = LinkedHashMap<String, DeviceKeys>()
    private val again = LinkedHashMap<String, String>() // id -> name: need Connect again after new keys
    private var moved = false
    private var lost = false
    private var full = false
    private var approved: Map<String, String> = emptyMap() // what the app said last
    private var planned: Job? = null
    private var connectState: ConnectState? = null
    private var asking: Asking? = null
    private var syncing = false

    /* ------------------------------------------------------------ files */

    @Suppress("UNCHECKED_CAST")
    /** This phone's own file, null when there is none. No JSON any more (a broken disk) is as good as none: it goes aside. One that cannot be read right now throws: its content may be fine. */
    private fun readJson(f: File): Map<String, Any?>? {
        if (!f.isFile) return null
        val text = f.readText()
        (try { Json.parse(text) } catch (_: JsonError) { null } as? Map<String, Any?>)?.let { return it }
        f.renameTo(File(f.parentFile, "${f.name}.broken"))
        if (f == files.peers) lost = true
        return null
    }

    private fun writeAtomic(f: File, bytes: ByteArray) {
        f.parentFile?.mkdirs()
        val tmp = File(f.parentFile, ".${f.name}.${System.nanoTime()}.tmp")
        try { java.io.FileOutputStream(tmp).use { o -> o.write(bytes); o.fd.sync() } } catch (e: java.io.IOException) { tmp.delete(); throw e }
        if (!tmp.renameTo(f)) { f.delete(); if (!tmp.renameTo(f)) { tmp.delete(); throw java.io.IOException("could not write ${f.name}") } }
        // The name too, so it is there after the power goes. Not every system syncs a folder.
        runCatching { java.nio.channels.FileChannel.open(f.parentFile!!.toPath(), java.nio.file.StandardOpenOption.READ).use { it.force(true) } }
    }
    /** Files a stop in the middle of a write left behind. */
    private fun sweep(dir: File?) {
        for (f in dir?.listFiles().orEmpty()) if (TMP.matches(f.name) && System.currentTimeMillis() - f.lastModified() > TMP_MS) f.delete()
    }
    private val wrote = java.util.concurrent.ConcurrentHashMap<File, String>()
    /** Written only when it is not what was written last. */
    private fun writeJson(f: File, v: Any?) {
        val bytes = (Json.stringify(v) + "\n").toByteArray()
        val sha = PackZip.sha256(bytes)
        if (wrote[f] == sha && f.isFile) return
        wrote.remove(f)
        writeAtomic(f, bytes)
        wrote[f] = sha
    }

    private fun num(v: Any?) = (v as? Number)?.toLong() ?: 0L

    /** A sealed file's secrets; null when there is none or it is proven unusable. A Keystore that does not answer: [KeysLater], the file stays. */
    private fun unseal(f: File): Map<*, *>? {
        if (!f.exists()) return null
        val plain = try { box.open(f.readBytes()) } catch (_: KeysGone) { return null } catch (e: Exception) { throw KeysLater(e) }
        return try { Json.parse(String(plain)) as? Map<*, *> } catch (_: Exception) { null }
    }

    @Suppress("UNCHECKED_CAST")
    private fun load() {
        readJson(files.shut)?.forEach { (id, d) -> if (Stamp.isDeviceId(id) && d is Map<*, *> && key32(d["x"]) && key32(d["s"]) && d["name"] is String) shut[id] = d as Map<String, Any?> }
        val opened = unseal(files.device)?.let { DeviceKeys.of(it) }
        if (opened == null) newIdentity() else me = opened
        clock = SyncClock(me.id, now)
        val saved = readJson(files.store)
        val said = readJson(files.settings)
        home = said?.get("home") == true
        moved = said?.get("moved") == true
        if (said?.get("lost") == true) lost = true
        (said?.get("again") as? Map<*, *>)?.forEach { (id, n) -> if (id is String && n is String) again[id] = n }
        // Peers count only beside the keys they were connected with: a new phone that got this
        // app's files, but not its Keystore key, is another device and not connected.
        val kept = readJson(files.peers)
        val named = kept?.get("peers") as? Map<String, Any?>
        val list = named.orEmpty().filter { (id, p) -> Stamp.isDeviceId(id) && p is Map<*, *> }
        if (list.isNotEmpty() && kept?.get("device") != me.id) return forgetMoved()
        if (lost) saveSettings()
        for ((id, p) in list) peers[id] = LinkedHashMap(p as Map<String, Any?>)
        if (saved != null && saved["device"] == me.id) {
            store = SyncStore(num(saved["seq"]), id = store.id)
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
            need = (saved["need"] as? List<*>).orEmpty().filterIsInstance<String>()
            since = (saved["since"] as? Map<*, *>).orEmpty().entries.associate { it.key.toString() to num(it.value) }
            (saved["checked"] as? Map<*, *>)?.forEach { (sha, c) ->
                if (sha is String && c is Map<*, *> && (c["fingerprint"] as? String)?.let { SHA.matches(it) } != false) checked[sha] = LinkedHashMap(c as Map<String, Any?>)
            }
            (saved["held"] as? Map<*, *>)?.let { h -> held = HeldRemovals((h["ids"] as? List<*>).orEmpty().filterIsInstance<String>(), emptyList(), h["by"] as? String) }
            locked = (saved["locked"] as? List<*>).orEmpty().filterIsInstance<String>()
            (saved["base"] as? Map<*, *>)?.let { base = Base(StillSync.PacksBase.from(it["packs"]), it["own"] as? Map<String, Any?>) }
            approved = (saved["approved"] as? Map<*, *>).orEmpty().entries.filter { it.key is String && it.value is String }.associate { it.key as String to it.value as String }
        } else for (p in peers.values) p["theirs"] = "" // no records: all of them, from everyone, again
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
            "v" to 4.0, "device" to me.id, "seq" to store.seq.toDouble(), "clock" to linkedMapOf("l" to clock.state.l.toDouble(), "c" to clock.state.c.toDouble()),
            "lastSync" to lastSync.toDouble(), "need" to need, "since" to since.mapValues { it.value.toDouble() }, "checked" to checked,
            "held" to linkedMapOf("ids" to held.ids, "by" to held.by), "locked" to locked, "base" to linkedMapOf("packs" to base.packs?.json(), "own" to base.own), "approved" to approved, "records" to records,
        ))
    }
    private fun savePeers() = writeJson(files.peers, linkedMapOf("v" to 3.0, "device" to me.id, "peers" to peers))
    private fun savePending() = writeJson(files.pending, pending)
    private fun saveSettings() = writeJson(files.settings, linkedMapOf("home" to home, "moved" to moved, "lost" to lost, "again" to again))
    private fun saveLeaving() = writeJson(files.leaving, leaving)
    private fun saveShut() = writeJson(files.shut, shut)
    /** The former keys still needed, sealed as the device's own; the file goes with the last of them. */
    private fun saveFormers() {
        val used = leaving.values.map { it["as"] }.toSet()
        formers.keys.retainAll { it in used }
        if (formers.isEmpty()) files.former.delete()
        else writeAtomic(files.former, box.seal(Json.stringify(formers.mapValues { it.value.secrets() }).toByteArray()))
    }

    /**
     * The app speaks for itself: its contract and approvals count from now on, also
     * when the periodic job made this instance before the app was there.
     */
    fun appSays(config: PhoneSyncConfig, approvals: (() -> Map<String, String>)?) {
        this.config = config.copy(dir = this.config.dir, packs = this.config.packs)
        this.approvals = approvals
    }

    /* ------------------------------------------------------------ status */

    private fun publish() {
        try { publishNow() } catch (_: ConcurrentModificationException) { /* a step is changing it: the next publish shows it */ }
    }

    private fun publishNow() {
        val out = me.id in revoked() // said once, not beside each device
        val shown = peers.filterKeys { it !in pending }.map { (id, p) ->
            SyncDevice(id, p["name"] as? String ?: id, p["kind"] as? String ?: "computer", num(p["lastSync"]).takeIf { it > 0 }, errors[id].takeIf { !out })
        }
        val t = now()
        val late = pending.filter { (_, p) -> num(p["until"]) <= t || num(p["tries"]) > 0 }.map { (id, p) -> id to (p["name"] as String) } +
            leaving.filter { (id, l) -> num(l["tries"]) > 0 && !given(l) && id !in pending }.map { (id, l) -> id to (l["name"] as? String ?: id) }
        val byName = held.by?.let { b -> peers[b]?.get("name") as? String }
        _status.value = PhoneSyncStatus(
            device = me.id, home = home && shown.isNotEmpty(), devices = shown, connect = connectState,
            held = if (held.ids.isEmpty()) null else HeldRemovals(held.ids, held.ids.map { nameOf(it) }, byName),
            disconnecting = late, locked = locked, syncing = syncing, lastSync = lastSync.takeIf { it > 0 },
            disconnected = out,
            job = homeOn || pending.isNotEmpty() || leaving.values.any { !given(it) },
            moved = moved && shown.isEmpty(), again = again.values.toList(), lost = lost && shown.isEmpty(), full = full,
            trouble = listOfNotNull(stuckOwn, stuckFolder).distinct(), missing = missing().map { it to nameOf(it) },
        )
    }

    private fun nameOf(id: String) = checked.values.firstOrNull { it["id"] == id && it["name"] is String }?.get("name") as? String ?: id

    /* ------------------------------------------------------------ records */

    /** Every Disconnected device. */
    private fun revoked(): Set<String> = store.counted(mark).gone

    /**
     * The signed words that a device is Disconnected, as records, for that device (proof in
     * ui/sync/peer.mjs): the one there is, this phone's own when that is another's (the one that
     * made it may count for nothing there), and the one of its former keys, which that device may know.
     */
    private fun proof(id: String): List<Map<String, Any?>> {
        val path = key("device", id)
        val f = store.records[SyncStore.recordId(REVOKED)]?.fields?.get(path) ?: return emptyList()
        val words = arrayListOf(f)
        if (Stamp.parse(f.at)?.device != me.id) words += Field(f.v, clock.stamp(0)).let { it.copy(sig = sign(fieldMessage(REVOKED, "", path, it))) }
        shut[id]?.let { Field.from(mapOf("v" to mapOf("name" to it["name"]), "at" to it["at"], "sig" to it["sig"])) }?.takeIf { it.at != f.at && Stamp.parse(it.at)?.device != me.id }?.let { words += it }
        return words.map { linkedMapOf("type" to REVOKED, "key" to "", "fields" to mapOf(path to it.wire())) }
    }

    private fun words(records: Any?) = (records as? List<*>).orEmpty().take(8).filter { r -> (r as? Map<*, *>)?.let { it["type"] == REVOKED && it["key"] == "" && it["fields"] is Map<*, *> } == true }
    private fun takeProof(records: Any?) { store.take(mark, words(records), now(), check, { _, _, _, _ -> false }) }

    /**
     * Whether one this phone was connected to itself says so, also one the person Disconnected here: each on
     * its own then Disconnected the other. Not one Disconnected before this phone got its keys: it never met these.
     */
    private fun crossed(records: Any?): Boolean {
        val path = key("device", me.id)
        val met = store.records[SyncStore.recordId(DEVICES, me.id)]?.fields.orEmpty()
        return words(records).any { r ->
            val f = ((r as Map<*, *>)["fields"] as Map<*, *>)[path]?.let { Field.from(it) }?.takeIf { fieldOk(REVOKED, "", path, it) } ?: return@any false
            val who = Stamp.parse(f.at)?.device
            val by = met[who]?.v as? Map<*, *> ?: return@any false
            if (shut[who]?.let { Stamp.parse(it["at"] as? String ?: "")?.device != me.id } == true) return@any false
            check.signed(by["s"] as String, fieldMessage(REVOKED, "", path, f), f.sig ?: return@any false)
        }
    }

    /**
     * A computer says this phone was Disconnected: only new keys can come back, which the person
     * here decides. They cost this phone its connections, so while it has any the word must be a
     * signed one ([proof]), by a device that counts or one this phone was connected to itself. Any
     * other word counts once the person compared the six digits ([Asking]): then it is theirs, not
     * the device's.
     */
    private suspend fun isOld(records: Any?): Boolean {
        step(first = { takeProof(records) }) {}
        return me.id in revoked() || peers.isEmpty() || crossed(records)
    }

    /** A device revoked anywhere is forgotten here. */
    private fun forgetRevoked() {
        for (id in revoked()) { peers.remove(id); outgoing.remove(id); pending.remove(id) }
    }

    /** Connected, not Disconnected anywhere, and not about to be: asked again after every wait for the network. */
    private fun stillKnown(id: String, who: DeviceKeys) {
        if (me !== who || !peers.containsKey(id) || pending.containsKey(id) || id in revoked()) throw SyncError(403, "not-paired")
    }

    private fun sign(message: String) = SyncKeys.b64(me.sign(message.toByteArray()))

    /** This phone's own changes into the records, each signed. How many were new. */
    private fun say(type: String, key: String, changes: Map<String, Field>): Int =
        store.merge(type, key, changes.mapValues { (p, f) -> f.copy(sig = sign(fieldMessage(type, key, p, f))).wire() }).changed.size

    private fun packsRecord(): Map<String, Field> = store.records[SyncStore.recordId(PACKS_STATE)]?.fields ?: emptyMap()

    private fun key32(v: Any?) = v is String && SyncKeys.unb64(v)?.size == 32

    private val mark get() = SyncMe(me.id, me.public)
    private val check = object : SyncCheck {
        override fun signed(publicKey: String, message: String, sig: String): Boolean {
            return SyncKeys.verify(SyncKeys.unb64(publicKey) ?: return false, message.toByteArray(), SyncKeys.unb64(sig) ?: return false)
        }
        override fun idOf(x: String, s: String): String? = SyncKeys.deviceId(SyncKeys.unb64(x) ?: return null, SyncKeys.unb64(s) ?: return null)
    }

    /**
     * What this phone stands for, with the keys it has now: the devices it is connected to, with their
     * keys (the others take changes from those too), and those the person Disconnected here (with their
     * keys, so that also one who never met them knows whom it is about). Whatever is missing in the
     * records is said again: after new keys, a stop in the middle of them, or lost records.
     * What is said about devices counts by being there, whenever it was said, so it moves no clock
     * (stamp(0)): what the folder holds untold is told after it, and with its own time.
     */
    private fun vouch() {
        fun tell(type: String, k: String, path: String, v: Map<String, Any?>) { if (store.records[SyncStore.recordId(type, k)]?.fields?.containsKey(path) != true) say(type, k, mapOf(path to Field(v, clock.stamp(0)))) }
        for ((id, p) in peers + shut) tell(DEVICES, me.id, id, linkedMapOf("x" to p["x"], "s" to p["s"]))
        for ((id, d) in shut) tell(REVOKED, "", key("device", id), linkedMapOf("name" to d["name"]))
    }

    /** The person Disconnects this one here: kept apart from the keys and on disk, then the word itself. */
    private fun shutOut(id: String, them: Map<String, Any?>): Map<String, Field> {
        val path = key("device", id)
        val name = (them["name"] as? String ?: id).take(80)
        val f = Field(linkedMapOf("name" to name), clock.stamp(0))
        shut[id] = linkedMapOf("name" to name, "x" to them["x"], "s" to them["s"], "at" to f.at, "sig" to sign(fieldMessage(REVOKED, "", path, f)))
        saveShut()
        return mapOf(path to f)
    }

    /** What something here uses (ui/still-sync.js, usesOf): this app by its contract, and the packs this phone has or had. */
    private fun uses(): Uses = usesOf(
        contracts = config.own?.takeIf { packsDir != null }?.let { mapOf(config.app to it) }.orEmpty(),
        lists = if (packsDir != null) listOf(config.app) else emptyList(),
        packs = checked.values.filter { it["id"] is String && it["other"] != true }.associate { it["id"] as String to (it["options"] as? List<*>).orEmpty().filterIsInstance<String>() },
    )

    /* ------------------------------------------------------------ one step */

    /** What a step did. [all]: every record heard was taken or refused for good; [more]: something only this phone had was told, or put right. */
    private class Heard(val all: Boolean, val received: Int, val more: Boolean)

    /**
     * Everything that touches the records or the app's folder is one step, one at a time, always
     * in this order (as step in ui/sync/peer.mjs):
     *
     *   1  the folder is read; what the person changed goes into the records
     *   2  [hear]: what another device said goes into the records
     *   3  after a Disconnect, its values are this phone's own word, or gone
     *   4  the records are saved
     *   5  the folder gets what the records say; only then it counts as told
     *
     * A folder that cannot be read or written holds back 1, 3 and 5, never 2 and 4: a Disconnect
     * first of all is on this phone's disk. When the app wrote meanwhile, its change is told and
     * 5 is done again.
     *
     * Another device is heard only while its clock and this one agree ([sameTime]), and only then
     * a wrong time here is put right ([SyncStore.heal]).
     */
    private suspend fun <T> step(first: () -> Unit = {}, hear: ((Uses) -> SyncStore.Heard)? = null, confirm: List<String> = emptyList(), then: (Heard) -> T): T = lock.withLock {
        withContext(io) {
            var here = pull()
            val healed = hear != null && store.heal(mark, clock, now(), ::sign) > 0
            vouch()
            first()
            here?.let { tell(it) }
            val heard = hear?.invoke(uses())
            heard?.newest?.let { clock.receive(it) }
            forgetRevoked()
            // Something left the records: everyone is asked for everything once more.
            val dropped = here != null && store.settle(mark, uses(), ::sign) > 0
            if (dropped || healed) for (p in peers.values) p["theirs"] = ""
            val joined = here != null && hear != null && tell(here, join = true)
            var left = here?.let { bring(it, confirm) }
            val out = then(Heard(heard != null && !heard.waiting && !dropped && !healed, heard?.changed ?: 0, joined || healed))
            keep { saveStore(); savePeers() }
            for (i in 1..TRIES) {
                val l = left ?: break
                when (push(here!!, l)) {
                    null -> { // the app wrote meanwhile
                        here = pull() ?: break
                        tell(here)
                        left = bring(here, confirm)
                        saveStore()
                    }
                    true -> { base = l.base; stuckFolder = null; tidy(l.view); keep { saveStore() }; break }
                    false -> break // not written: the next step does it
                }
            }
            full = need.isNotEmpty() && filesFull()
            out
        }
    }

    /** This phone's own files, or why they cannot be written. */
    private fun keep(write: () -> Unit) {
        try { write() } catch (e: Exception) { stuckOwn = whyNot(e); throw e }
        stuckOwn = null
    }
    private fun whyNot(e: Throwable) = if (generateSequence(e) { it.cause }.take(5).any { it.message.orEmpty().let { m -> "No space left" in m || "ENOSPC" in m || "EDQUOT" in m || "quota" in m } }) "disk" else "files"

    /** What the person changed in the app's folder is told now, with its time, whoever is in reach and Home on or off. */
    private suspend fun note() { if (peers.isNotEmpty() || base.packs != null) { runCatching { step {} }; publish() } }

    private fun sameTime(t: Any?) { if (Math.abs(((t as? Number)?.toLong() ?: throw SyncError(502, "bad-answer")) - now()) > MAX_AHEAD_MS) throw SyncError(400, "clock-off") }

    /* ------------------------------------------------------------ the packs folder */

    private val packsDir get() = config.packs
    private fun packFile(fp: String) = File(File(packsDir, "files"), "$fp.stillpack")
    private val shaOf = HashMap<String, Triple<Long, Long, String>>() // fingerprint -> (size, mtime, sha256)

    /** Whether the pack files here take all the room they may. */
    private fun filesFull() = File(packsDir, "files").listFiles().orEmpty().sumOf { it.length() } >= maxFiles

    private fun fileSha(fp: String): String? {
        val f = packFile(fp)
        if (!f.isFile) return null
        shaOf[fp]?.let { (size, mtime, sha) -> if (size == f.length() && mtime == f.lastModified()) return sha }
        val sha = PackZip.sha256(try { f.readBytes() } catch (_: java.io.IOException) { return null })
        shaOf[fp] = Triple(f.length(), f.lastModified(), sha)
        return sha
    }

    /** Every file the app keeps, checked once. */
    private fun checkAll() {
        val dir = File(packsDir ?: return, "files")
        for (f in dir.listFiles().orEmpty()) {
            val fp = f.name.removeSuffix(".stillpack").takeIf { f.name.endsWith(".stillpack") && SHA.matches(it) } ?: continue
            val sha = fileSha(fp) ?: continue
            if (checked.containsKey(sha)) continue
            val c = checkPack(try { f.readBytes() } catch (_: java.io.IOException) { continue })
            checked[sha] = if (c.ok && c.fingerprint == fp) found(c) else linkedMapOf("refused" to true)
        }
    }

    private fun found(c: PackCheck): MutableMap<String, Any?> = linkedMapOf("id" to c.id, "fingerprint" to c.fingerprint, "modules" to c.modules, "name" to c.name, "options" to c.options)

    /** The files this phone has, by sha256: those it keeps, and those it took whose pack is here under its fingerprint. */
    private fun haveFiles(): List<String> {
        val out = LinkedHashSet<String>()
        for ((sha, c) in checked) {
            val fp = c["fingerprint"] as? String ?: continue
            if (c["refused"] != true && packFile(fp).isFile) out += sha
        }
        return out.sorted()
    }

    /** A file from another device: kept only with the right bytes, only when it passes the check, and only when it is the pack a record says it is. */
    private fun keepFile(sha: String, bytes: ByteArray): Boolean {
        if (PackZip.sha256(bytes) != sha) return false
        val c = checkPack(bytes)
        if (!c.ok) { checked[sha] = linkedMapOf("refused" to true); return false }
        checked[sha] = found(c)
        if (c.id !in StillSync.filesOf(packsRecord())[sha].orEmpty()) { checked.getValue(sha)["other"] = true; return false }
        val f = packFile(c.fingerprint!!)
        if (!f.isFile) { writeAtomic(f, bytes); checked.getValue(sha)["arrived"] = true }
        return true
    }

    /**
     * Pack files sync brought stay while a record, an installed pack or an Undo names them, then
     * they go ([UNNAMED_MS]), and with them what is known about them. What the app put there itself
     * is the app's to take away. [view]: the folder as this step left it.
     */
    private suspend fun tidy(view: Map<String, Any?>) {
        if (packsDir == null) return
        val said = packsRecord()
        val installs = (view["installed"] as? Map<*, *>).orEmpty().values + (view["removed"] as? List<*>).orEmpty().map { (it as? Map<*, *>)?.get("installed") }
        val named = StillSync.filesOf(said).keys + installs.mapNotNull { (it as? Map<*, *>)?.get("file") as? String }
        val kept = checked.filterKeys { it in named }.values.mapNotNullTo(HashSet()) { it["fingerprint"] as? String }
        val loose = checked.filter { (sha, c) -> sha !in named && c["arrived"] == true }.values.mapNotNull { it["fingerprint"] as? String }.filter { it !in kept && packFile(it).isFile }
        if (loose.isNotEmpty()) withContext(folderContext) {
            // Asked where the app's engine writes: what it names now stays.
            try {
                val real = stateFile().takeIf { it.isFile }?.let { Json.parse(it.readText()) as? Map<*, *> }.orEmpty()
                val used = ((real["installed"] as? Map<*, *>).orEmpty().values + (real["removed"] as? List<*>).orEmpty().flatMap { listOf(it, (it as? Map<*, *>)?.get("installed")) })
                    .mapNotNull { (it as? Map<*, *>)?.get("fingerprint") }
                for (fp in loose) packFile(fp).let { if (fp !in used && System.currentTimeMillis() - it.lastModified() > UNNAMED_MS) it.delete() }
            } catch (_: Exception) { /* not readable now: the next step does it */ }
        }
        val there = File(packsDir, "files").listFiles().orEmpty().mapNotNullTo(HashSet()) { fileSha(it.name.removeSuffix(".stillpack")) }
        checked.entries.removeAll { (sha, c) ->
            sha !in named && sha !in there && (c["fingerprint"] as? String)?.let { packFile(it).isFile } != true && (c["id"] as? String)?.let { said.containsKey(key("pack", it)) } != true
        }
    }

    /**
     * The app's folder as a step read it. [text]: state.json, null when there is none; [real]: it,
     * read; [view]: what of it the records speak, installed packs by file (sha256); [skipped]:
     * installed packs whose file cannot be read here.
     */
    private class Folder(val text: String?, val real: Map<String, Any?>, val view: Map<String, Any?>, val skipped: Set<String>) {
        /** The person's own, or null while the app has said nothing yet. */
        val user get() = real["user"] as? Map<*, *>
    }
    /** What the records make of it: the view, the person's own (null: nothing of it syncs), and the base once it is written. */
    private class Left(val view: Map<String, Any?>, val user: Map<String, Any?>?, val base: Base)

    private fun stateFile() = File(packsDir, "state.json")
    /** When the app's folder was last written: a change found in it was made then, however late it is found. */
    private var changedAt = Long.MAX_VALUE

    /** The app's folder, or null while its state.json cannot be read or makes no sense: then nothing of it takes part. */
    @Suppress("UNCHECKED_CAST")
    private fun pull(): Folder? {
        if (packsDir == null) return Folder(null, emptyMap(), emptyMap(), emptySet())
        val text: String?
        val real: Map<String, Any?>
        val at: Long
        try {
            at = stateFile().lastModified() // before it is read: what is written meanwhile is a later change
            text = stateFile().takeIf { it.exists() }?.readText()
            real = if (text.isNullOrBlank()) emptyMap() else Json.parse(text) as? Map<String, Any?> ?: throw JsonError("no object")
            checkAll()
        } catch (e: Exception) { stuckFolder = if (e is JsonError) "list" else whyNot(e); return null }
        changedAt = if (at > 0) at else Long.MAX_VALUE
        val record = packsRecord()
        val installed = LinkedHashMap<String, Any?>()
        val skipped = HashSet<String>()
        for ((id, r0) in (real["installed"] as? Map<String, Any?>).orEmpty()) {
            val r = r0 as? Map<*, *> ?: continue
            val fp = (r["fingerprint"] as? String)?.takeIf { SHA.matches(it) }
            // The record's file when it is this very pack (the app may keep another copy of it).
            val said = (record[key("pack", id)]?.takeIf { it.live }?.v as? Map<*, *>)?.get("file") as? String
            val file = fp?.let { said?.takeIf { s -> checked[s]?.get("fingerprint") == fp && packFile(fp).isFile } ?: fileSha(fp) }?.takeIf { checked[it]?.get("id") != null }
            if (file != null) installed[id] = linkedMapOf<String, Any?>("file" to file).also { m -> for (k in listOf("source", "added")) if (r.containsKey(k)) m[k] = copyJson(r[k]); m["fingerprint"] = fp }
            else {
                // A pack whose file is gone here is not a removal: it stays as this phone last had it.
                skipped += id
                (base.packs?.v?.get(key("pack", id)) as? Map<String, Any?>)?.let { had -> installed[id] = LinkedHashMap(copyJson(had) as Map<String, Any?>).also { it["fingerprint"] = r["fingerprint"] } }
            }
        }
        val mine = ((real["apps"] as? Map<*, *>)?.get(config.app) as? Map<*, *>).orEmpty()
        val list = LinkedHashMap<String, Any?>().also { a -> for (k in listOf("follow", "order", "packs")) if (mine.containsKey(k)) a[k] = copyJson(mine[k]) }
        val view = linkedMapOf<String, Any?>("v" to 1.0, "apps" to linkedMapOf(config.app to list), "installed" to installed, "removed" to ArrayList<Any?>())
        (real["shared"] as? Map<*, *>)?.let { view["shared"] = copyJson(it) }
        return Folder(text, real, view, skipped)
    }

    /** What the records say into state.json, written only when something changed; the app reads it again. null: the app wrote since [here] was read. */
    @Suppress("UNCHECKED_CAST")
    private suspend fun push(here: Folder, left: Left): Boolean? {
        if (packsDir == null) return true
        val prev = here.real
        val view = left.view
        val out = LinkedHashMap<String, Any?>(copyJson(prev) as Map<String, Any?>)
        out["v"] = 1.0
        view["shared"]?.let { out["shared"] = copyJson(it) }
        val installed = LinkedHashMap<String, Any?>()
        val had = (prev["installed"] as? Map<String, Any?>).orEmpty()
        val next = (view["installed"] as? Map<String, Any?>).orEmpty()
        for ((id, r0) in next) {
            val r = r0 as? Map<*, *> ?: continue
            val file = r["file"] as? String ?: continue
            val fp = (r["fingerprint"] as? String)?.takeIf { SHA.matches(it) && packFile(it).isFile }
                ?: (checked[file]?.get("fingerprint") as? String)?.takeIf { checked[file]?.get("refused") != true && packFile(it).isFile } ?: continue
            val rec = linkedMapOf<String, Any?>("fingerprint" to fp).also { m -> for (k in listOf("source", "added")) if (r.containsKey(k)) m[k] = copyJson(r[k]) }
            val before = had[id] as? Map<*, *>
            // New here, or another file than this phone had: it came from another device.
            installed[id] = if (before != null && before["fingerprint"] == fp) LinkedHashMap(copyJson(before) as Map<String, Any?>).also { it.putAll(rec) } else rec.also { it["arrived"] = true }
        }
        // Packs whose file cannot be read here: as they are, unless another device removed them.
        for (id in here.skipped) if (!installed.containsKey(id) && (next.containsKey(id) || (here.view["installed"] as Map<*, *>)[id] == null)) had[id]?.let { installed[id] = copyJson(it) }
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
        val mine = ((view["apps"] as? Map<*, *>)?.get(config.app) as? Map<*, *>).orEmpty()
        if (mine.isNotEmpty() || apps.containsKey(config.app)) apps[config.app] =
            LinkedHashMap<String, Any?>((apps[config.app] as? Map<String, Any?>).orEmpty().filterKeys { it !in listOf("follow", "order", "packs") }).also { it.putAll(copyJson(mine) as Map<String, Any?>) }
        out["apps"] = apps
        left.user?.let { out["user"] = copyJson(it) }
        if (canonical(out) == canonical(prev)) return true
        val text = Json.stringify(out)
        // Compare and swap where the app's engine writes too, so nothing of the app comes in between.
        return withContext(folderContext) {
            try {
                if (stateFile().takeIf { it.exists() }?.readText() != here.text) return@withContext null
                writeAtomic(stateFile(), text.toByteArray())
            } catch (e: Exception) { stuckFolder = whyNot(e); return@withContext false }
            try { onPacks() } catch (_: Exception) {}
            true
        }
    }

    /** The approvals that count now: the app's, or without it the last it said and every pack that is on here as it is. */
    private suspend fun approvedNow(view: Map<String, Any?>): Map<String, String> {
        val said = approvals?.let { ask -> withContext(folderContext) { runCatching { ask() }.getOrNull() } }
        if (said != null) { approved = LinkedHashMap(said); return approved }
        val out = LinkedHashMap(approved)
        val lists = listOf(view["shared"]) + (view["apps"] as? Map<*, *>).orEmpty().values
        val on = lists.flatMap { l -> ((l as? Map<*, *>)?.get("packs") as? Map<*, *>).orEmpty().entries.filter { (it.value as? Map<*, *>)?.get("on") == true }.map { it.key.toString() } }
        for (id in on) (((view["installed"] as? Map<*, *>)?.get(id) as? Map<*, *>)?.get("fingerprint") as? String)?.let { out[id] = it }
        return out
    }

    /** What the person changed in the app's folder, into the records. [join]: another device was heard, so what is fresh here joins. True when there was anything. */
    private fun tell(here: Folder, join: Boolean = false): Boolean {
        if (packsDir == null) return false
        // No state at all, or another mark: the app started anew (its file was gone or damaged), and so does all in it. Nothing was removed.
        val was = if (here.text.isNullOrBlank() || (base.own != null && here.user != null && base.own?.get("made") != here.user?.get("made"))) null else base.packs
        val p = StillSync.diffPacksState(packsRecord(), here.view, was, clock.stamp(changedAt), join)
        var told = say(PACKS_STATE, "", p.changes)
        val own = config.own?.let { own ->
            // No word of the app yet: all of it is fresh.
            val d = StillSync.diffOwn(StillSync.ownFields(store, config.app), here.user, base.own.takeIf { here.user != null }, clock.stamp(changedAt), own, join)
            for ((path, f) in d.changes) StillSync.ownRecord(config.app, path).let { (type, k, x) -> told += say(type, k, mapOf(x to f)) }
            d.base
        }
        base = Base(p.base, own)
        return told > 0
    }

    /** What the records say, for the app's folder. */
    @Suppress("UNCHECKED_CAST")
    private suspend fun bring(here: Folder, confirm: List<String>): Left {
        if (packsDir == null) return Left(here.view, null, base)
        val r = StillSync.applyPacksState(packsRecord(), here.view, base.packs?.lists.orEmpty(), haveFiles(), now(), confirm, checked, approvedNow(here.view), held.ids)
        need = r.need
        since = need.associateWith { since[it] ?: now() }
        val tomb = r.held.mapNotNull { packsRecord()[key("pack", it)] }.firstOrNull { it.gone }
        held = HeldRemovals(r.held, emptyList(), if (r.held.isNotEmpty()) Stamp.parse(tomb?.at)?.device else null)
        locked = r.locked
        val own = config.own?.let { own ->
            // Whoever makes the person's own first marks it (StillPacks does too).
            val user = LinkedHashMap(here.user.orEmpty() as Map<String, Any?>).also { if (it["made"] !is String) it["made"] = StillPacks.newMark() }
            StillSync.applyOwn(StillSync.ownFields(store, config.app), user, own, base.own)
        }
        return Left(r.state, own?.user, Base(r.base, own?.base))
    }

    /* ------------------------------------------------------------ sessions (Noise KK) */

    private class Session(val sid: String, val kOut: ByteArray, val kIn: ByteArray, var seq: Long = 0)
    private val outgoing: MutableMap<String, Session> = java.util.concurrent.ConcurrentHashMap()

    private fun urlOf(them: Map<String, Any?>) = SyncAddress.origin(them["url"] as? String, testHosts) ?: throw SyncError(404, "no-address")

    @Suppress("UNCHECKED_CAST")
    private fun postJson(url: String, step: String, body: Map<String, Any?>): Pair<Int, Map<String, Any?>> {
        val a = transport.send("$url$SYNC_API/$step", mapOf("content-type" to "application/json"), Json.stringify(body).toByteArray())
        val out = try { Json.parse(String(a.body)) as? Map<String, Any?> } catch (_: Exception) { null } ?: emptyMap()
        if (a.status !in 200..299) throw SyncError(a.status, out["error"] as? String ?: "refused", out)
        return a.status to out
    }

    /**
     * A step of a pairing. That one of the two is Disconnected is only ever this phone's own finding: checked here
     * ([isOld]), or said by the one whose code the people compared ([Asking]). Said by an answer alone, at whatever
     * step, it is a no like any other, as it would cost this phone its connections.
     */
    private fun say(url: String, step: String, body: Map<String, Any?>) = try { postJson(url, "pair/$step", body) } catch (e: SyncError) {
        throw if (e.code == "disconnected" || e.code == "they-disconnected") SyncError(403, "refused") else e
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
        if (a.status == 429) throw SyncError(429, "busy")
        val plain = try { CipherState.decrypt(s.kIn, seq, Pairing.t("still-res", "POST", path, s.sid, a.status.toString()), a.body) } catch (_: Exception) { throw SyncError(502, "not-sealed") }
        return HttpAnswer(a.status, plain)
    }

    /** A request to a connected device, in the session it has or a new one. Only while it still is connected. */
    private suspend fun call(id: String, who: DeviceKeys, route: String, body: ByteArray): HttpAnswer {
        for (fresh in listOf(false, true)) {
            val them = lock.withLock { stillKnown(id, who); LinkedHashMap(peers.getValue(id)) }
            if (fresh) outgoing.remove(id)
            withContext(io) {
                val s = outgoing[id] ?: session(urlOf(them), id, them["x"] as String, who).also { outgoing[id] = it }
                send(urlOf(them), s, route, body)
            }?.let { return it }
        }
        throw SyncError(401, "session")
    }

    /* ------------------------------------------------------------ sync */

    private fun cursorOf(v: Any?): String = if (v == null) "" else (v as? String)?.takeIf { Cursor.ok(it) } ?: throw SyncError(502, "bad-answer")

    /**
     * Sync with one connected device, both ways: records, then the pack files either side lacks
     * (sync in ui/sync/peer.mjs, where the messages are written down). Each side counts what it
     * takes in (seq); the one that takes says how far it got (have), so nothing it could not take
     * counts as taken: it comes again. Clocks more than ten minutes apart: nothing is said or taken.
     */
    private suspend fun syncWith(id: String): Int {
        var last = false
        while (true) try { return exchangeWith(id) } catch (e: SyncError) {
            // Asleep between a question and its answer: the times are apart, the clocks are not. Once more tells.
            if (e.code == "clock-off" && !last) { last = true; continue }
            if (e.code == "not-paired" && e.said["records"] != null) {
                step(first = { takeProof(e.said["records"]) }) {}
                if (me.id in revoked()) throw SyncError(403, "disconnected")
            }
            throw e
        }
    }

    private suspend fun exchangeWith(id: String, round: Int = 1): Int {
        val who = me
        class Out(val since: String, val from: Long, val seq: Long, val records: List<Map<String, Any?>>)
        val out = step(first = { if (me.id in revoked()) throw SyncError(403, "disconnected"); stillKnown(id, who) }) {
            val p = peers.getValue(id)
            val from = store.seqOf(p["mine"] as? String ?: "")
            Out((p["theirs"] as? String)?.takeIf { Cursor.ok(it) } ?: "", from, store.seq, store.changesSince(from))
        }
        val a = call(id, who, "exchange", Json.stringify(linkedMapOf("t" to now().toDouble(), "since" to out.since, "from" to store.cursor(out.from), "seq" to store.cursor(out.seq), "records" to out.records)).toByteArray())
        val res = withContext(io) { try { Json.parse(String(a.body)) as? Map<*, *> } catch (_: Exception) { null } } ?: emptyMap<String, Any?>()
        if (a.status != 200) throw SyncError(a.status, res["error"] as? String ?: "exchange")
        sameTime(res["t"])
        val have = cursorOf(res["have"]); val seq = cursorOf(res["seq"])
        val records = res["records"] as? List<*> ?: throw SyncError(502, "bad-answer")
        class In(val received: Int, val again: Boolean, val need: List<String>)
        val got = step(hear = { uses -> stillKnown(id, who); store.take(mark, records, now(), check, uses) }) { h ->
            val p = peers[id]
            if (p != null) {
                p["mine"] = have
                if (h.all && (p["theirs"] as? String ?: "") == out.since) p["theirs"] = seq
                p["lastSync"] = now().toDouble()
                lastSync = now()
            }
            In(h.received, p != null && round < ROUNDS && (h.more || store.seqOf(have) < out.from), if (p == null) emptyList() else need)
        }
        if (got.again) return got.received + exchangeWith(id, round + 1)
        // Files: fetch what this phone lacks, hand over what the other side asked for.
        var kept = 0
        val until = System.nanoTime() + FILES_MS * 1_000_000
        for (sha in got.need) {
            if (System.nanoTime() > until || withContext(io) { filesFull() }) break
            val f = call(id, who, "file/get/$sha", ByteArray(0))
            if (f.status == 200 && lock.withLock { withContext(io) { keepFile(sha, f.body) } }) kept++ // never kept: the wrong bytes, or a file that fails the check
        }
        for (sha in (res["want"] as? List<*>).orEmpty().filterIsInstance<String>().filter { SHA.matches(it) }.distinct()) {
            if (System.nanoTime() > until) break
            val bytes = lock.withLock { withContext(io) { (checked[sha]?.get("fingerprint") as? String)?.let { packFile(it) }?.takeIf { it.isFile }?.readBytes()?.takeIf { PackZip.sha256(it) == sha } } } ?: continue
            call(id, who, "file/put/$sha", bytes)
        }
        if (kept > 0) step {}
        return got.received
    }

    /** Sync with every connected device that answers. Nothing at all while Home is off. */
    suspend fun syncNow(): Boolean {
        if (!home || peers.isEmpty()) return false
        return turn.withLock {
            syncing = true
            publish()
            var any = false
            try {
                for (id in lock.withLock { peers.keys.filter { it !in pending } }) {
                    // Whatever a device answers, the next one gets its turn.
                    val e = try { syncWith(id); any = true; null } catch (e: CancellationException) { throw e } catch (e: Throwable) { when { e !is SyncError -> "unreachable"; DISK.matches(e.code) -> "cannot-save"; else -> e.code } }
                    // busy: it still answers this phone's last word; the next sync will do.
                    // This phone's own disk ([stuckOwn]) is no word about the other device.
                    lock.withLock { if (e == null || stuckOwn != null || !peers.containsKey(id)) errors.remove(id) else if (e != "busy") errors[id] = e }
                }
            } finally {
                syncing = false
                publish()
            }
            any
        }
    }

    /** Sync soon, from anywhere: after a change, when the app comes to the front. A Disconnect still to tell goes first, Home on or off. */
    fun syncSoon(): Job = scope.launch { note(); runCatching { tellLeaving(true) }; runCatching { syncNow() } }

    /** One round of the periodic job: what [syncSoon] does, waited for. */
    suspend fun runJob() { note(); tellLeaving(true); syncNow() }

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
        val ids = held.ids
        if (ids.isEmpty()) return
        // Kept: as if they were new here, so all of them is said again.
        step(first = { if (!remove) base.packs?.let { base = Base(StillSync.forgetPacks(it, ids), base.own) } }, confirm = if (remove) ids else emptyList()) {}
        publish()
        syncNow()
    }

    /** Packs that wait for a file no device brought. */
    private fun missing(): List<String> {
        if (full) return emptyList()
        val late = need.filter { sha -> peers.values.any { num(it["lastSync"]) > (since[sha] ?: Long.MAX_VALUE - MISSING_MS) + MISSING_MS } }
        if (late.isEmpty()) return emptyList()
        val named = StillSync.filesOf(packsRecord())
        return late.flatMap { named[it].orEmpty() }.distinct().sorted()
    }

    /** The person gives such a pack up: removed everywhere, as any other. */
    suspend fun removeMissing(id: String) {
        step(first = { if (id in missing()) say(PACKS_STATE, "", mapOf(key("pack", id) to Field(null, clock.stamp(), gone = true))) }, confirm = listOf(id)) {}
        publish()
        syncNow()
    }

    /* ------------------------------------------------------------ Connect (asking) */

    /**
     * The person's side of one pairing: the code to compare, then confirm or cancel. [old]: one of the
     * two is Disconnected at the other ("disconnected": this phone, "they-disconnected"), which the one
     * it is about cannot check: the codes are compared for that word, and nothing is connected by it.
     */
    inner class Asking(val code: String, val id: String, val name: String, val kind: String, internal val url: String, private val pairing: String, private val them: Map<String, Any?>, private val k: ByteArray, private val transcript: ByteArray, private val old: String? = null) {
        @Volatile var cancelled = false

        /** After the person pressed Connect here: waits up to two minutes for the other side. */
        suspend fun confirm(every: Long = 250, within: Long = PAIR_MS) {
            val until = System.currentTimeMillis() + within
            val proof = SyncKeys.b64(Pairing.proofAsker(k, transcript, old != null))
            while (true) {
                if (cancelled) throw SyncError(410, "cancelled")
                val (status, r) = withContext(io) { say(url, "confirm", linkedMapOf("pairing" to pairing, "proof" to proof)) }
                if (status == 200) {
                    if (!Pairing.same(SyncKeys.unb64(r["proof"] as? String ?: ""), Pairing.proofAnswerer(k, transcript, old != null))) throw SyncError(403, "not-them")
                    if (old != null) throw SyncError(403, old) // the codes were compared for that word alone
                    lock.withLock {
                        if (id in revoked()) throw SyncError(403, "they-disconnected") // here, while both screens showed the code
                        // It answered at the address of one here: that one has new keys now, and its old ones answer no more.
                        for (old in peers.filter { (k, p) -> k != id && p["url"] == url }.keys + id) { peers.remove(old); pending.remove(old); outgoing.remove(old); errors.remove(old) }
                        peers[id] = linkedMapOf("name" to name.take(80), "kind" to kind.take(20), "x" to them["x"], "s" to them["s"], "url" to url, "theirs" to "", "mine" to "", "lastSync" to 0.0, "paired" to now().toDouble())
                        leaving.remove(id)
                        again.entries.removeAll { it.key == id || it.value == name.take(80) }
                        moved = false; lost = false
                        withContext(io) { saveStore(); savePeers(); saveSettings(); savePending(); saveLeaving(); saveFormers() }
                    }
                    return
                }
                if (System.currentTimeMillis() > until) throw SyncError(408, "timeout")
                delay(every)
            }
        }
    }

    /** Ask the device showing Connect a device at [url] (an origin). */
    suspend fun ask(url: String): Asking = withContext(io) {
        var old: String? = null
        val hi = linkedMapOf<String, Any?>("id" to me.id, "name" to config.name, "kind" to config.kind, "x" to me.xB64, "s" to me.sB64)
        val (_, hello) = try { postJson(url, "pair/hello", hi) } catch (e: SyncError) {
            if (e.code != "disconnected" || isOld(e.said["records"])) throw e
            old = "disconnected"
            say(url, "hello", hi + ("old" to true))
        }
        val hx = hello["x"] as? String ?: ""; val hs = hello["s"] as? String ?: ""; val hid = hello["id"] as? String ?: ""
        if (!key32(hx) || !key32(hs) || SyncKeys.deviceId(SyncKeys.unb64(hx)!!, SyncKeys.unb64(hs)!!) != hid) throw SyncError(400, "bad-key")
        val pairing = hello["pairing"] as? String ?: throw SyncError(400, "bad-request")
        if (hid in revoked()) { // the other one needs new keys: it is told, and its person decides
            val taken = try { postJson(url, "pair/old", linkedMapOf("pairing" to pairing, "records" to proof(hid))); true } catch (e: SyncError) { e.code != "refused" } catch (_: java.io.IOException) { true }
            if (taken) throw SyncError(403, "they-disconnected")
            old = "they-disconnected"
        }
        // It still lists this phone under keys from before: it hears that Disconnect first, so it never keeps two entries.
        if (leaving[hid]?.let { it["as"] != me.id } == true) telling.withLock { leaving[hid]?.let { l -> word(hid, l, whoFor(l), emptyList(), url); heardIt(hid) } }
        val nI = Pairing.nonce()
        val (_, n) = say(url, "nonce", linkedMapOf<String, Any?>("pairing" to pairing, "nonce" to SyncKeys.b64(nI)).also { if (old == "they-disconnected") it["old"] = true })
        val nR = SyncKeys.unb64(n["nonce"] as? String ?: "") ?: throw SyncError(400, "bad-nonce")
        val them = PublicKeys(hx, hs)
        if (!Pairing.same(Pairing.commit(them, me.public, nR), SyncKeys.unb64(hello["commit"] as? String ?: ""))) throw SyncError(403, "commit")
        val k = Pairing.key(me.x, me.xB64, hx)
        Asking(Pairing.code(me.public, them, nI, nR), hid, (hello["name"] as? String) ?: "Device", (hello["kind"] as? String) ?: "computer", url, pairing,
            linkedMapOf("x" to hx, "s" to hs), k, Pairing.transcript(me.public, them, nI, nR), old)
    }

    /** The first address among [SyncAddress.candidates] that answers as a Still peer. */
    private fun find(typed: String): String? {
        for (url in SyncAddress.candidates(typed, runCatching { tailnet() }.getOrNull(), testHosts)) {
            val a = try { transport.send("$url$SYNC_API/hello", emptyMap(), null) } catch (_: Exception) { continue }
            val b = runCatching { Json.parse(String(a.body)) as? Map<*, *> }.getOrNull()
            if (a.status == 200 && b?.get("still") == "sync") return url
        }
        return null
    }

    private fun reasonOf(e: Throwable) = when ((e as? SyncError)?.status) {
        429 -> "busy"
        403 -> if (e is SyncError && e.code in listOf("disconnected", "they-disconnected")) e.code else "refused"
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
                // Disconnected on another device: this phone can only come back with new keys, made at Try again, once the person read what it costs.
                if (freshFor == url) lock.withLock { withContext(io) { fresh() }; freshFor = null } else if (me.id in revoked()) throw SyncError(403, "disconnected")
                val a = ask(url)
                if (connectState !== mine) { a.cancelled = true; return@launch }
                asking = a
                connectState = ConnectState("code", a.code, a.name, a.kind, host = SyncAddress.host(url))
            } catch (e: CancellationException) { throw e } catch (e: Throwable) {
                if (connectState === mine) connectState = failed(e, url, mine?.name)
            }
            publish()
        }.also { connectJob = it; it.start() }
    }

    private fun failed(e: Throwable, url: String?, name: String?): ConnectState {
        val why = reasonOf(e)
        // The computer knows this phone as Disconnected: Try again connects it as a new device.
        if (why == "disconnected") freshFor = url
        return ConnectState("failed", name = name, reason = why, others = if (why == "disconnected") peers.values.filter { it["url"] != url }.map { it["name"] as? String ?: "" } else emptyList())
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
            } catch (e: CancellationException) { throw e } catch (e: Throwable) {
                if (connectState === mine) connectState = failed(e, a.url, c.name)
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
     * ([PhoneSyncStatus.again]), and each is told to drop the old entry with the old keys. What stays:
     * the Disconnects the person made here ([shut]), those in their Undo window too, said again with
     * the new keys. Never those of others: one that is gone may have Disconnected good devices.
     */
    private fun fresh() {
        for ((id, p) in peers) { leave(id, p); if (pending.containsKey(id)) shutOut(id, p) else again[id] = p["name"] as? String ?: id }
        formers[me.id] = me
        saveLeaving(); saveFormers(); saveSettings()
        newIdentity()
        clock = SyncClock(me.id, now)
        peers.clear(); store = SyncStore(id = newCount()); checked.clear(); outgoing.clear(); pending.clear(); errors.clear()
        lastSync = 0; base = Base(); need = emptyList(); since = emptyMap(); held = HeldRemovals(emptyList(), emptyList(), null); locked = emptyList()
        vouch()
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
     * The window is over: the word to the device itself queued on disk before anything else, so
     * nothing after this can lose it, then the signed revocation into the records (the other
     * devices take it at their next sync) and the device out of the list. Only then it is told:
     * it reads nothing more from here, however long it takes to answer.
     */
    private suspend fun commit(id: String) {
        if (!pending.containsKey(id)) return
        try {
            step(first = {
                val them = peers[id]
                if (pending.containsKey(id) && them != null) {
                    leave(id, them)
                    saveLeaving()
                    if (id !in revoked()) say(REVOKED, "", shutOut(id, them)) // its own file first: a stop after it loses nothing, vouch says it
                }
            }) {}
            lock.withLock { errors.remove(id); pending.remove(id); withContext(io) { savePending() } }
        } catch (e: CancellationException) { throw e } catch (_: Exception) {
            lock.withLock {
                val name = pending[id]?.get("name") ?: leaving[id]?.get("name") ?: return@withLock
                val tries = num(pending[id]?.get("tries")) + 1
                // Not on disk yet: again soon. Here it is over already.
                pending[id] = linkedMapOf("name" to name, "until" to 0.0, "tries" to tries.toDouble(), "next" to (now() + RETRY_MS[minOf(tries.toInt() - 1, RETRY_MS.size - 1)]).toDouble())
                runCatching { withContext(io) { savePending() } }
            }
        }
        publish()
        tellLeaving()
        if (homeOn) scope.launch { runCatching { syncNow() } } // the revocation spreads to the other devices
    }

    private fun leave(id: String, p: Map<String, Any?>) {
        leaving[id] = linkedMapOf("as" to me.id, "name" to (p["name"] as? String ?: id).take(80), "x" to p["x"], "s" to p["s"], "url" to p["url"], "since" to now().toDouble(), "tries" to 0.0)
    }

    /** Tried for long enough: it stays on disk and is told when the person connects it again, but no timer and no job try any more. */
    private fun given(l: Map<String, Any?>) = now() - num(l["since"]) > LEAVE_DAYS * DAY_MS

    /** Tells one device it was Disconnected, with the keys it knows ([who]) and the signed word of it. Returns once it confirmed, or no longer knows this phone. Under [telling]. */
    private suspend fun word(id: String, l: Map<String, Any?>, who: DeviceKeys?, proof: List<Map<String, Any?>>, at: String? = null) = withContext(io) {
        if (who == null) return@withContext
        val url = at ?: urlOf(l)
        val s = try { session(url, id, l["x"] as String, who) } catch (e: SyncError) { if (e.status == 403 && e.code == "not-paired") return@withContext; throw e }
        val a = send(url, s, "disconnect", Json.stringify(linkedMapOf("records" to proof)).toByteArray()) ?: throw SyncError(401, "session")
        if (a.status != 200) throw SyncError(a.status, "disconnect")
    }

    private suspend fun heardIt(id: String) = lock.withLock { withContext(io) { leaving.remove(id); saveLeaving(); saveFormers() } }

    /**
     * Every Disconnect the other device has not confirmed, one try each when it is due: waits of
     * [LEAVE_RETRY_MS], for [LEAVE_DAYS] days. Home on or off: the person asked for it. [eager]
     * (the app comes to the front, the job): also before it is due, but once a minute at most.
     */
    private suspend fun tellLeaving(eager: Boolean = false) {
        for (id in leaving.keys.toList()) telling.withLock { tellOne(id, eager) }
        plan()
    }

    private suspend fun tellOne(id: String, eager: Boolean) {
        val l = leaving[id] ?: return
        val t = now()
        if (given(l) || (num(l["next"]) > t && !(eager && t - num(l["last"]) >= 60_000))) return
        try {
            val (who, said) = lock.withLock { whoFor(l) to proof(id) }
            word(id, l, who, said); heardIt(id)
        } catch (e: CancellationException) { throw e } catch (_: Throwable) {
            lock.withLock {
                val tries = num(l["tries"]) + 1
                l["tries"] = tries.toDouble()
                l["last"] = t.toDouble()
                l["next"] = (t + LEAVE_RETRY_MS[minOf(tries.toInt() - 1, LEAVE_RETRY_MS.size - 1)]).toDouble()
                runCatching { withContext(io) { saveLeaving() } }
            }
        }
        publish()
    }

    /** One timer, for the next Disconnect to do or to tell. */
    private fun plan() {
        planned?.cancel()
        val whenOf = { p: Map<String, Any?> -> maxOf(num(p["until"]), num(p["next"])) }
        val next = (pending.values.map(whenOf) + leaving.values.filter { !given(it) }.map(whenOf)).minOrNull() ?: return
        planned = scope.launch {
            delay(maxOf(20, next - now()))
            // On its own: a newer plan stops this timer, never the work it started.
            scope.launch {
                for ((id, p) in pending.entries.toList()) if (whenOf(p) <= now()) commit(id)
                tellLeaving()
            }
        }
    }

    // Last, when everything above is there: the first step may start at once.
    init {
        config.dir.mkdirs()
        for (d in listOf(config.dir, packsDir, packsDir?.let { File(it, "files") })) sweep(d)
        load()
        // From a stop in the middle: what this phone stands for counts before anything is asked.
        vouch()
        forgetRevoked()
        publish()
        plan()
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
 * The one PhoneSync of an app's process, whoever comes first: the app, which says its contract
 * and approvals each time it asks, or the periodic job in a process the app did not
 * start, from what the app said last (sync/app.json). The app always has the last word.
 * [log]: hears why sync could not start (the app logs it with [failureWords]).
 */
class PhoneSyncHolder(private val log: (Throwable) -> Unit = {}, private val open: (PhoneSyncConfig, (() -> Map<String, String>)?) -> PhoneSync) {
    private var one: PhoneSync? = null
    /** The keys could not be opened last time, and may be later: ask again. */
    @Volatile var later = false
        private set

    private fun said(dir: File) = File(dir, "app.json")

    private fun start(config: PhoneSyncConfig, approvals: (() -> Map<String, String>)?): PhoneSync? = try {
        open(config, approvals).also { one = it; later = false }
    } catch (e: Exception) { later = true; log(e); null }

    @Synchronized
    fun app(config: PhoneSyncConfig, appName: String, approvals: () -> Map<String, String>): PhoneSync? {
        runCatching {
            config.dir.mkdirs()
            said(config.dir).writeText(Json.stringify(linkedMapOf("app" to config.app, "appName" to appName, "local" to config.localSettings, "contract" to config.contract?.let { Own.declared(it) })))
        }.onFailure(log)
        one?.let { it.appSays(config, approvals); return it }
        return start(config, approvals)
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
        return start(PhoneSyncConfig(dir, packs, app, name(m["appName"] as? String ?: app), "phone", local, m["contract"] as? Map<String, Any?>), null)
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

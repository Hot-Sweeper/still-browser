// The one object an app talks to, as createPacks in ui/still-packs.js: the list, adding,
// removing with Undo, order, on or off, parts, options, Follow shared packs, your own
// changes, and the resolved look, layout, settings, images and sounds.
//
// The state is the same JSON as on the web (shared, apps, installed, removed, user), so
// sync can carry it. Pack files are kept apart, by fingerprint, as PACK-FORMAT.md's
// packs/ folder: files/<sha256>.stillpack and state.json. Plain Kotlin: the JVM tests
// drive it exactly as an app does.
package app.still.kit.packs

import java.io.File

/** Where the list and the pack files are kept. */
interface PackStore {
    fun loadState(): String?
    fun saveState(json: String)
    fun readPack(fingerprint: String): ByteArray?
    fun writePack(fingerprint: String, zip: ByteArray)
    fun deletePack(fingerprint: String)
    /** This phone's own yes to packs' modules ([Approvals]). Kept apart from the state: it never syncs and goes into no backup. */
    fun loadApprovals(): String?
    fun saveApprovals(json: String)
}

class MemoryPackStore : PackStore {
    private var state: String? = null
    private var approvals: String? = null
    override fun loadApprovals() = approvals
    override fun saveApprovals(json: String) { approvals = json }
    val packs = LinkedHashMap<String, ByteArray>()
    override fun loadState() = state
    override fun saveState(json: String) { state = json }
    override fun readPack(fingerprint: String) = packs[fingerprint]
    override fun writePack(fingerprint: String, zip: ByteArray) { packs[fingerprint] = zip }
    override fun deletePack(fingerprint: String) { packs.remove(fingerprint) }
}

/**
 * packs/state.json and packs/files/<sha256>.stillpack, written through a temp file and a rename.
 * [approvals]: a file outside what a backup carries to another phone (Context.noBackupFilesDir).
 */
class FolderPackStore(val dir: File, private val approvals: File = File(dir, "approvals.json")) : PackStore {
    override fun loadApprovals(): String? = approvals.takeIf { it.isFile }?.readText()
    override fun saveApprovals(json: String) = write(approvals, json.toByteArray())
    private val files = File(dir, "files")
    private val name = Regex("^[0-9a-f]{64}$")
    override fun loadState(): String? = File(dir, "state.json").takeIf { it.isFile }?.readText()
    override fun saveState(json: String) = write(File(dir, "state.json"), json.toByteArray())
    override fun readPack(fingerprint: String): ByteArray? = if (name.matches(fingerprint)) File(files, "$fingerprint.stillpack").takeIf { it.isFile }?.readBytes() else null
    override fun writePack(fingerprint: String, zip: ByteArray) { if (name.matches(fingerprint)) write(File(files, "$fingerprint.stillpack"), zip) }
    override fun deletePack(fingerprint: String) { if (name.matches(fingerprint)) File(files, "$fingerprint.stillpack").delete() }
    private fun write(f: File, bytes: ByteArray) {
        f.parentFile?.mkdirs()
        val tmp = File(f.parentFile, ".${f.name}.tmp")
        tmp.writeBytes(bytes)
        if (!tmp.renameTo(f)) { f.delete(); tmp.renameTo(f) }
    }
}

/** What only the device can check: woff2 fonts (the web page's deepChecks). */
interface PackChecks {
    /** Does the font have every letter of [letters]? null: this phone cannot read the file (a .woff2). */
    fun fontCovers(bytes: ByteArray, letters: String): Boolean?
}

class PacksEvent(val kind: String, val id: String?, val changed: List<String>)

class PartRow(val part: String, val title: String, val on: Boolean, val later: Boolean)
class ChoiceRow(val value: String, val title: String)
class OptionRow(
    val key: String, val type: String, val title: String, val line: String,
    val required: Boolean, val more: Boolean,
    val min: Double?, val max: Double?, val step: Double?, val unit: String?,
    val choices: List<ChoiceRow>?, val default: Any?,
    /** The value in use: the person's, or the default. */
    val value: Any?, val changed: Boolean,
    /** "Too faint on OLED, using Still's colour", when the colour it sets fell through. */
    val note: String?,
    /** A list option's parts. */
    val members: List<MemberRow>? = null,
)
/** A part of a list: [required] ones stay. */
class MemberRow(val value: String, val title: String, val required: Boolean)
/** One option of the layout in use as a settings row ([StillPacks.arrangement]): the value now, and the [usual] one without the person's own. */
class ArrangeRow(
    val key: String, val type: String, val title: String, val line: String,
    val choices: List<ChoiceRow>?, val members: List<MemberRow>?, val min: Double?, val max: Double?,
    val value: Any?, val usual: Any?, val from: String?, val changed: Boolean,
)
/** One gesture or key as a settings row ([StillPacks.gestures]). */
class GestureRow(val trigger: String, val title: String, val choices: List<ChoiceRow>, val value: String, val usual: String, val from: String, val changed: Boolean)
class PackRow(
    val id: String, val name: String, val version: String?, val author: String?, val description: String,
    val builtin: Boolean, val on: Boolean, val asked: Boolean, val canRemove: Boolean, val canMove: Boolean,
    val parts: List<PartRow>, val usedHere: Boolean, val options: List<OptionRow>,
    val left: List<LeftOut>, val notes: List<String>, val summary: String, val fingerprint: String?,
    /** Canvas, text and accent in the current theme, for the row's preview. */
    val swatches: List<String>,
    /** On this phone, but not in this app's list ([StillPacks.available]). */
    val available: Boolean = false,
    /** What a yes to its modules stands for ([PackZip.codePrint]); empty without modules. */
    val code: String = "",
)
class AddResult(
    val ok: Boolean, val reason: String? = null, val id: String? = null, val name: String? = null,
    val updated: Boolean = false, val on: Boolean = false, val summary: String = "",
    val left: List<LeftOut> = emptyList(), val notes: List<String> = emptyList(),
    /** Option keys the small sheet asks for before the pack turns on. */
    val required: List<String> = emptyList(), val fingerprint: String? = null, val modules: Boolean = false,
    /** The very same files were here already. */
    val same: Boolean = false,
    /** Undo: gone again, or, when it was here for another list, out of this one. */
    val undo: () -> Unit = {},
)
/** A module's place and the hosts it may reach, as the review sheet names them. */
class ModuleLine(val slot: String, val hosts: List<String>)
/** [StillPacks.inspect]: a pack read and checked but not added. [installed]: the version here now. */
class InspectResult(
    val ok: Boolean, val reason: String? = null, val id: String? = null, val name: String = "", val version: String = "", val author: String = "",
    val description: String = "", val modules: List<ModuleLine> = emptyList(), val fingerprint: String? = null, val summary: String = "",
    val left: List<LeftOut> = emptyList(), val installed: String? = null,
    /** What a yes to its modules stands for ([PackZip.codePrint]): the sheet shows it, [StillPacks.approve] takes it. */
    val code: String = "",
)
/** What the last yes on this phone did not cover yet. [first]: there was none. */
class NewSince(val slots: List<String>, val hosts: List<String>, val first: Boolean)
class RemovedPack(val id: String, val name: String, val at: Long)
class LayoutChoice(val name: String, val from: String, val options: Map<String, Any?>)
sealed class PackImage(val from: String) {
    class Svg(val svg: String, from: String) : PackImage(from)
    class Picture(val bytes: ByteArray, val type: String, from: String) : PackImage(from)
}
class PackSound(val bytes: ByteArray, val opus: Boolean, val from: String)
class PackFont(val bytes: ByteArray, val path: String, val from: String)

class StillPacks(
    val app: String = "still",
    appName: String? = null,
    form: String = "phone",
    val contract: Map<String, Any?>? = null,
    private val store: PackStore = MemoryPackStore(),
    /** The engine's words: en or de (PackWords.of). Fixed for the engine, like the web's createPacks. */
    val lang: String = "en",
    private val checks: PackChecks? = null,
    private val now: () -> Long = System::currentTimeMillis,
    /** An app's own lines: a subclass of PackWords; the language's words by default. */
    val words: PackWords = PackWords.of(lang),
) {
    val appName: String = appName ?: words.thisApp
    private val c = Contract.of(contract)
    private val ctx = PackContext(app, this.appName, contract, words = words)
    private val here = PackContext(app, this.appName, contract, installed = true, words = words) // for packs this phone has already
    private val still = PackValidator.validate(Look.STILL_PACK, emptyMap(), PackContext(app, this.appName, contract, builtin = true, words = words)).pack
    private val base = PackValidator.validate(Look.BASE_PACK, emptyMap(), PackContext(app, this.appName, contract, builtin = true, words = words)).pack
    private val listeners = LinkedHashSet<(PacksEvent) -> Unit>()
    private val state: MutableMap<String, Any?>
    /** [code]: what a yes to its modules stands for ([PackZip.codePrint]); empty without modules. */
    private class Body(val v: Validated, val files: PackFiles, val fingerprint: String, val code: String)
    private val bodies = LinkedHashMap<String, Body>()
    private val approvals = Approvals({ store.loadApprovals() }, { store.saveApprovals(it) })
    // Yes to exactly the files that are here, whether or not Modules is on.
    private fun approvedHere(id: String) = bodies[id].let { it != null && approvals.holds(id, it.fingerprint, it.code) }

    /** oled, dark or light: the theme in use, for option notes and swatches. */
    var theme: String? = null

    var form: String = form
        private set

    lateinit var resolved: Resolved
        private set

    init {
        state = LinkedHashMap()
        load()
        resolved = resolveNow()
    }

    /** state.json and the pack files as the store has them now. */
    private fun load() {
        state.clear()
        bodies.clear()
        var fresh = false
        var read = true // a file that cannot be read now is not written over just to mark it
        (try { store.loadState()?.let { Json.parse(it) } } catch (_: Exception) { read = false; null } as? MutableMap<*, *>)?.obj()?.let { state.putAll(it) }
        state["v"] = 1.0
        if (state["shared"] !is Map<*, *>) state["shared"] = linkedMapOf<String, Any?>("order" to mutableListOf<Any?>(Look.BASE_ID), "packs" to LinkedHashMap<String, Any?>())
        for (k in listOf("apps", "installed")) if (state[k] !is Map<*, *>) state[k] = LinkedHashMap<String, Any?>()
        if (state["removed"] !is List<*>) state["removed"] = ArrayList<Any?>()
        if (state["user"] !is Map<*, *>) state["user"] = linkedMapOf<String, Any?>("settings" to LinkedHashMap<String, Any?>(), "layout" to LinkedHashMap<String, Any?>())
        val user = state["user"].obj()
        if (user["settings"] !is Map<*, *>) user["settings"] = LinkedHashMap<String, Any?>()
        if (user["layout"] !is Map<*, *>) user["layout"] = LinkedHashMap<String, Any?>()
        for (k in listOf("arrange", "gestures")) if (user.containsKey(k) && user[k] !is Map<*, *>) user.remove(k)
        // Since when this file is, so one that starts anew never reads as a reset to sync.
        if (contract != null && user["made"] !is String) { user["made"] = newMark(); fresh = true }
        for ((id, rec) in installed().entries.toList()) {
            val b = rec.let { loadBody(it.obj()) }
            if (b == null) installed().remove(id) else { bodies[id] = b; approvals.keep(id, b.fingerprint, b.code) }
        }
        if (fresh && read) save()
    }

    /**
     * Read the store again: another writer changed it (sync brought another device's changes,
     * PhoneSync.onPacks). Listeners hear kind "sync" with what changed.
     */
    fun reload() { load(); emit("sync") }

    /* ------------------------------------------------------------ state */
    private fun installed() = state["installed"].obj()
    @Suppress("UNCHECKED_CAST")
    private fun removedList() = state["removed"] as MutableList<Any?>
    private fun userState() = state["user"].obj()
    private fun save() = store.saveState(Json.stringify(state))
    private fun mine(): MutableMap<String, Any?> = state["apps"].obj().getOrPut(app) { linkedMapOf<String, Any?>("follow" to true) }.obj()
    private fun current(): MutableMap<String, Any?> = if (mine()["follow"] != false) state["shared"].obj() else mine()
    private fun known(id: String) = id == Look.BASE_ID || bodies.containsKey(id)

    /**
     * A list has only the packs it was told about: switched on or off in it. Every other pack on
     * this phone (another app's own list, another device) is [available] here, never on by itself.
     */
    private fun told(id: String, l: Map<String, Any?> = current()) = id == Look.BASE_ID || (((l["packs"] as? Map<*, *>)?.get(id) as? Map<*, *>)?.get("on") is Boolean)

    private fun order(): List<String> {
        val out = LinkedHashSet<String>()
        for (id in (current()["order"] as? List<*>).orEmpty()) if (id is String && known(id) && told(id)) out += id
        for (id in bodies.keys + Look.BASE_ID) if (told(id)) out += id
        return out.toList()
    }
    private fun toTop(id: String) { current()["order"] = ArrayList<Any?>(listOf(id) + order().filter { it != id }) }

    /** What the list says about a pack, to read: what was not set reads as its default. */
    private fun entry(id: String): Map<String, Any?> {
        val e = (current()["packs"] as? Map<*, *>)?.get(id) as? Map<*, *>
        return linkedMapOf("on" to (e?.get("on") == true), "asked" to (e?.get("asked") == true),
            "parts" to ((e?.get("parts") as? MutableMap<*, *>) ?: LinkedHashMap<String, Any?>()), "options" to ((e?.get("options") as? MutableMap<*, *>) ?: LinkedHashMap<String, Any?>()))
    }
    /** The same to write: only what is set is kept, a default written down would count as a change. */
    private fun entryW(id: String): MutableMap<String, Any?> {
        val l = current()
        if (l["packs"] !is Map<*, *>) l["packs"] = LinkedHashMap<String, Any?>()
        val e = l["packs"].obj().getOrPut(id) { LinkedHashMap<String, Any?>() }.obj()
        for (k in listOf("parts", "options")) if (e[k] !is Map<*, *>) e[k] = LinkedHashMap<String, Any?>()
        return e
    }
    private fun parts(e: Map<String, Any?>): Map<String, Boolean> = e["parts"].obj().mapNotNull { (k, v) -> (v as? Boolean)?.let { k to it } }.toMap()

    private fun packOf(id: String): Pack? = when (id) {
        Look.BASE_ID -> base
        Look.STILL_ID -> still
        else -> bodies[id]?.v?.pack
    }

    private fun userPack(): Pack {
        val values = LinkedHashMap<String, Any?>()
        for ((k, v) in userState()["settings"].obj()) if (c.settings[k]?.let { fits(it, v) is Fit.Ok } == true) values[k] = v
        val lay = userState()["layout"].obj()[form] as? Map<*, *>
        val layouts = if (lay != null) listOf(linkedMapOf<String, Any?>("layout" to lay["layout"], "options" to ((lay["options"] as? Map<*, *>) ?: LinkedHashMap<String, Any?>()))) else emptyList()
        return Pack(1, "user", "", "", "", "", null, null, null, emptyMap(), emptyList(), emptyList(), emptyList(), layouts, listOf(linkedMapOf<String, Any?>("values" to values)), emptyList(), emptyList(), emptyList(), emptyList(), false)
    }

    private fun ownArrange(): Map<String, Any?> = (userState()["arrange"] as? Map<*, *>)?.get(form).let { (it as? MutableMap<*, *>)?.obj() } ?: emptyMap()
    private fun ownGestures(): Map<String, Any?> = (userState()["gestures"] as? MutableMap<*, *>)?.obj() ?: emptyMap()

    private fun stack(arrange: Boolean = true, gestures: Boolean = true): List<Layer> = buildList {
        add(Layer(userPack(), on = true, user = true, arrange = if (arrange) ownArrange() else emptyMap(), gestures = if (gestures) ownGestures() else emptyMap()))
        for (id in order()) {
            val e = entry(id)
            add(Layer(packOf(id)!!, on = e["on"] == true, parts = parts(e), options = e["options"].obj()))
        }
        add(Layer(still))
    }

    private fun resolveNow() = PackResolver.resolve(stack(), app, form, c, words)

    private fun emit(kind: String, id: String? = null) {
        val before = resolved
        resolved = resolveNow()
        val changed = ArrayList<String>()
        fun differ(a: Any?, b: Any?) = Json.stringify(a) != Json.stringify(b)
        if (differ(before.look.json(), resolved.look.json())) changed += "look"
        if (differ(before.layout.json(), resolved.layout.json())) changed += "layout"
        if (differ(before.settings.mapValues { it.value.json() }, resolved.settings.mapValues { it.value.json() })) changed += "settings"
        if (differ(before.gestures.mapValues { it.value.json() }, resolved.gestures.mapValues { it.value.json() })) changed += "gestures"
        fun places(r: Resolved) = r.backgrounds.mapValues { (_, m) -> m.mapValues { it.value?.json() } }
        if (differ(before.images.mapValues { it.value.json() }, resolved.images.mapValues { it.value.json() }) || differ(places(before), places(resolved))) changed += "images"
        if (differ(before.sounds.mapValues { it.value.json() }, resolved.sounds.mapValues { it.value.json() })) changed += "sounds"
        // A new version may keep its file names and bring other pictures, sounds or letters in them.
        if (kind == "update" || kind == "restore" || kind == "sync") {
            for (part in listOf("look", "images", "sounds")) if (part !in changed) changed += part
        }
        if (kind != "option" && kind != "start") changed += "list"
        if (kind == "option") changed += "options"
        val event = PacksEvent(kind, id, changed)
        for (fn in listeners.toList()) runCatching { fn(event) }
    }
    private fun commit(kind: String, id: String? = null) { save(); emit(kind, id) }

    /** Reads a pack kept by fingerprint; null when its file is gone or no longer valid. */
    private fun loadBody(rec: Map<String, Any?>): Body? = try {
        val fp = rec["fingerprint"] as String
        val files = PackZip.normalise(PackZip.read(store.readPack(fp)!!))
        val manifest = manifestOf(files)
        val v = PackValidator.validate(manifest, files, here)
        deepChecks(v, files)
        // A stored fingerprint is only a claim. For a pack with code it is worked out again, so a yes
        // never holds for files that changed on the disk.
        Body(v, files, if (v.pack.modules.isEmpty()) fp else PackZip.fingerprint(files), codeOf(v, manifest, files))
    } catch (_: Exception) { null }

    private fun codeOf(v: Validated, manifest: Any?, files: PackFiles) = if (v.pack.modules.isEmpty()) "" else PackZip.codePrint(manifest.obj(), files)
    private fun manifestOf(files: Map<String, ByteArray>): Any? = try {
        Json.parse(String(files.getValue("still-pack.json"), Charsets.UTF_8).removePrefix("﻿"))
    } catch (_: Exception) { refuse { it.badJson } }

    private fun deepChecks(v: Validated, files: Map<String, ByteArray>) {
        val ch = checks ?: return
        for (e in v.pack.look) {
            val t = e["type"] as? MutableMap<*, *> ?: continue
            for (k in t.remove("unchecked") as? List<*> ?: continue) {
                val file = t[k] as? String ?: continue
                val covers = runCatching { ch.fontCovers(files.getValue(file), PackZip.LETTERS) }.getOrNull()
                if (covers == true) continue
                t.remove(k)
                if (k == "font") t.remove("fontBold")
                v.dropped += LeftOutWords.of("look.type.$k", if (covers == null) words.fontUnread else words.fontLetters(null), if (covers == null) "read" else "letters", c, words, emptyMap())
            }
        }
    }

    /* -------------------------------------------------------------- api */

    /** phone or desktop: follows the layout the app is in. */
    fun setForm(f: String) { if (f != form && (f == "phone" || f == "desktop")) { form = f; emit("form") } }

    /** The list as the Packs page shows it, top first, Still last. */
    fun list(): List<PackRow> = order().map { rowOf(it) } +
        PackRow(Look.STILL_ID, still.name, null, null, PackText.of(still.description, lang), true, true, true, false, false, emptyList(), true, emptyList(), emptyList(), emptyList(), "", null, emptyList())

    /** Packs on this phone this list was never told about: rows like [list], all off. setOn(id, true) takes one into the list, at the top. */
    fun available(): List<PackRow> = bodies.keys.filter { !told(it) }.map { rowOf(it) }

    /** One pack's row, from the list or from what is [available]; null when it is not here. */
    fun row(id: String): PackRow? = if (known(id)) rowOf(id) else null

    /** "Look, Sounds (off) and 2 options": sounds are off until the person turns them on. */
    private fun summaryOf(v: Validated) = v.summary(form, parts(entry(v.pack.id))["sounds"] ?: Look.PART_ON.getValue("sounds"))

    /** Base in the words of this app: "The layout you know from other music apps, in Still's look". */
    private fun likeHere(): String? = PackText.of(c.layouts.firstOrNull { it.name == "base" && form in it.forms }?.like, lang).ifBlank { null }?.let(words::baseLike)

    private fun rowOf(id: String): PackRow {
        val p = packOf(id)!!
        val e = entry(id)
        val body = bodies[id]
        val has = PackValidator.partsHere(p, app, null)
        val ps = parts(e)
        val here = told(id)
        return PackRow(
            id, p.name, p.version, p.author, (if (id == Look.BASE_ID) likeHere() else null) ?: PackText.of(p.description, lang), p.builtin, e["on"] == true,
            e["asked"] == true || p.options.none { it.required }, !p.builtin && here, here,
            has.map { PartRow(it, words.part.getValue(it), ps[it] ?: Look.PART_ON.getValue(it), it == "modules") },
            has.isNotEmpty(), optionsOf(id),
            body?.v?.dropped?.toList() ?: emptyList(), (body?.v?.notes ?: emptyList()) + noteLines(id) + moduleNotes(id),
            body?.v?.let(::summaryOf) ?: "", body?.fingerprint, swatchesOf(p), available = !here, code = body?.code.orEmpty(),
        )
    }

    /** "Ember, Calm and Still": what is on, for the Packs row's note. */
    fun describe(): String = PackText.andList(
        order().filter { entry(it)["on"] == true && PackValidator.partsHere(packOf(it)!!, app, form).isNotEmpty() }.map { packOf(it)!!.name } + still.name,
        words.and,
    )

    /** A .stillpack (zip) as it arrived. */
    fun add(zip: ByteArray, source: String = "file"): AddResult = addWith(source, zip) {
        if (zip.size > PackLimits.TOTAL) refuse { it.packBig(PackLimits.TOTAL / (1024 * 1024)) }
        PackZip.read(zip)
    }
    /** An unpacked folder: path to bytes. */
    fun addFolder(files: Map<String, ByteArray>, source: String = "folder"): AddResult = addWith(source) { PackFiles().apply { putAll(files) } }
    /** A manifest alone (a pack of values only). */
    fun addManifest(manifest: Map<String, Any?>, source: String = "file"): AddResult = addWith(source) {
        PackFiles().apply { put("still-pack.json", Json.stringify(manifest).toByteArray()) }
    }

    /**
     * What a pack would be, without adding it: the review sheet's lines before a pack with code
     * is added (its modules' slots and the hosts they reach), and the version installed now.
     */
    fun inspect(zip: ByteArray): InspectResult = try {
        if (zip.size > PackLimits.TOTAL) refuse { it.packBig(PackLimits.TOTAL / (1024 * 1024)) }
        val files = PackZip.normalise(PackZip.read(zip))
        val manifest = manifestOf(files)
        val v = PackValidator.validate(manifest, files, ctx)
        about(v, PackZip.fingerprint(files), codeOf(v, manifest, files), bodies[v.pack.id]?.v?.pack?.version)
    } catch (err: PackError) {
        InspectResult(false, err.say(words))
    }
    private fun about(v: Validated, fp: String, code: String, installed: String?) = InspectResult(true, null, v.pack.id, v.pack.name, v.pack.version, v.pack.author, PackText.of(v.pack.description, lang),
        v.pack.modules.groupBy { it.slot }.map { (slot, its) -> ModuleLine(slot, its.flatMap { it.hosts }.distinct()) }, fp, summaryOf(v), v.dropped.toList(), installed, code)

    // [zip]: the file as it came, kept as it is, so what this phone shares or syncs is the very file it was given.
    private fun addWith(source: String, zip: ByteArray? = null, read: () -> PackFiles): AddResult {
        try {
            val files = PackZip.normalise(read())
            val manifest = manifestOf(files)
            val v = PackValidator.validate(manifest, files, ctx)
            deepChecks(v, files)
            val fp = PackZip.fingerprint(files)
            val id = v.pack.id
            val was = bodies.containsKey(id)
            val same = was && bodies[id]?.fingerprint == fp
            val old = installed()[id] as? Map<*, *>
            store.writePack(fp, zip ?: PackZip.write(files))
            val body = Body(v, files, fp, codeOf(v, manifest, files))
            bodies[id] = body
            approvals.keep(id, fp, body.code)
            installed()[id] = linkedMapOf<String, Any?>("fingerprint" to fp, "source" to source, "added" to ((old?.get("added") as? Number)?.toDouble() ?: now().toDouble()))
            (old?.get("fingerprint") as? String)?.let { if (it != fp) dropFileIfUnused(it) }
            removedList().removeAll { (it as? Map<*, *>)?.get("id") == id }
            // New to this list: at the top. (It may be on this phone for another app.)
            val fresh = !told(id)
            val e = entryW(id)
            val before = copyJson(e)
            // Option values carry over by key; a changed type goes back to its default.
            val opts = e["options"].obj()
            for (k in opts.keys.toList()) {
                val o = v.pack.options.firstOrNull { it.key == k }
                if (o == null || fits(o.spec, opts[k]) is Fit.Why) opts.remove(k)
            }
            // A pack with required options waits for its small sheet: it turns on when the
            // page calls setOn(id, true) after Continue.
            val required = optionsOf(id).filter { it.required }.map { it.key }
            val on = !(required.isNotEmpty() && e["asked"] != true)
            e["on"] = on
            if (on) e["asked"] = true
            if (fresh) toTop(id)
            commit(if (was && !fresh) "update" else "add", id)
            return AddResult(true, null, id, v.pack.name, was && !fresh, on, summaryOf(v), v.dropped.toList(), v.notes, if (on) emptyList() else required, fp, v.pack.modules.isNotEmpty(), same) {
                if (!was) remove(id)
                else if (fresh) { current()["packs"].obj()[id] = before; commit("on", id) }
            }
        } catch (err: PackError) {
            return AddResult(false, err.say(words))
        }
    }

    private fun dropFileIfUnused(fp: String) {
        val used = installed().values.any { (it as? Map<*, *>)?.get("fingerprint") == fp } ||
            removedList().any { ((it as? Map<*, *>)?.get("installed") as? Map<*, *>)?.get("fingerprint") == fp }
        if (!used) store.deletePack(fp)
    }

    /** How a list had a pack, for Undo; null when it was never told about it. */
    private fun snapshot(l: Map<String, Any?>, id: String): Map<String, Any?>? = ((l["packs"] as? Map<*, *>)?.get(id) as? Map<*, *>)?.let { e ->
        linkedMapOf("index" to maxOf(0, ((l["order"] as? List<*>) ?: emptyList<Any?>()).indexOf(id)).toDouble(), "entry" to copyJson(e))
    }

    /** Remove at once; Undo with [restore] for ten minutes. False when there is no such pack. */
    fun remove(id: String): Boolean {
        val body = bodies[id] ?: return false
        val lists = LinkedHashMap<String, Any?>()
        snapshot(state["shared"].obj(), id)?.let { lists["shared"] = it }
        for ((a, l) in state["apps"].obj()) if ((l as Map<*, *>).containsKey("order")) snapshot(l.obj(), id)?.let { lists[a] = it }
        removedList() += linkedMapOf("id" to id, "at" to now().toDouble(), "installed" to installed()[id], "lists" to lists, "name" to body.v.pack.name)
        installed().remove(id)
        bodies.remove(id)
        for (l in listOf(state["shared"]) + state["apps"].obj().values) {
            val m = l.obj()
            (m["order"] as? MutableList<*>)?.let { m["order"] = it.filterTo(ArrayList()) { x -> x != id } }
            (m["packs"] as? MutableMap<*, *>)?.remove(id)
        }
        commit("remove", id)
        return true
    }

    /** Packs removed in the last ten minutes. Older ones go, and their files with them. */
    fun removed(): List<RemovedPack> {
        val t = now()
        val gone = removedList().filter { t - asDouble((it as Map<*, *>)["at"]) >= Look.UNDO_MS }
        if (gone.isNotEmpty()) {
            removedList().removeAll(gone)
            for (r in gone) ((r as Map<*, *>)["installed"] as? Map<*, *>)?.get("fingerprint")?.let { dropFileIfUnused(it as String) }
            save()
        }
        return removedList().map { r -> (r as Map<*, *>).let { RemovedPack(it["id"] as String, it["name"] as String, asDouble(it["at"]).toLong()) } }
    }

    /** Undo a remove: the pack comes back at its place, with its options. */
    fun restore(id: String): Boolean {
        val r = removedList().firstOrNull { (it as Map<*, *>)["id"] == id }?.obj() ?: return false
        removedList().remove(r)
        val rec = r["installed"].obj()
        installed()[id] = rec
        val b = loadBody(rec)
        if (b == null) { installed().remove(id); save(); return false }
        bodies[id] = b
        for ((nm, snap0) in r["lists"].obj()) {
            val l = (if (nm == "shared") state["shared"] else state["apps"].obj()[nm])?.obj() ?: continue
            val snap = (snap0 as? MutableMap<*, *>)?.obj()?.takeIf { it["entry"] is Map<*, *> } ?: continue
            val ord = ((l["order"] as? List<*>).orEmpty()).filterTo(ArrayList<Any?>()) { it != id }
            l["order"] = ord
            ord.add(minOf(asDouble(snap["index"]).toInt(), ord.size), id)
            if (l["packs"] !is Map<*, *>) l["packs"] = LinkedHashMap<String, Any?>()
            l["packs"].obj()[id] = snap["entry"]
        }
        commit("restore", id)
        return true
    }

    /** Move a pack to a place in the list (0 is the top). Still stays last. */
    fun move(id: String, index: Int) {
        val ord = order()
        val from = ord.indexOf(id)
        if (from < 0) return
        val to = maxOf(0, minOf(ord.size - 1, index))
        if (to == from) return
        current()["order"] = ArrayList<Any?>(ord).apply { removeAt(from); add(to, id) }
        commit("order", id)
    }

    /** On or off in this list. Its code asks nobody here: a pack with modules counts at once, and only they wait. */
    fun setOn(id: String, on: Boolean) {
        if (!known(id)) return
        val fresh = !told(id)
        if (fresh && !on) return
        val e = entryW(id)
        e["on"] = on
        if (on) e["asked"] = true
        if (fresh) toTop(id)
        commit("on", id)
    }

    /* ----- modules: this phone's own yes (PACK-FORMAT.md, Packs with modules) */
    /** What the review sheet shows of a pack that is here and has modules, or null. */
    fun review(id: String): InspectResult? = bodies[id]?.takeIf { it.v.pack.modules.isNotEmpty() }?.let { about(it.v, it.fingerprint, it.code, it.v.pack.version) }
    /** What of it this phone never said yes to. */
    fun newSince(id: String): NewSince {
        val mods = bodies[id]?.v?.pack?.modules.orEmpty()
        val slots = mods.map { it.slot }.distinct(); val hosts = mods.flatMap { it.hosts }.distinct()
        val (hadSlots, hadHosts) = approvals.last(id) ?: return NewSince(slots, hosts, true)
        return NewSince(slots - hadSlots.toSet(), hosts - hadHosts.toSet(), false)
    }
    /**
     * The person's own yes on this phone, for exactly the code they were shown: [shown] is the
     * [InspectResult.code] of the [review] on the sheet. False, and nothing allowed, when the pack has
     * other code by now; then the question is asked again. Its
     * modules stay off with it: nothing in this kit runs them yet.
     */
    fun approve(id: String, shown: String): Boolean {
        val b = bodies[id] ?: return false
        if (b.v.pack.modules.isEmpty() || shown.isEmpty() || shown != b.code) return false
        approvals.approve(id, b.fingerprint, b.code, b.v.pack.modules, now(), off = true)
        commit("modules", id)
        return true
    }
    /** Forget this phone's yes. */
    fun revoke(id: String) { if (approvals.known(id)) { approvals.forget(id); commit("modules", id) } }
    /** Pack id to the fingerprint of the pack here, where this phone said yes to its code. Never synced. */
    fun approvals(): Map<String, String> = bodies.filterKeys(::approvedHere).mapValues { it.value.fingerprint }
    private fun moduleNotes(id: String): List<String> = when {
        // There is a yes here, but for other code than the pack has now.
        approvals.known(id) && !approvedHere(id) && bodies[id]?.v?.pack?.modules?.isNotEmpty() == true -> listOf(words.codeChanged)
        else -> emptyList()
    }

    fun setPart(id: String, part: String, on: Boolean) {
        if (!known(id) || part !in Look.PARTS || part == "modules") return
        entryW(id)["parts"].obj()[part] = on
        commit("part", id)
    }

    /** Change an option; an impossible value is refused with a reason (null when fine). */
    fun setOption(id: String, key: String, value: Any?): String? {
        val o = packOf(id)?.options?.firstOrNull { it.key == key } ?: return words.noOption
        val v = if (value is Number) value.toDouble() else value
        val r = fits(o.spec, v, words)
        if (r is Fit.Why) return r.why
        val opts = entryW(id)["options"].obj()
        // A list with what they hid, 24 names at most, as every kit takes one.
        opts[key] = if (o.type == "list") ArrayList<Any?>(Arrange.keepList(o.spec, v as List<*>, opts[key] as? List<*>).take(24)) else (r as Fit.Ok).value
        commit("option", id)
        return null
    }

    fun resetOption(id: String, key: String) { entryW(id)["options"].obj().remove(key); commit("option", id) }

    fun options(id: String): List<OptionRow> = optionsOf(id)

    /** Follow shared packs (on by default). Off: this app's own list, a copy. */
    var follow: Boolean
        get() = mine()["follow"] != false
        set(on) {
            val m = mine()
            if (on == (m["follow"] != false)) return
            if (on) { m.remove("order"); m.remove("packs"); m["follow"] = true }
            else { m["order"] = ArrayList<Any?>(order()); m["packs"] = copyJson(state["shared"].obj()["packs"] ?: LinkedHashMap<String, Any?>()); m["follow"] = false }
            commit("follow")
        }

    /** Your own changes win over every pack. null takes yours away. */
    fun setUserSetting(key: String, value: Any?) {
        val s = userState()["settings"].obj()
        if (value == null) s.remove(key) else s[key] = keepOwn(c.settings[key], if (value is Number) value.toDouble() else value, s[key])
        commit("user")
    }

    fun setUserLayout(layout: String?, options: Map<String, Any?> = emptyMap()) {
        val l = userState()["layout"].obj()
        if (layout == null) l.remove(form)
        else {
            val was = ((l[form] as? Map<*, *>)?.takeIf { it["layout"] == layout }?.get("options") as? Map<*, *>).orEmpty()
            val specs = c.layouts.firstOrNull { it.name == layout && form in it.forms }?.options.orEmpty()
            l[form] = linkedMapOf("layout" to layout, "options" to options.mapValuesTo(LinkedHashMap<String, Any?>()) { (k, v) -> keepOwn(specs[k], v, was[k]) })
        }
        commit("user")
    }

    /** A person's own value as it is kept: of a list also what they hid, so a part that comes later is told from it. */
    private fun keepOwn(spec: Spec?, value: Any?, was: Any?): Any? = if (spec?.type == "list" && value is List<*>) ArrayList<Any?>(Arrange.keepList(spec, value, was as? List<*>)) else value

    /** Your own arrangement of one option as it is kept, for an Undo that brings back all of it ([setLayoutOption] takes it), or null. */
    fun ownLayoutOption(key: String): Any? = ownArrange()[key]

    private fun layoutNow() = c.layouts.firstOrNull { it.name == resolved.layout.name && form in it.forms }

    /**
     * Your own arrangement: one option of the layout this app is in now (null takes it back).
     * It stays yours whichever pack picks the layout. A reason when it cannot be, else null.
     */
    fun setLayoutOption(key: String, value: Any?): String? {
        if (value == null) ((userState()["arrange"] as? Map<*, *>)?.get(form) as? MutableMap<*, *>)?.remove(key)
        else {
            val spec = layoutNow()?.options?.get(key) ?: return words.noLayoutOption(appName, key)
            val r = fits(spec, if (value is Number) value.toDouble() else value, words)
            if (r is Fit.Why) return r.why
            userState().getOrPut("arrange") { LinkedHashMap<String, Any?>() }.obj().getOrPut(form) { LinkedHashMap<String, Any?>() }.obj().let { it[key] = if (spec.type == "list") keepOwn(spec, value, it[key]) else (r as Fit.Ok).value }
        }
        commit("user")
        return null
    }

    /** The layout's options as rows, only those the app gave a title. */
    fun arrangement(): List<ArrangeRow> {
        val rows = layoutNow()?.options?.values.orEmpty().filter { it.title != null }
        if (rows.isEmpty()) return emptyList()
        val without = PackResolver.resolve(stack(arrange = false), app, form, c, words).layout.options
        fun name(o: Spec, v: String) = PackText.of(o.names[v], lang)
        return rows.map { o ->
            val now = resolved.layout.options[o.key]
            ArrangeRow(
                o.key!!, o.type, PackText.of(o.title, lang), PackText.of(o.line, lang),
                if (o.type == "choice") o.choices.orEmpty().map { ChoiceRow(tpl(it), name(o, tpl(it))) } else null,
                if (o.type == "list") o.members.orEmpty().map { MemberRow(it, name(o, it), it in o.required.orEmpty()) } else null,
                o.min, o.max, now?.value, without[o.key]?.value, now?.from, now?.from == "user" && ownArrange().containsKey(o.key),
            )
        }
    }

    /** What a trigger does now: the action's name, or null (nothing, or not offered here). */
    fun gesture(trigger: String): String? = (resolved.gestures[trigger]?.value as? String)?.takeIf { it != "none" }

    /** Your own choice for a trigger ("none" for nothing, null takes it back). A reason when it cannot be, else null. */
    fun setUserGesture(trigger: String, action: String?): String? {
        if (action == null) (userState()["gestures"] as? MutableMap<*, *>)?.remove(trigger)
        else {
            val g = c.gestures.firstOrNull { it.trigger == trigger && form in it.forms }
                ?: return if (Arrange.triggerKind(trigger) == "never") words.neverTrigger else words.noGesture(appName, trigger)
            if (action !in g.choices) return words.notOneOf(action, g.choices.joinToString(", "))
            userState().getOrPut("gestures") { LinkedHashMap<String, Any?>() }.obj()[trigger] = action
        }
        commit("user")
        return null
    }

    /** The gestures and keys the app offers in this form, as rows. */
    fun gestures(): List<GestureRow> {
        if (c.gestures.isEmpty()) return emptyList()
        val without = PackResolver.resolve(stack(gestures = false), app, form, c, words).gestures
        return c.gestures.filter { form in it.forms }.map { g ->
            val now = resolved.gestures.getValue(g.trigger)
            GestureRow(
                g.trigger, if (g.title != null) PackText.of(g.title, lang) else Arrange.triggerTitle(g.trigger, lang),
                g.choices.map { ChoiceRow(it, if (it == "none") PackText.of(Arrange.PLACES["none"], lang) else actionTitle(it)) },
                now.value as String, without.getValue(g.trigger).value as String, now.from, now.from == "user",
            )
        }
    }

    /** An action in the person's words, for a hint under the finger. */
    /** The slots with a name: this app's own, and those of the other Still apps. */
    val slotNames: Set<String> get() = c.slotTitles.keys + ModuleCheck.SLOT_NAMES.keys
    /** What this app calls one of its slots, quoted: "Section tabs"; an id made readable when its contract has no name for it. */
    fun slotTitle(slot: String): String {
        val part = slot.substringAfter('.').replace(Regex("([a-z0-9])([A-Z])"), "$1 $2").replace(Regex("[._-]+"), " ").lowercase().replaceFirstChar { it.uppercase() }
        return words.names.quote(PackText.of(c.slotTitles[slot] ?: ModuleCheck.SLOT_NAMES[slot], lang).ifEmpty { part })
    }
    fun actionTitle(name: String): String = PackText.of(c.actions[name]?.title, lang)

    /** The picture behind a page (background/<place>) in one theme, or null. In OLED only when a pack brings one for OLED. */
    fun background(place: String, context: String): PackImage.Picture? {
        val r = resolved.backgrounds[place]?.get(context) ?: return null
        val bytes = bodies[r.from]?.files?.get(r.path) ?: return null
        return PackImage.Picture(bytes, r.picture ?: "png", r.from)
    }

    /** How much canvas goes over that picture ([scrimFor]). */
    fun scrim(context: String, pixels: List<DoubleArray>): Double = scrimFor(resolved.look, context, pixels)
    fun mutedOnPicture(context: String): String = mutedOnPicture(resolved.look, context)

    fun layout(): LayoutChoice = LayoutChoice(resolved.layout.name, resolved.layout.from, resolved.layout.options.mapValues { it.value.value })
    fun setting(key: String): Any? = resolved.settings[key]?.value
    fun settings(): Map<String, Any?> = resolved.settings.mapValues { it.value.value }
    fun look(): ResolvedLook = resolved.look

    /** A cleaned SVG, or a PNG or WebP picture's bytes (decode them through the platform, never as-is to the GPU). */
    fun image(name: String): PackImage? {
        val r = resolved.images[name] ?: return null
        r.svg?.let { return PackImage.Svg(it, r.from) }
        val bytes = bodies[r.from]?.files?.get(r.path) ?: return null
        return PackImage.Picture(bytes, r.picture ?: "png", r.from)
    }

    fun sound(moment: String): PackSound? {
        val r = resolved.sounds[moment] ?: return null
        val bytes = bodies[r.from]?.files?.get(r.path) ?: return null
        return PackSound(bytes, r.path.endsWith(".opus"), r.from)
    }

    /** The pack font in use, or null for Inter. */
    fun font(): PackFont? = fontOf("font")
    /** Its bold one, when the pack has one ("fontBold"). */
    fun fontBold(): PackFont? = fontOf("fontBold")
    private fun fontOf(key: String): PackFont? {
        val f = resolved.look.type[key] ?: return null
        val path = f.value as? String ?: return null
        if (path == "inter") return null
        val bytes = bodies[f.from]?.files?.get(path) ?: return null
        return PackFont(bytes, path, f.from)
    }

    /** The pack as a .stillpack (zip) to share: the file as it came. */
    fun exportPack(id: String): ByteArray? = bodies[id]?.let { b -> (installed()[id] as? Map<*, *>)?.get("fingerprint")?.let { store.readPack(it as String) } ?: PackZip.write(b.files) }

    fun on(fn: (PacksEvent) -> Unit): () -> Unit { listeners += fn; return { listeners -= fn } }

    /* ---------------------------------------------------------- options */
    private fun optionsOf(id: String): List<OptionRow> {
        val p = packOf(id) ?: return emptyList()
        val e = entry(id)
        val opts = e["options"].obj()
        val notes = noteMap(id)
        return p.options
            .filter { PackValidator.optionHere(it, app, form) }
            .map { o ->
                OptionRow(
                    o.key, o.type, PackText.of(o.title, lang), PackText.of(o.line, lang), o.required, o.more,
                    o.min, o.max, o.step, o.unit, o.choices?.map { ChoiceRow(it.value, PackText.of(it.title, lang)) }, o.default,
                    opts[o.key]?.let(o::given) ?: o.default, opts.containsKey(o.key), notes[o.key], o.members?.map { MemberRow(it.value, PackText.of(it.title, lang), it.value in o.keep) },
                )
            }
            .sortedByDescending { it.required }
    }

    // A colour an option sets that fell through: "Too faint on dark, using Still's colour".
    private fun noteMap(id: String): Map<String, String> {
        val p = packOf(id) ?: return emptyMap()
        val out = LinkedHashMap<String, String>()
        val ns = (resolved.notes[id] ?: emptyList()).sortedByDescending { it.context == theme }
        for (n in ns) {
            for (e in p.look.asReversed()) for (cx in listOf(n.context, if (n.context == "oled") "dark" else null)) {
                val raw = cx?.let { ((e["colors"] as? Map<*, *>)?.get(it) as? Map<*, *>)?.get(n.key) }
                if (raw is OptionRef && !out.containsKey(raw.option)) {
                    val winner = resolved.look.colors.getValue(n.context).getValue(n.key).from
                    out[raw.option] = words.fell(n, winner == Look.STILL_ID, packOf(winner)?.name)
                }
            }
        }
        return out
    }

    private fun noteLines(id: String): List<String> {
        val ns = resolved.notes[id] ?: emptyList()
        return if (ns.isNotEmpty()) listOf(words.readable(ns.size)) else emptyList()
    }

    private fun swatchesOf(p: Pack): List<String> {
        val cx = theme ?: "oled"
        val layer = Layer(p, options = entry(p.id)["options"].obj())
        // As the app shows it: only what holds here, the last one first, OLED before dark.
        val mine = p.look.filter { PackResolver.entryHolds(layer, it, app, form) }.asReversed()
        fun pick(key: String): String? {
            for (from in if (cx == "oled") listOf("oled", "dark") else listOf(cx)) for (e in mine) {
                val v = PackResolver.deref(layer, ((e["colors"] as? Map<*, *>)?.get(from) as? Map<*, *>)?.get(key))
                if (v is String && PackColors.parse(v) != null) return v
            }
            return null
        }
        return listOf("still-canvas", "still-text", "still-accent").mapNotNull { pick(it) }
    }

    internal companion object {
        /** A mark for a person's own when it is new (user.made): 16 hex letters. */
        fun newMark() = ByteArray(8).also { java.security.SecureRandom().nextBytes(it) }.joinToString("") { "%02x".format(it) }
    }
}

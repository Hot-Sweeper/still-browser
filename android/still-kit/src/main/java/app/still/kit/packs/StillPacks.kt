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
}

class MemoryPackStore : PackStore {
    private var state: String? = null
    val packs = LinkedHashMap<String, ByteArray>()
    override fun loadState() = state
    override fun saveState(json: String) { state = json }
    override fun readPack(fingerprint: String) = packs[fingerprint]
    override fun writePack(fingerprint: String, zip: ByteArray) { packs[fingerprint] = zip }
    override fun deletePack(fingerprint: String) { packs.remove(fingerprint) }
}

/** packs/state.json and packs/files/<sha256>.stillpack, written through a temp file and a rename. */
class FolderPackStore(val dir: File) : PackStore {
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

/** What only the device can check: woff2 fonts and sound lengths (the web page's deepChecks). */
interface PackChecks {
    /** Does the font have every letter of [letters]? */
    fun fontCovers(bytes: ByteArray, letters: String): Boolean
    /** The sound's length in seconds; a sound the device cannot read counts as too long. */
    fun soundSeconds(bytes: ByteArray): Double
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
)
class PackRow(
    val id: String, val name: String, val version: String?, val author: String?, val description: String,
    val builtin: Boolean, val on: Boolean, val asked: Boolean, val canRemove: Boolean, val canMove: Boolean,
    val parts: List<PartRow>, val usedHere: Boolean, val options: List<OptionRow>,
    val left: List<LeftOut>, val notes: List<String>, val summary: String, val fingerprint: String?,
    /** Canvas, text and accent in the current theme, for the row's preview. */
    val swatches: List<String>,
)
class AddResult(
    val ok: Boolean, val reason: String? = null, val id: String? = null, val name: String? = null,
    val updated: Boolean = false, val on: Boolean = false, val summary: String = "",
    val left: List<LeftOut> = emptyList(), val notes: List<String> = emptyList(),
    /** Option keys the small sheet asks for before the pack turns on. */
    val required: List<String> = emptyList(), val fingerprint: String? = null, val modules: Boolean = false,
)
/** A module's place and the hosts it may reach, as the review sheet names them. */
class ModuleLine(val slot: String, val hosts: List<String>)
/** [StillPacks.inspect]: a pack read and checked but not added. [installed]: the version here now. */
class InspectResult(
    val ok: Boolean, val reason: String? = null, val id: String? = null, val name: String = "", val version: String = "", val author: String = "",
    val description: String = "", val modules: List<ModuleLine> = emptyList(), val fingerprint: String? = null, val summary: String = "",
    val left: List<LeftOut> = emptyList(), val installed: String? = null,
)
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
    private val still = PackValidator.validate(Look.STILL_PACK, emptyMap(), PackContext(app, this.appName, contract, builtin = true, words = words)).pack
    private val base = PackValidator.validate(Look.BASE_PACK, emptyMap(), PackContext(app, this.appName, contract, builtin = true, words = words)).pack
    private val listeners = LinkedHashSet<(PacksEvent) -> Unit>()
    private val state: MutableMap<String, Any?>
    private class Body(val v: Validated, val files: PackFiles, val fingerprint: String)
    private val bodies = LinkedHashMap<String, Body>()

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
        (try { store.loadState()?.let { Json.parse(it) } } catch (_: Exception) { null } as? MutableMap<*, *>)?.obj()?.let { state.putAll(it) }
        state["v"] = 1.0
        if (state["shared"] !is Map<*, *>) state["shared"] = linkedMapOf<String, Any?>("order" to mutableListOf<Any?>(Look.BASE_ID), "packs" to LinkedHashMap<String, Any?>())
        for (k in listOf("apps", "installed")) if (state[k] !is Map<*, *>) state[k] = LinkedHashMap<String, Any?>()
        if (state["removed"] !is List<*>) state["removed"] = ArrayList<Any?>()
        if (state["user"] !is Map<*, *>) state["user"] = linkedMapOf<String, Any?>("settings" to LinkedHashMap<String, Any?>(), "layout" to LinkedHashMap<String, Any?>())
        val user = state["user"].obj()
        if (user["settings"] !is Map<*, *>) user["settings"] = LinkedHashMap<String, Any?>()
        if (user["layout"] !is Map<*, *>) user["layout"] = LinkedHashMap<String, Any?>()
        for ((id, rec) in installed().entries.toList()) {
            val b = rec.let { loadBody(it.obj()) }
            if (b == null) installed().remove(id) else bodies[id] = b
        }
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

    @Suppress("UNCHECKED_CAST")
    private fun order(): MutableList<Any?> {
        val l = current()
        val seen = HashSet<Any?>()
        val ord = ((l["order"] as? List<*>) ?: emptyList<Any?>()).filterTo(ArrayList()) { it is String && known(it) && seen.add(it) }
        for (id in listOf(Look.BASE_ID) + bodies.keys) if (id !in ord) ord += id
        l["order"] = ord
        if (l["packs"] !is Map<*, *>) l["packs"] = LinkedHashMap<String, Any?>()
        return ord as MutableList<Any?>
    }

    private fun entry(id: String): MutableMap<String, Any?> {
        val l = current()
        if (l["packs"] !is Map<*, *>) l["packs"] = LinkedHashMap<String, Any?>()
        val e = l["packs"].obj().getOrPut(id) { linkedMapOf("on" to (id != Look.BASE_ID), "parts" to LinkedHashMap<String, Any?>(), "options" to LinkedHashMap<String, Any?>()) }.obj()
        if (e["parts"] !is Map<*, *>) e["parts"] = LinkedHashMap<String, Any?>()
        if (e["options"] !is Map<*, *>) e["options"] = LinkedHashMap<String, Any?>()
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
        for ((k, v) in userState()["settings"].obj()) if (c.settings.containsKey(k)) values[k] = v
        val lay = userState()["layout"].obj()[form] as? Map<*, *>
        val layouts = if (lay != null) listOf(linkedMapOf<String, Any?>("layout" to lay["layout"], "options" to ((lay["options"] as? Map<*, *>) ?: LinkedHashMap<String, Any?>()))) else emptyList()
        return Pack(1, "user", "", "", "", "", null, null, null, emptyMap(), emptyList(), emptyList(), emptyList(), layouts, listOf(linkedMapOf<String, Any?>("values" to values)), emptyList(), emptyList(), emptyList(), false)
    }

    private fun stack(): List<Layer> = buildList {
        add(Layer(userPack(), on = true, user = true))
        for (id in order()) {
            id as String
            val e = entry(id)
            add(Layer(packOf(id)!!, on = e["on"] != false, parts = parts(e), options = e["options"].obj()))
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
        if (differ(before.images.mapValues { it.value.json() }, resolved.images.mapValues { it.value.json() })) changed += "images"
        if (differ(before.sounds.mapValues { it.value.json() }, resolved.sounds.mapValues { it.value.json() })) changed += "sounds"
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
        val v = PackValidator.validate(manifestOf(files), files, ctx)
        deepChecks(v, files)
        Body(v, files, fp)
    } catch (_: Exception) { null }

    private fun manifestOf(files: Map<String, ByteArray>): Any? = try {
        Json.parse(String(files.getValue("still-pack.json"), Charsets.UTF_8).removePrefix("﻿"))
    } catch (_: Exception) { refuse { it.badJson } }

    private fun deepChecks(v: Validated, files: Map<String, ByteArray>) {
        val ch = checks ?: return
        for (e in v.pack.look) {
            val t = e["type"] as? MutableMap<*, *> ?: continue
            if (t["fontUnchecked"] != true) continue
            val ok = runCatching { ch.fontCovers(files.getValue(t["font"] as String), PackZip.LETTERS) }.getOrDefault(false)
            if (!ok) { t.remove("font"); v.dropped += LeftOut("look.type.font", words.fontLetters(null)) }
            t.remove("fontUnchecked")
        }
        for (e in v.pack.sounds) {
            val fs = e["files"].obj()
            for ((k, f) in fs.entries.toList()) {
                val path = (f as Map<*, *>)["path"] as String
                val secs = runCatching { ch.soundSeconds(files.getValue(path)) }.getOrDefault(Double.POSITIVE_INFINITY)
                if (secs > PackLimits.SOUND_SECONDS + 0.05) { fs.remove(k); v.dropped += LeftOut("sounds.$k", words.soundLong(path, PackLimits.SOUND_SECONDS)) }
            }
        }
    }

    /* -------------------------------------------------------------- api */

    /** phone or desktop: follows the layout the app is in. */
    fun setForm(f: String) { if (f != form && (f == "phone" || f == "desktop")) { form = f; emit("form") } }

    /** The list as the Packs page shows it, top first, Still last. */
    fun list(): List<PackRow> {
        val rows = order().map { id0 ->
            val id = id0 as String
            val p = packOf(id)!!
            val e = entry(id)
            val body = bodies[id]
            val has = PackValidator.partsHere(p, app, null)
            val ps = parts(e)
            PackRow(
                id, p.name, p.version, p.author, PackText.of(p.description, lang), p.builtin, e["on"] != false,
                e["asked"] == true || p.options.none { it.required }, !p.builtin, true,
                has.map { PartRow(it, words.part.getValue(it), ps[it] ?: Look.PART_ON.getValue(it), it == "modules") },
                has.isNotEmpty(), optionsOf(id),
                body?.v?.dropped?.toList() ?: emptyList(), (body?.v?.notes ?: emptyList()) + noteLines(id),
                body?.v?.summary ?: "", body?.fingerprint, swatchesOf(p),
            )
        }.toMutableList()
        rows += PackRow(Look.STILL_ID, still.name, null, null, PackText.of(still.description, lang), true, true, true, false, false, emptyList(), true, emptyList(), emptyList(), emptyList(), "", null, emptyList())
        return rows
    }

    /** "Ember, Calm and Still": what is on, for the Packs row's note. */
    fun describe(): String = PackText.andList(
        order().map { it as String }.filter { entry(it)["on"] != false && PackValidator.partsHere(packOf(it)!!, app, form).isNotEmpty() }.map { packOf(it)!!.name } + still.name,
        words.and,
    )

    /** A .stillpack (zip) as it arrived. */
    fun add(zip: ByteArray, source: String = "file"): AddResult = addWith(source) {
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
        val modules = ((manifest as? Map<*, *>)?.get("modules") as? List<*>).orEmpty().filterIsInstance<Map<*, *>>().map { m ->
            val net = ((m["permissions"] as? Map<*, *>)?.get("network") as? List<*>).orEmpty().filterIsInstance<String>()
            ModuleLine((m["slot"] as? String).orEmpty(), net)
        }
        InspectResult(true, null, v.pack.id, v.pack.name, v.pack.version, v.pack.author, PackText.of(v.pack.description, lang),
            modules, PackZip.fingerprint(files), v.summary, v.dropped.toList(), bodies[v.pack.id]?.v?.pack?.version)
    } catch (err: PackError) {
        InspectResult(false, err.say(words))
    }

    private fun addWith(source: String, read: () -> PackFiles): AddResult {
        try {
            val files = PackZip.normalise(read())
            val manifest = manifestOf(files)
            val v = PackValidator.validate(manifest, files, ctx)
            deepChecks(v, files)
            val fp = PackZip.fingerprint(files)
            val id = v.pack.id
            val was = bodies.containsKey(id)
            val old = installed()[id] as? Map<*, *>
            store.writePack(fp, PackZip.write(files))
            bodies[id] = Body(v, files, fp)
            installed()[id] = linkedMapOf<String, Any?>("fingerprint" to fp, "source" to source, "added" to ((old?.get("added") as? Number)?.toDouble() ?: now().toDouble()))
            (old?.get("fingerprint") as? String)?.let { if (it != fp) dropFileIfUnused(it) }
            removedList().removeAll { (it as? Map<*, *>)?.get("id") == id }
            val ord = order()
            if (!was) { ord.remove(id); ord.add(0, id) }
            val e = entry(id)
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
            commit(if (was) "update" else "add", id)
            return AddResult(true, null, id, v.pack.name, was, on, v.summary, v.dropped.toList(), v.notes, if (on) emptyList() else required, fp, v.pack.modules.isNotEmpty())
        } catch (err: PackError) {
            return AddResult(false, err.say(words))
        }
    }

    private fun dropFileIfUnused(fp: String) {
        val used = installed().values.any { (it as? Map<*, *>)?.get("fingerprint") == fp } ||
            removedList().any { ((it as? Map<*, *>)?.get("installed") as? Map<*, *>)?.get("fingerprint") == fp }
        if (!used) store.deletePack(fp)
    }

    private fun snapshot(l: Map<String, Any?>, id: String): Map<String, Any?> = linkedMapOf(
        "index" to maxOf(0, ((l["order"] as? List<*>) ?: emptyList<Any?>()).indexOf(id)).toDouble(),
        "entry" to copyJson((l["packs"] as? Map<*, *>)?.get(id) ?: linkedMapOf("on" to true, "parts" to LinkedHashMap<String, Any?>(), "options" to LinkedHashMap<String, Any?>())),
    )

    /** Remove at once; Undo with [restore] for ten minutes. False when there is no such pack. */
    fun remove(id: String): Boolean {
        val body = bodies[id] ?: return false
        val lists = linkedMapOf<String, Any?>("shared" to snapshot(state["shared"].obj(), id))
        for ((a, l) in state["apps"].obj()) if ((l as Map<*, *>).containsKey("order")) lists[a] = snapshot(l.obj(), id)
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
            val snap = snap0.obj()
            @Suppress("UNCHECKED_CAST")
            val ord = (l["order"] as? MutableList<Any?>) ?: ArrayList<Any?>().also { l["order"] = it }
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
        ord.removeAt(from)
        ord.add(to, id)
        commit("order", id)
    }

    fun setOn(id: String, on: Boolean) {
        if (!known(id)) return
        val e = entry(id)
        e["on"] = on
        if (on) e["asked"] = true
        commit("on", id)
    }

    fun setPart(id: String, part: String, on: Boolean) {
        if (!known(id) || part !in Look.PARTS || part == "modules") return
        entry(id)["parts"].obj()[part] = on
        commit("part", id)
    }

    /** Change an option; an impossible value is refused with a reason (null when fine). */
    fun setOption(id: String, key: String, value: Any?): String? {
        val o = packOf(id)?.options?.firstOrNull { it.key == key } ?: return words.noOption
        val v = if (value is Number) value.toDouble() else value
        val r = fits(o.spec, v, words)
        if (r is Fit.Why) return r.why
        entry(id)["options"].obj()[key] = v
        commit("option", id)
        return null
    }

    fun resetOption(id: String, key: String) { entry(id)["options"].obj().remove(key); commit("option", id) }

    fun options(id: String): List<OptionRow> = optionsOf(id)

    /** Follow shared packs (on by default). Off: this app's own list, a copy. */
    var follow: Boolean
        get() = mine()["follow"] != false
        set(on) {
            val m = mine()
            if (on == (m["follow"] != false)) return
            if (on) { m.remove("order"); m.remove("packs"); m["follow"] = true }
            else { m["order"] = ArrayList(order()); m["packs"] = copyJson(state["shared"].obj()["packs"] ?: LinkedHashMap<String, Any?>()); m["follow"] = false }
            commit("follow")
        }

    /** Your own changes win over every pack. null takes yours away. */
    fun setUserSetting(key: String, value: Any?) {
        val s = userState()["settings"].obj()
        if (value == null) s.remove(key) else s[key] = if (value is Number) value.toDouble() else value
        commit("user")
    }

    fun setUserLayout(layout: String?, options: Map<String, Any?> = emptyMap()) {
        val l = userState()["layout"].obj()
        if (layout == null) l.remove(form) else l[form] = linkedMapOf("layout" to layout, "options" to LinkedHashMap(options))
        commit("user")
    }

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
    fun font(): PackFont? {
        val f = resolved.look.type["font"] ?: return null
        val path = f.value as? String ?: return null
        if (path == "inter") return null
        val bytes = bodies[f.from]?.files?.get(path) ?: return null
        return PackFont(bytes, path, f.from)
    }

    /** The pack as a .stillpack (zip) to share. */
    fun exportPack(id: String): ByteArray? = bodies[id]?.files?.let { PackZip.write(it) }

    fun on(fn: (PacksEvent) -> Unit): () -> Unit { listeners += fn; return { listeners -= fn } }

    /* ---------------------------------------------------------- options */
    private fun optionsOf(id: String): List<OptionRow> {
        val p = packOf(id) ?: return emptyList()
        val e = entry(id)
        val opts = e["options"].obj()
        val notes = noteMap(id)
        return p.options
            .filter { o ->
                val f = o.forWhom as? Map<*, *>
                f == null || (((f["apps"] as? List<*>)?.contains(app) ?: true) && ((f["forms"] as? List<*>)?.contains(form) ?: true))
            }
            .map { o ->
                OptionRow(
                    o.key, o.type, PackText.of(o.title, lang), PackText.of(o.line, lang), o.required, o.more,
                    o.min, o.max, o.step, o.unit, o.choices?.map { ChoiceRow(it.value, PackText.of(it.title, lang)) }, o.default,
                    opts[o.key] ?: o.default, opts.containsKey(o.key), notes[o.key],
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
            for (e in p.look) for (cx in listOf(n.context, if (n.context == "oled") "dark" else null)) {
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
        fun pick(key: String): String? {
            for (e in p.look) {
                val colors = e["colors"] as? Map<*, *>
                val raw = (colors?.get(cx) as? Map<*, *>)?.get(key) ?: if (cx == "oled") (colors?.get("dark") as? Map<*, *>)?.get(key) else null
                val v = PackResolver.deref(layer, raw)
                if (v is String && PackColors.parse(v) != null) return v
            }
            return null
        }
        return listOf("still-canvas", "still-text", "still-accent").mapNotNull { pick(it) }
    }
}

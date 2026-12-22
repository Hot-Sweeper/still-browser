// A pack's modules: the code files it may carry, held to the same limits, fingerprint and
// reasons as on the web, and this phone's own yes to them. The twin of the checks in
// ui/still-modules.js, held to it by ui/packs/fixtures/modules and module-files.json.
// Nothing here runs a module.
package app.still.kit.packs

import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.CodingErrorAction

object ModuleLimits {
    private const val KB = 1024
    private const val MB = 1024 * KB
    /** One .mjs, .js, .css or .kt file. */
    const val SOURCE = 256 * KB
    /** One .svg or .png inside modules/. */
    const val ASSET = 512 * KB
    /** One declared .wasm file. */
    const val WASM = 2 * MB
    /** Everything under modules/. */
    const val TOTAL = 4 * MB
    /** The longest line of readable source, in files of [LINE_FROM] bytes and up. */
    const val LINE = 400
    const val LINE_FROM = KB
    /** Network hosts one module may declare. */
    const val HOSTS = 8
}

/**
 * One module of a pack: the [slot] it fills, the slot version it was made for, its files and the
 * [hosts] it may reach. [web] null: declared without code that runs here. [android]: a native
 * build named by the pack, which only an app of its own can hold (PACK-FORMAT.md, route A).
 */
class PackModule(
    val slot: String, val contract: Int, val web: String?, val css: String?, val wasm: List<String>, val hosts: List<String>,
    val android: String?,
    /** The author made it for a phone too ("android": { "web": true }, route B). */
    val onPhone: Boolean, internal val apps: List<*>?, internal val forms: List<*>?,
) {
    /** The app its slot belongs to. */
    val app: String get() = slot.substringBefore('.')
    fun isFor(app: String?, form: String?) = (app == null || app == this.app && (apps == null || app in apps)) && (form == null || forms == null || form in forms)
    /** The forms it names, or null for both. */
    fun formsNamed(): List<String>? = forms?.filterIsInstance<String>()
}

internal object ModuleCheck {
    /** What each Still app calls its slots, for a pack looked at in another app (SLOT_NAMES in still-modules.js; a test holds it to reference/contracts.json). */
    val SLOT_NAMES: Map<String, Map<String, String>> = mapOf(
        "still.newtab" to linkedMapOf("en" to "New tab section", "de" to "Bereich im neuen Tab"),
        "still.strip" to linkedMapOf("en" to "Strip in the bar", "de" to "Streifen in der Leiste"),
        "still-music.tabs" to linkedMapOf("en" to "Section tabs", "de" to "Tabs der Bereiche"),
        "still-music.player" to linkedMapOf("en" to "Player bar", "de" to "Player-Leiste"),
        "still-music.full" to linkedMapOf("en" to "Full player", "de" to "Großer Player"),
        "still-music.panel" to linkedMapOf("en" to "Now playing panel", "de" to "Läuft gerade"),
        "still-music.library" to linkedMapOf("en" to "Library head", "de" to "Kopf der Mediathek"),
        "still-player.controls" to linkedMapOf("en" to "Player controls", "de" to "Steuerung"),
        "still-player.song" to linkedMapOf("en" to "Song card", "de" to "Liedkarte"),
        "still-storage.overview" to linkedMapOf("en" to "Drive summary", "de" to "Laufwerksübersicht"),
        "still-storage.details" to linkedMapOf("en" to "Details", "de" to "Details"),
        "still-health.today" to linkedMapOf("en" to "Progress of the day", "de" to "Fortschritt des Tages"),
        "still-health.water" to linkedMapOf("en" to "Water amount", "de" to "Trinkmenge"),
    )

    // JavaScript's \s, spelled out: this kit runs on the JVM and on Android's ICU, which each read \s their own way.
    private const val SPACE = "\\t\\n\\x0B\\f\\r \\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff"
    private const val IN_LINE = "\\t\\x0B\\f \\u00a0\\u1680\\u2000-\\u200a\\u202f\\u205f\\u3000\\ufeff"
    private val SLOT_ID = Regex("[a-z0-9]+(?:-[a-z0-9]+)*(?:\\.[a-z0-9]+(?:-[a-z0-9]+)*)+")
    private val HOST = Regex("(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z]{2,63}")
    private val APP_ID = Regex("still(?:-[a-z0-9]+)*")
    private val SOURCE_MAP = Regex("(?:^|[\\n\\r\\u2028\\u2029])[$IN_LINE]*(?://|/\\*)[#@][$SPACE]*sourceMappingURL=")
    private val PACKED = Regex("eval[$SPACE]*\\([$SPACE]*function[$SPACE]*\\([$SPACE]*p[$SPACE]*,[$SPACE]*a[$SPACE]*,[$SPACE]*c[$SPACE]*,[$SPACE]*k")
    private val ESCAPE = Regex("\\\\[xX][0-9a-fA-F]{2}|\\\\[uU][0-9a-fA-F]{4}")
    // On text in small ASCII letters (small()).
    private val SVG = Regex("<svg[$SPACE>]")
    private val SVG_ACTIVE = Regex("<[$SPACE]*(?:script|foreignobject|iframe|embed|object|handler|listener)(?![a-z0-9_])|[$SPACE]on[a-z]+[$SPACE]*=|javascript:|data:text/html|@import|<!entity")
    private val PNG = byteArrayOf(0x89.toByte(), 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)
    private val WASM = byteArrayOf(0x00, 0x61, 0x73, 0x6d)

    /** Capital A to Z only: whole Unicode case folding differs between JavaScript, the JVM and ICU. */
    private fun small(s: String): String {
        val c = s.toCharArray()
        for (i in c.indices) if (c[i] in 'A'..'Z') c[i] = c[i] + 32
        return String(c)
    }
    private fun starts(b: ByteArray, magic: ByteArray) = b.size >= magic.size && magic.indices.all { b[it] == magic[it] }

    /** The text of a file, or null when it is not UTF-8. A byte order mark goes, as in JavaScript. */
    fun text(b: ByteArray): String? = try {
        Charsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT).onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(b)).toString().removePrefix("﻿")
    } catch (_: CharacterCodingException) { null }

    private fun longestLine(s: String): Int {
        var most = 0; var start = 0
        for (i in s.indices) if (s[i] == '\n') { most = maxOf(most, i - start - if (i > start && s[i - 1] == '\r') 1 else 0); start = i + 1 }
        return maxOf(most, s.length - start)
    }
    private fun hasBlob(s: String): Boolean {
        var run = 0
        for (c in s) { run = if (c in 'A'..'Z' || c in 'a'..'z' || c in '0'..'9' || c == '+' || c == '/' || c == '=') run + 1 else 0; if (run >= 200) return true }
        return false
    }

    /** Why a file is not source a person can read, or null. A speed bump, not a boundary: see still-modules.js. */
    fun sourceProblem(path: String, bytes: ByteArray): ((PackWords) -> String)? {
        val s = text(bytes) ?: return { it.srcUtf8 }
        val long = longestLine(s)
        if (bytes.size >= ModuleLimits.LINE_FROM && long > ModuleLimits.LINE) return { it.srcMinified(long) }
        if (hasBlob(s)) return { it.srcBlob }
        if (SOURCE_MAP.containsMatchIn(s)) return { it.srcMap }
        if (PACKED.containsMatchIn(s)) return { it.srcPacked }
        if (ESCAPE.findAll(s).drop(40).any()) return { it.srcEscapes }
        if (path.endsWith(".mjs") || path.endsWith(".js")) small(s).let { l -> if ("</script" in l || "<!--" in l || "<script" in l) return { it.srcScriptEnd } }
        return null
    }

    /** A file under modules/ as a pack is read: refuses the pack, or returns. */
    fun file(name: String, data: ByteArray) {
        val ext = name.substringAfterLast('.')
        val cap = when (ext) {
            "mjs", "js", "css", "kt" -> ModuleLimits.SOURCE
            "svg", "png" -> ModuleLimits.ASSET
            "wasm" -> ModuleLimits.WASM
            else -> refuse { it.moduleType(name, ext) }
        }
        if (ext == "kt" && !name.startsWith("modules/android/")) refuse { it.moduleKt(name) }
        if (data.size > cap) refuse { it.moduleBig(name, cap / 1024) }
        // Pictures are pictures and WebAssembly is WebAssembly, nothing that decodes as script.
        if (ext == "png" && !starts(data, PNG) || ext == "wasm" && !starts(data, WASM)) refuse { it.assetKind(name, ext) }
        if (ext == "svg") {
            val s = text(data)?.let(::small)
            if (s == null || !SVG.containsMatchIn(s)) refuse { it.assetKind(name, ext) }
            if (SVG_ACTIVE.containsMatchIn(s)) refuse { it.assetScript(name) }
        }
    }

    /** The first .wasm under modules/ no module declares, or null. */
    fun undeclaredWasm(entries: Any?, files: Map<String, ByteArray>): String? {
        val declared = (entries as? List<*>).orEmpty().filterIsInstance<Map<*, *>>().flatMap { (it["wasm"] as? List<*>) ?: listOf(it["wasm"]) }.toSet()
        return files.keys.firstOrNull { it.startsWith("modules/") && it.endsWith(".wasm") && it !in declared }
    }

    /**
     * The manifest's modules, checked. One that breaks a rule goes to [drop] with where it stood and
     * why; the pack's values still install. Without web files or an Android build it is kept as
     * declared: the review sheet shows it and it never runs.
     */
    fun modules(entries: Any?, files: Map<String, ByteArray>, w: PackWords, drop: (String, String) -> Unit): List<PackModule> {
        val out = ArrayList<PackModule>()
        val places = java.util.IdentityHashMap<PackModule, String>()
        fun isFile(p: Any?, vararg ends: String) = p is String && p.startsWith("modules/") && !p.startsWith("modules/android/") && ends.any { p.endsWith(it) } && files.containsKey(p)
        for ((i, x) in (entries as? List<*>).orEmpty().withIndex()) {
            val slot = (x as? Map<*, *>)?.get("slot") as? String
            val where = "modules[$i]" + if (slot != null) " ($slot)" else ""
            if (x !is Map<*, *> || slot == null || !SLOT_ID.matches(slot)) { drop(where, w.moduleSlot); continue }
            val contract = x["contract"]
            if (!isInteger(contract) || asDouble(contract) < 1) { drop(where, w.moduleContract); continue }
            val web = x["web"]
            if (web != null && !isFile(web, ".mjs", ".js")) { drop(where, w.moduleWeb(web)); continue }
            val css = x["css"]
            if (css != null && !isFile(css, ".css")) { drop(where, w.moduleCss(css)); continue }
            val wasm = x["wasm"].let { if (it is List<*>) it else listOfNotNull(it) }
            val badWasm = wasm.indexOfFirst { !isFile(it, ".wasm") }
            if (badWasm >= 0) { drop(where, w.moduleWasm(wasm[badWasm])); continue }
            val net = ((x["permissions"] as? Map<*, *>)?.get("network") as? List<*>).orEmpty()
            if (net.size > ModuleLimits.HOSTS) { drop(where, w.moduleHosts(ModuleLimits.HOSTS)); continue }
            val badHost = net.indexOfFirst { it !is String || it.length > 253 || !HOST.matches(it) }
            if (badHost >= 0) { drop(where, w.moduleHost(net[badHost])); continue }
            val whom = x["for"]
            if (whom != null && !forOk(whom)) { drop(where, w.moduleFor); continue }
            val native = (x["android"] as? Map<*, *>)?.takeIf { it["web"] != true }?.get("build")?.let { it as? String }?.let { it.removeSuffix("/") + "/" }
            val sources = listOfNotNull(web as String?, css as String?) + if (native != null) files.keys.filter { it.startsWith(native) && it.endsWith(".kt") } else emptyList()
            val bad = sources.firstNotNullOfOrNull { p -> sourceProblem(p, files.getValue(p))?.let { "$p ${it(w)}" } }
            if (bad != null) { drop(where, bad); continue }
            val m = PackModule(slot, asDouble(contract).toInt(), web, css, wasm.map { it as String }, net.map { it as String }.distinct(), native, (x["android"] as? Map<*, *>)?.get("web") == true, (whom as? Map<*, *>)?.get("apps") as? List<*>, (whom as? Map<*, *>)?.get("forms") as? List<*>)
            // The last entry for a place counts, as everywhere: one for the desktop and one for the phone stand side by
            // side, and one that is for all an earlier one is for takes its place.
            fun wide(mine: List<*>?, its: List<*>?) = mine == null || its != null && mine.containsAll(its)
            for (one in out.filter { it.slot == slot && it.contract == m.contract && wide(m.apps, it.apps) && wide(m.forms, it.forms) }) {
                out -= one
                drop(places.getValue(one), w.moduleTwice(slot))
            }
            places[m] = where
            out += m
        }
        return out
    }

    private fun forOk(f: Any?): Boolean = f is Map<*, *> &&
        (f["apps"] == null || (f["apps"] as? List<*>)?.all { it is String && APP_ID.matches(it) } == true) &&
        (f["forms"] == null || (f["forms"] as? List<*>)?.all { it == "phone" || it == "desktop" } == true)
}

/**
 * This phone's own yes to packs' modules: { v: 1, packs: { id: { fingerprint, code, at, slots, hosts,
 * off, revoked } } }, the same record as packs/approvals.json on the computer and never synced. One yes
 * holds for one [PackZip.codePrint] (code); fingerprint is the whole pack as it was then, which older
 * kits go by. When the code changes the record stays as it is, so the next sheet can show what is new;
 * a person takes a yes back by removing it. revoked is an older kit's own mark: neither set nor followed.
 * A record is made from the one read before, and written only while the file still says that: a yes taken
 * back meanwhile (another window of the app) stays taken back. Taking back and switching off count always.
 */
internal class Approvals(private val load: () -> String?, private val save: (String) -> Unit) {
    private var packs = read()
    private fun read(): MutableMap<String, Any?> = (runCatching { load()?.let { Json.parse(it) } }.getOrNull() as? Map<*, *>)
        ?.let { it["packs"] as? Map<*, *> }?.entries?.filter { it.value is MutableMap<*, *> }?.associateTo(LinkedHashMap()) { it.key.toString() to it.value } ?: LinkedHashMap()

    private fun of(id: String): MutableMap<String, Any?>? = packs[id]?.obj()
    /** [make] gets the record the file has now, null when there is none, and whether it is the one known here. */
    private fun change(id: String, make: (now: Map<String, Any?>?, same: Boolean) -> Map<String, Any?>?) = synchronized(Approvals) {
        val was = of(id)
        packs = read()
        val now = of(id)
        val next = make(now, now == was)
        if (next != now) { if (next == null) packs.remove(id) else packs[id] = LinkedHashMap(next); save(Json.stringify(linkedMapOf("v" to 1.0, "packs" to packs))) }
    }
    private companion object

    /** Yes for exactly this code, on or off. A record of an older kit names the whole pack ([whole]), or the code print in its place. */
    fun holds(id: String, whole: String, code: String) = code.isNotEmpty() && of(id).let { it != null && (it["fingerprint"] == whole || it["code"] == code || it["fingerprint"] == code) }
    fun isOn(id: String, whole: String, code: String) = holds(id, whole, code) && of(id)?.get("off") != true
    fun known(id: String) = packs.containsKey(id)

    fun approve(id: String, whole: String, code: String, modules: List<PackModule>, at: Long, off: Boolean) {
        val yes = linkedMapOf<String, Any?>("fingerprint" to whole, "code" to code, "at" to at.toDouble(), "slots" to modules.map { it.slot }.distinct(), "hosts" to modules.flatMap { it.hosts }.distinct()).apply { if (off) put("off", true) }
        change(id) { now, same -> if (same) yes else now }
    }
    fun setOn(id: String, on: Boolean) = change(id) { now, same -> if (now == null) null else if (!on) now + ("off" to true) else if (same) now - "off" else now }
    /** Where the yes holds, its record is kept up to date with the pack as it is now. */
    fun keep(id: String, whole: String, code: String) {
        val r = of(id) ?: return
        if (!holds(id, whole, code) || r["fingerprint"] == whole && r["code"] == code && r["revoked"] == null) return
        change(id) { now, same -> if (now != null && same) now - "revoked" + mapOf("fingerprint" to whole, "code" to code) else now }
    }
    fun forget(id: String) = change(id) { _, _ -> null }

    /** What the last yes was for: slots and hosts, or null when there was none. */
    fun last(id: String): Pair<List<String>, List<String>>? = of(id)?.let { r -> (r["slots"] as? List<*>).orEmpty().filterIsInstance<String>() to (r["hosts"] as? List<*>).orEmpty().filterIsInstance<String>() }
}

// The shared fixtures (ui/packs/fixtures), as ui/packs/test/packs.test.mjs runs them: the
// Kotlin engine must give what every resolver gives.
package app.still.kit.packs

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

internal object Fx {
    val dir = File(System.getProperty("still.fixtures") ?: "../ui/packs/fixtures")
    val contract: Map<String, Any?> by lazy { Json.parse(File(dir, "contract.json").readText()).obj() }

    fun folder(name: String): Map<String, ByteArray> {
        val root = File(dir, name)
        val out = LinkedHashMap<String, ByteArray>()
        root.walkTopDown().filter { it.isFile && it.name != "expected.json" }.sortedBy { it.path }.forEach { out[it.relativeTo(root).invariantSeparatorsPath] = it.readBytes() }
        return out
    }

    fun engine(form: String = "desktop", store: PackStore = MemoryPackStore(), now: () -> Long = System::currentTimeMillis, lang: String = "en", words: PackWords = PackWords.of(lang)) =
        StillPacks(app = "still-music", appName = "Still Music", form = form, contract = contract, store = store, now = now, lang = lang, words = words)

    /** The value at a fixture's key: colors.dark.still-accent, layout.options.tabs.position, images.logo, motion.sheetEnter. */
    fun at(r: Resolved, key: String): Any? {
        val parts = key.split('.')
        val group = parts[0]
        val rest = parts.drop(1)
        return when (group) {
            "colors" -> r.look.colors[rest[0]]?.get(rest.drop(1).joinToString("."))?.value
            "layout" -> if (rest.isNotEmpty()) r.layout.options[rest.drop(1).joinToString(".")]?.value else r.layout.name
            "settings" -> r.settings[rest.joinToString(".")]?.value
            "images" -> r.images[rest.joinToString(".")]?.path
            "sounds" -> r.sounds[rest.joinToString(".")]?.path
            "motion" -> r.look.motion[rest.joinToString(".")]?.value
            "shape" -> r.look.shape[rest.joinToString(".")]?.value
            "type" -> r.look.type[rest.joinToString(".")]?.value
            "feel" -> r.look.feel[rest.joinToString(".")]?.value
            else -> error("no group $group")
        }
    }

    fun pack(vararg extra: Pair<String, Any?>): Map<String, Any?> =
        linkedMapOf<String, Any?>("format" to 1.0, "id" to "org.test.pack", "name" to "Test", "version" to "1.0.0", "author" to "Test").apply { extra.forEach { (k, v) -> put(k, v) } }

    /** JSON written in a test, as a manifest map. */
    fun json(s: String): Map<String, Any?> = Json.parse(s).obj()
}

internal fun assertJson(want: Any?, got: Any?, what: String) = assertEquals(what, Json.stringify(want), Json.stringify(got))

class PackFixturesTest {
    private fun run(name: String) {
        val want = Json.parse(File(Fx.dir, "$name/expected.json").readText()).obj()
        val packs = Fx.engine(form = want["form"] as? String ?: "desktop")
        val r = packs.addFolder(Fx.folder(name))
        assertTrue(r.reason ?: "", r.ok)
        val id = r.id!!
        // A pack with required options waits for its sheet, then turns on.
        (want["required"] as? List<*>)?.let { req ->
            assertFalse(r.on)
            assertJson(req, r.required, "required")
            packs.setOn(id, true)
        }
        assertEquals(((want["leftOut"] as List<*>).map { it as String }).sorted(), r.left.map { it.where }.sorted())
        assertJson(want["notes"], r.notes, "notes")
        for ((k, v) in want["resolved"].obj()) assertJson(v, Fx.at(packs.resolved, k), k)
        (want["fellThrough"] as? List<*>)?.let { ft ->
            val got = (packs.resolved.notes[id] ?: emptyList()).map { "${it.context}.${it.key}" }.sorted()
            assertEquals(ft.map { it as String }.sorted(), got)
        }
        (want["optionNotes"] as? Map<*, *>)?.forEach { (k, v) -> assertEquals(v, packs.options(id).first { it.key == k }.note) }
        (want["withOptions"] as? Map<*, *>)?.let { wo ->
            for ((k, v) in wo) assertNull(k.toString(), packs.setOption(id, k.toString(), v))
            for ((k, v) in want["resolvedWithOptions"].obj()) assertJson(v, Fx.at(packs.resolved, k), k)
        }
    }

    @Test fun full() = run("full")
    @Test fun broken() = run("broken")
    @Test fun faint() = run("faint")
    @Test fun older() = run("older")
    @Test fun refused() = run("refused")

    @Test fun zipAndFolderHaveTheSameFingerprint() {
        val files = Fx.folder("full")
        val ra = Fx.engine().add(PackZip.write(files))
        val rb = Fx.engine().addFolder(files)
        assertTrue(ra.reason ?: "", ra.ok)
        assertEquals(ra.fingerprint, rb.fingerprint)
        // The web engine's fingerprint of the same folder (node, ui/still-packs.js).
        assertEquals("bf0d8b54c1211e657531627f7a9c8dce2ce0f8f957fa634d6ef6f271ea964f63", rb.fingerprint)
        assertTrue(Regex("^[0-9a-f]{4} [0-9a-f]{4} [0-9a-f]{4} [0-9a-f]{4}$").matches(PackZip.shortPrint(ra.fingerprint)))
    }

    /** What was left out has a plain name and a short why, word for word as the web kit says it. */
    @Test fun leftOutInPlainWords() {
        val fx = Json.parse(File(Fx.dir, "why.json").readText()) as Map<*, *>
        @Suppress("UNCHECKED_CAST") val contract = fx["contract"] as Map<String, Any?>
        for (lang in listOf("en", "de")) {
            val v = PackValidator.validate(fx["manifest"], emptyMap(), PackContext("still-music", "Still Music", contract, words = PackWords.of(lang)))
            assertEquals((fx["expect"] as List<*>).map { e -> listOf((e as Map<*, *>)["where"]) + (e[lang] as List<*>) }, v.dropped.map { listOf(it.where, it.thing, it.why) })
        }
    }

    /** An entry for every app: what only another app may have is told to nobody using the pack, as the web kit does it. */
    @Test fun whatOnlyAnotherAppMayHave() {
        val fx = Json.parse(File(Fx.dir, "elsewhere.json").readText()).obj()
        @Suppress("UNCHECKED_CAST") val contract = fx["contract"] as Map<String, Any?>
        val files = fx["files"].obj().entries.associate { (k, v) -> k.toString() to v.toString().toByteArray() }
        fun want(list: String, lang: String) = (fx[list] as List<*>).map { listOf(it.obj()["where"], it.obj()[lang]) }
        for (lang in listOf("en", "de")) {
            val v = PackValidator.validate(fx["manifest"], files, PackContext("still-music", "Still Music", contract, words = PackWords.of(lang)))
            assertEquals(want("elsewhere", lang), v.elsewhere.map { listOf(it.where, it.reason) })
            assertEquals(want("left", lang), v.dropped.map { listOf(it.where, it.reason) })
        }
    }

    /** An entry for both forms counts in the form that has it, and the wrong form is named: as the web kit does it. */
    @Test fun whatOnlyOneFormHas() {
        val fx = Json.parse(File(Fx.dir, "forms.json").readText()).obj()
        val deep = Json.parse(File(Fx.dir, "contract-deep.json").readText()).obj()
        for (lang in listOf("en", "de")) for (form in listOf("desktop", "phone")) {
            val packs = StillPacks(app = "still-music", appName = "Still Music", form = form, contract = deep, store = MemoryPackStore(), lang = lang, words = PackWords.of(lang))
            val r = packs.addFolder(mapOf("still-pack.json" to Json.stringify(fx["manifest"]).toByteArray()))
            assertEquals((fx["left"] as List<*>).map { e -> listOf(e.obj()["where"]) + (e.obj()[lang] as List<*>) }, r.left.map { listOf(it.where, it.thing, it.why) })
            assertEquals("base", packs.layout().name)
            assertJson(fx["layout"].obj()[form], packs.layout().options, "$form $lang")
        }
    }

    @Test fun `inside a pack the last entry that holds here counts, and Base above a pack is the app's own arrangement whole`() {
        val fx = Json.parse(File(Fx.dir, "order.json").readText()).obj()
        val deep = Json.parse(File(Fx.dir, "contract-deep.json").readText()).obj()
        val id = fx["manifest"].obj()["id"] as String
        for (one in fx["cases"] as List<*>) {
            val c = one.obj()
            val packs = StillPacks(app = "still-music", appName = "Still Music", form = c["form"] as String, contract = deep, store = MemoryPackStore())
            assertTrue(packs.addFolder(mapOf("still-pack.json" to Json.stringify(fx["manifest"]).toByteArray())).left.isEmpty())
            for ((k, v) in c["options"].obj()) packs.setOption(id, k, v)
            if (c["below"] == true) { packs.setOn(Look.BASE_ID, true); packs.move(Look.BASE_ID, 0) }
            for ((key, want) in c["want"].obj()) assertJson(want, Fx.at(packs.resolved, key), "${c["form"]} ${c["options"]} ${c["below"]} $key")
            for ((k, v) in c["gestures"].obj()) assertEquals(k, v, packs.gesture(k))
        }
    }

    /** New parts of an app under an old list, step by step on one store, as ui/packs/test/new-parts.test.mjs runs them. */
    @Test fun newParts() {
        val fx = Json.parse(File(Fx.dir, "new-parts.json").readText()).obj()
        for (one in fx["cases"] as List<*>) {
            val store = MemoryPackStore()
            for ((i, step) in (one.obj()["steps"] as List<*>).withIndex()) {
                val s = step.obj()
                val at = "${one.obj()["name"]}, step ${i + 1}"
                s["kept"]?.let { store.saveState(Json.stringify(mapOf("user" to mapOf("settings" to emptyMap<String, Any?>(), "layout" to emptyMap<String, Any?>(), "arrange" to mapOf("phone" to it))))) }
                val packs = StillPacks(app = "still-music", appName = "Still Music", form = "phone", contract = fx[s["app"] as String].obj(), store = store)
                s["pack"]?.let { m -> val r = packs.addFolder(mapOf("still-pack.json" to Json.stringify(m).toByteArray())); assertTrue("$at ${r.reason}", r.ok); assertTrue(at, r.left.isEmpty()) }
                (s["own"] as? Map<*, *>)?.forEach { (k, v) -> assertNull(at, packs.setLayoutOption(k as String, v)) }
                (s["setting"] as? Map<*, *>)?.forEach { (k, v) -> packs.setUserSetting(k as String, v) }
                s["option"]?.let { assertNull(at, packs.setOption("org.test.mine", "parts", it)) }
                for ((k, v) in s["want"].obj()) assertJson(v, packs.layout().options[k] ?: packs.resolved.settings[k]?.value, "$at $k")
                val state = Json.parse(store.loadState()!!).obj()
                (s["ownKept"] as? Map<*, *>)?.forEach { (k, v) -> assertJson(v, state["user"].obj()["arrange"].obj()["phone"].obj()[k as String], "$at $k kept"); assertJson(v, packs.ownLayoutOption(k), at) }
                s["keptOption"]?.let {
                    assertJson(it, state["shared"].obj()["packs"].obj()["org.test.mine"].obj()["options"].obj()["parts"], at)
                    assertTrue(at, (packs.options("org.test.mine").first().value as List<*>).none { v -> (v as String).startsWith("-") })
                }
            }
        }
    }
}

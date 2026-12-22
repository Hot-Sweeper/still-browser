// Packs with module files on Android: the same files, limits, fingerprint and reasons as on the
// web (ui/packs/fixtures/modules, module-files.json), the values at once, the modules off until
// this phone's own yes, and the pack kept byte for byte as it came.
package app.still.kit.packs

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.Base64
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

class ModulesTest {
    private val strip = "org.still-gallery.strip"
    private val names = mapOf("still-music.tabs" to mapOf("en" to "Section tabs", "de" to "Bereichs-Tabs"))
    private val music: Map<String, Any?> by lazy {
        val slots = (Json.parse(File(Fx.dir, "slots.json").readText()).obj()["slots"] as List<*>).map { it.obj().apply { put("title", names[get("id")]) } }
        LinkedHashMap(Fx.contract).apply { put("slots", slots) }
    }
    private fun engine(store: PackStore = MemoryPackStore(), lang: String = "en", now: () -> Long = { 1000L }) =
        StillPacks("still-music", "Still Music", "phone", music, store, lang, now = now)

    /** A zip as another tool writes it: deflated, with a time and a folder entry, never as PackZip.write would. */
    private fun zip(files: Map<String, ByteArray>, top: String = ""): ByteArray = ByteArrayOutputStream().also { out ->
        ZipOutputStream(out).use { z ->
            z.setLevel(9)
            z.putNextEntry(ZipEntry("${top}modules/")); z.closeEntry()
            for ((n, d) in files) { z.putNextEntry(ZipEntry(top + n).apply { time = 1_700_000_000_000 }); z.write(d); z.closeEntry() }
        }
    }.toByteArray()

    @Test fun `module packs install as on the web, their modules off`() {
        for (name in listOf("modules", "module-broken")) {
            val want = Json.parse(File(Fx.dir, "$name/expected.json").readText()).obj()
            val packs = engine()
            val r = packs.add(zip(Fx.folder(name)))
            assertTrue(r.reason ?: "", r.ok)
            assertTrue(r.modules && r.on)
            assertEquals(emptyList<LeftOut>(), r.left)
            assertEquals(want["fingerprint"], r.fingerprint)
            val row = packs.row(r.id!!)!!
            assertEquals(listOf(listOf("modules", false, true)), row.parts.map { listOf(it.part, it.on, it.later) })
            assertTrue(row.on)
            assertJson(want["modules"], packs.review(r.id!!)!!.modules.map { it.slot }, name)
            assertEquals("Modules", r.summary)
        }
    }

    @Test fun `every file and entry gets the web's answer`() {
        fun bytes(v: Any?): ByteArray = when (v) {
            is String -> v.toByteArray()
            is Map<*, *> -> Base64.getDecoder().decode(v["base64"] as String)
            else -> ByteArrayOutputStream().also { o -> for (x in v as List<*>) o.write(if (x is List<*>) (x[0] as String).repeat((x[1] as Double).toInt()).toByteArray() else bytes(x)) }.toByteArray()
        }
        val fx = Json.parse(File(Fx.dir, "module-files.json").readText()).obj()
        val t0 = System.nanoTime()
        for (x in (fx["cases"] as List<*>).map { it.obj() }) {
            val name = x["name"] as String
            val manifest = LinkedHashMap(fx["base"].obj()).apply { x["modules"]?.let { put("modules", it) } }
            val files = linkedMapOf("still-pack.json" to Json.stringify(manifest).toByteArray())
            (x["files"] as? Map<*, *>)?.forEach { (k, v) -> files[k as String] = bytes(v) }
            for (lang in listOf("en", "de")) {
                val packs = StillPacks("still-music", "Still Music", "desktop", store = MemoryPackStore(), lang = lang)
                val r = packs.addFolder(files)
                (x["refused"] as? Map<*, *>)?.let { assertEquals(name, it[lang], r.reason); assertFalse(name, r.ok); return@let }
                if (x["refused"] != null) continue
                assertTrue("$name: ${r.reason}", r.ok)
                assertJson((x["left"] as? Map<*, *>)?.get(lang) ?: emptyList<Any>(), r.left.map { listOf(it.where, it.reason, it.thing, it.why) }, name)
                assertEquals(name, x["fingerprint"], r.fingerprint)
                val z = packs.exportPack(r.id!!)!!
                assertJson(x["keeps"], packs.inspect(z).modules.map { listOf(it.slot, it.hosts) }, name)
                assertJson(x["parts"], packs.row(r.id!!)!!.parts.map { it.part }, name)
                assertEquals("its values apply", "#9fd3c7", packs.resolved.look.colors.getValue("dark").getValue("still-accent").value)
            }
        }
        assertTrue("no case makes reading slow", (System.nanoTime() - t0) / 1_000_000 < 20_000)
    }

    @Test fun `a part left out is called what the app calls it`() {
        val r = engine(lang = "de").addManifest(Fx.pack("modules" to listOf(mapOf("slot" to "still-music.tabs", "contract" to 1.0, "web" to "modules/x.mjs"))))
        assertEquals("Bereichs-Tabs" to "Der Code hält sich nicht an die Regeln", r.left.single().let { it.thing to it.why })
        assertFalse(r.modules)
        assertEquals("Nichts für diese App. 1 Wert ausgelassen", r.summary)
    }

    @Test fun `the pack stays the very file it was, stored, shared and after a restart`() {
        val dir = File.createTempFile("still-packs", "").apply { delete(); mkdirs() }
        try {
            val approvals = File(dir, "no-backup/approvals.json")
            val came = zip(Fx.folder("modules"), top = "strip/")
            val a = engine(FolderPackStore(File(dir, "packs"), approvals))
            val r = a.add(came)
            assertTrue(r.reason ?: "", r.ok)
            assertArrayEquals(came, File(dir, "packs/files/${r.fingerprint}.stillpack").readBytes())
            assertArrayEquals(came, a.exportPack(strip))
            assertTrue(a.approve(strip, a.review(strip)!!.code))
            val b = engine(FolderPackStore(File(dir, "packs"), approvals))
            assertArrayEquals(came, b.exportPack(strip))
            assertEquals(mapOf(strip to r.fingerprint), b.approvals())
            // Nothing about the yes is in what syncs or travels in a backup.
            val state = File(dir, "packs/state.json").readText()
            assertFalse(Regex("approv|\"modules\"").containsMatchIn(state))
            assertEquals(listOf("files", "state.json"), File(dir, "packs").list()!!.sorted())
            // Another phone with the same packs folder: no yes there.
            assertEquals(emptyMap<String, String>(), engine(FolderPackStore(File(dir, "packs"), File(dir, "other.json"))).approvals())
            // A damaged file of yeses is none.
            approvals.writeText("{\"packs\":[1]")
            assertEquals(emptyMap<String, String>(), engine(FolderPackStore(File(dir, "packs"), approvals)).approvals())
        } finally { dir.deleteRecursively() }
    }

    /** What sync writes for a pack another device sent. */
    private fun arrive(store: MemoryPackStore, zip: ByteArray, fp: String) {
        val s = (store.loadState()?.let { Json.parse(it) } ?: linkedMapOf<String, Any?>()).obj()
        s.getOrPut("installed") { linkedMapOf<String, Any?>() }.obj()[strip] = linkedMapOf<String, Any?>("fingerprint" to fp, "source" to "sync", "added" to 1.0, "arrived" to true)
        val shared = s.getOrPut("shared") { linkedMapOf<String, Any?>("order" to mutableListOf<Any?>(strip, Look.BASE_ID), "packs" to linkedMapOf<String, Any?>()) }.obj()
        shared["packs"].obj()[strip] = linkedMapOf<String, Any?>("on" to true, "asked" to true)
        store.writePack(fp, zip)
        store.saveState(Json.stringify(s))
    }

    @Test fun `a pack with modules counts at once wherever it came from, and only its code waits for this phone's yes`() {
        fun colour(p: StillPacks) = p.resolved.look.colors.getValue("dark").getValue("still-accent").value
        fun with(accent: String, change: (LinkedHashMap<String, ByteArray>) -> Unit = {}) = zip(LinkedHashMap(Fx.folder("modules")).also(change).also {
            val m = Json.parse(String(it.getValue("still-pack.json"))).obj(); m["look"] = listOf(mapOf("colors" to mapOf("dark" to mapOf("still-accent" to accent))))
            it["still-pack.json"] = Json.stringify(m).toByteArray()
        })
        fun check(what: String, p: StillPacks, accent: String, notes: List<String> = emptyList()) {
            p.row(strip)!!.let { assertTrue(what, it.on); assertEquals(what, notes, it.notes); assertFalse("$what: the code itself stays off", it.parts.single { x -> x.part == "modules" }.on) }
            assertEquals(what, accent, colour(p))
        }
        // Added on this phone.
        check("added here", engine().also { assertTrue(it.add(with("#9fd3c7")).ok) }, "#9fd3c7")
        // One another device sent, then with other colours, then with other code.
        val store = MemoryPackStore()
        fun came(z: ByteArray) = arrive(store, z, PackZip.fingerprint(PackZip.normalise(PackZip.read(z))))
        came(with("#9fd3c7"))
        val packs = engine(store)
        check("arrived", packs, "#9fd3c7")
        assertEquals(emptyMap<String, String>(), packs.approvals())
        came(with("#f0a35e")); packs.reload()
        check("arrived, other colours", packs, "#f0a35e")
        val asks: (LinkedHashMap<String, ByteArray>) -> Unit = { it["still-pack.json"] = String(it.getValue("still-pack.json")).replace("\"network\": []", "\"network\": [\"a.example.org\"]").toByteArray() }
        came(with("#f0a35e", asks)); packs.reload()
        check("arrived, other code", packs, "#f0a35e")
        // The switch is the person's own, off and on.
        packs.setOn(strip, false); assertFalse(packs.row(strip)!!.on)
        packs.setOn(strip, true); check("switched on again", packs, "#f0a35e")
        // A yes here is for exactly this code: other colours keep it, other code ends it, and the pack stays on.
        assertTrue(packs.newSince(strip).let { it.first && it.slots == listOf("still-music.tabs") })
        assertTrue(packs.approve(strip, packs.review(strip)!!.code))
        assertEquals(setOf(strip), packs.approvals().keys)
        came(with("#9fd3c7", asks)); packs.reload()
        assertEquals(setOf(strip), packs.approvals().keys)
        check("a yes, then other colours", packs, "#9fd3c7")
        came(with("#9fd3c7") { asks(it); it["still-pack.json"] = String(it.getValue("still-pack.json")).replace("a.example.org", "b.example.org").toByteArray() }); packs.reload()
        assertEquals(emptyMap<String, String>(), packs.approvals())
        assertEquals(listOf("b.example.org"), packs.newSince(strip).hosts)
        check("a yes, then other code", packs, "#9fd3c7", listOf(PackWords.EN.codeChanged))
        packs.revoke(strip)
        assertTrue(packs.newSince(strip).first)
    }

    @Test fun `files that changed under a yes end it`() {
        val store = MemoryPackStore()
        val a = engine(store)
        val fp = a.add(zip(Fx.folder("modules"))).fingerprint!!
        a.approve(strip, a.review(strip)!!.code)
        // Somebody writes other code under the same name; the record still says the old fingerprint.
        val other = LinkedHashMap(Fx.folder("modules")).apply { put("modules/tabs.mjs", "still.mount(() => {}); // other\n".toByteArray()) }
        store.writePack(fp, zip(other))
        val b = engine(store)
        assertEquals(emptyMap<String, String>(), b.approvals())
        assertEquals(listOf(PackWords.EN.codeChanged), b.row(strip)!!.notes)
        assertFalse(b.review(strip)!!.code == a.review(strip)!!.code)
        // And your own new version on this phone says the same.
        val c = engine(MemoryPackStore()).also { it.add(zip(Fx.folder("modules"))); it.approve(strip, it.review(strip)!!.code); it.add(zip(other)) }
        assertEquals(listOf(PackWords.EN.codeChanged), c.row(strip)!!.notes)
        assertTrue(c.row(strip)!!.on)
    }

    @Test fun `what a yes stands for is the same print as on the web`() {
        val fx = Fx.json(java.io.File(Fx.dir, "code-print.json").readText()).obj()
        // A change lies over the pack's own; null takes a file away.
        fun print(c: Map<String, Any?>?) = PackZip.codePrint(fx["manifest"].obj() + (c?.get("manifest")?.obj() ?: emptyMap()), (fx["files"].obj() + (c?.get("files")?.obj() ?: emptyMap())).filterValues { it != null }.mapValues { (it.value as String).toByteArray() })
        assertEquals(fx["print"], print(null))
        for (c in (fx["same"] as List<*>)) assertEquals(c.obj()["what"] as String, fx["print"], print(c.obj()))
        for (c in (fx["other"] as List<*>)) assertFalse(c.obj()["what"] as String, fx["print"] == print(c.obj()))
    }

    @Test fun `a yes holds for exactly what was shown, and another colour asks nobody again`() {
        val store = MemoryPackStore()
        val a = engine(store).also { it.add(zip(Fx.folder("modules"))) }
        val shown = a.review(strip)!!.code
        fun with(change: (LinkedHashMap<String, ByteArray>) -> Unit) = zip(LinkedHashMap(Fx.folder("modules")).also(change))
        fun LinkedHashMap<String, ByteArray>.manifest(from: String, to: String) { val s = String(getValue("still-pack.json")); assertTrue(from, from in s); put("still-pack.json", s.replace(from, to).toByteArray()) }
        val other = with { it["modules/tabs.mjs"] = "still.mount(() => {}); // other\n".toByteArray() }
        a.add(other)
        assertFalse("other code came while the sheet was open", a.approve(strip, shown))
        assertFalse(a.approve(strip, ""))
        assertEquals(emptyMap<String, String>(), a.approvals())
        assertTrue(a.approve(strip, a.review(strip)!!.code))
        a.add(zip(Fx.folder("modules")))
        assertEquals(listOf(PackWords.EN.codeChanged), a.row(strip)!!.notes)
        assertTrue(a.approve(strip, shown))
        val r = a.add(with { it.manifest("1.0.0", "1.2.0") })
        assertEquals(emptyList<String>(), a.row(strip)!!.notes)
        assertEquals("sync knows the pack as it is now", mapOf(strip to r.fingerprint), a.approvals())
        assertEquals(shown, a.row(strip)!!.code)
    }

    @Test fun `one record serves every kit, and only a person takes a yes back`() {
        val dir = File.createTempFile("still-packs", "").apply { delete(); mkdirs() }
        try {
            val file = File(dir, "approvals.json")
            fun app() = engine(FolderPackStore(File(dir, "packs"), file))
            fun record() = Json.parse(file.readText()).obj()["packs"].obj()[strip].obj()
            fun write(vararg r: Pair<String, Any?>) = file.writeText(Json.stringify(linkedMapOf("v" to 1.0, "packs" to linkedMapOf(strip to linkedMapOf("at" to 1.0, "slots" to listOf<String>(), "hosts" to listOf<String>(), *r)))))
            val a = app()
            val fp = a.add(zip(Fx.folder("modules"))).fingerprint!!
            val code = a.review(strip)!!.code
            assertTrue(a.approve(strip, code))
            assertEquals(listOf<Any?>(fp, code), listOf(record()["fingerprint"], record()["code"]))
            // An older kit's: the whole pack alone, the code print in its place, and either with the mark it sets for files it does not know.
            for (r in listOf(arrayOf("fingerprint" to fp), arrayOf("fingerprint" to code), arrayOf("fingerprint" to code, "revoked" to 5.0), arrayOf("fingerprint" to "d".repeat(64), "code" to code, "revoked" to 5.0))) {
                write(*r)
                assertEquals(r.toList().toString(), mapOf(strip to fp), app().approvals())
                assertEquals(listOf<Any?>(fp, code, null), listOf(record()["fingerprint"], record()["code"], record()["revoked"]))
            }
            // Never for other files, and what was said stays as it is.
            write("fingerprint" to "d".repeat(64))
            val other = app()
            assertEquals(emptyMap<String, String>(), other.approvals())
            assertEquals(listOf(PackWords.EN.codeChanged), other.row(strip)!!.notes)
            assertEquals(listOf<Any?>("d".repeat(64), null), listOf(record()["fingerprint"], record()["revoked"]))
            // Taken back by the person.
            write("fingerprint" to fp)
            app().revoke(strip)
            assertEquals(emptyMap<String, String>(), app().approvals())
            assertTrue(app().newSince(strip).first)
        } finally { dir.deleteRecursively() }
    }

    @Test fun `a yes taken back in another window stays taken back`() {
        val whole = "a".repeat(64); val code = "c".repeat(64)
        var file: String? = null
        fun window() = Approvals({ file }, { file = it })
        fun holds() = window().isOn(strip, whole, code)
        window().approve(strip, whole, code, emptyList(), 1, off = false)
        // Another colour: the record is brought up to date by itself, from what this window read before.
        for (no in listOf<(Approvals) -> Unit>({ it.forget(strip) }, { it.setOn(strip, false) })) {
            file = null
            window().approve(strip, whole, code, emptyList(), 1, off = false)
            val behind = window()
            no(window())
            behind.keep(strip, "b".repeat(64), code)
            assertFalse(holds()); assertFalse(behind.isOn(strip, whole, code))
        }
        // A no counts also from a window that has not heard of what came since.
        file = null
        window().approve(strip, whole, code, emptyList(), 1, off = false)
        val behind = window()
        window().keep(strip, "b".repeat(64), code)
        behind.setOn(strip, false)
        assertFalse(holds())
        assertTrue("what came since is still there", file!!.contains("b".repeat(64)))
        // And what others said yes to meanwhile stays.
        window().approve("org.test.other", whole, code, emptyList(), 1, off = false)
        behind.forget(strip)
        assertFalse(window().known(strip)); assertTrue(window().isOn("org.test.other", whole, code))
    }

    @Test fun `a part of another Still app has the name it has there`() {
        assertEquals("\"Drive summary\"", engine().slotTitle("still-storage.overview"))
        assertEquals("„Fortschritt des Tages“", engine(lang = "de").slotTitle("still-health.today"))
    }

    @Test fun `a pack without modules has nothing to ask`() {
        val packs = engine()
        val id = packs.addManifest(Fx.pack("look" to listOf(mapOf("colors" to mapOf("dark" to mapOf("still-accent" to "#9fd3c7")))))).id!!
        assertNull(packs.review(id))
        assertFalse(packs.approve(id, ""))
        assertNotNull(packs.row(id))
        assertEquals(emptyMap<String, String>(), packs.approvals())
    }

    @Test fun `a second font file for bold words belongs to the font beside it`() {
        val fx = Json.parse(File(Fx.dir, "font-bold.json").readText()).obj()
        for (one in fx["cases"] as List<*>) {
            val c = one.obj()
            val packs = StillPacks("still", "Still", "phone")
            val manifest = Fx.pack("look" to c["look"])
            val r = packs.addFolder(linkedMapOf("still-pack.json" to Json.stringify(manifest).toByteArray()) + fx["data"].obj().mapValues { (it.value as String).toByteArray() })
            assertTrue(r.reason ?: "", r.ok)
            assertJson((c["faces"] as List<*>).map { (it as List<*>)[0] }, listOfNotNull(packs.font()?.path, packs.fontBold()?.path), "faces")
            assertJson(c["left"], r.left.map { listOf(it.where, it.reason, it.thing) }, "left")
        }
    }

    @Test fun `an app that keeps its own fonts says so on the pack's page`() {
        val fx = Json.parse(File(Fx.dir, "own-fonts.json").readText()).obj()
        for (lang in listOf("en", "de")) {
            val packs = StillPacks("still", "Still", "phone", fx["contract"].obj(), lang = lang)
            val r = packs.addFolder(linkedMapOf("still-pack.json" to Json.stringify(fx["manifest"]).toByteArray(), "fonts/a.ttf" to Base64.getDecoder().decode(fx["font"] as String)))
            assertTrue(r.reason ?: "", r.ok)
            assertJson(fx["left"].obj()[lang], r.left.map { listOf(it.where, it.reason, it.thing, it.why) }, lang)
            assertNull(packs.font())
            assertEquals(1.1, packs.look().type.getValue("scale")!!.value)
        }
    }
}

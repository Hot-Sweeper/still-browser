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
            assertFalse(row.locked)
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
            assertTrue(a.approve(strip))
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

    @Test fun `a pack with modules from another device waits for this phone's yes`() {
        val store = MemoryPackStore()
        val came = zip(Fx.folder("modules"))
        val fp = PackZip.fingerprint(PackZip.normalise(PackZip.read(came)))
        arrive(store, came, fp)
        val packs = engine(store)
        packs.row(strip)!!.let { assertTrue(it.locked); assertFalse(it.on); assertEquals(listOf(PackWords.EN.arrivedLocked), it.notes) }
        assertFalse(packs.setOn(strip, true))
        assertFalse(packs.row(strip)!!.on)
        assertEquals(emptyMap<String, String>(), packs.approvals())
        assertEquals(fp, packs.review(strip)!!.fingerprint)
        assertTrue(packs.newSince(strip).let { it.first && it.slots == listOf("still-music.tabs") })
        assertTrue(packs.approve(strip))
        assertTrue(packs.setOn(strip, true))
        packs.row(strip)!!.let { assertTrue(it.on); assertFalse(it.locked); assertEquals(emptyList<String>(), it.notes); assertFalse("the code itself stays off", it.parts.single().on) }
        assertEquals(mapOf(strip to fp), packs.approvals())

        // A new version from the other device: other files, so it waits again and says why.
        val next = LinkedHashMap(Fx.folder("modules"))
        next["still-pack.json"] = String(next.getValue("still-pack.json")).replace("\"network\": []", "\"network\": [\"a.example.org\"]").replace("1.0.0", "1.1.0").toByteArray()
        val z2 = zip(next)
        arrive(store, z2, PackZip.fingerprint(next))
        packs.reload()
        assertTrue(packs.row(strip)!!.locked)
        assertEquals(emptyMap<String, String>(), packs.approvals())
        assertEquals(listOf("a.example.org"), packs.newSince(strip).hosts)
        packs.revoke(strip)
        assertTrue(packs.newSince(strip).first)
    }

    @Test fun `files that changed under a yes end it`() {
        val store = MemoryPackStore()
        val a = engine(store)
        val fp = a.add(zip(Fx.folder("modules"))).fingerprint!!
        a.approve(strip)
        // Somebody writes other code under the same name; the record still says the old fingerprint.
        val other = LinkedHashMap(Fx.folder("modules")).apply { put("modules/tabs.mjs", "still.mount(() => {}); // other\n".toByteArray()) }
        store.writePack(fp, zip(other))
        val b = engine(store)
        assertEquals(emptyMap<String, String>(), b.approvals())
        assertEquals(listOf(PackWords.EN.codeChanged), b.row(strip)!!.notes)
        assertFalse(b.review(strip)!!.fingerprint == fp)
        // And your own new version on this phone says the same.
        val c = engine(MemoryPackStore()).also { it.add(zip(Fx.folder("modules"))); it.approve(strip); it.add(zip(other)) }
        assertEquals(listOf(PackWords.EN.codeChanged), c.row(strip)!!.notes)
        assertTrue(c.row(strip)!!.on)
    }

    @Test fun `a pack without modules has nothing to ask`() {
        val packs = engine()
        val id = packs.addManifest(Fx.pack("look" to listOf(mapOf("colors" to mapOf("dark" to mapOf("still-accent" to "#9fd3c7")))))).id!!
        assertNull(packs.review(id))
        assertFalse(packs.approve(id))
        assertNotNull(packs.row(id))
        assertEquals(emptyMap<String, String>(), packs.approvals())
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

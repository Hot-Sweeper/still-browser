// What a pack may call itself and its maker (ui/packs/fixtures/names.json), and what becomes of a
// pack that is here already. The twin of ui/packs/test/names.test.mjs.
package app.still.kit.packs

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class NamesTest {
    private val fx = Json.parse(File(Fx.dir, "names.json").readText()).obj()
    private val before = fx["installed"].obj()
    private fun bytes(m: Map<String, Any?>) = mapOf("still-pack.json" to Json.stringify(m).toByteArray())
    private fun pack(vararg extra: Pair<String, Any?>) = LinkedHashMap(before["manifest"].obj()).apply { put("name", "Fine"); put("author", "Ada"); putAll(extra) }

    @Test fun honestNamesPassAndClaimsDoNot() {
        for ((key, what) in listOf("author" to PackNames.What.Author, "name" to PackNames.What.Name)) for ((want, list) in fx[key].obj())
            for (s in list as List<*>) assertEquals("$key ${Json.stringify(s)}", want, PackNames.problem(s, what)?.name?.lowercase() ?: "ok")
    }

    @Test fun aClaimIsRefusedInThePersonsLanguage() {
        for (c in (fx["says"] as List<*>).map { it.obj() }) for (lang in listOf("en", "de")) {
            val packs = Fx.engine(lang = lang)
            val files = bytes(pack(c["field"] as String to c["value"]))
            assertEquals(c[lang], packs.addFolder(files).reason)
            assertEquals(c[lang], packs.inspect(PackZip.write(files)).reason)
            assertEquals(listOf(Look.BASE_ID, Look.STILL_ID), packs.list().map { it.id })
        }
    }

    @Test fun aMarketEntryWithAClaimIsLeftOut() {
        val good = (Json.parse(File(Fx.dir, "market.json").readText()).obj()["index"].obj()["packs"] as List<*>)[0].obj()
        for ((key, reason) in listOf("author" to "entryAuthor", "name" to "entryName")) for (s in fx[key].obj()["claim"] as List<*>) {
            val r = Market.parseIndex(mapOf("format" to 1.0, "packs" to listOf(LinkedHashMap(good).apply { put(key, s) })))
            assertEquals(listOf(MarketWords.EN[reason]), r.dropped.map { it.reason })
        }
    }

    /** On Android a pack that cannot be read is taken out of the list: one that only claims too much must not be. */
    @Test fun aPackFromBeforeStaysWithoutTheClaim() {
        val files = bytes(before["manifest"].obj())
        val id = before["manifest"].obj()["id"] as String
        for (lang in listOf("en", "de")) {
            val store = MemoryPackStore()
            val fp = PackZip.fingerprint(files)
            store.writePack(fp, PackZip.write(files))
            store.saveState(Json.stringify(mapOf("v" to 1.0, "shared" to mapOf("order" to listOf(id, Look.BASE_ID), "packs" to mapOf(id to mapOf("on" to true))),
                "installed" to mapOf(id to mapOf("fingerprint" to fp, "source" to "file", "added" to 1.0)))))
            val packs = Fx.engine(store = store, lang = lang)
            fun row() = packs.list().first()
            assertEquals(id, row().id)
            assertTrue(row().on)
            assertEquals(before[lang], linkedMapOf<String, Any?>("name" to row().name, "author" to row().author))
            assertEquals(before["accent"], Fx.at(packs.resolved, "colors.dark.still-accent"))
            packs.remove(id)
            assertTrue(packs.restore(id))
            assertEquals(before[lang].obj()["name"], row().name)
            assertFalse(packs.addFolder(files).ok)
            assertTrue(row().on)
        }
    }
}

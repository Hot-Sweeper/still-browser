// The marketplace client, as ui/packs/test/market.test.mjs runs it: the shared cases in
// ui/packs/fixtures/market.json (index parsing, downloads by size and sha256, updates, version
// order), and the client's rules (nothing about the person, ETag, once a day, offline).
package app.still.kit.packs

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.io.IOException
import java.util.Base64

class MarketTest {
    private val fx: Map<String, Any?> = Json.parse(File(Fx.dir, "market.json").readText()).obj()
    private val index get() = fx["index"]
    private fun bytes(name: String): ByteArray = Base64.getDecoder().decode((fx["files"] as Map<*, *>)[name] as String)
    private fun entry(id: String) = Market.parseIndex(index).packs.first { it.id == id }
    private val kept get() = (fx["kept"] as List<*>).map { it as String }

    private val INDEX = "https://packs.example.org/still-packs/index.json"

    /** A stand-in network: serves the fixture's index and files, keeps every request, answers 304 to a matching If-None-Match. */
    private inner class Server(var etag: String = "\"v1\"", var index: Any? = this@MarketTest.index, val files: MutableMap<String, ByteArray> = mutableMapOf(), var down: Boolean = false, var status: Int = 200, var blocked: Boolean = false) : MarketHttp {
        val requests = mutableListOf<Pair<String, Map<String, String>>>()
        override fun get(url: String, headers: Map<String, String>, max: Int): MarketResponse {
            requests += url to headers
            if (down) throw java.net.UnknownHostException("offline")
            if (blocked) throw IOException("refused")
            if (url == INDEX) {
                if (status != 200) return MarketResponse(status)
                if (headers["If-None-Match"] == etag) return MarketResponse(304)
                val body = Json.stringify(index).toByteArray()
                return MarketResponse(200, mapOf("etag" to etag), if (body.size > max) null else body)
            }
            val name = files.keys.firstOrNull { url.endsWith(it) } ?: return MarketResponse(404)
            val b = files.getValue(name)
            return MarketResponse(200, emptyMap(), if (b.size > max) null else b)
        }
    }

    @Test fun `index - good entries kept, every broken one left out with its reason`() {
        val r = Market.parseIndex(index)
        assertTrue(r.ok)
        assertEquals(kept, r.packs.map { it.id })
        val dropped = (fx["dropped"] as List<*>).map { it as Map<*, *> }
        assertEquals(dropped.map { LeftOut(it["where"] as String, MarketWords.EN.getValue(it["reason"] as String)) }, r.dropped)
        val de = Market.parseIndex(Json.stringify(index), MarketWords.of("de"))
        assertEquals(dropped.map { MarketWords.DE.getValue(it["reason"] as String) }, de.dropped.map { it.reason })
        assertTrue(r.packs[1].modules)
        assertFalse(r.packs[0].modules)
        assertEquals("Ein rosa Akzent", r.packs[0].description("de"))
        assertEquals(MarketWords.EN["unread"], Market.parseIndex("{ nope").reason)
        assertFalse(Market.parseIndex(mapOf("packs" to "x")).ok)
        assertEquals(kept, Market.parseIndex((index as Map<*, *>)["packs"]).packs.map { it.id })
        assertEquals(kept, Market.parseIndex(Json.stringify(index).toByteArray()).packs.map { it.id })
    }

    @Test fun `versions - semver order, a broken version first`() {
        for (v in fx["versions"] as List<*>) {
            val (a, b, want) = v as List<*>
            val w = (want as Number).toInt()
            assertEquals("$a vs $b", w, Market.compareVersions(a as String, b as String))
            assertEquals("$b vs $a", -w, Market.compareVersions(b, a))
        }
    }

    @Test fun `updates - newer versions of installed packs only`() {
        val u = fx["updates"] as Map<*, *>
        val installed = (u["installed"] as Map<*, *>).map { (k, v) -> k as String to v as String }.toMap()
        val want = (u["want"] as List<*>).map { it as Map<*, *> }
        val got = Market.updates(Market.parseIndex(index).packs, installed)
        assertEquals(want.map { listOf(it["id"], it["from"], it["to"]) }, got.map { listOf(it.id, it.from, it.to) })
    }

    @Test fun `downloads - the size and sha256 of the index, or refused with a clear line`() {
        val s = Server()
        for (d in (fx["downloads"] as List<*>).map { it as Map<*, *> }) {
            val e = entry(d["entry"] as String)
            val b = bytes(d["file"] as String)
            val ok = d["ok"] == true
            assertEquals("${d["entry"]} with ${d["file"]}", if (ok) null else MarketWords.EN[d["reason"] as String], Market.checkDownload(b, e))
            s.files.clear(); s.files[e.url.substringAfterLast('/')] = b
            val r = MarketClient(INDEX, s, words = MarketWords.of("de")).download(e)
            assertEquals(ok, r.ok)
            if (ok) assertTrue(b.contentEquals(r.bytes)) else assertEquals(MarketWords.DE[d["reason"] as String], r.reason)
        }
        assertTrue(MarketWords.EN.getValue("shaMismatch").contains("does not match the marketplace's sha256"))
    }

    @Test fun `requests carry nothing about the person`() {
        val s = Server(files = mutableMapOf("org.test.dawn-1.0.0.stillpack" to bytes("dawn.stillpack"), "previews/org.test.dawn.png" to byteArrayOf(0x89.toByte(), 0x50, 0x4e, 0x47, 0, 0, 0, 0)))
        val m = MarketClient(INDEX, s)
        m.browse(); m.browse()
        m.download(entry("org.test.dawn"))
        m.preview(entry("org.test.dawn"))
        assertEquals(4, s.requests.size)
        for ((url, headers) in s.requests) {
            assertFalse(url, url.contains('?') || url.contains('#'))
            assertEquals(emptyList<String>(), headers.keys.filter { it != "If-None-Match" })
        }
        assertEquals("https://packs.example.org/still-packs/previews/org.test.dawn.png", s.requests[3].first)
        // An address with a query is never asked.
        val q = Server()
        val bad = MarketClient("$INDEX?id=tim", q)
        val r = bad.browse()
        assertFalse(r.ok)
        assertEquals(MarketWords.EN["address"], r.line)
        val e = entry("org.test.dawn")
        val withQuery = MarketEntry(e.id, e.name, e.author, e.description, e.version, "https://x.org/a.stillpack?u=1", e.sha256, e.size, e.apps, e.forms, e.modules, e.previews)
        assertEquals(MarketWords.EN["address"], bad.download(withQuery).reason)
        assertEquals(0, q.requests.size)
        // A preview outside the index's own place is never asked.
        val away = MarketEntry(e.id, e.name, e.author, e.description, e.version, e.url, e.sha256, e.size, e.apps, e.forms, e.modules, listOf("https://elsewhere.org/x.png"))
        assertFalse(m.preview(away).ok)
        assertEquals(4, s.requests.size)
    }

    @Test fun `the ETag cache - asked again only if changed, kept across starts`() {
        val s = Server()
        val store = MemoryMarketStore()
        val m = MarketClient(INDEX, s, store)
        val first = m.browse()
        assertTrue(first.ok)
        assertEquals(kept, first.packs.map { it.id })
        assertNull(s.requests[0].second["If-None-Match"])
        assertEquals("\"v1\"", (Json.parse(store.load()!!) as Map<*, *>)["etag"])
        val again = m.browse()
        assertEquals("\"v1\"", s.requests[1].second["If-None-Match"])
        assertEquals(first.packs.map { it.id }, again.packs.map { it.id })
        // A new start reads the kept list and asks "if changed" too.
        val m2 = MarketClient(INDEX, s, store)
        assertEquals(kept, m2.cached()!!.packs.map { it.id })
        m2.browse()
        assertEquals("\"v1\"", s.requests[2].second["If-None-Match"])
        // Changed: a 200 with a new tag replaces the list.
        s.etag = "\"v2\""
        s.index = mapOf("format" to 1.0, "packs" to listOf(((index as Map<*, *>)["packs"] as List<*>)[0]))
        assertEquals(listOf("org.test.dawn"), m2.browse().packs.map { it.id })
        assertEquals("\"v2\"", (Json.parse(store.load()!!) as Map<*, *>)["etag"])
        // A list for another index is not used.
        assertNull(MarketClient("https://other.example.org/index.json", s, store).cached())
    }

    @Test fun `updates look at most once a day, Browse always asks`() {
        var now = 1_000_000L
        val s = Server()
        val m = MarketClient(INDEX, s, now = { now }, open = true)
        val installed = mapOf("org.test.dawn" to "0.9.0")
        assertEquals(listOf("1.0.0"), m.updates(installed).map { it.to })
        assertEquals(1, s.requests.size)
        now += 60 * 60 * 1000
        assertEquals(listOf("1.0.0"), m.updates(installed).map { it.to })
        assertEquals("no request within a day", 1, s.requests.size)
        now += Market.DAY
        m.updates(installed)
        assertEquals("a day later it asks, if changed", 2, s.requests.size)
        assertEquals("\"v1\"", s.requests[1].second["If-None-Match"])
        m.browse()
        assertEquals(3, s.requests.size)
        m.updates(installed, force = true)
        assertEquals(4, s.requests.size)
        // Offline: tried once, then quiet until tomorrow.
        val off = Server(down = true)
        val m3 = MarketClient(INDEX, off, now = { now }, open = true)
        assertEquals(emptyList<MarketUpdate>(), m3.updates(installed))
        assertEquals(emptyList<MarketUpdate>(), m3.updates(installed))
        assertEquals(1, off.requests.size)
    }

    @Test fun `closed - nothing looks for updates, whatever is asked`() {
        val s = Server()
        assertEquals(0, MarketClient(INDEX, s, open = false).updates(mapOf("org.test.dawn" to "0.9.0"), force = true).size)
        assertEquals(0, s.requests.size)
        assertEquals("one value for web and Android", Market.OPEN, MarketClient(INDEX, s).open)
    }

    @Test fun `offline is a quiet line, never an error`() {
        val s = Server(down = true)
        val r = MarketClient(INDEX, s, words = MarketWords.of("de")).browse()
        assertEquals(listOf(false, true, MarketWords.DE["offline"], 0), listOf(r.ok, r.offline, r.line, r.packs.size))
        val store = MemoryMarketStore()
        s.down = false
        MarketClient(INDEX, s, store).browse()
        s.down = true
        val stale = MarketClient(INDEX, s, store).browse()
        assertEquals(listOf(true, true, MarketWords.EN["stale"], 2), listOf(stale.ok, stale.offline, stale.line, stale.packs.size))
        // No index published yet (404): an empty market, said quietly.
        val g = MarketClient(INDEX, Server(status = 404)).browse()
        assertEquals(listOf(false, false, MarketWords.EN["unpublished"], 0), listOf(g.ok, g.offline, g.line, g.packs.size))
        assertEquals(MarketWords.DE["unpublished"], MarketClient(INDEX, Server(status = 404), words = MarketWords.of("de")).browse().line)
        // A server error: not reachable, quiet too.
        val b = MarketClient(INDEX, Server(status = 503)).browse()
        assertEquals(listOf(false, false, MarketWords.EN["unavailable"]), listOf(b.ok, b.offline, b.line))
        // Reached nothing, but there is a connection: not Offline.
        val shut = MarketClient(INDEX, Server(blocked = true))
        assertEquals(listOf(false, MarketWords.EN["unavailable"]), shut.browse().let { listOf(it.offline, it.line) })
        assertEquals(MarketWords.EN["downloadFailed"], shut.download(entry("org.test.dawn")).reason)
        // Before Browse is pressed nothing is asked.
        val quiet = Server()
        assertEquals(0, MarketClient(INDEX, quiet).updates(mapOf("org.test.dawn" to "0.1.0"), ask = false).size)
        assertEquals(0, quiet.requests.size)
        // A list from before stays on any error, 404 included, with the not reachable line.
        for (status in listOf(404, 503)) {
            val kept = MemoryMarketStore()
            val up = Server()
            MarketClient(INDEX, up, kept).browse()
            up.status = status
            val k = MarketClient(INDEX, up, kept).browse()
            assertEquals(listOf(true, false, MarketWords.EN["staleAway"], 2), listOf(k.ok, k.offline, k.line, k.packs.size))
        }
        val down = MarketClient(INDEX, s).download(entry("org.test.dawn"))
        assertEquals(listOf(false, true, MarketWords.EN["downloadOffline"]), listOf(down.ok, down.offline, down.reason))
    }

    @Test fun `a download goes through the normal add, inspect shows its code first`() {
        val packs = Fx.engine()
        val s = Server(files = mutableMapOf("org.test.dusk-2.1.0-beta.1.stillpack" to bytes("dusk.stillpack"), "org.test.dawn-1.0.0.stillpack" to bytes("dawn.stillpack")))
        val m = MarketClient(INDEX, s)
        val d = m.download(entry("org.test.dusk"))
        val info = packs.inspect(d.bytes!!)
        assertEquals(listOf(true, "org.test.dusk", "2.1.0-beta.1", null), listOf(info.ok, info.id, info.version, info.installed))
        assertEquals(listOf("still-music.player" to emptyList<String>()), info.modules.map { it.slot to it.hosts })
        assertTrue(Regex("^[0-9a-f]{64}$").matches(info.fingerprint!!))
        val before = packs.list().size
        val r = packs.add(d.bytes!!, source = "market")
        assertTrue(r.ok); assertTrue(r.modules)
        assertEquals(before + 1, packs.list().size)
        assertEquals(false, packs.list()[0].parts.first { it.part == "modules" }.on)
        assertEquals("2.1.0-beta.1", packs.inspect(d.bytes!!).installed)
        val a = packs.add(m.download(entry("org.test.dawn")).bytes!!, source = "market")
        assertTrue(a.ok)
        assertEquals("#f2b8c6", Fx.at(packs.resolved, "colors.dark.still-accent"))
        assertFalse(packs.inspect(byteArrayOf(1, 2, 3)).ok)
    }

    @Test fun `previews - PNG or WebP beside the index, kept for the session`() {
        val png = byteArrayOf(0x89.toByte(), 0x50, 0x4e, 0x47, 13, 10, 26, 10)
        val s = Server(files = mutableMapOf("previews/org.test.dawn.png" to png))
        val m = MarketClient(INDEX, s)
        val r = m.preview(entry("org.test.dawn"))
        assertEquals(listOf(true, "image/png"), listOf(r.ok, r.type))
        m.preview(entry("org.test.dawn"))
        assertEquals(1, s.requests.size)
        s.files["previews/org.test.dawn.png"] = "<svg/>".toByteArray()
        assertFalse(MarketClient(INDEX, s).preview(entry("org.test.dawn")).ok)
    }
}

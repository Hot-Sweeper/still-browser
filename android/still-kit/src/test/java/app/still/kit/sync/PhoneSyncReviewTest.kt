// The faults an independent review found (plans/HOME-SYNC.md), as a phone meets them: each test
// failed on the kit before. The computers here are made of the kit's own handshake and
// signatures and answer whatever a test wants, a device gone bad too; the clock is the test's.
// The same faults on a computer: ui/sync/test/review.test.mjs, and review2.test.mjs and
// review3.test.mjs for the second and the third review (r2 and r3 here).
package app.still.kit.sync

import app.still.kit.packs.FolderPackStore
import app.still.kit.packs.Json
import app.still.kit.packs.PackFiles
import app.still.kit.packs.PackZip
import app.still.kit.packs.StillPacks
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.nio.file.Files
import java.util.concurrent.CountDownLatch

private const val DAY = 24 * 3600_000L

@Suppress("UNCHECKED_CAST")
private fun Any?.m() = this as Map<String, Any?>

private class Open(val kIn: ByteArray, val kOut: ByteArray)

class PhoneSyncReviewTest {
    private var wall = 1_800_000_000_000L
    private lateinit var tmp: File
    private val music = Json.parse("""{"settings":[{"key":"crossfade","type":"number","min":0,"max":12},{"key":"rows.live","type":"switch"},{"key":"density","type":"text"},{"key":"speed","type":"number","min":0,"max":4}]}""").m()

    /** A computer: its keys, the fields it has to give (each with its own seq) and all it heard. */
    private inner class Desk(val name: String) {
        val keys = DeviceKeys.create()
        val url = "https://${name.lowercase()}.tail1234.ts.net:4750"
        val fields = ArrayList<Pair<Triple<String, String, String>, Map<String, Any?>>>()
        val heard = LinkedHashMap<String, Map<String, Any?>>() // type|key|path -> the newest field the phone sent
        val asked = ArrayList<String>()
        /** Instead of the answer it would give: raw bytes. */
        var says: (() -> ByteArray)? = null
        /** Before it answers an exchange. */
        var before: () -> Unit = {}
        var up = true
        /** How far its clock is off. */
        var off = 0L
        /** Pack files it has: sha256 -> bytes. */
        val packs = HashMap<String, ByteArray>()
        /** Its answer to an exchange, when it is not 200. */
        var status = 200
        private val count = keys.id.reversed()
        private val sessions = HashMap<String, Open>()

        fun at(ms: Long = wall, n: Int = 0) = Stamp.format(ms, n, keys.id)
        fun says(type: String, key: String, path: String, v: Any?, at: String = at()) {
            fields += Triple(type, key, path) to signed(type, key, path, Field(v, at))
        }
        fun signed(type: String, key: String, path: String, f: Field) = f.copy(sig = SyncKeys.b64(keys.sign(fieldMessage(type, key, path, f).toByteArray()))).wire()
        fun gone(type: String, key: String, path: String) = signed(type, key, path, Field.from(mapOf("gone" to true, "at" to at()))!!)
        /** What it sends along when it says this phone was Disconnected. */
        var proof: List<Any?> = emptyList()
        /** It goes on with a pairing for that word (`old`), and says the bare word again at this step: hello, nonce or confirm. */
        var again = "hello"
        private val nR = Pairing.nonce()
        /** It refuses every session, with these words. */
        var refuses: List<Any?>? = null
        /** The word that a device was Disconnected, by this one. */
        fun word(id: String) = linkedMapOf("type" to REVOKED, "key" to "", "fields" to mapOf(key("device", id) to signed(REVOKED, "", key("device", id), Field(mapOf("name" to "x"), at()))))

        fun answer(url: String, headers: Map<String, String>, body: ByteArray?): HttpAnswer {
            if (!up) throw java.io.IOException("offline")
            val route = url.substringAfter("$SYNC_API/")
            asked += route
            if (route == "hello") return HttpAnswer(200, "{\"still\":\"sync\"}".toByteArray())
            if (route == "pair/hello" && again != "hello") Json.parse(String(body!!)).m().takeIf { it["old"] == true }?.let { b ->
                val commit = Pairing.commit(keys.public, PublicKeys(b["x"] as String, b["s"] as String), nR)
                return HttpAnswer(200, Json.stringify(linkedMapOf("id" to keys.id, "name" to name, "kind" to "computer", "x" to keys.xB64, "s" to keys.sB64, "pairing" to "p1", "commit" to SyncKeys.b64(commit))).toByteArray())
            }
            if (route == "pair/nonce" && again != "nonce") return HttpAnswer(200, Json.stringify(linkedMapOf("nonce" to SyncKeys.b64(nR))).toByteArray())
            if (route.startsWith("pair/")) return HttpAnswer(403, Json.stringify(linkedMapOf("error" to "disconnected", "records" to proof)).toByteArray())
            if (route == "session" && refuses != null) return HttpAnswer(403, Json.stringify(linkedMapOf("error" to "not-paired", "records" to refuses)).toByteArray())
            if (route == "session") {
                val b = Json.parse(String(body!!)).m()
                val hs = NoiseKK(false, SYNC_PROLOGUE, keys.x, SyncKeys.unb64(phoneX())!!)
                hs.read(SyncKeys.unb64(b["m"] as String)!!)
                val sid = "s${sessions.size}"
                val m = hs.write("{\"session\":\"$sid\"}".toByteArray())
                hs.split().let { sessions[sid] = Open(it.receive.k!!, it.send.k!!) }
                return HttpAnswer(200, Json.stringify(mapOf("m" to SyncKeys.b64(m))).toByteArray())
            }
            if (refuses != null) return HttpAnswer(401, "{}".toByteArray()) // its sessions went with the connection
            val sid = headers.getValue("still-session"); val seq = headers.getValue("still-seq").toLong()
            val s = sessions.getValue(sid)
            val plain = CipherState.decrypt(s.kIn, seq, Pairing.t("still-req", "POST", "$SYNC_API/$route", sid), body!!)
            if (route == "exchange" && status == 429) return HttpAnswer(429, "{\"error\":\"busy\"}".toByteArray())
            val out = if (route.startsWith("file/get/")) packs[route.substring(9)] ?: ByteArray(0) else if (route == "exchange") { before(); says?.invoke() ?: exchange(Json.parse(String(plain)).m()) } else "{}".toByteArray()
            return HttpAnswer(200, CipherState.encrypt(s.kOut, seq, Pairing.t("still-res", "POST", "$SYNC_API/$route", sid, "200"), out))
        }

        private fun exchange(b: Map<String, Any?>): ByteArray {
            for (r in b["records"] as List<*>) for ((p, f) in r.m()["fields"].m()) heard["${r.m()["type"]}|${r.m()["key"]}|$p"] = f.m()
            val since = (b["since"] as String).let { if (it.startsWith(count)) it.substring(17).toInt() else 0 }
            val due = fields.drop(since).groupBy { it.first.first to it.first.second }.map { (k, fs) -> linkedMapOf("type" to k.first, "key" to k.second, "fields" to fs.associate { it.first.third to it.second }) }
            return Json.stringify(linkedMapOf("t" to (wall + off).toDouble(), "have" to b["seq"], "seq" to "$count-${fields.size}", "records" to due, "want" to emptyList<Any?>())).toByteArray()
        }
        fun peer() = linkedMapOf("name" to name, "kind" to "computer", "x" to keys.xB64, "s" to keys.sB64, "url" to url)
    }

    private val desks = ArrayList<Desk>()
    private val net = SyncTransport { url, headers, body -> desks.first { url.startsWith(it.url) }.answer(url, headers, body) }
    private fun phoneX() = json("sync/device.sealed")["x"] as String
    private fun file(name: String) = File(tmp, name)
    private fun json(name: String) = Json.parse(file(name).readText()).m()
    private fun set(vararg d: Desk) = d.forEach { x -> if (x !in desks) desks += x }

    private fun phone() = PhoneSync(PhoneSyncConfig(file("sync"), file("packs"), "still-music", "Still Music on Test", contract = music), PlainBox, net, now = { wall })
    /** The phone, connected to these (as Connect leaves it), what it had with the ones before kept. */
    private suspend fun connected(vararg d: Desk): PhoneSync {
        set(*d)
        if (!file("sync/device.sealed").exists()) phone().close()
        val had = file("sync/peers.json").takeIf { it.isFile }?.let { Json.parse(it.readText()).m()["peers"]?.m() }.orEmpty()
        file("sync/peers.json").writeText(Json.stringify(linkedMapOf("v" to 3.0, "device" to PublicKeys(json("sync/device.sealed")["x"] as String, json("sync/device.sealed")["s"] as String).let { SyncKeys.deviceId(SyncKeys.unb64(it.x)!!, SyncKeys.unb64(it.s)!!) },
            "peers" to had + d.filter { it.keys.id !in had }.associate { it.keys.id to it.peer() })))
        return phone().also { it.setHome(true) }
    }
    /** The app, on the test's clock: what it writes has the time it was written. */
    private fun app(): StillPacks {
        val folder = FolderPackStore(file("packs"))
        return StillPacks("still-music", contract = music, store = object : app.still.kit.packs.PackStore by folder { override fun saveState(json: String) { folder.saveState(json); file("packs/state.json").setLastModified(wall) } })
    }
    private fun settings() = json("packs/state.json")["user"].m()["settings"].m()
    private fun test(fn: suspend () -> Unit) = runBlocking {
        tmp = Files.createTempDirectory("still-phone-review").toFile()
        try { withTimeout(60_000) { fn() } } finally { tmp.setWritable(true); file("packs").setWritable(true); tmp.deleteRecursively() }
    }
    private fun sent(d: Desk, key: String) = d.heard["settings|still-music|$key"]

    private fun pack(id: String, version: String = "1.0.0") = PackZip.write(PackFiles().apply { put("still-pack.json", """{"format":1,"id":"$id","name":"$id","version":"$version","author":"Example","look":[{"colors":{"dark":{"still-accent":"#9ccf8f"}}}]}""".toByteArray()) })
    /** The desk has a pack: its file (or only the word of it) and its place in the shared list. */
    private fun Desk.has(id: String, bytes: ByteArray = pack(id), place: Double = 1.0, file: Boolean = true): String {
        val sha = PackZip.sha256(bytes)
        if (file) packs[sha] = bytes
        says(PACKS_STATE, "", key("pack", id), mapOf("file" to sha))
        says(PACKS_STATE, "", key("list", "shared", id, "on"), true)
        says(PACKS_STATE, "", key("list", "shared", id, "place"), place)
        return sha
    }
    private fun installed() = json("packs/state.json")["installed"].m().keys
    private fun listed() = json("packs/state.json")["shared"].m()["packs"].m().keys - setOf("app.still.base", "app.still.still")
    private fun packFiles() = file("packs/files").list().orEmpty().toList()
    private fun said(d: Desk, vararg path: String) = d.heard["$PACKS_STATE||${key(*path)}"]

    @Test fun f01_aNewDeviceAfterAQuietMonthWipesNothing() = test {
        val old = Desk("Old"); val new = Desk("New")
        app().run { setUserSetting("crossfade", 4.0); setUserSetting("rows.live", false); setUserSetting("density", "roomy"); setUserSetting("speed", 2.0) }
        connected(old).run { syncNow(); close() }
        old.up = false
        wall += 31 * DAY
        val sync = connected(new)
        sync.syncNow()
        assertEquals("all as it was", setOf("crossfade", "rows.live", "density", "speed"), settings().keys)
        assertEquals("and the new device has it", 4.0, sent(new, "crossfade")?.get("v"))
        sync.close()
    }

    @Test fun f02_aChangeTooFarAheadComesWhenItsTimeHasCome() = test {
        val d = Desk("Space")
        app()
        val sync = connected(d)
        d.says("settings", "still-music", "density", "tight")
        d.says("settings", "still-music", "crossfade", 9.0, d.at(wall + 10 * 60_000 + 5000))
        sync.syncNow()
        assertEquals("the other one is here", "tight", settings()["density"])
        assertFalse("not yet", settings().containsKey("crossfade"))
        wall += 10_000
        sync.syncNow()
        assertEquals(9.0, settings()["crossfade"])
        sync.close()
    }

    @Test fun f03_aWrongClockOnceRevertsNothingLater() = test {
        val d = Desk("Space")
        app().setUserSetting("crossfade", 1.0)
        wall += 400 * DAY // the phone's clock is wrong
        val sync = connected(d)
        sync.syncNow()
        app().setUserSetting("crossfade", 2.0)
        sync.syncNow()
        wall -= 400 * DAY
        for (v in listOf(3.0, 4.0)) {
            wall += 60_000
            app().setUserSetting("crossfade", v)
            sync.syncNow()
            assertEquals("it stays", v, settings()["crossfade"])
            assertEquals("and goes out", v, sent(d, "crossfade")?.get("v"))
            assertTrue("with a time that is right", Stamp.wall(sent(d, "crossfade")?.get("at") as String) <= wall + MAX_AHEAD_MS)
        }
        // The phone started again: the same.
        sync.close()
        app().setUserSetting("crossfade", 5.0)
        connected(d).run { syncNow(); close() }
        assertEquals(5.0, sent(d, "crossfade")?.get("v"))
    }

    @Test fun f04_aFolderThatCannotBeReadOrWrittenLosesNothing() = test {
        val d = Desk("Space"); val lost = Desk("Lost")
        app().setUserSetting("crossfade", 1.0)
        val sync = connected(d, lost)
        sync.syncNow()
        // state.json makes no sense: it stays as it is, and what was heard is kept.
        val good = file("packs/state.json").readText()
        file("packs/state.json").writeText(good.dropLast(9))
        d.says("settings", "still-music", "density", "tight")
        d.says(REVOKED, "", key("device", lost.keys.id), mapOf("name" to "Lost"))
        sync.syncNow()
        assertEquals("not written over", good.dropLast(9), file("packs/state.json").readText())
        assertEquals("the Disconnect holds", listOf("Space"), sync.status.value.devices.map { it.name })
        sync.close()
        val again = phone()
        assertEquals("on disk too", listOf("Space"), again.status.value.devices.map { it.name })
        // Read only: the same, and all of it is in the folder once it can be written.
        file("packs/state.json").writeText(good)
        file("packs").setWritable(false)
        d.says("settings", "still-music", "speed", 3.0)
        again.syncNow()
        file("packs").setWritable(true)
        d.up = false
        d.fields.clear()
        again.syncNow()
        assertEquals(mapOf("crossfade" to 1.0, "density" to "tight", "speed" to 3.0), settings().toSortedMap())
        again.close()
    }

    @Test fun f05_aBadDeviceFillsNothingForGood() = test {
        val bad = Desk("Bad"); val d = Desk("Space")
        app()
        for (i in 0 until 10_200) bad.says("settings", "still-x", "k$i", 1.0)
        val sync = connected(bad)
        sync.syncNow()
        fun kept() = json("sync/store.json")["records"].m()["settings|still-x"]?.m()?.get("fields")?.m()?.size ?: 0
        assertTrue("${kept()} kept", kept() in 1..10_000)
        sync.disconnect(bad.keys.id, 0)
        sync.close()
        assertEquals("gone with it", 0, kept())
        d.says("settings", "still-music", "density", "tight")
        connected(d).run { syncNow(); assertEquals(null, status.value.devices.single().error); close() }
        assertEquals("tight", settings()["density"])
    }

    @Test fun f07_noAnswerStopsAPhone() = test {
        val bad = Desk("Bad"); val d = Desk("Space")
        app()
        val sync = connected(bad, d)
        var deep: Any? = "x"
        repeat(2000) { deep = listOf(deep) }
        d.says("settings", "still-music", "density", "tight")
        for (n in listOf(100_000, 2_000)) {
            bad.says = { ("{\"t\":$wall,\"have\":\"\",\"seq\":\"${"0".repeat(16)}-1\",\"want\":[],\"records\":[{\"type\":\"profile\",\"key\":\"still-music/x\",\"fields\":{\"a\":{\"at\":\"${bad.at()}\",\"sig\":\"x\",\"v\":" + "[".repeat(n) + "]".repeat(n) + "}}}]}").toByteArray() }
            assertTrue("the other one still syncs", sync.syncNow())
            assertTrue("said", sync.status.value.devices.first { it.name == "Bad" }.error != null)
            assertEquals("tight", settings()["density"])
        }
        // Not that deep, and signed: read, but no value a record may hold.
        bad.says = null
        var nine: Any? = "x"
        repeat(9) { nine = listOf(nine) }
        bad.says("profile", "still-music/evening", "a", nine)
        sync.syncNow()
        assertFalse(json("sync/store.json")["records"].m().containsKey("profile|still-music/evening"))
        sync.close()
    }

    @Test fun f08_aDisconnectWaitsForNobody() = test {
        val bad = Desk("Bad")
        app()
        val stalls = CountDownLatch(1); val there = CountDownLatch(1)
        val sync = connected(bad)
        bad.before = { there.countDown(); stalls.await(30, java.util.concurrent.TimeUnit.SECONDS) }
        kotlinx.coroutines.coroutineScope {
            val going = async(kotlinx.coroutines.Dispatchers.IO) { sync.syncNow() }
            there.await()
            app().setUserSetting("density", "secret")
            bad.says("settings", "still-music", "crossfade", 7.0)
            bad.asked.clear()
            try {
                withTimeout(5000) { sync.disconnect(bad.keys.id, 0) }
                assertFalse("forgotten on disk", file("sync/peers.json").readText().contains(bad.keys.id))
                assertTrue("and the others will hear", file("sync/store.json").readText().contains("device/${bad.keys.id}"))
            } finally { stalls.countDown() }
            going.await()
        }
        assertFalse("nothing it said afterwards is taken", settings().containsKey("crossfade"))
        assertFalse("and it read nothing more", bad.heard.toString().contains("secret"))
        assertEquals("only the word itself", emptyList<String>(), bad.asked.filter { it != "session" && it != "disconnect" })
        sync.close()
    }

    @Test fun f09_whatADisconnectedDeviceMadeIsThisPhonesWord() = test {
        val gone = Desk("Gone"); val d = Desk("Space")
        app()
        gone.says("settings", "still-music", "crossfade", 6.0)
        val sync = connected(gone, d)
        d.up = false
        sync.syncNow()
        assertEquals(6.0, settings()["crossfade"])
        sync.disconnect(gone.keys.id, 0)
        d.up = true
        sync.syncNow()
        val f = sent(d, "crossfade")!!
        assertEquals(6.0, f["v"])
        assertEquals("a device the others hear", sync.status.value.device, Stamp.parse(f["at"] as String)!!.device)
        assertEquals("at the time it was made", wall, Stamp.wall(f["at"] as String))
        assertEquals(6.0, settings()["crossfade"])
        sync.close()
    }

    @Test fun f10_aResetIsAResetAndALostFileIsNone() = test {
        val d = Desk("Space")
        app().run { setUserSetting("crossfade", 4.0); setUserSetting("rows.live", false); setUserSetting("density", "roomy"); setUserSetting("speed", 2.0) }
        val sync = connected(d)
        sync.syncNow()
        app().run { for (k in listOf("crossfade", "rows.live", "density", "speed")) setUserSetting(k, null) }
        sync.syncNow()
        assertEquals("it stays reset", emptySet<String>(), settings().keys)
        for (k in listOf("crossfade", "rows.live", "density", "speed")) assertEquals(k, true, sent(d, k)?.get("gone"))
        // The app's file is gone: the app starts anew, and what the others have comes back.
        app().setUserSetting("crossfade", 5.0)
        sync.syncNow()
        file("packs/state.json").delete()
        app()
        sync.syncNow()
        assertEquals(5.0, sent(d, "crossfade")?.get("v"))
        assertEquals(5.0, settings()["crossfade"])
        sync.close()
    }

    /* ------------------------------------------------------------ the second review */

    /** The phone starts with its clock behind (a flat battery) before the time is right again. */
    @Test fun r2_01_aClockBehindForAMomentLosesNothing() = test {
        val d = Desk("Space")
        val sync = connected(d)
        d.says("settings", "still-music", "crossfade", 1.0)
        app(); sync.syncNow()
        assertEquals(1.0, settings()["crossfade"])
        d.up = false
        wall += DAY
        app().setUserSetting("crossfade", 2.0) // offline, a day later
        sync.syncNow(); sync.close()
        wall -= 3 * DAY
        phone().run { syncNow(); close() }
        wall += 3 * DAY + 60_000
        d.up = true
        phone().run { syncNow(); close() }
        val at = sent(d, "crossfade")?.get("at") as String?
        assertEquals("it is sent", 2.0, sent(d, "crossfade")?.get("v"))
        assertTrue("and newer than what it replaced: $at", at!! > (d.fields.first { it.first.third == "crossfade" }.second["at"] as String))
    }

    /** Two clocks more than ten minutes apart: nothing is taken or put right, and the reason is said. */
    @Test fun r2_01_twoClocksThatDoNotAgreeDoNotSync() = test {
        val d = Desk("Space")
        val sync = connected(d)
        app().setUserSetting("crossfade", 1.0)
        d.says("settings", "still-music", "density", "tight")
        for (off in listOf(-DAY, DAY)) {
            d.off = off
            sync.syncNow()
            assertEquals("clock-off", sync.status.value.devices.single().error)
            assertFalse(settings().containsKey("density"))
        }
        d.off = 5 * 60_000
        sync.syncNow()
        assertEquals(null, sync.status.value.devices.single().error)
        assertEquals("tight", settings()["density"])
        sync.close()
    }

    /** A file nobody names any more goes, after a while; what the app put there itself stays. */
    @Test fun r2_03_filesNobodyNamesGo() = test {
        val d = Desk("Space")
        app()
        d.has("ink"); d.has("moss")
        val sync = connected(d)
        sync.syncNow()
        assertEquals(setOf("ink", "moss"), installed())
        assertEquals(2, packFiles().size)
        // A newer ink: the old file has no name left.
        wall += 1000
        d.has("ink", pack("ink", "2.0.0"))
        sync.syncNow()
        assertEquals(3, packFiles().size)
        val own = "f".repeat(64).also { FolderPackStore(file("packs")).writePack(it, ByteArray(9)) }
        file("packs/files").listFiles()!!.forEach { it.setLastModified(System.currentTimeMillis() - 11 * 60_000) }
        sync.syncNow()
        assertEquals("the old ink is gone, the app's own file is not", 3, packFiles().size)
        assertTrue("$own.stillpack" in packFiles())
        val fps = json("packs/state.json")["installed"].m().values.map { it.m()["fingerprint"] }
        for (fp in fps) assertTrue("$fp.stillpack" in packFiles())
        sync.close()
    }

    /** A record that names a file with another pack in it: never kept, asked for once. */
    @Test fun r2_03_aFileOfAnotherPackIsNotKept() = test {
        val d = Desk("Space")
        app()
        d.has("ink", pack("moss"))
        val sync = connected(d)
        sync.syncNow(); sync.syncNow()
        assertEquals(emptyList<String>(), packFiles())
        assertEquals(1, d.asked.count { it.startsWith("file/get/") })
        assertEquals(emptySet<String>(), installed())
        sync.close()
    }

    /** No room for more files: one plain line, until the person removes something. */
    @Test fun r2_03_fullIsSaid() = test {
        val d = Desk("Space")
        app()
        d.has("ink")
        connected(d).close()
        val sync = PhoneSync(PhoneSyncConfig(file("sync"), file("packs"), "still-music", "Still Music on Test", contract = music), PlainBox, net, now = { wall }, maxFiles = 1)
        sync.syncNow()
        assertFalse("nothing waits", sync.status.value.full)
        d.has("moss")
        sync.syncNow()
        assertTrue(sync.status.value.full)
        assertEquals(setOf("ink"), installed())
        sync.close()
    }

    /** Only the records come back from before the last sync (the power went): what is changed next still goes out. */
    @Test fun r2_04_recordsOfBeforeLoseNoChange() = test {
        val d = Desk("Space")
        app().setUserSetting("crossfade", 1.0)
        var sync = connected(d)
        sync.syncNow(); sync.close()
        val before = file("sync/store.json").readText()
        app().setUserSetting("density", "tight")
        connected(d).run { syncNow(); close() }
        assertEquals("tight", sent(d, "density")?.get("v"))
        file("sync/store.json").writeText(before)
        app().setUserSetting("density", null)
        app().setUserSetting("speed", 2.0)
        sync = connected(d)
        sync.syncNow()
        assertEquals("the change after it is told", 2.0, sent(d, "speed")?.get("v"))
        sync.close()
    }

    /** What was just made on a new phone stays, also where another device removed one like it long ago. */
    @Test fun r2_05_anOldRemovalTakesNothingFromANewDevice() = test {
        val d = Desk("Space")
        assertTrue(app().add(pack("ink"), "file").ok)
        app().setUserSetting("crossfade", 5.0)
        d.fields += Triple("settings", "still-music", "crossfade") to d.gone("settings", "still-music", "crossfade")
        d.fields += Triple(PACKS_STATE, "", key("pack", "ink")) to d.gone(PACKS_STATE, "", key("pack", "ink"))
        wall += 60_000
        val sync = connected(d)
        sync.syncNow(); sync.syncNow()
        assertEquals(setOf("ink"), installed())
        assertEquals(setOf("ink"), listed())
        assertEquals(5.0, settings()["crossfade"])
        assertTrue("and the others get it", said(d, "pack", "ink")?.get("v") != null && said(d, "list", "shared", "ink", "on")?.get("v") == true)
        assertEquals(5.0, sent(d, "crossfade")?.get("v"))
        sync.close()
    }

    /** A pack whose file is still on its way keeps its place in the list. */
    @Test fun r2_06_aPackOnItsWayKeepsItsPlace() = test {
        val d = Desk("Space")
        app()
        d.has("moss", place = 2.0); d.has("dusk", place = 3.0); d.has("ink", place = 1.0, file = false)
        val sync = connected(d)
        sync.syncNow()
        app().move("dusk", 0) // the app writes its whole list meanwhile
        sync.syncNow(); sync.syncNow()
        for (what in listOf("on", "place")) said(d, "list", "shared", "ink", what).let { assertTrue("nothing is said against it", it == null || it["gone"] != true) }
        d.packs[PackZip.sha256(pack("ink"))] = pack("ink")
        sync.syncNow()
        assertEquals(setOf("ink", "moss", "dusk"), installed())
        assertEquals("above moss, where it was put", listOf("dusk", "ink", "moss"), (json("packs/state.json")["shared"].m()["order"] as List<*>).filter { it in installed() })
        assertEquals(true, json("packs/state.json")["shared"].m()["packs"].m()["ink"].m()["on"])
        sync.close()
    }

    /** The other side still answers the last word: no error, the next sync will do. */
    @Test fun r2_07_busyIsNoError() = test {
        val d = Desk("Space")
        app()
        val sync = connected(d)
        sync.syncNow()
        d.status = 429
        sync.syncNow()
        assertEquals(null, sync.status.value.devices.single().error)
        sync.close()
    }

    /** Packs a bad device made up are in no list once it is Disconnected. */
    @Test fun r2_08_madeUpPacksGoWithTheirDevice() = test {
        val bad = Desk("Bad")
        app()
        for (i in 0 until 50) bad.says(PACKS_STATE, "", key("list", "shared", "made$i", "on"), true)
        val sync = connected(bad)
        sync.syncNow()
        assertEquals("never shown", emptySet<String>(), listed())
        sync.disconnect(bad.keys.id, 0)
        assertEquals(emptySet<String>(), listed())
        assertFalse(file("sync/store.json").readText().contains("made1"))
        sync.close()
    }

    /** Removals that wait for an answer wait on, however few are left of them. */
    @Test fun r2_09_heldStaysHeld() = test {
        val d = Desk("Space")
        val a = app()
        val ids = listOf("ink", "moss", "faint", "dusk")
        for (id in ids) assertTrue(a.add(pack(id), "file").ok)
        val sync = connected(d)
        sync.syncNow()
        wall += 60_000
        for (id in ids.drop(1)) d.fields += Triple(PACKS_STATE, "", key("pack", id)) to d.gone(PACKS_STATE, "", key("pack", id))
        sync.syncNow()
        assertEquals(ids.drop(1).sorted(), sync.status.value.held?.ids?.sorted())
        app().remove("moss")
        sync.syncNow(); sync.syncNow()
        assertEquals(listOf("dusk", "faint"), sync.status.value.held?.ids?.sorted())
        assertEquals(setOf("ink", "faint", "dusk"), installed())
        sync.answerHeld(false)
        assertEquals(null, sync.status.value.held)
        assertEquals(setOf("ink", "faint", "dusk"), installed())
        assertEquals("said again", true, said(d, "pack", "dusk")?.get("v") != null)
        sync.close()
    }

    /** A damaged list of devices: the phone starts, says so until one is connected, and keeps the file. */
    @Test fun r2_11_aBrokenListOfDevicesIsSaid() = test {
        val d = Desk("Space")
        app()
        connected(d).run { syncNow(); close() }
        for (broken in listOf("", "{\"v\":3,\"dev")) {
            file("sync/peers.json").writeText(broken)
            var sync = phone()
            assertTrue(sync.status.value.lost)
            assertEquals(emptyList<SyncDevice>(), sync.status.value.devices)
            assertEquals(broken, file("sync/peers.json.broken").readText())
            sync.close()
            sync = phone()
            assertTrue("until one is connected", sync.status.value.lost)
            sync.close()
            connected(d).run { assertFalse(status.value.lost); syncNow(); assertEquals(null, status.value.devices.single().error); close() }
        }
        // Broken records: all of them come again.
        d.says("settings", "still-music", "speed", 3.0)
        connected(d).run { syncNow(); close() }
        file("sync/store.json").writeText("{\"v\":4,\"dev")
        connected(d).run { syncNow(); close() }
        assertTrue(file("sync/store.json").readText().contains("\"speed\""))
        assertEquals(3.0, settings()["speed"])
    }

    /** What a stop in the middle of a write leaves behind goes. */
    @Test fun r2_11_unfinishedFilesGo() = test {
        app()
        for (p in listOf("sync/.store.json.123.tmp", "packs/.state.json.123.tmp", "packs/files/.x.stillpack.9.tmp")) file(p).run { parentFile!!.mkdirs(); writeText("x"); setLastModified(System.currentTimeMillis() - 2 * 3600_000) }
        file("sync/.peers.json.5.tmp").writeText("now being written")
        phone().close()
        assertEquals(listOf("sync/.peers.json.5.tmp"), tmp.walkTopDown().filter { it.name.endsWith(".tmp") }.map { it.relativeTo(tmp).path }.toList())
    }

    /** One bad computer says this phone is Disconnected: with another connected, its bare word costs nothing. */
    @Test fun r2_02_aBareWordCostsNoConnection() = test {
        val good = Desk("Good"); val bad = Desk("Bad")
        app()
        val sync = connected(good)
        val me = sync.status.value.device
        set(bad)
        sync.connect(bad.url).join()
        assertEquals("refused", sync.status.value.connect?.reason)
        sync.connect(bad.url).join() // Try again
        assertEquals("refused", sync.status.value.connect?.reason)
        // Nor at a later step, where the phone went on to have the codes compared.
        bad.again = "nonce"
        sync.connect(bad.url).join()
        assertEquals(listOf("failed", "refused"), sync.status.value.connect.let { listOf(it?.phase, it?.reason) })
        bad.again = "confirm"
        sync.connect(bad.url).join()
        assertEquals("code", sync.status.value.connect?.phase)
        sync.confirmConnect()!!.join()
        assertEquals(listOf("failed", "refused"), sync.status.value.connect.let { listOf(it?.phase, it?.reason) })
        bad.again = "hello"
        assertEquals("the same phone", me, sync.status.value.device)
        assertEquals(listOf("Good"), sync.status.value.devices.map { it.name })
        sync.syncNow()
        assertEquals(null, sync.status.value.devices.single().error)
        // The signed word of a device that counts is another matter: said first, with who else is lost.
        bad.proof = listOf(mapOf("type" to REVOKED, "key" to "", "fields" to mapOf(key("device", me) to good.signed(REVOKED, "", key("device", me), Field(mapOf("name" to "Phone"), good.at())))))
        sync.connect(bad.url).join()
        assertEquals("disconnected", sync.status.value.connect?.reason)
        assertEquals(listOf("Good"), sync.status.value.connect?.others)
        assertTrue(sync.status.value.disconnected)
        assertEquals("nothing is lost before Try again", me, sync.status.value.device)
        sync.close()
    }

    /* ------------------------------------------------------------ the third review */

    /** The devices the person Disconnected here stay out when this phone gets new keys, also those still in their Undo window. */
    @Test fun r3_01_aDisconnectOutlivesTheKeys() = test {
        val d = Desk("Space"); val lost = Desk("Lost"); val late = Desk("Late")
        app()
        val sync = connected(d, lost, late)
        sync.syncNow()
        val old = sync.status.value.device
        d.up = false
        sync.disconnect(lost.keys.id, 0)
        sync.disconnect(late.keys.id, 30_000)
        d.up = true
        d.proof = listOf(d.word(old))
        sync.connect(d.url).join()
        assertEquals("disconnected", sync.status.value.connect?.reason)
        assertEquals("said once, not beside each device", listOf(null), sync.status.value.devices.map { it.error })
        sync.connect(d.url).join() // Try again: new keys
        assertTrue(sync.status.value.device != old)
        assertEquals("not the two", listOf("Space"), sync.status.value.again)
        sync.close()
        // A stop in the middle: the records are gone, and with them the word. It is said again.
        for (gone in listOf(false, true)) {
            if (gone) file("sync/store.json").delete()
            d.heard.clear()
            val again = connected(d)
            again.syncNow()
            for (x in listOf(lost, late)) {
                val f = d.heard["$REVOKED||${key("device", x.keys.id)}"]
                assertEquals("${x.name} is out", again.status.value.device, Stamp.parse(f?.get("at") as String)?.device)
                assertTrue("with its keys, for one that never met it", d.heard.containsKey("$DEVICES|${again.status.value.device}|${x.keys.id}"))
            }
            again.close()
        }
    }

    /** What others Disconnected is not taken along. */
    @Test fun r3_01_onlyItsOwn() = test {
        val d = Desk("Space"); val good = Desk("Good")
        app()
        val sync = connected(d, good)
        d.says(REVOKED, "", key("device", good.keys.id), mapOf("name" to "Good"))
        sync.syncNow()
        d.proof = listOf(d.word(sync.status.value.device))
        sync.connect(d.url).join(); sync.connect(d.url).join()
        assertFalse(file("sync/store.json").readText().contains(good.keys.id))
        sync.close()
    }

    /** Each Disconnected the other: the word of the one Disconnected here is believed, a stranger's is not. */
    @Test fun r3_02_crossedDisconnects() = test {
        val d = Desk("Space"); val lap = Desk("Laptop"); val stranger = Desk("Stranger")
        app()
        val sync = connected(d, lap)
        sync.syncNow()
        lap.up = false
        sync.disconnect(lap.keys.id, 0)
        d.proof = listOf(stranger.word(sync.status.value.device))
        sync.connect(d.url).join()
        assertEquals("refused", sync.status.value.connect?.reason)
        d.proof = listOf(lap.word(sync.status.value.device))
        sync.connect(d.url).join()
        assertEquals("disconnected", sync.status.value.connect?.reason)
        sync.close()
    }

    /** A computer that no longer takes this phone says why, and the phone says it once. */
    @Test fun r3_02_aRefusedSyncTellsThePhone() = test {
        val d = Desk("Space")
        app()
        val sync = connected(d)
        sync.syncNow()
        d.refuses = listOf(d.word(sync.status.value.device))
        sync.syncNow()
        assertTrue(sync.status.value.disconnected)
        assertEquals(listOf(null), sync.status.value.devices.map { it.error })
        sync.close()
    }

    /** What the app changes while nobody is in reach counts from when it was changed. */
    @Test fun r3_03_aChangeCountsFromWhenItWasMade() = test {
        val d = Desk("Space")
        app()
        val sync = connected(d)
        sync.syncNow()
        app().setUserSetting("crossfade", 2.0) // and the app is gone at once: nothing is told
        wall += 3600_000
        d.says("settings", "still-music", "crossfade", 3.0)
        wall += 3600_000
        sync.syncNow()
        assertEquals("the newer one wins", 3.0, settings()["crossfade"])
        // Home off: told on this phone all the same, when the app says it changed something.
        sync.setHome(false)
        app().setUserSetting("density", "tight")
        val at = wall
        sync.syncSoon().join()
        wall += 3600_000
        app().setUserSetting("speed", 2.0)
        sync.setHome(true)
        assertEquals(at, Stamp.wall(sent(d, "density")?.get("at") as String))
        assertEquals(at + 3600_000, Stamp.wall(sent(d, "speed")?.get("at") as String))
        sync.close()
    }

    /** What the phone says about its devices, here one connected a moment ago, gives an older change no new time. */
    @Test fun r3_03_wordsAboutDevicesMoveNoClock() = test {
        val d = Desk("Space")
        app()
        connected(d).also { it.syncNow() }.close()
        app().setUserSetting("crossfade", 2.0)
        wall += 3600_000
        d.says("settings", "still-music", "crossfade", 3.0)
        wall += 3600_000
        val sync = connected(d, Desk("Laptop"))
        sync.syncNow()
        assertEquals("the newer one wins", 3.0, settings()["crossfade"])
        sync.close()
    }

    /** A damaged list and a disk that cannot be written are said, and no pack goes with the damage. */
    @Test fun r3_04_whyItStandsStill() = test {
        val d = Desk("Space")
        assertTrue(app().add(pack("ink"), "file").ok); assertTrue(app().add(pack("moss"), "file").ok)
        val sync = connected(d)
        sync.syncNow()
        assertEquals(emptyList<String>(), sync.status.value.trouble)
        file("packs/state.json").writeText("{ \"v\": 1, ")
        sync.syncNow()
        assertEquals(listOf("list"), sync.status.value.trouble)
        wall += 60_000
        app().setUserSetting("crossfade", 5.0) // the app writes it anew, empty
        sync.syncNow(); sync.syncNow()
        assertEquals(emptyList<String>(), sync.status.value.trouble)
        for (id in listOf("ink", "moss")) assertTrue("nobody removed $id", said(d, "pack", id)?.get("gone") != true)
        assertEquals(setOf("ink", "moss"), installed())
        file("sync").setWritable(false)
        wall += 60_000
        app().setUserSetting("crossfade", 6.0)
        try {
            sync.syncNow()
            assertEquals(listOf("files"), sync.status.value.trouble)
            assertEquals("no word about the computer", null, sync.status.value.devices.single().error)
        } finally { file("sync").setWritable(true) }
        sync.syncNow()
        assertEquals(emptyList<String>(), sync.status.value.trouble)
        assertEquals(6.0, sent(d, "crossfade")?.get("v"))
        sync.close()
    }

    /** A pack whose file no device brought is named after a while, and Remove lets it go everywhere. */
    @Test fun r3_04_aPackThatWouldWaitForGood() = test {
        val d = Desk("Space")
        app()
        d.has("ink", file = false)
        val sync = connected(d)
        sync.syncNow(); sync.syncNow()
        assertEquals("it may be on its way", emptyList<Any>(), sync.status.value.missing)
        wall += 11 * 60_000
        sync.syncNow()
        assertEquals(listOf("ink" to "ink"), sync.status.value.missing)
        sync.removeMissing("ink")
        assertEquals(emptyList<Any>(), sync.status.value.missing)
        assertEquals(true, said(d, "pack", "ink")?.get("gone"))
        sync.close()
    }

    /** Asleep between a question and its answer: asked once more, no wrong clock. */
    @Test fun r3_06_asleepIsNoWrongClock() = test {
        val d = Desk("Space")
        app()
        d.says("settings", "still-music", "density", "tight")
        val sync = connected(d)
        var first = true
        d.before = { d.off = if (first) -3600_000L else 0L; first = false }
        sync.setHome(true)
        first = true
        sync.syncNow()
        assertEquals(null, sync.status.value.devices.single().error)
        assertEquals("tight", settings()["density"])
        sync.close()
    }
}

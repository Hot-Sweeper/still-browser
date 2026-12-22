// The phone's sync client on its own: the pairing numbers against ui/sync/fixtures/pairing.json
// (written by the JavaScript peer's code), the addresses a phone may ask, its keys at rest and
// what happens when they cannot be opened, files moved to a new phone, and a Disconnect that
// outlives the app (kept on disk, done at the next start, kept until the computer hears it).
package app.still.kit.sync

import app.still.kit.SinceWords
import app.still.kit.packs.Json
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.io.File
import java.nio.file.Files

private val fixtures: File? = listOfNotNull(System.getProperty("still.syncFixtures"), "../ui/sync/fixtures", "src/test/sync-fixtures")
    .map(::File).firstOrNull { File(it, "pairing.json").isFile }

private fun b(s: Any?) = SyncKeys.unb64(s as String)!!

class PhoneSyncTest {
    @Suppress("UNCHECKED_CAST")
    @Test fun pairingFixture() {
        assumeTrue("the sync fixtures are not beside this copy of the kit", fixtures != null)
        val f = Json.parse(File(fixtures, "pairing.json").readText()) as Map<String, Any?>
        val asker = f["asker"] as Map<String, Any?>
        val answerer = f["answerer"] as Map<String, Any?>
        val iX = X25519.of(b(asker["xSecret"]))
        assertEquals(asker["x"], SyncKeys.b64(iX.pub))
        assertEquals(asker["id"], SyncKeys.deviceId(b(asker["x"]), b(asker["s"])))
        val I = PublicKeys(asker["x"] as String, asker["s"] as String)
        val R = PublicKeys(answerer["x"] as String, answerer["s"] as String)
        val nI = b(f["nI"]); val nR = b(f["nR"])
        assertEquals(f["commit"], SyncKeys.b64(Pairing.commit(R, I, nR)))
        assertEquals(f["code"], Pairing.code(I, R, nI, nR))
        val k = Pairing.key(iX, I.x, R.x)
        assertEquals(f["key"], SyncKeys.b64(k))
        // The answerer reaches the same key from its side.
        assertEquals(f["key"], SyncKeys.b64(Pairing.key(X25519.of(b(answerer["xSecret"])), R.x, I.x)))
        val tr = Pairing.transcript(I, R, nI, nR)
        assertEquals(f["proofI"], SyncKeys.b64(Pairing.proofAsker(k, tr)))
        assertEquals(f["proofR"], SyncKeys.b64(Pairing.proofAnswerer(k, tr)))
        val seal = f["seal"] as Map<String, Any?>
        assertEquals(seal["aad"], SyncKeys.b64(Pairing.t("still-req", "POST", "/sync/v1/exchange", "sid")))
        assertEquals(seal["sealed"], SyncKeys.b64(CipherState.encrypt(k, (seal["seq"] as Number).toLong(), b(seal["aad"]), b(seal["plain"]))))
    }

    @Test fun addresses() {
        assertEquals("https://ares.tail1234.ts.net:4750", SyncAddress.origin("https://ares.tail1234.ts.net:4750/"))
        assertEquals("https://ares.tail1234.ts.net", SyncAddress.origin("https://ares.tail1234.ts.net:443"))
        assertEquals("http://127.0.0.1:4750", SyncAddress.origin("http://127.0.0.1:4750", setOf("127.0.0.1")))
        // Any app on the phone may listen on 127.0.0.1: only a test that names it may ask it.
        for (own in listOf("http://127.0.0.1:4750", "http://localhost:4750", "http://[::1]:4750")) {
            assertNull(own, SyncAddress.origin(own))
            assertEquals(emptyList<String>(), SyncAddress.candidates(own, "tail1234.ts.net"))
        }
        // Never plain http on the network, a path, a login, a query or another name.
        for (bad in listOf("http://ares.tail1234.ts.net:4750", "https://ares.tail1234.ts.net/x", "https://a@ares.tail1234.ts.net", "https://ares.tail1234.ts.net?x=1",
            "https://example.com", "http://10.0.2.2:4750", "http://127.0.0.1", "ftp://127.0.0.1:1", "nonsense", null)) assertNull(bad, SyncAddress.origin(bad))
        assertEquals("http://10.0.2.2:4750", SyncAddress.origin("http://10.0.2.2:4750", setOf("10.0.2.2")))
        assertEquals(listOf("https://ares.tail1234.ts.net:4750", "https://ares.tail1234.ts.net:4751", "https://ares.tail1234.ts.net:4752"), SyncAddress.candidates(" Ares ", "tail1234.ts.net"))
        assertEquals(listOf("https://ares.tail1234.ts.net:4800"), SyncAddress.candidates("ares.tail1234.ts.net:4800", null))
        assertEquals(emptyList<String>(), SyncAddress.candidates("ares", null))
        assertEquals(emptyList<String>(), SyncAddress.candidates("ares.example.com", "tail1234.ts.net"))
        assertEquals(emptyList<String>(), SyncAddress.candidates("ares/../x", "tail1234.ts.net"))
    }

    /** The suffix is a VPN's word: one tailnet, spelled as one, or none at all. The sheet shows the whole address. */
    @Test fun tailnetSuffix() {
        assertEquals("tail1234.ts.net", SyncAddress.suffix(listOf("lan, Tail1234.ts.net.")))
        assertNull("two VPNs that name different tailnets: neither", SyncAddress.suffix(listOf("evil.ts.net", "tail1234.ts.net")))
        assertNull(SyncAddress.suffix(listOf("x/y.ts.net", "example.com", "")))
        assertEquals("ares.tail1234.ts.net", SyncAddress.host("https://ares.tail1234.ts.net:4750"))
    }

    /** A device that drips a byte at a time, or never says a thing, holds no request longer than the whole time it has. */
    @Test fun aSlowAnswerEnds() {
        for (first in listOf("HTTP/1.1 200 OK\r\nContent-Length: 1000000\r\n\r\n", "HTTP/1.1 200 OK\r\nX: ")) java.net.ServerSocket(0, 5, java.net.InetAddress.getLoopbackAddress()).use { server ->
            Thread {
                runCatching { server.accept().use { c -> c.getOutputStream().let { o -> o.write(first.toByteArray()); while (true) { o.write('x'.code); o.flush(); Thread.sleep(20) } } } }
            }.apply { isDaemon = true }.start()
            val start = System.nanoTime()
            assertThrows(Exception::class.java) { UrlTransport(readMs = 5000, wordMs = 400).send("http://127.0.0.1:${server.localPort}/", emptyMap(), "{}".toByteArray()) }
            assertTrue("ended in time", System.nanoTime() - start < 4_000_000_000)
        }
    }

    @Test fun keysAtRest() {
        val k = DeviceKeys.create()
        assertTrue(Stamp.isDeviceId(k.id))
        val back = DeviceKeys.of(Json.parse(Json.stringify(k.secrets())) as Map<*, *>)
        assertNotNull(back)
        assertEquals(k.id, back!!.id)
        val msg = "still-field/1".toByteArray()
        assertTrue(SyncKeys.verify(k.sPub, msg, back.sign(msg)))
        // Another device's public key under these secrets does not hold together.
        val other = DeviceKeys.create()
        assertNull(DeviceKeys.of(k.secrets() + ("s" to other.sB64)))
    }

    @Test fun since() {
        val now = 10L * 24 * 3600 * 1000
        assertEquals(SinceWords.Ago.JustNow, SinceWords.of(now - 20_000, now))
        assertEquals(SinceWords.Ago.Minutes(2), SinceWords.of(now - 120_000, now))
        assertEquals(SinceWords.Ago.Hours(3), SinceWords.of(now - 3 * 3600_000L, now))
        assertEquals(SinceWords.Ago.Yesterday, SinceWords.of(now - 30 * 3600_000L, now))
        assertEquals(SinceWords.Ago.Days(4), SinceWords.of(now - 4 * 24 * 3600_000L, now))
    }

    private val offline = SyncTransport { _, _, _ -> throw java.io.IOException("offline") }
    private fun config(dir: File) = PhoneSyncConfig(File(dir, "sync"), File(dir, "packs"), "still-music", "Still Music on Test")
    private fun other(d: DeviceKeys, name: String = "Space Station") = linkedMapOf("name" to name, "kind" to "computer", "x" to d.xB64, "s" to d.sB64, "url" to "https://space.tail1234.ts.net:4750")
    private fun temp(fn: suspend (File) -> Unit) = runBlocking {
        val dir = Files.createTempDirectory("still-phone-sync").toFile()
        try { fn(dir) } finally { dir.deleteRecursively() }
    }
    private fun json(f: File) = Json.parse(f.readText()) as Map<*, *>

    /** A Keystore that does not answer now, or says for good that the key is not there. */
    private class Box(var fail: Exception? = null) : SecretBox {
        override fun seal(plain: ByteArray) = plain.copyOf()
        override fun open(sealed: ByteArray): ByteArray { fail?.let { throw it }; return sealed.copyOf() }
    }

    @Test fun aKeystoreThatDoesNotAnswerKeepsTheKeys() = temp { dir ->
        val box = Box()
        val id = PhoneSync(config(dir), box, offline).run { close(); status.value.device }
        val sealed = File(dir, "sync/device.sealed").readBytes()
        box.fail = java.security.ProviderException("Keystore busy")
        assertThrows(KeysLater::class.java) { PhoneSync(config(dir), box, offline) }
        assertTrue("the sealed keys are as they were", sealed.contentEquals(File(dir, "sync/device.sealed").readBytes()))
        // The app's holder says later, and the next time asked it is the same device.
        val one = PhoneSyncHolder { c, a -> PhoneSync(c, box, offline, approvals = a) }
        assertNull(one.app(config(dir), "Still Music", { emptyMap() }))
        assertTrue(one.later)
        box.fail = null
        val back = one.app(config(dir), "Still Music", { emptyMap() })!!
        assertFalse(one.later)
        assertEquals(id, back.status.value.device)
        back.close()
        // Proven gone: new keys, a new device.
        box.fail = KeysGone("no key")
        val fresh = PhoneSync(config(dir), box, offline)
        assertTrue(fresh.status.value.device != id)
        assertFalse("nothing was connected, so nothing is missed", fresh.status.value.moved)
        fresh.close()
    }

    /** files/sync copied to a new phone: its Keystore has no key for it, and the old phone's devices are not this one's. */
    @Test fun filesOfAnotherPhoneAreNotConnected() = temp { dir ->
        val computer = DeviceKeys.create()
        val box = Box()
        var a = PhoneSync(config(dir), box, offline)
        val old = a.status.value.device
        a.close()
        File(dir, "sync/peers.json").writeText(Json.stringify(linkedMapOf("v" to 3.0, "device" to old, "peers" to linkedMapOf(computer.id to other(computer)))))
        File(dir, "sync/settings.json").writeText("{\"home\":true}")
        a = PhoneSync(config(dir), box, offline)
        assertTrue(a.status.value.home)
        a.setHome(true)
        a.close()
        box.fail = KeysGone("no key")
        val b = PhoneSync(config(dir), box, offline)
        box.fail = null
        assertTrue(b.status.value.device != old)
        assertEquals("not connected", emptyList<SyncDevice>(), b.status.value.devices)
        assertFalse(b.status.value.home)
        assertFalse("and no job", b.status.value.job)
        assertTrue("said plainly", b.status.value.moved)
        b.close()
        val c = PhoneSync(config(dir), box, offline)
        assertTrue("until it is connected", c.status.value.moved)
        assertEquals(emptyList<SyncDevice>(), c.status.value.devices)
        c.close()
        // Even with keys that open: peers that name another device are not this one's.
        File(dir, "sync/peers.json").writeText(Json.stringify(linkedMapOf("v" to 3.0, "device" to old, "peers" to linkedMapOf(computer.id to other(computer)))))
        val d = PhoneSync(config(dir), box, offline)
        assertEquals(emptyList<SyncDevice>(), d.status.value.devices)
        d.close()
    }

    /** The no backup folder never moves to a new phone; files an older kit kept elsewhere come along once. */
    @Test fun theFolderAndroidNeverCopies() = temp { dir ->
        val files = File(dir, "files"); val noBackup = File(dir, "no_backup").apply { mkdirs() }
        assertEquals(File(noBackup, "sync"), syncFolder(files, noBackup))
        File(files, "sync").mkdirs()
        File(files, "sync/device.sealed").writeText("x")
        assertEquals(File(noBackup, "sync"), syncFolder(files, noBackup))
        assertEquals("x", File(noBackup, "sync/device.sealed").readText())
        assertFalse(File(files, "sync").exists())
    }

    /** What the app says counts, whoever made the instance: the job first, then the app. */
    @Test fun theAppHasTheLastWord() = temp { dir ->
        val contract = Json.parse("""{"settings":[{"key":"volume","type":"number","local":true},{"key":"density","type":"text"}]}""") as Map<String, Any?>
        fun holder() = PhoneSyncHolder { c, a -> PhoneSync(c, PlainBox, offline, approvals = a) }
        val c = config(dir)
        assertNull("the app never set it up", holder().job(c.dir, c.packs) { it })
        holder().app(c.copy(contract = contract), "Still Music", { emptyMap() })!!.close()
        val one = holder()
        val job = one.job(c.dir, c.packs) { "$it on Test" }!!
        assertEquals("the job knows which settings sync, from the contract", setOf("density"), job.config.syncedSettings)
        assertEquals("Still Music on Test", job.config.name)
        val app = one.app(c.copy(contract = null), "Still Music", { emptyMap() })!!
        assertTrue("one per process", app === job)
        assertEquals("no contract: no setting syncs", emptySet<String>(), app.config.syncedSettings)
        app.close()
    }

    /** Why sync could not start is said once per try, without an address, a code or a key. */
    @Test fun aFailureIsSaid() = temp { dir ->
        val said = ArrayList<String>()
        val c = config(dir)
        val h = PhoneSyncHolder({ said += failureWords(it) }) { _, _ -> throw KeysLater(IllegalStateException("Not initialized")) }
        assertNull(h.app(c, "Still Music", { emptyMap() }))
        assertTrue(h.later)
        assertEquals(listOf("KeysLater: The device's keys cannot be opened now, from IllegalStateException: Not initialized"), said)
        val secret = SyncKeys.b64(ByteArray(32) { 7 })
        val w = failureWords(java.io.IOException("https://ares.tail1234.ts.net:4750/x ares.tail1234.ts.net 127.0.0.1:4750 482 913 $secret"))
        for (s in listOf("ares", "tail1234", "127.0", "482", "913", secret)) assertFalse(w, w.contains(s))
    }

    /** A Disconnect whose window outlives the app: on disk at once, done at the next start, the revocation signed. */
    @Test fun disconnectOutlivesTheApp() = runBlocking {
        val dir = Files.createTempDirectory("still-phone-sync").toFile()
        try {
            val calls = ArrayList<String>()
            val offline = SyncTransport { url, _, _ -> calls += url; throw java.io.IOException("offline") }
            var clock = 1_800_000_000_000L
            val config = PhoneSyncConfig(File(dir, "sync"), File(dir, "packs"), "still-music", "Still Music on Test")
            val a = PhoneSync(config, PlainBox, offline, now = { clock })
            val other = DeviceKeys.create()
            File(dir, "sync/peers.json").writeText(Json.stringify(linkedMapOf("v" to 3.0, "device" to a.status.value.device, "peers" to linkedMapOf(other.id to other(other)))))
            a.close()
            val b = PhoneSync(config, PlainBox, offline, now = { clock })
            assertEquals(listOf("Space Station"), b.status.value.devices.map { it.name })
            b.disconnect(other.id, 20_000)
            assertTrue(File(dir, "sync/pending.json").readText().contains(other.id))
            assertEquals(emptyList<String>(), b.status.value.devices.map { it.name }) // gone from the list at once
            b.close() // the app is gone before the window ends
            clock += 60_000
            val c = PhoneSync(config, PlainBox, offline, now = { clock })
            repeat(100) { if (File(dir, "sync/pending.json").readText().contains(other.id)) Thread.sleep(20) }
            assertFalse(File(dir, "sync/pending.json").readText().contains(other.id))
            assertFalse(File(dir, "sync/peers.json").readText().contains(other.id))
            val store = File(dir, "sync/store.json").readText()
            assertTrue("a signed revocation", store.contains("device/${other.id}") && store.contains("\"sig\""))
            // The computer was not reached: kept on disk with the keys it knows, Home off or not, and the job has work.
            repeat(100) { if (c.status.value.disconnecting.isEmpty()) Thread.sleep(20) }
            assertTrue("told with Home off", calls.isNotEmpty() && calls.all { it == "https://space.tail1234.ts.net:4750$SYNC_API/session" })
            assertEquals(listOf(other.id to "Space Station"), c.status.value.disconnecting)
            assertFalse(c.status.value.home)
            assertTrue(c.status.value.job)
            assertTrue(json(File(dir, "sync/leaving.json")).containsKey(other.id))
            c.close()
            val d = PhoneSync(config, PlainBox, offline, now = { clock })
            assertEquals("still there after a restart", listOf(other.id to "Space Station"), d.status.value.disconnecting)
            d.close()
            // Bounded: after thirty days no timer and no job try it any more, and it stays on disk.
            clock += 31L * 24 * 3600_000
            val tried = calls.size
            val e = PhoneSync(config, PlainBox, offline, now = { clock })
            assertFalse(e.status.value.job)
            e.runJob()
            assertEquals(tried, calls.size)
            assertTrue(json(File(dir, "sync/leaving.json")).containsKey(other.id))
            e.close()
        } finally { dir.deleteRecursively() }
    }
}

// The phone's half of the session handshake and the field signatures, on the shared fixtures:
// the public Noise KK test vectors (noise-kk.json) and signatures.json, as ui/sync/test runs them.
// The curves are the same code here and on a phone (BouncyCastle); this computer's own JCA only
// checks them. src/androidTest runs the same fixtures in a real app process (SyncOnDeviceTest).
package app.still.kit.sync

import app.still.kit.packs.Json
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.io.File
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.Signature
import java.security.spec.PKCS8EncodedKeySpec
import java.security.spec.X509EncodedKeySpec
import javax.crypto.KeyAgreement

private fun fixture(name: String): Map<*, *> {
    val dir = listOfNotNull(System.getProperty("still.syncFixtures"), "../ui/sync/fixtures", "src/test/sync-fixtures").map(::File).firstOrNull { File(it, name).isFile }
    assumeTrue("the sync fixtures are not beside this copy of the kit", dir != null)
    return Json.parse(File(dir, name).readText()) as Map<*, *>
}
private fun hex(s: Any?) = (s as String).let { t -> ByteArray(t.length / 2) { t.substring(it * 2, it * 2 + 2).toInt(16).toByte() } }
private fun ByteArray.hex() = joinToString("") { "%02x".format(it) }

class NoiseKKTest {
    @Test fun vectors() {
        val vectors = fixture("noise-kk.json")["vectors"] as List<*>
        assertTrue("both sources", vectors.size >= 2)
        for (raw in vectors) {
            val v = raw as Map<*, *>
            val src = v["source"].toString()
            assertEquals(NOISE_SUITE, v["protocol_name"])
            val iS = X25519.of(hex(v["init_static"]))
            val rS = X25519.of(hex(v["resp_static"]))
            assertEquals("$src: the initiator's public key", v["resp_remote_static"], iS.pub.hex())
            val i = NoiseKK(true, hex(v["init_prologue"]), iS, hex(v["init_remote_static"]), X25519.of(hex(v["init_ephemeral"])))
            val r = NoiseKK(false, hex(v["resp_prologue"]), rS, hex(v["resp_remote_static"]), X25519.of(hex(v["resp_ephemeral"])))
            val msgs = (v["messages"] as List<*>).map { it as Map<*, *> }
            val c0 = i.write(hex(msgs[0]["payload"]))
            assertEquals("$src: message 1", msgs[0]["ciphertext"], c0.hex())
            assertEquals(msgs[0]["payload"], r.read(c0).hex())
            val c1 = r.write(hex(msgs[1]["payload"]))
            assertEquals("$src: message 2", msgs[1]["ciphertext"], c1.hex())
            assertEquals(msgs[1]["payload"], i.read(c1).hex())
            val si = i.split()
            val sr = r.split()
            (v["handshake_hash"] as? String)?.let { assertEquals("$src: handshake hash", it, si.hash.hex()) }
            assertArrayEquals(si.hash, sr.hash)
            msgs.drop(2).forEachIndexed { k, m ->
                val (from, to) = if (k % 2 == 0) si to sr else sr to si
                val c = from.send.encryptWithAd(ByteArray(0), hex(m["payload"]))
                assertEquals("$src: transport message ${k + 3}", m["ciphertext"], c.hex())
                assertEquals(m["payload"], to.receive.decryptWithAd(ByteArray(0), c).hex())
            }
        }
    }

    @Test fun refusesAStrangerAndAnotherVersion() {
        val a = X25519.of(); val b = X25519.of(); val m = X25519.of()
        val good = NoiseKK(true, SYNC_PROLOGUE, a, b.pub).write("{}".toByteArray())
        val evil = NoiseKK(true, SYNC_PROLOGUE, m, b.pub).write("{}".toByteArray())
        assertTrue(runCatching { NoiseKK(false, SYNC_PROLOGUE, b, a.pub).read(evil) }.isFailure)
        assertTrue(runCatching { NoiseKK(false, "still-sync/2".toByteArray(), b, a.pub).read(good) }.isFailure)
        assertEquals("{}", String(NoiseKK(false, SYNC_PROLOGUE, b, a.pub).read(good)))
    }

    @Test fun signatures() {
        val f = fixture("signatures.json")
        val dev = f["device"] as Map<*, *>
        val s = SyncKeys.unb64(dev["s"] as String)!!
        assertEquals(dev["id"], SyncKeys.deviceId(SyncKeys.unb64(dev["x"] as String)!!, s))
        for (raw in f["cases"] as List<*>) {
            val c = raw as Map<*, *>
            val name = c["name"].toString()
            val field = Field.from(c["field"])
            if (field == null) { assertFalse(name, c["ok"] as Boolean); continue }
            (c["message"] as? String)?.let { assertEquals("$name: the message", it, fieldMessage(c["type"] as String, c["key"] as String, c["path"] as String, field)) }
            assertEquals(name, c["ok"], SyncKeys.verifyField(s, c["type"] as String, c["key"] as String, c["path"] as String, field))
        }
    }

    /** The keys as Java and Node make and store them: the same PKCS#8 bytes, signatures and secrets both ways. */
    @Test fun theSameAsThePlatform() {
        val pair = KeyPairGenerator.getInstance("Ed25519").generateKeyPair()
        val stored = Ed25519.ofPkcs8(pair.private.encoded)!!
        assertArrayEquals("stored as before", pair.private.encoded, stored.pkcs8())
        assertArrayEquals(pair.public.encoded.takeLast(32).toByteArray(), stored.pub)
        val msg = "still".toByteArray()
        val theirs = Signature.getInstance("Ed25519").run { initSign(pair.private); update(msg); sign() }
        assertArrayEquals(theirs, stored.sign(msg))
        assertTrue(SyncKeys.verify(stored.pub, msg, theirs))
        assertFalse(SyncKeys.verify(stored.pub, "stilL".toByteArray(), theirs))
        assertFalse("not a key", SyncKeys.verify(ByteArray(32) { -1 }, msg, theirs))
        val mine = Ed25519.of()
        assertTrue(Signature.getInstance("Ed25519").run { initVerify(KeyFactory.getInstance("Ed25519").generatePublic(X509EncodedKeySpec(pair.public.encoded.copyOf(12) + mine.pub))); update(msg); verify(mine.sign(msg)) })
        assertEquals(null, Ed25519.ofPkcs8(pair.public.encoded))

        val x = KeyPairGenerator.getInstance("X25519").generateKeyPair()
        val raw = x.private.encoded.takeLast(32).toByteArray()
        val xPub = x.public.encoded.takeLast(32).toByteArray()
        assertArrayEquals(xPub, X25519.of(raw).pub)
        val other = X25519.of()
        val jca = KeyAgreement.getInstance("XDH").run {
            init(KeyFactory.getInstance("XDH").generatePrivate(PKCS8EncodedKeySpec(x.private.encoded)))
            doPhase(KeyFactory.getInstance("XDH").generatePublic(X509EncodedKeySpec(x.public.encoded.copyOf(12) + other.pub)), true); generateSecret()
        }
        assertArrayEquals(jca, other.dh(xPub))
        assertArrayEquals(jca, X25519.of(raw).dh(other.pub))
        assertTrue("a low-order key", runCatching { other.dh(ByteArray(32)) }.exceptionOrNull() is IllegalArgumentException)
    }

    /** A curve asked from the platform by name passes here and fails on a phone, so the kit never does. */
    @Test fun noCurveFromThePlatform() {
        val dir = File("src/main/java/app/still/kit/sync")
        assumeTrue(dir.isDirectory)
        for (f in dir.listFiles().orEmpty()) assertFalse(f.name, Regex("getInstance\\(\"(Ed25519|EdDSA|X25519|XDH)").containsMatchIn(f.readText()))
    }
}

// Sync's keys in a real app process, where the platform's crypto is not the computer's: made,
// sealed by the Android Keystore, opened again, signing, and one Noise handshake, on the shared
// fixtures (ui/sync/fixtures). An emulator or phone with Android 13 or newer, unlocked:
//
//   cd android-kit && ANDROID_SERIAL=emulator-5554 ./gradlew connectedDebugAndroidTest
//   in an app: cd android && ANDROID_SERIAL=emulator-5554 ./gradlew :still-kit:connectedDebugAndroidTest
//
// A test app of its own (app.still.kit.test) is installed and removed; no Still app is touched.
package app.still.kit.sync

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import app.still.kit.packs.Json
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.security.KeyStore

@RunWith(AndroidJUnit4::class)
class SyncOnDeviceTest {
    private val alias = "still-sync-check"
    private val context get() = InstrumentationRegistry.getInstrumentation().targetContext
    private val dir get() = File(context.noBackupFilesDir, "sync-check")
    private val sealed get() = File(dir, "device.sealed")
    private val offline = SyncTransport { _, _, _ -> throw java.io.IOException("offline") }

    private fun fixture(name: String) = InstrumentationRegistry.getInstrumentation().context.assets.open(name).use { Json.parse(String(it.readBytes())) as Map<*, *> }
    private fun hex(s: Any?) = (s as String).let { t -> ByteArray(t.length / 2) { t.substring(it * 2, it * 2 + 2).toInt(16).toByte() } }
    private fun ByteArray.hex() = joinToString("") { "%02x".format(it) }
    private fun forgetKey() = KeyStore.getInstance("AndroidKeyStore").run { load(null); deleteEntry(alias) }
    private fun open() = PhoneSync(PhoneSyncConfig(dir, null, "still-music", "Still Music on Check"), KeystoreBox(alias), offline)

    @Before @After fun clean() { dir.deleteRecursively(); forgetKey() }

    /** What an app calls: never null on a phone that can sync. */
    @Test fun theAppGetsItsSync() {
        assertTrue("Android 13 or newer", StillPhoneSync.supported)
        val sync = StillPhoneSync.get(context, "still-music", "Still Music")
        assertNotNull("StillPhoneSync.get", sync)
        assertTrue(Stamp.isDeviceId(sync!!.status.value.device))
        assertTrue("sealed on disk", File(context.noBackupFilesDir, "sync/device.sealed").length() > 28)
        assertFalse(StillPhoneSync.later(context))
    }

    @Test fun keysAreMadeSealedAndOpenedAgain() {
        val a = open()
        val id = a.status.value.device
        a.close()
        val bytes = sealed.readBytes()
        assertFalse("nothing readable at rest", String(bytes, Charsets.ISO_8859_1).contains("sKey"))
        val opened = DeviceKeys.of(Json.parse(String(KeystoreBox(alias).open(bytes))) as Map<*, *>)!!
        assertEquals(id, opened.id)
        val b = open()
        assertEquals("the same device after a restart", id, b.status.value.device)
        assertArrayEquals("and nothing was written over", bytes, sealed.readBytes())
        b.close()
        // Without its Keystore key (another phone) the file is of no use: a new device.
        forgetKey()
        val c = open()
        assertNotEquals(id, c.status.value.device)
        c.close()
    }

    @Test fun signs() {
        val f = fixture("signatures.json")
        val s = SyncKeys.unb64((f["device"] as Map<*, *>)["s"] as String)!!
        val cases = f["cases"] as List<*>
        assertTrue(cases.isNotEmpty())
        for (raw in cases) {
            val c = raw as Map<*, *>
            val field = Field.from(c["field"])
            if (field == null) { assertFalse(c["name"].toString(), c["ok"] as Boolean); continue }
            assertEquals(c["name"].toString(), c["ok"], SyncKeys.verifyField(s, c["type"] as String, c["key"] as String, c["path"] as String, field))
        }
        val k = DeviceKeys.of(DeviceKeys.create().secrets())!!
        val sig = k.sign("still".toByteArray())
        assertTrue(SyncKeys.verify(k.sPub, "still".toByteArray(), sig))
        assertFalse(SyncKeys.verify(k.sPub, "stilL".toByteArray(), sig))
    }

    /** The public Noise KK vectors, byte for byte: both messages, the hash and what follows. */
    @Test fun shakesHands() {
        for (raw in fixture("noise-kk.json")["vectors"] as List<*>) {
            val v = raw as Map<*, *>
            val i = NoiseKK(true, hex(v["init_prologue"]), X25519.of(hex(v["init_static"])), hex(v["init_remote_static"]), X25519.of(hex(v["init_ephemeral"])))
            val r = NoiseKK(false, hex(v["resp_prologue"]), X25519.of(hex(v["resp_static"])), hex(v["resp_remote_static"]), X25519.of(hex(v["resp_ephemeral"])))
            val msgs = (v["messages"] as List<*>).map { it as Map<*, *> }
            for ((k, from, to) in listOf(Triple(0, i, r), Triple(1, r, i))) {
                val c = from.write(hex(msgs[k]["payload"]))
                assertEquals("message ${k + 1}", msgs[k]["ciphertext"], c.hex())
                assertEquals(msgs[k]["payload"], to.read(c).hex())
            }
            val si = i.split(); val sr = r.split()
            assertArrayEquals(si.hash, sr.hash)
            (v["handshake_hash"] as? String)?.let { assertEquals(it, si.hash.hex()) }
            msgs.drop(2).forEachIndexed { k, m ->
                val (from, to) = if (k % 2 == 0) si to sr else sr to si
                val c = from.send.encryptWithAd(ByteArray(0), hex(m["payload"]))
                assertEquals("transport message ${k + 3}", m["ciphertext"], c.hex())
                assertEquals(m["payload"], to.receive.decryptWithAd(ByteArray(0), c).hex())
            }
        }
    }
}

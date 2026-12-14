package app.still.browser.sync

import android.util.Base64
import org.json.JSONObject
import java.security.KeyFactory
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.PrivateKey
import java.security.PublicKey
import java.security.SecureRandom
import java.security.spec.PKCS8EncodedKeySpec
import java.security.spec.X509EncodedKeySpec
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.Mac
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * The phone's half of Still's end-to-end sealing (see StillSync.sys.mjs):
 * X25519 between this phone and the computer, HKDF-SHA256 with the device id,
 * AES-GCM with the collection name as associated data.
 */
object SyncCrypto {
    // SubjectPublicKeyInfo header of an X25519 key; the raw key follows.
    private val X25519_SPKI = byteArrayOf(0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x03, 0x21, 0x00)
    private val random = SecureRandom()

    fun b64(bytes: ByteArray): String = Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
    fun unb64(text: String): ByteArray = Base64.decode(text, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)

    fun newKeyPair(): KeyPair = KeyPairGenerator.getInstance("X25519").generateKeyPair()

    fun rawPublic(key: PublicKey): ByteArray = key.encoded.copyOfRange(key.encoded.size - 32, key.encoded.size)

    fun privateKey(pkcs8: ByteArray): PrivateKey = KeyFactory.getInstance("XDH").generatePrivate(PKCS8EncodedKeySpec(pkcs8))

    private fun publicKey(raw: ByteArray): PublicKey = KeyFactory.getInstance("XDH").generatePublic(X509EncodedKeySpec(X25519_SPKI + raw))

    fun deviceKey(own: PrivateKey, desktopRaw: ByteArray, deviceId: String): SecretKey {
        val agreement = KeyAgreement.getInstance("XDH")
        agreement.init(own)
        agreement.doPhase(publicKey(desktopRaw), true)
        val shared = agreement.generateSecret()
        return SecretKeySpec(hkdf(shared, "still-sync-v1".toByteArray(), deviceId.toByteArray()), "AES")
    }

    private fun hkdf(ikm: ByteArray, salt: ByteArray, info: ByteArray): ByteArray {
        val extract = Mac.getInstance("HmacSHA256").apply { init(SecretKeySpec(salt, "HmacSHA256")) }
        val prk = extract.doFinal(ikm)
        val expand = Mac.getInstance("HmacSHA256").apply { init(SecretKeySpec(prk, "HmacSHA256")) }
        return expand.doFinal(info + byteArrayOf(1)).copyOf(32)
    }

    fun seal(key: SecretKey, collection: String, value: JSONObject): String {
        val iv = ByteArray(12).also { random.nextBytes(it) }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key, GCMParameterSpec(128, iv))
        cipher.updateAAD(collection.toByteArray())
        return b64(iv) + "." + b64(cipher.doFinal(value.toString().toByteArray()))
    }

    fun open(key: SecretKey, collection: String, sealed: String): JSONObject {
        val (iv, data) = sealed.split(".", limit = 2)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, unb64(iv)))
        cipher.updateAAD(collection.toByteArray())
        return JSONObject(String(cipher.doFinal(unb64(data))))
    }

    fun hash(text: String): String =
        MessageDigest.getInstance("SHA-256").digest(text.toByteArray()).joinToString("") { "%02x".format(it) }.take(32)
}

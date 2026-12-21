// Still sync: the crypto a phone needs to talk to a peer (plans/HOME-SYNC.md), the Kotlin twin
// of ui/sync/crypto.mjs. JCA only, no dependency: X25519 ("XDH"), Ed25519, AES/GCM, SHA-256.
// - NoiseKK: Noise_KK_25519_AESGCM_SHA256 exactly as the Noise spec writes it, checked against
//   the public test vectors in ui/sync/fixtures/noise-kk.json (NoiseKKTest).
// - SyncKeys: device ids and the signature every field change carries (signatures.json).
// Ed25519 in JCA needs Android 13 (API 33); on Android 12 the kit's phones ask a peer only
// after the platform has it, or bring a provider (HOME-SYNC.md, Adopting it).
package app.still.kit.sync

import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.PrivateKey
import java.security.Signature
import java.security.spec.PKCS8EncodedKeySpec
import java.security.spec.X509EncodedKeySpec
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

const val NOISE_SUITE = "Noise_KK_25519_AESGCM_SHA256"
/** Bound into every handshake and pairing transcript: the protocol version and the cipher suite. */
val SYNC_PROLOGUE = "still-sync/$SYNC_PROTOCOL $NOISE_SUITE".toByteArray()

private fun hex(s: String) = ByteArray(s.length / 2) { s.substring(it * 2, it * 2 + 2).toInt(16).toByte() }
private val X_PKCS8 = hex("302e020100300506032b656e04220420")
private val X_SPKI = hex("302a300506032b656e032100")
private val ED_SPKI = hex("302a300506032b6570032100")

fun sha256(vararg parts: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").run { parts.forEach { update(it) }; digest() }
private fun hmac(key: ByteArray, data: ByteArray): ByteArray = Mac.getInstance("HmacSHA256").run { init(SecretKeySpec(key, "HmacSHA256")); doFinal(data) }

/** An X25519 key pair: the JCA private key and the raw 32-byte public key. */
class X25519(val priv: PrivateKey, val pub: ByteArray) {
    companion object {
        /** From 32 private bytes (the test vectors), or a fresh pair. */
        fun of(raw: ByteArray? = null): X25519 {
            val priv = if (raw != null) KeyFactory.getInstance("XDH").generatePrivate(PKCS8EncodedKeySpec(X_PKCS8 + raw))
            else KeyPairGenerator.getInstance("X25519").generateKeyPair().private
            // The public key is DH with the base point (u = 9).
            return X25519(priv, dh(priv, ByteArray(32).also { it[0] = 9 }))
        }

        /** DH: 32 bytes; a low-order key (an all-zero result) is refused. */
        fun dh(priv: PrivateKey, rawPub: ByteArray): ByteArray {
            require(rawPub.size == 32) { "bad-key" }
            val ka = KeyAgreement.getInstance("XDH")
            ka.init(priv)
            ka.doPhase(KeyFactory.getInstance("XDH").generatePublic(X509EncodedKeySpec(X_SPKI + rawPub)), true)
            val out = ka.generateSecret()
            require(out.any { it != 0.toByte() }) { "bad-key" }
            return out
        }
    }
    fun dh(rawPub: ByteArray) = dh(priv, rawPub)
}

/** Noise's CipherState with AESGCM: a key and a counter (nonce: 32 bits of zeros, then n big-endian). */
class CipherState(val k: ByteArray? = null) {
    var n = 0L
        private set

    companion object {
        fun nonce(n: Long) = ByteArray(12).also { b -> for (i in 0 until 8) b[4 + i] = (n ushr (56 - 8 * i)).toByte() }
        fun encrypt(k: ByteArray, n: Long, ad: ByteArray, plain: ByteArray): ByteArray = Cipher.getInstance("AES/GCM/NoPadding").run {
            init(Cipher.ENCRYPT_MODE, SecretKeySpec(k, "AES"), GCMParameterSpec(128, nonce(n))); updateAAD(ad); doFinal(plain)
        }
        fun decrypt(k: ByteArray, n: Long, ad: ByteArray, sealed: ByteArray): ByteArray = Cipher.getInstance("AES/GCM/NoPadding").run {
            init(Cipher.DECRYPT_MODE, SecretKeySpec(k, "AES"), GCMParameterSpec(128, nonce(n))); updateAAD(ad); doFinal(sealed)
        }
    }

    fun encryptWithAd(ad: ByteArray, plain: ByteArray): ByteArray {
        val key = k ?: return plain.copyOf()
        check(n != -1L) { "nonce" }
        return encrypt(key, n, ad, plain).also { n++ }
    }
    fun decryptWithAd(ad: ByteArray, sealed: ByteArray): ByteArray {
        val key = k ?: return sealed.copyOf()
        check(n != -1L) { "nonce" }
        return decrypt(key, n, ad, sealed).also { n++ }
    }
}

private class SymmetricState(name: String) {
    var h: ByteArray = name.toByteArray().let { if (it.size <= 32) it.copyOf(32) else sha256(it) }
    var ck: ByteArray = h.copyOf()
    var cs = CipherState()

    fun hkdf2(ikm: ByteArray): Pair<ByteArray, ByteArray> {
        val temp = hmac(ck, ikm)
        val o1 = hmac(temp, byteArrayOf(1))
        return o1 to hmac(temp, o1 + byteArrayOf(2))
    }
    fun mixKey(ikm: ByteArray) { val (c, k) = hkdf2(ikm); ck = c; cs = CipherState(k) }
    fun mixHash(data: ByteArray) { h = sha256(h, data) }
    fun encryptAndHash(p: ByteArray) = cs.encryptWithAd(h, p).also { mixHash(it) }
    fun decryptAndHash(c: ByteArray) = cs.decryptWithAd(h, c).also { mixHash(c) }
    fun split(): Pair<CipherState, CipherState> { val (k1, k2) = hkdf2(ByteArray(0)); return CipherState(k1) to CipherState(k2) }
}

/**
 * Noise KK: both sides know each other's static key before they start.
 *   -> s, <- s, ..., -> e, es, ss, <- e, ee, se
 * After the second message, split() gives the two transport keys and the handshake hash.
 */
class NoiseKK(private val initiator: Boolean, prologue: ByteArray, private val s: X25519, rs: ByteArray, private var e: X25519? = null) {
    private val rs = rs.copyOf()
    private var re: ByteArray? = null
    private val ss = SymmetricState(NOISE_SUITE)
    private var step = 0

    init {
        ss.mixHash(prologue)
        ss.mixHash(if (initiator) s.pub else this.rs)
        ss.mixHash(if (initiator) this.rs else s.pub)
    }

    /** The next message this side sends, with its payload. */
    fun write(payload: ByteArray = ByteArray(0)): ByteArray {
        val eph = e ?: X25519.of().also { e = it }
        when {
            initiator && step == 0 -> {
                ss.mixHash(eph.pub); ss.mixKey(eph.dh(rs)); ss.mixKey(s.dh(rs)) // e, es, ss
                step = 1
            }
            !initiator && step == 1 -> {
                ss.mixHash(eph.pub); ss.mixKey(eph.dh(re!!)); ss.mixKey(eph.dh(rs)) // e, ee, se
                step = 2
            }
            else -> error("not-my-turn")
        }
        return eph.pub + ss.encryptAndHash(payload)
    }

    /** Read the other side's message; returns its payload, or throws. */
    fun read(message: ByteArray): ByteArray {
        require(message.size >= 48) { "short" }
        val their = message.copyOfRange(0, 32)
        re = their
        ss.mixHash(their)
        when {
            !initiator && step == 0 -> { ss.mixKey(s.dh(their)); ss.mixKey(s.dh(rs)); step = 1 } // es, ss
            initiator && step == 1 -> { ss.mixKey(e!!.dh(their)); ss.mixKey(s.dh(their)); step = 2 } // ee, se
            else -> error("not-their-turn")
        }
        return ss.decryptAndHash(message.copyOfRange(32, message.size))
    }

    class Split(val send: CipherState, val receive: CipherState, val hash: ByteArray)

    fun split(): Split {
        check(step == 2) { "not-done" }
        val (c1, c2) = ss.split()
        return if (initiator) Split(c1, c2, ss.h.copyOf()) else Split(c2, c1, ss.h.copyOf())
    }
}

/** Device ids and field signatures, as ui/sync/crypto.mjs and the peer make them. */
object SyncKeys {
    fun b64(b: ByteArray): String = Base64.getUrlEncoder().withoutPadding().encodeToString(b)
    fun unb64(s: String): ByteArray? = try { Base64.getUrlDecoder().decode(s) } catch (_: IllegalArgumentException) { null }

    /** 16 hex letters: the first 8 bytes of sha256(X25519 public || Ed25519 public). */
    fun deviceId(x: ByteArray, s: ByteArray): String? =
        if (x.size != 32 || s.size != 32) null else sha256(x + s).copyOf(8).joinToString("") { "%02x".format(it) }

    /**
     * Whether this phone can check signatures at all: Ed25519 arrived in Android 13. Below
     * that every signed field fails [verify], so an app shows [R.string.still_sync_needs_13]
     * instead of syncing quietly into nothing.
     */
    val supported: Boolean get() = android.os.Build.VERSION.SDK_INT >= 33

    fun verify(sPub: ByteArray, message: ByteArray, sig: ByteArray): Boolean = try {
        sPub.size == 32 && sig.size == 64 && Signature.getInstance("Ed25519").run {
            initVerify(KeyFactory.getInstance("Ed25519").generatePublic(X509EncodedKeySpec(ED_SPKI + sPub)))
            update(message)
            verify(sig)
        }
    } catch (_: Exception) { false }

    /** Whether a field carries a valid signature of the device with this Ed25519 key. */
    fun verifyField(sPub: ByteArray, type: String, key: String, path: String, f: Field): Boolean {
        val sig = f.sig?.let { unb64(it) } ?: return false
        return verify(sPub, fieldMessage(type, key, path, f).toByteArray(), sig)
    }
}

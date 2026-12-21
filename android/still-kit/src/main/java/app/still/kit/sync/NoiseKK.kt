// Still sync: the crypto a phone needs to talk to a peer (plans/HOME-SYNC.md), the Kotlin twin
// of ui/sync/crypto.mjs. AES/GCM, HMAC and SHA-256 come from the platform (JCA); X25519 and
// Ed25519 from BouncyCastle's lightweight classes, never by name from the platform.
// Android's providers cannot be relied on for the two curves: on Android 15 "Ed25519" is only the
// Android Keystore's, which makes no key without a KeyGenParameterSpec and reads none ("Not
// initialized"), and what Conscrypt offers changes with its mainline updates. The JVM has both, so
// a JCA call would pass every test on a computer and fail on the phone. BouncyCastle is one code
// path for both, and R8 keeps only the few classes used here (no provider is registered).
// - NoiseKK: Noise_KK_25519_AESGCM_SHA256 exactly as the Noise spec writes it, checked against
//   the public test vectors in ui/sync/fixtures/noise-kk.json (NoiseKKTest).
// - SyncKeys: device ids and the signature every field change carries (signatures.json).
package app.still.kit.sync

import org.bouncycastle.crypto.params.Ed25519PrivateKeyParameters
import org.bouncycastle.crypto.params.Ed25519PublicKeyParameters
import org.bouncycastle.crypto.params.X25519PrivateKeyParameters
import org.bouncycastle.crypto.params.X25519PublicKeyParameters
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import org.bouncycastle.math.ec.rfc8032.Ed25519 as Rfc8032

const val NOISE_SUITE = "Noise_KK_25519_AESGCM_SHA256"
/** Bound into every handshake and pairing transcript: the protocol version and the cipher suite. */
val SYNC_PROLOGUE = "still-sync/$SYNC_PROTOCOL $NOISE_SUITE".toByteArray()

private fun hex(s: String) = ByteArray(s.length / 2) { s.substring(it * 2, it * 2 + 2).toInt(16).toByte() }

fun sha256(vararg parts: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").run { parts.forEach { update(it) }; digest() }
private fun hmac(key: ByteArray, data: ByteArray): ByteArray = Mac.getInstance("HmacSHA256").run { init(SecretKeySpec(key, "HmacSHA256")); doFinal(data) }

/** An X25519 key pair; [pub]: the raw 32-byte public key. */
class X25519 private constructor(private val priv: X25519PrivateKeyParameters) {
    val pub: ByteArray = priv.generatePublicKey().encoded

    companion object {
        /** From 32 private bytes (a stored key, the test vectors), or a fresh pair. */
        fun of(raw: ByteArray? = null): X25519 {
            require(raw == null || raw.size == 32) { "bad-key" }
            return X25519(X25519PrivateKeyParameters(raw ?: ByteArray(32).also { SecureRandom().nextBytes(it) }))
        }
    }

    /** DH: 32 bytes; a low-order key (an all-zero result) is refused. */
    fun dh(rawPub: ByteArray): ByteArray {
        require(rawPub.size == 32) { "bad-key" }
        val out = ByteArray(32)
        try { priv.generateSecret(X25519PublicKeyParameters(rawPub), out, 0) } catch (e: IllegalStateException) { throw IllegalArgumentException("bad-key", e) }
        return out
    }
}

/** The Ed25519 key that signs; [pub]: the raw 32-byte public key. */
class Ed25519 private constructor(private val priv: Ed25519PrivateKeyParameters) {
    private val public = priv.generatePublicKey()
    val pub: ByteArray = public.encoded

    fun sign(message: ByteArray): ByteArray = ByteArray(64).also { priv.sign(Rfc8032.Algorithm.Ed25519, public, null, message, 0, message.size, it, 0) }

    /** PKCS#8 (RFC 8410), the 48 bytes Java and Node write: how the key is stored. */
    fun pkcs8(): ByteArray = PKCS8 + priv.encoded

    companion object {
        private val PKCS8 = hex("302e020100300506032b657004220420")

        /** From the 32 byte seed, or a fresh key. */
        fun of(seed: ByteArray? = null): Ed25519 {
            require(seed == null || seed.size == 32) { "bad-key" }
            return Ed25519(Ed25519PrivateKeyParameters(seed ?: ByteArray(32).also { SecureRandom().nextBytes(it) }))
        }

        /** Back from [pkcs8]; null for anything else. */
        fun ofPkcs8(b: ByteArray): Ed25519? = if (b.size == 48 && b.copyOf(16).contentEquals(PKCS8)) of(b.copyOfRange(16, 48)) else null

        fun verify(pub: ByteArray, message: ByteArray, sig: ByteArray): Boolean = try {
            pub.size == 32 && sig.size == 64 && Ed25519PublicKeyParameters(pub).verify(Rfc8032.Algorithm.Ed25519, null, message, 0, message.size, sig, 0)
        } catch (_: IllegalArgumentException) { false } // not a point of the curve
    }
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

    /** Android 13 and newer, as [StillPhoneSync.supported]: below that an app shows [R.string.still_sync_needs_13]. */
    val supported: Boolean get() = android.os.Build.VERSION.SDK_INT >= 33

    fun verify(sPub: ByteArray, message: ByteArray, sig: ByteArray): Boolean = Ed25519.verify(sPub, message, sig)

    /** Whether a field carries a valid signature of the device with this Ed25519 key. */
    fun verifyField(sPub: ByteArray, type: String, key: String, path: String, f: Field): Boolean {
        val sig = f.sig?.let { unb64(it) } ?: return false
        return verify(sPub, fieldMessage(type, key, path, f).toByteArray(), sig)
    }
}

// Still sync on a phone: what travels (plans/HOME-SYNC.md), the Kotlin twin of the parts of
// ui/sync/peer.mjs an asker needs. Plain JVM: the pairing transcript and its six digits, the
// pairing key and proofs (checked against ui/sync/fixtures/pairing.json), the addresses a
// phone may ask (https on a tailnet name only), the device's keys and how they are kept, and
// HTTP through HttpURLConnection. The curves are NoiseKK.kt's (BouncyCastle), no tracking.
package app.still.kit.sync

import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.nio.ByteBuffer
import java.security.SecureRandom
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/** The open steps and the sealed ones live under this path on every peer. */
const val SYNC_API = "/sync/v1"
/** The port `tailscale serve` shares a computer's peer on (or the next ones when it was taken). */
const val SYNC_PORT = 4750

/** A refused step: the HTTP status and the peer's short code ("not-open", "wrong-proof"). */
/** [said]: what the answer said beside its code. */
class SyncError(val status: Int, val code: String, val said: Map<String, Any?> = emptyMap()) : Exception(code)

/** The two public keys of a device, as base64url text (what pairing hashes). */
class PublicKeys(val x: String, val s: String)

object Pairing {
    private val SALT = "still-sync-v1".toByteArray()
    private val random = SecureRandom()

    /** Length-prefixed parts (4 bytes big-endian, then the bytes), so no two lists read the same. Text is UTF-8. */
    fun t(vararg parts: Any): ByteArray {
        val bytes = parts.map { p -> if (p is ByteArray) p else p.toString().toByteArray() }
        val out = ByteBuffer.allocate(bytes.sumOf { 4 + it.size })
        for (b in bytes) { out.putInt(b.size); out.put(b) }
        return out.array()
    }

    fun hmac(key: ByteArray, data: ByteArray): ByteArray = Mac.getInstance("HmacSHA256").run { init(SecretKeySpec(key, "HmacSHA256")); doFinal(data) }

    /** HKDF-SHA256 (RFC 5869) with the salt still-sync-v1, 32 bytes, as peer.mjs. */
    fun hkdf(ikm: ByteArray, info: ByteArray): ByteArray = hmac(hmac(SALT, ikm), info + byteArrayOf(1))

    fun nonce(): ByteArray = ByteArray(16).also { random.nextBytes(it) }

    /** What the answerer committed to before it saw the asker's nonce. */
    fun commit(answerer: PublicKeys, asker: PublicKeys, nR: ByteArray): ByteArray =
        sha256(t("still-pair-commit", SYNC_PROLOGUE, answerer.x, answerer.s, asker.x, asker.s, nR))

    /** Six digits from both devices' keys and both nonces: "482 913". Neither side can choose them. */
    fun code(asker: PublicKeys, answerer: PublicKeys, nI: ByteArray, nR: ByteArray): String {
        val h = sha256(t("still-pair-code", SYNC_PROLOGUE, asker.x, asker.s, answerer.x, answerer.s, nI, nR))
        val n = (ByteBuffer.wrap(h, 0, 4).int.toLong() and 0xffffffffL) % 1_000_000
        val s = n.toString().padStart(6, '0')
        return "${s.substring(0, 3)} ${s.substring(3)}"
    }

    /** The key only these two can compute: X25519 of both long-term keys, through HKDF. */
    fun key(mine: X25519, mineX: String, theirX: String): ByteArray {
        val them = SyncKeys.unb64(theirX) ?: throw SyncError(400, "bad-key")
        return hkdf(mine.dh(them), t("still-pair", SYNC_PROLOGUE, *listOf(mineX, theirX).sorted().toTypedArray()))
    }

    fun transcript(asker: PublicKeys, answerer: PublicKeys, nI: ByteArray, nR: ByteArray): ByteArray =
        t(SYNC_PROLOGUE, asker.x, asker.s, answerer.x, answerer.s, nI, nR)

    /** What each side sends once its person said the codes are the same. [old]: the two are not connected by it, it says that one of them is Disconnected at the other. */
    fun proofAsker(k: ByteArray, transcript: ByteArray, old: Boolean = false) = hmac(k, t(if (old) "still-pair-old-i" else "still-pair-confirm-i", transcript))
    fun proofAnswerer(k: ByteArray, transcript: ByteArray, old: Boolean = false) = hmac(k, t(if (old) "still-pair-old-r" else "still-pair-confirm-r", transcript))

    /** Equal bytes, in a time that does not depend on where they differ. */
    fun same(a: ByteArray?, b: ByteArray?): Boolean = a != null && b != null && java.security.MessageDigest.isEqual(a, b)
}

/** Where a phone may ask: the rules of peer.mjs peerUrl. */
object SyncAddress {
    private val TAILNET = Regex("^[a-z0-9-]+(\\.[a-z0-9-]+)*\\.ts\\.net$")

    /**
     * A device's address as it may be kept and asked: https on a tailnet name (`tailscale
     * serve`), nothing else. Plain http, this phone's own 127.0.0.1 included (any app may listen
     * there), only for the [testHosts] a test names. No path, no login. Its origin, or null.
     */
    fun origin(u: String?, testHosts: Set<String> = emptySet()): String? = try {
        val x = URI(u ?: return null)
        val host = x.host?.lowercase()
        when {
            x.rawUserInfo != null || x.rawQuery != null || x.rawFragment != null || (x.rawPath ?: "") !in listOf("", "/") || host == null -> null
            x.scheme == "https" && TAILNET.matches(host) -> "https://$host" + (if (x.port > 0 && x.port != 443) ":${x.port}" else "")
            x.scheme == "http" && host in testHosts && x.port > 0 -> "http://$host:${x.port}"
            else -> null
        }
    } catch (_: Exception) { null }

    /** The machine and tailnet of an address, as the Connect sheet shows it: "ares.tail1234.ts.net". */
    fun host(url: String): String = try { URI(url).host ?: url } catch (_: Exception) { url }

    /** The one tailnet suffix among a VPN's search domains ("tail1234.ts.net"); null for none, or for two that differ. */
    fun suffix(domains: Iterable<String>): String? = domains.flatMap { it.split(',', ' ') }
        .map { it.trim().trim('.').lowercase() }.filter { it.endsWith(".ts.net") && TAILNET.matches(it) }.distinct().singleOrNull()

    /**
     * The addresses to try for what a person typed: a whole address, a tailnet name
     * ("ares.tail1234.ts.net"), or a machine name ("ares") with this phone's tailnet suffix.
     * Without a port: 4750, then the next two (a computer whose 4750 was taken moves on).
     */
    fun candidates(typed: String, tailnet: String?, testHosts: Set<String> = emptySet()): List<String> {
        val t = typed.trim().lowercase().removeSuffix("/")
        if (t.isEmpty()) return emptyList()
        if ("://" in t) return listOfNotNull(origin(t, testHosts))
        val port = t.substringAfterLast(':', "").toIntOrNull()
        val name = if (port != null) t.substringBeforeLast(':') else t
        if (!Regex("^[a-z0-9-]+(\\.[a-z0-9-]+)*$").matches(name)) return emptyList()
        val host = when {
            name.endsWith(".ts.net") -> name
            '.' !in name && tailnet != null -> "$name.${tailnet.trim('.').lowercase()}"
            else -> return emptyList()
        }
        val ports = if (port != null) listOf(port) else listOf(SYNC_PORT, SYNC_PORT + 1, SYNC_PORT + 2)
        return ports.mapNotNull { origin("https://$host:$it", testHosts) }
    }
}

/**
 * How the device's secret keys are kept at rest: Android seals them with a Keystore AES key
 * (KeystoreBox). [open] throws [KeysGone] only when these bytes can never be opened again on this
 * phone; anything else it throws means not now, and the sealed file stays as it is.
 */
interface SecretBox {
    fun seal(plain: ByteArray): ByteArray
    fun open(sealed: ByteArray): ByteArray
}

/** Proven: the sealed keys can never be opened here (their Keystore key is not on this phone, or the bytes are damaged). */
class KeysGone(message: String, cause: Throwable? = null) : Exception(message, cause)

/** The keys are there but cannot be opened now (a Keystore that does not answer): try again later. */
class KeysLater(cause: Throwable) : Exception("The device's keys cannot be opened now", cause)

/** Kept as they are: tests only, never a phone. */
object PlainBox : SecretBox {
    override fun seal(plain: ByteArray) = plain.copyOf()
    override fun open(sealed: ByteArray) = sealed.copyOf()
}

/**
 * A device's identity: an X25519 key (its Noise static key) and an Ed25519 key that signs
 * every field change. The id is the first 8 bytes of sha256 of both public keys.
 */
class DeviceKeys private constructor(private val rawX: ByteArray, private val ed: Ed25519) {
    val x: X25519 = X25519.of(rawX)
    val sPub: ByteArray get() = ed.pub
    val xB64: String = SyncKeys.b64(x.pub)
    val sB64: String = SyncKeys.b64(sPub)
    val id: String = SyncKeys.deviceId(x.pub, sPub)!!
    val public get() = PublicKeys(xB64, sB64)

    fun sign(message: ByteArray): ByteArray = ed.sign(message)

    /** What goes into the sealed device file: the raw X25519 secret and the Ed25519 key as PKCS#8. */
    fun secrets(): Map<String, Any?> = linkedMapOf("v" to 2.0, "x" to xB64, "s" to sB64, "xSecret" to SyncKeys.b64(rawX), "sKey" to SyncKeys.b64(ed.pkcs8()))

    companion object {
        /** Fresh keys, made on this device and never leaving it. */
        fun create(): DeviceKeys = DeviceKeys(ByteArray(32).also { SecureRandom().nextBytes(it) }, Ed25519.of())

        /** Keys back from [secrets]; null when they do not hold together (another file, damaged). */
        fun of(m: Map<*, *>): DeviceKeys? = try {
            val k = DeviceKeys(SyncKeys.unb64(m["xSecret"] as String)!!, Ed25519.ofPkcs8(SyncKeys.unb64(m["sKey"] as String)!!)!!)
            if (k.xB64 != m["x"] || k.sB64 != m["s"]) null else k
        } catch (_: Exception) { null }
    }
}

/** One HTTP answer. */
class HttpAnswer(val status: Int, val body: ByteArray)

/** How a phone reaches a peer. The kit's own is [UrlTransport]; tests may pass another. */
fun interface SyncTransport {
    /** body null: GET. Throws on no answer at all (offline, refused, timed out). */
    fun send(url: String, headers: Map<String, String>, body: ByteArray?): HttpAnswer
}

/**
 * HttpURLConnection: no redirects, no caches, no cookies, at most [maxBytes] back (a whole store
 * or a pack file fits), and no longer than [wordMs] in all ([loadMs] with records or a file),
 * however slowly the other side talks.
 */
class UrlTransport(private val connectMs: Int = 8000, private val readMs: Int = 30000, private val maxBytes: Int = 33 * 1024 * 1024, private val wordMs: Long = 30_000, private val loadMs: Long = 120_000) : SyncTransport {
    override fun send(url: String, headers: Map<String, String>, body: ByteArray?): HttpAnswer {
        val c = URL(url).openConnection() as HttpURLConnection
        val wholeMs = if (url.endsWith("$SYNC_API/exchange") || "$SYNC_API/file/" in url) loadMs else wordMs
        val until = System.nanoTime() + wholeMs * 1_000_000
        // Sending, and an answer that never gets to its body: closed from outside. The body: asked between reads.
        val late = watch.schedule({ c.disconnect() }, wholeMs, TimeUnit.MILLISECONDS)
        try {
            c.instanceFollowRedirects = false
            c.useCaches = false
            c.connectTimeout = connectMs
            c.readTimeout = readMs
            c.requestMethod = if (body == null) "GET" else "POST"
            for ((k, v) in headers) c.setRequestProperty(k, v)
            if (body != null) {
                c.doOutput = true
                c.setFixedLengthStreamingMode(body.size)
                c.outputStream.use { it.write(body) }
            }
            val status = c.responseCode
            val stream = (if (status >= 400) c.errorStream else c.inputStream) ?: return HttpAnswer(status, ByteArray(0))
            val bytes = stream.use { s ->
                val out = java.io.ByteArrayOutputStream()
                val buf = ByteArray(16 * 1024)
                while (true) {
                    val n = s.read(buf)
                    if (n < 0) break
                    out.write(buf, 0, n)
                    if (out.size() > maxBytes) throw SyncError(413, "too-big")
                    if (System.nanoTime() > until) throw java.net.SocketTimeoutException("too slow")
                }
                out.toByteArray()
            }
            return HttpAnswer(status, bytes)
        } finally {
            late.cancel(false)
            c.disconnect()
        }
    }

    private companion object {
        val watch: ScheduledExecutorService = Executors.newScheduledThreadPool(1) { r -> Thread(r, "still-sync-watch").apply { isDaemon = true } }
    }
}

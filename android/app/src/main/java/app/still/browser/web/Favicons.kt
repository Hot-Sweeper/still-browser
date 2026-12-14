package app.still.browser.web

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import app.still.browser.sync.SyncClient
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

/**
 * Site icons, one per host. First the computer's (desktop Still already has
 * them for everything you browse there, sent over the tailnet), then the
 * site's own /favicon.ico. Kept on disk; a host without one is asked again
 * after a day. Until an icon is there, the round letter stands in.
 */
class Favicons(context: Context, private val sync: SyncClient) {
    private val dir = File(context.cacheDir, "icons").apply {
        mkdirs()
        // Sites once marked as having no icon get another look with the icon service.
        if (!File(this, ".service").exists()) {
            listFiles()?.filter { it.length() == 0L }?.forEach { it.delete() }
            File(this, ".service").createNewFile()
        }
    }
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val shown = mutableStateMapOf<String, ImageBitmap>()
    private val looks = java.util.concurrent.ConcurrentHashMap<String, Look>()

    /**
     * How an icon reads: [mono] when it is one plain colour on a clear
     * background (GitHub's black cat), so it can be redrawn in the theme's
     * text colour; [light] is how bright its visible pixels are on average.
     */
    data class Look(val mono: Boolean, val light: Float)

    fun look(host: String): Look? = looks[host]
    private val asked = HashSet<String>()
    private val pending = LinkedHashMap<String, String>()
    private var flushing = false
    private val direct = Semaphore(4)

    /** The icon for [host] if there is one yet; asks for it once otherwise. */
    fun get(host: String, page: String): ImageBitmap? {
        if (host.isBlank()) return null
        shown[host]?.let { return it }
        synchronized(this) {
            if (!asked.add(host)) return null
            pending[host] = page.ifBlank { "https://$host/" }
            if (!flushing) { flushing = true; scope.launch { flush() } }
        }
        return null
    }

    /**
     * The icon for [host] as a data: address, for Still Search's result rows,
     * when it is already here; otherwise it is fetched for next time.
     */
    fun dataUri(host: String, page: String): String? {
        if (host.isBlank()) return null
        val bytes = File(dir, key(host)).takeIf { it.length() > 0 }?.readBytes()
        if (bytes == null) { get(host, page); return null }
        val type = when {
            bytes.size > 3 && bytes[0] == 0x89.toByte() && bytes[1] == 'P'.code.toByte() -> "image/png"
            bytes.size > 2 && bytes[0] == 0xFF.toByte() && bytes[1] == 0xD8.toByte() -> "image/jpeg"
            bytes.size > 3 && bytes[0] == 'G'.code.toByte() && bytes[1] == 'I'.code.toByte() -> "image/gif"
            bytes.size > 11 && String(bytes, 8, 4) == "WEBP" -> "image/webp"
            else -> "image/x-icon"
        }
        return "data:$type;base64," + android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP)
    }

    private suspend fun flush() {
        delay(50) // gather one screen of rows into one request
        val batch: Map<String, String>
        synchronized(this) { batch = LinkedHashMap(pending); pending.clear(); flushing = false }
        val missing = LinkedHashMap<String, String>()
        for ((host, page) in batch) {
            val file = File(dir, key(host))
            when {
                file.length() > 0 -> decode(host, file.readBytes())?.let { shown[host] = it } ?: missing.put(host, page)
                file.exists() && System.currentTimeMillis() - file.lastModified() < DAY -> {} // known: no icon
                else -> missing[host] = page
            }
        }
        if (missing.isEmpty()) return
        val fromComputer = runCatching { if (sync.paired) sync.icons(missing.values.toList(), SIZE) else emptyMap() }.getOrDefault(emptyMap())
        missing.map { (host, page) ->
            scope.async {
                var bytes = fromComputer[page] ?: direct.withPermit { fetch("https://$host/favicon.ico") }
                var image = bytes?.let { decode(host, it) }
                // Some sites keep no favicon.ico (Brave Search): the icon
                // service desktop Still Search uses has them.
                if (image == null) {
                    bytes = direct.withPermit { fetch("https://icons.duckduckgo.com/ip3/$host.ico") }
                    image = bytes?.let { decode(host, it) }
                }
                val file = File(dir, key(host))
                if (image != null && bytes != null) { file.writeBytes(bytes); shown[host] = image } else file.writeBytes(ByteArray(0))
            }
        }.awaitAll()
    }

    private fun fetch(url: String): ByteArray? = runCatching {
        val connection = URL(url).openConnection() as HttpURLConnection
        try {
            connection.connectTimeout = 6000
            connection.readTimeout = 8000
            connection.instanceFollowRedirects = true
            if (connection.responseCode !in 200..299) return null
            connection.inputStream.use { it.readBytes() }.takeIf { it.size in 1..512 * 1024 }
        } finally {
            connection.disconnect()
        }
    }.getOrNull()

    // PNG, ICO, WebP, JPEG and GIF all decode; SVG does not and keeps the letter.
    private fun decode(host: String, bytes: ByteArray): ImageBitmap? = runCatching {
        val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size) ?: return null
        if (bitmap.width < 8) return null
        val scaled = if (bitmap.width > SIZE * 2) Bitmap.createScaledBitmap(bitmap, SIZE * 2, SIZE * 2 * bitmap.height / bitmap.width, true) else bitmap
        measure(scaled)?.let { looks[host] = it }
        scaled.asImageBitmap()
    }.getOrNull()

    private fun measure(bitmap: Bitmap): Look? = runCatching {
        val w = bitmap.width
        val h = bitmap.height
        val pixels = IntArray(w * h)
        bitmap.getPixels(pixels, 0, w, 0, 0, w, h)
        var seen = 0
        var plain = 0
        var sum = 0f
        val lights = FloatArray(pixels.size)
        for (p in pixels) {
            if ((p ushr 24) < 128) continue
            val r = (p shr 16) and 0xFF
            val g = (p shr 8) and 0xFF
            val b = p and 0xFF
            val l = (0.2126f * r + 0.7152f * g + 0.0722f * b) / 255f
            lights[seen++] = l
            sum += l
            if (maxOf(r, g, b) - minOf(r, g, b) < 32) plain++
        }
        if (seen == 0) return null
        val mean = sum / seen
        var close = 0
        for (i in 0 until seen) if (kotlin.math.abs(lights[i] - mean) < 0.16f) close++
        // One colour, no colour, with room around it: a glyph, not a picture.
        val mono = plain >= seen * 0.9f && close >= seen * 0.85f && seen <= pixels.size * 0.85f
        Look(mono, mean)
    }.getOrNull()

    private fun key(host: String) = host.lowercase().replace(Regex("[^a-z0-9.-]"), "_")

    private companion object {
        const val SIZE = 64
        const val DAY = 24 * 60 * 60 * 1000L
    }
}

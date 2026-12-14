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
 * Site icons, one per host, sharp at phone density: first the largest icon
 * the site's own page names (its apple-touch-icon, a sized icon link, its
 * web app manifest, or a square page image such as Google's "G"), then
 * /apple-touch-icon.png, then the computer's (desktop Still already has
 * them for everything you browse there, sent over the tailnet), the site's
 * /favicon.ico and the icon service. Kept on disk; a host without one, or
 * with only a small one, is asked again after a day. Until an icon is there,
 * the round letter stands in.
 */
class Favicons(context: Context, private val sync: SyncClient) {
    private val dir = File(context.cacheDir, "icons").apply {
        mkdirs()
        // Icons kept before sharp ones were looked for are fetched again, once.
        if (!File(this, ".sharp").exists()) {
            listFiles()?.filter { it.isFile }?.forEach { it.delete() }
            File(this, ".sharp").createNewFile()
        }
    }

    private fun isSquare(bytes: ByteArray): Boolean = runCatching {
        val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
        options.outWidth >= SHARP && options.outWidth == options.outHeight
    }.getOrDefault(false)

    private fun width(file: File): Int = runCatching {
        val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(file.path, options)
        options.outWidth
    }.getOrDefault(0)

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val shown = mutableStateMapOf<String, ImageBitmap>()
    private val looks = java.util.concurrent.ConcurrentHashMap<String, Look>()

    init {
        // Small icons kept before manifests and page images were looked at
        // are fetched again, once.
        scope.launch {
            if (File(dir, ".sharp2").exists()) return@launch
            dir.listFiles()?.filter { it.isFile && !it.name.startsWith(".") && it.length() > 0 && width(it) < SHARP }?.forEach { it.delete() }
            File(dir, ".sharp2").createNewFile()
        }
    }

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
                file.length() > 0 -> {
                    decode(host, file.readBytes())?.let { shown[host] = it } ?: missing.put(host, page)
                    // A small icon stays until a sharp one is found; look again after a day.
                    if (System.currentTimeMillis() - file.lastModified() > DAY && width(file) < SHARP) missing[host] = page
                }
                file.exists() && System.currentTimeMillis() - file.lastModified() < DAY -> {} // known: no icon
                else -> missing[host] = page
            }
        }
        if (missing.isEmpty()) return
        val fromComputer = runCatching { if (sync.paired) sync.icons(missing.values.toList(), SIZE) else emptyMap() }.getOrDefault(emptyMap())
        missing.map { (host, page) ->
            scope.async {
                var bytes: ByteArray? = null
                var image: ImageBitmap? = null
                // Sharp first: the site's own large icon.
                for (candidate in direct.withPermit { sharpCandidates(host, page) }) {
                    val square = candidate.endsWith("#square")
                    val url = candidate.removeSuffix("#square")
                    val got = direct.withPermit { fetch(url) } ?: continue
                    if (square && !isSquare(got)) continue
                    val decoded = decode(host, got, minimum = SHARP) ?: continue
                    bytes = got; image = decoded; break
                }
                if (image == null) {
                    bytes = fromComputer[page] ?: direct.withPermit { fetch("https://$host/favicon.ico") }
                    image = bytes?.let { decode(host, it) }
                }
                // Some sites keep no favicon.ico (Brave Search): the icon
                // service desktop Still Search uses has them.
                if (image == null) {
                    bytes = direct.withPermit { fetch("https://icons.duckduckgo.com/ip3/$host.ico") }
                    image = bytes?.let { decode(host, it) }
                }
                val file = File(dir, key(host))
                if (image != null && bytes != null) { file.writeBytes(bytes); shown[host] = image }
                else if (file.length() > 0) file.setLastModified(System.currentTimeMillis()) // keep the small one
                else file.writeBytes(ByteArray(0))
            }
        }.awaitAll()
    }

    private fun fetch(url: String): ByteArray? = runCatching {
        val connection = URL(url).openConnection() as HttpURLConnection
        try {
            connection.connectTimeout = 6000
            connection.readTimeout = 8000
            connection.instanceFollowRedirects = true
            connection.setRequestProperty("User-Agent", AGENT)
            if (connection.responseCode !in 200..299) return null
            connection.inputStream.use { it.readBytes() }.takeIf { it.size in 1..512 * 1024 }
        } finally {
            connection.disconnect()
        }
    }.getOrNull()

    /**
     * The large icons [host] names for itself, best first: icon links on its
     * page with their sizes (an apple-touch-icon counts as 180 px), then the
     * usual /apple-touch-icon.png. SVG icons are left out (they do not decode).
     */
    private fun sharpCandidates(host: String, page: String): List<String> {
        val base = runCatching { URL(if (page.startsWith("http")) page else "https://$host/") }.getOrNull() ?: return emptyList()
        val home = URL(base, "/")
        val html = runCatching {
            val connection = home.openConnection() as HttpURLConnection
            try {
                connection.connectTimeout = 6000
                connection.readTimeout = 8000
                connection.instanceFollowRedirects = true
                // The desktop page: phone pages often name only a 32 px icon.
                connection.setRequestProperty("User-Agent", DESKTOP_AGENT)
                connection.setRequestProperty("Accept", "text/html")
                if (connection.responseCode !in 200..299) return@runCatching ""
                // The icon links live in the head: the first part is enough.
                val buffer = ByteArray(160 * 1024)
                var read = 0
                connection.inputStream.use { input ->
                    while (read < buffer.size) {
                        val n = input.read(buffer, read, buffer.size - read)
                        if (n < 0) break
                        read += n
                        if (String(buffer, maxOf(0, read - n - 8), minOf(read, n + 8)).contains("</head>", ignoreCase = true)) break
                    }
                }
                String(buffer, 0, read)
            } finally {
                connection.disconnect()
            }
        }.getOrDefault("")
        val found = ArrayList<Pair<Int, String>>()
        for (tag in Regex("<link\\b[^>]*>", RegexOption.IGNORE_CASE).findAll(html)) {
            val text = tag.value
            fun attr(name: String) = Regex("\\b$name\\s*=\\s*(\"([^\"]*)\"|'([^']*)'|([^\\s>]+))", RegexOption.IGNORE_CASE)
                .find(text)?.let { it.groupValues[2].ifEmpty { it.groupValues[3] }.ifEmpty { it.groupValues[4] } }
            val rel = attr("rel")?.lowercase() ?: continue
            if ("icon" !in rel) continue
            val href = attr("href")?.replace("&amp;", "&") ?: continue
            if (href.endsWith(".svg", ignoreCase = true) || attr("type")?.contains("svg") == true || href.startsWith("data:")) continue
            val size = attr("sizes")?.let { Regex("(\\d+)x\\d+").findAll(it).maxOfOrNull { m -> m.groupValues[1].toInt() } }
                ?: when { "apple-touch-icon" in rel -> 180; "fluid-icon" in rel -> 512; else -> 32 }
            if (size < SHARP) continue
            val url = runCatching { URL(home, href).toString() }.getOrNull() ?: continue
            found += size to url
        }
        // The web app manifest's icons (192 and 512 px on most sites).
        Regex("<link\\b[^>]*rel\\s*=\\s*[\"']?manifest[^>]*>", RegexOption.IGNORE_CASE).find(html)?.value
            ?.let { Regex("href\\s*=\\s*[\"']([^\"']+)", RegexOption.IGNORE_CASE).find(it)?.groupValues?.get(1) }
            ?.let { href -> runCatching { URL(home, href.replace("&amp;", "&")) }.getOrNull() }
            ?.let { manifest -> found += manifestIcons(manifest) }
        // A square page image named as the page's own (Google's "G"); only
        // used when it decodes square, see flush.
        Regex("<meta\\b[^>]*itemprop\\s*=\\s*[\"']image[\"'][^>]*>", RegexOption.IGNORE_CASE).find(html)?.value
            ?.let { Regex("content\\s*=\\s*[\"']([^\"']+)", RegexOption.IGNORE_CASE).find(it)?.groupValues?.get(1) }
            ?.takeIf { !it.endsWith(".svg", ignoreCase = true) && !it.startsWith("data:") }
            ?.let { runCatching { URL(home, it).toString() }.getOrNull() }
            ?.let { found += 96 to "$it#square" }
        // Closest above 192 px first (bigger only costs bytes), then smaller ones.
        val ranked = found.sortedWith(compareBy({ if (it.first >= 192) 0 else 1 }, { if (it.first >= 192) it.first else -it.first })).map { it.second }
        return (ranked + URL(home, "/apple-touch-icon.png").toString()).distinct().take(5)
    }

    /** The PNG/WebP icons a web app manifest lists, with their widths. */
    private fun manifestIcons(manifest: URL): List<Pair<Int, String>> = runCatching {
        val text = fetch(manifest.toString())?.toString(Charsets.UTF_8) ?: return emptyList()
        val icons = org.json.JSONObject(text).optJSONArray("icons") ?: return emptyList()
        (0 until icons.length()).mapNotNull { i ->
            val icon = icons.optJSONObject(i) ?: return@mapNotNull null
            val src = icon.optString("src").takeIf { it.isNotBlank() && !it.endsWith(".svg", ignoreCase = true) } ?: return@mapNotNull null
            if (icon.optString("type").contains("svg") || icon.optString("purpose").let { it.isNotBlank() && "any" !in it }) return@mapNotNull null
            val size = Regex("(\\d+)x\\d+").findAll(icon.optString("sizes")).maxOfOrNull { it.groupValues[1].toInt() } ?: 0
            if (size < SHARP) null else size to URL(manifest, src).toString()
        }
    }.getOrDefault(emptyList())

    // PNG, ICO, WebP, JPEG and GIF all decode; SVG does not and keeps the letter.
    private fun decode(host: String, bytes: ByteArray, minimum: Int = 8): ImageBitmap? = runCatching {
        val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size) ?: return null
        if (bitmap.width < minimum) return null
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
        // Kept at up to twice this: sharp for a 40 dp icon at 3.5x.
        const val SIZE = 96
        // A "sharp" icon is at least this wide.
        const val SHARP = 64
        const val AGENT = "Mozilla/5.0 (Android 16; Mobile; rv:162.0) Gecko/162.0 Firefox/162.0"
        const val DESKTOP_AGENT = "Mozilla/5.0 (X11; Linux x86_64; rv:162.0) Gecko/20100101 Firefox/162.0"
        const val DAY = 24 * 60 * 60 * 1000L
    }
}

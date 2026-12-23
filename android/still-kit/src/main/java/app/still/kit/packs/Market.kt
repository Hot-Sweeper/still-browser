// Packs others made (PACK-FORMAT.md, Marketplace): index.json in the public still-packs repo,
// read only when Browse packs is pressed (an app that updates packs by itself may ask once a day,
// updates). Browse packs is there only while the marketplace is open (Market.OPEN).
// Nothing about the person goes out: no cookies, no referrer, no query string, no ids,
// a plain "Still" as the user agent; the list is kept with its ETag and asked for again only
// "if changed". A download must have the index's size and sha256, or it is refused; then it is
// added like a dropped file. The web kit's createMarket (ui/still-packs.js) does the same with
// the same words, and both run the shared fixture ui/packs/fixtures/market.json.
package app.still.kit.packs

import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL

/** One pack in the marketplace's index, as checked. [description]: a string or { en, de }. */
class MarketEntry(
    val id: String, val name: String, val author: String, val description: Any?, val version: String,
    val url: String, val sha256: String, val size: Int, val apps: List<String>, val forms: List<String>,
    val modules: Boolean, val previews: List<String>,
) {
    fun description(lang: String): String = PackText.of(description, lang)
}

/** index.json read: the entries kept, and each one left out with where and why. */
class MarketIndex(val ok: Boolean, val packs: List<MarketEntry>, val dropped: List<LeftOut>, val reason: String? = null)

/** A newer version in the index of an installed pack. */
class MarketUpdate(val id: String, val name: String, val from: String, val to: String, val entry: MarketEntry)

/** What Browse shows: the list (maybe the one kept from last time) and one quiet line, or none. */
class MarketList(val ok: Boolean, val offline: Boolean, val packs: List<MarketEntry>, val dropped: List<LeftOut>, val line: String?, val at: Long = 0)

/** A download checked against its entry: the bytes, or why not. */
class MarketDownload(val ok: Boolean, val bytes: ByteArray? = null, val reason: String? = null, val offline: Boolean = false)

/** A preview picture beside the index: PNG or WebP. */
class MarketPicture(val ok: Boolean, val bytes: ByteArray? = null, val type: String? = null, val offline: Boolean = false)

/** The marketplace's words, by the same keys as the web's MARKET_TEXT, with an app's own lines on top. */
class MarketWords private constructor(private val m: Map<String, String>) {
    operator fun get(key: String): String = m.getValue(key)
    val offline get() = this["offline"]
    val stale get() = this["stale"]
    val unavailable get() = this["unavailable"]
    val unpublished get() = this["unpublished"]
    val unread get() = this["unread"]
    val address get() = this["address"]
    val staleAway get() = this["staleAway"]
    val downloadFailed get() = this["downloadFailed"]
    val downloadOffline get() = this["downloadOffline"]
    val sizeMismatch get() = this["sizeMismatch"]
    val shaMismatch get() = this["shaMismatch"]

    companion object {
        val EN = mapOf(
            "offline" to "You are offline. Packs show here when you are back online.",
            "stale" to "You are offline. This is the list from your last visit.",
            "unavailable" to "The packs list cannot be reached right now",
            "staleAway" to "The packs list cannot be reached right now. This is the one from your last visit.",
            "unpublished" to "No packs are published yet",
            "unread" to "The packs list could not be read",
            "address" to "The marketplace address must be https, without a query",
            "downloadFailed" to "It cannot be reached right now. Try again later",
            "downloadOffline" to "You are offline. Try again when you are back online",
            "sizeMismatch" to "The download is not the size the marketplace lists, so Still refused it",
            "shaMismatch" to "The download does not match the marketplace's sha256, so Still refused it",
            "entry" to "is not an entry",
            "entryId" to "id must be 3 to 64 lower case letters and digits, joined by dots or dashes, and not app.still.",
            "entryName" to "name must be 1 to 40 letters people can see, and may not say Still, official, verified or checked, nor sound like a message of the app",
            "entryAuthor" to "author must be the maker's name in 1 to 40 letters, no sentence, and may not say Still, official, verified or checked, nor sound like a message of the app",
            "entryDescription" to "description must be one line of up to 140 letters",
            "entryVersion" to "version must look like 1.2.0",
            "entryUrl" to "url must be an https address of a .stillpack, without a query",
            "entrySha" to "sha256 must be 64 lower case hex letters",
            "entrySize" to "size must be the file's bytes, 25 MB at most",
            "entryApps" to "apps must name Still apps (still, still-music, ...)",
            "entryForms" to "forms must be phone, desktop or both",
            "entryModules" to "modules must be true or false",
            "entryPreviews" to "previews must be up to 4 .png or .webp files in previews/",
            "entryTwice" to "lists an id that is already in the index",
        )
        val DE = mapOf(
            "offline" to "Du bist offline. Die Packs erscheinen hier, sobald du wieder online bist.",
            "stale" to "Du bist offline. Das ist die Liste von deinem letzten Besuch.",
            "unavailable" to "Die Liste der Packs ist gerade nicht erreichbar",
            "staleAway" to "Die Liste der Packs ist gerade nicht erreichbar. Das ist die von deinem letzten Besuch.",
            "unpublished" to "Es sind noch keine Packs veröffentlicht",
            "unread" to "Die Liste der Packs ließ sich nicht lesen",
            "address" to "Die Adresse des Marktplatzes muss https sein, ohne Abfrage",
            "downloadFailed" to "Es ist gerade nicht erreichbar. Versuch es später noch mal",
            "downloadOffline" to "Du bist offline. Versuch es noch mal, wenn du wieder online bist",
            "sizeMismatch" to "Der Download hat nicht die Größe, die der Marktplatz nennt, darum hat Still ihn abgelehnt",
            "shaMismatch" to "Der Download passt nicht zur sha256 des Marktplatzes, darum hat Still ihn abgelehnt",
            "entry" to "ist kein Eintrag",
            "entryId" to "id muss 3 bis 64 Kleinbuchstaben und Ziffern haben, verbunden durch Punkte oder Bindestriche, und nicht app.still.",
            "entryName" to "name muss 1 bis 40 sichtbare Zeichen haben und darf nicht Still, offiziell, verifiziert oder geprüft sagen, und nicht wie eine Meldung der App klingen",
            "entryAuthor" to "author muss der Name des Autors in 1 bis 40 Zeichen sein, kein Satz, und darf nicht Still, offiziell, verifiziert oder geprüft sagen, und nicht wie eine Meldung der App klingen",
            "entryDescription" to "description muss eine Zeile mit bis zu 140 Zeichen sein",
            "entryVersion" to "version muss wie 1.2.0 aussehen",
            "entryUrl" to "url muss eine https Adresse einer .stillpack sein, ohne Abfrage",
            "entrySha" to "sha256 muss aus 64 kleinen Hex-Zeichen bestehen",
            "entrySize" to "size muss die Bytes der Datei sein, höchstens 25 MB",
            "entryApps" to "apps muss Still Apps nennen (still, still-music, ...)",
            "entryForms" to "forms muss phone, desktop oder beides sein",
            "entryModules" to "modules muss true oder false sein",
            "entryPreviews" to "previews müssen bis zu 4 .png oder .webp Dateien in previews/ sein",
            "entryTwice" to "nennt eine id, die schon im Index steht",
        )
        private val BY = mapOf("de" to DE)
        fun of(lang: String = "en", labels: Map<String, String> = emptyMap()) = MarketWords(EN + (BY[lang] ?: emptyMap()) + labels)
    }
}

object Market {
    /** Whether the list is published (ui/packs/market.json, one value for web and Android). */
    const val OPEN = BuiltinPacks.MARKET_OPEN
    const val INDEX = "https://raw.githubusercontent.com/Hot-Sweeper/still-packs/main/index.json"
    const val FORMAT = 1
    const val DAY = 24L * 60 * 60 * 1000
    /** The Still apps a pack can name in "apps". */
    val APPS = listOf("still", "still-music", "still-player", "still-storage", "still-health", "still-maps")
    const val INDEX_BYTES = 2 * 1024 * 1024
    const val PREVIEW_BYTES = 1024 * 1024
    const val PREVIEWS = 4

    private val ID = Regex("^[a-z0-9]+(?:[.-][a-z0-9]+)*$")
    private val SEMVER = Regex("^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(?:-[0-9a-z.-]+)?(?:\\+[0-9a-z.-]+)?$", RegexOption.IGNORE_CASE)
    private val APP_ID = Regex("^still(?:-[a-z0-9]+)*$")
    private val SHA = Regex("^[0-9a-f]{64}$")
    private val PREVIEW = Regex("^previews/[a-z0-9][a-z0-9._-]*\\.(png|webp)$")
    private val NOT_ADDRESS = Regex("[?#\\s]")

    /** "Still Music" for still-music. */
    fun appTitle(id: String): String = id.split('-').joinToString(" ") { w -> w.replaceFirstChar { it.uppercaseChar() } }

    /** An https address with nothing personal in it: no query, fragment or user. */
    fun address(url: String?): Boolean {
        if (url == null || NOT_ADDRESS.containsMatchIn(url)) return false
        return try {
            val u = URI(url)
            u.scheme == "https" && u.rawUserInfo == null && !u.host.isNullOrEmpty()
        } catch (_: Exception) { false }
    }

    /** Semver order: -1, 0 or 1. A version that is not semver comes first. */
    fun compareVersions(a: String?, b: String?): Int {
        val okA = a != null && SEMVER.matches(a)
        val okB = b != null && SEMVER.matches(b)
        if (!okA || !okB) return if (okA == okB) 0 else if (okA) 1 else -1
        fun split(v: String): Pair<List<Long>, List<String>> {
            val s = v.substringBefore('+')
            val i = s.indexOf('-')
            val core = (if (i < 0) s else s.substring(0, i)).split('.').map { it.toLong() }
            return core to (if (i < 0) emptyList() else s.substring(i + 1).split('.'))
        }
        val (xc, xp) = split(a!!)
        val (yc, yp) = split(b!!)
        for (k in 0 until 3) if (xc[k] != yc[k]) return if (xc[k] < yc[k]) -1 else 1
        if (xp.isEmpty() || yp.isEmpty()) return if (xp.size == yp.size) 0 else if (xp.isNotEmpty()) -1 else 1
        for (k in 0 until maxOf(xp.size, yp.size)) {
            val p = xp.getOrNull(k)
            val r = yp.getOrNull(k)
            if (p == null || r == null) return if (p == null) -1 else 1
            if (p == r) continue
            val pn = p.all { it.isDigit() }
            val rn = r.all { it.isDigit() }
            if (pn && rn) return p.toBigInteger().compareTo(r.toBigInteger()).coerceIn(-1, 1)
            if (pn != rn) return if (pn) -1 else 1
            return if (p < r) -1 else 1
        }
        return 0
    }

    private fun strings(v: Any?): List<String>? = (v as? List<*>)?.let { l -> if (l.all { it is String }) l.map { it as String } else null }

    /** The key of the first rule [e] breaks, or null. */
    private fun problem(e: Any?): String? {
        if (e !is Map<*, *>) return "entry"
        val id = e["id"]
        if (id !is String || !ID.matches(id) || id.length < 3 || id.length > 64 || id.startsWith("app.still.")) return "entryId"
        val name = e["name"]
        if (PackNames.problem(name, PackNames.What.Name) != null) return "entryName"
        val author = e["author"]
        if (PackNames.problem(author, PackNames.What.Author) != null) return "entryAuthor"
        if (e["description"] != null && !PackText.ok(e["description"], 140)) return "entryDescription"
        val version = e["version"]
        if (version !is String || !SEMVER.matches(version)) return "entryVersion"
        val url = e["url"] as? String
        if (!address(url) || !url!!.endsWith(".stillpack")) return "entryUrl"
        val sha = e["sha256"]
        if (sha !is String || !SHA.matches(sha)) return "entrySha"
        val size = e["size"]
        if (!isInteger(size) || asDouble(size) < 22 || asDouble(size) > PackLimits.TOTAL) return "entrySize"
        val apps = strings(e["apps"])
        if (apps.isNullOrEmpty() || apps.any { !APP_ID.matches(it) } || apps.toSet().size != apps.size) return "entryApps"
        val forms = strings(e["forms"])
        if (forms.isNullOrEmpty() || forms.any { it != "phone" && it != "desktop" } || forms.toSet().size != forms.size) return "entryForms"
        if (e["modules"] != null && e["modules"] !is Boolean) return "entryModules"
        val pv = e["previews"]
        if (pv != null) {
            val ps = strings(pv)
            if (ps == null || ps.size > PREVIEWS || ps.any { !PREVIEW.matches(it) || ".." in it }) return "entryPreviews"
        }
        return null
    }

    /** index.json (text, bytes or parsed). An entry that breaks a rule is left out with its reason; the rest stay. */
    fun parseIndex(input: Any?, words: MarketWords = MarketWords.of()): MarketIndex {
        val raw = when (input) {
            is String -> try { Json.parse(input) } catch (_: Exception) { return MarketIndex(false, emptyList(), emptyList(), words.unread) }
            is ByteArray -> try { Json.parse(String(input, Charsets.UTF_8)) } catch (_: Exception) { return MarketIndex(false, emptyList(), emptyList(), words.unread) }
            else -> input
        }
        val list = when {
            raw is List<*> -> raw
            raw is Map<*, *> && raw["packs"] is List<*> -> raw["packs"] as List<*>
            else -> return MarketIndex(false, emptyList(), emptyList(), words.unread)
        }
        val packs = ArrayList<MarketEntry>()
        val dropped = ArrayList<LeftOut>()
        val seen = HashSet<String>()
        list.forEachIndexed { i, e ->
            val id = (e as? Map<*, *>)?.get("id") as? String
            val where = if (id != null) "packs[$i] $id" else "packs[$i]"
            val why = problem(e) ?: if (id in seen) "entryTwice" else null
            if (why != null) { dropped += LeftOut(where, words[why]); return@forEachIndexed }
            e as Map<*, *>
            seen += id!!
            packs += MarketEntry(
                id, (e["name"] as String).trim(), (e["author"] as String).trim(), e["description"] ?: "", e["version"] as String,
                e["url"] as String, e["sha256"] as String, asDouble(e["size"]).toInt(), strings(e["apps"])!!, strings(e["forms"])!!,
                e["modules"] == true, strings(e["previews"]) ?: emptyList(),
            )
        }
        return MarketIndex(true, packs, dropped)
    }

    /** Newer versions in the index of installed packs (id to version). */
    fun updates(entries: List<MarketEntry>, installed: Map<String, String>): List<MarketUpdate> =
        entries.filter { e -> installed[e.id]?.let { compareVersions(e.version, it) > 0 } == true }
            .map { MarketUpdate(it.id, it.name, installed.getValue(it.id), it.version, it) }

    /** Null when the bytes are the entry's file, else the refusal. */
    fun checkDownload(bytes: ByteArray, entry: MarketEntry, words: MarketWords = MarketWords.of()): String? = when {
        bytes.size != entry.size -> words.sizeMismatch
        PackZip.sha256(bytes) != entry.sha256 -> words.shaMismatch
        else -> null
    }

    internal fun pictureKind(b: ByteArray): String? = when {
        b.size >= 4 && b[0] == 0x89.toByte() && b[1] == 0x50.toByte() && b[2] == 0x4e.toByte() && b[3] == 0x47.toByte() -> "image/png"
        b.size >= 12 && String(b, 0, 4, Charsets.ISO_8859_1) == "RIFF" && String(b, 8, 4, Charsets.ISO_8859_1) == "WEBP" -> "image/webp"
        else -> null
    }
}

/** A response: its status, headers by lower case name, and the body, or null when longer than asked. */
class MarketResponse(val status: Int, val headers: Map<String, String> = emptyMap(), val body: ByteArray? = null) {
    val ok get() = status in 200..299
}

/**
 * The network for the marketplace: a GET with only the headers given (If-None-Match at most),
 * reading at most [max] bytes. Throws UnknownHostException when offline, another IOException when only this address does not answer. Tests and previews stand in.
 */
fun interface MarketHttp {
    fun get(url: String, headers: Map<String, String>, max: Int): MarketResponse
}

/**
 * The plain HttpURLConnection: no cookies are kept or sent (the kit sets no CookieHandler; an
 * app that does must hand the page another MarketHttp), no cache of its own, "Still" as the
 * user agent instead of the device's model, https only, also after a redirect.
 */
object UrlMarketHttp : MarketHttp {
    override fun get(url: String, headers: Map<String, String>, max: Int): MarketResponse {
        val c = URL(url).openConnection() as HttpURLConnection
        try {
            c.requestMethod = "GET"
            c.useCaches = false
            c.instanceFollowRedirects = true
            c.connectTimeout = 15_000
            c.readTimeout = 20_000
            c.setRequestProperty("User-Agent", "Still")
            c.setRequestProperty("Accept-Encoding", "identity")
            for ((k, v) in headers) c.setRequestProperty(k, v)
            val status = c.responseCode
            if (c.url.protocol != "https") throw IOException("not https")
            val hs = c.headerFields.filterKeys { it != null }.mapKeys { it.key.lowercase() }.mapValues { it.value.lastOrNull().orEmpty() }
            if (status !in 200..299) return MarketResponse(status, hs)
            if (c.contentLengthLong > max) return MarketResponse(status, hs, null)
            val out = ByteArrayOutputStream()
            c.inputStream.use { s ->
                val buf = ByteArray(64 * 1024)
                while (true) {
                    val n = s.read(buf)
                    if (n < 0) break
                    out.write(buf, 0, n)
                    if (out.size() > max) return MarketResponse(status, hs, null)
                }
            }
            return MarketResponse(status, hs, out.toByteArray())
        } finally { c.disconnect() }
    }
}

/** Where the list is kept between starts: { v, index, etag, body, at, checked } as JSON. */
interface MarketStore {
    fun load(): String?
    fun save(json: String)
}
class MemoryMarketStore(private var s: String? = null) : MarketStore {
    override fun load() = s
    override fun save(json: String) { s = json }
}
class FileMarketStore(private val file: File) : MarketStore {
    override fun load(): String? = runCatching { file.takeIf { it.isFile }?.readText() }.getOrNull()
    override fun save(json: String) {
        runCatching {
            file.parentFile?.mkdirs()
            val tmp = File(file.path + ".tmp")
            tmp.writeText(json)
            if (!tmp.renameTo(file)) { file.delete(); tmp.renameTo(file) }
        }
    }
}

/**
 * The marketplace for one app. Every call blocks on the network: run it off the main thread.
 * [index]: the index.json address; [http]: the network; [store]: the kept list; [now]: the clock;
 * [open]: whether there is a marketplace yet (tests say so themselves).
 */
class MarketClient(
    val index: String = Market.INDEX,
    private val http: MarketHttp = UrlMarketHttp,
    private val store: MarketStore = MemoryMarketStore(),
    private val now: () -> Long = System::currentTimeMillis,
    val words: MarketWords = MarketWords.of(),
    val open: Boolean = Market.OPEN,
) {
    private class Cache(val etag: String?, val body: String?, val at: Long, val checked: Long)

    private val indexOk = Market.address(index)
    private val lock = Any()
    private val previews = HashMap<String, MarketPicture>()
    private var cache: Cache? = runCatching {
        val m = Json.parse(store.load() ?: return@runCatching null) as? Map<*, *>
        if (m == null || (m["v"] as? Number)?.toInt() != 1 || m["index"] != index) null
        else Cache(m["etag"] as? String, m["body"] as? String, (m["at"] as? Number)?.toLong() ?: 0, (m["checked"] as? Number)?.toLong() ?: 0)
    }.getOrNull()

    private fun keep(etag: String? = cache?.etag, body: String? = cache?.body, at: Long = cache?.at ?: 0, checked: Long = cache?.checked ?: 0) {
        val c = Cache(etag, body, at, checked)
        cache = c
        store.save(Json.stringify(linkedMapOf("v" to 1.0, "index" to index, "etag" to c.etag, "body" to c.body, "at" to c.at.toDouble(), "checked" to c.checked.toDouble())))
    }

    private fun fromCache(why: String?): MarketList {
        val p = cache?.body?.let { Market.parseIndex(it, words) }
        if (p == null || !p.ok) return MarketList(false, why == "offline", emptyList(), emptyList(), when (why) { "offline" -> words.offline; "unread" -> words.unread; "unpublished" -> words.unpublished; else -> words.unavailable })
        return MarketList(true, why == "offline", p.packs, p.dropped, if (why == null) null else if (why == "offline") words.stale else words.staleAway, cache!!.at)
    }

    /** No connection at all, or only this address: nothing says Offline for the second. */
    private fun offline(e: Exception) = e is java.net.UnknownHostException || e is java.net.NoRouteToHostException

    private fun refresh(): MarketList = synchronized(lock) {
        if (!indexOk) return MarketList(false, false, emptyList(), emptyList(), words.address)
        val etag = cache?.takeIf { it.body != null }?.etag
        val res = try { http.get(index, if (etag != null) mapOf("If-None-Match" to etag) else emptyMap(), Market.INDEX_BYTES) }
            catch (e: Exception) { keep(checked = now()); return fromCache(if (offline(e)) "offline" else "unavailable") }
        if (res.status == 304 && cache?.body != null) { keep(at = now(), checked = now()); return fromCache(null) }
        // 404: no index.json is published (yet). Without a list from before that is a quiet empty market, not a fault.
        if (!res.ok) { keep(checked = now()); return fromCache(if (res.status == 404) "unpublished" else "unavailable") }
        val text = res.body?.let { String(it, Charsets.UTF_8) }
        val parsed = text?.let { Market.parseIndex(it, words) }
        if (parsed == null || !parsed.ok) { keep(checked = now()); return fromCache("unread") }
        keep(etag = res.headers["etag"], body = text, at = now(), checked = now())
        MarketList(true, false, parsed.packs, parsed.dropped, null, cache!!.at)
    }

    /** Browse packs opened: the list, asked for again (if changed). */
    fun browse(): MarketList = refresh()

    /** The list as last read, without asking (null before the first). */
    fun cached(): MarketList? = if (cache?.body != null) fromCache(null) else null

    /**
     * Newer versions of installed packs (id to version). Asks the network at most once a day ([force]: now);
     * with [ask] false (the Packs page before Browse is pressed) it answers from the list as last read. Closed: nothing.
     */
    fun updates(installed: Map<String, String>, force: Boolean = false, ask: Boolean = true): List<MarketUpdate> {
        if (!open || (!ask && cache?.body == null)) return emptyList()
        val due = ask && (force || cache == null || now() - (cache?.checked ?: 0) >= Market.DAY)
        val r = if (due) refresh() else fromCache(null)
        return Market.updates(r.packs, installed)
    }

    /** The entry's file, checked against its size and sha256. */
    fun download(entry: MarketEntry): MarketDownload {
        if (!Market.address(entry.url)) return MarketDownload(false, reason = words.address)
        val res = try { http.get(entry.url, emptyMap(), maxOf(entry.size, 22)) } catch (e: Exception) { return offline(e).let { MarketDownload(false, reason = if (it) words.downloadOffline else words.downloadFailed, offline = it) } }
        if (!res.ok) return MarketDownload(false, reason = words.downloadFailed)
        val bytes = res.body ?: return MarketDownload(false, reason = words.sizeMismatch)
        val why = Market.checkDownload(bytes, entry, words)
        return if (why != null) MarketDownload(false, reason = why) else MarketDownload(true, bytes)
    }

    /** A preview picture beside the index (PNG or WebP, 1 MB at most). Kept for this session. */
    fun preview(entry: MarketEntry, i: Int = 0): MarketPicture {
        val p = entry.previews.getOrNull(i) ?: return MarketPicture(false)
        if (!indexOk) return MarketPicture(false)
        val url = runCatching { URI(index).resolve(p).toString() }.getOrNull() ?: return MarketPicture(false)
        if (!Market.address(url) || URI(url).let { "${it.scheme}://${it.authority}" } != URI(index).let { "${it.scheme}://${it.authority}" }) return MarketPicture(false)
        synchronized(previews) { previews[url]?.let { return it } }
        val r = try {
            val res = http.get(url, emptyMap(), Market.PREVIEW_BYTES)
            val bytes = res.body
            val type = bytes?.let { Market.pictureKind(it) }
            if (res.ok && type != null) MarketPicture(true, bytes, type) else MarketPicture(false)
        } catch (e: Exception) { MarketPicture(false, offline = offline(e)) }
        if (r.ok) synchronized(previews) { previews[url] = r }
        return r
    }
}

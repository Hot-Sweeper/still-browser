package app.still.browser.data

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.KeyStore
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

data class Bookmark(
    val guid: String,
    val kind: String,
    val parent: String,
    val title: String,
    val url: String?,
    val children: List<String>?,
    val modified: Long,
    val added: Long,
)

data class Login(
    val guid: String,
    val origin: String,
    val formActionOrigin: String?,
    val httpRealm: String?,
    val username: String,
    val password: String,
    val usernameField: String,
    val passwordField: String,
    val created: Long,
    val modified: Long,
)

/** A visit. [device] is null for this phone, else the device's name. */
data class Visit(val url: String, val title: String, val at: Long, val device: String?, val deviceKind: String?)

data class Pairing(
    val host: String,
    val port: Int,
    val deviceId: String,
    val secret: String,
    val desktopKey: String,
    val desktopName: String,
    val privateKey: String,
)

data class SlotState(val url: String, val title: String, val sessionState: String?)

/**
 * Everything Still for Android keeps: slots, bookmarks, history, logins and
 * the pairing. Plain JSON in the app's own storage; logins, the pairing
 * secrets and what was last agreed with the computer (fingerprints of
 * passwords and sign-ins) are sealed with a key that lives in the Android Keystore.
 * Mutations happen on the main thread; saving happens on a background one.
 */
class Store(context: Context) {
    private val dir = context.filesDir
    private val stateFile = File(dir, "state.json")
    private val secretFile = File(dir, "secrets.bin")
    // The pages in the slots, which change with every scroll, apart from the rest: reading
    // must not write the whole history each second. state.json keeps them too, as of its last save.
    private val slotsFile = File(dir, "slots.json")
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    /** Bumped on every change, so Compose redraws what reads the store. */
    var version by mutableIntStateOf(0)
        private set

    val bookmarks = LinkedHashMap<String, Bookmark>()
    val logins = LinkedHashMap<String, Login>()
    val history = ArrayList<Visit>()
    val pendingVisits = ArrayList<Visit>()
    val pendingRemoved = ArrayList<String>()
    val agreed = HashMap<String, HashMap<String, String>>()
    val slots = arrayOfNulls<SlotState>(5)
    var currentSlot = 0
    var theme by mutableStateOf("oled")
    var pairing: Pairing? = null
    var lastSync by mutableStateOf(0L)
    var welcomed = false

    // Search, as in desktop Settings: the engine ("still" is Still Search on
    // the phone), AI summaries and their model's address (blank: the one the
    // computer uses), and what the computer last told about both.
    var searchEngine by mutableStateOf("still")
    var searchAi by mutableStateOf(true)
    var searchEndpoint by mutableStateOf("")
    var searchConfig by mutableStateOf("{}")
    // Gemma on the phone, for summaries when the computer cannot answer:
    // which size, and the phone's download of it while one is running.
    var gemmaModel by mutableStateOf("e2b")
    var gemmaDownload by mutableStateOf(-1L)
    // Summaries from the phone first, the computer only when the phone cannot.
    var gemmaFirst by mutableStateOf(false)
    // Browsing
    // On by default, as on Linux (still-ecosystem DESIGN.md, Shared settings).
    var readingProgress by mutableStateOf(true)
    /** Controls answer in your hand (shared setting, on). */
    var haptics by mutableStateOf(true)
    // Bright sites turn dark while Still is dark, as on the computer.
    var darkPages by mutableStateOf(true)
    // Peek in the menu a held link opens (contracts/settings.json peek_links).
    var peekLinks by mutableStateOf(true)
    var siteNotifications by mutableStateOf(true)
    /** Each page's process in Android's own sandbox (web/Protection.kt); read when the engine starts. */
    var walledPages by mutableStateOf(true)
    // Updates download quietly and install when Still is not in use.
    var autoUpdate by mutableStateOf(true)
    // How often the page bar has been held for its actions: the hint under
    // it goes once the hold has been learnt.
    var barHolds by mutableIntStateOf(0)
    // The packable settings you set yourself before the packs engine kept them (pages_follow_theme,
    // reading_progress): read once by Packed.move, which makes them your own choices there.
    val chosen: MutableSet<String> = mutableSetOf()
    /** Packed.move ran: the packs engine keeps your packable settings since. */
    var packedMoved by mutableStateOf(false)

    /** Bumped by changes worth syncing soon (bookmarks, passwords). */
    var syncDirty by mutableIntStateOf(0)
        private set

    init {
        load()
    }

    fun changed() {
        version++
        saveSoon()
    }

    // ---------------------------------------------------------------- slots

    fun saveSlot(index: Int, state: SlotState?) {
        if (slots[index] == state) return
        slots[index] = state
        slotsChanged = true
        saveQueue()
    }

    // ------------------------------------------------------------ bookmarks

    fun bookmarkFor(url: String): Bookmark? = bookmarks.values.firstOrNull { it.kind == "bookmark" && it.url == url }

    fun addBookmark(url: String, title: String) {
        if (bookmarkFor(url) != null) return
        val now = System.currentTimeMillis()
        val guid = newGuid()
        bookmarks[guid] = Bookmark(guid, "bookmark", MOBILE, title.ifBlank { url }, url, null, now, now)
        val root = bookmarks[MOBILE] ?: Bookmark(MOBILE, "folder", "root________", "Mobile bookmarks", null, emptyList(), now, now)
        bookmarks[MOBILE] = root.copy(children = (root.children ?: emptyList()) + guid, modified = now)
        syncDirty++
        changed()
    }

    fun removeBookmark(guid: String) {
        val item = bookmarks.remove(guid) ?: return
        val now = System.currentTimeMillis()
        bookmarks[item.parent]?.let { parent ->
            bookmarks[parent.guid] = parent.copy(children = parent.children?.filter { it != guid }, modified = now)
        }
        syncDirty++
        changed()
    }

    // -------------------------------------------------------------- history

    fun recordVisit(url: String, title: String) {
        if (!url.startsWith("http")) return
        val visit = Visit(url, title, System.currentTimeMillis(), null, null)
        history.add(visit)
        pendingVisits.add(visit)
        trimHistory()
        changed()
    }

    fun updateTitle(url: String, title: String) {
        if (title.isBlank()) return
        val i = history.indexOfLast { it.url == url && it.device == null }
        if (i >= 0 && history[i].title != title) {
            val updated = history[i].copy(title = title)
            val p = pendingVisits.indexOfLast { it.url == url && it.at == history[i].at }
            if (p >= 0) pendingVisits[p] = updated
            history[i] = updated
            changed()
        }
    }

    fun removeHistory(url: String) {
        history.removeAll { it.url == url }
        pendingVisits.removeAll { it.url == url }
        pendingRemoved.add(url)
        changed()
    }

    fun visited(url: String) = history.any { it.url == url }

    private fun trimHistory() {
        val cutoff = System.currentTimeMillis() - 120L * 86400000
        if (history.size > 20000 || (history.isNotEmpty() && history.first().at < cutoff)) {
            history.removeAll { it.at < cutoff }
            while (history.size > 20000) history.removeAt(0)
        }
    }

    // --------------------------------------------------------------- logins

    fun loginsFor(domain: String): List<Login> {
        val host = domain.removePrefix("www.")
        return logins.values.filter {
            val h = runCatching { android.net.Uri.parse(it.origin).host ?: "" }.getOrDefault("").removePrefix("www.")
            h == host || h.endsWith(".$host") || host.endsWith(".$h")
        }
    }

    fun saveLogin(login: Login) {
        val existing = logins.values.firstOrNull { it.origin == login.origin && it.username == login.username && login.guid.isBlank() }
        val guid = login.guid.ifBlank { existing?.guid ?: "{${java.util.UUID.randomUUID()}}" }
        val now = System.currentTimeMillis()
        val before = logins[guid]
        logins[guid] = login.copy(guid = guid, created = before?.created ?: now, modified = now)
        syncDirty++
        changed()
    }

    // ------------------------------------------------------------- storage

    // Saving: many changes in a row (a page reporting its scroll state while
    // you read) become one write a second later. The snapshot is taken on the
    // main thread, where the store lives; the files are written in order on IO.
    private val mainScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val writeLock = kotlinx.coroutines.sync.Mutex()
    private var saveQueued = false
    private var slotsChanged = false
    private var restChanged = false
    /** What the sealed file holds now: it is written again only when that changes. */
    private var sealed: String? = null

    private fun saveSoon() {
        visitedCache = null
        restChanged = true
        saveQueue()
    }

    private fun saveQueue() {
        if (saveQueued) return
        saveQueued = true
        mainScope.launch {
            delay(1000)
            saveQueued = false
            val at = System.currentTimeMillis()
            val pages = if (slotsChanged) JSONObject().put("at", at).put("slots", slotsJson()) else null
            val state = if (restChanged) snapshotState().put("at", at) else null
            val secrets = if (restChanged) snapshotSecrets() else null
            slotsChanged = false
            restChanged = false
            scope.launch {
                writeLock.lock()
                try {
                    // Sealed first: what an older Still kept in state.json must be safe here before it leaves there.
                    val text = secrets?.toString()
                    if (text != null && text != sealed) { writeAtomic(secretFile, seal(text.toByteArray())); sealed = text }
                    if (state != null) writeAtomic(stateFile, state.toString().toByteArray())
                    if (pages != null) writeAtomic(slotsFile, pages.toString().toByteArray())
                } catch (error: Exception) {
                    android.util.Log.w("Still", "Could not save", error)
                } finally {
                    writeLock.unlock()
                }
            }
        }
    }

    // Pages ask which of their links you visited, often; one set answers them all.
    private var visitedCache: HashSet<String>? = null
    fun visited(): Set<String> = visitedCache ?: history.mapTo(HashSet(history.size * 2)) { it.url }.also { visitedCache = it }

    private fun writeAtomic(file: File, bytes: ByteArray) {
        val tmp = File(file.parentFile, file.name + ".tmp")
        tmp.writeBytes(bytes)
        tmp.renameTo(file)
    }

    private fun snapshotState(): JSONObject = JSONObject().apply {
        put("theme", theme)
        put("currentSlot", currentSlot)
        put("welcomed", welcomed)
        put("lastSync", lastSync)
        put("searchEngine", searchEngine)
        put("searchAi", searchAi)
        put("searchEndpoint", searchEndpoint)
        put("searchConfig", searchConfig)
        put("gemmaModel", gemmaModel)
        put("gemmaDownload", gemmaDownload)
        put("gemmaFirst", gemmaFirst)
        // Saved under a new name: it starts off for everyone once (it used to start on).
        put("readingProgress", readingProgress)
        put("haptics", haptics)
        put("darkPages", darkPages)
        put("siteNotifications", siteNotifications)
        put("walledPages", walledPages)
        put("autoUpdate", autoUpdate)
        put("barHolds", barHolds)
        put("chosen", org.json.JSONArray(chosen.toList()))
        put("packedMoved", packedMoved)
        put("peekLinks", peekLinks)
        put("slots", slotsJson())
        put("bookmarks", JSONArray().apply { bookmarks.values.forEach { put(bookmarkJson(it)) } })
        put("history", JSONArray().apply { history.forEach { put(visitJson(it)) } })
        put("pendingVisits", JSONArray().apply { pendingVisits.forEach { put(visitJson(it)) } })
        put("pendingRemoved", JSONArray(pendingRemoved))
    }

    private fun slotsJson() = JSONArray().apply {
        slots.forEach { s ->
            put(if (s == null) JSONObject.NULL else JSONObject().put("url", s.url).put("title", s.title).put("sessionState", s.sessionState ?: JSONObject.NULL))
        }
    }

    private fun readSlots(a: JSONArray) {
        for (i in 0 until minOf(5, a.length())) {
            slots[i] = a.optJSONObject(i)?.let { s -> SlotState(s.optString("url"), s.optString("title"), s.optString("sessionState").takeIf { it.isNotBlank() && it != "null" }) }
        }
    }

    private fun readAgreed(a: JSONObject) {
        for (collection in a.keys()) {
            val map = HashMap<String, String>()
            val inner = a.getJSONObject(collection)
            for (key in inner.keys()) map[key] = inner.getString(key)
            agreed[collection] = map
        }
    }

    private fun snapshotSecrets(): JSONObject = JSONObject().apply {
        put("agreed", JSONObject().apply { agreed.forEach { (collection, map) -> put(collection, JSONObject(map as Map<*, *>)) } })
        put("logins", JSONArray().apply { logins.values.forEach { put(loginJson(it)) } })
        pairing?.let {
            put("pairing", JSONObject().put("host", it.host).put("port", it.port).put("deviceId", it.deviceId).put("secret", it.secret)
                .put("desktopKey", it.desktopKey).put("desktopName", it.desktopName).put("privateKey", it.privateKey))
        }
    }

    private fun load() {
        var savedAt = 0L
        runCatching {
            if (!stateFile.exists()) return@runCatching
            val o = JSONObject(stateFile.readText())
            savedAt = o.optLong("at", 0)
            theme = o.optString("theme", "oled")
            currentSlot = o.optInt("currentSlot", 0)
            welcomed = o.optBoolean("welcomed", false)
            lastSync = o.optLong("lastSync", 0)
            searchEngine = o.optString("searchEngine", "still")
            searchAi = o.optBoolean("searchAi", true)
            searchEndpoint = o.optString("searchEndpoint", "")
            searchConfig = o.optString("searchConfig", "{}")
            gemmaModel = o.optString("gemmaModel", "e2b")
            gemmaDownload = o.optLong("gemmaDownload", -1L)
            gemmaFirst = o.optBoolean("gemmaFirst", false)
            readingProgress = o.optBoolean("readingProgress", true)
            haptics = o.optBoolean("haptics", true)
            darkPages = o.optBoolean("darkPages", true)
            siteNotifications = o.optBoolean("siteNotifications", true)
            walledPages = o.optBoolean("walledPages", true)
            autoUpdate = o.optBoolean("autoUpdate", true)
            barHolds = o.optInt("barHolds", 0)
            packedMoved = o.optBoolean("packedMoved", false)
            peekLinks = o.optBoolean("peekLinks", true)
            o.optJSONArray("chosen")?.let { a -> chosen.clear(); for (i in 0 until a.length()) chosen += a.getString(i) }
            o.optJSONArray("slots")?.let(::readSlots)
            o.optJSONArray("bookmarks")?.forEachObject { bookmarkFrom(it).let { b -> bookmarks[b.guid] = b } }
            o.optJSONArray("history")?.forEachObject { history.add(visitFrom(it)) }
            o.optJSONArray("pendingVisits")?.forEachObject { pendingVisits.add(visitFrom(it)) }
            o.optJSONArray("pendingRemoved")?.let { a -> for (i in 0 until a.length()) pendingRemoved.add(a.getString(i)) }
            // Until 0.14.18 it was kept here.
            o.optJSONObject("agreed")?.let(::readAgreed)
        }
        // The slots' own file, unless state.json is newer. One without a time was written by an
        // older Still (this one was taken back to it and forward again): then it knows best.
        runCatching {
            val o = JSONObject(slotsFile.readText())
            if (savedAt != 0L && o.getLong("at") >= savedAt) readSlots(o.getJSONArray("slots"))
        }
        runCatching {
            if (!secretFile.exists()) return@runCatching
            val text = String(open(secretFile.readBytes()))
            val o = JSONObject(text)
            sealed = text
            o.optJSONObject("agreed")?.let { agreed.clear(); readAgreed(it) }
            o.optJSONArray("logins")?.forEachObject { loginFrom(it).let { l -> logins[l.guid] = l } }
            o.optJSONObject("pairing")?.let {
                pairing = Pairing(it.getString("host"), it.getInt("port"), it.getString("deviceId"), it.getString("secret"),
                    it.getString("desktopKey"), it.getString("desktopName"), it.getString("privateKey"))
            }
        }
    }

    // ------------------------------------------------- keystore-sealed file

    private fun keystoreKey(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        gen.init(
            KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
        )
        return gen.generateKey()
    }

    private fun seal(plain: ByteArray): ByteArray {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, keystoreKey())
        return cipher.iv + cipher.doFinal(plain)
    }

    private fun open(data: ByteArray): ByteArray {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, keystoreKey(), GCMParameterSpec(128, data.copyOfRange(0, 12)))
        return cipher.doFinal(data.copyOfRange(12, data.size))
    }

    companion object {
        const val MOBILE = "mobile______"
        private const val KEY_ALIAS = "still-store"
        private val random = SecureRandom()

        /** A Places-style GUID: 12 URL-safe characters. */
        fun newGuid(): String {
            val bytes = ByteArray(9).also { random.nextBytes(it) }
            return android.util.Base64.encodeToString(bytes, android.util.Base64.URL_SAFE or android.util.Base64.NO_WRAP or android.util.Base64.NO_PADDING)
        }

        fun bookmarkJson(b: Bookmark) = JSONObject().apply {
            put("guid", b.guid); put("kind", b.kind); put("parent", b.parent); put("title", b.title)
            if (b.url != null) put("url", b.url)
            if (b.children != null) put("children", JSONArray(b.children))
            put("modified", b.modified); put("added", b.added)
        }

        fun bookmarkFrom(o: JSONObject) = Bookmark(
            o.getString("guid"), o.optString("kind", "bookmark"), o.optString("parent", MOBILE), o.optString("title"),
            o.optString("url").takeIf { o.has("url") && it.isNotBlank() },
            o.optJSONArray("children")?.let { a -> List(a.length()) { a.getString(it) } },
            o.optLong("modified"), o.optLong("added"),
        )

        fun loginJson(l: Login) = JSONObject().apply {
            put("guid", l.guid); put("origin", l.origin)
            put("formActionOrigin", l.formActionOrigin ?: JSONObject.NULL); put("httpRealm", l.httpRealm ?: JSONObject.NULL)
            put("username", l.username); put("password", l.password)
            put("usernameField", l.usernameField); put("passwordField", l.passwordField)
            put("created", l.created); put("modified", l.modified)
        }

        fun loginFrom(o: JSONObject) = Login(
            o.getString("guid"), o.getString("origin"),
            o.optString("formActionOrigin").takeIf { !o.isNull("formActionOrigin") && it.isNotEmpty() },
            o.optString("httpRealm").takeIf { !o.isNull("httpRealm") && it.isNotEmpty() },
            o.optString("username"), o.optString("password"), o.optString("usernameField"), o.optString("passwordField"),
            o.optLong("created"), o.optLong("modified"),
        )

        fun visitJson(v: Visit) = JSONObject().apply {
            put("url", v.url); put("title", v.title); put("at", v.at)
            if (v.device != null) put("device", v.device)
            if (v.deviceKind != null) put("deviceKind", v.deviceKind)
        }

        fun visitFrom(o: JSONObject) = Visit(
            o.getString("url"), o.optString("title"), o.optLong("at"),
            o.optString("device").takeIf { o.has("device") }, o.optString("deviceKind").takeIf { o.has("deviceKind") },
        )
    }
}

inline fun JSONArray.forEachObject(action: (JSONObject) -> Unit) {
    for (i in 0 until length()) optJSONObject(i)?.let(action)
}

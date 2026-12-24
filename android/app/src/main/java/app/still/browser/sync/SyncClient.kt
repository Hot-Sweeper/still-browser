package app.still.browser.sync

import android.os.Build
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import app.still.browser.data.Pairing
import app.still.browser.data.Store
import app.still.browser.data.Visit
import app.still.browser.data.forEachObject
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

/** An address Tailscale gives to devices: 100.64.0.0/10 or fd7a:115c:a1e0::/48. */
internal fun onTailnet(address: java.net.InetAddress): Boolean {
    val b = address.address.map { it.toInt() and 0xff }
    return if (b.size == 4) b[0] == 100 && b[1] in 64..127
    else b.take(6) == listOf(0xfd, 0x7a, 0x11, 0x5c, 0xa1, 0xe0)
}

class SyncException(message: String) : Exception(message)

/**
 * Talks to the sync hub in Still on the computer (StillSync.sys.mjs) over
 * the tailnet: pairing, then bookmarks, logins, sign-ins (cookies) and
 * history both ways. Tabs never leave the phone.
 *
 * The phone remembers, per collection, the hash of every record both sides
 * last agreed on; anything whose hash differs changed here and goes up.
 * The hub settles conflicts and answers with what changed there.
 */
class SyncClient(private val store: Store, private val bridge: () -> CookieBridge) {
    var syncing by mutableStateOf(false)
        private set
    var problem by mutableStateOf<String?>(null)
        private set
    private val lock = Mutex()
    // Asked for only when it is needed: it starts the browser engine.
    private val cookies get() = bridge()

    val paired get() = store.pairing != null

    // ---------------------------------------------------------------- HTTP

    private suspend fun post(host: String, port: Int, path: String, body: JSONObject, auth: String? = null): JSONObject =
        withContext(Dispatchers.IO) {
            val connection = URL("https://$host:$port$path").openConnection() as HttpURLConnection
            try {
                connection.requestMethod = "POST"
                connection.connectTimeout = 12000
                connection.readTimeout = 90000
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json")
                if (auth != null) connection.setRequestProperty("Authorization", "Bearer $auth")
                // So the computer can show which Still the phone runs.
                connection.setRequestProperty("Still-App", "${app.still.browser.BuildConfig.VERSION_NAME} (${app.still.browser.BuildConfig.VERSION_CODE})")
                connection.outputStream.use { it.write(body.toString().toByteArray()) }
                val status = connection.responseCode
                val text = (if (status in 200..299) connection.inputStream else connection.errorStream)?.bufferedReader()?.use { it.readText() } ?: ""
                val json = runCatching { JSONObject(text) }.getOrDefault(JSONObject())
                if (status !in 200..299) throw SyncException(json.optString("error").ifBlank { "The computer answered $status." })
                json
            } catch (error: IOException) {
                throw SyncException("unreachable")
            } finally {
                connection.disconnect()
            }
        }

    /** What the computer's Settings say about search (engines added there, the summary model). */
    suspend fun searchConfig(): JSONObject? {
        val pairing = store.pairing ?: return null
        return withContext(Dispatchers.IO) {
            val connection = URL("https://${pairing.host}:${pairing.port}/v1/search/config").openConnection() as HttpURLConnection
            try {
                connection.connectTimeout = 5000
                connection.readTimeout = 8000
                connection.setRequestProperty("Authorization", "Bearer ${pairing.deviceId}.${pairing.secret}")
                connection.setRequestProperty("Still-App", "${app.still.browser.BuildConfig.VERSION_NAME} (${app.still.browser.BuildConfig.VERSION_CODE})")
                if (connection.responseCode !in 200..299) return@withContext null
                JSONObject(connection.inputStream.bufferedReader().use { it.readText() })
            } catch (error: Exception) {
                null
            } finally {
                connection.disconnect()
            }
        }
    }

    // Crash and freeze reports go to the computer, where they can be read and fixed.
    suspend fun sendReports() {
        val pairing = store.pairing ?: return
        sendReports(pairing, "${pairing.deviceId}.${pairing.secret}")
    }

    private suspend fun sendReports(pairing: Pairing, auth: String) {
        val files = app.still.browser.CrashLog.pending()
        if (files.isEmpty()) return
        val reports = JSONArray()
        files.forEach { reports.put(JSONObject().put("name", it.name).put("text", it.readText().take(80_000))) }
        runCatching { post(pairing.host, pairing.port, "/v1/report", JSONObject().put("reports", reports), auth) }
            .onSuccess { files.forEach { it.delete() } }
    }

    /** Site icons the computer has for these pages: url to image bytes. */
    suspend fun icons(urls: List<String>, size: Int): Map<String, ByteArray> {
        val pairing = store.pairing ?: return emptyMap()
        val answer = post(pairing.host, pairing.port, "/v1/icons",
            JSONObject().put("urls", JSONArray(urls)).put("size", size), "${pairing.deviceId}.${pairing.secret}")
        val icons = answer.optJSONObject("icons") ?: return emptyMap()
        val out = HashMap<String, ByteArray>()
        for (url in icons.keys()) {
            val data = icons.optJSONObject(url)?.optString("data").orEmpty()
            runCatching { android.util.Base64.decode(data, android.util.Base64.URL_SAFE or android.util.Base64.NO_PADDING or android.util.Base64.NO_WRAP) }
                .getOrNull()?.takeIf { it.isNotEmpty() }?.let { out[url] = it }
        }
        return out
    }

    // ------------------------------------------------------------- pairing

    /** Pairs with the computer; returns its name. [expectedKey] comes from a scanned code. */
    suspend fun pair(host: String, port: Int, code: String, expectedKey: String?): String {
        // The computer gets every password and sign-in, so it must be a device on your own
        // tailnet, whatever a code or a link says.
        val addresses = withContext(Dispatchers.IO) { runCatching { java.net.InetAddress.getAllByName(host) }.getOrNull() } ?: throw SyncException("unreachable")
        if (!addresses.all(::onTailnet)) throw SyncException("tailnet")
        val keys = SyncCrypto.newKeyPair()
        val answer = post(host, port, "/v1/pair", JSONObject()
            .put("code", code.trim())
            .put("name", Build.MODEL)
            .put("model", "${Build.MANUFACTURER} ${Build.MODEL}".trim())
            .put("publicKey", SyncCrypto.b64(SyncCrypto.rawPublic(keys.public))))
        val desktop = answer.getJSONObject("desktop")
        val desktopKey = desktop.getString("publicKey")
        if (expectedKey != null && expectedKey != desktopKey) throw SyncException("Your Home's key does not match the code. Connect again.")
        store.pairing = Pairing(host, port, answer.getString("device"), answer.getString("secret"), desktopKey,
            desktop.optString("name", "Computer"), SyncCrypto.b64(keys.private.encoded))
        store.agreed.clear()
        store.lastSync = 0
        store.changed()
        return desktop.optString("name", "Computer")
    }

    suspend fun unpair() {
        val pairing = store.pairing ?: return
        // Gone here at once; the computer hears of it if it can be reached.
        store.pairing = null
        store.agreed.clear()
        store.changed()
        runCatching { post(pairing.host, pairing.port, "/v1/unpair", JSONObject(), "${pairing.deviceId}.${pairing.secret}") }
    }

    // ---------------------------------------------------------------- sync

    private fun shape(collection: String, o: JSONObject): String = when (collection) {
        "bookmarks" -> JSONObject().put("kind", o.optString("kind")).put("parent", o.optString("parent")).put("title", o.optString("title"))
            .put("url", o.opt("url") ?: JSONObject.NULL).put("children", o.opt("children") ?: JSONObject.NULL)
        "logins" -> JSONObject().put("origin", o.optString("origin")).put("formActionOrigin", o.opt("formActionOrigin") ?: JSONObject.NULL)
            .put("httpRealm", o.opt("httpRealm") ?: JSONObject.NULL).put("username", o.optString("username")).put("password", o.optString("password"))
            .put("usernameField", o.optString("usernameField")).put("passwordField", o.optString("passwordField"))
        else -> JSONObject().put("host", o.optString("host")).put("name", o.optString("name")).put("path", o.optString("path"))
            .put("value", o.optString("value")).put("secure", o.optBoolean("secure")).put("httpOnly", o.optBoolean("httpOnly"))
            .put("session", o.optBoolean("session")).put("expiry", o.optLong("expiry")).put("sameSite", o.optInt("sameSite"))
    }.toString().let(SyncCrypto::hash)

    private fun cookieKey(o: JSONObject) = "${o.optString("host")}\t${o.optString("name")}\t${o.optString("path")}"

    private fun current(collection: String, cookieList: JSONArray?): Map<String, JSONObject> = when (collection) {
        "bookmarks" -> store.bookmarks.values.associate { it.guid to Store.bookmarkJson(it) }
        "logins" -> store.logins.values.associate { it.guid to Store.loginJson(it) }
        else -> buildMap { cookieList?.forEachObject { put(cookieKey(it), it) } }
    }

    private fun outgoing(collection: String, now: Map<String, JSONObject>): JSONArray {
        val agreed = store.agreed[collection] ?: emptyMap()
        val out = JSONArray()
        for ((key, record) in now) if (agreed[key] != shape(collection, record)) out.put(record)
        for (key in agreed.keys - now.keys) {
            out.put(when (collection) {
                "cookies" -> key.split("\t").let { JSONObject().put("host", it[0]).put("name", it.getOrElse(1) { "" }).put("path", it.getOrElse(2) { "/" }) }
                else -> JSONObject().put("guid", key)
            }.put("deleted", true))
        }
        return out
    }

    private fun remember(collection: String, now: Map<String, JSONObject>) {
        store.agreed[collection] = HashMap(now.mapValues { shape(collection, it.value) })
    }

    /** One full sync with the computer. Runs on the main thread; network on IO. */
    suspend fun sync() = lock.withLock {
        val pairing = store.pairing ?: return@withLock
        syncing = true
        problem = null
        try {
            val key = SyncCrypto.deviceKey(SyncCrypto.privateKey(SyncCrypto.unb64(pairing.privateKey)), SyncCrypto.unb64(pairing.desktopKey), pairing.deviceId)
            val auth = "${pairing.deviceId}.${pairing.secret}"
            var rounds = 0
            do {
                val cookieList = runCatching { cookies.all() }.getOrNull()
                val bookmarksNow = current("bookmarks", null)
                val loginsNow = current("logins", null)
                val cookiesNow = if (cookieList != null) current("cookies", cookieList) else null
                val sentVisits = ArrayList(store.pendingVisits)
                val sentRemoved = ArrayList(store.pendingRemoved)
                val body = JSONObject()
                    .put("protocol", 1)
                    .put("bookmarks", JSONObject().put("changes", outgoing("bookmarks", bookmarksNow)))
                    .put("logins", JSONObject().put("sealed", SyncCrypto.seal(key, "logins", JSONObject().put("changes", outgoing("logins", loginsNow)))))
                    .put("history", JSONObject()
                        .put("changes", JSONArray().apply { sentVisits.forEach { put(JSONObject().put("url", it.url).put("title", it.title).put("at", it.at)) } })
                        .put("removed", JSONArray(sentRemoved)))
                if (cookiesNow != null) body.put("cookies", JSONObject().put("sealed", SyncCrypto.seal(key, "cookies", JSONObject().put("changes", outgoing("cookies", cookiesNow)))))

                val answer = post(pairing.host, pairing.port, "/v1/sync", body, auth)
                if (store.pairing == null) break // disconnected while it was under way

                // Bookmarks and logins from the computer.
                answer.optJSONObject("bookmarks")?.optJSONArray("changes")?.forEachObject {
                    if (it.optBoolean("deleted")) store.bookmarks.remove(it.getString("guid"))
                    else Store.bookmarkFrom(it).let { b -> store.bookmarks[b.guid] = b }
                }
                answer.optJSONObject("logins")?.optString("sealed")?.takeIf { it.isNotBlank() }?.let { sealed ->
                    SyncCrypto.open(key, "logins", sealed).optJSONArray("changes")?.forEachObject {
                        if (it.optBoolean("deleted")) store.logins.remove(it.getString("guid"))
                        else Store.loginFrom(it).let { l -> store.logins[l.guid] = l }
                    }
                }
                remember("bookmarks", current("bookmarks", null))
                remember("logins", current("logins", null))

                // Sign-ins: into the cookie jar, then remember what it holds.
                if (cookiesNow != null) {
                    answer.optJSONObject("cookies")?.optString("sealed")?.takeIf { it.isNotBlank() }?.let { sealed ->
                        val changes = SyncCrypto.open(key, "cookies", sealed).optJSONArray("changes") ?: JSONArray()
                        if (changes.length() > 0) cookies.apply(changes)
                    }
                    runCatching { cookies.all() }.getOrNull()?.let { remember("cookies", current("cookies", it)) }
                }

                // History both ways.
                answer.optJSONObject("history")?.let { history ->
                    val known = store.history.mapTo(HashSet()) { "${it.url}\n${it.at}" }
                    history.optJSONArray("changes")?.forEachObject {
                        val visit = Visit(it.getString("url"), it.optString("title"), it.optLong("at"),
                            it.optJSONObject("device")?.optString("name") ?: "Computer", it.optJSONObject("device")?.optString("kind") ?: "desktop")
                        if (known.add("${visit.url}\n${visit.at}")) store.history.add(visit)
                    }
                    store.history.sortBy { it.at }
                    history.optJSONArray("removed")?.let { removed ->
                        val urls = HashSet<String>()
                        for (i in 0 until removed.length()) urls.add(removed.getString(i))
                        if ("*" in urls) store.history.removeAll { it.device != null }
                        if (urls.isNotEmpty()) store.history.removeAll { it.url in urls }
                    }
                }
                store.pendingVisits.removeAll(sentVisits.toSet())
                store.pendingRemoved.removeAll(sentRemoved.toSet())

                post(pairing.host, pairing.port, "/v1/ack", JSONObject().put("syncId", answer.getString("syncId")), auth)
                store.lastSync = System.currentTimeMillis()
                store.changed()
                rounds++
                kotlinx.coroutines.yield() // let the screen draw between batches
            } while (answer.optJSONObject("history")?.optBoolean("more") == true && rounds < 30)
            sendReports(pairing, auth)
            app.still.browser.StillApp.instance.updateSoon()
        } catch (error: SyncException) {
            problem = error.message
            if (error.message?.contains("no longer paired") == true) {
                store.pairing = null
                store.changed()
            }
        } catch (error: Exception) {
            problem = error.message ?: error.toString()
        } finally {
            syncing = false
        }
    }
}

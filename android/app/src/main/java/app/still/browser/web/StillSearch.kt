package app.still.browser.web

import android.net.Uri
import app.still.browser.CrashLog
import app.still.browser.StillApp
import app.still.kit.theme as stillTheme
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject
import org.mozilla.geckoview.GeckoResult

/**
 * Searching on the phone. Still Search is the computer's own results page,
 * built into the app (still-ext/search, copied from firefox/extension) and
 * answered on the phone itself, so it works with the computer off. The
 * other engines are the same ones desktop Settings offers, plus any added
 * there. The page asks the app here for its theme, history and site icons.
 */
object StillSearch {
    data class Engine(val id: String, val name: String, val url: String, val site: String, val custom: Boolean = false)

    private val builtIn = listOf(
        Engine("still", "Still Search", "", ""),
        // SearXNG's own pages, plain, from the same SearXNG on this phone.
        Engine("searxng", "SearXNG", "http://127.0.0.1:48230/search?q={q}", "searxng"),
        Engine("google", "Google", "https://www.google.com/search?q={q}", "google.com"),
        Engine("duckduckgo", "DuckDuckGo", "https://duckduckgo.com/?q={q}", "duckduckgo.com"),
        Engine("brave", "Brave", "https://search.brave.com/search?q={q}", "search.brave.com"),
    )

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private var configAt = 0L

    private fun config(app: StillApp) = runCatching { JSONObject(app.store.searchConfig) }.getOrDefault(JSONObject())

    /** Every engine to choose from: the usual ones and those added on the computer. */
    fun engines(app: StillApp): List<Engine> {
        val added = config(app).optJSONArray("engines") ?: JSONArray()
        val custom = (0 until added.length()).mapNotNull { added.optJSONObject(it) }
            .filter { it.optBoolean("custom") && it.optString("url").startsWith("http") && "{q}" in it.optString("url") }
            .map { o ->
                val site = runCatching { Uri.parse(o.optString("url")).host.orEmpty() }.getOrDefault("").removePrefix("www.")
                Engine(o.optString("id"), o.optString("name").ifBlank { site }, o.optString("url"), site, custom = true)
            }
        return builtIn + custom
    }

    fun engine(app: StillApp): Engine = engines(app).firstOrNull { it.id == app.store.searchEngine } ?: builtIn[0]

    private fun pageBase(app: StillApp): String? = app.cookies.extension?.metaData?.baseUrl

    fun utility(app: StillApp, text: String): String? {
        val name = text.trim().lowercase()
        val path = when (name) {
            "editor" -> "editor.html"
            "timer", "stopwatch" -> "timer.html"
            else -> return null
        }
        val base = pageBase(app) ?: "resource://android/assets/still-ext/"
        return "${base}search/$path?theme=${themeName(app)}" + if (name == "stopwatch") "#stopwatch" else ""
    }

    fun utilityName(app: StillApp, url: String): String? {
        val base = pageBase(app) ?: return null
        if (!url.startsWith("${base}search/")) return null
        return when (url.substringBefore('?').substringBefore('#').removePrefix("${base}search/")) {
            "editor.html" -> "editor"
            "timer.html" -> if (url.endsWith("#stopwatch")) "stopwatch" else "timer"
            else -> null
        }
    }

    /** Still Search's page (or another engine's) for [query]. */
    fun urlFor(app: StillApp, query: String): String {
        val chosen = engine(app)
        // Plain SearXNG while it is still starting: Still Search's page,
        // which answers from the phone's own engines meanwhile.
        if (chosen.id == "still" || (chosen.id == "searxng" && LocalSearch.state != LocalSearch.State.Running)) {
            pageBase(app)?.let { return "${it}search/newtab.html?q=${Uri.encode(query)}" }
        }
        val template = chosen.url.ifBlank { builtIn.first { it.id == "duckduckgo" }.url }
        return template.replace("{q}", Uri.encode(query))
    }

    /** A page of Still's own extension, told by its address (made anew on every phone). */
    fun isOwn(app: StillApp, url: String?): Boolean {
        val base = pageBase(app)?.trimEnd('/')?.takeIf { it.startsWith("moz-extension://") } ?: return false
        return url != null && (url == base || url.startsWith("$base/"))
    }

    fun isPage(url: String) = url.startsWith("moz-extension://") && "/search/newtab.html" in url

    /** What was searched on a Still Search page, for the address field. */
    fun queryOf(url: String): String? =
        if (isPage(url)) runCatching { Uri.parse(url).getQueryParameter("q") }.getOrNull()?.takeIf { it.isNotBlank() } else null

    /** The summary model's address: the one set on the phone, else the computer's. */
    fun aiEndpoint(app: StillApp): String {
        if (!app.store.searchAi) return ""
        val own = app.store.searchEndpoint.trim()
        val endpoint = if (own.startsWith("http")) own else config(app).optString("aiEndpoint")
        return if (endpoint.startsWith("http")) endpoint.trimEnd('/') + "/" else ""
    }

    /** Asks the computer (when it is on) for its search settings, at most every ten minutes. */
    suspend fun refresh(app: StillApp, force: Boolean = false) {
        if (!app.sync.paired || (!force && System.currentTimeMillis() - configAt < 10 * 60 * 1000)) return
        val fresh = app.sync.searchConfig() ?: return
        configAt = System.currentTimeMillis()
        app.store.searchConfig = fresh.toString()
        app.store.changed()
    }

    private fun themeName(app: StillApp): String {
        val night = (app.resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK) == android.content.res.Configuration.UI_MODE_NIGHT_YES
        return stillTheme(app.store.theme, night).let { if (it.name == "oled") "oled" else if (it.dark) "dark" else "light" }
    }

    /** A message from Still Search's page (search/phone.js), or null when it is not one. */
    fun answer(app: StillApp, message: JSONObject, sender: org.mozilla.geckoview.WebExtension.MessageSender): GeckoResult<Any>? =
        if (sender.environmentType == org.mozilla.geckoview.WebExtension.MessageSender.ENV_TYPE_EXTENSION && isOwn(app, sender.url)) answer(app, message) else null

    /** The same from Still's background script, which has checked who asks. */
    fun answer(app: StillApp, message: JSONObject): GeckoResult<Any>? = when (message.optString("type")) {
        // How much of the page lies behind the clock, in its own pixels.
        "clock" -> GeckoResult.fromValue(JSONObject().put("clock", app.clock.toDouble()))
        "search-config" -> GeckoResult<Any>().also { result ->
            scope.launch {
                withTimeoutOrNull(2500) { refresh(app) }
                result.complete(JSONObject().put("aiEndpoint", aiEndpoint(app)).put("theme", themeName(app)).put("local", LocalSearch.state.name)
                    .put("gemma", app.store.searchAi && OnDeviceModel.ready(app)).put("gemmaFirst", app.store.gemmaFirst))
            }
        }
        // Gemma on the phone: start an answer, read it as it grows, or stop it.
        "gemma-start" -> {
            val id = if (app.store.searchAi) OnDeviceModel.start(app, message.optJSONArray("messages") ?: JSONArray(), message.optInt("max_tokens", 400)) else null
            GeckoResult.fromValue(if (id == null) JSONObject().put("error", "missing") else JSONObject().put("id", id))
        }
        "gemma-read" -> GeckoResult<Any>().also { result ->
            scope.launch { result.complete(OnDeviceModel.read(message.optInt("id"), message.optInt("from"), 350)) }
        }
        "gemma-stop" -> {
            OnDeviceModel.stop(message.optInt("id"))
            GeckoResult.fromValue(JSONObject().put("ok", true))
        }
        // Still Search's page reports what went wrong; it reaches the computer with the crash reports.
        "log" -> {
            CrashLog.note("search", message.optString("text").take(2000))
            app.reportSoon(20_000)
            GeckoResult.fromValue(JSONObject().put("ok", true))
        }
        "history-search" -> GeckoResult.fromValue(JSONObject().put("items", history(app, message.optString("text"))))
        "icons" -> {
            val urls = message.optJSONArray("urls") ?: JSONArray()
            val icons = JSONObject()
            for (i in 0 until minOf(urls.length(), 80)) {
                val url = urls.optString(i)
                val host = runCatching { Uri.parse(url).host.orEmpty() }.getOrDefault("").removePrefix("www.")
                app.favicons.dataUri(host, url)?.let { icons.put(url, it) }
            }
            GeckoResult.fromValue(JSONObject().put("icons", icons))
        }
        else -> null
    }

    // Pages from history (every device's) and bookmarks matching the words,
    // with how often each was opened, for the page's own ranking.
    private fun history(app: StillApp, text: String): JSONArray {
        val words = text.trim().lowercase()
        val out = JSONArray()
        if (words.isEmpty()) return out
        val counts = LinkedHashMap<String, Pair<String, Int>>()
        for (visit in app.store.history.asReversed()) {
            if (!visit.url.startsWith("http")) continue
            if (words !in visit.url.lowercase() && words !in visit.title.lowercase()) continue
            val (title, n) = counts[visit.url] ?: (visit.title to 0)
            counts[visit.url] = title.ifBlank { visit.title } to n + 1
            if (counts.size >= 300) break
        }
        for (mark in app.store.bookmarks.values) {
            val url = mark.url ?: continue
            if (words !in url.lowercase() && words !in mark.title.lowercase()) continue
            val (title, n) = counts[url] ?: (mark.title to 0)
            counts[url] = title.ifBlank { mark.title } to n + 3
        }
        counts.forEach { (url, value) -> out.put(JSONObject().put("url", url).put("title", value.first).put("visitCount", value.second).put("typedCount", 0)) }
        return out
    }
}

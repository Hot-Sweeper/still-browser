package app.still.browser.sync

import android.util.Log
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.withTimeout
import org.json.JSONArray
import org.json.JSONObject
import org.mozilla.geckoview.GeckoRuntime
import org.mozilla.geckoview.WebExtension

/**
 * Reads and writes cookies through Still's built-in extension
 * (assets/still-ext), since GeckoView has no cookie API of its own.
 */
class CookieBridge(runtime: GeckoRuntime) {
    private var port: WebExtension.Port? = null
    private var dark: JSONObject? = null

    /** Dark pages: the theme pages darken in ("dark", "oled", or null while Still is light), or off. */
    fun darkPages(mode: String?, off: Boolean) {
        val message = JSONObject().put("type", "dark").put("mode", mode ?: JSONObject.NULL).put("off", off)
        dark = message
        runCatching { port?.postMessage(message) }
    }

    /** Still's built-in extension, once loaded; pages talk to it too (reading progress). */
    var extension: WebExtension? = null
        private set
    private val whenLoaded = ArrayList<(WebExtension) -> Unit>()

    /** Runs [block] with the extension now if it is loaded, else as soon as it is. */
    fun withExtension(block: (WebExtension) -> Unit) {
        extension?.let { return block(it) }
        whenLoaded += block
    }
    private val ready = CompletableDeferred<Unit>()
    private val waiting = HashMap<Int, CompletableDeferred<JSONObject>>()
    private var nextId = 1

    init {
        runtime.webExtensionController
            .ensureBuiltIn("resource://android/assets/still-ext/", "cookies@still.app")
            .accept({ extension ->
                if (extension != null) {
                    this.extension = extension
                    whenLoaded.toList().forEach { runCatching { it(extension) } }
                    whenLoaded.clear()
                }
                extension?.setMessageDelegate(object : WebExtension.MessageDelegate {
                    // Still Search's page asks the app for its theme, history and icons.
                    override fun onMessage(nativeApp: String, message: Any, sender: WebExtension.MessageSender): org.mozilla.geckoview.GeckoResult<Any>? =
                        (message as? JSONObject)?.let { app.still.browser.web.StillSearch.answer(app.still.browser.StillApp.instance, it, sender) }

                    override fun onConnect(port: WebExtension.Port) {
                        this@CookieBridge.port = port
                        dark?.let { runCatching { port.postMessage(it) } }
                        port.setDelegate(object : WebExtension.PortDelegate {
                            override fun onPortMessage(message: Any, port: WebExtension.Port) {
                                val json = message as? JSONObject ?: return
                                // Still Search's page, asking through the background script.
                                val ask = json.optString("ask")
                                if (ask.isNotEmpty()) {
                                    val question = json.optJSONObject("message") ?: JSONObject()
                                    val reply = { result: Any? -> runCatching { port.postMessage(JSONObject().put("answer", ask).put("result", result ?: JSONObject.NULL)) } }
                                    val answer = app.still.browser.web.StillSearch.answer(app.still.browser.StillApp.instance, question)
                                    if (answer == null) reply(null) else answer.accept({ reply(it) }, { reply(null) })
                                    return
                                }
                                waiting.remove(json.optInt("id"))?.complete(json)
                            }

                            override fun onDisconnect(port: WebExtension.Port) {
                                if (this@CookieBridge.port == port) this@CookieBridge.port = null
                            }
                        })
                        ready.complete(Unit)
                    }
                }, "still")
            }, { error -> Log.e("Still", "Cookie bridge did not load", error) })
    }

    private suspend fun call(type: String, extra: JSONObject.() -> Unit = {}): JSONObject {
        withTimeout(15000) { ready.await() }
        val id = nextId++
        val answer = CompletableDeferred<JSONObject>()
        waiting[id] = answer
        port?.postMessage(JSONObject().put("id", id).put("type", type).apply(extra)) ?: error("Cookie bridge is not connected")
        val result = withTimeout(30000) { answer.await() }
        if (!result.optBoolean("ok")) error(result.optString("error"))
        return result
    }

    suspend fun all(): JSONArray = call("getAll").optJSONArray("result") ?: JSONArray()

    /** Firefox's own HTTPS-only exception for the site of [url] (assets/still-ext/experiments/protection.js). */
    suspend fun allowHttp(url: String): String = call("allowHttp") { put("url", url) }.optString("result")

    suspend fun apply(cookies: JSONArray): Int = call("apply") { put("cookies", cookies) }.optJSONObject("result")?.optInt("failed") ?: 0
}

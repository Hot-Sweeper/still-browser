package app.still.browser.web

import android.app.DownloadManager
import android.net.Uri
import android.os.StatFs
import android.util.Log
import app.still.browser.CrashLog
import app.still.browser.StillApp
import com.google.ai.edge.litertlm.Backend
import com.google.ai.edge.litertlm.Content
import com.google.ai.edge.litertlm.Conversation
import com.google.ai.edge.litertlm.ConversationConfig
import com.google.ai.edge.litertlm.Contents
import com.google.ai.edge.litertlm.Engine
import com.google.ai.edge.litertlm.EngineConfig
import com.google.ai.edge.litertlm.Message
import com.google.ai.edge.litertlm.SamplerConfig
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

/**
 * Gemma on the phone: Still Search's summaries when the computer's model
 * cannot answer (the computer is off, away from the tailnet, or busy).
 *
 * The model is Google's Gemma 4 in LiteRT-LM form (E2B, or the larger E4B),
 * downloaded once from Hugging Face into the app's own storage and run with
 * LiteRT-LM on the phone's GPU, else its CPU. Nothing leaves the phone.
 *
 * Still Search's page reaches it through the app's messages (search/phone.js):
 * it starts an answer, then reads it as it grows, so the page sees the same
 * stream it would get from the computer.
 */
object OnDeviceModel {
    enum class Variant(val id: String, val label: String, val file: String, val bytes: Long) {
        E2B("e2b", "Gemma 4 E2B", "gemma-4-E2B-it.litertlm", 2_588_147_712L),
        E4B("e4b", "Gemma 4 E4B", "gemma-4-E4B-it.litertlm", 3_659_530_240L);

        val url get() = "https://huggingface.co/litert-community/gemma-4-${name}-it-litert-lm/resolve/main/$file"
    }

    sealed interface Status {
        data object Missing : Status
        /** Not enough room on the phone for the model; how much is free. */
        data class NoRoom(val free: Long) : Status
        data object WaitingForWifi : Status
        data class Downloading(val done: Long, val total: Long) : Status
        data object Ready : Status
        data class Failed(val reason: String) : Status
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    // Room to spare on top of the model itself, so the phone never runs full.
    private const val SPARE = 1_500_000_000L
    // The model takes a lot of memory; it goes when nobody has asked for a while.
    private const val IDLE_MS = 3 * 60 * 1000L

    fun variant(app: StillApp) = Variant.entries.firstOrNull { it.id == app.store.gemmaModel } ?: Variant.E2B

    private fun dir(app: StillApp) = File(app.getExternalFilesDir(null) ?: app.filesDir, "models").also { it.mkdirs() }
    private fun file(app: StillApp, v: Variant) = File(dir(app), v.file)

    /** Whether the chosen model is on the phone, whole. */
    fun ready(app: StillApp): Boolean {
        val v = variant(app)
        if (app.store.gemmaDownload >= 0) status(app)
        return app.store.gemmaDownload < 0 && file(app, v).length() == v.bytes
    }

    /** Where the chosen model stands; also settles a download that has finished. */
    fun status(app: StillApp): Status {
        val v = variant(app)
        val id = app.store.gemmaDownload
        if (id >= 0) {
            val manager = app.getSystemService(DownloadManager::class.java)
            manager.query(DownloadManager.Query().setFilterById(id))?.use { c ->
                if (!c.moveToFirst()) {
                    app.store.gemmaDownload = -1; app.store.changed()
                    return Status.Missing
                }
                val state = c.getInt(c.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS))
                val done = c.getLong(c.getColumnIndexOrThrow(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR))
                val reason = c.getInt(c.getColumnIndexOrThrow(DownloadManager.COLUMN_REASON))
                return when (state) {
                    DownloadManager.STATUS_SUCCESSFUL -> {
                        app.store.gemmaDownload = -1; app.store.changed()
                        if (file(app, v).length() == v.bytes) {
                            // The other size, if it was here, is not needed any more.
                            Variant.entries.filter { it != v }.forEach { file(app, it).delete() }
                            Status.Ready
                        } else {
                            file(app, v).delete()
                            Status.Failed("incomplete")
                        }
                    }
                    DownloadManager.STATUS_FAILED -> {
                        app.store.gemmaDownload = -1; app.store.changed()
                        manager.remove(id)
                        Status.Failed(if (reason == DownloadManager.ERROR_INSUFFICIENT_SPACE) "space" else "network")
                    }
                    DownloadManager.STATUS_PAUSED ->
                        if (reason == DownloadManager.PAUSED_QUEUED_FOR_WIFI || reason == DownloadManager.PAUSED_WAITING_FOR_NETWORK) Status.WaitingForWifi
                        else Status.Downloading(done, v.bytes)
                    else -> Status.Downloading(done, v.bytes)
                }
            }
        }
        if (file(app, v).length() == v.bytes) return Status.Ready
        val free = freeSpace(app)
        return if (free < v.bytes + SPARE) Status.NoRoom(free) else Status.Missing
    }

    private fun freeSpace(app: StillApp): Long = runCatching { StatFs(dir(app).path).availableBytes }.getOrDefault(0L)

    /** Fetches the chosen model, over Wi-Fi only, with the phone's own download progress. */
    fun download(app: StillApp) {
        if (app.store.gemmaDownload >= 0) return
        val v = variant(app)
        if (freeSpace(app) < v.bytes + SPARE) return
        file(app, v).delete()
        val request = DownloadManager.Request(Uri.parse(v.url))
            .setTitle(v.label)
            .setDescription("Still")
            .setDestinationUri(Uri.fromFile(file(app, v)))
            .setAllowedOverMetered(false)
            .setAllowedOverRoaming(false)
            .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE)
        app.store.gemmaDownload = app.getSystemService(DownloadManager::class.java).enqueue(request)
        app.store.changed()
    }

    /** Stops a download, or takes the model off the phone. */
    fun remove(app: StillApp) {
        val id = app.store.gemmaDownload
        if (id >= 0) runCatching { app.getSystemService(DownloadManager::class.java).remove(id) }
        app.store.gemmaDownload = -1
        app.store.changed()
        scope.launch {
            lock.withLock { closeEngine() }
            Variant.entries.forEach { file(app, it).delete() }
        }
    }

    // ------------------------------------------------------------ answers

    private class Answer(val id: Int) {
        val text = StringBuilder()
        @Volatile var done = false
        @Volatile var error: String? = null
        @Volatile var conversation: Conversation? = null
        var work: Job? = null
        var grew = CompletableDeferred<Unit>()
        fun poke() { synchronized(this) { grew.complete(Unit); grew = CompletableDeferred() } }
    }

    private val answers = ConcurrentHashMap<Int, Answer>()
    private val ids = AtomicInteger(0)
    private val lock = Mutex()
    private var engine: Engine? = null
    private var engineFile: String? = null
    private var unload: Job? = null

    /** Starts answering a chat (OpenAI-style messages); null when the model is not here. */
    fun start(app: StillApp, messages: JSONArray, maxTokens: Int): Int? {
        if (!ready(app)) return null
        val answer = Answer(ids.incrementAndGet())
        answers[answer.id] = answer
        unload?.cancel()
        answer.work = scope.launch {
            try {
                lock.withLock { generate(app, answer, messages, maxTokens) }
            } catch (error: Throwable) {
                if (!answer.done) {
                    answer.error = error.message ?: error.javaClass.simpleName
                    CrashLog.note("gemma", "answer failed: ${answer.error}")
                }
            } finally {
                answer.done = true
                answer.poke()
                scheduleUnload()
                // Read or not, an answer is forgotten after a minute.
                scope.launch { delay(60_000); answers.remove(answer.id) }
            }
        }
        return answer.id
    }

    /** What is new since [from], waiting a little for more when nothing is. */
    suspend fun read(id: Int, from: Int, waitMs: Long): JSONObject {
        val answer = answers[id] ?: return JSONObject().put("done", true).put("error", "gone")
        val wait = synchronized(answer) { answer.grew }
        if (answer.text.length <= from && !answer.done) withTimeoutOrNull(waitMs) { wait.await() }
        val text = synchronized(answer.text) { if (from < answer.text.length) answer.text.substring(from) else "" }
        return JSONObject().put("text", text).put("done", answer.done && from + text.length >= answer.text.length)
            .apply { answer.error?.let { put("error", it) } }
    }

    fun stop(id: Int) {
        val answer = answers.remove(id) ?: return
        answer.done = true
        runCatching { answer.conversation?.cancelProcess() }
        answer.work?.cancel()
    }

    private fun loadEngine(app: StillApp): Engine {
        val path = file(app, variant(app)).path
        engine?.let { if (engineFile == path && it.isInitialized()) return it }
        closeEngine()
        val cache = File(app.cacheDir, "litertlm").also { it.mkdirs() }.path
        // The GPU writes much faster; a phone whose GPU will not take it uses the CPU.
        val made = listOf<() -> Backend>({ Backend.GPU() }, { Backend.CPU() }).firstNotNullOfOrNull { backend ->
            runCatching {
                Engine(EngineConfig(modelPath = path, backend = backend(), maxNumTokens = 4096, cacheDir = cache)).also { it.initialize() }
            }.onFailure { Log.w("Still", "Gemma did not start on ${backend()}", it) }.getOrNull()
        } ?: error("the model did not start")
        engine = made
        engineFile = path
        return made
    }

    private fun closeEngine() {
        runCatching { engine?.close() }
        engine = null
        engineFile = null
    }

    private fun scheduleUnload() {
        unload?.cancel()
        unload = scope.launch {
            delay(IDLE_MS)
            lock.withLock { if (answers.values.none { !it.done }) closeEngine() }
        }
    }

    private fun textOf(message: Message): String =
        message.contents.contents.filterIsInstance<Content.Text>().joinToString("") { it.text }

    private suspend fun generate(app: StillApp, answer: Answer, messages: JSONArray, maxTokens: Int) {
        if (answer.done) return
        val all = (0 until messages.length()).mapNotNull { messages.optJSONObject(it) }
        val system = all.filter { it.optString("role") == "system" }.joinToString("\n\n") { it.optString("content") }
        val turns = all.filter { it.optString("role") != "system" }
        val last = turns.lastOrNull()?.takeIf { it.optString("role") == "user" } ?: error("no question")
        val earlier = turns.dropLast(1).map {
            if (it.optString("role") == "assistant") Message.model(it.optString("content")) else Message.user(it.optString("content"))
        }
        val engine = loadEngine(app)
        val config = ConversationConfig(
            systemInstruction = Contents.of(system.ifBlank { "You are a helpful assistant inside a web browser." }),
            initialMessages = earlier,
            samplerConfig = SamplerConfig(40, 0.95, 0.3, 0),
            maxOutputToken = maxTokens.coerceIn(16, 1024),
        )
        val conversation = engine.createConversation(config)
        try {
            answer.conversation = conversation
            conversation.sendMessageAsync(last.optString("content")).collect { piece ->
                if (answer.done) return@collect
                val text = textOf(piece)
                if (text.isEmpty()) return@collect
                synchronized(answer.text) {
                    // Pieces are new text; a piece that repeats all so far is the whole answer again.
                    if (answer.text.isNotEmpty() && text.length > answer.text.length && text.startsWith(answer.text)) {
                        answer.text.append(text, answer.text.length, text.length)
                    } else answer.text.append(text)
                }
                answer.poke()
            }
        } finally {
            answer.conversation = null
            runCatching { conversation.close() }
        }
    }
}

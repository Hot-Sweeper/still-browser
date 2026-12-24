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
import com.google.ai.edge.litertlm.SpeculativeDecodingConfig
import com.google.ai.edge.litertlm.SpeculativeDecodingMode
import com.google.ai.edge.litertlm.ThinkingConfig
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
    /** One download of a model: its file in the Hugging Face repository and its exact size. */
    class ModelFile(val file: String, val bytes: Long)

    /**
     * A size of Gemma. Phones with a Google Tensor chip it was built for get
     * that build, which runs on the chip's NPU (on a Pixel 10, the first
     * words of a summary come after about half a second and the whole of it
     * within three); the rest get the general build, on the GPU or CPU.
     */
    enum class Variant(val id: String, val label: String, private val revision: String, private val generic: ModelFile, private val chips: Map<String, ModelFile> = emptyMap()) {
        E2B("e2b", "Gemma 4 E2B", "0cf3bf1bda4b23e529296ca85ea8ba97807e027c", ModelFile("gemma-4-E2B-it.litertlm", 2_588_147_712L), mapOf(
            "Tensor G5" to ModelFile("gemma-4-E2B-it_Google_Tensor_G5.litertlm", 3_206_299_658L),
            "Tensor G6" to ModelFile("gemma-4-E2B-it_Google_Tensor_G6.litertlm", 3_453_960_202L),
        )),
        E4B("e4b", "Gemma 4 E4B", "f254b5ba6e36f7d89cc7892e268e9877bc20f0a0", ModelFile("gemma-4-E4B-it.litertlm", 3_659_530_240L));

        private val pick get() = chips[android.os.Build.SOC_MODEL] ?: generic
        val file get() = pick.file
        val bytes get() = pick.bytes
        /** Whether this phone gets the build for its NPU. */
        val npu get() = pick !== generic
        // One fixed revision, the one these sizes belong to: "main" can be changed by others at
        // any time, and it was (on 2026-12-17 the general builds changed size, and Still turned them away as incomplete).
        val url get() = "https://huggingface.co/litert-community/gemma-4-${name}-it-litert-lm/resolve/$revision/$file"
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
                            tidy(app, v)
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
        if (file(app, v).length() == v.bytes) { tidy(app, v); return Status.Ready }
        val free = freeSpace(app)
        return if (free < v.bytes + SPARE) Status.NoRoom(free) else Status.Missing
    }

    // Once a model is whole, any other in the folder (the other size, an
    // older build) is not needed any more.
    private fun tidy(app: StillApp, keep: Variant) {
        if (app.store.gemmaDownload >= 0) return
        dir(app).listFiles()?.filter { it.name != keep.file && engineFile != it.path }?.forEach { it.delete() }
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
            dir(app).listFiles()?.forEach { it.delete() }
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
    /** Where the model runs, once it has started: "GPU" or "CPU". */
    @Volatile var usedBackend: String? = null
        private set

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
        // The Tensor build runs on the NPU; the general one on the GPU, else the CPU.
        val v = variant(app)
        val backends: List<Pair<String, () -> Backend>> =
            if (v.npu) listOf("NPU" to { Backend.NPU(app.applicationInfo.nativeLibraryDir) })
            else listOf("GPU" to { Backend.GPU() }, "CPU" to { Backend.CPU() })
        // Speculative decoding writes about half again as fast where the model
        // carries its drafter; without one the plain way is used.
        val made = backends.flatMap { b -> listOf(b to "on", b to "off") }.firstNotNullOfOrNull { (b, spec) ->
            val (name, backend) = b
            val started = System.nanoTime()
            runCatching {
                Engine(EngineConfig(modelPath = path, backend = backend(), maxNumTokens = 4096, cacheDir = cache,
                    speculativeDecodingConfig = speculative(spec))).also { it.initialize() }
            }.onSuccess {
                usedBackend = name
                Log.i("Still", "Gemma ${v.label} started on the $name (speculative $spec) in ${(System.nanoTime() - started) / 1_000_000} ms")
            }.onFailure { Log.w("Still", "Gemma did not start on the $name (speculative $spec)", it) }.getOrNull()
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
            // A summary is wanted at once: no thinking aloud first.
            thinkingConfig = ThinkingConfig(false),
        )
        val conversation = engine.createConversation(config)
        val started = System.nanoTime()
        var first = 0L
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
                if (first == 0L) first = System.nanoTime()
                answer.poke()
            }
            val total = (System.nanoTime() - started) / 1e9
            Log.i("Still", "Gemma answered on the $usedBackend: first words after %.1f s, %d characters in %.1f s".format(
                if (first == 0L) 0.0 else (first - started) / 1e9, answer.text.length, total))
        } finally {
            answer.conversation = null
            runCatching { conversation.close() }
        }
    }

    // ------------------------------------------------------------ measuring

    private fun backendNamed(app: StillApp, name: String): Backend = when (name) {
        "cpu" -> Backend.CPU()
        "npu" -> Backend.NPU(app.applicationInfo.nativeLibraryDir)
        "tensor" -> Backend.GOOGLE_TENSOR()
        else -> Backend.GPU()
    }

    private fun speculative(name: String) = SpeculativeDecodingConfig(when (name) {
        "on" -> SpeculativeDecodingMode.ON
        "adaptive" -> SpeculativeDecodingMode.ADAPTIVE
        else -> SpeculativeDecodingMode.OFF
    })

    /**
     * Measures a model file in the models folder on one backend, for choosing
     * what runs here (ModelBench, from USB debugging only). "bench" is
     * LiteRT-LM's own 1,024-token prefill and 256-token decode; "answer" is
     * a real search summary, timed as the page would see it.
     */
    @OptIn(com.google.ai.edge.litertlm.ExperimentalApi::class)
    fun bench(app: StillApp, fileName: String, backend: String, spec: String, mode: String, think: Boolean) = scope.launch {
        lock.withLock {
            closeEngine()
            val path = File(dir(app), fileName).path
            val cache = File(app.cacheDir, "litertlm").also { it.mkdirs() }.path
            val label = "$fileName on $backend, speculative $spec"
            Log.i("StillBench", "start $label ($mode)")
            runCatching {
                if (mode == "bench") {
                    val info = com.google.ai.edge.litertlm.benchmark(
                        modelPath = path, backend = backendNamed(app, backend), prefillTokens = 1024, decodeTokens = 256,
                        cacheDir = cache, maxNumTokens = 4096, speculativeDecodingConfig = speculative(spec),
                    )
                    Log.i("StillBench", "RESULT $label: init %.1f s, first token %.2f s, prefill %.0f tok/s, decode %.1f tok/s".format(
                        info.initTimeInSecond, info.timeToFirstTokenInSecond, info.lastPrefillTokensPerSecond, info.lastDecodeTokensPerSecond))
                } else {
                    var started = System.nanoTime()
                    val engine = Engine(EngineConfig(modelPath = path, backend = backendNamed(app, backend), maxNumTokens = 4096, cacheDir = cache,
                        speculativeDecodingConfig = speculative(spec))).also { it.initialize() }
                    val init = (System.nanoTime() - started) / 1e9
                    try {
                        val conversation = engine.createConversation(ConversationConfig(
                            systemInstruction = Contents.of(BENCH_SYSTEM), samplerConfig = SamplerConfig(40, 0.95, 0.3, 0),
                            maxOutputToken = 400, thinkingConfig = ThinkingConfig(think),
                        ))
                        try {
                            started = System.nanoTime()
                            var first = 0L
                            val text = StringBuilder()
                            var thought = 0
                            conversation.sendMessageAsync(BENCH_QUESTION).collect { piece ->
                                val t = textOf(piece)
                                thought += piece.channels.values.sumOf { it.length }
                                if (t.isNotEmpty() && first == 0L) first = System.nanoTime()
                                text.append(t)
                            }
                            val total = (System.nanoTime() - started) / 1e9
                            Log.i("StillBench", "RESULT $label, thinking $think: init %.1f s, first words %.2f s, done %.2f s, %d characters, %d thought characters: %s".format(
                                init, if (first == 0L) -1.0 else (first - started) / 1e9, total, text.length, thought, text.toString().replace("\n", " ").take(300)))
                        } finally { runCatching { conversation.close() } }
                    } finally { runCatching { engine.close() } }
                }
            }.onFailure { Log.w("StillBench", "FAILED $label", it) }
        }
    }

    private const val BENCH_SYSTEM = "You answer web searches inside a browser. Use only the numbered search results. " +
        "Answer in the language of the query, in 2 to 4 short sentences of plain text. Wrap the exact fact the query asks for in **double asterisks**. " +
        "Put citations like [1] right after the sentence they support."
    private val BENCH_QUESTION = buildString {
        append("Query: how tall is the eiffel tower\n\nSearch results:\n\n")
        val facts = listOf(
            "Eiffel Tower - Wikipedia" to "The Eiffel Tower is a wrought-iron lattice tower on the Champ de Mars in Paris, France. It is named after the engineer Gustave Eiffel, whose company designed and built the tower from 1887 to 1889. The tower is 330 metres (1,083 ft) tall, about the same height as an 81-storey building, and the tallest structure in Paris.",
            "How Tall Is the Eiffel Tower? - WorldAtlas" to "The Eiffel Tower in Paris, France was designed by engineer and architect Gustave Eiffel. Originally 312 metres, antennas added over the years brought it to its current height of 330 metres including the broadcast antenna at the top.",
            "Eiffel Tower information: facts, height in feet, weight" to "The Eiffel Tower was built by Gustave Eiffel for the 1889 Exposition Universelle. It weighs about 10,100 tonnes and the top floor is 276 metres above the ground, the highest observation deck accessible to the public in the European Union.",
            "Eiffel Tower | History, Height, & Facts | Britannica" to "Eiffel Tower, Parisian landmark that is also a technological masterpiece in building-construction history. Its height, originally 300 metres, now reaches 330 metres with antennas. It held the title of tallest man-made structure in the world until 1930.",
            "Key figures - Official Eiffel Tower website" to "Height: 330 m. Weight of the iron structure: 7,300 tonnes. Number of steps to the top: 1,665. Number of rivets: 2,500,000. The tower can grow by up to 15 cm in summer as the iron expands in the heat.",
            "Eiffel Tower - Simple English Wikipedia" to "The Eiffel Tower is a tower made of iron in Paris, France. It was built for the World Fair in 1889 and is now one of the most visited monuments in the world, with about seven million visitors a year.",
        )
        facts.forEachIndexed { i, (title, body) -> append("[${i + 1}] $title\nhttps://example.org/${i + 1}\n$body\n\n") }
    }
}

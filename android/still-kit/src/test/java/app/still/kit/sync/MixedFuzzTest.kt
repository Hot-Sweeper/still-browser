// Two real services (ui/sync/service.mjs) and two phones (PhoneSync) with random changes to
// settings and packs, against one model: in the end all have the same, no value comes back that
// a newer one replaced, and nothing is gone that nobody removed. Meanwhile a phone's clock is
// behind for a while, lines break in the middle, the app is stopped, and in every fifth run a
// phone Disconnects a computer. STILL_SEEDS=1-500 for a long run; the same for computers alone:
// ui/sync/test/fuzz.mjs.
package app.still.kit.sync

import app.still.kit.packs.FolderPackStore
import app.still.kit.packs.Json
import app.still.kit.packs.PackFiles
import app.still.kit.packs.PackZip
import app.still.kit.packs.StillPacks
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.io.File
import java.net.UnixDomainSocketAddress
import java.nio.ByteBuffer
import java.nio.channels.SocketChannel
import java.nio.file.Files
import java.nio.file.Path
import java.util.concurrent.TimeUnit
import kotlin.random.Random

@Suppress("UNCHECKED_CAST")
private fun Any?.m() = this as Map<String, Any?>
private fun Any?.copy() = LinkedHashMap(m())

class MixedFuzzTest {
    private val service = File(System.getProperty("still.syncService") ?: "../ui/sync/service.mjs")
    private val contract = Json.parse("""{"settings":[${(0..4).joinToString(",") { "{\"key\":\"k$it\",\"type\":\"text\"}" }}]}""").m()
    private lateinit var tmp: File
    private lateinit var r: Random
    private val builtIn = setOf("app.still.base", "app.still.still")

    private fun pack(id: String, n: Int) = PackZip.normalise(PackFiles().apply { put("still-pack.json", """{"format":1,"id":"$id","name":"$id","version":"1.0.$n","author":"Example","look":[{"colors":{"dark":{"still-accent":"#9ccf8f"}}}]}""".toByteArray()) })

    /** One device, as its apps see it. */
    private interface Device {
        fun settings(): Map<String, Any?>
        fun set(k: String, v: String?)
        fun packs(): Map<String, Any?>
        fun add(id: String, n: Int)
        fun remove(id: String)
        suspend fun sync()
    }

    private inner class Pc(val n: String) : Device {
        val home = File(tmp, n)
        val packs = File(home, ".local/share/still/packs")
        val mine = File(packs, "apps/still-music.json"); val state = File(packs, "state.json")
        val node: Process; val url: String; val socket: String
        init {
            mine.parentFile!!.mkdirs(); File(packs, "files").mkdirs()
            write(mine, linkedMapOf("v" to 1.0, "list" to mapOf("follow" to true), "user" to linkedMapOf("settings" to emptyMap<String, Any?>(), "layout" to emptyMap<String, Any?>(), "made" to "$n-mark", "contract" to contract)))
            write(state, linkedMapOf("v" to 1.0, "shared" to mapOf("order" to listOf("app.still.base"), "packs" to emptyMap<String, Any?>()), "installed" to emptyMap<String, Any?>(), "removed" to emptyList<Any?>()))
            val pb = ProcessBuilder("node", service.absolutePath, "run", "--test-loopback", "--name", n)
            pb.environment().apply { put("HOME", home.path); put("XDG_RUNTIME_DIR", File(tmp, "$n-run").path); put("XDG_CONFIG_HOME", File(tmp, "$n-c").path); remove("XDG_DATA_HOME"); put("TMPDIR", "/tmp"); put("NODE_TEST_CONTEXT", "child-v8") }
            pb.redirectError(File(tmp, "$n.log")); node = pb.start()
            val hello = Json.parse(node.inputStream.bufferedReader().readLine() ?: error(File(tmp, "$n.log").readText())).m()
            url = hello["url"] as String; socket = hello["socket"] as String
        }
        private fun write(f: File, v: Any?) { val t = File(f.parentFile, ".t"); t.writeText(Json.stringify(v)); t.renameTo(f) }
        private fun read(f: File) = Json.parse(f.readText()).copy()
        /** As an app writes: under the folder's lock. */
        private fun <T> locked(fn: () -> T): T {
            val lock = File(packs, ".lock")
            while (!lock.createNewFile()) Thread.sleep(3)
            try { return fn() } finally { lock.delete() }
        }
        override fun settings() = read(mine)["user"].m()["settings"].m()
        override fun set(k: String, v: String?) = locked {
            val f = read(mine); val u = f["user"].copy(); val s = u["settings"].copy()
            if (v == null) s.remove(k) else s[k] = v
            u["settings"] = s; f["user"] = u; write(mine, f)
        }
        override fun packs() = read(state)
        override fun add(id: String, n: Int) = locked {
            val files = pack(id, n); val fp = PackZip.fingerprint(files)
            File(packs, "files/$fp.stillpack").writeBytes(PackZip.write(files))
            val s = read(state); val sh = s["shared"].copy()
            s["installed"] = s["installed"].copy().also { it[id] = linkedMapOf("fingerprint" to fp, "source" to "file", "added" to 1.0) }
            if (id !in sh["packs"].m()) {
                sh["packs"] = sh["packs"].copy().also { it[id] = linkedMapOf("on" to true, "parts" to emptyMap<String, Any?>(), "options" to emptyMap<String, Any?>()) }
                sh["order"] = listOf(id) + sh["order"] as List<*>
            }
            s["shared"] = sh; write(state, s)
        }
        override fun remove(id: String) = locked {
            val s = read(state); val sh = s["shared"].copy()
            s["installed"] = s["installed"].copy().also { it.remove(id) }
            sh["packs"] = sh["packs"].copy().also { it.remove(id) }; sh["order"] = (sh["order"] as List<*>) - id
            s["shared"] = sh; write(state, s)
        }
        override suspend fun sync() { call("sync.now") }
        fun call(name: String, args: Map<String, Any?> = emptyMap()): Map<String, Any?> = SocketChannel.open(UnixDomainSocketAddress.of(socket)).use { ch ->
            ch.write(ByteBuffer.wrap((Json.stringify(linkedMapOf("id" to 1.0, "call" to name, "args" to args)) + "\n").toByteArray()))
            val out = java.io.ByteArrayOutputStream(); val buf = ByteBuffer.allocate(65536)
            while (!out.toString().contains('\n')) { buf.clear(); if (ch.read(buf) < 0) break; out.write(buf.array(), 0, buf.position()) }
            Json.parse(out.toString().substringBefore('\n')).m()["result"].m()
        }
        fun phase() = (call("status")["connect"] as? Map<*, *>)?.get("phase")
    }

    private inner class Phone(n: String) : Device {
        val dir = File(tmp, n)
        @Volatile var off = 0L
        @Volatile var shaky = false
        private val real = UrlTransport()
        private val net = SyncTransport { url, headers, body ->
            val odds = if (!shaky || url.contains("/pair/")) 0 else if (url.contains("/file/")) 3 else 12
            if (odds > 0 && r.nextInt(odds) == 0) throw java.io.IOException("not there")
            val a = real.send(url, headers, body)
            if (odds > 0 && r.nextInt(odds) == 0) throw java.io.IOException("the answer got lost")
            a
        }
        private fun open() = PhoneSync(PhoneSyncConfig(File(dir, "sync"), File(dir, "packs"), "still-music", dir.name, contract = contract), PlainBox, net, now = { System.currentTimeMillis() + off }, testHosts = setOf("127.0.0.1"))
        var sync = open()
        fun app() = StillPacks("still-music", contract = contract, store = FolderPackStore(File(dir, "packs")))
        override fun packs() = Json.parse(File(dir, "packs/state.json").readText()).m()
        override fun settings() = packs()["user"].m()["settings"].m()
        override fun set(k: String, v: String?) { app().setUserSetting(k, v) }
        override fun add(id: String, n: Int) { app().add(PackZip.write(pack(id, n)), "file").let { assertTrue("$id $n: ${it.reason}", it.ok) } }
        override fun remove(id: String) { assertTrue(app().remove(id)) }
        override suspend fun sync() { sync.syncNow() }
        fun restart() { sync.close(); sync = open() }
        /** Stopped in the middle of a sync. */
        suspend fun cut() { withTimeoutOrNull(1L + r.nextInt(30)) { sync.syncNow() }; restart() }
        suspend fun connect(pc: Pc) {
            pc.call("connect.start"); sync.connect(pc.url).join(); assertEquals("code", sync.status.value.connect?.phase)
            val j = sync.confirmConnect(); pc.call("connect.confirm"); j!!.join(); assertEquals("done", sync.status.value.connect?.phase); sync.cancelConnect()
        }
    }

    private class Write(val id: String, val k: String, val over: String?, val gone: Boolean)

    private suspend fun run(seed: Int) {
        r = Random(seed)
        tmp = Files.createTempDirectory(Path.of("/tmp"), "still-mixed").toFile()
        val pcs = ArrayList<Pc>(); val phones = ArrayList<Phone>()
        try {
            pcs += Pc("a"); pcs += Pc("b"); phones += Phone("p"); phones += Phone("q")
            pcs[0].call("connect.start"); pcs[1].call("connect.ask", mapOf("url" to pcs[0].url))
            while (pcs[1].phase() != "code" || pcs[0].phase() != "code") delay(20)
            pcs[0].call("connect.confirm"); pcs[1].call("connect.confirm"); while (pcs[1].phase() != "done") delay(20)
            for (p in phones) p.app().setUserSetting("k0", null)
            val leaves = seed % 5 == 0
            phones[0].connect(pcs[0]); phones[1].connect(pcs[1]); if (leaves || r.nextBoolean()) phones[1].connect(pcs[0])
            var all: List<Device> = pcs + phones
            val writes = ArrayList<Write>(); val goneAt = HashMap<String, String>()
            var n = 0
            fun write() {
                val k = "k${r.nextInt(5)}"; val i = r.nextInt(all.size); val was = all[i].settings()[k] as String?
                val gone = was != null && r.nextInt(5) == 0; val id = "w${n++}"
                writes += Write(id, k, was ?: goneAt["$i$k"], gone)
                if (gone) goneAt["$i$k"] = id else goneAt.remove("$i$k")
                all[i].set(k, if (gone) null else id)
            }
            // Each pack comes from one device; the first one always stays, and no more than two go, so none waits for an answer.
            val removed = HashSet<String>(); val added = LinkedHashSet<String>(); val updated = HashSet<String>()
            fun packs() {
                val d = all[r.nextInt(all.size)]; val here = d.packs()["installed"].m().keys - builtIn
                when (r.nextInt(3)) {
                    0 -> if (added.size < 5) "pack${added.size}".let { d.add(it, 0); added += it }
                    1 -> (here - "pack0" - removed).firstOrNull()?.let { if (removed.size < 2 && here.size > 2) { d.remove(it); removed += it } }
                    else -> here.toList().randomOrNull(r)?.let { d.add(it, 1 + n++); updated += it }
                }
            }
            for (step in 0 until 40) {
                val p = phones[r.nextInt(2)]
                when (r.nextInt(14)) {
                    in 0..4 -> write()
                    5, 6 -> packs()
                    7, 8 -> p.sync()
                    9, 10 -> pcs[r.nextInt(2)].sync()
                    11 -> p.restart()
                    12 -> p.cut()
                    else -> if (p.off == 0L) p.off = -3 * 3600_000L else p.off = 0
                }
                p.shaky = r.nextBoolean()
                if (leaves && step == 25) {
                    phones[1].run { shaky = false; sync.disconnect(sync.status.value.devices.first { it.name == "b" }.id, 0) }
                    all = listOf<Device>(pcs[0]) + phones
                }
                delay(2)
            }
            for (p in phones) { p.off = 0; p.shaky = false }
            repeat(5) { for (d in all) d.sync() }
            if (System.getenv("STILL_SAY") != null) for ((i, d) in all.withIndex()) { println("$i ${d.packs()["installed"].m().keys} ${d.packs()["shared"].m()}"); println(if (d is Phone) d.sync.status.value else (d as Pc).call("status")) }
            val end = all.map { it.settings() }
            for (e in end) assertEquals("seed $seed: all the same", canonical(end[0]), canonical(e))
            fun view(d: Device) = d.packs().let { s ->
                val on = s["installed"].m()
                assertEquals("seed $seed: installed is listed", on.keys - builtIn, s["shared"].m()["packs"].m().keys - builtIn)
                linkedMapOf("installed" to on.keys.sorted().associateWith { on[it].m()["fingerprint"] }, "order" to (s["shared"].m()["order"] as List<*>).filter { it !in builtIn })
            }
            val views = all.map { canonical(view(it)) }
            for (v in views) assertEquals("seed $seed: the same packs", views[0], v)
            // What a Disconnected computer had told nobody is gone with it, so the model holds only without one.
            if (!leaves) {
                val over = writes.mapNotNull { it.over }.toSet()
                for (k in 0..4) {
                    val v = end[0]["k$k"] as String?
                    assertTrue("seed $seed: k$k $v is back", v !in over)
                    val last = writes.filter { it.k == "k$k" && it.id !in over }
                    if (v == null) assertTrue("seed $seed: k$k is gone, nobody removed it", last.isEmpty() || last.any { it.gone })
                }
                val here = all[0].packs()["installed"].m().keys - builtIn
                assertTrue("seed $seed: ${added - removed} stay, here $here", here.containsAll(added - removed))
                assertTrue("seed $seed: $removed go unless updated elsewhere, here $here", here.none { it in removed && it !in updated })
            }
        } finally {
            phones.forEach { it.sync.close() }
            pcs.forEach { it.node.destroy(); if (!it.node.waitFor(10, TimeUnit.SECONDS)) it.node.destroyForcibly() }
            tmp.deleteRecursively()
        }
    }

    @Test fun mixed() = runBlocking {
        assumeTrue("ui/sync/service.mjs is not beside this kit", service.isFile)
        assumeTrue("node is not on this computer", try { ProcessBuilder("node", "--version").start().waitFor() == 0 } catch (_: Exception) { false })
        val said = System.getenv("STILL_SEEDS")?.takeIf { it.isNotBlank() }
        val (from, to) = (said ?: "1-5").split('-').map { it.toInt() }
        val bad = ArrayList<String>()
        for (seed in from..to) {
            try { run(seed) } catch (e: Throwable) { bad += "seed $seed: ${e.message ?: e}" + e.stackTrace.firstOrNull { it.fileName == "MixedFuzzTest.kt" } }
            if (said != null) File(System.getProperty("java.io.tmpdir"), "still-mixed-$said.log").appendText("$seed ${if (bad.lastOrNull()?.startsWith("seed $seed:") == true) bad.last() else "ok"}\n")
        }
        assertEquals("", bad.joinToString("\n"))
    }
}

// The phone against the real thing: a computer's still-sync service (ui/sync/service.mjs) in
// its test mode on 127.0.0.1 with a temp HOME, driven over its unix socket as an app drives
// it, and the Kotlin PhoneSync asking it over HTTP. Connect with the code on both screens,
// a pack and its file reaching the phone (marked arrived, through the validator), changes
// both ways, then Disconnect: told with Home off, after a restart, once, and never leaving two
// entries for one phone. Skips when node or the service is not beside this kit.
package app.still.kit.sync

import app.still.kit.packs.FolderPackStore
import app.still.kit.packs.Json
import app.still.kit.packs.PackFiles
import app.still.kit.packs.PackZip
import app.still.kit.packs.StillPacks
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test
import java.io.File
import java.net.UnixDomainSocketAddress
import java.nio.ByteBuffer
import java.nio.channels.SocketChannel
import java.nio.file.Files
import java.nio.file.Path
import java.util.concurrent.TimeUnit

@Suppress("UNCHECKED_CAST")
private fun Any?.m() = this as Map<String, Any?>

class PhoneSyncServiceTest {
    private val service = listOfNotNull(System.getProperty("still.syncService"), "../ui/sync/service.mjs").map(::File).firstOrNull { it.isFile }
    private val packFixture = File(System.getProperty("still.fixtures") ?: "../ui/packs/fixtures", "faint")
    private lateinit var tmp: File
    private val computers = ArrayList<Computer>()
    private lateinit var one: Computer
    private val url get() = one.url

    private fun nodeThere() = try { ProcessBuilder("node", "--version").redirectErrorStream(true).start().run { waitFor(10, TimeUnit.SECONDS) && exitValue() == 0 } } catch (_: Exception) { false }

    @Before fun start() {
        assumeTrue("ui/sync/service.mjs is not beside this kit", service != null && packFixture.isDirectory)
        assumeTrue("node is not on this computer", nodeThere())
        // /tmp, never the AI Drive: the service's test mode takes temp folders only, and a unix socket wants a real file system.
        tmp = Files.createTempDirectory(Path.of("/tmp"), "still-phone-sync").toFile()
        // The computer's packs folder holds one pack, as an app added it.
        one = Computer("Space Station", "home", listOf(PackFiles().apply { packFixture.walkTopDown().filter { it.isFile && it.name != "expected.json" }.forEach { put(it.relativeTo(packFixture).invariantSeparatorsPath, it.readBytes()) } } to "org.example.faint"))
    }

    @After fun stop() {
        computers.forEach { it.stop() }
        if (::tmp.isInitialized) tmp.deleteRecursively()
    }

    /** A computer of its own: a temp HOME with these packs on, and the real service running in it. */
    private inner class Computer(name: String, folder: String, packsIn: List<Pair<PackFiles, String>> = emptyList()) {
        val home = File(tmp, folder)
        val url: String
        private val socket: String
        private val node: Process

        init {
            val packs = File(home, ".local/share/still/packs").apply { mkdirs() }
            File(packs, "files").mkdirs()
            val fps = packsIn.associate { (files, id) ->
                val norm = PackZip.normalise(files)
                id to PackZip.fingerprint(norm).also { File(packs, "files/$it.stillpack").writeBytes(PackZip.write(norm)) }
            }
            File(packs, "state.json").writeText(Json.stringify(linkedMapOf(
                "v" to 1.0,
                "shared" to linkedMapOf("order" to fps.keys + "app.still.base", "packs" to fps.mapValues { linkedMapOf("on" to true, "parts" to LinkedHashMap<String, Any?>(), "options" to LinkedHashMap<String, Any?>()) }),
                "installed" to fps.mapValues { linkedMapOf("fingerprint" to it.value, "source" to "file", "added" to 1.0) },
                "removed" to emptyList<Any?>(),
            )))
            val pb = ProcessBuilder("node", service!!.absolutePath, "run", "--test-loopback", "--name", name)
            pb.environment().apply {
                put("HOME", home.path); put("XDG_RUNTIME_DIR", File(tmp, "$folder-run").path); put("XDG_CONFIG_HOME", File(tmp, "$folder-config").path)
                remove("XDG_DATA_HOME"); put("TMPDIR", "/tmp"); put("NODE_TEST_CONTEXT", "child-v8")
            }
            val log = File(tmp, "$folder.log")
            pb.redirectError(log)
            node = pb.start()
            computers += this
            val hello = Json.parse(node.inputStream.bufferedReader().readLine() ?: error("the service did not start: " + log.readText())).m()
            url = hello["url"] as String
            socket = hello["socket"] as String
        }

        fun stop() { node.destroy(); node.waitFor(10, TimeUnit.SECONDS); if (node.isAlive) node.destroyForcibly() }

        fun devices() = (call("status")["devices"] as List<*>).map { it.m()["name"] }

        /** One call over the service's socket, as an app's host makes it. */
        fun call(name: String, args: Map<String, Any?> = emptyMap()): Map<String, Any?> {
            SocketChannel.open(UnixDomainSocketAddress.of(socket)).use { ch ->
                ch.write(ByteBuffer.wrap((Json.stringify(linkedMapOf("id" to 1.0, "call" to name, "args" to args)) + "\n").toByteArray()))
                val out = java.io.ByteArrayOutputStream()
                val buf = ByteBuffer.allocate(64 * 1024)
                while (!out.toString().contains('\n')) {
                    buf.clear()
                    if (ch.read(buf) < 0) break
                    out.write(buf.array(), 0, buf.position())
                }
                val a = Json.parse(out.toString().substringBefore('\n')).m()
                assertEquals("the service answered $name", true, a["ok"])
                return a["result"].m()
            }
        }
    }

    private fun call(name: String, args: Map<String, Any?> = emptyMap()) = one.call(name, args)

    /** The network, which a test can take away. */
    private class Net : SyncTransport {
        @Volatile var up = true
        /** Once, while the phone waits for the answer to its records. */
        @Volatile var during: (() -> Unit)? = null
        /** Once, what somebody at the other end says instead to a phone that asks to connect. */
        @Volatile var instead: ((asked: Map<String, Any?>) -> Map<String, Any?>)? = null
        private val real = UrlTransport()
        override fun send(url: String, headers: Map<String, String>, body: ByteArray?): HttpAnswer {
            if (!up) throw java.io.IOException("offline")
            if (url.endsWith("/pair/hello")) instead?.let { a -> instead = null; return HttpAnswer(403, Json.stringify(a(Json.parse(String(body!!)).m())).toByteArray()) }
            return real.send(url, headers, body).also { if (url.endsWith("/exchange")) during?.let { d -> during = null; d() } }
        }
    }

    private val loopback = setOf("127.0.0.1")
    private fun config(contract: Map<String, Any?>? = null) = File(tmp, "phone").let { PhoneSyncConfig(File(it, "sync"), File(it, "packs"), "still-music", "Still Music on Test", contract = contract) }
    private fun phone(net: SyncTransport = UrlTransport(), config: PhoneSyncConfig = config()) =
        PhoneSync(config, PlainBox, net, testHosts = loopback)
    private fun phoneJson(name: String) = Json.parse(File(tmp, "phone/$name").readText()).m()

    /** Connect as two people do it: both screens show the same code, both press Connect. */
    private suspend fun connect(sync: PhoneSync, c: Computer, fresh: Boolean = false) {
        c.call("connect.start", if (fresh) mapOf("fresh" to true) else emptyMap())
        sync.connect(c.url).join()
        assertEquals("code", sync.status.value.connect?.phase)
        assertEquals(c.call("status")["connect"].m()["code"], sync.status.value.connect?.code)
        val confirming = sync.confirmConnect()!!
        c.call("connect.confirm")
        confirming.join()
        assertEquals("done", sync.status.value.connect?.phase)
        sync.cancelConnect()
        c.call("connect.cancel")
    }

    /** Home off, no network, the app gone: the computer still hears the Disconnect, once it can be reached. */
    @Test fun disconnectReachesTheComputerLater() = runBlocking {
        withTimeout(120_000) {
            val net = Net()
            var sync = phone(net)
            connect(sync, one)
            assertEquals(listOf("Still Music on Test"), one.devices())
            sync.setHome(false)
            net.up = false
            sync.disconnect(sync.status.value.devices.single().id, 0)
            assertEquals(emptyList<SyncDevice>(), sync.status.value.devices)
            assertEquals("a quiet line", listOf("Space Station"), sync.status.value.disconnecting.map { it.second })
            assertTrue("the job has work", sync.status.value.job)
            sync.close()
            assertEquals("not told yet", listOf("Still Music on Test"), one.devices())
            net.up = true
            sync = phone(net)
            until("the computer was told, with Home off and after a restart") { one.devices().isEmpty() }
            until("nothing is left to do") { !sync.status.value.job && sync.status.value.disconnecting.isEmpty() }
            assertEquals(emptyMap<String, Any?>(), phoneJson("sync/leaving.json"))
            sync.close()
        }
    }

    /** A computer this phone Disconnected comes back with new keys, once the person there says so: one entry on each side, and the phone's other computer stays connected. */
    @Test fun aDisconnectedComputerComesBack() = runBlocking {
        withTimeout(180_000) {
            val two = Computer("Laptop", "home2")
            val net = Net()
            val sync = phone(net)
            connect(sync, one)
            connect(sync, two)
            val me = sync.status.value.device
            sync.setHome(false)
            net.up = false
            sync.disconnect(sync.status.value.devices.first { it.name == "Space Station" }.id, 0)
            net.up = true
            // It never heard of it: the phone tells it now, and which side has to go first.
            one.call("connect.start")
            sync.connect(one.url).join()
            assertEquals("they-disconnected", sync.status.value.connect?.reason)
            assertEquals("disconnected", one.call("status")["connect"].m()["reason"])
            sync.cancelConnect()
            val before = one.call("status")["device"]
            connect(sync, one, fresh = true)
            assertTrue("new keys", before != one.call("status")["device"])
            assertEquals("the same phone", me, sync.status.value.device)
            assertEquals("no other device was dropped", listOf("Laptop", "Space Station"), sync.status.value.devices.map { it.name }.sorted())
            delay(2500) // the waits a queued Disconnect would have had
            assertEquals(listOf("Still Music on Test"), one.devices())
            assertEquals(listOf("Still Music on Test"), two.devices())
            assertTrue(sync.syncNow())
            assertTrue("both answer", sync.status.value.devices.all { it.error == null && it.lastSync != null })
            // The Laptop took the Disconnect; it does not come back to end the new connection.
            sync.syncNow()
            assertEquals(2, sync.status.value.devices.size)
            assertEquals("nothing is told any more", emptyMap<String, Any?>(), phoneJson("sync/leaving.json"))
            assertEquals(listOf("Still Music on Test"), one.devices())
            sync.close()
        }
    }

    /** Disconnected on a computer: new keys, the other computers named, and none of them ends with two entries. */
    @Test fun newKeysNameTheOthers() = runBlocking {
        withTimeout(180_000) {
            val two = Computer("Laptop", "home2")
            val sync = phone()
            connect(sync, one)
            connect(sync, two)
            val me = sync.status.value.device
            one.call("disconnect", linkedMapOf("id" to me))
            one.call("connect.start")
            sync.connect(one.url).join()
            assertEquals("disconnected", sync.status.value.connect?.reason)
            assertEquals("said before anything is dropped", listOf("Laptop"), sync.status.value.connect?.others)
            assertEquals(2, sync.status.value.devices.size)
            assertTrue("and in Devices", sync.status.value.disconnected)
            // Another computer instead: it needs the new keys too, so the same is said first, and nothing is dropped yet.
            sync.cancelConnect()
            two.call("connect.start")
            sync.connect(two.url).join()
            assertEquals("disconnected", sync.status.value.connect?.reason)
            assertEquals(listOf("Space Station"), sync.status.value.connect?.others)
            sync.cancelConnect(); two.call("connect.cancel")
            assertEquals(me, sync.status.value.device)
            assertEquals(2, sync.status.value.devices.size)
            one.call("connect.start")
            sync.connect(one.url).join()
            assertEquals("disconnected", sync.status.value.connect?.reason)
            connect(sync, one) // Try again
            assertTrue(sync.status.value.device != me)
            assertEquals(listOf("Space Station"), sync.status.value.devices.map { it.name })
            assertEquals(listOf("Laptop"), sync.status.value.again)
            until("the Laptop is told by the old keys, before anyone connects it again") { two.devices().isEmpty() }
            connect(sync, two)
            assertEquals(emptyList<String>(), sync.status.value.again)
            assertEquals("one entry for this phone", listOf("Still Music on Test"), two.devices())
            assertEquals(listOf("Still Music on Test"), one.devices())
            until("the old keys go with their last use") { !File(tmp, "phone/sync/former.sealed").exists() }
            sync.close()
        }
    }

    /**
     * A phone runs no module, so nothing about them turns a pack off here: one added on this phone, one that arrived,
     * one that arrived and changed its colours, and one whose code changed are on after every sync, in the lists and in
     * the engine, with their look. Also when the periodic job starts the process.
     */
    @Test fun modulesTurnNoPackOff() = runBlocking {
        withTimeout(180_000) {
            fun pack(id: String, accent: String, code: String) = PackFiles().apply {
                put("still-pack.json", """{"format":1,"id":"$id","name":"${id.replaceFirstChar { it.uppercase() }}","version":"1.0.0","author":"Example","look":[{"colors":{"dark":{"still-accent":"$accent"}}}],"modules":[{"slot":"still.tabs","contract":1,"web":"modules/tabs.mjs"}]}""".toByteArray())
                put("modules/tabs.mjs", "still.mount(() => {}); // $code\n".toByteArray())
            }
            val c = Computer("Ares", "home3", listOf(pack("gear", "#b9a7ff", "one") to "gear"))
            val a = File(tmp, "phone"); val b = File(tmp, "phone2")
            fun sync(dir: File) = PhoneSync(PhoneSyncConfig(File(dir, "sync"), File(dir, "packs"), "still-music", "Still Music on ${dir.name}"), PlainBox, testHosts = loopback)
            fun engine(dir: File) = StillPacks("still-music", store = FolderPackStore(File(dir, "packs")))
            fun check(what: String, dir: File, id: String, accent: String) {
                val e = engine(dir)
                assertEquals("$what: the list", true, Json.parse(File(dir, "packs/state.json").readText()).m()["shared"].m()["packs"].m()[id]?.m()?.get("on"))
                assertEquals("$what: the engine", true, e.row(id)?.on)
                e.move(id, 0)
                assertEquals("$what: its look", accent, e.resolved.look.colors.getValue("dark").getValue("still-accent").value)
            }
            val sa = sync(a); val sb = sync(b)
            connect(sa, c); connect(sb, c)
            assertTrue(engine(a).add(PackZip.write(pack("reel", "#9ccf8f", "mine")), "file").ok)
            repeat(2) { sa.syncNow() }
            check("added here", a, "reel", "#9ccf8f")
            check("arrived", a, "gear", "#b9a7ff")
            sb.syncNow()
            check("arrived from the other phone", b, "reel", "#9ccf8f")
            for ((what, accent, code) in listOf(Triple("other colours", "#f0a35e", "one"), Triple("other code", "#f0a35e", "two"))) {
                assertTrue(engine(b).add(PackZip.write(pack("gear", accent, code)), "file").ok)
                sb.syncNow()
                check("$what, where they were made", b, "gear", accent)
                val was = engine(a).row("gear")!!.fingerprint
                for (i in 1..40) if (engine(a).row("gear")!!.fingerprint == was) { sa.syncNow(); delay(100) }
                assertTrue("$what: the new files came", engine(a).row("gear")!!.fingerprint != was)
                check("$what, arrived", a, "gear", accent)
            }
            sa.close(); sb.close()
            val job = PhoneSyncHolder { cfg -> PhoneSync(cfg, PlainBox, testHosts = loopback) }.let { h -> h.app(config(), "Still Music")!!.close(); PhoneSyncHolder { cfg -> PhoneSync(cfg, PlainBox, testHosts = loopback) } }
                .job(config().dir, config().packs) { "$it on Test" }!!
            job.runJob()
            check("after the job", a, "gear", "#f0a35e")
            check("after the job", a, "reel", "#9ccf8f")
            job.close()
        }
    }

    /** The contract says which settings stay here: nobody passed a list, and the volume never leaves. */
    @Test fun localSettingsComeFromTheContract() = runBlocking {
        withTimeout(120_000) {
            fun settings(vararg p: Pair<String, Any?>) = File(tmp, "phone/packs").apply { mkdirs() }.resolve("state.json").writeText(Json.stringify(linkedMapOf("v" to 1.0, "user" to linkedMapOf("settings" to linkedMapOf(*p), "layout" to LinkedHashMap<String, Any?>()))))
            fun sent() = (phoneJson("sync/store.json")["records"].m()["settings|still-music"]?.m()?.get("fields")?.m()?.keys.orEmpty()).sorted()
            settings("volume" to 0.4, "density" to "roomy", "unknown" to 1.0)
            val none = phone()
            connect(none, one)
            assertEquals("no contract: none sync", emptyList<String>(), sent())
            none.close()
            val contract = Json.parse("""{"settings":[{"key":"volume","type":"number","local":true},{"key":"density","type":"text"}]}""").m()
            val sync = phone(config = config(contract))
            sync.syncNow()
            assertEquals(listOf("density"), sent())
            assertEquals("and stay as they are here", 0.4, phoneJson("packs/state.json")["user"].m()["settings"].m()["volume"])
            sync.close()
        }
    }

    /** The person adds a pack and flips a switch while the phone waits for the network: both stay, and reach the computer. */
    @Test fun whatTheAppDoesMeanwhileStays() = runBlocking {
        withTimeout(120_000) {
            val net = Net()
            val sync = phone(net)
            connect(sync, one)
            val engine = StillPacks("still-music", store = FolderPackStore(File(tmp, "phone/packs")))
            val moss = PackZip.write(PackFiles().apply { put("still-pack.json", """{"format":1,"id":"moss","name":"Moss","version":"1.0.0","author":"Example","look":[{"colors":{"dark":{"still-accent":"#9ccf8f"}}}]}""".toByteArray()) })
            net.during = { assertTrue(engine.add(moss, "file").ok); engine.setOn("org.example.faint", false) }
            sync.syncNow()
            val here = phoneJson("packs/state.json")
            assertTrue("the pack is still here", here["installed"].m().containsKey("moss"))
            assertEquals("not in Undo", emptyList<Any?>(), here["removed"])
            assertEquals(false, here["shared"].m()["packs"].m()["org.example.faint"].m()["on"])
            sync.syncNow()
            until("the computer has both") { computerState().let { c -> c["installed"].m().containsKey("moss") && c["shared"].m()["packs"].m()["org.example.faint"].m()["on"] == false } }
            sync.close()
        }
    }

    /** The person's own value for a packable setting: to the other phone and back through the computer, which never takes it away. */
    @Test fun aSettingGoesBothWays() = runBlocking {
        withTimeout(120_000) {
            val contract = Json.parse("""{"settings":[{"key":"rows.live","type":"switch"}]}""").m()
            val a = File(tmp, "phone"); val b = File(tmp, "phone2")
            fun sync(dir: File) = PhoneSync(PhoneSyncConfig(File(dir, "sync"), File(dir, "packs"), "still-music", "Still Music on ${dir.name}", contract = contract), PlainBox, testHosts = loopback)
            fun engine(dir: File) = StillPacks("still-music", store = FolderPackStore(File(dir, "packs")))
            fun value(dir: File) = Json.parse(File(dir, "packs/state.json").readText()).m()["user"]?.m()?.get("settings")?.m()?.get("rows.live")
            val sa = sync(a); val sb = sync(b)
            connect(sa, one); connect(sb, one)
            engine(a).setUserSetting("rows.live", false)
            sa.syncNow()
            // The computer reads its own folder again, and an app there writes it: neither is a removal.
            repeat(2) { call("sync.now"); delay(200) }
            File(one.home, ".local/share/still/packs/state.json").let { f -> f.writeText(Json.stringify(LinkedHashMap(computerState()).also { it["touched"] = 1.0 })) }
            sa.syncNow()
            assertEquals("it stays on the phone that set it", false, value(a))
            sb.syncNow()
            assertEquals("and reaches the other", false, value(b))
            engine(b).setUserSetting("rows.live", true)
            sb.syncNow(); sa.syncNow()
            assertEquals("and back", true, value(a))
            sa.close(); sb.close()
        }
    }

    private val music = Json.parse("""{"layouts":[{"name":"still","forms":["desktop","phone"]},{"name":"base","forms":["desktop"]},
        {"name":"base","forms":["phone"],"options":[{"key":"tabs.position","type":"choice","choices":["top","bottom"],"default":"bottom"}]}],
        "settings":[{"key":"crossfade","type":"number","min":0,"max":12,"default":3},{"key":"rows.live","type":"switch","default":true},{"key":"volume","type":"number","min":0,"max":1,"default":1,"local":true}],
        "actions":[{"name":"like"},{"name":"queue"}],"gestures":[{"trigger":"row.swipeLeft","default":"queue"}]}""").m()

    /** Still Music on the computer, as its app keeps it in the shared folder: apps/still-music.json, with its contract. */
    private fun desktopFile(c: Computer = one) = File(c.home, ".local/share/still/packs/apps/still-music.json")
    private fun desktop(c: Computer = one) = Json.parse(desktopFile(c).readText()).m()["user"].m()
    private fun desktopSets(what: String, values: Map<String, Any?>, c: Computer = one) {
        val file = desktopFile(c)
        val now = if (file.isFile) LinkedHashMap(Json.parse(file.readText()).m()) else linkedMapOf<String, Any?>("v" to 1.0, "list" to linkedMapOf("follow" to true), "user" to linkedMapOf("settings" to emptyMap<String, Any?>(), "layout" to emptyMap<String, Any?>(), "contract" to app.still.kit.packs.Own.declared(music)))
        now["user"] = LinkedHashMap(now["user"].m()).also { u -> u[what] = LinkedHashMap((u[what] as? Map<String, Any?>).orEmpty()).also { m -> for ((k, v) in values) if (v == null) m.remove(k) else m[k] = v } }
        file.parentFile!!.mkdirs()
        File(file.path + ".tmp").let { it.writeText(Json.stringify(now)); it.renameTo(file) }
    }

    /** Still Music on the computer and on the phone: settings, layouts, gestures, its own pack list; both ways, apart, and while both write. */
    @Test fun yourOwnBetweenComputerAndPhone() = runBlocking {
        withTimeout(120_000) {
            val net = Net()
            val sync = phone(net, config(music))
            val app = StillPacks("still-music", form = "phone", contract = music, store = FolderPackStore(File(tmp, "phone/packs")))
            sync.onPacks = { app.reload() }
            desktopSets("settings", mapOf("crossfade" to 7.0, "volume" to 0.2))
            desktopSets("layout", mapOf("desktop" to mapOf("layout" to "base", "options" to emptyMap<String, Any?>())))
            desktopSets("gestures", mapOf("row.swipeLeft" to "like"))
            connect(sync, one)
            assertEquals("the open app shows it", 7.0, app.setting("crossfade"))
            assertEquals("like", app.gesture("row.swipeLeft"))
            assertEquals("a desktop's layout is not the phone's", "still", app.layout().name)
            assertEquals("local", 1.0, app.setting("volume"))

            // Back: the phone's layout and a setting; its volume stays.
            app.setUserLayout("base"); assertEquals(null, app.setLayoutOption("tabs.position", "top"))
            app.setUserSetting("rows.live", false); app.setUserSetting("volume", 0.9)
            app.follow = false
            sync.syncNow()
            assertEquals(false, desktop()["settings"].m()["rows.live"])
            assertEquals("local", 0.2, desktop()["settings"].m()["volume"])
            assertEquals("base", desktop()["layout"].m()["phone"].m()["layout"])
            assertEquals("base", desktop()["layout"].m()["desktop"].m()["layout"])
            assertEquals("top", desktop()["arrange"].m()["phone"].m()["tabs.position"])
            assertEquals("its own pack list", false, Json.parse(desktopFile().readText()).m()["list"].m()["follow"])

            // Apart: each changes one thing of its own, and both the same one, the computer last.
            net.up = false
            app.setUserSetting("crossfade", 1.0); app.setUserSetting("rows.live", null)
            sync.syncNow()
            delay(50)
            desktopSets("settings", mapOf("crossfade" to 11.0)); desktopSets("gestures", mapOf("row.swipeLeft" to null))
            call("sync.now")
            until("the computer saw its app's change") { File(one.home, ".local/share/still/sync/store.json").isFile }
            net.up = true
            sync.syncNow()
            assertEquals("the newest", 11.0, app.setting("crossfade"))
            assertEquals("queue", app.gesture("row.swipeLeft"))
            assertEquals("taken back on the phone", false, desktop()["settings"].m().containsKey("rows.live"))

            // The person changes something while the phone waits for the answer.
            desktopSets("settings", mapOf("rows.live" to false))
            net.during = { app.setUserSetting("crossfade", 2.0) }
            sync.syncNow(); sync.syncNow()
            assertEquals(2.0, app.setting("crossfade"))
            assertEquals(false, app.setting("rows.live"))
            assertEquals(2.0, desktop()["settings"].m()["crossfade"])
            for (f in listOf(File(one.home, ".local/share/still/sync/store.json"), File(tmp, "phone/sync/store.json"))) assertFalse("the volume is in no record", f.readText().contains("volume"))
            sync.close()
        }
    }

    /** A phone gone bad, through a computer that only passes it on: another contract, another app, more than the app takes. */
    @Test fun nothingOutsideTheContractComesIn() = runBlocking {
        withTimeout(120_000) {
            fun at(name: String, app: String, contract: Map<String, Any?>) = File(tmp, name).let { PhoneSync(PhoneSyncConfig(File(it, "sync"), File(it, "packs"), app, "$app on $name", contract = contract), PlainBox, testHosts = loopback) }
            fun put(name: String, user: Map<String, Any?>) = File(tmp, "$name/packs").apply { mkdirs() }.resolve("state.json").writeText(Json.stringify(linkedMapOf("v" to 1.0, "user" to user)))
            val loose = Json.parse("""{"layouts":[{"name":"evil","forms":["phone"]}],"settings":[{"key":"volume","type":"number"},{"key":"crossfade","type":"text"},{"key":"rows.live","type":"text"},{"key":"secret","type":"text"}],"actions":[{"name":"wipe"}],"gestures":[{"trigger":"row.swipeLeft"}]}""").m()
            put("evil", mapOf("settings" to mapOf("volume" to 1.0, "crossfade" to "400", "rows.live" to "x".repeat(200), "secret" to "x"), "layout" to mapOf("phone" to mapOf("layout" to "evil")), "gestures" to mapOf("row.swipeLeft" to "wipe")))
            put("other", mapOf("settings" to mapOf("crossfade" to 12.0)))
            val evil = at("evil", "still-music", loose); val other = at("other", "still-maps", music)
            connect(evil, one); connect(other, one)
            val mine = mapOf("settings" to mapOf("volume" to 0.4, "crossfade" to 5.0), "layout" to emptyMap<String, Any?>())
            put("phone", mine)
            val sync = phone(config = config(music))
            connect(sync, one)
            sync.syncNow()
            val fields = phoneJson("sync/store.json")["records"].m()["settings|still-music"].m()["fields"].m()
            assertEquals("it was heard", "400", fields["crossfade"].m()["v"])
            val user = phoneJson("packs/state.json")["user"].m()
            assertEquals("and nothing of it taken in", mine["settings"], user["settings"])
            assertEquals(mine["layout"], user["layout"])
            assertFalse(user["gestures"]?.m()?.containsKey("row.swipeLeft") == true)
            assertFalse("no file for an app the computer does not have", desktopFile().exists())
            evil.close(); other.close(); sync.close()
        }
    }

    /** Two months away: what was removed meanwhile does not come back, here or there. */
    @Test fun aLongTimeAway() = runBlocking {
        withTimeout(120_000) {
            val first = phone()
            connect(first, one)
            first.syncNow()
            first.close()
            assertTrue(phoneJson("packs/state.json")["installed"].m().containsKey("org.example.faint"))
            val c = LinkedHashMap(computerState())
            c["installed"] = LinkedHashMap<String, Any?>()
            c["shared"] = linkedMapOf("order" to listOf("app.still.base"), "packs" to c["shared"].m()["packs"].m().filterKeys { it != "org.example.faint" })
            File(one.home, ".local/share/still/packs/state.json").writeText(Json.stringify(c))
            call("sync.now"); delay(300)
            val store = LinkedHashMap(phoneJson("sync/store.json"))
            store["lastSync"] = (store["lastSync"] as Number).toDouble() - 61 * 86_400_000.0
            File(tmp, "phone/sync/store.json").writeText(Json.stringify(store))
            val back = phone()
            back.syncNow(); back.syncNow()
            assertFalse(phoneJson("packs/state.json")["installed"].m().containsKey("org.example.faint"))
            assertFalse(computerState()["installed"].m().containsKey("org.example.faint"))
            back.close()
        }
    }

    /** Pack files from other devices take only so much room: past it they wait. */
    @Test fun packFilesTakeOnlySoMuchRoom() = runBlocking {
        withTimeout(120_000) {
            fun pack(id: String) = PackFiles().apply { put("still-pack.json", """{"format":1,"id":"$id","name":"$id","version":"1.0.0","author":"Example","look":[{"colors":{"dark":{"still-accent":"#9ccf8f"}}}]}""".toByteArray()) }
            val c = Computer("Ares", "home3", listOf(pack("ink") to "ink", pack("moss") to "moss"))
            val sync = PhoneSync(config(), PlainBox, testHosts = loopback, maxFiles = 1)
            connect(sync, c)
            sync.syncNow()
            assertEquals(1, File(tmp, "phone/packs/files").list()!!.size)
            assertEquals(null, sync.status.value.devices.single().error)
            sync.close()
        }
    }

    /** A pack check that names a file by anything but a fingerprint keeps nothing: no path can come out of it. */
    @Test fun aFingerprintIsNeverAPath() = runBlocking {
        withTimeout(120_000) {
            File(tmp, "phone/packs/files").mkdirs()
            val sync = PhoneSync(config(), PlainBox, testHosts = loopback, checkPack = { PackCheck("org.example.faint", "../../escaped", false, "Faint") })
            connect(sync, one)
            assertFalse(tmp.walkTopDown().any { it.name.startsWith("escaped") })
            sync.close()
        }
    }

    private suspend fun until(what: String, ok: () -> Boolean) {
        repeat(200) { if (ok()) return; delay(50) }
        error("never: $what")
    }

    private fun computerState() = Json.parse(File(tmp, "home/.local/share/still/packs/state.json").readText()).m()

    @Test fun connectSyncAndDisconnect() = runBlocking {
        withTimeout(120_000) {
            val phoneDir = File(tmp, "phone")
            val phonePacks = File(phoneDir, "packs")
            val sync = PhoneSync(PhoneSyncConfig(File(phoneDir, "sync"), phonePacks, "still-music", "Still Music on Test"), PlainBox, testHosts = loopback)
            try {
                // Connect: the computer shows Connect a device, the phone asks it by address.
                assertEquals("open", call("connect.start")["connect"].m()["phase"])
                sync.connect(url).join()
                val asked = sync.status.value.connect!!
                assertEquals("code", asked.phase)
                assertEquals("Space Station", asked.name)
                assertEquals("the address it was reached at, beside its own name", "127.0.0.1", asked.host)
                val there = call("status")["connect"].m()
                assertEquals("code", there["phase"])
                assertEquals("both screens show the same six digits", there["code"], asked.code)
                assertTrue(Regex("^\\d{3} \\d{3}$").matches(asked.code!!))
                // Both press Connect; the phone waits for the computer.
                val confirming = sync.confirmConnect()!!
                call("connect.confirm")
                confirming.join()
                assertEquals("done", sync.status.value.connect?.phase)
                assertEquals(listOf("Space Station"), sync.status.value.devices.map { it.name })
                assertTrue("Home goes on with the first device", sync.status.value.home)
                val devices = call("status")["devices"] as List<*>
                assertEquals(listOf("Still Music on Test"), devices.map { it.m()["name"] })
                assertEquals("phone", devices[0].m()["kind"])

                // The first sync brought the pack and its file: through the validator, marked arrived.
                val state = Json.parse(File(phonePacks, "state.json").readText()).m()
                val faint = state["installed"].m()["org.example.faint"].m()
                assertEquals(true, faint["arrived"])
                assertTrue(File(phonePacks, "files/${faint["fingerprint"]}.stillpack").isFile)
                assertEquals(true, state["shared"].m()["packs"].m()["org.example.faint"].m()["on"])
                val engine = StillPacks("still-music", store = FolderPackStore(phonePacks))
                assertTrue("the app's engine reads it", engine.list().any { it.id == "org.example.faint" })

                // A change on the phone reaches the computer's packs folder.
                engine.setOn("org.example.faint", false)
                sync.syncNow()
                until("the computer has the phone's off") { computerState()["shared"].m()["packs"].m()["org.example.faint"].m()["on"] == false }

                // A change an app made on the computer reaches the phone.
                val cs = LinkedHashMap(computerState())
                val shared = LinkedHashMap(cs["shared"].m())
                val packs = LinkedHashMap(shared["packs"].m())
                packs["org.example.faint"] = LinkedHashMap(packs["org.example.faint"].m()).also { it["on"] = true }
                shared["packs"] = packs; cs["shared"] = shared
                File(tmp, "home/.local/share/still/packs/state.json").writeText(Json.stringify(cs))
                sync.syncNow()
                val back = Json.parse(File(phonePacks, "state.json").readText()).m()
                assertEquals(true, back["shared"].m()["packs"].m()["org.example.faint"].m()["on"])
                engine.reload()
                assertTrue(engine.list().first { it.id == "org.example.faint" }.on)
                assertTrue(sync.status.value.devices.single().lastSync != null)

                // Disconnect from the phone: the computer forgets it, the phone keeps a signed revocation.
                sync.disconnect(sync.status.value.devices.single().id, 0)
                until("the computer forgot the phone") { (call("status")["devices"] as List<*>).isEmpty() }
                assertEquals(emptyList<SyncDevice>(), sync.status.value.devices)
                assertTrue(!sync.status.value.home)
            } finally {
                sync.close()
            }
        }
    }

    /** Two computers connected, as their pages do it. */
    private suspend fun pcs(a: Computer, b: Computer) {
        fun phase(c: Computer) = (c.call("status")["connect"] as? Map<*, *>)?.get("phase")
        a.call("connect.start"); b.call("connect.ask", mapOf("url" to a.url))
        withTimeout(10_000) { while (phase(a) != "code" || phase(b) != "code") kotlinx.coroutines.delay(20) }
        a.call("connect.confirm"); b.call("connect.confirm")
        withTimeout(10_000) { while (phase(b) != "done") kotlinx.coroutines.delay(20) }
    }

    /** The phone Disconnects a lost laptop, and is itself Disconnected before anybody heard of it: the laptop is out all the same once the phone is back. */
    @Test fun aLostLaptopStaysOut() = runBlocking {
        val lap = Computer("Lost Laptop", "lap")
        val net = Net(); val sync = phone(net)
        pcs(one, lap); connect(sync, one); connect(sync, lap)
        repeat(2) { sync.syncNow() }
        val me = sync.status.value.device
        net.up = false
        sync.disconnect(sync.status.value.devices.first { it.name == "Lost Laptop" }.id, 0)
        net.up = true
        call("disconnect", mapOf("id" to me))
        call("connect.start"); sync.connect(one.url).join()
        assertEquals("disconnected", sync.status.value.connect?.reason)
        connect(sync, one)
        sync.syncNow()
        assertEquals(listOf("Still Music on Test"), one.devices())
        lap.call("sync.now")
        assertEquals("and it knows", true, lap.call("status")["disconnected"])
        sync.close()
    }

    /** Phone and laptop Disconnect each other apart; the home hears the laptop first. The page's way back works. */
    @Test fun crossedDisconnectsComeBack() = runBlocking {
        val lap = Computer("Laptop", "lap")
        val net = Net(); val sync = phone(net)
        pcs(one, lap); connect(sync, one); connect(sync, lap)
        repeat(2) { sync.syncNow(); lap.call("sync.now"); one.call("sync.now") }
        val me = sync.status.value.device
        net.up = false
        sync.disconnect(sync.status.value.devices.first { it.name == "Laptop" }.id, 0)
        lap.call("disconnect", mapOf("id" to me)); lap.call("sync.now"); one.call("sync.now")
        net.up = true
        sync.syncNow()
        assertTrue("the home says it", sync.status.value.disconnected)
        call("connect.start"); sync.connect(one.url).join()
        assertEquals("disconnected", sync.status.value.connect?.reason)
        connect(sync, one)
        sync.syncNow()
        // Now the laptop is out: its page says so, and Try again brings it back to both.
        lap.call("sync.now")
        assertEquals(true, lap.call("status")["disconnected"])
        lap.call("connect.start", mapOf("fresh" to true)); lap.call("connect.cancel")
        pcs(one, lap); connect(sync, lap)
        sync.syncNow()
        assertEquals(setOf("Laptop", "Space Station"), sync.status.value.devices.filter { it.error == null }.map { it.name }.toSet())
        sync.close()
    }

    /**
     * The laptop was Disconnected here before this phone got its keys: it never met them, so its word
     * about them is nobody's, and it cannot make the phone ask for new ones again and again.
     */
    @Test fun oneDisconnectedUnderEarlierKeysHasNoWord() = runBlocking {
        val lap = Computer("Lost Laptop", "lap")
        val net = Net(); val sync = phone(net)
        pcs(one, lap); connect(sync, one); connect(sync, lap)
        repeat(2) { sync.syncNow() }
        val keys = Json.parse(File(lap.home, ".local/share/still/sync/device.json").readText()).m().let { d ->
            val pkcs8 = java.util.HexFormat.of().parseHex("302e020100300506032b657004220420") + SyncKeys.unb64(d["sSecret"] as String)!!
            DeviceKeys.of(mapOf("x" to d["x"], "s" to d["s"], "xSecret" to d["xSecret"], "sKey" to SyncKeys.b64(pkcs8)))!!
        }
        /** The laptop's own signed word about whoever asks: what the phone says then. */
        suspend fun strike(): String? {
            net.instead = { asked ->
                val path = key("device", asked["id"] as String)
                val f = Field(linkedMapOf("name" to "Phone"), Stamp.format(System.currentTimeMillis(), 0, keys.id))
                val word = f.copy(sig = SyncKeys.b64(keys.sign(fieldMessage(REVOKED, "", path, f).toByteArray())))
                linkedMapOf("error" to "disconnected", "records" to listOf(linkedMapOf("type" to REVOKED, "key" to "", "fields" to mapOf(path to word.wire()))))
            }
            sync.connect(lap.url).join()
            assertEquals("it was asked", null, net.instead)
            return sync.status.value.connect?.reason.also { sync.cancelConnect() }
        }
        val old = sync.status.value.device
        net.up = false
        sync.disconnect(keys.id, 0)
        net.up = true
        assertEquals("while they may have Disconnected each other, it may say so", "disconnected", strike())
        call("disconnect", mapOf("id" to old))
        call("connect.start"); sync.connect(one.url).join()
        connect(sync, one)
        assertTrue(old != sync.status.value.device)
        assertEquals("not-open", strike())
        assertEquals(listOf("Space Station"), sync.status.value.devices.map { it.name })
        sync.close()
    }

    /**
     * The home Disconnected this phone, got new keys, was connected with a new computer and is gone
     * ([Computer.stop]): the new one has only words signed by keys this phone never met. Both compare the
     * code for that word, nothing is lost by it, and Try again brings the phone back.
     */
    @Test fun aWordByNobodyItKnowsNeedsTheCode() = runBlocking {
        val pc = Computer("Old PC", "old"); val other = Computer("Phone friend", "friend"); val new = Computer("New PC", "new")
        fun join(a: Computer, b: Computer, fresh: Boolean = false) {
            b.call("connect.start"); a.call("connect.start", mapOf("fresh" to fresh)); a.call("connect.ask", mapOf("url" to b.url))
            fun phase(c: Computer, vararg p: String) { val end = System.currentTimeMillis() + 10_000; while (c.call("status")["connect"]?.m()?.get("phase") !in p) { assertTrue("${c.call("status")["connect"]}", System.currentTimeMillis() < end); Thread.sleep(20) } }
            phase(a, "code"); phase(b, "code"); b.call("connect.confirm"); a.call("connect.confirm"); phase(a, "done"); a.call("connect.cancel"); b.call("connect.cancel")
        }
        val net = Net(); val sync = phone(net)
        pcs(one, pc); connect(sync, one); connect(sync, pc); join(pc, other)
        repeat(2) { sync.syncNow() }
        val me = sync.status.value.device
        net.up = false
        pc.call("disconnect", mapOf("id" to me))
        other.call("disconnect", mapOf("id" to pc.call("status")["device"].m()["id"])); pc.call("sync.now")
        assertEquals(true, pc.call("status")["disconnected"])
        join(pc, new, fresh = true); new.call("sync.now"); pc.stop()
        net.up = true

        // The phone asks, and gets the code instead of "said no"; both say yes.
        suspend fun ask(yes: Boolean) {
            new.call("connect.start"); sync.connect(new.url).join()
            assertEquals("code", sync.status.value.connect?.phase)
            assertEquals(new.call("status")["connect"].m()["code"], sync.status.value.connect?.code)
            if (!yes) { sync.cancelConnect(); new.call("connect.cancel"); return }
            val w = sync.confirmConnect()!!
            new.call("connect.confirm"); w.join()
        }
        ask(false)
        assertEquals(false, sync.status.value.disconnected)
        ask(true)
        val c = sync.status.value.connect!!
        assertEquals(listOf("failed", "disconnected"), listOf(c.phase, c.reason))
        assertEquals(setOf("Space Station", "Old PC"), c.others.toSet())
        assertEquals("they-disconnected", new.call("status")["connect"].m()["reason"])
        assertEquals("nothing is lost before Try again", listOf(me, true), listOf(sync.status.value.device, "Space Station" in sync.status.value.devices.map { it.name }))
        assertEquals(listOf("Old PC"), new.devices())
        // Try again, on both as the pages say.
        connect(sync, new)
        assertTrue(sync.syncNow())
        assertTrue("Still Music on Test" in new.devices())
        sync.close()
    }

    /** The other way round: the phone knows the computer as Disconnected, by words that computer cannot check. */
    @Test fun aComputerThatCannotCheckTheWordComparesTheCode() = runBlocking {
        val lap = Computer("Laptop", "lap2")
        val net = Net(); val sync = phone(net)
        pcs(one, lap); connect(sync, one); connect(sync, lap)
        repeat(2) { sync.syncNow() }
        val id = sync.status.value.devices.first { it.name == "Laptop" }.id
        // The laptop has another device, and forgot that it ever met this phone (an old backup).
        net.up = false
        sync.disconnect(id, 0)
        net.up = true
        val store = File(lap.home, ".local/share/still/sync/store.json"); val peers = File(lap.home, ".local/share/still/sync/peers.json")
        val back = lap.let { it.stop(); it.home }
        val me = sync.status.value.device
        peers.writeText(Json.stringify(LinkedHashMap(Json.parse(peers.readText()).m()).also { p -> p["peers"] = linkedMapOf("0123456789abcdef" to p["peers"].m().getValue(me)) }))
        store.delete()
        assertTrue(back.isDirectory)
        val again = Computer("Laptop", "lap2")
        assertEquals(id, again.call("status")["device"].m()["id"])
        again.call("connect.start"); sync.connect(again.url).join()
        assertEquals("the code, not a page that says to press what is not there", "code", sync.status.value.connect?.phase)
        val w = sync.confirmConnect()!!
        again.call("connect.confirm"); w.join()
        assertEquals("they-disconnected", sync.status.value.connect?.reason)
        assertEquals("disconnected", again.call("status")["connect"].m()["reason"])
        again.call("connect.start", mapOf("fresh" to true)); again.call("connect.cancel")
        connect(sync, again)
        assertTrue(sync.syncNow())
        sync.close()
    }
}

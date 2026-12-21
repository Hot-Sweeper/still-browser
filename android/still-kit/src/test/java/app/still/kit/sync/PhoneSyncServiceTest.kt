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
        private val real = UrlTransport()
        override fun send(url: String, headers: Map<String, String>, body: ByteArray?): HttpAnswer {
            if (!up) throw java.io.IOException("offline")
            return real.send(url, headers, body).also { if (url.endsWith("/exchange")) during?.let { d -> during = null; d() } }
        }
    }

    private val loopback = setOf("127.0.0.1")
    private fun config(contract: Map<String, Any?>? = null) = File(tmp, "phone").let { PhoneSyncConfig(File(it, "sync"), File(it, "packs"), "still-music", "Still Music on Test", contract = contract) }
    private fun phone(net: SyncTransport = UrlTransport(), config: PhoneSyncConfig = config(), approvals: (() -> Map<String, String>)? = { emptyMap() }) =
        PhoneSync(config, PlainBox, net, approvals = approvals, testHosts = loopback)
    private fun phoneJson(name: String) = Json.parse(File(tmp, "phone/$name").readText()).m()

    /** Connect as two people do it: both screens show the same code, both press Connect. */
    private suspend fun connect(sync: PhoneSync, c: Computer) {
        c.call("connect.start")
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

    /** Connected again after a Disconnect it never heard: one entry there, and the phone's other computer stays connected. */
    @Test fun connectAgainKeepsTheOthersAndOneEntry() = runBlocking {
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
            connect(sync, one)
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
            val computer = sync.status.value.devices.first { it.name == "Space Station" }.id
            assertTrue("the Laptop keeps it out", File(two.home, ".local/share/still/sync/store.json").readText().contains("device/$computer"))
            assertFalse("and it never hears that it was Disconnected itself", File(one.home, ".local/share/still/sync/store.json").readText().contains("device/$computer"))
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
            // Another computer meanwhile: nothing is dropped for it.
            sync.cancelConnect()
            connect(sync, two)
            assertEquals(me, sync.status.value.device)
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

    /** The periodic job starts the process: an approved pack with modules stays on, then the app comes and is heard. */
    @Test fun theJobLeavesApprovedModulesOn() = runBlocking {
        withTimeout(120_000) {
            val gear = PackFiles().apply { put("still-pack.json", """{"format":1,"id":"gear","name":"Gear","version":"1.0.0","author":"Example","look":[{"colors":{"dark":{"still-accent":"#b9a7ff"}}}],"modules":[{"slot":"still.tabs","contract":1}]}""".toByteArray()) }
            val c = Computer("Ares", "home3", listOf(gear to "gear"))
            var approved = emptyMap<String, String>()
            fun holder() = PhoneSyncHolder { cfg, a, s -> PhoneSync(cfg, PlainBox, approvals = a, settings = s, testHosts = loopback) }
            fun on() = phoneJson("packs/state.json")["shared"].m()["packs"].m()["gear"].m()["on"]
            fun turn(v: Boolean) {
                val st = LinkedHashMap(phoneJson("packs/state.json")); val shared = LinkedHashMap(st["shared"].m()); val packs = LinkedHashMap(shared["packs"].m())
                packs["gear"] = LinkedHashMap(packs["gear"].m()).also { it["on"] = v }; shared["packs"] = packs; st["shared"] = shared
                File(tmp, "phone/packs/state.json").writeText(Json.stringify(st))
            }
            val app = holder().app(config(), "Still Music", { approved })!!
            connect(app, c)
            assertEquals("off until it is approved here", false, on())
            assertEquals(listOf("gear"), app.status.value.locked)
            approved = mapOf("gear" to phoneJson("packs/state.json")["installed"].m()["gear"].m()["fingerprint"] as String)
            turn(true)
            app.close() // the app is gone before it synced the approval

            val process = holder()
            val job = process.job(config().dir, config().packs) { "$it on Test" }!!
            job.runJob()
            assertEquals("the job turns nothing off", true, on())
            val back = process.app(config(), "Still Music", { approved })!!
            assertTrue(back === job)
            back.syncNow()
            assertEquals(true, on())
            assertEquals(emptyList<String>(), back.status.value.locked)
            // And the app's word counts in this very instance: taken back, it goes off.
            approved = emptyMap()
            back.syncNow()
            assertEquals(false, on())
            back.close()
        }
    }

    /** The contract says which settings stay here: nobody passed a list, and the volume never leaves. */
    @Test fun localSettingsComeFromTheContract() = runBlocking {
        withTimeout(120_000) {
            fun settings(vararg p: Pair<String, Any?>) = File(tmp, "phone/packs").apply { mkdirs() }.resolve("state.json").writeText(Json.stringify(linkedMapOf("v" to 1.0, "user" to linkedMapOf("settings" to linkedMapOf(*p), "layout" to LinkedHashMap<String, Any?>()))))
            fun sent() = phoneJson("sync/store.json")["records"].m()["packs-state|"].m()["fields"].m().keys.filter { it.startsWith("user/setting/") }.sorted()
            settings("volume" to 0.4, "density" to "roomy", "unknown" to 1.0)
            val none = phone()
            connect(none, one)
            assertEquals("no contract: none sync", emptyList<String>(), sent())
            none.close()
            val contract = Json.parse("""{"settings":[{"key":"volume","type":"number","local":true},{"key":"density","type":"text"}]}""").m()
            val sync = phone(config = config(contract))
            sync.syncNow()
            assertEquals(listOf("user/setting/density"), sent())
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
}

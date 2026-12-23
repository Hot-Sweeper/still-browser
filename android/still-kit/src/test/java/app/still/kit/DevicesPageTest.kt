package app.still.kit

import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.performClick
import androidx.compose.ui.text.TextLayoutResult
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.still.kit.packs.FolderPackStore
import app.still.kit.packs.PackFiles
import app.still.kit.packs.PackZip
import app.still.kit.packs.StillPacks
import app.still.kit.sync.ConnectState
import app.still.kit.sync.HeldRemovals
import app.still.kit.sync.PhoneSync
import app.still.kit.sync.PhoneSyncConfig
import app.still.kit.sync.PhoneSyncStatus
import app.still.kit.sync.PlainBox
import app.still.kit.sync.SyncDevice
import app.still.kit.sync.SyncTransport
import kotlinx.coroutines.flow.MutableStateFlow
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File
import java.nio.file.Files

/**
 * The phone's Devices group in every state it can be in, and the packs that wait for a file on
 * the Packs page, English and German: each says its line, none is cut off, and a picture of it
 * is left in build/shots (STILL_KIT_SHOTS) to look at.
 */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36], qualifiers = "w384dp-h832dp-xhdpi")
class DevicesPageTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()
    private val tmp: File = Files.createTempDirectory("still-devices").toFile()
    private val sync by lazy { PhoneSync(PhoneSyncConfig(File(tmp, "sync"), null, "still-music", "Still Music on Pixel"), PlainBox, SyncTransport { _, _, _ -> throw java.io.IOException("offline") }) }
    private val hours = System.currentTimeMillis() - 3 * 3600_000L
    private lateinit var toasts: StillToasts

    @After fun tearDown() { sync.close(); tmp.deleteRecursively() }

    private fun device(name: String, kind: String = "computer", error: String? = null) = SyncDevice(name, name, kind, hours, error)
    private val space = device("Space Station")
    private val states = mapOf(
        "none" to PhoneSyncStatus(),
        "apart" to PhoneSyncStatus(home = true, full = true, devices = listOf(space.copy(error = "clock-off"), device("Black Pearl", "laptop", "not-paired"), device("Ares", error = "unreachable"), device("Studio"), device("Attic", error = "cannot-save"))),
        "out" to PhoneSyncStatus(home = true, disconnected = true, devices = listOf(space)),
        "again" to PhoneSyncStatus(home = true, again = listOf("Ares", "Black Pearl"), devices = listOf(space)),
        "lost" to PhoneSyncStatus(lost = true),
        "moved" to PhoneSyncStatus(moved = true),
        "held" to PhoneSyncStatus(home = true, devices = listOf(space), held = HeldRemovals(listOf("ink", "moss", "dune"), listOf("Ink", "Moss", "Dune"), "Space Station"), disconnecting = listOf("x" to "Ares")),
        "list" to PhoneSyncStatus(home = true, devices = listOf(space), trouble = listOf("list")),
        "disk" to PhoneSyncStatus(home = true, devices = listOf(space), trouble = listOf("disk")),
        "files" to PhoneSyncStatus(home = true, devices = listOf(space), trouble = listOf("files")),
    )
    /** What each state has to say, and what it must not. */
    private val says = mapOf(
        "none" to listOf(R.string.still_sync_connect_line), "apart" to listOf(R.string.still_sync_clock_off, R.string.still_sync_not_known, R.string.still_sync_cannot_save, R.string.still_sync_full),
        "out" to listOf(R.string.still_sync_this_disconnected), "again" to listOf(R.string.still_sync_again), "lost" to listOf(R.string.still_sync_lost, R.string.still_sync_lost_why), "moved" to listOf(R.string.still_sync_moved),
        "held" to listOf(R.string.still_sync_keep, R.string.still_sync_disconnecting),
        "list" to listOf(R.string.still_sync_trouble_list, R.string.still_sync_trouble_list_what), "disk" to listOf(R.string.still_sync_trouble_disk, R.string.still_sync_trouble_disk_what), "files" to listOf(R.string.still_sync_trouble_files, R.string.still_sync_trouble_files_what),
    )
    /** The fixed words of a string, before its first name or number. */
    private fun words(id: Int) = rule.activity.getString(id).substringBefore("%").trim()

    @Suppress("UNCHECKED_CAST")
    private fun put(st: PhoneSyncStatus) {
        val f = PhoneSync::class.java.getDeclaredField("_status").apply { isAccessible = true }
        rule.runOnUiThread { (f.get(sync) as MutableStateFlow<PhoneSyncStatus>).value = st }
        settle()
    }
    /** Twice: what a tap posts to the main thread comes into the page only after the first. */
    private fun settle() = repeat(2) { rule.mainClock.advanceTimeBy(900); rule.waitForIdle() }

    /** A picture of the whole screen, and no text on it cut off. */
    private fun shot(name: String) {
        for (n in rule.onAllNodes(SemanticsMatcher.keyIsDefined(SemanticsActions.GetTextLayoutResult), useUnmergedTree = true).fetchSemanticsNodes()) {
            val out = ArrayList<TextLayoutResult>()
            n.config.getOrNull(SemanticsActions.GetTextLayoutResult)?.action?.invoke(out)
            assertFalse("$name: cut off: ${n.config.getOrNull(SemanticsProperties.Text)}", out.any { t -> t.multiParagraph.didExceedMaxLines || (0 until t.lineCount).any { t.isLineEllipsized(it) || t.getLineRight(it) > t.size.width + 1 } })
        }
        val lang = rule.activity.resources.configuration.locales[0].language
        rule.runOnUiThread {
            val v = rule.activity.window.decorView
            val b = Bitmap.createBitmap(v.width, v.height, Bitmap.Config.ARGB_8888)
            v.draw(Canvas(b))
            val f = File(System.getProperty("still.shots") ?: "build/shots", "devices-$name-$lang.png").apply { parentFile!!.mkdirs() }
            f.outputStream().use { b.compress(Bitmap.CompressFormat.PNG, 100, it) }
            val first = b.getPixel(0, 0)
            assertTrue("$name: something is drawn", (0 until b.height step 7).any { y -> (0 until b.width step 7).any { x -> b.getPixel(x, y) != first } })
        }
    }

    private fun page() {
        rule.mainClock.autoAdvance = false
        rule.setContent {
            StillThemed("oled", packs = null) {
                toasts = rememberStillToasts()
                Box(Modifier.fillMaxSize().background(LocalStill.current.canvas)) {
                    Column(Modifier.verticalScroll(rememberScrollState())) { DevicesGroup(sync, toasts) }
                    ToastHost(toasts)
                }
            }
        }
        settle()
    }

    private fun everyState() {
        page()
        for ((name, st) in states) {
            put(st)
            for (id in says.getValue(name)) assertTrue("$name says \"${words(id)}\"", rule.onAllNodes(hasText(words(id), substring = true), useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty())
            // One reason is enough: what stands still or is out never stands beside "Not reached".
            if (name != "apart") assertTrue(name, rule.onAllNodes(hasText(words(R.string.still_sync_not_reached), substring = true), useUnmergedTree = true).fetchSemanticsNodes().isEmpty())
            shot(name)
        }
        // Disconnect: the toast says it leaves all of them.
        put(PhoneSyncStatus(home = true, devices = listOf(space)))
        rule.onAllNodesWithText(rule.activity.getString(R.string.still_sync_disconnect), useUnmergedTree = true).onFirst().performClick()
        settle()
        assertTrue(rule.onAllNodesWithText(rule.activity.getString(R.string.still_sync_disconnected, "Space Station"), useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty())
        shot("toast")
        rule.runOnUiThread { toasts.dismiss() }
        settle()
        // Connect: what coming back costs, and the way back where the other device was the one that left.
        for ((name, c) in mapOf("cost" to ConnectState("failed", name = "Ares", reason = "disconnected", others = listOf("Black Pearl", "Studio")), "they" to ConnectState("failed", name = "Ares", reason = "they-disconnected"), "code" to ConnectState("code", code = "482 913", name = "Ares", host = "ares.example.ts.net"))) {
            put(PhoneSyncStatus(home = true, devices = listOf(space), connect = c))
            if (name == "cost") { rule.onAllNodesWithText(rule.activity.getString(R.string.still_sync_connect), useUnmergedTree = true).onFirst().performClick(); settle() }
            val cost = rule.onAllNodesWithText(rule.activity.getString(R.string.still_sync_comes_over), useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()
            assertTrue(name, cost == (name == "cost"))
            // The button does what it says: it comes back as a new device.
            if (name != "code") for ((id, there) in listOf(R.string.still_sync_connect_again to (name == "cost"), R.string.still_sync_try_again to (name != "cost")))
                assertEquals("$name: ${words(id)}", there, rule.onAllNodesWithText(rule.activity.getString(id), useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty())
            shot(name)
        }
    }

    /** Home is a word for a computer that is always on: no switch for it where there is none, and always a way to turn sync on again. */
    @Test fun homeOnlyWithAHome() {
        page()
        fun home() = rule.onAllNodesWithText(rule.activity.getString(R.string.still_sync_home), useUnmergedTree = true).fetchSemanticsNodes().size
        put(PhoneSyncStatus())
        assertEquals("nothing connected", 0, home())
        put(PhoneSyncStatus(home = true, devices = listOf(space)))
        assertEquals("computers, none a home", 0, home())
        put(PhoneSyncStatus(home = true, devices = listOf(space, device("Ares", "home"))))
        assertEquals("a home", 1, home())
        put(PhoneSyncStatus(home = true, devices = listOf(space)))
        assertEquals("once shown it stays while the page is open", 1, home())
        put(PhoneSyncStatus())
        assertEquals(0, home())
        put(PhoneSyncStatus(home = false, devices = listOf(space)))
        assertEquals("off: the way to turn it on again", 1, home())
        put(PhoneSyncStatus(home = true, devices = listOf(space)))
        assertEquals("turned on, still under the finger", 1, home())
    }

    @Test @Config(qualifiers = "+en") fun everyStateInEnglish() = everyState()
    @Test @Config(qualifiers = "+de") fun everyStateInGerman() = everyState()

    private fun missing() {
        rule.mainClock.autoAdvance = false
        val lang = RuntimeEnvironment.getApplication().resources.configuration.locales[0].language
        val packs = PacksState(StillPacks("still-music", store = FolderPackStore(File(tmp, "packs")), lang = lang), rule.activity)
        // An older version of it is here: added again it would change nothing, so it goes first.
        assertTrue(packs.engine.add(PackZip.write(PackFiles().apply { put("still-pack.json", """{"format":1,"id":"org.test.dune","name":"Dune","version":"1.0.0","author":"Example","look":[{"colors":{"dark":{"still-accent":"#e05a47"}}}]}""".toByteArray()) }), "file").ok)
        rule.setContent {
            StillThemed("oled", packs = null) {
                Box(Modifier.fillMaxSize().background(LocalStill.current.canvas)) {
                    Column(Modifier.verticalScroll(rememberScrollState())) { PacksPage(packs, rememberStillToasts(), market = null, arrange = false, sync = sync) }
                }
            }
        }
        val line = rule.activity.getString(R.string.still_packs_missing)
        put(PhoneSyncStatus())
        assertTrue(rule.onAllNodesWithText(line, useUnmergedTree = true).fetchSemanticsNodes().isEmpty())
        put(PhoneSyncStatus(missing = listOf("moss" to "Moss", "slate-night" to "Slate Night", "org.test.dune" to "Dune")))
        assertTrue(rule.onAllNodesWithText(line, useUnmergedTree = true).fetchSemanticsNodes().size == 2)
        assertTrue(rule.onAllNodesWithText(rule.activity.getString(R.string.still_packs_missing_newer), useUnmergedTree = true).fetchSemanticsNodes().size == 1)
        shot("missing")
    }
    @Test @Config(qualifiers = "+en") fun packsThatWaitInEnglish() = missing()
    @Test @Config(qualifiers = "+de") fun packsThatWaitInGerman() = missing()
}

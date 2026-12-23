package app.still.kit

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.still.kit.packs.Json
import app.still.kit.packs.MarketClient
import app.still.kit.packs.MarketHttp
import app.still.kit.packs.MarketResponse
import app.still.kit.packs.StillPacks
import app.still.kit.packs.obj
import app.still.kit.sync.PhoneSync
import app.still.kit.sync.PhoneSyncConfig
import app.still.kit.sync.PhoneSyncStatus
import app.still.kit.sync.PlainBox
import app.still.kit.sync.SyncDevice
import app.still.kit.sync.SyncTransport
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.nio.file.Files
import kotlinx.coroutines.flow.MutableStateFlow

/** The Packs page: one Undo for a removed pack, and what a row of the person's own says when another layout comes in. The twin of ui/sync/test/packs-page.test.mjs. */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36], qualifiers = "w384dp-h2400dp-xhdpi")
class PacksPageTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()
    private fun words(id: Int, vararg a: Any) = rule.activity.getString(id, *a)
    private fun many(text: String) = rule.onAllNodes(hasText(text), useUnmergedTree = true).fetchSemanticsNodes().size
    private fun pack(id: String, name: String) = """{"format":1,"id":"$id","name":"$name","version":"1.0.0","author":"Example","look":[{"colors":{"dark":{"still-accent":"#e05a47"}}}]}"""

    private fun page(packs: PacksState, sync: PhoneSync? = null, market: MarketClient? = null) {
        rule.setContent {
            StillThemed("oled", packs = null) {
                val toasts = rememberStillToasts()
                Box(Modifier.fillMaxSize()) {
                    Column(Modifier.verticalScroll(rememberScrollState())) { PacksPage(packs, toasts, market = market, sync = sync) }
                    ToastHost(toasts)
                }
            }
        }
        rule.waitForIdle()
    }

    @Test fun aPhoneWithNoConnectedDeviceSaysHowPacksOfItsOtherAppsArrive() {
        val tmp = Files.createTempDirectory("still-packs-page").toFile()
        val sync = PhoneSync(PhoneSyncConfig(tmp, null, "still-music", "Still Music on Pixel"), PlainBox, SyncTransport { _, _, _ -> throw java.io.IOException("offline") })
        try {
            val packs = PacksState(StillPacks("still-test", form = "phone"), rule.activity)
            page(packs, sync)
            fun now() = many(words(R.string.still_packs_follow_line)) to many(words(R.string.still_packs_follow_alone))
            assertEquals("what it does needs a computer here", 0 to 1, now())
            rule.runOnUiThread { packs.engine.follow = false }
            rule.waitForIdle()
            assertEquals("its own packs: nothing comes from another app", 0 to 0, now())
            rule.runOnUiThread { packs.engine.follow = true }
            @Suppress("UNCHECKED_CAST")
            val said = PhoneSync::class.java.getDeclaredField("_status").apply { isAccessible = true }.get(sync) as MutableStateFlow<PhoneSyncStatus>
            said.value = PhoneSyncStatus(devices = listOf(SyncDevice("a", "Ares", "computer", null, null)))
            rule.waitForIdle()
            assertEquals("connected: nothing to say", 1 to 0, now())
        } finally { sync.close(); tmp.deleteRecursively() }
    }

    @Test fun whichOneWinsIsSaidOnlyWithTwoPacksAndTheRowSaysWhatPacksAreFor() {
        val packs = PacksState(StillPacks("still-test", form = "phone"), rule.activity)
        var open by mutableStateOf(false)
        rule.setContent { StillThemed("oled", packs = null) { Column(Modifier.verticalScroll(rememberScrollState())) { if (open) PacksPage(packs, rememberStillToasts(), market = null) else PacksRow(packs) {} } } }
        fun act(f: () -> Unit) { rule.runOnUiThread(f); rule.waitForIdle() }
        fun now() = listOf(R.string.still_packs_note, R.string.still_packs_list, R.string.still_packs_note_first).map { many(words(it)) }
        rule.waitForIdle()
        assertEquals("only Still", 1, many(words(R.string.still_packs_row)))
        act { open = true }
        assertEquals("nothing to choose from", listOf(0, 0, 1), now())
        act { packs.engine.addManifest(Json.parse(pack("org.test.b", "Moss")).obj()) }
        assertEquals(listOf(0, 0, 1), now())
        act { packs.engine.addManifest(Json.parse(pack("org.test.a", "Ember")).obj()) }
        assertEquals("two of them", listOf(1, 1, 0), now())
        act { open = false }
        assertEquals("the ones in use", 1, many(words(R.string.still_packs_row_in_use, packs.engine.describe())))
    }

    @Test fun browseIsThereOnlyWhileTheMarketplaceIsOpenAndOnlyAPressAsksTheNetwork() {
        var asked = 0
        val http = MarketHttp { _, _, _ -> asked++; MarketResponse(404) }
        var open by mutableStateOf(false)
        val packs = PacksState(StillPacks("still-test", form = "phone"), rule.activity)
        rule.setContent { StillThemed("oled", packs = null) { Column(Modifier.verticalScroll(rememberScrollState())) { key(open) { PacksPage(packs, rememberStillToasts(), market = remember { MarketClient("https://packs.example.org/index.json", http, open = open) }) } } } }
        fun quiet() { Thread.sleep(300); rule.waitForIdle() }
        val browse = words(R.string.still_packs_browse)
        quiet()
        assertEquals("closed", 0 to 0, many(browse) to asked)
        rule.runOnUiThread { open = true }
        quiet()
        assertEquals("open: the row, nothing asked", 1 to 0, many(browse) to asked)
        rule.onNodeWithText(browse).performScrollTo().performClick()
        rule.waitUntil(5000) { asked == 1 }
    }

    @Test fun removeShowsOneUndoInItsToastAndAPackAnotherDeviceRemovedKeepsItsRow() {
        val packs = PacksState(StillPacks("still-test", form = "phone"), rule.activity)
        for ((id, name) in listOf("org.test.b" to "Moss", "org.test.a" to "Ember")) assertTrue(packs.engine.addManifest(Json.parse(pack(id, name)).obj()).ok)
        page(packs)
        val undo = words(R.string.still_undo)
        // Each card has its own Remove; the pack added last stands at the top.
        assertEquals("org.test.a", packs.engine.list().first().id)
        rule.onAllNodesWithText(words(R.string.still_packs_remove)).onFirst().performScrollTo().performClick()
        rule.waitUntil(5000) { many(undo) > 0 }
        rule.waitForIdle()
        assertEquals("one Undo", 1, many(undo))
        assertEquals("said once", 1, many(words(R.string.still_packs_removed, "Ember")))
        rule.onNodeWithText(undo).performClick()
        rule.waitUntil(5000) { packs.engine.list().any { it.id == "org.test.a" } }
        rule.waitUntil(5000) { many(undo) == 0 }
        // As sync takes one out: nobody pressed anything here, so the row is its only Undo.
        rule.runOnUiThread { packs.engine.remove("org.test.b") }
        rule.waitForIdle()
        assertEquals(1, many(undo))
        assertEquals(1, many(words(R.string.still_packs_removed, "Moss")))
    }

    @Test fun aLayoutChoiceCountsInEveryLayoutThatTakesItAndPutBackEndsItInAll() {
        fun bar(vararg c: String) = mapOf("key" to "bar.position", "type" to "choice", "title" to "Bar", "choices" to c.toList(), "default" to "top")
        val forms = listOf("desktop", "phone")
        val contract = mapOf("app" to "still-test", "version" to 1.0, "layouts" to listOf(
            mapOf("name" to "still", "forms" to forms, "options" to listOf(bar("top", "bottom"))),
            mapOf("name" to "base", "forms" to forms, "options" to listOf(bar("top", "bottom", "left"))),
        ))
        val packs = PacksState(StillPacks("still-test", form = "phone", contract = contract), rule.activity)
        val e = packs.engine
        assertTrue(e.addManifest(Json.parse("""{"format":1,"id":"org.test.wide","name":"Wide","version":"1.0.0","author":"Example","layouts":[{"for":{"apps":["still-test"]},"layout":"base"}]}""").obj()).ok)
        page(packs)
        val yours = words(R.string.still_yours)
        val usually = words(R.string.still_yours_usually, "Top")
        val line = words(R.string.still_put_back_layout)
        fun act(f: () -> Unit) { rule.runOnUiThread(f); rule.waitForIdle() }
        fun now() = listOf(e.layout().name, e.layout().options["bar.position"], many(usually), many(yours), many(line))
        act { e.setLayoutOption("bar.position", "bottom") }
        assertEquals(listOf("base", "bottom", 1, 0, 1), now())
        act { e.setOn("org.test.wide", false) }
        assertEquals("it counts in Still's own too, and the row says so", listOf("still", "bottom", 1, 0, 1), now())
        rule.onNodeWithText(words(R.string.still_put_back)).performScrollTo().performClick()
        rule.waitForIdle()
        assertEquals(listOf("still", "top", 0, 0, 0), now())
        act { e.setOn("org.test.wide", true) }
        assertEquals("gone in every layout", listOf("base", "top", 0, 0, 0), now())
        // One this layout cannot take waits: it is not in use, so nothing here says Yours.
        act { e.setLayoutOption("bar.position", "left") }
        assertEquals(listOf("base", "left", 1, 0, 1), now())
        act { e.setOn("org.test.wide", false) }
        assertEquals(listOf("still", "top", 0, 0, 0), now())
        act { e.setOn("org.test.wide", true) }
        assertEquals(listOf("base", "left", 1, 0, 1), now())
        // The usual one chosen by hand is not said twice.
        act { e.setLayoutOption("bar.position", "top") }
        assertEquals(listOf("base", "top", 0, 1, 1), now())
    }

    /** A pack with a layout, a font size and wider rows of its own, and the app that draws its page anew for it: the card stays where the finger was. */
    @Test @Config(sdk = [36], qualifiers = "w384dp-h800dp-xhdpi")
    fun theListStaysAtTheCardThatWasSwitched() {
        val contract = mapOf("app" to "still-test", "version" to 1.0, "layouts" to listOf(mapOf("name" to "still", "forms" to listOf("phone"), "options" to emptyList<Any>()), mapOf("name" to "base", "forms" to listOf("phone"), "options" to emptyList<Any>())))
        for (rebuilds in listOf(false, true)) {
            val packs = PacksState(StillPacks("still-test", form = "phone", contract = contract), rule.activity)
            val e = packs.engine
            for (n in listOf("Moss", "Carnival", "Dusk")) assertTrue(e.addManifest(Json.parse(pack("org.test." + n.lowercase(), n)).obj()).ok)
            assertTrue(e.addManifest(Json.parse("""{"format":1,"id":"org.test.kiln","name":"Kiln","version":"1.0.0","author":"Example","options":[{"key":"a","type":"switch","title":"Glaze","default":true},{"key":"b","type":"switch","title":"Embers","default":true}],"look":[{"type":{"scale":1.2},"shape":{"density":"roomy","radius":0},"feel":{"haptics":"light"}},{"when":{"option":"a","is":true},"motion":{"hover":120}},{"when":{"option":"b","is":true},"motion":{"glide":320}}],"layouts":[{"layout":"base"}]}""").obj()).ok)
            for (n in listOf("Ash", "Bone", "Clay", "Dune", "Fern")) assertTrue(e.addManifest(Json.parse(pack("org.test." + n.lowercase(), n)).obj()).ok)
            e.setOn("org.test.kiln", false)
            rule.runOnUiThread { shown.value = null }; rule.waitForIdle()
            rule.runOnUiThread { shown.value = { Themed(packs) {
                val layout = packs.look.let { e.layout().name }
                val body = @Composable { LazyColumn(Modifier.fillMaxSize().testTag("list")) { item { Box(Modifier.height(90.dp)) }; item { PacksPage(packs, rememberStillToasts(), market = null) }; item { Box(Modifier.height(60.dp)) } } }
                if (rebuilds) key(layout) { body() } else body()
            } } }
            if (!started) { started = true; rule.setContent { shown.value?.invoke() } }
            rule.waitForIdle()
            val row = { rule.onNodeWithText("Kiln", useUnmergedTree = true) }
            row().performScrollTo()
            // Its card near the top of the view.
            rule.onNodeWithTag("list").performTouchInput { val by = row().fetchSemanticsNode().positionInRoot.y - 120f; down(center); moveBy(androidx.compose.ui.geometry.Offset(0f, -viewConfiguration.touchSlop)); repeat(10) { moveBy(androidx.compose.ui.geometry.Offset(0f, -by / 10)) ; advanceEventTime(200) }; up() }
            rule.waitForIdle()
            for (on in listOf(true, false)) {
                val before = row().fetchSemanticsNode().positionInRoot.y
                row().performClick()
                rule.waitForIdle()
                assertEquals(on, e.row("org.test.kiln")!!.on)
                assertEquals("on $on, drawn anew $rebuilds", before, row().fetchSemanticsNode().positionInRoot.y, 12f)
            }
        }
    }
    private val shown = mutableStateOf<(@Composable () -> Unit)?>(null)
    private var started = false
    @Composable private fun Themed(packs: PacksState, content: @Composable () -> Unit) = StillThemed("oled", packs.look, packs.font, packs) { content() }
}

package app.still.kit

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.still.kit.packs.Json
import app.still.kit.packs.StillPacks
import app.still.kit.packs.obj
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The Packs page: one Undo for a removed pack, and what a row of the person's own says when another layout comes in. The twin of ui/sync/test/packs-page.test.mjs. */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36], qualifiers = "w384dp-h2400dp-xhdpi")
class PacksPageTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()
    private fun words(id: Int, vararg a: Any) = rule.activity.getString(id, *a)
    private fun many(text: String) = rule.onAllNodes(hasText(text), useUnmergedTree = true).fetchSemanticsNodes().size
    private fun pack(id: String, name: String) = """{"format":1,"id":"$id","name":"$name","version":"1.0.0","author":"Example","look":[{"colors":{"dark":{"still-accent":"#e05a47"}}}]}"""

    private fun page(packs: PacksState) {
        rule.setContent {
            StillThemed("oled", packs = null) {
                val toasts = rememberStillToasts()
                Box(Modifier.fillMaxSize()) {
                    Column(Modifier.verticalScroll(rememberScrollState())) { PacksPage(packs, toasts, market = null) }
                    ToastHost(toasts)
                }
            }
        }
        rule.waitForIdle()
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
}

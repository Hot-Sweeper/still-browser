package app.still.kit

import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.click
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** Where the words of settings rows stand, with and without icons in their group, and options that wait ([LayoutGroup]). */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36], qualifiers = "w384dp-h1500dp-xhdpi")
class ArrangeRowsTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()
    private var theme by mutableStateOf("oled")

    private fun page(content: @Composable (StillToasts) -> Unit) {
        rule.setContent {
            StillThemed(theme, packs = null) {
                val toasts = rememberStillToasts()
                Column(Modifier.fillMaxSize().background(LocalStill.current.canvas).verticalScroll(rememberScrollState())) { content(toasts) }
            }
        }
        rule.waitForIdle()
    }
    private fun left(n: SemanticsNodeInteraction) = n.getUnclippedBoundsInRoot().left.value
    private fun words(text: String) = left(rule.onNodeWithText(text, useUnmergedTree = true))

    /** The card is 16 dp from the edge and its rows 14 in from there; an icon's column is 38 wide. */
    private val bare = 30f
    private val kept = 68f

    @Test fun aGroupWithoutIconsKeepsNoColumnForThem() {
        var icon by mutableStateOf(false)
        page {
            SettingsGroup("Plain") {
                SwitchRow(null, "Switch", null, true) { }
                ChipsRow(null, "Chips", null, listOf("One", "Two"), 0) { }
                if (icon) InfoRow(StillGlyph.Sync, "With an icon")
            }
            SettingsGroup("Icons") { InfoRow(StillGlyph.Palette, "Has one"); InfoRow(null, "Has none") }
            Column { InfoRow(null, "On a card of its own") }
        }
        assertEquals(bare, words("Switch"), 0.6f)
        assertEquals(bare, words("Chips"), 0.6f)
        assertEquals("what stands under a row's words", bare, left(rule.onNodeWithText("One")), 0.6f)
        assertEquals(kept, words("Has one"), 0.6f)
        assertEquals("beside rows with icons the words stay in line", kept, words("Has none"), 0.6f)
        assertEquals("outside a group nothing moved", kept - 16f, words("On a card of its own"), 0.6f)
        icon = true
        rule.waitForIdle()
        for (w in listOf("Switch", "Chips", "With an icon")) assertEquals(w, kept, words(w), 0.6f)
        icon = false
        rule.waitForIdle()
        assertEquals("gone again with the last icon", bare, words("Switch"), 0.6f)
    }

    @Test fun theLinesOfAHandleStartWhereThePlainRowsDo() {
        val packs = arrangeable(rule.activity)
        page { LayoutGroup(packs, it); GesturesGroup(packs, it) }
        assertEquals(bare, words("Tabs"), 0.6f)
        assertEquals(bare, words("Tabs shown"), 0.6f)
        assertEquals(bare, words("Double tap the cover"), 0.6f)
        // The handle's box is 24 wide with an 18 dp icon in its middle, whose lines start at 4.1 of 24.
        val grip = left(rule.onNode(hasContentDescription(rule.activity.getString(R.string.still_order_grip, "Home", 1, 4)), useUnmergedTree = true))
        assertEquals(bare, grip + 3f + 18f * 4.1f / 24f, 0.6f)
        // Something changed: Put back joins the group and nothing moves aside for it.
        rule.runOnUiThread { packs.engine.setLayoutOption("tabs.position", "top") }
        rule.waitForIdle()
        assertEquals(bare, words("Tabs"), 0.6f)
        assertEquals(bare, words(rule.activity.getString(R.string.still_put_back)), 0.6f)
    }

    @Test fun aSheetOpenedFromAGroupChangesNothingInIt() {
        var picked = -1
        page { SettingsGroup("Plain") { PickRow(null, "Pick", null, listOf("One", "Two", "Three", "Four"), 0) { picked = it } } }
        rule.onNodeWithText("Pick").performClick()
        rule.waitForIdle()
        // The title stands on the row and on the sheet; the row's is the one that must not move.
        val at = rule.onAllNodesWithText("Pick", useUnmergedTree = true).fetchSemanticsNodes().map { it.positionInRoot.x / 2f }
        assertTrue("$at", at.size == 2 && at.any { kotlin.math.abs(it - bare) < 0.6f })
        rule.onNodeWithText("Three").performClick()
        rule.waitForIdle()
        assertEquals(2, picked)
    }

    private val why = mapOf("en" to "Swipe hides the tabs", "de" to "Wischen blendet die Tabs aus")

    private fun waits(tag: String = "") {
        val lang = rule.activity.resources.configuration.locales[0].language
        val packs = arrangeable(rule.activity, lang)
        var swipe by mutableStateOf(false)
        page { t -> LayoutGroup(packs, t, waiting = { key -> why.getValue(lang).takeIf { swipe && key.startsWith("tabs.") } }); GesturesGroup(packs, t) }
        val place = packs.engine.arrangement().first { it.key == "tabs.position" }
        val list = packs.engine.arrangement().first { it.key == "tabs.shown" }
        val member = list.members!!.first { it.value == "library" }.title
        fun seen(text: String) = rule.onAllNodesWithText(text, useUnmergedTree = true).fetchSemanticsNodes().size
        assertEquals(1, seen(member))
        assertEquals(0, seen(why.getValue(lang)))

        swipe = true
        rule.waitForIdle()
        assertEquals("both rows say why", 2, seen(why.getValue(lang)))
        assertEquals("its own line made room", 0, seen(place.line))
        assertEquals("no parts to order", 0, seen(member))
        assertEquals("no choices", 0, seen(place.choices!![0].title))
        for (row in listOf(place, list)) {
            val it = rule.onNode(hasText(row.title) and hasText(why.getValue(lang)))
            it.assertIsNotEnabled()
            assertFalse(SemanticsMatcher.keyIsDefined(SemanticsActions.OnClick).matches(it.fetchSemanticsNode()))
            it.performTouchInput { click() }
        }
        rule.waitForIdle()
        assertEquals("a press changes nothing", place.value, packs.engine.arrangement().first { it.key == "tabs.position" }.value)
        assertTrue("the others go on", rule.onAllNodes(SemanticsMatcher.keyIsDefined(SemanticsActions.OnClick)).fetchSemanticsNodes().isNotEmpty())
        for (t in listOf("oled", "dark", "light")) {
            theme = t
            rule.waitForIdle()
            rule.runOnUiThread { shoot(rule.activity, "waiting-$t-$lang$tag") }
        }

        // What the person chose before still says so, and Put back still takes it back.
        rule.runOnUiThread { packs.engine.setLayoutOption("tabs.position", "top") }
        rule.waitForIdle()
        rule.onNodeWithText(rule.activity.getString(R.string.still_put_back)).performClick()
        rule.waitForIdle()
        assertFalse(packs.engine.arrangement().any { it.changed })

        swipe = false
        rule.waitForIdle()
        assertEquals("back at once", listOf(1, 0), listOf(seen(member), seen(why.getValue(lang))))
    }

    @Test @Config(qualifiers = "+en") fun anOptionThatWaitsIsQuietAndSaysWhy() = waits()
    @Test @Config(qualifiers = "+de") fun anOptionThatWaitsInGerman() = waits()
    @Test @Config(qualifiers = "+de") fun anOptionThatWaitsInLargeLetters() {
        RuntimeEnvironment.setFontScale(1.6f)
        try { waits("-large") } finally { RuntimeEnvironment.setFontScale(1f) }
    }

    @Test fun noReasonIsNoWaiting() {
        val packs = arrangeable(rule.activity)
        page { t -> LayoutGroup(packs, t, waiting = { " " }) }
        rule.onNodeWithText("Top", ignoreCase = true).performClick()
        assertEquals("top", packs.engine.layout().options["tabs.position"])
    }
}

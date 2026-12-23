package app.still.kit

import androidx.activity.ComponentActivity
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The version's row says "up to date" only once a check has worked (DESIGN.md, The Settings page). The twin of the updates part of ui/sync/test/settings-page.test.mjs. */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36], qualifiers = "w384dp-h832dp-xhdpi")
class VersionRowTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()

    @Test fun upToDateOnlyAfterACheckThatWorked() {
        val none = UpdateInfo("Still Test", "1.2.0")
        var info by mutableStateOf(none)
        rule.setContent { StillThemed("oled", packs = null) { VersionRow(info) {} } }
        fun words(id: Int, vararg a: Any) = rule.activity.getString(id, *a)
        fun many(text: String) = rule.onAllNodes(hasText(text), useUnmergedTree = true).fetchSemanticsNodes().size
        fun now(i: UpdateInfo): List<Int> {
            rule.runOnUiThread { info = i }
            repeat(2) { rule.mainClock.advanceTimeBy(1000); rule.waitForIdle() }
            return listOf(words(R.string.still_app_version, "Still Test", "1.2.0"), words(R.string.still_app_up_to_date, "Still Test", "1.2.0"), words(R.string.still_update_checking), words(R.string.still_update_unreachable)).map(::many)
        }
        assertEquals("nothing checked: only the version", listOf(1, 0, 0, 0), now(none))
        assertEquals(listOf(1, 0, 1, 0), now(none.copy(checking = true)))
        assertEquals("the check did not work", listOf(1, 0, 0, 1), now(none.copy(unreachable = true)))
    }
}

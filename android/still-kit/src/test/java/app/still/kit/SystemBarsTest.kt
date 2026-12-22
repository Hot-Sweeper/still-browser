package app.still.kit

import android.content.res.Configuration
import android.graphics.Paint
import android.graphics.RectF
import android.view.View
import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.Lifecycle
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The icons of both system bars follow what lies under them, and stay that way (from Still Music, where it was first solved). */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36], qualifiers = "w384dp-h832dp-xhdpi")
class SystemBarsTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()
    private lateinit var view: View
    private var theme by mutableStateOf("light")
    private var look by mutableStateOf(StillLook.Still)
    private var sheet by mutableStateOf(false)
    private var top by mutableStateOf<Color?>(null)
    private var bottom by mutableStateOf<Color?>(null)

    /** A pack whose light page is a middle grey: dark icons read on it, and no longer once a sheet dims it. */
    private val grey = StillLook.Still.copy(light = StillTokens.light.copy(canvas = Color(0xFF8A8A8A)))
    private val pale = StillLook.Still.copy(dark = StillTokens.light.copy(canvas = Color(0xFFFFE7B0)))

    private fun page(own: Boolean = true) {
        rule.setContent {
            view = LocalView.current
            StillThemed(theme, look, packs = null) {
                val c = LocalStill.current.canvas
                if (own) SystemBars(top ?: c, bottom ?: c)
                Box(Modifier.fillMaxSize().background(c)) {
                    Column(Modifier.statusBarsPadding()) { SettingsGroup("Settings") { InfoRow(StillGlyph.Palette, "Packs", "Still"); InfoRow(StillGlyph.Sync, "Follow shared packs") } }
                    bottom?.let { Box(Modifier.align(Alignment.BottomCenter).fillMaxWidth().height(110.dp).background(it)) }
                }
                Sheet(sheet, { sheet = false }) { for (i in 1..4) InfoRow(null, "Row $i") }
            }
        }
        insets(bottom = 96)
        rule.waitForIdle()
    }
    private fun bars() = WindowCompat.getInsetsController(rule.activity.window, view)
    /** Dark icons on the status bar and on the navigation bar. */
    private fun icons(): Pair<Boolean, Boolean> { rule.waitForIdle(); return rule.runOnIdle { bars().isAppearanceLightStatusBars to bars().isAppearanceLightNavigationBars } }
    private fun wipe(light: Boolean) = rule.runOnIdle { bars().isAppearanceLightStatusBars = light; bars().isAppearanceLightNavigationBars = light }
    private fun insets(left: Int = 0, right: Int = 0, bottom: Int = 0) = rule.runOnIdle {
        val i = WindowInsetsCompat.Builder().setInsets(WindowInsetsCompat.Type.statusBars(), Insets.of(0, 80, 0, 0)).setInsets(WindowInsetsCompat.Type.navigationBars(), Insets.of(left, 0, right, bottom)).build()
        ViewCompat.dispatchApplyWindowInsets(rule.activity.window.decorView, i)
    }

    /** The page with the clock and the three buttons as the bars are set now (Robolectric draws none itself). */
    private fun shot(name: String) {
        rule.waitForIdle()
        rule.runOnUiThread {
            shoot(rule.activity, "bars-$name") { c ->
                fun ink(dark: Boolean) = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = if (dark) android.graphics.Color.BLACK else android.graphics.Color.WHITE; strokeWidth = 5f }
                val up = ink(bars().isAppearanceLightStatusBars).apply { textSize = 30f }
                val down = ink(bars().isAppearanceLightNavigationBars)
                c.drawText("3:54", 48f, 54f, up)
                c.drawRoundRect(RectF(c.width - 90f, 32f, c.width - 48f, 54f), 6f, 6f, up)
                val y = c.height - 48f
                val third = c.width / 3f
                c.drawCircle(third * 1.5f, y, 15f, down)
                c.drawRect(third * 2.3f, y - 13f, third * 2.3f + 26f, y + 13f, down)
                c.drawLine(third * 0.6f + 22f, y - 14f, third * 0.6f, y, down); c.drawLine(third * 0.6f, y, third * 0.6f + 22f, y + 14f, down)
            }
        }
    }

    @Test fun darkIconsWhereTheyReadBetter() {
        assertTrue("Light", darkIconsOn(StillTokens.light.canvas))
        assertFalse("Dark", darkIconsOn(StillTokens.dark.canvas))
        assertFalse("OLED", darkIconsOn(Color.Black))
        assertTrue("a pale page of a pack", darkIconsOn(Color(0xFFFFE7B0)))
        assertFalse("a light page under a dimmed sheet", darkIconsOn(Color.Black.copy(alpha = 0.55f).compositeOver(StillTokens.light.canvas)))
    }

    @Test fun theyFollowTheThemeAndAPacksColours() {
        page()
        assertEquals("Light", true to true, icons())
        shot("light")
        theme = "oled"
        assertEquals("OLED", false to false, icons())
        shot("oled")
        theme = "dark"
        assertEquals("Dark", false to false, icons())
        shot("dark")
        look = pale
        assertEquals("a pale pack in Dark", true to true, icons())
        shot("pale-pack-dark")
        look = StillLook.Still
        assertEquals("the pack is off", false to false, icons())
    }

    @Test fun theyAreSetAgainAfterAConfigurationChangeAndOnComingBack() {
        page()
        wipe(false)
        rule.runOnIdle { view.dispatchConfigurationChanged(Configuration(view.resources.configuration).apply { fontScale = 1.3f }) }
        assertEquals("after a font size change", true to true, icons())
        wipe(false)
        rule.activityRule.scenario.moveToState(Lifecycle.State.STARTED)
        rule.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        assertEquals("after coming back", true to true, icons())
        // Nothing wrong is put back either once the page went dark.
        theme = "oled"
        rule.waitForIdle()
        wipe(true)
        rule.runOnIdle { view.dispatchConfigurationChanged(Configuration(view.resources.configuration).apply { fontScale = 1.1f }) }
        assertEquals("in OLED", false to false, icons())
    }

    @Test fun aSheetDimsTheTopAndLiesUnderTheButtons() {
        look = grey
        page()
        assertEquals("the page", true to true, icons())
        shot("grey-pack-light")
        sheet = true
        assertEquals("dimmed at the top, the light sheet at the bottom", false to true, icons())
        shot("grey-pack-sheet")
        // Three buttons on a turned phone stand at the side, over the dimmed page.
        insets(right = 96)
        assertEquals("at the side", false to false, icons())
        insets(left = 96)
        assertEquals("at the other side", false to false, icons())
        sheet = false
        assertEquals("closed", true to true, icons())
    }

    @Test fun whatAnAppPutsUnderABarCounts() {
        theme = "light"
        page()
        // A dark mini player under the buttons, then a dimmed sheet of the app's own.
        bottom = Color(0xFF2A0A24)
        assertEquals(true to false, icons())
        shot("own-bar-light")
        bottom = null
        top = Color.Black.copy(alpha = 0.55f)
        assertEquals("see-through colours lie over the canvas", false to true, icons())
        insets(right = 96)
        assertEquals("at the side it is the page as at the top", false to false, icons())
    }

    @Test fun theBarsAreClearWithoutTheBandBehindThreeButtons() {
        rule.runOnUiThread { rule.activity.window.isNavigationBarContrastEnforced = true }
        page()
        assertFalse(rule.activity.window.isNavigationBarContrastEnforced)
    }

    @Test fun withoutItTheClockIsLostOnALightPage() {
        page(own = false)
        assertEquals(false to false, icons())
        shot("light-without")
    }
}

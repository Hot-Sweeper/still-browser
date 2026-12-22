package app.still.kit

import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** Pictures of the person's own Layout and Gestures groups, to look at: every theme, English and German, large letters. */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36], qualifiers = "w384dp-h1500dp-xhdpi")
class ArrangePagesTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()

    private fun pictures(tag: String) {
        val lang = rule.activity.resources.configuration.locales[0].language
        val packs = arrangeable(rule.activity, lang)
        var theme by mutableStateOf("oled")
        rule.setContent {
            StillThemed(theme, packs = null) {
                val toasts = rememberStillToasts()
                Column(Modifier.fillMaxSize().background(LocalStill.current.canvas).verticalScroll(rememberScrollState())) {
                    // As Settings' first page has them: rows with icons.
                    SettingsGroup("Settings") {
                        InfoRow(StillGlyph.Palette, "Packs", "Still")
                        Hairline()
                        SwitchRow(StillGlyph.Sync, "Follow shared packs", null, true) { }
                    }
                    LayoutGroup(packs, toasts)
                    GesturesGroup(packs, toasts)
                }
            }
        }
        for (t in listOf("oled", "dark", "light")) {
            theme = t
            rule.waitForIdle()
            rule.runOnUiThread { shoot(rule.activity, "arrange-$t-$lang$tag") }
        }
        rule.runOnUiThread { packs.engine.setLayoutOption("tabs.position", "top") }
        rule.waitForIdle()
        rule.runOnUiThread { shoot(rule.activity, "arrange-changed-light-$lang$tag") }
    }

    @Test @Config(qualifiers = "+en") fun inEnglish() = pictures("")
    @Test @Config(qualifiers = "+de") fun inGerman() = pictures("")
    @Test @Config(qualifiers = "+de") fun inLargeLetters() {
        RuntimeEnvironment.setFontScale(1.6f)
        try { pictures("-large") } finally { RuntimeEnvironment.setFontScale(1f) }
    }
}

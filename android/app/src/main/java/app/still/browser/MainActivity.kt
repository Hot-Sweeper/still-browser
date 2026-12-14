package app.still.browser

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import app.still.browser.ui.BrowserScreen
import app.still.browser.ui.LocalStill
import app.still.browser.ui.PairLink
import app.still.browser.ui.StartupSplash
import app.still.browser.ui.StillThemed
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.Modifier
import app.still.browser.ui.parsePairLink
import org.mozilla.geckoview.GeckoRuntimeSettings

class MainActivity : ComponentActivity() {
    private var pairRequest by mutableStateOf<PairLink?>(null)
    private var pairOpen by mutableStateOf(false)
    private var starting by mutableStateOf(false)
    private var iconLook: String? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val app = StillApp.instance
        // First start, not paired yet: offer pairing once.
        if (!app.store.welcomed && app.store.pairing == null) pairOpen = true
        // The startup mark plays once per launch, not when the activity is rebuilt.
        starting = savedInstanceState == null
        handle(intent)
        setContent {
            StillThemed(app.store.theme) {
                val theme = LocalStill.current
                LaunchedEffect(theme.dark, theme.name) {
                    iconLook = when { theme.name == "oled" -> "oled"; theme.dark -> "dark"; else -> "light" }
                    val style = if (theme.dark) SystemBarStyle.dark(android.graphics.Color.TRANSPARENT)
                    else SystemBarStyle.light(android.graphics.Color.TRANSPARENT, android.graphics.Color.TRANSPARENT)
                    enableEdgeToEdge(style, style)
                    app.runtime.settings.preferredColorScheme =
                        if (theme.dark) GeckoRuntimeSettings.COLOR_SCHEME_DARK else GeckoRuntimeSettings.COLOR_SCHEME_LIGHT
                }
                Box(Modifier.fillMaxSize()) {
                    BrowserScreen(app, pairRequest, pairOpen, onPairOpen = { pairOpen = it }, onPairHandled = { pairRequest = null }, starting = starting)
                    if (starting) {
                        val slot = app.slots.currentSlot
                        // Ready: nothing to load, or the page is mostly there.
                        val ready = slot.empty || slot.progress >= 0.7f || (!slot.loading && slot.url.isNotEmpty())
                        StartupSplash(ready) { starting = false }
                    }
                }
            }
        }
    }

    override fun onStart() {
        super.onStart()
        StillApp.instance.updater.visible = true
    }

    override fun onStop() {
        super.onStop()
        iconLook?.let { AppIcon.apply(this, it) }
        // A downloaded update installs now that you have left Still.
        StillApp.instance.updater.visible = false
        StillApp.instance.updater.installIfIdle()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handle(intent)
    }

    private fun handle(intent: Intent?) {
        val data = intent?.data ?: return
        if (intent.action != Intent.ACTION_VIEW) return
        val text = data.toString()
        if (text.startsWith("still-pair:")) {
            pairRequest = parsePairLink(text)
            pairOpen = true
            return
        }
        if (data.scheme == "http" || data.scheme == "https") {
            val slots = StillApp.instance.slots
            slots.open(slots.firstEmpty() ?: slots.current, text)
        }
    }
}

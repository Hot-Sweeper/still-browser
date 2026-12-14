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
import app.still.browser.ui.StillThemed
import app.still.browser.ui.parsePairLink
import org.mozilla.geckoview.GeckoRuntimeSettings

class MainActivity : ComponentActivity() {
    private var pairRequest by mutableStateOf<PairLink?>(null)
    private var pairOpen by mutableStateOf(false)
    private var iconDark: Boolean? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val app = StillApp.instance
        // First start, not paired yet: offer pairing once.
        if (!app.store.welcomed && app.store.pairing == null) pairOpen = true
        handle(intent)
        setContent {
            StillThemed(app.store.theme) {
                val theme = LocalStill.current
                LaunchedEffect(theme.dark) {
                    iconDark = theme.dark
                    val style = if (theme.dark) SystemBarStyle.dark(android.graphics.Color.TRANSPARENT)
                    else SystemBarStyle.light(android.graphics.Color.TRANSPARENT, android.graphics.Color.TRANSPARENT)
                    enableEdgeToEdge(style, style)
                    app.runtime.settings.preferredColorScheme =
                        if (theme.dark) GeckoRuntimeSettings.COLOR_SCHEME_DARK else GeckoRuntimeSettings.COLOR_SCHEME_LIGHT
                }
                BrowserScreen(app, pairRequest, pairOpen, onPairOpen = { pairOpen = it }, onPairHandled = { pairRequest = null })
            }
        }
    }

    override fun onStop() {
        super.onStop()
        iconDark?.let { AppIcon.apply(this, it) }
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

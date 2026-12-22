package app.still.browser

import app.still.kit.*
import app.still.browser.ui.Devices
import app.still.browser.ui.LocalDevices
import app.still.browser.ui.Packed
import app.still.browser.ui.stillContract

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
import app.still.browser.ui.PairLink
import app.still.browser.ui.StartupSplash
import app.still.browser.ui.Smooth
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.Modifier
import app.still.browser.ui.parsePairLink
import app.still.browser.web.LocalSearch
import org.mozilla.geckoview.GeckoRuntimeSettings

class MainActivity : ComponentActivity() {
    private var pairRequest by mutableStateOf<PairLink?>(null)
    private var pairOpen by mutableStateOf(false)
    private var starting by mutableStateOf(false)
    private var iconLook: String? = null

    // Android's own questions, asked for a page (a camera, a location, files).
    private var permissionReply: ((Boolean) -> Unit)? = null
    private val permissionAsk = registerForActivityResult(androidx.activity.result.contract.ActivityResultContracts.RequestMultiplePermissions()) { answers ->
        val reply = permissionReply
        permissionReply = null
        reply?.invoke(answers.isNotEmpty() && answers.values.all { it })
    }
    private var pickReply: ((List<android.net.Uri>?) -> Unit)? = null
    private val picker = registerForActivityResult(androidx.activity.result.contract.ActivityResultContracts.StartActivityForResult()) { result ->
        val reply = pickReply
        pickReply = null
        val data = result.data
        val uris = if (result.resultCode == RESULT_OK && data != null) {
            data.clipData?.let { clip -> (0 until clip.itemCount).map { clip.getItemAt(it).uri } } ?: listOfNotNull(data.data)
        } else null
        reply?.invoke(uris?.takeIf { it.isNotEmpty() })
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val app = StillApp.instance
        // Still Search's engine starts with the app, so a first search finds it ready.
        if (app.store.searchEngine in setOf("still", "searxng")) LocalSearch.start(app)
        Host.attach(this)
        Smooth.attach(this)
        Host.askAndroid = { permissions, reply ->
            // One question at a time: an older one counts as declined.
            permissionReply?.invoke(false)
            permissionReply = reply
            permissionAsk.launch(permissions)
        }
        Host.pick = { intent, reply ->
            pickReply?.invoke(null)
            pickReply = reply
            runCatching { picker.launch(intent) }.onFailure { pickReply = null; reply(null) }
        }
        // First start, not paired yet: offer pairing once.
        if (!app.store.welcomed && app.store.pairing == null) pairOpen = true
        // The startup mark plays once per launch, not when the activity is rebuilt.
        starting = savedInstanceState == null
        // A rebuilt activity, or one reopened from recent apps, gets the link it
        // was started with again: it was opened then, not now.
        if (savedInstanceState == null && (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) == 0 && firstTime(intent)) handle(intent)
        setContent {
            // Packs (still-ecosystem plans/PACK-FORMAT.md): the look is read at runtime, so a
            // pack recolours Still without a rebuild; its defaults and layout follow too.
            val contract = androidx.compose.runtime.remember { stillContract(this) }
            val packs = rememberStillPacks("still", "Still", "phone", contract)
            // Your choices from before the packs engine kept them become your own there, once.
            androidx.compose.runtime.remember(packs) { Packed.move(packs, app.store); true }
            LaunchedEffect(packs.version) { Packed.apply(packs, app.store) }
            StillThemed(app.store.theme, packs.look, packs.font, packs) {
              // Packs and settings with the person's computers (the kit's Devices group).
              val devices = Devices(rememberPhoneSync("still", "Still", packs), rememberStillToasts())
              androidx.compose.runtime.CompositionLocalProvider(LocalDevices provides devices) {
                val theme = LocalStill.current
                // The Haptics switch (shared setting) turns every kit tap off at once.
                androidx.compose.runtime.SideEffect { Tactile.enabled = app.store.haptics }
                // Bright sites turn dark with Still (dark pages, assets/still-ext/dark-phone.js).
                LaunchedEffect(theme.dark, theme.name, app.store.darkPages) {
                    app.cookies.darkPages(if (!theme.dark) null else if (theme.name == "oled") "oled" else "dark", !app.store.darkPages)
                }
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
                    ToastHost(devices.toasts)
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
        // Only when Still itself goes to the background: switching the launcher alias while a
        // picker, share sheet or installer sits on Still's task closes that task with it.
        val ownTop = runCatching {
            getSystemService(android.app.ActivityManager::class.java).appTasks.firstOrNull()?.taskInfo?.topActivity?.packageName == packageName
        }.getOrDefault(false)
        if (ownTop) iconLook?.let { AppIcon.apply(this, it) }
        // A downloaded update installs now that you have left Still.
        StillApp.instance.updater.visible = false
        StillApp.instance.updater.installIfIdle()
    }

    override fun dispatchTouchEvent(event: android.view.MotionEvent): Boolean {
        // A finger on the screen: everything moves at the screen's full rate (ui/Smooth.kt).
        Smooth.moving()
        return super.dispatchTouchEvent(event)
    }

    override fun onDestroy() {
        super.onDestroy()
        Host.detach(this)
        Smooth.detach(this)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handle(intent)
    }

    /**
     * Whether this task has not opened [intent] yet. After an update, Android
     * rebuilds Still with the link that first opened its task, saved state
     * gone; without this, that old link would open again (or ask for a slot).
     */
    private fun firstTime(intent: Intent): Boolean {
        val link = intent.dataString ?: return true
        val mark = "$taskId $link"
        val prefs = getSharedPreferences("still-links", MODE_PRIVATE)
        if (prefs.getString("opened", null) == mark) return false
        prefs.edit().putString("opened", mark).apply()
        return true
    }

    private fun handle(intent: Intent?) {
        // A site's notification was tapped: its page comes to the front.
        if (intent?.action == app.still.browser.web.SiteNotifications.CLICK) {
            StillApp.instance.siteNotifications.clicked(intent)
            return
        }
        val data = intent?.data ?: return
        if (intent.action != Intent.ACTION_VIEW) return
        val text = data.toString()
        if (text.startsWith("still-pair:")) {
            pairRequest = parsePairLink(text)
            pairOpen = true
            return
        }
        if (data.scheme == "http" || data.scheme == "https") {
            StillApp.instance.slots.openSomewhere(text)
        }
    }
}

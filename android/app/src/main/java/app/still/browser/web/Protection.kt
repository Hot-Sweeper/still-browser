package app.still.browser.web

import android.content.Context
import android.os.Handler
import android.os.Looper
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import org.mozilla.geckoview.AllowOrDeny
import org.mozilla.geckoview.ContentBlocking
import org.mozilla.geckoview.GeckoResult
import org.mozilla.geckoview.GeckoRuntime
import org.mozilla.geckoview.GeckoRuntimeSettings
import org.mozilla.geckoview.GeckoSession
import org.mozilla.geckoview.GeckoSession.PermissionDelegate.ContentPermission
import org.mozilla.geckoview.WebExtension
import org.mozilla.geckoview.WebExtensionController
import java.io.File

/**
 * Still's protection on the phone, the computer's as far as GeckoView allows
 * (firefox/SECURITY.md, "Still for Android"; the computer's values are in
 * firefox/chrome/still.cfg). Site compatibility comes first: Google sign-in
 * and every ordinary site must keep working.
 */
object Protection {
    const val AD_BLOCKER_ID = "uBlock0@raymondhill.net"
    private const val AD_BLOCKER_URL = "https://addons.mozilla.org/firefox/downloads/latest/ublock-origin/latest.xpi"
    private const val UPDATE_EVERY_MS = 24L * 60 * 60 * 1000

    /**
     * Settings GeckoView has no call for. Read once at start from the app's
     * own storage (written fresh each start, so nothing else can change it).
     */
    private val PREFS = linkedMapOf<String, Any>(
        // PDFs never run their own scripts (a common exploit path); forms still fill.
        "pdfjs.enableScripting" to false,
        // Calls and WebRTC use only the default route: pages cannot list the phone's addresses.
        "media.peerconnection.ice.default_address_only" to true,
        // Plain HTTP pages cannot reach the home network or the phone itself at all.
        "network.lna.block_insecure_contexts" to true,
        // Other sites learn only which site sent you, never the page.
        "network.http.referer.XOriginTrimmingPolicy" to 2,
        // Compiled page code is writable or runnable, never both at once (about 5% on a page that
        // compiles all the time, nothing measurable otherwise).
        "javascript.options.content_process_write_protect_code" to true,
        // Revoked certificates are refused (CRLite).
        "security.pki.crlite_mode" to 2,
        // No background pings for the region, captive portals (Android checks
        // those itself) or connectivity, and no telemetry or studies.
        "browser.region.update.enabled" to false,
        "browser.region.network.url" to "",
        "network.captive-portal-service.enabled" to false,
        "network.connectivity-service.enabled" to false,
        "toolkit.telemetry.enabled" to false,
        "toolkit.telemetry.unified" to false,
        "toolkit.telemetry.archive.enabled" to false,
        "datareporting.healthreport.uploadEnabled" to false,
        "datareporting.policy.dataSubmissionEnabled" to false,
        "app.shield.optoutstudies.enabled" to false,
        "app.normandy.enabled" to false,
        // No passkeys: Android only lets browsers on Google's list use them,
        // so a passkey prompt would wait forever. Without them Google sign-in
        // and other sites offer the password, the phone or a code instead.
        "security.webauth.webauthn" to false,
        // Mozilla's fixes for sites that Strict would break stay on.
        "privacy.trackingprotection.allow_list.baseline.enabled" to true,
        "privacy.trackingprotection.allow_list.convenience.enabled" to true,
    )

    /**
     * With the pages walled off they cannot reach the phone's decoders themselves, so video and
     * sound are decoded in the engine's own media process (RDD) by its FFmpeg, which uses
     * the phone's decoders there. These are the values Mozilla's Nightly for Android runs with;
     * the release engine has all of it built in. Without them no MP4 plays in a walled page.
     */
    private val MEDIA_PROCESS = linkedMapOf<String, Any>(
        "media.rdd-process.enabled" to true,
        "media.rdd-ffvpx.enabled" to true,
        "media.rdd-vpx.enabled" to true,
        "media.rdd-vorbis.enabled" to true,
        "media.rdd-opus.enabled" to true,
        "media.rdd-wav.enabled" to true,
        "media.ffvpx-hw.enabled" to true,
        "media.gpu-process-decoder" to true,
        // The same for sending: without these an H.264 call has sound but no picture.
        "media.gpu-process-encoder" to true,
        "media.use-remote-encoder.video.platform" to true,
        "media.ffmpeg.encoder.enabled" to true,
        "media.android-media-codec.enabled" to false,
        "media.android-media-codec.preferred" to false,
    )

    /** The engine's settings, before it starts. [walled]: pages in Android's isolated sandbox. */
    fun settings(context: Context, walled: Boolean): GeckoRuntimeSettings.Builder {
        val config = File(context.filesDir, "gecko-config.yaml")
        runCatching {
            config.writeText("prefs:\n" + (if (walled) PREFS + MEDIA_PROCESS else PREFS).entries.joinToString("\n") { (name, value) ->
                "  $name: " + if (value is String) "\"$value\"" else value.toString()
            } + "\n")
        }
        return GeckoRuntimeSettings.Builder()
            .configFilePath(config.absolutePath)
            .contentBlocking(
                ContentBlocking.Settings.Builder()
                    // Strict: trackers, fingerprinters, cryptominers and social
                    // trackers blocked; each site's cookies in their own jar.
                    .enhancedTrackingProtectionLevel(ContentBlocking.EtpLevel.STRICT)
                    .enhancedTrackingProtectionCategory(ContentBlocking.EtpCategory.STRICT)
                    .antiTracking(ContentBlocking.AntiTracking.STRICT)
                    .strictSocialTrackingProtection(true)
                    .cookieBehavior(ContentBlocking.CookieBehavior.ACCEPT_FIRST_PARTY_AND_ISOLATE_OTHERS)
                    .cookieBehaviorPrivateMode(ContentBlocking.CookieBehavior.ACCEPT_FIRST_PARTY_AND_ISOLATE_OTHERS)
                    .bounceTrackingProtectionMode(ContentBlocking.BounceTrackingProtectionMode.BOUNCE_TRACKING_PROTECTION_MODE_ENABLED)
                    .allowListBaselineTrackingProtection(true)
                    .allowListConvenienceTrackingProtection(true)
                    // Tracking parameters come off links.
                    .queryParameterStrippingEnabled(true)
                    .queryParameterStrippingPrivateBrowsingEnabled(true)
                    // Phishing, malware and harmful downloads, from local lists.
                    .safeBrowsing(ContentBlocking.SafeBrowsing.DEFAULT)
                    .build()
            )
            // Every page over HTTPS; Firefox's own notice offers "Continue to HTTP site".
            .allowInsecureConnections(GeckoRuntimeSettings.HTTPS_ONLY)
            .globalPrivacyControlEnabled(true)
            // Sites cannot reach the phone or the home network without asking;
            // trackers cannot at all.
            .setLnaEnabled(true)
            .setLnaBlocking(true)
            .setLnaBlockTrackers(true)
            // DNS stays with Android (its Private DNS setting), never DNS over HTTPS.
            .trustedRecursiveResolverMode(GeckoRuntimeSettings.TRR_MODE_DISABLED)
            // Every site in its own process, and each of those in Android's isolated sandbox:
            // no permissions, no network of its own, none of Still's files (cookies, passwords).
            .fissionEnabled(true)
            .isolatedProcessEnabled(walled)
            .appZygoteProcessEnabled(false)
    }

    // ------------------------------------------------------------ ad blocker

    /** uBlock Origin, once it is there. */
    var adBlocker by mutableStateOf<WebExtension?>(null)
        private set
    /** Its toolbar button, which opens its panel for the page you are on. */
    private var engine: GeckoRuntime? = null
    /** Its panel asked to open: the screen shows this page in a card. */
    var adBlockerPanel by mutableStateOf<GeckoSession?>(null)

    /**
     * uBlock Origin, installed once from addons.mozilla.org (signed by
     * Mozilla), then kept current from there. A failed download tries again at
     * the next start; one you removed stays removed.
     */
    fun startAdBlocker(context: Context, runtime: GeckoRuntime) {
        engine = runtime
        val controller = runtime.webExtensionController
        controller.promptDelegate = object : WebExtensionController.PromptDelegate {
            override fun onInstallPromptRequest(extension: WebExtension, permissions: Array<out String>, origins: Array<out String>, dataCollection: Array<out String>): GeckoResult<WebExtension.PermissionPromptResponse> =
                GeckoResult.fromValue(WebExtension.PermissionPromptResponse(extension.id == AD_BLOCKER_ID, false, false))

            override fun onUpdatePrompt(extension: WebExtension, permissions: Array<out String>, origins: Array<out String>, dataCollection: Array<out String>): GeckoResult<AllowOrDeny> =
                GeckoResult.fromValue(if (extension.id == AD_BLOCKER_ID) AllowOrDeny.ALLOW else AllowOrDeny.DENY)
        }
        val prefs = context.getSharedPreferences("still-protection", Context.MODE_PRIVATE)
        // After the first page has had its turn.
        Handler(Looper.getMainLooper()).postDelayed({
            controller.list().accept({ list ->
                val found = list?.firstOrNull { it.id == AD_BLOCKER_ID }
                if (found != null) {
                    attach(found)
                    if (System.currentTimeMillis() - prefs.getLong("adBlockerChecked", 0) > UPDATE_EVERY_MS) {
                        controller.update(found).accept({ updated ->
                            prefs.edit().putLong("adBlockerChecked", System.currentTimeMillis()).apply()
                            if (updated != null) attach(updated)
                        }, { null })
                    }
                } else if (!prefs.getBoolean("adBlockerInstalled", false)) {
                    controller.install(AD_BLOCKER_URL, WebExtensionController.INSTALLATION_METHOD_MANAGER).accept({ installed ->
                        if (installed != null) {
                            prefs.edit().putBoolean("adBlockerInstalled", true).putLong("adBlockerChecked", System.currentTimeMillis()).apply()
                            attach(installed)
                        }
                    }, { error -> android.util.Log.w("Still", "uBlock Origin did not install", error); null })
                }
                null
            }, { null })
        }, 4000)
    }

    private fun attach(extension: WebExtension) {
        adBlocker = extension
        extension.setActionDelegate(object : WebExtension.ActionDelegate {
            override fun onOpenPopup(extension: WebExtension, action: WebExtension.Action): GeckoResult<GeckoSession> = panel()
            override fun onTogglePopup(extension: WebExtension, action: WebExtension.Action): GeckoResult<GeckoSession> = panel()
        })
    }

    private fun panel(): GeckoResult<GeckoSession> {
        // GeckoView only loads the popup into it: the session must already be open.
        val session = GeckoSession()
        engine?.let { session.open(it); notATab(session) }
        adBlockerPanel = session
        return GeckoResult.fromValue(session)
    }

    /** The panel is not a page of yours: the page uBlock Origin acts on stays the slot you are on. */
    fun notATab(session: GeckoSession) {
        engine?.webExtensionController?.setTabActive(session, false)
    }

    /** Open uBlock Origin's own panel for the page you are on (its power button pauses it there). */
    fun openAdBlocker(page: GeckoSession?): Boolean {
        page?.let { engine?.webExtensionController?.setTabActive(it, true) }
        // Its popup page, loaded straight into Still's card (action.click() only
        // reaches GeckoView's popup path once per start). The page asks which
        // tab is active, and that is the slot you are on (setTabActive).
        val base = adBlocker?.metaData?.baseUrl ?: return false
        panel().accept { it?.loadUri(base + "popup-fenix.html") }
        return true
    }

    // ---------------------------------------------- tracking protection, per site

    /** Whether tracking protection is off for the page this permission belongs to. */
    fun trackingOff(permission: ContentPermission?): Boolean = permission?.value == ContentPermission.VALUE_ALLOW

    /** Tracking protection off (or back on) for one site; the page then loads again. */
    fun setTrackingOff(runtime: GeckoRuntime, permission: ContentPermission, off: Boolean) {
        runtime.storageController.setPermission(permission, if (off) ContentPermission.VALUE_ALLOW else ContentPermission.VALUE_DENY)
    }
}

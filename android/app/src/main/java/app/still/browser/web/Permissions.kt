package app.still.browser.web

import android.Manifest
import android.os.Handler
import android.os.Looper
import app.still.browser.Host
import app.still.browser.StillApp
import org.mozilla.geckoview.GeckoResult
import org.mozilla.geckoview.GeckoSession
import org.mozilla.geckoview.GeckoSession.PermissionDelegate
import org.mozilla.geckoview.GeckoSession.PermissionDelegate.ContentPermission
import org.mozilla.geckoview.GeckoSession.PermissionDelegate.MediaSource

/** What a site asks for, with the sentence and icon its line uses. */
enum class Asked { Location, Notifications, Camera, Microphone, CameraAndMicrophone, Storage, ProtectedMedia, LocalNetwork, StorageAccess, Popup }

/**
 * Sites asking for your location, camera, microphone, notifications and the
 * like. Media access is remembered only on request. Android's own
 * permission is asked right after, only when the site was allowed.
 */
class SitePermissions(private val app: StillApp, private val prompts: Prompts) : PermissionDelegate {
    private val main = Handler(Looper.getMainLooper())
    private val prefs get() = app.getSharedPreferences("sites", android.content.Context.MODE_PRIVATE)

    override fun onContentPermissionRequest(session: GeckoSession, perm: ContentPermission): GeckoResult<Int> {
        val asked = when (perm.permission) {
            PermissionDelegate.PERMISSION_GEOLOCATION -> Asked.Location
            PermissionDelegate.PERMISSION_DESKTOP_NOTIFICATION -> Asked.Notifications
            PermissionDelegate.PERMISSION_PERSISTENT_STORAGE -> Asked.Storage
            PermissionDelegate.PERMISSION_MEDIA_KEY_SYSTEM_ACCESS -> Asked.ProtectedMedia
            PermissionDelegate.PERMISSION_STORAGE_ACCESS -> Asked.StorageAccess
            PermissionDelegate.PERMISSION_LOCAL_DEVICE_ACCESS, PermissionDelegate.PERMISSION_LOCAL_NETWORK_ACCESS -> Asked.LocalNetwork
            // Quiet video may always play; sound waits for a tap on the page.
            PermissionDelegate.PERMISSION_AUTOPLAY_INAUDIBLE -> return GeckoResult.fromValue(ContentPermission.VALUE_ALLOW)
            PermissionDelegate.PERMISSION_AUTOPLAY_AUDIBLE -> return GeckoResult.fromValue(ContentPermission.VALUE_DENY)
            else -> return GeckoResult.fromValue(ContentPermission.VALUE_DENY)
        }
        // Still Search is Still itself: its page asks the search inside the app (127.0.0.1)
        // and the computer's model. Waiting for a yes here left it on the spare engines.
        if (asked == Asked.LocalNetwork && StillSearch.isOwn(app, perm.uri)) return GeckoResult.fromValue(ContentPermission.VALUE_ALLOW)
        // Settings > Browsing can stop sites asking to notify at all.
        if (asked == Asked.Notifications && !app.store.siteNotifications) return GeckoResult.fromValue(ContentPermission.VALUE_DENY)
        val result = GeckoResult<Int>()
        val site = hostOf(perm.uri)
        val other = if (asked == Asked.StorageAccess) hostOf(perm.thirdPartyOrigin) else null
        prompts.askPermission(Ask.Permission(asked, if (other.isNullOrEmpty()) site else other, if (other.isNullOrEmpty()) null else site) { allow, _ ->
            if (allow) {
                result.complete(ContentPermission.VALUE_ALLOW)
                // A site that may notify needs Android's leave to post too.
                if (asked == Asked.Notifications) Host.requestAndroid(arrayOf(Manifest.permission.POST_NOTIFICATIONS)) { }
            } else {
                result.complete(ContentPermission.VALUE_DENY)
                // Not now is for this time only: the site may ask again later.
                main.postDelayed({ runCatching { app.runtime.storageController.setPermission(perm, ContentPermission.VALUE_PROMPT) } }, 400)
            }
        })
        runCatching { perm.notifyShown() }
        return result
    }

    override fun onAndroidPermissionsRequest(session: GeckoSession, permissions: Array<out String>?, callback: PermissionDelegate.Callback) {
        val wanted = permissions?.toList()?.toTypedArray() ?: emptyArray()
        if (wanted.isEmpty()) return callback.grant()
        Host.requestAndroid(wanted) { granted -> if (granted) callback.grant() else callback.reject() }
    }

    override fun onMediaPermissionRequest(
        session: GeckoSession, uri: String, video: Array<out MediaSource>?, audio: Array<out MediaSource>?, callback: PermissionDelegate.MediaCallback,
    ) {
        // Cameras and microphones only; screen sharing is not offered on the phone.
        val camera = video?.filter { it.source == MediaSource.SOURCE_CAMERA }.orEmpty()
            .sortedByDescending { it.name?.contains("front", ignoreCase = true) == true }.firstOrNull()
        val mic = audio?.firstOrNull { it.source == MediaSource.SOURCE_MICROPHONE } ?: audio?.firstOrNull()
        if (camera == null && mic == null) return callback.reject()
        val asked = when {
            camera != null && mic != null -> Asked.CameraAndMicrophone
            camera != null -> Asked.Camera
            else -> Asked.Microphone
        }
        // Remembered for this very origin: another port on the same machine is another site.
        val at = android.net.Uri.parse(uri)
        val site = if (at.scheme == "https" && at.port == -1) hostOf(uri) else "${at.scheme}://${at.encodedAuthority}"
        val key = "media:$site:${asked.name}"
        fun grant(remember: Boolean = false) {
            val needed = listOfNotNull(camera?.let { Manifest.permission.CAMERA }, mic?.let { Manifest.permission.RECORD_AUDIO }).toTypedArray()
            Host.requestAndroid(needed) { granted ->
                if (granted) {
                    if (remember) prefs.edit().putBoolean(key, true).apply()
                    callback.grant(camera, mic)
                } else callback.reject()
            }
        }
        if (prefs.getBoolean(key, false)) return grant()
        val displayHost = android.net.Uri.parse(uri).run {
            val name = host ?: return callback.reject()
            if (port == -1) name else "$name:$port"
        }
        prompts.askPermission(Ask.Permission(asked, displayHost, null) { allow, remember ->
            if (allow) grant(remember) else callback.reject()
        })
    }

    private fun hostOf(uri: String?) =
        runCatching { android.net.Uri.parse(uri).host ?: "" }.getOrDefault("").removePrefix("www.")
}

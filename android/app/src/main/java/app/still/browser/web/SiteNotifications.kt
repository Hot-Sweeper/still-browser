package app.still.browser.web

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Intent
import android.content.pm.PackageManager
import app.still.browser.MainActivity
import app.still.browser.R
import app.still.browser.StillApp
import org.mozilla.geckoview.WebNotification
import org.mozilla.geckoview.WebNotificationDelegate

/**
 * Notifications from sites you allowed (mail, chat): Android notifications
 * with the site as their subtitle. A tap brings Still back on that site.
 */
class SiteNotifications(private val app: StillApp) : WebNotificationDelegate {
    private val live = HashMap<String, WebNotification>()
    private val manager get() = app.getSystemService(NotificationManager::class.java)

    override fun onShowNotification(notification: WebNotification) {
        if (app.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return
        manager.createNotificationChannel(NotificationChannel(CHANNEL, app.getString(R.string.site_notifications), NotificationManager.IMPORTANCE_DEFAULT))
        val tag = notification.tag.ifBlank { notification.title.orEmpty() }
        live[tag] = notification
        val host = runCatching { android.net.Uri.parse(notification.origin ?: notification.source).host }.getOrNull()?.removePrefix("www.").orEmpty()
        val open = PendingIntent.getActivity(
            app, tag.hashCode(),
            Intent(app, MainActivity::class.java).setAction(CLICK).putExtra("tag", tag).putExtra("origin", notification.origin ?: notification.source)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val built = Notification.Builder(app, CHANNEL)
            .setSmallIcon(R.drawable.ic_launcher_mono)
            .setContentTitle(notification.title)
            .setContentText(notification.text)
            .setStyle(Notification.BigTextStyle().bigText(notification.text))
            .setSubText(host)
            .setAutoCancel(true)
            .setContentIntent(open)
            .setOnlyAlertOnce(notification.silent)
            .build()
        manager.notify(TAG, tag.hashCode(), built)
    }

    override fun onCloseNotification(notification: WebNotification) {
        val tag = notification.tag.ifBlank { notification.title.orEmpty() }
        live.remove(tag)
        manager.cancel(TAG, tag.hashCode())
    }

    /** A tapped notification: the page hears the click, and its slot comes to the front. */
    fun clicked(intent: Intent) {
        val tag = intent.getStringExtra("tag").orEmpty()
        live.remove(tag)?.let { runCatching { it.click() } }
        val host = runCatching { android.net.Uri.parse(intent.getStringExtra("origin")).host }.getOrNull()?.removePrefix("www.") ?: return
        app.slots.all.firstOrNull { it.host == host }?.let { app.slots.select(it.index) }
    }

    companion object {
        const val CLICK = "app.still.browser.SITE_NOTIFICATION"
        private const val CHANNEL = "sites"
        private const val TAG = "site"
    }
}

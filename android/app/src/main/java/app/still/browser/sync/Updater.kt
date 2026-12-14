package app.still.browser.sync

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.net.Uri
import android.provider.Settings
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import app.still.browser.BuildConfig
import app.still.browser.StillApp
import app.still.browser.data.Store
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

/** A newer Still for Android that the computer offers. */
data class Release(val versionCode: Int, val versionName: String, val size: Long, val sha256: String)

/**
 * Updates come from the paired computer, like everything else: desktop Still
 * holds the newest build (`npm run android:publish`), the phone sees it after
 * a sync, and one tap downloads it over the tailnet and hands it to Android's
 * installer. After the first update Still is its own installer, so later
 * ones need no extra confirmation.
 */
class Updater(private val context: Context, private val store: Store) {
    var available by mutableStateOf<Release?>(null)
        private set
    /** 0..1 while downloading, then 1 while Android installs. */
    var progress by mutableStateOf<Float?>(null)
        private set
    var problem by mutableStateOf<String?>(null)

    private val file get() = File(context.cacheDir, "update.apk")

    suspend fun check() {
        val pairing = store.pairing ?: return
        runCatching {
            val json = withContext(Dispatchers.IO) {
                val connection = open(pairing.host, pairing.port, "/v1/app", "${pairing.deviceId}.${pairing.secret}")
                try {
                    if (connection.responseCode != 200) null else JSONObject(connection.inputStream.bufferedReader().use { it.readText() })
                } finally {
                    connection.disconnect()
                }
            }
            available = json?.takeIf { it.optBoolean("available") && it.optInt("versionCode") > BuildConfig.VERSION_CODE }?.let {
                Release(it.getInt("versionCode"), it.optString("versionName"), it.optLong("size"), it.optString("sha256"))
            }
        }
    }

    suspend fun install() {
        val release = available ?: return
        val pairing = store.pairing ?: return
        if (progress != null) return
        problem = null
        // Android asks once whether Still may install apps.
        if (!context.packageManager.canRequestPackageInstalls()) {
            context.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            problem = "allow"
            return
        }
        progress = 0f
        try {
            withContext(Dispatchers.IO) {
                val connection = open(pairing.host, pairing.port, "/v1/app.apk", "${pairing.deviceId}.${pairing.secret}")
                val digest = MessageDigest.getInstance("SHA-256")
                try {
                    if (connection.responseCode != 200) throw IllegalStateException("the computer answered ${connection.responseCode}")
                    val total = connection.contentLengthLong.takeIf { it > 0 } ?: release.size
                    var done = 0L
                    var shown = 0f
                    connection.inputStream.use { input ->
                        file.outputStream().use { output ->
                            val buffer = ByteArray(64 * 1024)
                            while (true) {
                                val read = input.read(buffer)
                                if (read < 0) break
                                output.write(buffer, 0, read)
                                digest.update(buffer, 0, read)
                                done += read
                                val now = (done.toFloat() / total).coerceIn(0f, 1f)
                                if (now - shown >= 0.01f) { shown = now; withContext(Dispatchers.Main) { progress = now } }
                            }
                        }
                    }
                } finally {
                    connection.disconnect()
                }
                val hash = digest.digest().joinToString("") { "%02x".format(it) }
                if (release.sha256.isNotBlank() && hash != release.sha256) throw IllegalStateException("the download was damaged")
            }
            progress = 1f
            withContext(Dispatchers.IO) { commit() }
        } catch (error: Exception) {
            progress = null
            problem = error.message ?: "unreachable"
            file.delete()
        }
    }

    private fun commit() {
        val installer = context.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
            setAppPackageName(context.packageName)
            setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
        }
        val id = installer.createSession(params)
        installer.openSession(id).use { session ->
            session.openWrite("still.apk", 0, file.length()).use { out ->
                file.inputStream().use { it.copyTo(out) }
                session.fsync(out)
            }
            val result = Intent(context, InstallResult::class.java)
            val pending = PendingIntent.getBroadcast(context, id, result, PendingIntent.FLAG_MUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            session.commit(pending.intentSender)
        }
    }

    internal fun finished(message: String?) {
        progress = null
        problem = message
        file.delete()
    }

    private fun open(host: String, port: Int, path: String, auth: String): HttpURLConnection =
        (URL("https://$host:$port$path").openConnection() as HttpURLConnection).apply {
            connectTimeout = 12000
            readTimeout = 60000
            setRequestProperty("Authorization", "Bearer $auth")
        }
}

/** Android's answer about an update: confirm it, or what went wrong. */
class InstallResult : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val updater = runCatching { StillApp.instance.updater }.getOrNull()
        when (intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                val confirm = intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java) ?: return
                context.startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            }
            PackageInstaller.STATUS_SUCCESS -> updater?.finished(null)
            else -> updater?.finished(intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: "Android said no")
        }
    }
}

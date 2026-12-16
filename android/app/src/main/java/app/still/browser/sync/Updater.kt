package app.still.browser.sync

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.content.pm.Signature
import android.content.ContentValues
import android.os.SystemClock
import android.provider.MediaStore
import android.net.ConnectivityManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import android.content.pm.ServiceInfo
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.ForegroundInfo
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.OutOfQuotaPolicy
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import app.still.browser.BuildConfig
import app.still.browser.R
import app.still.browser.StillApp
import app.still.browser.data.Pairing
import app.still.browser.data.Store
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.TimeUnit

/**
 * A newer Still for Android. [apkUrl] is set when it comes from Still's
 * public releases; without it the paired computer serves the file.
 */
data class Release(val versionCode: Int, val versionName: String, val size: Long, val sha256: String, val whatsNew: String = "", val apkUrl: String? = null, val path: String = "/v1/app.apk")

/** What changed in a version, as `whatsnew.json` carries it (ecosystem DESIGN.md, What's new). */
data class WhatsNewNotes(val version: String, val summary: String, val new: List<WhatsNewItem>, val changed: List<WhatsNewItem>, val removed: List<WhatsNewItem>)
data class WhatsNewItem(val title: String, val line: String, val was: String = "", val now: String = "", val media: WhatsNewMedia? = null, val demo: String = "")
/** A picture or short silent loop, kept on the phone so it shows offline. */
data class WhatsNewMedia(val file: File, val alt: String, val video: Boolean)

/**
 * Still keeps itself current, as in every Still app (ecosystem DESIGN.md, Updates).
 *
 * - Where builds come from: the paired computer when there is one (desktop
 *   Still holds the newest build, `npm run android:publish`, over Tailscale),
 *   otherwise Still's public GitHub releases, so a phone without a computer
 *   still updates. The check sends nothing but "Still" and the version.
 * - After every sync, and every few hours in the background, the phone looks
 *   for a newer build. With "Update by itself" on (the default) it downloads
 *   it quietly on Wi-Fi and installs when you are not using Still: as you
 *   leave the app, or in the background check. Never while you browse.
 * - Every build is checked against its sha256 and against Still's own signing
 *   key before it is installed.
 * - Going back: when the computer has prepared the previous version under a
 *   higher versionCode (`publish --rollback`), it installs like any update and
 *   keeps everything. Otherwise the running build, kept on the phone, can be
 *   saved to Downloads, since Android only installs an older build after
 *   Still is removed.
 * - The first update needs one confirmation (Android asks whether Still may
 *   install apps); after that Still owns its updates and they install silently.
 * Settings has an Install button for doing it right away. Its download keeps
 * going when you leave the app (a foreground worker with a progress
 * notification) and installs as soon as it is done.
 */
class Updater(private val context: Context, private val store: Store) {
    var available by mutableStateOf<Release?>(null)
        private set
    /** Downloaded and checked, waiting for a quiet moment to install. */
    var ready by mutableStateOf<Release?>(null)
        private set
    /** 0..1 while downloading in front of you, then 1 while Android installs. */
    var progress by mutableStateOf<Float?>(null)
        private set
    /** Shown in Settings if the person opens it during a background download. */
    var quietProgress by mutableStateOf<Float?>(null)
        private set
    var problem by mutableStateOf<String?>(null)
    /** A check you asked for is running (held at least 600 ms, so it reads). */
    var checking by mutableStateOf(false)
        private set
    /** The last check reached nobody. */
    var checkFailed by mutableStateOf(false)
        private set
    /** The previous version, prepared by the computer to install over this one. */
    var back by mutableStateOf<Release?>(null)
        private set
    /** Which build the running download is for: the update, or [back]. */
    var chosen by mutableStateOf<Release?>(null)
        private set
    /** The What's new sheet on screen, from the first open after an update or the Updates row. */
    var showing by mutableStateOf<WhatsNewNotes?>(null)
    /** This version's What's new is on the phone. */
    var hasNotes by mutableStateOf(notesFile().exists())
        private set
    /** The build before this one, kept for going back; null when there is none. */
    var previous by mutableStateOf(readPrevious())
        private set

    /** Whether Still is on screen; installs wait until it is not. */
    @Volatile var visible = false

    private val lock = Mutex()
    @Volatile private var installing = false
    private val background = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private fun fileFor(release: Release) = File(context.cacheDir, "update-${release.versionCode}.apk")

    /** Looks for a newer build; true when there is one. */
    suspend fun check(): Boolean {
        val found = runCatching { withContext(Dispatchers.IO) { store.pairing?.let { fromComputer(it) } ?: (fromReleases() to null) } }
        checkFailed = found.isFailure
        if (found.isFailure) return available != null
        val (newest, previous) = found.getOrThrow()
        available = newest?.takeIf { it.versionCode > BuildConfig.VERSION_CODE }
        back = previous?.takeIf { it.versionCode > BuildConfig.VERSION_CODE && it.versionName != BuildConfig.VERSION_NAME }
        // Old downloads go away once they are installed or replaced.
        withContext(Dispatchers.IO) {
            context.cacheDir.listFiles { f -> f.name.startsWith("update") && f.name.endsWith(".apk") && f != available?.let(::fileFor) && f != back?.let(::fileFor) }?.forEach { it.delete() }
        }
        if (available == null) ready = null
        return available != null
    }

    /** The version row: check now, showing "Checking" long enough to read. */
    suspend fun checkNow() {
        if (checking) return
        checking = true
        val started = SystemClock.uptimeMillis()
        try {
            check()
            val left = 600 - (SystemClock.uptimeMillis() - started)
            if (left > 0) delay(left)
        } finally {
            checking = false
        }
    }

    /** The paired computer's newest build (`/v1/app`), and its way back when one is prepared. */
    private fun fromComputer(pairing: Pairing): Pair<Release?, Release?> {
        val connection = open(pairing.host, pairing.port, "/v1/app", "${pairing.deviceId}.${pairing.secret}")
        try {
            if (connection.responseCode != 200) throw IllegalStateException("the computer answered ${connection.responseCode}")
            val json = JSONObject(connection.inputStream.bufferedReader().use { it.readText() })
            if (!json.optBoolean("available")) return null to null
            val newest = Release(json.getInt("versionCode"), json.optString("versionName"), json.optLong("size"), json.optString("sha256"), json.optString("whatsNew").trim())
            val back = json.optJSONObject("back")?.let {
                Release(it.getInt("versionCode"), it.optString("versionName"), it.optLong("size"), it.optString("sha256"), it.optString("whatsNew").trim(), path = "/v1/app-back.apk")
            }
            return newest to back
        } finally {
            connection.disconnect()
        }
    }

    /**
     * Still's public releases: the newest one tagged `android-*` that carries
     * `still-android.json` (version, sha256, what's new) and `still-android.apk`.
     * No account; the request says only "Still" and this version.
     */
    private fun fromReleases(): Release? {
        val releases = JSONArray(fetch(RELEASES, "application/vnd.github+json"))
        for (i in 0 until releases.length()) {
            val release = releases.getJSONObject(i)
            if (release.optBoolean("draft") || !release.optString("tag_name").startsWith("android-")) continue
            val assets = release.optJSONArray("assets") ?: continue
            val named = (0 until assets.length()).map { assets.getJSONObject(it) }.associateBy { it.optString("name") }
            val note = named["still-android.json"] ?: continue
            val apk = named["still-android.apk"] ?: continue
            val json = JSONObject(fetch(note.getString("browser_download_url"), "application/json"))
            return Release(json.getInt("versionCode"), json.optString("versionName"), apk.optLong("size"), json.optString("sha256"), json.optString("whatsNew").trim(), apk.getString("browser_download_url"))
        }
        return null
    }

    private fun fetch(url: String, accept: String): String {
        val connection = public(url).apply { setRequestProperty("Accept", accept) }
        try {
            if (connection.responseCode != 200) throw IllegalStateException("the release source answered ${connection.responseCode}")
            return connection.inputStream.bufferedReader().use { it.readText() }
        } finally {
            connection.disconnect()
        }
    }

    /** A request to the public release source: only Still's name and version go along. */
    private fun public(url: String): HttpURLConnection =
        (URL(url).openConnection() as HttpURLConnection).apply {
            connectTimeout = 12000
            readTimeout = 60000
            useCaches = false
            setRequestProperty("User-Agent", "Still/${BuildConfig.VERSION_NAME}")
        }

    /** After a sync: fetch a newer build in the background when on Wi-Fi, and install it if Still is not open. */
    suspend fun updateQuietly() {
        if (!check() || !store.autoUpdate) return
        val unmetered = context.getSystemService(ConnectivityManager::class.java)?.isActiveNetworkMetered == false
        val release = available
        if (unmetered && release != null) {
            try {
                download(release) { quietProgress = it }
                if (chosen == null && problem == "download") problem = null
            } catch (error: Exception) {
                if (error is kotlinx.coroutines.CancellationException) throw error
                if (chosen == null && available == release) problem = "download"
            } finally {
                quietProgress = null
            }
        }
        // The background check waits for the hand-over, so Android does not stop it halfway.
        installIfIdle()?.join()
    }

    /** Installs a downloaded update now, unless you are using Still. */
    fun installIfIdle(): Job? {
        val release = ready ?: return null
        if (!store.autoUpdate || visible || installing || !context.packageManager.canRequestPackageInstalls()) return null
        installing = true
        // Off the main thread: handing Android 150 MB takes a moment.
        return background.launch {
            runCatching { commit(release) }.onFailure { error -> installing = false; withContext(Dispatchers.Main) { problem = error.message } }
        }
    }

    /**
     * The Update button: download (with progress) and install right away.
     * The work runs in [UpdateNowWorker], so leaving Still does not stop it.
     */
    fun install(goBack: Boolean = false) {
        val target = (if (goBack) back else available) ?: return
        if (progress != null) return
        chosen = target
        problem = null
        // Android asks once whether Still may install apps.
        if (!context.packageManager.canRequestPackageInstalls()) {
            context.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            problem = "allow"
            return
        }
        progress = 0f
        val request = OneTimeWorkRequestBuilder<UpdateNowWorker>()
            .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .build()
        WorkManager.getInstance(context).enqueueUniqueWork("still-update-now", ExistingWorkPolicy.KEEP, request)
    }

    /** What the Update button starts, run by [UpdateNowWorker]: [onProgress] hears each percent. */
    internal suspend fun installNow(onProgress: suspend (Float) -> Unit) {
        if (chosen == null && available == null) check()
        val target = chosen ?: available
        if (target == null) { progress = null; return }
        chosen = target
        progress = 0f
        try {
            val release = download(target) {
                progress = it
                onProgress(it)
            }
            progress = 1f
            withContext(Dispatchers.IO) { commit(release) }
        } catch (error: Exception) {
            progress = null
            chosen = null
            problem = error.message ?: "unreachable"
        }
    }

    /** Downloads and checks the available build once; later calls reuse the file. */
    private suspend fun download(release: Release, onProgress: suspend (Float) -> Unit): Release = lock.withLock {
        if (ready == release && fileFor(release).length() == release.size) return@withLock release
        onProgress(0f)
        val file = fileFor(release)
        val partial = File(file.path + ".part")
        withContext(Dispatchers.IO) {
            val connection = release.apkUrl?.let(::public) ?: store.pairing?.let { open(it.host, it.port, release.path, "${it.deviceId}.${it.secret}") }
                ?: throw IllegalStateException("not paired")
            val digest = MessageDigest.getInstance("SHA-256")
            try {
                if (connection.responseCode != 200) throw IllegalStateException("the download answered ${connection.responseCode}")
                val total = connection.contentLengthLong.takeIf { it > 0 } ?: release.size
                var done = 0L
                var shown = 0f
                connection.inputStream.use { input ->
                    partial.outputStream().use { output ->
                        val buffer = ByteArray(64 * 1024)
                        while (true) {
                            val read = input.read(buffer)
                            if (read < 0) break
                            output.write(buffer, 0, read)
                            digest.update(buffer, 0, read)
                            done += read
                            val now = (done.toFloat() / total).coerceIn(0f, 1f)
                            if (now - shown >= 0.01f) {
                                shown = now
                                withContext(Dispatchers.Main) { onProgress(now) }
                            }
                        }
                    }
                }
            } catch (error: Exception) {
                partial.delete()
                throw error
            } finally {
                connection.disconnect()
            }
            val hash = digest.digest().joinToString("") { "%02x".format(it) }
            if (release.sha256.isBlank() || hash != release.sha256) {
                partial.delete()
                throw IllegalStateException("the download was damaged")
            }
            try {
                checkSigner(partial, release)
            } catch (error: Exception) {
                partial.delete()
                throw error
            }
            partial.renameTo(file)
            keepPrevious()
        }
        ready = release
        release
    }

    /**
     * The build must be Still, the version it claims, and signed with the key
     * this Still was signed with (or a newer key this one handed over to).
     */
    @Suppress("DEPRECATION")
    private fun checkSigner(apk: File, release: Release) {
        val pm = context.packageManager
        val theirs = pm.getPackageArchiveInfo(apk.path, PackageManager.GET_SIGNING_CERTIFICATES)
            ?: throw IllegalStateException("the download is not an app")
        if (theirs.packageName != context.packageName || theirs.longVersionCode != release.versionCode.toLong()) throw IllegalStateException("the download is not this Still")
        val mine = pm.getPackageInfo(context.packageName, PackageManager.GET_SIGNING_CERTIFICATES).signingInfo
        val their = theirs.signingInfo ?: throw IllegalStateException("the download is not signed")
        fun keys(signatures: Array<Signature>?) = signatures.orEmpty().map { MessageDigest.getInstance("SHA-256").digest(it.toByteArray()).joinToString("") { b -> "%02x".format(b) } }.toSet()
        val mineNow = keys(mine?.apkContentsSigners)
        val theirsNow = keys(their.apkContentsSigners)
        val handedOver = !their.hasMultipleSigners() && keys(their.signingCertificateHistory).containsAll(mineNow)
        if (mineNow.isEmpty() || (theirsNow != mineNow && !handedOver)) throw IllegalStateException("the download is not signed by Still")
    }

    // ------------------------------------------------------------ what's new

    private fun notesDir() = File(context.filesDir, "whatsnew/${BuildConfig.VERSION_NAME}")
    private fun notesFile() = File(notesDir(), "whatsnew.json")

    /**
     * This version's What's new: kept on the phone once fetched, else asked
     * from where updates come from (the computer, or Still's releases).
     */
    suspend fun notes(): WhatsNewNotes? = withContext(Dispatchers.IO) {
        if (!notesFile().exists()) runCatching { fetchNotes() }.onFailure { notesDir().deleteRecursively() }
        val notes = runCatching { parseNotes(JSONObject(notesFile().readText())) }.getOrNull()
        withContext(Dispatchers.Main) { hasNotes = notes != null }
        notes
    }

    private fun fetchNotes() {
        val dir = notesDir().apply { mkdirs() }
        val pairing = store.pairing
        val json: JSONObject
        val mediaUrl: (String) -> HttpURLConnection?
        if (pairing != null) {
            val auth = "${pairing.deviceId}.${pairing.secret}"
            val connection = open(pairing.host, pairing.port, "/v1/app/whatsnew", auth)
            try {
                if (connection.responseCode != 200) return
                json = JSONObject(connection.inputStream.bufferedReader().use { it.readText() })
            } finally { connection.disconnect() }
            mediaUrl = { name -> open(pairing.host, pairing.port, "/v1/app/whatsnew/" + Uri.encode(name), auth) }
        } else {
            val releases = JSONArray(fetch(RELEASES, "application/vnd.github+json"))
            val release = (0 until releases.length()).map { releases.getJSONObject(it) }
                .firstOrNull { it.optString("tag_name") == "android-${BuildConfig.VERSION_NAME}" } ?: return
            val assets = release.optJSONArray("assets") ?: return
            val named = (0 until assets.length()).map { assets.getJSONObject(it) }.associateBy { it.optString("name") }
            val note = named["still-android-whatsnew.json"] ?: return
            json = JSONObject(fetch(note.getString("browser_download_url"), "application/json"))
            mediaUrl = { name -> named["whatsnew-$name"]?.let { public(it.getString("browser_download_url")) } }
        }
        // Only the notes for the version that runs here.
        if (json.optString("versionName", json.optString("version")) != BuildConfig.VERSION_NAME) return
        for (list in listOf("new", "changed")) {
            val items = json.optJSONArray(list) ?: continue
            for (i in 0 until items.length()) {
                val name = items.getJSONObject(i).optJSONObject("media")?.optString("src").orEmpty()
                if (!Regex("[A-Za-z0-9][A-Za-z0-9._-]*").matches(name)) continue
                val connection = mediaUrl(name) ?: continue
                try {
                    if (connection.responseCode == 200) connection.inputStream.use { input -> File(dir, name).outputStream().use { input.copyTo(it) } }
                } finally { connection.disconnect() }
            }
        }
        File(dir, "whatsnew.json.part").apply { writeText(json.toString()) }.renameTo(notesFile())
        // Older versions' notes go.
        notesDir().parentFile?.listFiles()?.filter { it.name != BuildConfig.VERSION_NAME }?.forEach { it.deleteRecursively() }
    }

    private fun parseNotes(json: JSONObject): WhatsNewNotes {
        fun items(key: String) = json.optJSONArray(key)?.let { list ->
            (0 until list.length()).map { list.getJSONObject(it) }.map { o ->
                val media = o.optJSONObject("media")?.let { m ->
                    File(notesDir(), m.optString("src")).takeIf { m.optString("src").isNotBlank() && it.exists() }?.let {
                        WhatsNewMedia(it, m.optString("alt"), m.optString("kind") == "video")
                    }
                }
                val localized = o.optJSONObject(context.resources.configuration.locales[0].language)
                fun word(key: String) = localized?.optString(key, o.optString(key)) ?: o.optString(key)
                WhatsNewItem(word("title"), word("line"), word("was"), word("now"), media, o.optString("demo"))
            }.filter { it.title.isNotBlank() }
        }.orEmpty()
        return WhatsNewNotes(json.optString("version", BuildConfig.VERSION_NAME), json.optString("summary"), items("new"), items("changed"), items("removed"))
    }

    // ------------------------------------------------------------ going back

    private val previousApk get() = File(context.filesDir, "previous.apk")
    private val previousNote get() = File(context.filesDir, "previous.json")

    private fun readPrevious(): Pair<Int, String>? = runCatching {
        val json = JSONObject(previousNote.readText())
        (json.getInt("versionCode") to json.getString("versionName")).takeIf { it.first < BuildConfig.VERSION_CODE && previousApk.exists() }
    }.getOrNull()

    /** Keeps the running build before it is replaced (once per version). */
    private fun keepPrevious() {
        val kept = runCatching { JSONObject(previousNote.readText()).getInt("versionCode") }.getOrNull()
        if (kept == BuildConfig.VERSION_CODE && previousApk.exists()) return
        runCatching {
            val partial = File(previousApk.path + ".part")
            File(context.applicationInfo.sourceDir).inputStream().use { input -> partial.outputStream().use { input.copyTo(it) } }
            partial.renameTo(previousApk)
            previousNote.writeText(JSONObject().put("versionCode", BuildConfig.VERSION_CODE).put("versionName", BuildConfig.VERSION_NAME).toString())
        }
    }

    /**
     * Android only installs an older build once Still is removed, so going
     * back means: save the kept build to Downloads, remove Still, open the
     * file. Returns the file's name in Downloads.
     */
    suspend fun saveBack(): String? = withContext(Dispatchers.IO) {
        val (_, name) = previous ?: return@withContext null
        val file = "Still-$name.apk"
        runCatching {
            val resolver = context.contentResolver
            val values = ContentValues().apply {
                put(MediaStore.Downloads.DISPLAY_NAME, file)
                put(MediaStore.Downloads.MIME_TYPE, "application/vnd.android.package-archive")
                put(MediaStore.Downloads.IS_PENDING, 1)
            }
            val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: return@runCatching null
            resolver.openOutputStream(uri)?.use { out -> previousApk.inputStream().use { it.copyTo(out) } }
            resolver.update(uri, ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }, null, null)
            file
        }.getOrNull()
    }

    private fun commit(release: Release) {
        val file = fileFor(release)
        if (!file.exists()) { installing = false; return }
        installing = true
        val installer = context.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
            setAppPackageName(context.packageName)
            setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
            // Still becomes the one that updates Still, so later updates need no confirmation.
            if (Build.VERSION.SDK_INT >= 34) setRequestUpdateOwnership(true)
            setInstallReason(android.content.pm.PackageManager.INSTALL_REASON_USER)
        }
        val id = installer.createSession(params)
        installer.openSession(id).use { session ->
            session.openWrite("still.apk", 0, file.length()).use { out ->
                file.inputStream().use { it.copyTo(out) }
                session.fsync(out)
            }
            val result = Intent(context, InstallResult::class.java).putExtra("version", release.versionName)
            val pending = PendingIntent.getBroadcast(context, id, result, PendingIntent.FLAG_MUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            session.commit(pending.intentSender)
        }
    }

    internal fun finished(message: String?) {
        installing = false
        chosen = null
        progress = null
        problem = message
    }

    /** Android wants a confirmation: on screen if Still is open, else as a notification to tap. */
    internal fun confirm(confirm: Intent, version: String) {
        installing = false
        progress = null
        if (visible) {
            context.startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            return
        }
        if (Build.VERSION.SDK_INT >= 33 && context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return
        val manager = context.getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel("updates", context.getString(R.string.update_channel), NotificationManager.IMPORTANCE_LOW))
        val tap = PendingIntent.getActivity(context, 1, confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        manager.notify(1, android.app.Notification.Builder(context, "updates")
            .setSmallIcon(R.drawable.ic_launcher_mono)
            .setContentTitle(context.getString(R.string.update_ready))
            .setContentText(context.getString(R.string.update_tap, version))
            .setContentIntent(tap)
            .setAutoCancel(true)
            .build())
    }

    private fun open(host: String, port: Int, path: String, auth: String): HttpURLConnection =
        (URL("https://$host:$port$path").openConnection() as HttpURLConnection).apply {
            connectTimeout = 12000
            readTimeout = 60000
            setRequestProperty("Authorization", "Bearer $auth")
        }

    companion object {
        /** Still's own release source, for phones without a computer. */
        private const val RELEASES = "https://api.github.com/repos/Hot-Sweeper/still-browser/releases?per_page=30"

        /** Every six hours on Wi-Fi, even when Still is closed. */
        fun schedule(context: Context) {
            val request = PeriodicWorkRequestBuilder<UpdateWorker>(6, TimeUnit.HOURS, 1, TimeUnit.HOURS)
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.UNMETERED).setRequiresBatteryNotLow(true).build())
                .build()
            WorkManager.getInstance(context).enqueueUniquePeriodicWork("still-update", ExistingPeriodicWorkPolicy.UPDATE, request)
        }
    }
}

/** The background check: newest build from the computer, installed while Still is closed. */
class UpdateWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val app = applicationContext as? StillApp ?: return Result.success()
        withContext(Dispatchers.Main) { app.updater.updateQuietly() }
        return Result.success()
    }
}

/**
 * The Update button's download and install, as a foreground worker: it goes
 * on when you leave Still, with a quiet notification showing how far it is,
 * and installs as soon as the build is checked.
 */
class UpdateNowWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    private fun info(done: Float?): ForegroundInfo {
        val app = applicationContext
        val manager = app.getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel("updates", app.getString(R.string.update_channel), NotificationManager.IMPORTANCE_LOW))
        val version = (app as? StillApp)?.updater?.let { it.chosen ?: it.available }?.versionName.orEmpty()
        val notification = android.app.Notification.Builder(app, "updates")
            .setSmallIcon(R.drawable.ic_launcher_mono)
            .setContentTitle(app.getString(R.string.update_fetching, version))
            .setProgress(100, ((done ?: 0f) * 100).toInt(), done == null)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .build()
        return if (Build.VERSION.SDK_INT >= 29) ForegroundInfo(NOTIFICATION, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        else ForegroundInfo(NOTIFICATION, notification)
    }

    override suspend fun getForegroundInfo(): ForegroundInfo = info(null)

    override suspend fun doWork(): Result {
        val app = applicationContext as? StillApp ?: return Result.success()
        runCatching { setForeground(info(null)) }
        val manager = applicationContext.getSystemService(NotificationManager::class.java)
        var shown = -1
        withContext(Dispatchers.Main) {
            app.updater.installNow { done ->
                val percent = (done * 100).toInt()
                if (percent != shown) { shown = percent; runCatching { manager.notify(NOTIFICATION, info(done).notification) } }
            }
        }
        return Result.success()
    }

    private companion object { const val NOTIFICATION = 2 }
}

/** Android's answer about an update: confirm it, or what went wrong. */
class InstallResult : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val updater = runCatching { StillApp.instance.updater }.getOrNull() ?: return
        when (intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                val confirm = intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java) ?: return
                updater.confirm(confirm, intent.getStringExtra("version").orEmpty())
            }
            PackageInstaller.STATUS_SUCCESS -> updater.finished(null)
            else -> updater.finished(intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: "Android said no")
        }
    }
}

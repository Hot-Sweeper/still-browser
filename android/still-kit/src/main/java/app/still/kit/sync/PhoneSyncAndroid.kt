// Still sync on Android: where PhoneSync lives in an app (plans/HOME-SYNC.md, Phones).
// - KeystoreBox: the device's secret keys sealed with an AES-256-GCM key that never leaves
//   the Android Keystore (Ed25519 and X25519 themselves are not Keystore keys on every phone).
// - Tailnet: the tailnet suffix from the VPN's search domains, so a person types only the
//   computer's name ("ares"). A help, never a check: Android does not say whose VPN it is.
// - StillPhoneSync: one PhoneSync per app process, its settings kept for the job, its files in
//   the no backup folder, which never moves to another phone.
// - SyncJob: a JobScheduler job every 6 hours with any network and the battery not low,
//   scheduled only while Home is on or a Disconnect is still to tell (and cancelled after), so a
//   phone with Home off is quiet in the background. No WorkManager, no new dependency.
package app.still.kit.sync

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Build
import android.provider.Settings
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Log
import app.still.kit.packs.Json
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Sealed with a Keystore AES key: 12 bytes of IV, then the ciphertext and its tag. */
class KeystoreBox(private val alias: String = "still-sync-device") : SecretBox {
    /**
     * The key, or null when the Keystore says there is none under this name. getKey is the call
     * that tells the two apart: null only for "not found", an exception for a Keystore that does
     * not answer (containsAlias and getEntry read both as "not there").
     */
    private fun existing(): SecretKey? = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }.getKey(alias, null) as? SecretKey

    private fun key(): SecretKey {
        existing()?.let { return it }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        gen.init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setKeySize(256).build())
        return gen.generateKey()
    }

    override fun seal(plain: ByteArray): ByteArray {
        val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, key()) }
        return c.iv + c.doFinal(plain)
    }

    /** Never makes a key: without one these bytes are from another phone ([KeysGone]). Whatever else the Keystore throws passes on: not now. */
    override fun open(sealed: ByteArray): ByteArray {
        if (sealed.size < 28) throw KeysGone("damaged")
        val k = existing() ?: throw KeysGone("no key in this phone's Keystore")
        val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.DECRYPT_MODE, k, GCMParameterSpec(128, sealed, 0, 12)) }
        return try { c.doFinal(sealed, 12, sealed.size - 12) } catch (e: javax.crypto.AEADBadTagException) { throw KeysGone("sealed with another key", e) }
    }
}

object Tailnet {
    /**
     * "tail1234.ts.net" from the search domains of a VPN, or null (no VPN, no such domain, or two
     * that differ). Whose VPN it is Android keeps to itself: the owner's uid is cleared and the
     * session's name left out for every other app. So any VPN can name a tailnet here, and this
     * is only a suggestion: the Connect sheet shows the whole address it led to, and the six
     * digits on both screens are the check.
     */
    fun suffix(context: Context): String? = try {
        val cm = context.getSystemService(ConnectivityManager::class.java)
        @Suppress("DEPRECATION")
        SyncAddress.suffix(cm.allNetworks
            .filter { cm.getNetworkCapabilities(it)?.hasTransport(NetworkCapabilities.TRANSPORT_VPN) == true }
            .mapNotNull { cm.getLinkProperties(it)?.domains })
    } catch (_: Exception) { null }
}

/** One PhoneSync per app process: the Devices group, the app's start and the job share it. */
object StillPhoneSync {
    private const val JOB_ID = 0x5711
    private const val EVERY_MS = 6 * 60 * 60 * 1000L
    private val packsListeners = LinkedHashSet<() -> Unit>()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)

    /** Android 13 and newer; below that the Devices group says so and stays off. */
    val supported get() = Build.VERSION.SDK_INT >= 33

    /** "Still Music on Pixel 9" (still_sync_device_name): the phone's own name where the person set one. */
    fun deviceName(context: Context, appName: String): String {
        val phone = runCatching { Settings.Global.getString(context.contentResolver, Settings.Global.DEVICE_NAME) }.getOrNull()?.takeIf { it.isNotBlank() } ?: Build.MODEL
        return context.getString(app.still.kit.R.string.still_sync_device_name, appName, phone).take(80)
    }

    private fun dir(context: Context) = syncFolder(context.filesDir, context.noBackupFilesDir)
    private var one: PhoneSyncHolder? = null

    @Synchronized
    private fun holder(ctx: Context) = one ?: PhoneSyncHolder({ Log.w("StillSync", "Sync is not available: " + failureWords(it)) }) { config, approvals, settings -> open(ctx, config, approvals, settings) }.also { one = it }

    /** The device's keys could not be opened when last asked, and may be later (a busy Keystore): ask [get] again. */
    fun later(context: Context) = supported && holder(context.applicationContext).later

    /**
     * The app's PhoneSync. null below Android 13, and while the Keystore cannot seal or open its
     * keys ([later]: ask again; the sealed keys stay as they are). [app]: its id ("still-music");
     * [appName]: how other devices list it. [contract]: the app's contract: only the settings it
     * names and does not mark local sync, none without it. [localSettings]: more keys that stay
     * on this phone. [approvals]: this phone's module approvals, pack id to fingerprint. Asked
     * again, or after the periodic job made the instance, what is said here counts from now on.
     */
    fun get(context: Context, app: String, appName: String, localSettings: List<String> = emptyList(), approvals: () -> Map<String, String> = { emptyMap() }, settings: SyncedSettings? = null, contract: Map<String, Any?>? = null): PhoneSync? {
        if (!supported) return null
        val ctx = context.applicationContext
        // A Keystore that cannot be opened (a broken phone, Robolectric) leaves sync off, never the app down.
        return holder(ctx).app(PhoneSyncConfig(dir(ctx), File(ctx.filesDir, "packs"), app, deviceName(ctx, appName), "phone", localSettings, contract), appName, approvals, settings)
    }

    /** From what the app said last: the job in a process the app did not start. */
    fun saved(context: Context): PhoneSync? {
        if (!supported) return null
        val ctx = context.applicationContext
        return holder(ctx).job(dir(ctx), File(ctx.filesDir, "packs")) { deviceName(ctx, it) }
    }

    private fun open(ctx: Context, config: PhoneSyncConfig, approvals: (() -> Map<String, String>)?, settings: SyncedSettings?): PhoneSync {
        val s = PhoneSync(config, KeystoreBox(), approvals = approvals, tailnet = { Tailnet.suffix(ctx) }, settings = settings, folderContext = Dispatchers.Main, testHosts = debugHosts)
        s.onPacks = { synchronized(packsListeners) { packsListeners.toList() }.forEach { runCatching { it() } } }
        // The job runs only while there is something for it.
        scope.launch { s.status.map { it.job }.distinctUntilChanged().collect { schedule(ctx, it) } }
        return s
    }

    /** The app's engine reads the packs folder again when sync changed it (StillPacks.reload). */
    fun onPacks(fn: () -> Unit): () -> Unit {
        synchronized(packsListeners) { packsListeners += fn }
        return { synchronized(packsListeners) { packsListeners -= fn } }
    }

    fun schedule(context: Context, on: Boolean) {
        val js = context.getSystemService(JobScheduler::class.java) ?: return
        if (!on) { js.cancel(JOB_ID); return }
        if (js.getPendingJob(JOB_ID) != null) return
        js.schedule(JobInfo.Builder(JOB_ID, ComponentName(context, SyncJob::class.java))
            .setPeriodic(EVERY_MS, EVERY_MS / 4)
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
            .setRequiresBatteryNotLow(true)
            .build())
    }
}

/** The periodic sync: a Disconnect still to tell, then one round with every connected device while Home is on. */
class SyncJob : JobService() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    override fun onStartJob(params: JobParameters): Boolean {
        val sync = StillPhoneSync.saved(this)
        // The Keystore does not answer now: the next round tries again.
        if (sync == null && StillPhoneSync.later(this)) return false
        if (sync == null || !sync.status.value.job) { StillPhoneSync.schedule(this, false); return false }
        scope.launch {
            runCatching { sync.runJob() }
            jobFinished(params, false)
        }
        return true
    }

    override fun onStopJob(params: JobParameters): Boolean {
        scope.coroutineContext[kotlinx.coroutines.Job]?.cancel()
        return true
    }
}

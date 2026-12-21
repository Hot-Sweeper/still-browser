// The six sounds a pack may bring (PACK-FORMAT.md, Sounds): silent by default, heard once the
// person turns a pack's Sounds part on. They play from the places that already answer in the
// hand (Tactile.play, the toasts), so an app does nothing for them. Quiet while anything
// plays, in Do Not Disturb, on silent or vibrate, in a call and while the app is not in
// front. One at a time, at half volume. The web's StillUI.sounds.
package app.still.kit

import android.app.ActivityManager
import android.app.NotificationManager
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.SoundPool
import android.os.SystemClock
import app.still.kit.packs.Look
import app.still.kit.packs.PackZip
import app.still.kit.packs.StillPacks
import java.io.File
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors

/** Which moment a tap is, and which of two at once is heard. Plain values, tested on the JVM. */
internal object Moments {
    /** The moment a control's answer stands for, or null: a plain press makes no sound. */
    fun of(tap: Tap): String? = when (tap) {
        Tap.On -> "toggle-on"
        Tap.Off -> "toggle-off"
        Tap.Tick, Tap.Segment, Tap.Arm, Tap.Long, Tap.Lift -> "tick"
        Tap.Confirm -> "confirm"
        Tap.Reject -> "error"
        Tap.None, Tap.Press, Tap.Disarm -> null
    }

    private val RANK = mapOf("tick" to 0, "toast" to 1, "toggle-on" to 2, "toggle-off" to 2, "confirm" to 2, "error" to 3)
    /** A press that also shows a toast makes one sound, the one that says more. */
    fun heard(moment: String, now: Long, last: String?, lastAt: Long): Boolean =
        last == null || now - lastAt !in 0 until 60 || RANK.getValue(moment) > RANK.getValue(last)

    /** When nothing may be heard. [filter]: NotificationManager's interruption filter; [front]: the app is the one in use. */
    fun quiet(music: Boolean, ringer: Int, filter: Int, call: Boolean, front: Boolean): Boolean =
        music || call || !front || ringer != AudioManager.RINGER_MODE_NORMAL ||
            (filter != NotificationManager.INTERRUPTION_FILTER_ALL && filter != NotificationManager.INTERRUPTION_FILTER_UNKNOWN)
}

object Sounds {
    private class Loaded(val pool: SoundPool, val ids: Map<String, Int>, val ready: MutableSet<Int>)
    @Volatile private var loaded: Loaded? = null
    @Volatile private var context: Context? = null
    @Volatile private var quietFn: (() -> Boolean)? = null
    private var last: String? = null
    private var lastAt = 0L
    // Reading files and asking the system never hold up a frame.
    private val worker = Executors.newSingleThreadExecutor { r -> Thread(r, "still-sounds").apply { isDaemon = true } }

    /** The app knows better when to be quiet (a call of its own, a video about to start): true keeps every sound silent. */
    fun quietWhen(fn: (() -> Boolean)?) { quietFn = fn }

    /** The sounds in use now, from [engine]; PacksState calls it on every change. */
    internal fun load(context: Context, engine: StillPacks) {
        val files = Look.SOUND_MOMENTS.mapNotNull { m -> engine.sound(m)?.let { m to it } }
        if (files.isEmpty() && loaded == null) return
        this.context = context.applicationContext
        worker.execute {
            val was = loaded
            loaded = if (files.isEmpty()) null else runCatching {
                val dir = File(context.cacheDir, "still-pack-sounds").apply { mkdirs() }
                val pool = SoundPool.Builder().setMaxStreams(1).setAudioAttributes(
                    AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANCE_SONIFICATION).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build(),
                ).build()
                val ready = ConcurrentHashMap.newKeySet<Int>()
                pool.setOnLoadCompleteListener { _, id, status -> if (status == 0) ready += id }
                val names = HashSet<String>()
                val ids = files.associate { (m, s) ->
                    val f = File(dir, "${PackZip.sha256(s.bytes).take(24)}.${if (s.opus) "opus" else "ogg"}")
                    names += f.name
                    if (!f.isFile) f.writeBytes(s.bytes)
                    m to pool.load(f.path, 1)
                }
                dir.listFiles()?.forEach { if (it.name !in names) it.delete() }
                Loaded(pool, ids, ready)
            }.getOrNull()
            was?.pool?.release()
        }
    }

    /** One of the six moments (Look.SOUND_MOMENTS). Nothing happens when no pack brings it, or now is no time for sound. */
    fun play(moment: String) {
        val set = loaded ?: return
        val id = set.ids[moment] ?: return
        val now = SystemClock.uptimeMillis()
        synchronized(this) {
            if (!Moments.heard(moment, now, last, lastAt)) return
            last = moment
            lastAt = now
        }
        worker.execute { if (id in set.ready && !quiet()) runCatching { set.pool.play(id, .5f, .5f, 1, 0, 1f) } }
    }

    private fun quiet(): Boolean = runCatching {
        val c = context ?: return true
        if (quietFn?.invoke() == true) return true
        val audio = c.getSystemService(AudioManager::class.java)
        val me = ActivityManager.RunningAppProcessInfo().also { ActivityManager.getMyMemoryState(it) }
        Moments.quiet(
            audio.isMusicActive, audio.ringerMode, c.getSystemService(NotificationManager::class.java).currentInterruptionFilter,
            audio.mode != AudioManager.MODE_NORMAL, me.importance <= ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND,
        )
    }.getOrDefault(true)
}

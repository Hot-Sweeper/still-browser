package app.still.browser.ui

import app.still.kit.*

import android.app.Activity
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.Surface
import android.view.SurfaceControl
import android.view.SurfaceView
import android.view.View
import android.view.ViewGroup
import java.util.WeakHashMap

/**
 * Still moves at the screen's full rate (120 Hz on the Pixel) while you touch
 * it, a page scrolls or a fling coasts, and lets the display slow down again
 * once everything is still, which is where the battery is saved.
 *
 * Android picks the rate from what windows ask for. Left alone, Still's window
 * asks for nothing and the pages (Gecko draws them into a SurfaceView of its
 * own) ask for nothing either, so once the finger lifts a fling or a landing
 * animation can drop to 60. While in motion, both ask for the highest rate the
 * screen offers at its current size; 1.2 s after the last movement they stop.
 */
object Smooth {
    private const val HOLD_MS = 1200L
    // New page surfaces (another slot, a page coming back) are looked for at most this often.
    private const val LOOK_MS = 300L

    private val handler = Handler(Looper.getMainLooper())
    private var activity: Activity? = null
    private var rate = 0f
    private var fast = false
    private var lookedAt = 0L
    private val voted = WeakHashMap<SurfaceControl, Unit>()
    private val calm = Runnable { slow() }

    fun attach(activity: Activity) {
        this.activity = activity
        rate = highestRate(activity)
    }

    fun detach(activity: Activity) {
        if (this.activity !== activity) return
        slow()
        this.activity = null
    }

    /** Something is moving: keep the full rate for a moment longer. Main thread only. */
    fun moving() {
        val root = activity?.window?.peekDecorView() ?: return
        if (rate <= 0f) return
        val now = SystemClock.uptimeMillis()
        if (!fast) {
            fast = true
            setViews(root, rate)
            lookedAt = 0L
        }
        if (now - lookedAt >= LOOK_MS) {
            lookedAt = now
            surfaces(root).forEach { vote(it, rate) }
        }
        handler.removeCallbacks(calm)
        handler.postDelayed(calm, HOLD_MS)
    }

    private fun slow() {
        handler.removeCallbacks(calm)
        if (!fast) return
        fast = false
        activity?.window?.peekDecorView()?.let { setViews(it, Float.NaN) }
        voted.keys.toList().forEach { vote(it, 0f) }
        voted.clear()
    }

    /** The fastest rate the screen offers at the size it is set to now. */
    private fun highestRate(activity: Activity): Float {
        val display = activity.display ?: return 0f
        val now = display.mode
        return display.supportedModes
            .filter { it.physicalWidth == now.physicalWidth && it.physicalHeight == now.physicalHeight }
            .maxOfOrNull { it.refreshRate } ?: now.refreshRate
    }

    // Compose draws Still's own controls (the bar, sheets) in ordinary views; a
    // view's wish counts for the frames it draws. NaN goes back to the default.
    private fun setViews(view: View, value: Float) {
        if (Build.VERSION.SDK_INT < 35) return
        val wish = if (value.isNaN()) View.REQUESTED_FRAME_RATE_CATEGORY_DEFAULT else value
        fun walk(v: View) {
            if (v !is SurfaceView) runCatching { v.requestedFrameRate = wish }
            if (v is ViewGroup) for (i in 0 until v.childCount) walk(v.getChildAt(i))
        }
        walk(view)
    }

    private fun surfaces(view: View): List<SurfaceControl> {
        val found = mutableListOf<SurfaceControl>()
        fun walk(v: View) {
            if (v is SurfaceView) v.surfaceControl?.takeIf { it.isValid }?.let(found::add)
            if (v is ViewGroup) for (i in 0 until v.childCount) walk(v.getChildAt(i))
        }
        walk(view)
        return found
    }

    private fun vote(surface: SurfaceControl, value: Float) {
        if (value > 0f && surface in voted) return
        if (!surface.isValid) { voted.remove(surface); return }
        runCatching {
            SurfaceControl.Transaction()
                .setFrameRate(surface, value, Surface.FRAME_RATE_COMPATIBILITY_DEFAULT, Surface.CHANGE_FRAME_RATE_ONLY_IF_SEAMLESS)
                .apply()
            if (value > 0f) voted[surface] = Unit
        }
    }
}

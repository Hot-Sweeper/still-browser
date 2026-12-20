package app.still.browser.ui

import android.os.Build
import android.os.VibrationAttributes
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.view.HapticFeedbackConstants
import android.view.View
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalView

/**
 * Fine haptics for gestures that follow the finger: Android's composition
 * primitives at a chosen strength (0..1), so a pull can grow heavier as it
 * goes. Phones without them get the nearest plain tick. Touch feedback off
 * in the system settings turns these off too.
 *
 * Every new vibration cuts off the one still playing, so a quick swipe used
 * to lose its click: the faint notch of the very next frame replaced it
 * before it could be felt. [Pulse] keeps one shared account of what is
 * playing: a weaker feel never cuts a stronger one short, and notches are
 * spaced so a fast pull gives a run of distinct notches, not a buzz that
 * cancels itself.
 */
class Feel(private val view: View) {
    private val vibrator: Vibrator? = runCatching { view.context.getSystemService(VibratorManager::class.java)?.defaultVibrator }.getOrNull()
    private val fine = vibrator?.areAllPrimitivesSupported(
        VibrationEffect.Composition.PRIMITIVE_LOW_TICK,
        VibrationEffect.Composition.PRIMITIVE_TICK,
        VibrationEffect.Composition.PRIMITIVE_CLICK,
    ) == true
    private val lengths: IntArray = if (fine) runCatching {
        vibrator!!.getPrimitiveDurations(
            VibrationEffect.Composition.PRIMITIVE_LOW_TICK,
            VibrationEffect.Composition.PRIMITIVE_TICK,
            VibrationEffect.Composition.PRIMITIVE_CLICK,
        )
    }.getOrDefault(IntArray(3)) else IntArray(3)

    /** The faintest tick: one notch of tension. */
    fun notch(strength: Float) = play(Pulse.NOTCH, VibrationEffect.Composition.PRIMITIVE_LOW_TICK, strength, Haptic.TICK)

    /** A tick: something gave way or settled. */
    fun tick(strength: Float = 0.5f) = play(Pulse.TICK, VibrationEffect.Composition.PRIMITIVE_TICK, strength, HapticFeedbackConstants.KEYBOARD_TAP)

    /** A click: a threshold crossed, the gesture will now complete. */
    fun click(strength: Float = 0.7f) = play(Pulse.CLICK, VibrationEffect.Composition.PRIMITIVE_CLICK, strength, HapticFeedbackConstants.CONTEXT_CLICK)

    private fun play(rank: Int, primitive: Int, strength: Float, fallback: Int) {
        if (!Pulse.claim(rank, lengths[rank].takeIf { it > 0 } ?: Pulse.DEFAULT_MS)) return
        val v = vibrator
        if (!fine || v == null || !view.isHapticFeedbackEnabled) { view.performHapticFeedback(fallback); return }
        val effect = VibrationEffect.startComposition().addPrimitive(primitive, strength.coerceIn(0.05f, 1f)).compose()
        if (Build.VERSION.SDK_INT >= 33) v.vibrate(effect, VibrationAttributes.createForUsage(VibrationAttributes.USAGE_TOUCH))
        else v.vibrate(effect)
    }
}

/**
 * What the motor is playing right now, shared by every [Feel] and [Haptic]
 * in the app (they all drive the one motor). Main thread only.
 */
internal object Pulse {
    const val NOTCH = 0
    const val TICK = 1
    const val CLICK = 2
    /** A primitive's length when the phone does not say. */
    const val DEFAULT_MS = 20
    /** Time the motor needs after a feel before the next one reads as separate. */
    private const val SETTLE_MS = 14L
    /** Fewest ms between two notches. */
    private const val NOTCH_GAP_MS = 34L

    private var until = 0L
    private var rank = -1
    private var lastNotch = 0L

    /** Whether a feel of [want] strength may play now; if so it is booked for [ms]. */
    fun claim(want: Int, ms: Int): Boolean {
        val now = android.os.SystemClock.uptimeMillis()
        if (now < until && want < rank) return false
        if (want == NOTCH) {
            if (now - lastNotch < NOTCH_GAP_MS) return false
            lastNotch = now
        }
        until = now + ms + SETTLE_MS
        rank = want
        return true
    }
}

@Composable
fun rememberFeel(): Feel {
    val view = LocalView.current
    return remember(view) { Feel(view) }
}

/**
 * The answer for each kind of control (still-ecosystem DESIGN.md, Haptics):
 * every control you touch answers in the hand. Always the system's own
 * haptic constants, never a raw vibration, so the system's touch feedback
 * setting turns them off.
 */
object Haptic {
    /** A button or row: a light tap as it is pressed. */
    fun tap(view: View) { Pulse.claim(Pulse.TICK, Pulse.DEFAULT_MS); view.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY) }
    /**
     * A switch: Android's own on and off feel (API 34+), a context click
     * below. Never CLOCK_TICK: Pixels play it faintly or not at all.
     */
    fun toggle(view: View, on: Boolean) {
        Pulse.claim(Pulse.CLICK, Pulse.DEFAULT_MS)
        view.performHapticFeedback(if (Build.VERSION.SDK_INT >= 34) (if (on) HapticFeedbackConstants.TOGGLE_ON else HapticFeedbackConstants.TOGGLE_OFF) else HapticFeedbackConstants.CONTEXT_CLICK)
    }
    /** Segments, swatches, pickers, a switch's middle: a tick on each change. */
    fun segment(view: View) { Pulse.claim(Pulse.TICK, Pulse.DEFAULT_MS); view.performHapticFeedback(TICK) }
    /** The tick every phone plays clearly. */
    val TICK get() = if (Build.VERSION.SDK_INT >= 34) HapticFeedbackConstants.SEGMENT_TICK else HapticFeedbackConstants.CONTEXT_CLICK
    /** A confirmed action (closing, deleting): a confirm. */
    fun confirm(view: View) { Pulse.claim(Pulse.CLICK, Pulse.DEFAULT_MS); view.performHapticFeedback(HapticFeedbackConstants.CONFIRM) }
    /** A gesture that will now complete on release (a sheet flicked open): its threshold feel. */
    fun threshold(view: View) {
        Pulse.claim(Pulse.CLICK, Pulse.DEFAULT_MS)
        view.performHapticFeedback(if (Build.VERSION.SDK_INT >= 34) HapticFeedbackConstants.GESTURE_THRESHOLD_ACTIVATE else HapticFeedbackConstants.CONTEXT_CLICK)
    }
    /** A gesture pulled back below its threshold before release. */
    fun disarm(view: View) {
        Pulse.claim(Pulse.TICK, Pulse.DEFAULT_MS)
        view.performHapticFeedback(if (Build.VERSION.SDK_INT >= 34) HapticFeedbackConstants.GESTURE_THRESHOLD_DEACTIVATE else HapticFeedbackConstants.VIRTUAL_KEY)
    }
}

/** A light tap the moment [pressed] turns on (buttons and rows). */
@Composable
fun PressTap(pressed: Boolean, enabled: Boolean = true) {
    val view = LocalView.current
    androidx.compose.runtime.LaunchedEffect(pressed) { if (pressed && enabled) Haptic.tap(view) }
}


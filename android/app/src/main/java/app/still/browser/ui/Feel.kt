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
 */
class Feel(private val view: View) {
    private val vibrator: Vibrator? = runCatching { view.context.getSystemService(VibratorManager::class.java)?.defaultVibrator }.getOrNull()
    private val fine = vibrator?.areAllPrimitivesSupported(
        VibrationEffect.Composition.PRIMITIVE_LOW_TICK,
        VibrationEffect.Composition.PRIMITIVE_TICK,
        VibrationEffect.Composition.PRIMITIVE_CLICK,
    ) == true

    /** The faintest tick: one notch of tension. */
    fun notch(strength: Float) = play(VibrationEffect.Composition.PRIMITIVE_LOW_TICK, strength, Haptic.TICK)

    /** A tick: something gave way or settled. */
    fun tick(strength: Float = 0.5f) = play(VibrationEffect.Composition.PRIMITIVE_TICK, strength, HapticFeedbackConstants.KEYBOARD_TAP)

    /** A click: a threshold crossed, the gesture will now complete. */
    fun click(strength: Float = 0.7f) = play(VibrationEffect.Composition.PRIMITIVE_CLICK, strength, HapticFeedbackConstants.CONTEXT_CLICK)

    private fun play(primitive: Int, strength: Float, fallback: Int) {
        val v = vibrator
        if (!fine || v == null || !view.isHapticFeedbackEnabled) { view.performHapticFeedback(fallback); return }
        val effect = VibrationEffect.startComposition().addPrimitive(primitive, strength.coerceIn(0.05f, 1f)).compose()
        if (Build.VERSION.SDK_INT >= 33) v.vibrate(effect, VibrationAttributes.createForUsage(VibrationAttributes.USAGE_TOUCH))
        else v.vibrate(effect)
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
    fun tap(view: View) { view.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY) }
    /**
     * A switch: Android's own on and off feel (API 34+), a context click
     * below. Never CLOCK_TICK: Pixels play it faintly or not at all.
     */
    fun toggle(view: View, on: Boolean) {
        view.performHapticFeedback(if (Build.VERSION.SDK_INT >= 34) (if (on) HapticFeedbackConstants.TOGGLE_ON else HapticFeedbackConstants.TOGGLE_OFF) else HapticFeedbackConstants.CONTEXT_CLICK)
    }
    /** Segments, swatches, pickers, a switch's middle: a tick on each change. */
    fun segment(view: View) { view.performHapticFeedback(TICK) }
    /** The tick every phone plays clearly. */
    val TICK get() = if (Build.VERSION.SDK_INT >= 34) HapticFeedbackConstants.SEGMENT_TICK else HapticFeedbackConstants.CONTEXT_CLICK
    /** A confirmed action (closing, deleting): a confirm. */
    fun confirm(view: View) { view.performHapticFeedback(HapticFeedbackConstants.CONFIRM) }
}

/** A light tap the moment [pressed] turns on (buttons and rows). */
@Composable
fun PressTap(pressed: Boolean, enabled: Boolean = true) {
    val view = LocalView.current
    androidx.compose.runtime.LaunchedEffect(pressed) { if (pressed && enabled) Haptic.tap(view) }
}


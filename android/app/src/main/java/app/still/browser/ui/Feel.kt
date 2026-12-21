package app.still.browser.ui

import android.os.Build
import android.view.HapticFeedbackConstants
import android.view.View
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalView

/**
 * Haptics for gestures that follow the finger, on the system's own haptic
 * constants (still-ecosystem DESIGN.md, Haptics): never a raw vibration,
 * never a buzz while dragging, and the system's touch feedback setting
 * turns them off. A gesture ticks when something settles, taps firmer when
 * its threshold arms (and again if it disarms), and a hold that fires gives
 * the long press feel.
 *
 * Every new haptic cuts off the one still playing, so [Pulse] keeps one
 * shared account of what is playing: a weaker feel never cuts a stronger
 * one short (a quick swipe keeps its threshold tap).
 */
class Feel(private val view: View) {
    /** Something gave way or settled: a segment tick. */
    fun tick() = play(Pulse.TICK, Haptic.TICK)

    /** A threshold armed, the gesture will now complete on release. */
    fun click() = play(Pulse.CLICK, if (Build.VERSION.SDK_INT >= 34) HapticFeedbackConstants.GESTURE_THRESHOLD_ACTIVATE else HapticFeedbackConstants.CONTEXT_CLICK)

    /** A threshold disarmed: pulled back short of it. */
    fun release() = play(Pulse.CLICK, if (Build.VERSION.SDK_INT >= 34) HapticFeedbackConstants.GESTURE_THRESHOLD_DEACTIVATE else HapticFeedbackConstants.VIRTUAL_KEY)

    /** A hold fired. */
    fun longPress() = play(Pulse.CLICK, HapticFeedbackConstants.LONG_PRESS)

    private fun play(rank: Int, constant: Int) {
        if (Pulse.claim(rank, Pulse.DEFAULT_MS)) view.performHapticFeedback(constant)
    }
}

/**
 * What the motor is playing right now, shared by every [Feel] and [Haptic]
 * in the app (they all drive the one motor). Main thread only.
 */
internal object Pulse {
    const val TICK = 1
    const val CLICK = 2
    /** How long a system haptic plays, near enough. */
    const val DEFAULT_MS = 30

    private var until = 0L
    private var rank = -1

    /** Whether a feel of [want] strength may play now; if so it is booked for [ms]. */
    fun claim(want: Int, ms: Int): Boolean {
        val now = android.os.SystemClock.uptimeMillis()
        if (now < until && want < rank) return false
        until = now + ms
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

/** A plain clickable with no ripple whose light tap comes as the finger goes down. */
fun Modifier.tapClick(enabled: Boolean = true, role: androidx.compose.ui.semantics.Role? = null, onClick: () -> Unit): Modifier = composed {
    val source = remember { androidx.compose.foundation.interaction.MutableInteractionSource() }
    val pressed by source.collectIsPressedAsState()
    PressTap(pressed, enabled)
    clickable(source, null, enabled = enabled, role = role, onClick = onClick)
}

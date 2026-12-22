// The hand's side of every Still app (DESIGN.md, Haptics): every control answers through
// here, with Android's own HapticFeedbackConstants (never a raw vibration), so the
// system's touch feedback setting rules. A pack's feel (light, normal, firm) moves each
// answer one step along the same constants. One account of what the motor plays keeps a
// weaker feel from cutting a stronger one short (a quick swipe keeps its threshold tap).
package app.still.kit

import android.os.Build
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.HapticFeedbackConstants
import android.view.View
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Indication
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.interaction.Interaction
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.PressInteraction
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.Role
import androidx.compose.foundation.clickable as plainClickable
import androidx.compose.foundation.combinedClickable as plainCombinedClickable

/**
 * What a control says through the hand. Never CLOCK_TICK: Android 14 plays it as a texture
 * tick, faint or silent on many phones. Below Android 14 the light ones are CONTEXT_CLICK.
 */
enum class Tap(internal val rank: Int) {
    /** Nothing (a control that did not change anything). */
    None(0),
    /** A button or row press: a light tap (VIRTUAL_KEY). */
    Press(1),
    /** A switch flipped on (TOGGLE_ON on Android 14, CONTEXT_CLICK before). */
    On(2),
    /** A switch flipped off (TOGGLE_OFF on Android 14, CONTEXT_CLICK before). */
    Off(2),
    /** A slider step, a seek mark, a switch's knob crossing the middle (SEGMENT_TICK). */
    Tick(1),
    /** A segment, swatch or picker changed its choice (SEGMENT_TICK). */
    Segment(1),
    /** A threshold armed, or a slider at its end or default: firmer (GESTURE_THRESHOLD_ACTIVATE). */
    Arm(2),
    /** Back under the threshold (GESTURE_THRESHOLD_DEACTIVATE). */
    Disarm(2),
    /** A long press fired, a row lifted (LONG_PRESS). */
    Long(2),
    /** Deleted, downloaded, done (CONFIRM). */
    Confirm(2),
    /** Refused or failed (REJECT). */
    Reject(2),
    /** A grabbed handle lifted (DRAG_START on Android 14, LONG_PRESS before). */
    Lift(2),
}

object Tactile {
    /** Off: the app's own "Feel" setting. The system's touch feedback setting rules as well. */
    @Volatile var enabled: Boolean = true
        set(on) { field = on; Pulse.free() }
    /** The look's feel: light, normal or firm (StillThemed sets it). */
    @Volatile var strength: String = "normal"
    /** Log every haptic (StillHaptic), for debug builds: an emulator cannot vibrate. */
    @Volatile var log: Boolean = false

    /** The constant a [tap] is on this Android version, at [strength]. */
    fun constant(tap: Tap, sdk: Int = Build.VERSION.SDK_INT, strength: String = this.strength): Int {
        val new = sdk >= 34
        val light = if (new) HapticFeedbackConstants.SEGMENT_TICK else HapticFeedbackConstants.CONTEXT_CLICK
        val arm = if (new) HapticFeedbackConstants.GESTURE_THRESHOLD_ACTIVATE else HapticFeedbackConstants.CONTEXT_CLICK
        if (strength == "light") when (tap) {
            Tap.Arm -> return light
            Tap.Long -> return arm
            Tap.Lift -> return HapticFeedbackConstants.LONG_PRESS
            else -> {}
        }
        if (strength == "firm") when (tap) {
            Tap.Press, Tap.Tick, Tap.Segment -> return HapticFeedbackConstants.CONTEXT_CLICK
            Tap.Arm -> return HapticFeedbackConstants.LONG_PRESS
            else -> {}
        }
        return when (tap) {
            Tap.None -> -1
            Tap.Press -> HapticFeedbackConstants.VIRTUAL_KEY
            Tap.On -> if (new) HapticFeedbackConstants.TOGGLE_ON else HapticFeedbackConstants.CONTEXT_CLICK
            Tap.Off -> if (new) HapticFeedbackConstants.TOGGLE_OFF else HapticFeedbackConstants.CONTEXT_CLICK
            Tap.Tick, Tap.Segment -> light
            Tap.Arm -> arm
            Tap.Disarm -> if (new) HapticFeedbackConstants.GESTURE_THRESHOLD_DEACTIVATE else HapticFeedbackConstants.CONTEXT_CLICK
            Tap.Long -> HapticFeedbackConstants.LONG_PRESS
            Tap.Confirm -> HapticFeedbackConstants.CONFIRM
            Tap.Reject -> HapticFeedbackConstants.REJECT
            Tap.Lift -> if (new) HapticFeedbackConstants.DRAG_START else HapticFeedbackConstants.LONG_PRESS
        }
    }

    /** A switch flipping to [on]: Android's own toggle haptics. */
    fun flip(on: Boolean): Tap = if (on) Tap.On else Tap.Off

    /** [sound]: false in a trusted part ([LocalTrusted]), where no pack's sound answers. */
    fun play(view: View?, tap: Tap, sound: Boolean = true) {
        if (view == null || tap == Tap.None) return
        // The sound a pack brings for this moment (Sounds); its own switch, not Haptics'.
        if (sound) Moments.of(tap)?.let { Sounds.play(it) }
        feel(view, tap)
    }

    private fun feel(view: View, tap: Tap) {
        if (!enabled) return
        // Work that ends off the main thread (a download) touches the view there only.
        if (Looper.myLooper() != Looper.getMainLooper()) { view.post { feel(view, tap) }; return }
        if (!Pulse.claim(tap.rank, Pulse.DEFAULT_MS)) return
        val done = view.performHapticFeedback(constant(tap))
        if (log) Log.d("StillHaptic", "$tap performed=$done")
    }

    /** What a tap on a control with this role says (a switch that knows its state says [flip] instead). */
    fun forRole(role: Role?): Tap = when (role) {
        Role.Switch, Role.Checkbox -> Tap.On
        Role.RadioButton, Role.Tab -> Tap.Segment
        else -> Tap.Press
    }
}

/** What the motor is playing right now, shared by every control (they all drive the one motor). Main thread only. */
internal object Pulse {
    /** How long a system haptic plays, near enough. */
    const val DEFAULT_MS = 30
    private var at = 0L
    private var until = 0L
    private var rank = -1

    /**
     * Whether a feel of [want] strength may play now; if so it is booked for [ms]. A clock that
     * went back (a test's fresh clock, never a phone's) finds the motor free.
     */
    fun claim(want: Int, ms: Int, now: Long = SystemClock.uptimeMillis()): Boolean {
        if (now >= at && now < until && want < rank) return false
        at = now
        until = now + ms
        rank = want
        return true
    }

    /** Nothing booked: the feel was just switched (and a test starts with a quiet motor). */
    fun free() { at = 0L; until = 0L; rank = -1 }
}

/** A view's hand, for code that holds no View of its own. */
class Feel(val view: View, private val sound: Boolean = true) {
    fun play(tap: Tap) = Tactile.play(view, tap, sound)
    /** Something gave way or settled. */
    fun tick() = play(Tap.Tick)
    /** A threshold armed: the gesture now completes on release. */
    fun arm() = play(Tap.Arm)
    /** Pulled back short of the threshold. */
    fun disarm() = play(Tap.Disarm)
    /** A hold fired. */
    fun longPress() = play(Tap.Long)
}

@Composable
fun rememberFeel(): Feel {
    val view = LocalView.current
    val sound = !LocalTrusted.current
    return remember(view, sound) { Feel(view, sound) }
}

/**
 * The light tap a button or row gives as the finger lands, not when it lifts: it plays when
 * [source] reports the press, the moment the press shows. Other taps (a switch's toggle, a
 * segment's tick) say what changed, so they stay on the click. Keyboard and TalkBack
 * presses stay silent, as Android's own buttons do.
 */
@Composable
fun tapOnPress(source: MutableInteractionSource, tap: Tap = Tap.Press): MutableInteractionSource {
    if (tap != Tap.Press) return source
    val view = LocalView.current
    return remember(source, view) { TappingSource(source) { Tactile.play(view, Tap.Press) } }
}

/** [inner], with [onPress] played in the same moment a press is reported (no coroutine hop, so never late). */
private class TappingSource(private val inner: MutableInteractionSource, private val onPress: () -> Unit) : MutableInteractionSource by inner {
    override suspend fun emit(interaction: Interaction) {
        if (interaction is PressInteraction.Press) onPress()
        inner.emit(interaction)
    }

    override fun tryEmit(interaction: Interaction): Boolean {
        if (interaction is PressInteraction.Press) onPress()
        return inner.tryEmit(interaction)
    }
}

/** What a click says when it fires: nothing more for a press (its tap came with the press). */
internal fun onClickTap(tap: Tap): Tap = if (tap == Tap.Press) Tap.None else tap

/**
 * Compose's clickable, with the control's haptic: a light tap as the finger presses; a
 * switch's toggle or a choice's tick when the click changes it ([tap] overrides, Tap.None
 * keeps it silent). Import app.still.kit.clickable and every control answers without asking.
 */
@Composable
fun Modifier.clickable(
    enabled: Boolean = true,
    onClickLabel: String? = null,
    role: Role? = null,
    tap: Tap? = null,
    onClick: () -> Unit,
): Modifier = clickable(null, LocalIndication.current, enabled, onClickLabel, role, tap, onClick)

@Composable
fun Modifier.clickable(
    interactionSource: MutableInteractionSource?,
    indication: Indication?,
    enabled: Boolean = true,
    onClickLabel: String? = null,
    role: Role? = null,
    tap: Tap? = null,
    onClick: () -> Unit,
): Modifier {
    val view = LocalView.current
    val sound = !LocalTrusted.current
    val t = tap ?: Tactile.forRole(role)
    val source = tapOnPress(interactionSource ?: remember { MutableInteractionSource() }, t)
    return plainClickable(source, indication, enabled, onClickLabel, role) { Tactile.play(view, onClickTap(t), sound); onClick() }
}

/** Clickable with a long press: a light tap as the finger presses, the long-press tap when it fires. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun Modifier.combinedClickable(
    interactionSource: MutableInteractionSource?,
    indication: Indication?,
    enabled: Boolean = true,
    role: Role? = null,
    onLongClick: (() -> Unit)? = null,
    onClick: () -> Unit,
): Modifier {
    val view = LocalView.current
    val sound = !LocalTrusted.current
    val t = Tactile.forRole(role)
    val source = tapOnPress(interactionSource ?: remember { MutableInteractionSource() }, t)
    return plainCombinedClickable(
        source, indication, enabled = enabled, role = role,
        onLongClick = onLongClick?.let { { Tactile.play(view, Tap.Long, sound); it() } },
        onClick = { Tactile.play(view, onClickTap(t), sound); onClick() },
    )
}

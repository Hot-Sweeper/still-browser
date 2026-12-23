// Still's switch (DESIGN.md, Switches you can grab): one switch for every Still app.
package app.still.kit

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch
import kotlin.math.abs

/**
 * What a switch inside a settings row gets from the row: its press (the knob widens, as on
 * the web, where the row's :active does it) and its flip, so a knob slid across flips the
 * row the same way a tap does.
 */
class SwitchHost(val pressed: Boolean, val flip: () -> Unit)

val LocalSwitchHost = compositionLocalOf<SwitchHost?> { null }

/**
 * True on a page that is swiped back sideways: only the knob owns a drag there, so a swipe
 * that starts on the track goes to the page. A tap still belongs to the whole row.
 */
val LocalSwitchKnobOnly = compositionLocalOf { false }

/** Where a test finds a switch's parts. */
object SwitchTags {
    const val TRACK = "still-switch"
    const val KNOB = "still-switch-knob"
}

/** The switch's gesture as numbers (DESIGN.md, Switches you can grab). */
object SwitchMath {
    /** A flick faster than this (dp/s) lands where it goes, whatever side the knob is nearer. */
    const val FLICK = 300f
    /** How far a held knob widens toward the middle. */
    val GROW = 6.dp
    /** The knob's travel at rest (44 wide, 3 inset each side, a 20 knob). */
    val TRAVEL = 18.dp

    /** The knob's place (0 off, 1 on) for a finger [dx] px along from where it grabbed a switch that was [on]. */
    fun follow(on: Boolean, dx: Float, travel: Float): Float = ((if (on) 1f else 0f) + dx / travel.coerceAtLeast(1f)).coerceIn(0f, 1f)

    /** Where a released knob lands: a flick over [FLICK] dp/s goes its way, otherwise the nearer side. */
    fun land(k: Float, velocity: Float): Boolean = if (abs(velocity) > FLICK) velocity > 0f else k > 0.5f
}

/**
 * Still's switch: a pill track, the text at 18 % when off and still-switch-on when on, a
 * white knob with a soft shadow. It can be grabbed: held, the knob widens 6 dp toward the
 * middle; slid, it follows the finger 1:1 while the track fills with it, with a tick as it
 * crosses the middle; let go, it lands on the nearer side, or where a flick over 300 dp/s
 * sends it, on Still's overshoot curve (no travel with reduced motion). A tap is left to the
 * row around it. Inside a [SettingsRow] it flips through the row; elsewhere pass [onChange].
 */
@Composable
fun StillSwitch(on: Boolean, onChange: ((Boolean) -> Unit)? = null) {
    val t = LocalStill.current
    val m = t.motion
    val view = LocalView.current
    val sound = !LocalTrusted.current
    val host = LocalSwitchHost.current
    val change: ((Boolean) -> Unit)? = onChange ?: host?.let { h -> { next: Boolean -> if (next != on) h.flip() } }
    val reduced = reducedMotion()
    val scope = rememberCoroutineScope()
    val rest = if (on) 1f else 0f
    val k = remember { Animatable(rest) }
    // While a finger slides the knob, its place; NaN when nothing holds it.
    var slid by remember { mutableFloatStateOf(Float.NaN) }
    var touched by remember { mutableStateOf(false) }
    val held = touched || host?.pressed == true
    val grow by animateDpAsState(if (held && change != null) SwitchMath.GROW else 0.dp, if (reduced) snap() else tween(m.glide(160), easing = m.easeOut), label = "grow")
    val latest by rememberUpdatedState(on)
    val latestChange by rememberUpdatedState(change)
    // A flip from anywhere (a tap on the row, a release, the setting changed elsewhere) lands on the overshoot curve.
    LaunchedEffect(on) {
        if (!slid.isNaN() || (k.isRunning && k.targetValue == rest) || (!k.isRunning && k.value == rest)) return@LaunchedEffect
        if (reduced) k.snapTo(rest) else k.animateTo(rest, tween(m.segmentSlideMs, easing = m.easeOvershoot))
    }
    val knobOnly = LocalSwitchKnobOnly.current
    val grab = if (change == null) Modifier else Modifier.pointerInput(knobOnly) {
        awaitEachGesture {
            val down = awaitFirstDown(requireUnconsumed = false)
            if (knobOnly) {
                val left = 3.dp.toPx() + (SwitchMath.TRAVEL - grow).toPx() * k.value
                if (down.position.x !in left..(left + (20.dp + grow).toPx()) || down.position.y !in 3.dp.toPx()..23.dp.toPx()) return@awaitEachGesture
            }
            touched = true
            val from = latest
            val tracker = VelocityTracker()
            tracker.addPosition(down.uptimeMillis, down.position)
            var last = down.uptimeMillis
            val travel = (SwitchMath.TRAVEL - SwitchMath.GROW).toPx()
            var sliding = false
            var place = if (from) 1f else 0f
            try {
                while (true) {
                    val event = awaitPointerEvent()
                    val c = event.changes.firstOrNull { it.id == down.id } ?: break
                    if (!c.pressed) {
                        if (sliding) {
                            c.consume()
                            if (c.uptimeMillis > last) tracker.addPosition(c.uptimeMillis, c.position)
                            val next = SwitchMath.land(place, tracker.calculateVelocity().x / density)
                            val to = if (next) 1f else 0f
                            scope.launch(start = CoroutineStart.UNDISPATCHED) {
                                k.snapTo(place)
                                slid = Float.NaN
                                if (reduced) k.snapTo(to) else k.animateTo(to, tween(m.segmentSlideMs, easing = m.easeOvershoot))
                            }
                            if (next != latest) { Tactile.play(view, Tactile.flip(next), sound); latestChange?.invoke(next) }
                        }
                        break
                    }
                    if (c.uptimeMillis > last) { tracker.addPosition(c.uptimeMillis, c.position); last = c.uptimeMillis }
                    val dx = c.position.x - down.position.x
                    val dy = c.position.y - down.position.y
                    if (!sliding) {
                        if (c.isConsumed) break
                        val slop = viewConfiguration.touchSlop
                        if (abs(dx) > slop && abs(dx) > abs(dy)) sliding = true
                        else if (abs(dy) > slop) break // the list scrolls
                        else continue
                    }
                    c.consume()
                    val was = place
                    place = SwitchMath.follow(from, dx, travel)
                    slid = place
                    if ((place > 0.5f) != (was > 0.5f)) Tactile.play(view, Tap.Tick, sound)
                }
            } finally {
                touched = false
                // Cancelled mid slide (the sheet closed, another finger took over): back where it was.
                if (!slid.isNaN()) {
                    val back = if (latest) 1f else 0f
                    scope.launch { k.snapTo(slid); slid = Float.NaN; k.animateTo(back, tween(m.segmentSlideMs, easing = m.easeOvershoot)) }
                }
            }
        }
    }
    val at = if (slid.isNaN()) k.value else slid
    val track = lerp(t.c.text.copy(alpha = 0.18f), t.c.switchOn, at.coerceIn(0f, 1f))
    Box(grab.testTag(SwitchTags.TRACK).width(44.dp).height(26.dp).clip(RoundedCornerShape(13.dp)).background(track).padding(3.dp)) {
        Box(
            Modifier
                .graphicsLayer { translationX = (SwitchMath.TRAVEL - grow).toPx() * at }
                .shadow(2.dp, CircleShape)
                .testTag(SwitchTags.KNOB)
                .size(20.dp + grow, 20.dp)
                .clip(CircleShape)
                .background(Color.White),
        )
    }
}

// The toast (DESIGN.md, Menus and sheets): one short note at a time, a true pill at the
// bottom centre, as wide as its words, with one optional action (Undo). 3200 ms, 6000 ms
// with an action, longer when Android's accessibility settings ask for it. Held, its time
// stands still; let go, it leaves 2.4 s later. It follows a finger sideways or down and goes
// when let go far or fast enough.
package app.still.kit

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.view.accessibility.AccessibilityManager
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.util.lerp
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.sign

/**
 * One toast: [text] is the whole sentence (what TalkBack reads); [action] its one button. Open,
 * so an app can carry its own kinds on the same queue (Still Music's song toasts) and draw them
 * itself.
 */
open class Toast(open val text: String, open val action: String? = null, open val run: (() -> Unit)? = null, open val id: Long = System.nanoTime()) {
    /** Something was refused or failed: drawn in Still's own look, whatever pack is on ([Trusted]). */
    internal var refusal = false
}

/** The toast's sizes and motion, as Still Music's. */
object ToastLook {
    val height = 44.dp
    /** The words' inset at an end without a button; the action is 34 dp tall and 5 dp in. */
    val wordsInset = 18.dp
    val actionInset = 5.dp
    val actionHeight = 34.dp
    /** The action's fill: the text at 9 % over the pill (.st-toast-action). */
    const val ACTION_FILL = 0.09f
    /** How far below its place it starts, and the scale it grows from. */
    val rise = 32.dp
    const val FROM_SCALE = 0.96f
    /** How far it sinks as it leaves, and how much it shrinks. */
    val sink = 18.dp
    const val LEAVE_SCALE = 0.97f
    /** Swiped sideways past this share of its width, or flicked faster than AWAY_DPS that way: gone. */
    const val AWAY_SIDE = 0.32f
    /** Pulled down past this, or flicked down: gone. */
    val awayDown = 26.dp
    const val AWAY_DPS = 800f
    /** Pulled up, it gives only this much of the finger. */
    const val UP_GIVE = 0.22f
    /** After a finger lets go, this long before it leaves (the desktop's 2.4 s). */
    const val RESUME_MS = 2400L
    const val TAG = "toast"
}

/**
 * The app's toasts: one at a time. [show] replaces what shows; [undoable] commits its work
 * when the toast leaves without Undo (or a newer toast comes).
 */
@Stable
class StillToasts(private val context: Context) {
    var shown by mutableStateOf<Toast?>(null); private set
    /** A finger is on it: its clock stands still until it lets go. */
    var held = false; private set
    /** The look's times (ToastHost keeps it current). */
    internal var motion: StillMotion = StillTokens.motion
    private val main = Handler(Looper.getMainLooper())
    private var pendingCommit: (() -> Unit)? = null
    private val hide = Runnable { dismiss() }

    fun show(text: String, action: String? = null, run: (() -> Unit)? = null) = put(Toast(text, action, run))

    /** Something did not work: as [show], with the error's sound where a pack brings one. */
    fun error(text: String) = put(Toast(text, null, null).apply { refusal = true }, "error", null)

    /** [undo] runs on Undo; [commit] when it leaves any other way. */
    fun undoable(text: String, undoLabel: String, undo: () -> Unit, commit: () -> Unit = {}) = put(Toast(text, undoLabel, undo), commit)

    /** Shows [t] in place of what shows; [commit] runs when it leaves any way but its action (or a newer toast comes). */
    fun put(t: Toast, commit: (() -> Unit)? = null) = put(t, "toast", commit)

    private fun put(t: Toast, moment: String, commit: (() -> Unit)?) {
        main.post {
            Sounds.play(moment)
            pendingCommit?.invoke()
            pendingCommit = commit
            shown = t
            if (!held) arm(lifetime(t.action != null))
        }
    }

    /** Still's toast times (3200 ms, 6000 ms with an action), or what the accessibility settings ask for. */
    fun lifetime(action: Boolean): Long {
        val base = if (action) motion.toastWithActionMs else motion.toastMs
        val flags = AccessibilityManager.FLAG_CONTENT_TEXT or (if (action) AccessibilityManager.FLAG_CONTENT_CONTROLS else 0)
        val am = runCatching { context.getSystemService(AccessibilityManager::class.java) }.getOrNull()
        return (am?.getRecommendedTimeoutMillis(base, flags) ?: base).toLong().coerceAtLeast(base.toLong())
    }

    private fun arm(ms: Long) { main.removeCallbacks(hide); main.postDelayed(hide, ms) }

    /** A finger lands ([on]) or lets go: its time stops while held, and it leaves RESUME_MS after. */
    fun hold(on: Boolean) {
        if (on) {
            if (held || shown == null) return
            held = true
            main.removeCallbacks(hide)
        } else {
            if (!held) return
            held = false
            if (shown != null) arm(ToastLook.RESUME_MS)
        }
    }

    fun act() { val t = shown; pendingCommit = null; dismiss(); t?.run?.invoke() }

    fun dismiss() {
        main.removeCallbacks(hide)
        shown = null
        held = false
        val commit = pendingCommit
        pendingCommit = null
        commit?.invoke()
    }
}

@Composable
fun rememberStillToasts(): StillToasts {
    val context = androidx.compose.ui.platform.LocalContext.current.applicationContext
    return remember(context) { StillToasts(context) }
}

@Stable
private class ToastMotion {
    var cur by mutableStateOf<Toast?>(null)
    val rise = Animatable(0f)
    val fade = Animatable(0f)
    val leave = Animatable(0f)
    var dx by mutableFloatStateOf(0f)
    var dy by mutableFloatStateOf(0f)
    var width = 0f
    var away = 0
    var awayV = 0f
    var release: Job? = null
}

/**
 * Where the toasts show: put it last in the screen's Box. [bottom] lifts it above the app's
 * own bottom chrome. It rises from 32 dp below on the POINTER spring, growing from .96, and
 * fades in; one toast turns into the next where it is; it leaves sinking 18 dp and fading.
 * Reduced motion: fades only.
 */
@Composable
fun ToastHost(toasts: StillToasts, bottom: Dp = 16.dp, maxWidth: Dp = 560.dp) {
    val page = LocalStill.current
    val scope = rememberCoroutineScope()
    val view = LocalView.current
    val density = LocalDensity.current.density
    val reduced = reducedMotion()
    val m = remember { ToastMotion() }
    val shown = toasts.shown
    val still = remember(page) { page.trustedSheet() }
    val th = if ((shown ?: m.cur)?.refusal == true) still else page
    val mo = th.motion
    SideEffect { toasts.motion = mo }
    LaunchedEffect(shown) {
        coroutineScope {
            if (shown == null) {
                if (m.cur == null) return@coroutineScope
                m.release?.cancel()
                when {
                    m.away == 2 -> { launch { animate(m.dy, m.dy + ToastLook.height.value * density * 1.6f, m.awayV, mo.roomSpring.spec()) { v, _ -> m.dy = v } }; m.fade.animateTo(0f, tween(mo.sheetExitMs, easing = mo.easeOut)) }
                    m.away != 0 -> { launch { animate(m.dx, m.away * m.width * 1.1f, m.awayV, mo.roomSpring.spec()) { v, _ -> m.dx = v } }; m.fade.animateTo(0f, tween(mo.sheetExitMs, easing = mo.easeOut)) }
                    else -> m.leave.animateTo(1f, tween(mo.sheetExitMs, easing = mo.easeInOut))
                }
                m.cur = null; m.away = 0; m.dx = 0f; m.dy = 0f
                m.rise.snapTo(0f); m.fade.snapTo(0f); m.leave.snapTo(0f)
                return@coroutineScope
            }
            val fresh = m.cur == null
            m.cur = shown
            if (fresh) {
                m.rise.snapTo(0f); m.fade.snapTo(0f); m.leave.snapTo(0f); m.dx = 0f; m.dy = 0f; m.away = 0
                if (reduced) m.rise.snapTo(1f) else launch { m.rise.animateTo(1f, mo.pointerSpring.spec()) }
            } else launch { m.leave.animateTo(0f, tween(mo.menuMs)) }
            launch { m.fade.animateTo(1f, tween(mo.menuMs, easing = mo.easeOut)) }
        }
    }
    val cur = m.cur ?: return
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.BottomCenter) {
        val shadows = th.c.slotShadow
        Box(
            Modifier.navigationBarsPadding().padding(bottom = bottom, start = 16.dp, end = 16.dp).widthIn(max = maxWidth).testTag(ToastLook.TAG)
                .graphicsLayer {
                    transformOrigin = TransformOrigin(0.5f, 1f)
                    translationX = m.dx
                    val down = if (m.dy < 0f) m.dy * ToastLook.UP_GIVE else m.dy
                    translationY = if (reduced) down else (1f - m.rise.value) * ToastLook.rise.toPx() + m.leave.value * ToastLook.sink.toPx() + down
                    val s = if (reduced) 1f else lerp(ToastLook.FROM_SCALE, 1f, m.rise.value) * lerp(1f, ToastLook.LEAVE_SCALE, m.leave.value)
                    scaleX = s; scaleY = s
                    m.width = size.width
                    val side = if (size.width > 0f) (abs(m.dx) / size.width).coerceIn(0f, 1f) else 0f
                    val sunk = (max(m.dy, 0f) / (ToastLook.height.toPx() * 1.6f)).coerceIn(0f, 1f)
                    alpha = m.fade.value * (1f - m.leave.value) * (1f - side * 0.85f) * (1f - sunk * 0.85f)
                }
                .pointerInput(toasts) {
                    val slop = viewConfiguration.touchSlop
                    awaitEachGesture {
                        val down = awaitFirstDown(requireUnconsumed = false)
                        if (toasts.shown == null) return@awaitEachGesture
                        toasts.hold(true)
                        m.release?.cancel()
                        val vt = VelocityTracker()
                        vt.addPosition(down.uptimeMillis, down.position)
                        val sx = m.dx; val sy = m.dy
                        var tx = 0f; var ty = 0f
                        var axis = 0
                        var armed = false
                        while (true) {
                            val c = awaitPointerEvent().changes.firstOrNull { it.id == down.id } ?: break
                            vt.addPosition(c.uptimeMillis, c.position)
                            if (!c.pressed) break
                            val d = c.positionChange()
                            tx += d.x; ty += d.y
                            if (axis == 0 && hypot(tx, ty) > slop) axis = if (abs(tx) >= abs(ty)) 1 else 2
                            if (axis != 0) {
                                c.consume()
                                if (axis == 1) m.dx = sx + tx else m.dy = sy + ty
                                val now = if (axis == 1) abs(m.dx) > m.width * ToastLook.AWAY_SIDE else m.dy > ToastLook.awayDown.toPx()
                                if (now != armed) { armed = now; Tactile.play(view, if (now) Tap.Arm else Tap.Disarm) }
                            }
                        }
                        val v = vt.calculateVelocity()
                        val fast = ToastLook.AWAY_DPS * density
                        when {
                            axis == 1 && abs(m.dx) > 1f && (abs(m.dx) > m.width * ToastLook.AWAY_SIDE || (abs(v.x) > fast && sign(v.x) == sign(m.dx))) -> { m.away = sign(m.dx).toInt(); m.awayV = v.x; toasts.dismiss() }
                            axis == 2 && m.dy > 0f && (m.dy > ToastLook.awayDown.toPx() || v.y > fast) -> { m.away = 2; m.awayV = v.y; toasts.dismiss() }
                            else -> {
                                if (m.dx != 0f || m.dy != 0f) m.release = scope.launch {
                                    launch { animate(m.dx, 0f, v.x, mo.roomSpring.spec()) { x, _ -> m.dx = x } }
                                    launch { animate(m.dy, 0f, v.y, mo.roomSpring.spec()) { x, _ -> m.dy = x } }
                                }
                                toasts.hold(false)
                            }
                        }
                    }
                }
                .shadows(shadows, RoundedCornerShape(percent = 50))
                .clip(RoundedCornerShape(percent = 50))
                .background(th.c.pillStrong.copy(alpha = 1f))
                .border(1.dp, th.c.slotActiveEdge, RoundedCornerShape(percent = 50)),
        ) {
            key(cur.id) {
                Row(
                    Modifier.heightIn(min = ToastLook.height).semantics { liveRegion = LiveRegionMode.Polite }
                        .padding(start = ToastLook.wordsInset, end = if (cur.action != null) ToastLook.actionInset else ToastLook.wordsInset),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    BasicText(cur.text, Modifier.weight(1f, fill = false).padding(vertical = 5.dp), style = th.type.small.copy(color = th.c.text, fontSize = th.type.small.fontSize * 1.12f))
                    val action = cur.action
                    if (action != null) {
                        Spacer(Modifier.width(10.dp))
                        val source = remember { MutableInteractionSource() }
                        Box(
                            Modifier.heightIn(min = ToastLook.actionHeight).pressable(source).clip(RoundedCornerShape(percent = 50))
                                .background(th.c.text.copy(alpha = ToastLook.ACTION_FILL))
                                .clickable(source, StillRipple, role = Role.Button) { toasts.act() }.padding(horizontal = 14.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            BasicText(action, maxLines = 2, overflow = TextOverflow.Ellipsis, style = th.type.label.copy(color = th.c.text, fontSize = th.type.small.fontSize * 1.12f))
                        }
                    }
                }
            }
        }
    }
}

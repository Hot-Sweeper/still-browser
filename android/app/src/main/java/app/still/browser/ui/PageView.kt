package app.still.browser.ui

import android.annotation.SuppressLint
import android.content.Context
import android.os.SystemClock
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.ViewConfiguration
import app.still.browser.web.Slot
import org.mozilla.geckoview.GeckoView
import org.mozilla.geckoview.PanZoomController
import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.hypot
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * The page, as tall as the screen. At its top it rests below the status bar; scrolling
 * first moves the page itself up behind the clock ([Slot.raise], in pixels), and from there
 * it scrolls as ever: the real page under the clock, sharp and in step with the finger,
 * nothing painted over it.
 *
 * To Gecko the status bar is a toolbar that slides away (as Firefox's own does), so what a
 * site pins to the bottom stays on the screen. The finger is shared out, never counted
 * twice: what the view takes, Gecko sees as a finger resting on the page.
 */
@SuppressLint("ViewConstructor")
class PageView(context: Context) : GeckoView(context) {
    private var slot: Slot? = null
    /** The status bar's height while this page may go under it, else 0. */
    private var inset = 0
    private var clipped = 0

    private val dp = resources.displayMetrics.density
    /** Past Gecko's own slop: by then it has a drag, so letting go is never a tap. */
    private val slop = 12f * dp
    private val flick = 160f * dp

    private var touching = false
    private var touch = 0
    /** The page itself takes this touch: not a map, a carousel or a list inside it. */
    private var root = false
    val takesTouch get() = root
    /** The way the page last went under the finger or on its own: +1 back up toward its top. */
    private var way = 0
    private var gone = 0f
    private var axis = 0
    private var stirred = false
    private var downAt = 0L
    private var startX = 0f
    private var startY = 0f
    private var lastY = Float.NaN
    private var speed: VelocityTracker? = null

    fun show(slot: Slot, inset: Int) {
        val other = this.slot !== slot
        if (!other && this.inset == inset) return
        if (other) {
            endGhost()
            still()
            this.slot?.let { if (it.view === this) it.view = null }
        }
        this.slot = slot
        slot.view = this
        this.inset = inset
        tell()
        if (slot.raise > inset || slot.own) slot.raise = inset.toFloat()
        place()
        settle()
    }

    /** Gecko forgets with each page it is given: the toolbar's height and how much of it is away. */
    fun tell() {
        setDynamicToolbarMaxHeight(inset)
        clipped = 1
        place()
    }

    fun gone() {
        endGhost()
        still()
        slot?.let { if (it.view === this) it.view = null }
        slot = null
    }

    /** Puts the view where [Slot.raise] says; whole pixels, so text stays sharp. Returns how far up it went. */
    private fun place(): Float {
        val up = (slot?.raise ?: 0f).roundToInt().coerceIn(0, inset)
        val before = translationY
        translationY = (inset - up).toFloat()
        if (clipped != -up) { clipped = -up; setVerticalClipping(-up) }
        return before - translationY
    }

    // ---------------------------------------------------------------- the finger

    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(event: MotionEvent): Boolean {
        val s = slot
        // Followed on pages that stay below the clock too: one may turn out to go up under this very finger.
        if (s == null) { touching = false; return super.onTouchEvent(event) }
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                endGhost()
                still()
                touching = true
                root = false
                axis = 0
                stirred = false
                downAt = event.eventTime
                startX = event.rawX
                startY = event.rawY
                lastY = startY
                speed?.recycle()
                speed = VelocityTracker.obtain()
                track(event)
                requestFocus()
                val id = ++touch
                onTouchEventForDetailResult(event).accept { answer ->
                    val by = answer?.handledResult()
                    if (id == touch) root = by == PanZoomController.INPUT_RESULT_HANDLED || by == PanZoomController.INPUT_RESULT_UNHANDLED
                }
                return true
            }
            MotionEvent.ACTION_POINTER_DOWN, MotionEvent.ACTION_POINTER_UP -> lastY = Float.NaN
            MotionEvent.ACTION_MOVE -> {
                track(event)
                val y = event.rawY
                val dy = if (lastY.isNaN() || event.pointerCount > 1) 0f else y - lastY
                lastY = if (event.pointerCount > 1) Float.NaN else y
                if (axis == 0) {
                    val dx = event.rawX - startX
                    val far = hypot(dx, y - startY)
                    if (!stirred && far > slop / 2) {
                        stirred = true
                        // Held still first: this finger selects text or carries something, the view stays.
                        if (event.eventTime - downAt > ViewConfiguration.getLongPressTimeout()) axis = 2
                    }
                    if (axis == 0 && far > slop) axis = if (abs(y - startY) > abs(dx)) 1 else 2
                } else if (axis == 1 && root && dy != 0f) {
                    head(dy)
                    val take = when {
                        s.own -> 0f
                        dy < 0f && !s.head && s.raise < inset -> min(-dy, inset - s.raise)
                        // Down with the finger at the top, and wherever a header is on its way back:
                        // the page moves with the finger alone, never by itself.
                        dy > 0f && s.raise > 0f && (s.leaves || s.head || s.scrollY <= maxOf(slop, dy * 2.5f)) -> -min(dy, s.raise)
                        else -> 0f
                    }
                    if (take != 0f) {
                        s.raise += take
                        val moved = place()
                        // The view went with the finger: to the page it has not moved.
                        val held = MotionEvent.obtainNoHistory(event)
                        held.offsetLocation(0f, moved)
                        super.onTouchEvent(held)
                        held.recycle()
                        return true
                    }
                }
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                touching = false
                touch++
                val v = speed?.run { computeCurrentVelocity(1000); yVelocity } ?: 0f
                speed?.recycle()
                speed = null
                if (event.actionMasked == MotionEvent.ACTION_UP && axis == 1 && root) {
                    if (v < -flick && !s.own && !s.head && s.raise > 0f && s.raise < inset) {
                        startGhost(event, v)
                        return true
                    }
                    if (v > flick && !s.own && s.raise > 0f && (s.leaves || s.scrollY <= slop)) glide(0f, -v)
                }
                val done = super.onTouchEvent(event)
                settle()
                return done
            }
        }
        return super.onTouchEvent(event)
    }

    private fun track(event: MotionEvent) {
        // On the screen's own places: the view moves under the finger.
        val plain = MotionEvent.obtainNoHistory(event)
        plain.offsetLocation(event.rawX - event.x, event.rawY - event.y)
        speed?.addMovement(plain)
        plain.recycle()
    }

    // A flick let go before the page is all the way up: the finger is carried on for a few
    // frames, first moving the view, then the page, so Gecko's fling starts at its full speed.
    private var ghost: Runnable? = null
    private var ghostX = 0f
    private var ghostY = 0f
    private var ghostDown = 0L

    private fun startGhost(event: MotionEvent, v: Float) {
        ghostX = event.x
        ghostY = event.y
        ghostDown = event.downTime
        var before = SystemClock.uptimeMillis()
        var since = 0L
        val step = object : Runnable {
            override fun run() {
                val s = slot ?: return endGhost()
                val now = SystemClock.uptimeMillis()
                val far = -v * (now - before).coerceIn(1, 34) / 1000f
                before = now
                val take = min(far, inset - s.raise)
                if (take > 0f) { s.raise += take; place() }
                ghostY -= far - take
                if (s.raise >= inset && since == 0L) since = now
                send(MotionEvent.ACTION_MOVE)
                if (since != 0L && now - since >= 42) endGhost() else postOnAnimation(this)
            }
        }
        ghost = step
        postOnAnimation(step)
    }

    private fun send(action: Int) {
        val e = MotionEvent.obtain(ghostDown, SystemClock.uptimeMillis(), action, ghostX, ghostY, 0)
        e.source = android.view.InputDevice.SOURCE_TOUCHSCREEN
        super.onTouchEvent(e)
        e.recycle()
    }

    private fun endGhost() {
        val g = ghost ?: return
        ghost = null
        removeCallbacks(g)
        send(MotionEvent.ACTION_UP)
    }

    // ---------------------------------------------------------------- without a finger

    /** The page moved, says the compositor: [was] to [now], at [v] pixels a second. */
    fun scrolled(was: Float, now: Float, v: Float) {
        if (touching || ghost != null || inset <= 0) return
        // Coasted up to its top: the view comes down with what is left of the speed.
        head(was - now)
        if (now <= 0.5f && was > 0.5f && slot?.own != true) glide(0f, min(0f, v)) else settle(v)
    }

    /** Which way it goes, once it has gone that way for a moment. */
    private fun head(by: Float) {
        gone = if (by > 0f == gone > 0f) gone + by else by
        if (abs(gone) > slop) way = if (gone > 0f) 1 else -1
    }

    /**
     * Down for a header that stays at the top; up again once the page is well under way without one.
     * [v] is how fast it coasts (+ = on down the page), 0 when it rests.
     */
    fun settle(v: Float = 0f) {
        val s = slot ?: return
        if (inset <= 0 || ghost != null) return
        if (s.own) { still(); if (s.raise != inset.toFloat()) { s.raise = inset.toFloat(); place() }; return }
        // Under a finger it moves with the finger (onTouchEvent), never against it.
        if (touching) return
        // Where a header steps away and comes back, going up brings it: the page is down in time for it.
        if (s.head || s.leaves && way > 0) { if (s.raise > 0f) glide(0f) }
        else if (s.scrollY > inset && s.raise < inset) {
            // A header has just stepped away: at rest the page stays where the finger left it, and
            // goes the rest of the way with the next one. Only while it coasts does nobody see it go.
            if (!s.leaves || v > flick) glide(inset.toFloat())
        }
    }

    /** A new page starts below the clock. */
    fun fresh() { way = 0; gone = 0f; if (!touching && slot?.own != true && (slot?.raise ?: 0f) > 0f) glide(0f) }

    private var motion: Runnable? = null
    private var goal = 0f

    private fun still() { motion?.let { removeCallbacks(it) }; motion = null }

    /** To [to] on a spring without a bounce, starting at [v] (up is positive). */
    private fun glide(to: Float, v: Float = 0f) {
        val s = slot ?: return
        if (motion != null && goal == to) return
        still()
        goal = to
        val from = s.raise - to
        val pace = 22f
        val b = v + pace * from
        // As if one frame were behind it already, so it goes on without a beat.
        val began = SystemClock.uptimeMillis() - 8
        val step = object : Runnable {
            override fun run() {
                val t = (SystemClock.uptimeMillis() - began) / 1000f
                val x = (from + b * t) * exp(-pace * t)
                val done = abs(x) < 0.5f && t > 0.05f || t > 0.6f
                s.raise = if (done) to else (to + x).coerceIn(0f, inset.toFloat())
                place()
                if (done) motion = null else postOnAnimation(this)
            }
        }
        motion = step
        postOnAnimation(step)
    }
}

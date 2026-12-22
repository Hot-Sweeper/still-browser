package app.still.browser.ui

import android.graphics.Bitmap
import android.os.Build
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.BlurEffect
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.TileMode
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.flow.first
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.roundToInt

/**
 * What has scrolled off the top of a page, kept small and soft, so the status
 * bar can show it blurred: the page really carries on under the clock, as in a
 * native app, while no site ever has its own top hidden by it.
 *
 * Every frame of a scroll the page's top rows are read (a few dozen pixels) and
 * filed under their place in the page. The band then draws the rows that lie
 * just above the page's visible top, moving with the scroll to the pixel.
 */
class EdgeBand {
    /** Where the page's visible top is, in screen pixels down the page. */
    var y by mutableFloatStateOf(0f)
    /** Counts changes to the rows, so the band draws again. */
    var stamp by mutableIntStateOf(0)
        private set
    /** There is something to show. */
    var ready by mutableStateOf(false)
        private set
    /** A header stays put at the top of the page: the band is the header's own colours. */
    var header by mutableStateOf(false)
        private set
    /** A card of the site's floats close under the bar: the glass keeps off it. */
    var floats by mutableStateOf(false)
        private set
    /** What lies under the clock on the whole; changes only when it really differs. */
    var average by mutableStateOf(Color.Unspecified)
        private set
    /** Bright enough behind the clock and the icons for dark ones. */
    var bright by mutableStateOf<Boolean?>(null)
        private set
    /** Where the page will be when the next frame shows: the band is drawn a frame after the page itself. */
    var shown by mutableFloatStateOf(0f)
        private set
    private var speed = 0f
    private var movedNanos = 0L

    private val rows by lazy(LazyThreadSafetyMode.NONE) { IntArray(KEPT * COLS) }
    private val tags = IntArray(KEPT) { NONE }
    private var last: IntArray? = null
    private var zoom = 0f

    fun clear() {
        tags.fill(NONE)
        last = null
        anchor = null
        stays.fill(false)
        header = false
        floats = false
        ready = false
        y = 0f
        shown = 0f
        speed = 0f
        stamp++
    }

    fun moved(scroll: Float, zoomNow: Float) {
        // Zoomed: every row has another place now.
        if (zoom != 0f && abs(zoomNow - zoom) > 0.001f) { tags.fill(NONE); last = null; anchor = null; stays.fill(false); header = false; floats = false }
        zoom = zoomNow
        val now = System.nanoTime()
        val to = scroll.coerceAtLeast(0f)
        val gap = now - movedNanos
        speed = when {
            gap > RESTED -> 0f
            gap < 1_000_000L -> speed
            else -> speed * 0.5f + (to - y) / gap * 0.5f
        }
        movedNanos = now
        y = to
    }

    /** With each frame ([frame] nanoseconds long): true while the page still moves. */
    fun lead(frame: Long): Boolean {
        val moving = System.nanoTime() - movedNanos < RESTED
        shown = if (moving) (y + speed * frame).coerceAtLeast(0f) else y
        return moving
    }

    /**
     * Files the page's top rows ([shot], COLS wide, one pixel per CELL rows of the
     * screen). The page moved from [from] to [to] while they were read; where they
     * match what is known already tells the exact place.
     */
    fun file(shot: IntArray, from: Float, to: Float) {
        val count = shot.size / COLS
        if (count == 0 || shot.all { (it ushr 24) < 16 }) return
        // The page's scroll bar is in the picture too: the edge takes what is beside it.
        for (r in 0 until count) shot.fill(shot[r * COLS + COLS - BAR - 1], (r + 1) * COLS - BAR, (r + 1) * COLS)
        val a = (from / CELL).roundToInt()
        val b = (to / CELL).roundToInt()
        val at = place(shot, count, minOf(a, b), maxOf(a, b), b)
        findStaying(shot, count, at)
        for (r in 0 until count) {
            if (stays[r] || (shot[r * COLS + COLS / 2] ushr 24) < 16) continue
            val slot = Math.floorMod(at + r, KEPT)
            tags[slot] = at + r
            System.arraycopy(shot, r * COLS, rows, slot * COLS, COLS)
        }
        last = shot
        ready = true
        stamp++
    }

    private fun place(shot: IntArray, count: Int, low: Int, high: Int, likely: Int): Int {
        if (low == high || high - low > 180) return likely
        var best = likely
        var least = Float.MAX_VALUE
        for (at in low..high) {
            var sum = 0L
            var n = 0
            for (r in count / 3 until count step 2) {
                val slot = Math.floorMod(at + r, KEPT)
                if (tags[slot] != at + r) continue
                var c = 0
                while (c < COLS) { sum += apart(shot[r * COLS + c], rows[slot * COLS + c]); n++; c += 8 }
            }
            if (n < COLS) continue
            // Where several fit as well (a plain stretch), the newest word on the place counts.
            val off = sum.toFloat() / n + 0.4f * abs(at - likely)
            if (off < least) { least = off; best = at }
        }
        return best
    }

    /**
     * What stays on the screen while the page moves under it: a site's own header,
     * or a card that floats near the top. A row stays when it is the same as before
     * although the page would have put something else there; plain paper says nothing
     * by itself and goes with its neighbours. What stays is not part of the page, so
     * it is not filed.
     */
    private fun findStaying(shot: IntArray, count: Int, at: Int) {
        val before = anchor
        if (before == null || before.size != shot.size || abs(at - anchorRow) > count / 2) { anchor = shot; anchorRow = at; return }
        val step = at - anchorRow
        if (abs(step) < 12) return
        var firm = 0
        var went = 0
        for (r in 0 until count) {
            var stayed = 0
            for (c in 0 until COLS) stayed += apart(shot[r * COLS + c], before[r * COLS + c])
            same[r] = stayed <= COLS * 9
            // A place can be a row or two off: the best fit near it counts.
            var moved = Int.MAX_VALUE
            for (from in r + step - 2..r + step + 2) {
                if (from !in 0 until count) continue
                var sum = 0
                for (c in 0 until COLS) sum += apart(shot[r * COLS + c], before[from * COLS + c])
                if (sum < moved) moved = sum
            }
            sure[r] = moved != Int.MAX_VALUE && same[r] && moved > COLS * 14 && moved > stayed * 3
            if (sure[r]) firm++
            if (moved != Int.MAX_VALUE && moved <= COLS * 9 && stayed > COLS * 14) went++
        }
        // Only with the rest of the page seen moving is what stayed known to stay.
        val any = firm >= 3 && went >= 3
        val had = stays.any { it }
        if (any) {
            // From each sure row to its neighbours, as far as nothing changed.
            stays.fill(false)
            var r = 0
            while (r < count) {
                if (!same[r]) { r++; continue }
                var end = r
                var found = false
                while (end < count && same[end]) { found = found || sure[end]; end++ }
                if (found) for (k in r until end) stays[k] = true
                r = end
            }
        } else for (r in 0 until count) stays[r] = stays[r] && same[r]
        header = stays[0]
        floats = !header && (0 until 24).any { stays[it] }
        // Rows filed before it was known hold the card's picture: they go.
        if (!had && floats) tags.fill(NONE)
        anchor = shot
        anchorRow = at
    }

    private val same = BooleanArray(CAPTURE)
    private val sure = BooleanArray(CAPTURE)
    private val stays = BooleanArray(CAPTURE)
    private var anchor: IntArray? = null
    private var anchorRow = 0

    private fun apart(a: Int, b: Int): Int =
        abs(((a shr 16) and 0xFF) - ((b shr 16) and 0xFF)) + abs(((a shr 8) and 0xFF) - ((b shr 8) and 0xFF)) + abs((a and 0xFF) - (b and 0xFF))

    /**
     * The rows from [first] on, into [out]. Above the page's own top its first row
     * carries on. A place never seen (the page was opened further down, or a fling
     * outran the reading) takes the nearest known row without its small
     * things: a line of text stretched upward would read as stripes.
     */
    fun read(first: Int, count: Int, out: IntArray, flat: Boolean) {
        // A header that stays: its own first row, as last read. What is filed under
        // these places in the page may be another line of the header.
        val held = last
        if (flat && held != null) {
            for (r in 0 until count) System.arraycopy(held, 0, out, r * COLS, COLS)
            return
        }
        val top = (shown / CELL).roundToInt()
        var near = -1
        for (d in 0..CAPTURE) {
            val slot = Math.floorMod(top + d, KEPT)
            if (tags[slot] == top + d) { near = slot; break }
        }
        var toned = -1
        for (r in count - 1 downTo 0) {
            val row = if (flat) top else (first + r).coerceAtLeast(0)
            val slot = Math.floorMod(row, KEPT)
            if (tags[slot] == row) {
                System.arraycopy(rows, slot * COLS, out, r * COLS, COLS)
                near = slot
            } else {
                if (near >= 0) { if (near != toned) { toned = near; soften(rows, near * COLS) } }
                else if (last != null) { if (toned != -2) { toned = -2; soften(last!!, 0) } }
                else continue
                System.arraycopy(plain, 0, out, r * COLS, COLS)
            }
        }
    }

    /**
     * One row without its small things, into [plain]: each place takes the middle value of
     * its surroundings, so a line of text gives the paper and a picture keeps its colours.
     */
    private fun soften(from: IntArray, at: Int) {
        for (c in 0 until COLS) {
            var n = 0
            for (k in maxOf(0, c - AROUND)..minOf(COLS - 1, c + AROUND)) {
                val p = from[at + k]
                val light = 77 * ((p shr 16) and 0xFF) + 150 * ((p shr 8) and 0xFF) + 29 * (p and 0xFF)
                part[n++] = (light shl 8) or k
            }
            part.sort(0, n)
            plain[c] = from[at + (part[n / 2] and 0xFF)]
        }
    }

    private val plain = IntArray(COLS)
    private val part = IntArray(2 * AROUND + 1)

    fun note(pixels: IntArray, size: Int) {
        var r = 0L; var g = 0L; var b = 0L
        for (i in 0 until size) { val p = pixels[i]; r += (p shr 16) and 0xFF; g += (p shr 8) and 0xFF; b += p and 0xFF }
        if (size == 0) return
        val now = Color((r / size).toInt(), (g / size).toInt(), (b / size).toInt())
        val was = average
        // The clock stands at one side, the icons at the other; the middle is nobody's ground.
        val side = COLS * 3 / 10
        var light = 0f; var n = 0
        for (i in 0 until size) {
            val c = i % COLS
            if (c in side until COLS - side) continue
            val p = pixels[i]
            light += 0.299f * ((p shr 16) and 0xFF) + 0.587f * ((p shr 8) and 0xFF) + 0.114f * (p and 0xFF); n++
        }
        light /= n * 255f
        // Two limits, so a busy picture passing by does not make the clock flicker.
        bright = when { light > 0.68f -> true; light < 0.58f -> false; else -> bright ?: (light > 0.63f) }
        if (was == Color.Unspecified || abs(now.red - was.red) + abs(now.green - was.green) + abs(now.blue - was.blue) > 0.12f) average = now
    }

    companion object {
        const val COLS = 168

        /** Columns at the right edge that the page's own scroll bar may cover. */
        private const val BAR = 4
        /** Rows of the screen in one kept row. */
        const val CELL = 4
        /** Kept rows read each time: enough that a fast fling leaves no gap. */
        const val CAPTURE = 160
        private const val KEPT = 3072
        private const val AROUND = 16
        private const val NONE = Int.MIN_VALUE
        /** No word from the page for this long: it stands still. */
        private const val RESTED = 60_000_000L
    }
}

/**
 * The status bar's glass: [band] blurred, moving with the page. It thins out over
 * the first bit of the page below, so there is no line where the blur begins; not
 * at the very top of a page or under a header that stays, and not while [over] says no.
 */
@Composable
fun BoxScope.FrostedBand(band: EdgeBand, over: () -> Boolean = { true }) {
    val fade = 18.dp
    // More rows are drawn below that and cut off, so the blur has something to run into.
    val under = 58.dp
    val flat = remember(band) { Animatable(if (band.header) 1f else 0f) }
    LaunchedEffect(band.header) { flat.animateTo(if (band.header) 1f else 0f, tween(if (band.header) 220 else 120)) }
    val off = remember(band) { Animatable(if (band.header || band.floats) 1f else 0f) }
    LaunchedEffect(band.header || band.floats) { off.animateTo(if (band.header || band.floats) 1f else 0f, tween(120)) }
    LaunchedEffect(band) {
        var before = 0L
        var frame = 8_333_333L
        while (true) {
            snapshotFlow { band.y }.first { it != band.shown }
            do {
                val moving = withFrameNanos { now ->
                    if (before != 0L && now - before in 4_000_000L..20_000_000L) frame = now - before
                    before = now
                    band.lead(frame)
                }
            } while (moving)
        }
    }
    // Pictures in turn (two layers draw each frame): one may still be on its way to the screen.
    val pictures = remember(band) { arrayOfNulls<Bitmap>(6) }
    val turn = remember(band) { intArrayOf(0) }
    val pixels = remember(band) { arrayOf(IntArray(0), IntArray(0)) }
    androidx.compose.foundation.layout.BoxWithConstraints(Modifier.matchParentSize()) {
        val tall = maxHeight
        val draw: DrawScope.() -> Unit = {
            band.stamp
            val cell = EdgeBand.CELL
            val start = band.shown - tall.toPx()
            val first = floor(start / cell).toInt()
            val count = ceil(size.height / cell).toInt() + 2
            val need = count * EdgeBand.COLS
            if (pixels[0].size != need) { pixels[0] = IntArray(need); pixels[1] = IntArray(need); pictures.fill(null) }
            val out = pixels[0]
            val f = flat.value
            band.read(first, count, out, flat = f >= 1f)
            if (f > 0f && f < 1f) {
                val held = pixels[1]
                band.read(first, count, held, flat = true)
                for (i in 0 until need) out[i] = mix(out[i], held[i], f)
            }
            band.note(out, (ceil(tall.toPx() / cell).toInt() * EdgeBand.COLS).coerceAtMost(need))
            turn[0] = (turn[0] + 1) % pictures.size
            val picture = pictures[turn[0]] ?: Bitmap.createBitmap(EdgeBand.COLS, count, Bitmap.Config.ARGB_8888).also { pictures[turn[0]] = it }
            picture.setPixels(out, 0, EdgeBand.COLS, 0, 0, EdgeBand.COLS, count)
            translate(0f, first * cell - start) {
                drawImage(picture.asImageBitmap(), IntOffset.Zero, IntSize(EdgeBand.COLS, count),
                    IntOffset.Zero, IntSize(size.width.roundToInt(), count * cell), filterQuality = FilterQuality.Low)
            }
        }
        // How much of the glass reaches over the page: none at its top, all of it a little further down.
        fun DrawScope.reach(): Float = if (over()) ((band.shown - 20.dp.toPx()) / 28.dp.toPx()).coerceIn(0f, 1f) * (1f - off.value) else 0f
        val whole = Modifier.fillMaxWidth().height(tall + under)
        // Whole down to [until] of the bar's height, gone [below] under it.
        val melted = @Composable { radius: Float, until: Float, below: androidx.compose.ui.unit.Dp ->
            Box(
                Modifier.wrapContentHeight(Alignment.Top, unbounded = true).fillMaxWidth().height(tall + fade).clipToBounds()
                    .graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }
                    .drawWithContent {
                        drawContent()
                        val r = reach()
                        val bar = tall.toPx()
                        // Without reach it ends at the bar's own edge, whole to the last row.
                        val from = bar * (1f + (until - 1f) * r)
                        val to = bar + below.toPx() * r
                        if (to - from < 1f) drawRect(Color.Black, topLeft = Offset(0f, bar), blendMode = BlendMode.Clear)
                        else drawRect(Brush.verticalGradient(*MELT, startY = from, endY = to), blendMode = BlendMode.DstIn)
                    }
            ) { Box(Modifier.wrapContentHeight(Alignment.Top, unbounded = true)) { Canvas(whole.soft(radius), onDraw = draw) } }
        }
        melted(5f, 1f, fade)
        if (Build.VERSION.SDK_INT >= 31) melted(16f, 0.35f, fade * 0.4f)
        Canvas(Modifier.matchParentSize()) {
            val veil = band.average
            if (veil != Color.Unspecified) drawRect(Brush.verticalGradient(0f to veil.copy(alpha = 0.34f), 0.5f to veil.copy(alpha = 0.24f), 1f to veil.copy(alpha = 0f)))
        }
    }
}

/** A soft S from whole to nothing: no corner in it for the eye to find. */
private val MELT = Array(9) { i -> val t = i / 8f; t to Color.Black.copy(alpha = 1f - t * t * (3f - 2f * t)) }

private fun Modifier.soft(radius: Float): Modifier = graphicsLayer {
    clip = true
    if (Build.VERSION.SDK_INT >= 31) renderEffect = BlurEffect(radius.dp.toPx(), radius.dp.toPx(), TileMode.Clamp)
}

private fun mix(a: Int, b: Int, t: Float): Int {
    fun part(shift: Int): Int {
        val from = (a shr shift) and 0xFF
        return (from + (((b shr shift) and 0xFF) - from) * t).toInt() shl shift
    }
    return (0xFF shl 24) or part(16) or part(8) or part(0)
}

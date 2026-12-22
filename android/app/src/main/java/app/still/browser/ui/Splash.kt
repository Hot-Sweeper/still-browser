package app.still.browser.ui

import app.still.kit.*

import android.os.SystemClock
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

// The startup mark, as on desktop (still-window.js runSplash): the Still mark
// is rebuilt from its five bars, each sliding in from alternating sides; while
// the first page loads a gentle wave passes down the bars; when it is ready the
// mark lifts away and the page shows. Never holds a ready page back, and gives
// up waiting after 2.2 s.

// [path in the 1024 icon grid, entry side, stagger order]
private val MARK_BARS = listOf(
    Triple("M382 212H641A49 49 0 0 1 641 310H382A49 49 0 0 1 382 212Z", -1, 2),
    Triple("M296.5 336H617A49.5 49.5 0 0 0 617 435H296.5A49.5 49.5 0 0 1 296.5 336Z", 1, 1),
    Triple("M257 461H766A49 49 0 0 1 766 559H257A49 49 0 0 1 257 461Z", -1, 0),
    Triple("M405.5 584H722.5A49.5 49.5 0 0 1 722.5 683H405.5A49.5 49.5 0 0 0 405.5 584Z", 1, 1),
    Triple("M395 709H641A49.5 49.5 0 0 1 641 808H395A49.5 49.5 0 0 1 395 709Z", -1, 2),
)

private val BAR_COLOR = Color(0xFFF1F1EE)
private val ENTER = CubicBezierEasing(0.22f, 1.18f, 0.36f, 1f)
private val LEAVE = CubicBezierEasing(0.4f, 0f, 0.2f, 1f)
private val BREATHE = CubicBezierEasing(0.42f, 0f, 0.58f, 1f)
private const val MARK_DP = 128
// Desktop moves bars 72px on its 148px mark; keep the same proportion.
private const val SLIDE = 72f / 148f
private const val DRIFT = 14f / 148f

@Composable
fun StartupSplash(ready: Boolean, onDone: () -> Unit) {
    val t = LocalStill.current
    val context = LocalContext.current
    val reduced = remember {
        android.provider.Settings.Global.getFloat(context.contentResolver, android.provider.Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f
    }
    val paths = remember { MARK_BARS.map { PathParser().parsePathString(it.first).toPath() } }
    val enter = remember { MARK_BARS.map { Animatable(if (reduced) 1f else 0f) } }
    val breath = remember { MARK_BARS.map { Animatable(1f) } }
    val drift = remember { MARK_BARS.map { Animatable(0f) } }
    val markScale = remember { Animatable(if (reduced) 1f else 0.94f) }
    val markAlpha = remember { Animatable(if (reduced) 0f else 1f) }
    val glow = remember { Animatable(0f) }
    val fade = remember { Animatable(1f) }
    val isReady by rememberUpdatedState(ready)
    val done by rememberUpdatedState(onDone)
    val markPx = with(LocalDensity.current) { MARK_DP.dp.toPx() }

    LaunchedEffect(Unit) {
        val started = SystemClock.uptimeMillis()
        val elapsed = { SystemClock.uptimeMillis() - started }
        if (reduced) {
            markAlpha.animateTo(1f, tween(120))
            while (!(isReady && elapsed() >= 120) && elapsed() < 2200) delay(16)
            fade.animateTo(0f, tween(120))
            done()
            return@LaunchedEffect
        }
        MARK_BARS.forEachIndexed { i, (_, _, order) ->
            launch { delay(20L + order * 35L); enter[i].animateTo(1f, tween(340, easing = LinearEasing)) }
        }
        launch { markScale.animateTo(1f, tween(420, easing = StillTokens.ease)) }
        launch { delay(60); glow.animateTo(1f, tween(460, easing = StillTokens.ease)) }
        // Work in progress, not a frozen picture: a wave down the bars.
        val waves = MARK_BARS.indices.map { i ->
            launch {
                delay(480L + i * 90L)
                while (true) {
                    breath[i].animateTo(0.55f, tween(600, easing = BREATHE))
                    breath[i].animateTo(1f, tween(600, easing = BREATHE))
                }
            }
        }
        // The whole mark is built before it may leave.
        while (!(isReady && elapsed() >= 460) && elapsed() < 2200) delay(16)
        waves.forEach { it.cancel() }
        breath.forEach { launch { it.animateTo(1f, tween(120)) } }
        MARK_BARS.forEachIndexed { i, (_, _, order) ->
            launch { delay((2L - order) * 16L); drift[i].animateTo(1f, tween(220, easing = LEAVE)) }
        }
        launch { markScale.animateTo(1.08f, tween(220, easing = LEAVE)) }
        launch { markAlpha.animateTo(0f, tween(220, easing = LEAVE)) }
        fade.animateTo(0f, tween(240, easing = StillTokens.easeOut))
        done()
    }

    Box(
        Modifier
            .fillMaxSize()
            .graphicsLayer { alpha = fade.value }
            .background(Color.Black)
            // Touches wait until the page is there.
            .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) {},
        contentAlignment = Alignment.Center,
    ) {
        // A soft light behind the bars; OLED keeps the space between them pure black.
        if (t.name != "oled") {
            Canvas(Modifier.size((MARK_DP + 180).dp).graphicsLayer {
                alpha = glow.value * markAlpha.value
                scaleX = 0.7f + 0.3f * glow.value
                scaleY = scaleX
            }) {
                drawCircle(Brush.radialGradient(
                    0f to Color(1f, 1f, 0.98f, 0.10f),
                    0.55f to Color(1f, 1f, 0.98f, 0.035f),
                    1f to Color.Transparent,
                ))
            }
        }
        Box(Modifier.size(MARK_DP.dp).graphicsLayer {
            scaleX = markScale.value
            scaleY = markScale.value
            alpha = markAlpha.value
        }) {
            // A pack's logo stands in for the bars, still and whole.
            val logo = packLogo()
            if (logo != null) PackSvg(logo, BAR_COLOR, MARK_DP.dp)
            else paths.forEachIndexed { i, path ->
                val side = MARK_BARS[i].second
                Canvas(Modifier.matchParentSize().graphicsLayer {
                    val p = enter[i].value
                    val e = ENTER.transform(p)
                    translationX = side * SLIDE * markPx * (1f - e) - side * DRIFT * markPx * drift[i].value
                    scaleX = 0.55f + 0.45f * e
                    alpha = (p / 0.45f).coerceAtMost(1f) * breath[i].value
                }) {
                    // The mark's 1024 grid, cropped to 200..824 as on desktop.
                    scale(size.width / 624f, pivot = Offset.Zero) {
                        translate(-200f, -200f) { drawPath(path, BAR_COLOR) }
                    }
                }
            }
        }
    }
}

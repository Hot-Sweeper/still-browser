package app.still.browser.ui

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.waitForUpOrCancellation
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import app.still.browser.R

/** Still UI, Home and search. Keep these in step with Still Music's flat SearchPill and HomeHead. */
internal val SearchHeight = 52.dp
internal val SearchWidth = 600.dp
internal val SearchHint = Type.body.copy(fontSize = 16.sp, lineHeight = 20.sp)
internal val SearchTyped = SearchHint.copy(fontWeight = FontWeight(580))

@Composable
internal fun SearchBrand(modifier: Modifier) {
    val ink = LocalStill.current.c.text
    val density = LocalDensity.current
    Row(modifier.height(52.dp), verticalAlignment = Alignment.CenterVertically) {
        val height = 36.dp * (48f / 56f)
        Canvas(Modifier.size(height * (30f / 22f), height)) {
            val u = size.height / 22f
            repeat(5) { i ->
                val h = when (i) { 0, 4 -> 8f; 1, 3 -> 16f; else -> 22f } * u
                drawRoundRect(ink, Offset(i * 6.5f * u, (size.height - h) / 2), Size(4f * u, h), CornerRadius(2f * u))
            }
        }
        Spacer(Modifier.width(12.dp))
        BasicText(
            stringResource(R.string.app_name), Modifier.semantics { heading() }, maxLines = 1,
            style = TextStyle(
                color = ink, fontFamily = Inter, fontWeight = FontWeight(650), letterSpacing = (-0.04).em,
                fontSize = with(density) { 36.dp.toSp() }, lineHeight = with(density) { 42.dp.toSp() },
            ),
        )
    }
}

@Composable
internal fun SearchPlaceholder() {
    BasicText(
        stringResource(R.string.search_hint), style = SearchHint.copy(color = LocalStill.current.c.muted),
        maxLines = 1, softWrap = false, overflow = TextOverflow.Ellipsis,
    )
}

@Composable
internal fun SearchPill(
    modifier: Modifier,
    focused: Boolean,
    site: (@Composable () -> Unit)? = null,
    content: @Composable RowScope.() -> Unit,
) {
    val t = LocalStill.current
    var pressed by remember { mutableStateOf(false) }
    val press by animateFloatAsState(
        if (pressed) 1f else 0f,
        tween(if (pressed) StillTokens.pressInMs else StillTokens.pressOutMs, easing = StillTokens.easeOutStrong),
        label = "search press",
    )
    // Match Music's sRGB mix. Rounding alpha before compositing changes the dark fill by one shade.
    val amount = 0.07f + 0.03f * press
    val page = t.canvas
    val ink = t.c.text
    val fill = Color(
        page.red + (ink.red - page.red) * amount,
        page.green + (ink.green - page.green) * amount,
        page.blue + (ink.blue - page.blue) * amount,
    )
    Row(
        modifier
            // Observe the press without taking taps, selection, holds or sheet drags from the browser.
            .pointerInput(Unit) {
                awaitEachGesture {
                    awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
                    pressed = true
                    try { waitForUpOrCancellation(PointerEventPass.Initial) } finally { pressed = false }
                }
            }
            .graphicsLayer {
                scaleX = if (android.animation.ValueAnimator.areAnimatorsEnabled()) 1f + (StillTokens.rowPressScale - 1f) * press else 1f
                scaleY = scaleX
            }
            .clip(CircleShape)
            .background(fill)
            .then(if (focused) Modifier.border(1.dp, t.c.accent.copy(alpha = 0.55f), CircleShape) else Modifier)
            .padding(start = 10.dp, end = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        // The 36 dp site button keeps its hit area. Its 20 dp glyph starts at 18 dp, the words at 50 dp.
        Box(Modifier.size(36.dp), contentAlignment = Alignment.Center) {
            if (site != null) site() else GlyphIcon(Glyph.Search, if (focused) t.c.text else t.c.muted, 20.dp)
        }
        Spacer(Modifier.width(4.dp))
        content()
    }
}

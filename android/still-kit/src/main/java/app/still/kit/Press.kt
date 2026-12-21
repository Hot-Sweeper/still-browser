// Still's press: one rounded highlight in the text colour, and the press scale. Timings
// come from the theme's motion, so a pack's look reaches every press.
package app.still.kit

import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.graphics.shadow.Shadow
import androidx.compose.ui.draw.dropShadow
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.IndicationNodeFactory
import androidx.compose.foundation.interaction.FocusInteraction
import androidx.compose.foundation.interaction.InteractionSource
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.PressInteraction
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.background
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.drawscope.ContentDrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.node.CompositionLocalConsumerModifierNode
import androidx.compose.ui.node.DelegatableNode
import androidx.compose.ui.node.DrawModifierNode
import androidx.compose.ui.node.currentValueOf
import androidx.compose.ui.node.invalidateDraw
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch

/**
 * Still's press: one rounded highlight, the text colour at 10 % (still-ui.css
 * --st-fill-press), in over press-in and out over press-out, drawn behind the content.
 * Nothing grows from the finger. Rows set it in from their edges ([SettingsPress],
 * [MenuPress]); inside a clip (round buttons, pills) the clip shapes it. Keyboard focus
 * rings the same shape. Give it as the app's LocalIndication.
 */
class StillPress(val inset: Dp = 0.dp, val insetV: Dp = 0.dp, val radius: Dp = 12.dp) : IndicationNodeFactory {
    override fun create(interactionSource: InteractionSource): DelegatableNode = PressNode(interactionSource, this)
    override fun equals(other: Any?) = other is StillPress && other.inset == inset && other.insetV == insetV && other.radius == radius
    override fun hashCode() = (inset.value * 31f + insetV.value * 7f + radius.value).toInt()

    /** The highlight's rectangle in a node [w] by [h] px at [density], its corners times the look's [round]. */
    fun rect(w: Float, h: Float, density: Float, round: Float = 1f): RoundRect {
        val x = inset.value * density; val y = insetV.value * density
        val rw = (w - 2 * x).coerceAtLeast(0f); val rh = (h - 2 * y).coerceAtLeast(0f)
        val r = minOf(radius.value * density * round, rw / 2f, rh / 2f)
        return RoundRect(x, y, x + rw, y + rh, CornerRadius(r))
    }

    companion object {
        /** still-ui.css --st-fill-press: the text colour at 10 %. */
        const val ALPHA = 0.10f
    }
}

/** Every touchable thing's press unless it says otherwise. */
val StillRipple = StillPress()
/** A settings row on its card: 4 dp in, corners concentric with the card's 16. */
val SettingsPress = StillPress(4.dp, 2.dp, 12.dp)
/** A menu or sheet row with a glyph: 8 dp in, Still's 12 dp corners. */
val MenuPress = StillPress(8.dp, 2.dp)

/** [press]'s shape as an outline, for a row that lifts (its shadow and edge follow the same shape). */
fun pressShape(press: StillPress, round: Float = 1f): Shape = object : Shape {
    override fun createOutline(size: Size, layoutDirection: LayoutDirection, density: Density) = Outline.Rounded(press.rect(size.width, size.height, density.density, round))
}

private class PressNode(private val source: InteractionSource, private val press: StillPress) : Modifier.Node(), DrawModifierNode, CompositionLocalConsumerModifierNode {
    private val light = Animatable(0f)
    private var focused = false
    private var ring: Stroke? = null
    private val path = Path()
    private var pathFor = Size.Unspecified
    private var pathRound = 1f

    override fun onAttach() {
        coroutineScope.launch {
            source.interactions.collect { i ->
                val m = currentValueOf(LocalStill).motion
                when (i) {
                    is PressInteraction.Press -> launch { light.animateTo(1f, tween(m.pressInMs, easing = m.easeOut)) { invalidateDraw() } }
                    is PressInteraction.Release, is PressInteraction.Cancel -> launch {
                        // A quick tap is seen whole before it fades.
                        if (light.value < 1f) light.animateTo(1f, tween((m.pressInMs * (1f - light.value)).toInt(), easing = m.easeOut)) { invalidateDraw() }
                        light.animateTo(0f, tween(m.pressOutMs, easing = m.easeOutStrong)) { invalidateDraw() }
                    }
                    is FocusInteraction.Focus -> { focused = true; invalidateDraw() }
                    is FocusInteraction.Unfocus -> { focused = false; invalidateDraw() }
                }
            }
        }
    }

    override fun ContentDrawScope.draw() {
        val a = light.value
        if (a > 0.001f || focused) {
            val t = currentValueOf(LocalStill)
            val round = t.shape.radius
            if (pathFor != size || pathRound != round) { path.reset(); path.addRoundRect(press.rect(size.width, size.height, density, round)); pathFor = size; pathRound = round }
            if (a > 0.001f) drawPath(path, t.c.text, alpha = StillPress.ALPHA * a)
            if (focused) drawPath(path, t.c.text.copy(alpha = 0.6f), style = ring ?: Stroke(2.dp.toPx()).also { ring = it })
        }
        drawContent()
    }
}

/** Presses down to [scaleTo] within the first frame and springs back, like Still's controls. */
@Composable
fun Modifier.pressable(source: MutableInteractionSource, scaleTo: Float = LocalStill.current.shape.pressScale): Modifier {
    val m = LocalStill.current.motion
    val pressed by source.collectIsPressedAsState()
    val to = if (reducedMotion()) 1f else scaleTo
    val s by animateFloatAsState(if (pressed) to else 1f, tween(if (pressed) m.pressInMs else m.pressOutMs, easing = m.easeOutStrong), label = "press")
    return this.scale(s)
}

/**
 * A row, tile or card the finger presses: the whole thing scales to the row press scale and
 * springs back, clipped to [shape], on [fill] when given, with a light tap as it goes down
 * ([tap] false: a row whose control says something itself, like a switch).
 */
@Composable
fun Modifier.pressRow(shape: Shape, enabled: Boolean = true, fill: Color? = null, tap: Boolean = true, onClick: () -> Unit): Modifier {
    val source = remember { MutableInteractionSource() }
    return this
        .pressable(source, LocalStill.current.shape.rowPressScale)
        .clip(shape)
        .then(if (fill != null) Modifier.background(fill) else Modifier)
        .clickable(source, LocalIndication.current, enabled = enabled, tap = if (tap) Tap.Press else Tap.None, onClick = onClick)
}

/** The system asks for less motion (animator duration scale 0): things appear at once. */
@Composable
fun reducedMotion(): Boolean {
    val cr = LocalContext.current.contentResolver
    return remember { android.provider.Settings.Global.getFloat(cr, android.provider.Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f }
}

/**
 * A see-through colour on a glyph that is both filled and stroked would paint where the two
 * overlap twice: a darker rim. Such a glyph is drawn solid and faded as a whole.
 */
internal fun glyphFade(color: Color, overlaps: Boolean) = if (overlaps && color.alpha < 1f) color.alpha else 1f
internal fun Modifier.faded(alpha: Float) = if (alpha < 1f) graphicsLayer { this.alpha = alpha } else this

/** A token's shadow layers behind [shape]. */
internal fun Modifier.shadows(layers: List<StillShadow>, shape: androidx.compose.ui.graphics.Shape): Modifier =
    layers.fold(this) { m, s -> m.dropShadow(shape, Shadow(s.blur.dp, s.color, offset = DpOffset(s.x.dp, s.y.dp))) }

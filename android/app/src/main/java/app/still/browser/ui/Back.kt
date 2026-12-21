package app.still.browser.ui

import androidx.activity.compose.PredictiveBackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.unit.dp
import kotlin.coroutines.cancellation.CancellationException

/**
 * Predictive back (still-ecosystem DESIGN.md, Back (Android)): what back
 * would close follows the back swipe 1:1 through [onProgress] (0..1) and
 * the screen behind shows before you let go; let go and [onBack] runs, a
 * short pull springs back through [onCancel]. Three-button navigation
 * simply runs [onBack].
 */
@Composable
fun BackFollow(enabled: Boolean = true, onProgress: suspend (Float) -> Unit, onCancel: () -> Unit, onBack: () -> Unit) {
    PredictiveBackHandler(enabled) { progress ->
        try {
            progress.collect { onProgress(it.progress) }
            onBack()
        } catch (c: CancellationException) {
            onCancel()
            throw c
        }
    }
}

/** How far a sheet goes with a full back swipe, as a share of its height. */
const val BACK_SHEET_TRAVEL = 0.35f

/** The shared sheet's grab handle: 36 x 4 dp at 22 % text. */
@Composable
fun SheetHandle(modifier: Modifier = Modifier) {
    val t = LocalStill.current
    Box(modifier.fillMaxWidth().padding(top = 4.dp, bottom = 6.dp), contentAlignment = Alignment.Center) {
        Box(Modifier.size(36.dp, 4.dp).clip(RoundedCornerShape(2.dp)).background(t.c.text.copy(alpha = 0.22f)))
    }
}

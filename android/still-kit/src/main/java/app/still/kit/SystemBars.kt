// Android's own bars over a Still page: the clock at the top, the gesture line or the three
// buttons at the bottom, readable on whatever really lies under them.
package app.still.kit

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.view.View
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalView
import androidx.core.view.WindowCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner

/** Black icons read better than white ones on [under] (WCAG contrast). */
fun darkIconsOn(under: Color): Boolean {
    val l = under.luminance()
    return (l + 0.05f) / 0.05f > 1.05f / (l + 0.05f)
}

/** What an open [Sheet] lays over the page: its [scrim] everywhere, itself over the bottom bar (null while it is not there). */
internal class SheetCover(val scrim: () -> Color, val sheet: () -> Color?)

/**
 * The one call for Android's bars, inside [StillThemed], once per activity. The page draws to
 * the edges, both bars are clear (no grey band behind the three buttons), and each bar's icons
 * are dark or light by the real colour under them: the look's canvas with a pack's colours,
 * dimmed while a kit [Sheet] is open, the sheet itself at the bottom. An app that puts
 * something else there says so: [top] under the status bar, [bottom] under the navigation bar
 * (its own bar or full screen player, its own dimmed sheet).
 *
 * Android puts the bars of the activity's theme back on a configuration change the activity
 * handles itself, and other windows leave theirs behind, so they are set again on each of
 * those and on coming back.
 */
@Composable
fun SystemBars(top: Color = LocalStill.current.canvas, bottom: Color = LocalStill.current.canvas) {
    val view = LocalView.current
    val activity = remember(view) { view.context.activity() }
    // Before the first frame is measured, so nothing moves when the page reaches the edges.
    remember(activity) {
        val clear = SystemBarStyle.dark(android.graphics.Color.TRANSPARENT)
        (activity as? ComponentActivity)?.enableEdgeToEdge(clear, clear)
        activity
    }
    val canvas = LocalStill.current.canvas
    val atTop by rememberUpdatedState(top.compositeOver(canvas))
    val atBottom by rememberUpdatedState(bottom.compositeOver(canvas))
    val layer = LocalSheetLayer.current
    val insets = WindowInsets.navigationBars
    val density = LocalDensity.current
    val direction = LocalLayoutDirection.current
    // Yes or no, so a sheet on its way recomposes nothing until an icon has to change.
    val status by remember(layer) {
        derivedStateOf { darkIconsOn(layer?.covers.orEmpty().fold(atTop) { under, c -> c.scrim().compositeOver(under) }) }
    }
    val navigation by remember(layer, insets, density, direction) {
        derivedStateOf {
            // Three buttons on a turned phone stand at its side, over the page and never over the sheet.
            val side = insets.getBottom(density) == 0 && (insets.getLeft(density, direction) > 0 || insets.getRight(density, direction) > 0)
            darkIconsOn(layer?.covers.orEmpty().fold(if (side) atTop else atBottom) { under, c ->
                val dimmed = c.scrim().compositeOver(under)
                (if (side) null else c.sheet())?.compositeOver(dimmed) ?: dimmed
            })
        }
    }
    val config = LocalConfiguration.current
    val owner = LocalLifecycleOwner.current
    var resumes by remember { mutableIntStateOf(0) }
    DisposableEffect(owner) {
        val watch = LifecycleEventObserver { _, e -> if (e == Lifecycle.Event.ON_RESUME) resumes++ }
        owner.lifecycle.addObserver(watch)
        onDispose { owner.lifecycle.removeObserver(watch) }
    }
    // With the frame that changes the page, the first one too.
    DisposableEffect(activity, status, navigation) {
        activity?.bars(view, status, navigation)
        onDispose { }
    }
    // After Android has put its own back.
    LaunchedEffect(config, resumes) { activity?.bars(view, status, navigation) }
}

private fun Activity.bars(view: View, status: Boolean, navigation: Boolean) {
    // Android's own band behind three buttons would lie between them and the page.
    window.isNavigationBarContrastEnforced = false
    WindowCompat.getInsetsController(window, view).run {
        isAppearanceLightStatusBars = status
        isAppearanceLightNavigationBars = navigation
    }
}

private tailrec fun Context.activity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.activity()
    else -> null
}

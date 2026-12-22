// Trusted parts (plans/PACK-FORMAT.md, Trusted parts): what a person reads before they trust
// something looks like Still, whatever pack is on. The kit marks its own (Connect, Devices,
// Updates, the review before a pack with code is added, warnings, a refusal's toast); an app marks what it draws
// itself: its permission rows and its plugin review. The twin of StillUI.trusted.
package app.still.kit

import androidx.compose.foundation.text.selection.LocalTextSelectionColors
import androidx.compose.foundation.text.selection.TextSelectionColors
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import app.still.kit.packs.TrustedColors

/** Inside a trusted part: no pack's icon, picture, font or sound. */
val LocalTrusted = staticCompositionLocalOf { false }

/**
 * [content] as Still draws it. A row stands on the pack's page and keeps its ground, text and
 * shape; its icons, font and the colours that mean something (danger, on, changed) are
 * Still's, moved only as far as that ground needs. [sheet]: a surface of its own, a [Sheet]
 * or a window, all of it Still's. Read [LocalStill] inside [content], not outside it.
 */
@Composable
fun Trusted(sheet: Boolean = false, content: @Composable () -> Unit) {
    val page = LocalStill.current
    val still = remember(page, sheet) { if (sheet) page.trustedSheet() else page.trustedRow() }
    val m = StillLook.Still.motion
    CompositionLocalProvider(
        LocalTrusted provides true, LocalStill provides still, LocalPacks provides null,
        LocalStillIcons provides emptyMap(), LocalStillIconMotion provides StillIconMotion(m.glide(300), m.ease),
        LocalTextSelectionColors provides TextSelectionColors(handleColor = still.c.text, backgroundColor = still.c.text.copy(alpha = .28f)),
        content = content,
    )
}

/** Still alone, in the page's theme. */
internal fun StillTheme.trustedSheet(): StillTheme = theme(name, dark)

/** The page's ground and text, with Still's font and the colours that mean something. */
internal fun StillTheme.trustedRow(): StillTheme {
    val cx = if (!dark) "light" else if (name == "oled") "oled" else "dark"
    val own = StillLook.Still.colors(cx)
    fun whole(v: Float) = Math.round(v * 255.0).toDouble()
    val sure = TrustedColors.of(doubleArrayOf(whole(canvas.red), whole(canvas.green), whole(canvas.blue), 1.0), cx)
    fun of(key: String) = StillLook.argb(sure.getValue(key))!!
    return copy(
        c = c.copy(
            switchOn = of("still-switch-on"), danger = of("still-danger"), dangerPress = of("still-danger-press"), changed = of("still-changed"),
            // Notes take the accent in Light: a pack's red one would read as an error.
            accent = if (c.accent == own.accent) c.accent else c.muted,
        ),
        type = StillType(look.typeScale, Inter),
    )
}

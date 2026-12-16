package app.still.browser.ui

import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import app.still.browser.R
import app.still.browser.sync.Release

/** Only the version is tappable while there is no separate action. */
@Composable
internal fun UpdateRow(
    version: String, release: Release?, checking: Boolean, checkFailed: Boolean,
    progress: Float?, problem: String?, automatic: Boolean, check: () -> Unit, install: () -> Unit,
    quiet: Boolean = false,
) {
    val t = LocalStill.current
    val current = stringResource(R.string.whats_new_title, version)
    val secondary = if (t.dark) t.c.muted else t.c.accent
    if (checking || release == null) {
        val failed = !checking && checkFailed
        StillUpdateRow(
            if (checking || failed) current else stringResource(R.string.up_to_date, version),
            when {
                checking -> stringResource(R.string.update_checking)
                failed -> stringResource(R.string.update_check_failed)
                else -> null
            },
            { GlyphIcon(Glyph.Check, t.c.muted) }, Inter, t.c.text, secondary, t.canvas,
            modifier = if (checking || failed) Modifier else Modifier.pressRow(RectangleShape, onClick = check),
            action = if (failed) stringResource(R.string.update_retry) else null,
            actionModifier = if (failed) Modifier.pillPress(true, check) else Modifier,
        )
        return
    }

    val failed = problem != null && problem != "allow" && progress == null
    val status = when {
        !quiet && progress != null && progress >= 1f -> stringResource(R.string.update_installing)
        progress != null -> stringResource(R.string.update_downloading, (progress * 100).toInt())
        problem == "allow" -> stringResource(R.string.update_allow)
        problem == "download" -> stringResource(R.string.update_download_failed)
        failed -> stringResource(R.string.update_install_failed)
        automatic -> stringResource(R.string.update_waiting, release.versionName)
        release.whatsNew.isBlank() -> stringResource(R.string.update_detail, release.versionName,
            android.text.format.Formatter.formatShortFileSize(LocalContext.current, release.size))
        else -> null
    }
    StillUpdateRow(
        stringResource(R.string.update_ready_version, release.versionName), status,
        { GlyphIcon(Glyph.Download, t.c.muted) }, Inter, t.c.text, secondary, t.canvas,
        action = stringResource(if (failed) R.string.update_retry else R.string.update_button),
        actionModifier = Modifier.pillPress(progress == null, install),
        progress = progress, notes = release.whatsNew,
    )
}

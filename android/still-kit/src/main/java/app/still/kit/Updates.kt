// Updates (DESIGN.md, Updates): the last group in Settings, the same in every Still app.
// The app's updater owns the work; these rows only show it and pass the taps back.
package app.still.kit

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay

/** A newer build, ready or on its way. */
data class UpdateOffer(val version: String, val notes: List<String> = emptyList())

/**
 * What the app's updater says now. [problem]: one plain line in red (a failed install, a
 * damaged download); [allow]: Android must let the app install apps first; [waits]: checked,
 * it installs as you leave. [previous]: the version kept for Go back; [whatsNew]: this
 * version's notes exist (the What's new row shows).
 */
data class UpdateInfo(
    val appName: String,
    val version: String,
    val checking: Boolean = false,
    val unreachable: Boolean = false,
    val offer: UpdateOffer? = null,
    val progress: Float? = null,
    val installing: Boolean = false,
    val allow: Boolean = false,
    val waits: Boolean = false,
    val problem: String? = null,
    val auto: Boolean = true,
    val previous: String? = null,
    val whatsNew: Boolean = false,
    /** A check has worked since the app started: only then the row says up to date, with the tick. */
    val checked: Boolean = false,
)

/** How many lines of release notes the Update ready row shows. */
const val UPDATE_NOTE_LINES = 3

/**
 * The Updates group: the version row (a tap checks now; "Checking" shows for at least
 * 600 ms), or Update ready with up to three lines of notes, the live state and one Install
 * pill (a ring inside while it downloads); then What's new, Update by itself, and the
 * previous build under a fold that says plainly what Android allows.
 */
@Composable
fun UpdatesGroup(
    info: UpdateInfo,
    onCheck: () -> Unit,
    onInstall: () -> Unit,
    onAuto: (Boolean) -> Unit,
    onWhatsNew: () -> Unit,
    title: String = stringResource(R.string.still_updates),
) {
    SettingsGroup(title) {
        // No pack changes what an update says (Trusted parts).
        Trusted {
            val offer = info.offer
            if (offer == null) VersionRow(info, onCheck) else UpdateReadyRow(info, offer, onInstall)
            if (info.whatsNew) {
                Hairline()
                SettingsRow(StillGlyph.Star, stringResource(R.string.still_update_whatsnew, info.version), stringResource(R.string.still_update_whatsnew_note), onClick = onWhatsNew)
            }
            Hairline()
            SwitchRow(StillGlyph.Reload, stringResource(R.string.still_update_auto), stringResource(R.string.still_update_auto_note), info.auto, onAuto)
            info.previous?.let { kept ->
                Hairline()
                GoBackFold(info.appName, kept)
            }
        }
    }
}

/** "Still Music 0.9.10", and "up to date" with the tick once a check has worked: the whole row checks now. */
@Composable
fun VersionRow(info: UpdateInfo, onCheck: () -> Unit) {
    val th = LocalStill.current
    // "Checking" stays at least 600 ms, so a quick answer is still seen as one.
    var since by remember { mutableLongStateOf(0L) }
    var hold by remember { mutableStateOf(false) }
    LaunchedEffect(info.checking) {
        if (info.checking) { since = System.currentTimeMillis(); hold = true }
        else if (hold) { delay((600 - (System.currentTimeMillis() - since)).coerceAtLeast(0)); hold = false }
    }
    val checking = info.checking || hold
    val known = info.checked && !checking && !info.unreachable
    SettingsRow(
        if (known) StillGlyph.Check else StillGlyph.Reload,
        stringResource(if (known) R.string.still_app_up_to_date else R.string.still_app_version, info.appName, info.version),
        when { checking -> stringResource(R.string.still_update_checking); info.unreachable -> stringResource(R.string.still_update_unreachable); else -> null },
        shimmer = checking, onClick = onCheck, chevron = false,
    )
    info.problem?.let { BasicText(it, Modifier.padding(start = 52.dp, end = 16.dp, bottom = 12.dp), style = th.type.small.copy(color = th.danger)) }
}

/** "Update ready, 0.9.10": notes, the live state, and the one pill. */
@Composable
fun UpdateReadyRow(info: UpdateInfo, offer: UpdateOffer, onInstall: () -> Unit) {
    val th = LocalStill.current
    val p = info.progress
    val state = when {
        info.installing || (p != null && p >= 1f) -> stringResource(R.string.still_update_installing)
        p != null -> stringResource(R.string.still_update_getting, (p * 100).toInt())
        info.allow -> stringResource(R.string.still_update_allow, info.appName)
        info.waits && info.auto && info.problem == null -> stringResource(R.string.still_update_waits)
        else -> null
    }
    SettingsRow({ GlyphIcon(StillGlyph.Download, th.c.muted, 20.dp) }, stringResource(R.string.still_update_ready, offer.version), null,
        supporting = { style ->
            if (offer.notes.isNotEmpty()) BasicText(offer.notes.joinToString("\n"), style = style, maxLines = UPDATE_NOTE_LINES, overflow = TextOverflow.Ellipsis)
            if (state != null) BasicText(state, style = style)
            if (info.problem != null) BasicText(info.problem, style = style.copy(color = th.danger))
        }) {
        ActionPill(stringResource(R.string.still_update_install), onInstall, filled = true, height = 36.dp, busy = p != null || info.installing, progress = p?.takeIf { it < 1f }, compact = true)
    }
}

/**
 * Go back to the previous version, folded. Android installs only forward (a lower version
 * needs uninstalling, which clears the phone's data), so the fold keeps the previous build
 * and says so plainly instead of offering a step back that cannot happen.
 */
@Composable
fun GoBackFold(appName: String, kept: String) {
    val th = LocalStill.current
    val m = th.motion
    var open by rememberSaveable { mutableStateOf(false) }
    val turn by animateFloatAsState(if (open) 180f else 0f, tween(m.pressOutMs, easing = m.easeOut), label = "fold")
    SettingsRow(StillGlyph.History, stringResource(R.string.still_update_back), stringResource(R.string.still_update_back_kept, appName, kept),
        onClick = { open = !open }, chevron = false,
        trailing = { GlyphIcon(StillGlyph.ChevronDown, th.c.muted, 16.dp, Modifier.graphicsLayer { rotationZ = turn }) })
    AnimatedVisibility(open,
        enter = expandVertically(tween(m.fold(240), easing = m.easeOut)) + fadeIn(),
        exit = shrinkVertically(tween(m.fold(200), easing = m.easeOut)) + fadeOut()) {
        BasicText(stringResource(R.string.still_update_back_android, appName, kept), Modifier.padding(start = 52.dp, end = 16.dp, bottom = 14.dp), style = th.type.small.copy(color = th.c.muted))
    }
}

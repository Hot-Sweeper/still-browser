// Devices (DESIGN.md, Devices; plans/HOME-SYNC.md): the phone's side of the group every Still
// app shows in Settings. Home (off until a device is connected), held removals, the connected
// devices with when they last synced and Disconnect (with Undo, kept by the phone itself on
// disk, so leaving the app cannot lose it), and Connect a device: type the computer's name in
// Tailscale, both screens show the same six digits, both press Connect. The words match the
// desktop group (ui/still-ui.js devices). Android 12: the group says sync needs Android 13.
package app.still.kit

import android.os.Handler
import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import app.still.kit.sync.PhoneSync
import app.still.kit.sync.StillPhoneSync
import app.still.kit.sync.SyncDevice
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** A device's kind as its icon (the desktop group's KIND_ICON). */
fun kindGlyph(kind: String?): StillGlyph = when (kind) {
    "phone" -> StillGlyph.Phone
    "watch" -> StillGlyph.Watch
    "tablet" -> StillGlyph.Tablet
    "laptop" -> StillGlyph.Laptop
    "desktop" -> StillGlyph.Desktop
    else -> StillGlyph.Computer
}

/** How long ago, in words: "just now", "2 min ago", "yesterday" (the desktop group's sinceWords). */
object SinceWords {
    sealed class Ago {
        data object JustNow : Ago()
        data class Minutes(val n: Int) : Ago()
        data class Hours(val n: Int) : Ago()
        data object Yesterday : Ago()
        data class Days(val n: Int) : Ago()
    }

    fun of(at: Long, now: Long): Ago {
        val min = maxOf(0L, Math.round((now - at) / 60000.0)).toInt()
        if (min < 1) return Ago.JustNow
        if (min < 60) return Ago.Minutes(min)
        val hr = Math.round(min / 60.0).toInt()
        if (hr < 24) return Ago.Hours(hr)
        val days = Math.round(hr / 24.0).toInt()
        return if (days == 1) Ago.Yesterday else Ago.Days(days)
    }
}

@Composable
private fun since(at: Long?, now: Long): String? = when (val a = at?.let { SinceWords.of(it, now) }) {
    null -> null
    SinceWords.Ago.JustNow -> stringResource(R.string.still_sync_just_now)
    is SinceWords.Ago.Minutes -> pluralStringResource(R.plurals.still_sync_minutes, a.n, a.n)
    is SinceWords.Ago.Hours -> pluralStringResource(R.plurals.still_sync_hours, a.n, a.n)
    SinceWords.Ago.Yesterday -> stringResource(R.string.still_sync_yesterday)
    is SinceWords.Ago.Days -> pluralStringResource(R.plurals.still_sync_days, a.n, a.n)
}

/**
 * The app's PhoneSync, null below Android 13 and while the Keystore cannot open its keys (asked
 * again by itself). Call it once near the app's root: it syncs when the app comes to the front
 * and a few seconds after a pack change, and the packs engine reads the folder again when sync
 * changed it. [app]: "still-music"; [appName]: "Still Music". Which settings stay on this phone
 * comes from [packs]' own contract (`local: true`), so nothing has to be listed; [localSettings]
 * adds more. [approvals]: this phone's module approvals; packs with modules it does not name stay off.
 */
@Composable
fun rememberPhoneSync(app: String, appName: String, packs: PacksState? = null, localSettings: List<String> = emptyList(), approvals: () -> Map<String, String> = { emptyMap() }): PhoneSync? {
    val context = LocalContext.current
    val approved by rememberUpdatedState(approvals)
    val contract = packs?.engine?.contract
    fun ask() = StillPhoneSync.get(context, app, appName, localSettings, { approved() }, contract = contract)
    var made by remember(app, contract, localSettings) { mutableStateOf(ask()) }
    if (made == null && StillPhoneSync.supported) DisposableEffect(app, contract, localSettings) {
        // A Keystore that did not answer: a few tries soon, then each time the app comes to the front.
        val main = Handler(Looper.getMainLooper())
        val again = Runnable { if (made == null) made = ask() }
        for (ms in longArrayOf(2_000, 10_000, 60_000)) main.postDelayed(again, ms)
        val owner = activityOf(context)
        val watch = LifecycleEventObserver { _, ev -> if (ev == Lifecycle.Event.ON_START) again.run() }
        owner?.lifecycle?.addObserver(watch)
        onDispose { main.removeCallbacks(again); owner?.lifecycle?.removeObserver(watch) }
    }
    val sync = made ?: return null
    DisposableEffect(sync, packs) {
        val main = Handler(Looper.getMainLooper())
        val soon = Runnable { sync.syncSoon() }
        val offReload = StillPhoneSync.onPacks { packs?.engine?.reload() }
        // After a change here: once it settles, so a run of taps is one sync.
        val offEngine = packs?.engine?.on { e -> if (e.kind != "sync" && e.kind != "start" && e.kind != "form") { main.removeCallbacks(soon); main.postDelayed(soon, 4000) } }
        // When the app comes to the front, and while it stays there: a phone never listens, so what
        // the person changes on a computer shows here once it asks again. Nothing while Home is off.
        val often = object : Runnable { override fun run() { sync.syncSoon(); main.postDelayed(this, FRONT_MS) } }
        val owner = activityOf(context)
        val watch = LifecycleEventObserver { _, ev ->
            if (ev == Lifecycle.Event.ON_START) { main.removeCallbacks(often); often.run() } else if (ev == Lifecycle.Event.ON_STOP) main.removeCallbacks(often)
        }
        owner?.lifecycle?.addObserver(watch)
        onDispose { offReload(); offEngine?.invoke(); main.removeCallbacks(soon); main.removeCallbacks(often); owner?.lifecycle?.removeObserver(watch) }
    }
    return sync
}

/** How often an app in front asks its computers again. */
private const val FRONT_MS = 30_000L

private fun activityOf(context: android.content.Context): ComponentActivity? =
    generateSequence(context) { (it as? android.content.ContextWrapper)?.baseContext }.firstOrNull { it is ComponentActivity } as? ComponentActivity

/**
 * The Devices group. [sync]: from [rememberPhoneSync] (null: Android 12 or a Keystore that does
 * not answer; the group says which and stays off). [home]: false where the app shows its own Home row (Still Music).
 * The Home row is there once a device is connected; [homeLine] says only what this app syncs: the packs and settings, or
 * R.string.still_sync_home_library where there is one library. [packs]: names
 * for packs with modules that arrived from another device and stay off here until approved.
 */
@Composable
fun DevicesGroup(sync: PhoneSync?, toasts: StillToasts, packs: PacksState? = null, home: Boolean = true, title: String = stringResource(R.string.still_sync_title), homeLine: String = stringResource(R.string.still_sync_home_line)) {
    var connecting by rememberSaveable { mutableStateOf(false) }
    // No pack changes these rows or the Connect sheet (Trusted parts).
    SettingsGroup(title) {
        Trusted {
            if (sync == null) ConnectUnavailable(stringResource(if (StillPhoneSync.supported) R.string.still_sync_later else R.string.still_sync_needs_13))
            else DeviceRows(sync, toasts, packs, home, homeLine) { connecting = true }
        }
    }
    if (sync != null) Trusted(sheet = true) { ConnectSheet(sync, connecting) { connecting = false } }
}

@Composable
private fun DeviceRows(sync: PhoneSync, toasts: StillToasts, packs: PacksState?, home: Boolean, homeLine: String, onConnect: () -> Unit) {
    val th = LocalStill.current
    val view = LocalView.current
    val scope = rememberCoroutineScope()
    val st by sync.status.collectAsState()
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(Unit) { while (true) { delay(30_000); now = System.currentTimeMillis() } }
    var first = true
    @Composable fun line() { if (!first) Hairline(); first = false }

    if (home && st.devices.isNotEmpty()) {
        line()
        SwitchRow(StillGlyph.Home, stringResource(R.string.still_sync_home), homeLine, st.home) { on -> scope.launch { sync.setHome(on) } }
    }
    // The whole of sync stands still here: first, in one plain line each.
    for (why in st.trouble) troubleText(why)?.let { (what, how) -> line(); InfoRow(StillGlyph.Alert, stringResource(what), stringResource(how)) }
    if (st.disconnected) { line(); InfoRow(StillGlyph.Alert, stringResource(R.string.still_sync_this_disconnected)) }
    if (st.moved) { line(); InfoRow(StillGlyph.Alert, stringResource(R.string.still_sync_moved)) }
    if (st.lost) { line(); InfoRow(StillGlyph.Alert, stringResource(R.string.still_sync_lost), stringResource(R.string.still_sync_lost_why)) }
    if (st.full) { line(); InfoRow(StillGlyph.Alert, stringResource(R.string.still_sync_full), stringResource(R.string.still_sync_full_what)) }
    if (st.again.isNotEmpty()) { line(); InfoRow(StillGlyph.Alert, stringResource(R.string.still_sync_again, st.again.joinToString(", "))) }
    st.held?.let { h ->
        line()
        Column(Modifier.fillMaxWidth().padding(start = 52.dp, end = 14.dp, top = 12.dp, bottom = 12.dp)) {
            BasicText(pluralStringResource(R.plurals.still_sync_held, h.ids.size, h.ids.size, h.by ?: stringResource(R.string.still_sync_another_device)), style = th.type.body.copy(color = th.c.text))
            BasicText(h.names.joinToString(", "), Modifier.padding(top = 2.dp), style = noteStyle())
            Row(Modifier.padding(top = 10.dp)) {
                PillButton(stringResource(R.string.still_sync_keep), { Tactile.play(view, Tap.Tick, sound = false); scope.launch { sync.answerHeld(false) } }, height = 36.dp)
                Spacer(Modifier.width(8.dp))
                PillButton(stringResource(R.string.still_sync_remove), { Tactile.play(view, Tap.Confirm, sound = false); scope.launch { sync.answerHeld(true) } }, height = 36.dp, danger = true)
            }
        }
    }
    val res = LocalContext.current.resources
    for (d in st.devices) {
        line()
        DeviceRow(d, now) {
            Tactile.play(view, Tap.Arm, sound = false)
            // The Undo window is the toast's; the phone keeps the Disconnect on disk until it ends.
            val window = toasts.lifetime(true) + 500
            scope.launch { sync.disconnect(d.id, window) }
            toasts.undoable(res.getString(R.string.still_sync_disconnected, d.name), res.getString(R.string.still_undo),
                undo = { scope.launch { sync.undoDisconnect(d.id) } }, commit = { sync.flush() })
        }
    }
    for ((_, name) in st.disconnecting) { line(); InfoRow(null, stringResource(R.string.still_sync_disconnecting, name)) }
    val names = packs?.let { p -> p.version; (p.engine.list() + p.engine.available()).associate { it.id to it.name } }.orEmpty()
    for (id in st.locked) { line(); InfoRow(StillGlyph.Lock, names[id] ?: id, stringResource(R.string.still_sync_locked, names[id] ?: id)) }
    line()
    ActionRow(StillGlyph.Devices, stringResource(R.string.still_sync_connect), stringResource(R.string.still_sync_connect_line)) { onConnect() }
}

/** Connect a device while it cannot be used: the same row, its icon and title dimmed, and why. No switch: nothing here is off. */
@Composable
private fun ConnectUnavailable(why: String) {
    val th = LocalStill.current
    CompositionLocalProvider(LocalStill provides th.copy(c = th.c.copy(text = th.c.text.copy(alpha = 0.4f)))) {
        Box(Modifier.semantics(mergeDescendants = true) { disabled() }) {
            SettingsRow({ GlyphIcon(StillGlyph.Devices, th.c.muted.copy(alpha = 0.4f), 20.dp) }, stringResource(R.string.still_sync_connect), why)
        }
    }
}

@Composable
private fun DeviceRow(d: SyncDevice, now: Long, onDisconnect: () -> Unit) {
    val th = LocalStill.current
    val whenSynced = since(d.lastSync, now)
    val note = when {
        d.error == "clock-off" -> stringResource(R.string.still_sync_clock_off)
        d.error == "cannot-save" -> stringResource(R.string.still_sync_cannot_save)
        d.error == "not-paired" -> stringResource(R.string.still_sync_not_known)
        d.error != null -> if (whenSynced != null) stringResource(R.string.still_sync_not_reached, whenSynced) else stringResource(R.string.still_sync_not_reached_yet)
        whenSynced != null -> stringResource(R.string.still_sync_last, whenSynced)
        else -> stringResource(R.string.still_sync_not_yet)
    }
    SettingsRow({ GlyphIcon(kindGlyph(d.kind), th.c.muted, 20.dp) }, d.name, note, trailing = {
        PillButton(stringResource(R.string.still_sync_disconnect), onDisconnect, height = 36.dp)
    })
}

/** Why sync stands still on this phone, and what helps (PhoneSyncStatus.trouble). */
private fun troubleText(why: String): Pair<Int, Int>? = when (why) {
    "list" -> R.string.still_sync_trouble_list to R.string.still_sync_trouble_list_what
    "disk" -> R.string.still_sync_trouble_disk to R.string.still_sync_trouble_disk_what
    "files" -> R.string.still_sync_trouble_files to R.string.still_sync_trouble_files_what
    else -> null
}

private fun reasonText(why: String?): Int = when (why) {
    "busy" -> R.string.still_sync_why_busy
    "refused" -> R.string.still_sync_why_refused
    "disconnected" -> R.string.still_sync_why_disconnected
    "they-disconnected" -> R.string.still_sync_why_they_disconnected
    "not-open" -> R.string.still_sync_why_not_open
    "time" -> R.string.still_sync_why_time
    "cancelled" -> R.string.still_sync_why_cancelled
    "unreachable" -> R.string.still_sync_why_unreachable
    "not-found" -> R.string.still_sync_why_not_found
    else -> R.string.still_sync_why_failed
}

/**
 * Connect a device, in the one sheet: with no device yet first what will happen here (nothing is asked
 * before Continue), then the name, the code big on both screens, and done.
 */
@Composable
private fun ConnectSheet(sync: PhoneSync, open: Boolean, onClose: () -> Unit) {
    val th = LocalStill.current
    val view = LocalView.current
    val st by sync.status.collectAsState()
    val c = st.connect
    var typed by rememberSaveable { mutableStateOf("") }
    var begun by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(open) { if (!open) begun = false }
    val intro = c == null && !begun && st.devices.isEmpty()
    val close = {
        if (c != null && c.phase != "done") sync.cancelConnect()
        onClose()
    }
    // Done: a firm tap, the name connected, and the sheet goes by itself.
    LaunchedEffect(c?.phase) {
        if (!open) return@LaunchedEffect
        when (c?.phase) {
            "done" -> { Tactile.play(view, Tap.Confirm, sound = false); delay(900); onClose(); sync.cancelConnect() }
            "failed" -> Tactile.play(view, Tap.Reject, sound = false)
            "code" -> Tactile.play(view, Tap.Arm, sound = false)
        }
    }
    fun go() {
        if (typed.isBlank()) return
        Tactile.play(view, Tap.Press)
        sync.connect(typed)
    }
    Sheet(open, close, footer = {
        Row(Modifier.fillMaxWidth().padding(horizontal = 22.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            Spacer(Modifier.weight(1f))
            when (c?.phase) {
                "code", "waiting" -> {
                    PillButton(stringResource(R.string.still_cancel), close, height = 44.dp)
                    Spacer(Modifier.width(8.dp))
                    PillButton(stringResource(R.string.still_sync_connect_button), { Tactile.play(view, Tap.Confirm, sound = false); sync.confirmConnect() }, filled = true, height = 44.dp, enabled = c.phase == "code")
                }
                "done" -> {}
                "failed" -> {
                    PillButton(stringResource(R.string.still_sync_close), close, height = 44.dp)
                    Spacer(Modifier.width(8.dp))
                    PillButton(stringResource(R.string.still_sync_try_again), { go() }, filled = true, height = 44.dp)
                }
                else -> if (intro) {
                    PillButton(stringResource(R.string.still_cancel), close, height = 44.dp)
                    Spacer(Modifier.width(8.dp))
                    PillButton(stringResource(R.string.still_continue), { Tactile.play(view, Tap.Tick, sound = false); begun = true }, filled = true, height = 44.dp)
                } else {
                    PillButton(stringResource(R.string.still_cancel), close, height = 44.dp)
                    Spacer(Modifier.width(8.dp))
                    PillButton(stringResource(R.string.still_sync_connect_button), { go() }, filled = true, height = 44.dp, enabled = typed.isNotBlank() && c?.phase != "finding")
                }
            }
        }
    }) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 22.dp).padding(top = 6.dp, bottom = 6.dp)) {
            val who = c?.name.orEmpty()
            when (c?.phase) {
                "code", "waiting", "done" -> {
                    BasicText(if (c.phase == "done") stringResource(R.string.still_sync_connected, who) else stringResource(R.string.still_sync_same_code), style = th.type.sheetTitle.copy(color = th.c.text))
                    if (c.phase != "done") BasicText(stringResource(R.string.still_sync_on, who), Modifier.padding(top = 4.dp), style = noteStyle())
                    // The whole address it was reached at, beside the name it gives itself.
                    if (c.phase != "done") c.host?.let { BasicText(it, Modifier.padding(top = 2.dp), style = noteStyle()) }
                    BasicText(c.code.orEmpty(), Modifier.fillMaxWidth().padding(vertical = 22.dp).semantics { liveRegion = LiveRegionMode.Polite },
                        style = th.type.heading.copy(color = th.c.text, fontSize = 44.sp * th.type.scale, lineHeight = 52.sp * th.type.scale, textAlign = TextAlign.Center, fontFeatureSettings = "tnum"))
                    if (c.phase == "waiting") BasicText(stringResource(R.string.still_sync_waiting_for, who), Modifier.fillMaxWidth(), style = noteStyle().copy(textAlign = TextAlign.Center))
                }
                "failed" -> {
                    BasicText(stringResource(R.string.still_sync_connect), style = th.type.sheetTitle.copy(color = th.c.text))
                    BasicText(stringResource(reasonText(c.reason), who), Modifier.padding(top = 8.dp, bottom = 8.dp).semantics { liveRegion = LiveRegionMode.Polite }, style = th.type.body.copy(color = th.c.text))
                    if (c.others.isNotEmpty()) BasicText(stringResource(R.string.still_sync_others, c.others.joinToString(", ")), Modifier.padding(bottom = 8.dp), style = noteStyle())
                    if (c.reason == "disconnected") BasicText(stringResource(R.string.still_sync_comes_over), Modifier.padding(bottom = 8.dp), style = noteStyle())
                }
                else -> if (intro) {
                    BasicText(stringResource(R.string.still_sync_connect), style = th.type.sheetTitle.copy(color = th.c.text))
                    BasicText(stringResource(R.string.still_sync_start_what), Modifier.padding(top = 8.dp), style = th.type.body.copy(color = th.c.text))
                    BasicText(stringResource(R.string.still_sync_start_net), Modifier.padding(top = 10.dp), style = th.type.body.copy(color = th.c.text))
                    BasicText(stringResource(R.string.still_sync_start_off), Modifier.padding(top = 10.dp, bottom = 8.dp), style = noteStyle())
                } else {
                    BasicText(stringResource(R.string.still_sync_connect), style = th.type.sheetTitle.copy(color = th.c.text))
                    BasicText(stringResource(R.string.still_sync_connect_what), Modifier.padding(top = 4.dp), style = noteStyle())
                    BasicText(stringResource(R.string.still_sync_name), Modifier.padding(top = 18.dp, bottom = 6.dp), style = noteStyle())
                    val label = stringResource(R.string.still_sync_name)
                    Box(Modifier.fillMaxWidth().height(46.dp).clip(rounded(12.dp)).background(th.c.text.copy(alpha = 0.07f)).padding(horizontal = 12.dp), contentAlignment = Alignment.CenterStart) {
                        if (typed.isEmpty()) BasicText(stringResource(R.string.still_sync_name_hint), style = th.type.body.copy(color = th.c.muted))
                        BasicTextField(typed, { typed = it.take(120) }, Modifier.fillMaxWidth().semantics { contentDescription = label }, singleLine = true, enabled = c?.phase != "finding",
                            textStyle = th.type.body.copy(color = th.c.text), cursorBrush = SolidColor(th.c.text),
                            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.None, autoCorrectEnabled = false, keyboardType = KeyboardType.Uri, imeAction = ImeAction.Go),
                            keyboardActions = KeyboardActions(onGo = { go() }))
                    }
                    if (c?.phase == "finding") BasicText(stringResource(R.string.still_sync_finding, who), Modifier.padding(top = 10.dp).semantics { liveRegion = LiveRegionMode.Polite }, style = noteStyle())
                }
            }
        }
    }
}

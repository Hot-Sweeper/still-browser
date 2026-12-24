package app.still.browser.ui

import app.still.kit.*

import android.app.KeyguardManager
import android.content.Context
import android.net.Uri
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import app.still.browser.BuildConfig
import app.still.browser.R
import app.still.browser.StillApp
import app.still.browser.sync.SyncException
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import kotlinx.coroutines.launch

data class PairLink(val host: String, val port: Int, val code: String, val key: String?)

fun parsePairLink(text: String): PairLink? {
    if (!text.startsWith("still-pair:")) return null
    val query = text.substringAfter("?", "")
    val params = query.split("&").mapNotNull { part ->
        val i = part.indexOf('=')
        if (i <= 0) null else Uri.decode(part.substring(0, i)) to Uri.decode(part.substring(i + 1).replace("+", " "))
    }.toMap()
    val host = params["h"] ?: return null
    val code = params["c"] ?: return null
    return PairLink(host, params["p"]?.toIntOrNull() ?: 7443, code, params["k"])
}

/** The five bars of Still's mark, drawn, so the screen is not a stock form. */
@Composable
fun StillMark(size: Int = 56) {
    val t = LocalStill.current
    Canvas(Modifier.size(size.dp)) {
        val u = this.size.width / 1024f
        scale(u, u, pivot = Offset.Zero) {
            STILL_MARK.forEach { drawPath(it, t.c.text) }
        }
    }
}

/**
 * The mark as Still Search shows it: the five bars alone in the text colour,
 * no tile, cropped to the bars so it sits close to a name beside it.
 */
@Composable
fun StillBars(size: Int = 44) {
    val t = LocalStill.current
    Canvas(Modifier.size(size.dp)) {
        val u = this.size.width / 622f
        scale(u, u, pivot = Offset.Zero) {
            translate(-201f, -200f) { STILL_MARK.forEach { drawPath(it, t.c.text) } }
        }
    }
}

/**
 * Still's mark, the same five bars as the app icon and desktop's
 * still-mark.svg (in 1024 units): the second bar's right end and the fourth
 * bar's left end curve inward.
 */
private val STILL_MARK = listOf(
    "M382 212H641A49 49 0 0 1 641 310H382A49 49 0 0 1 382 212Z",
    "M296.5 336H617A49.5 49.5 0 0 0 617 435H296.5A49.5 49.5 0 0 1 296.5 336Z",
    "M257 461H766A49 49 0 0 1 766 559H257A49 49 0 0 1 257 461Z",
    "M405.5 584H722.5A49.5 49.5 0 0 1 722.5 683H405.5A49.5 49.5 0 0 0 405.5 584Z",
    "M395 709H641A49.5 49.5 0 0 1 641 808H395A49.5 49.5 0 0 1 395 709Z",
).map { androidx.compose.ui.graphics.vector.PathParser().parsePathString(it).toPath() }

@Composable
fun PairScreen(app: StillApp, link: PairLink?, onDone: (String?) -> Unit) {
    val t = LocalStill.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var typing by remember { mutableStateOf(false) }
    var host by remember { mutableStateOf(link?.host ?: app.store.pairing?.host ?: BuildConfig.DEFAULT_HOST) }
    var code by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var problem by remember { mutableStateOf<String?>(null) }
    // A link (the camera app read a code, or something else opened it) is only an offer: whoever
    // made it would get your passwords and sign-ins, so nothing is sent before you say yes to its address.
    var offered by remember(link) { mutableStateOf(link) }
    val needsLock = !(context.getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager).isDeviceSecure
    val unreachable = stringResource(R.string.unreachable)
    val notTailnet = stringResource(R.string.pair_not_tailnet)

    fun pair(target: PairLink) {
        if (busy) return
        busy = true
        problem = null
        scope.launch {
            try {
                val name = app.sync.pair(target.host, target.port, target.code, target.key)
                onDone(name)
                app.sync.sync()
            } catch (error: SyncException) {
                problem = when (error.message) { "unreachable" -> unreachable; "tailnet" -> notTailnet; else -> error.message }
            } catch (error: Exception) {
                problem = error.message ?: error.toString()
            } finally {
                busy = false
            }
        }
    }

    Box(Modifier.fillMaxSize().background(t.canvas).safeDrawingPadding().imePadding()) {
        Column(
            Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 24.dp, vertical = 28.dp),
            verticalArrangement = Arrangement.Bottom,
        ) {
            Spacer(Modifier.weight(1f))
            StillMark(52)
            Spacer(Modifier.height(28.dp))
            BasicText(stringResource(R.string.pair_title), style = Type.heading.copy(color = t.c.text))
            Spacer(Modifier.height(10.dp))
            BasicText(stringResource(R.string.pair_body), style = Type.body.copy(color = t.c.muted))
            Spacer(Modifier.height(8.dp))
            BasicText(stringResource(R.string.pair_where), style = Type.small.copy(color = t.c.muted))
            Spacer(Modifier.height(28.dp))

            if (needsLock) {
                BasicText(stringResource(R.string.pair_needs_lock), style = Type.body.copy(color = t.c.text))
                Spacer(Modifier.height(20.dp))
            } else if (offered != null) {
                val target = offered!!
                BasicText(stringResource(R.string.pair_confirm, target.host), style = Type.body.copy(color = t.c.text))
                Spacer(Modifier.height(20.dp))
                PillButton(stringResource(R.string.pair_go), { offered = null; pair(target) }, filled = true, height = 52.dp, modifier = Modifier.fillMaxWidth(), enabled = !busy)
            } else {
                PillButton(stringResource(R.string.pair_scan), {
                    val scanner = GmsBarcodeScanning.getClient(context, GmsBarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).build())
                    scanner.startScan()
                        .addOnSuccessListener { barcode -> parsePairLink(barcode.rawValue ?: "")?.let { pair(it) } ?: run { problem = "That code is not from Still." } }
                        .addOnFailureListener { problem = it.message }
                }, filled = true, height = 52.dp, modifier = Modifier.fillMaxWidth(), enabled = !busy)
                Spacer(Modifier.height(10.dp))
                if (!typing) PillButton(stringResource(R.string.pair_type), { typing = true }, height = 52.dp, modifier = Modifier.fillMaxWidth())
                AnimatedVisibility(typing, enter = expandVertically(tween(260, easing = StillTokens.ease)) + fadeIn(tween(200))) {
                    Column {
                        Spacer(Modifier.height(6.dp))
                        Field(stringResource(R.string.pair_host), host, { host = it.trim() }, KeyboardType.Uri, KeyboardCapitalization.None)
                        Spacer(Modifier.height(10.dp))
                        Field(stringResource(R.string.pair_code), code, { value ->
                            val clean = value.uppercase().filter { it.isLetterOrDigit() }.take(8)
                            code = if (clean.length > 4) clean.take(4) + "-" + clean.drop(4) else clean
                        }, KeyboardType.Ascii, KeyboardCapitalization.Characters, mono = true)
                        Spacer(Modifier.height(12.dp))
                        PillButton(stringResource(R.string.pair_go), { pair(PairLink(host, 7443, code, null)) }, filled = true, height = 52.dp,
                            modifier = Modifier.fillMaxWidth(), enabled = !busy && host.isNotBlank() && code.length == 9)
                    }
                }
            }
            Spacer(Modifier.height(16.dp))
            Box(Modifier.fillMaxWidth().height(40.dp), contentAlignment = Alignment.Center) {
                when {
                    busy -> ShimmerText(stringResource(R.string.pairing), Type.body.copy(color = t.c.text))
                    problem != null -> BasicText(problem!!, style = Type.small.copy(color = t.c.text))
                }
            }
            PillButton(stringResource(R.string.pair_not_now), { onDone(null) }, height = 44.dp, modifier = Modifier.align(Alignment.CenterHorizontally))
        }
    }
}

@Composable
private fun Field(label: String, value: String, onChange: (String) -> Unit, type: KeyboardType, caps: KeyboardCapitalization, mono: Boolean = false) {
    val t = LocalStill.current
    Column {
        BasicText(label, style = Type.small.copy(color = t.c.muted), modifier = Modifier.padding(start = 18.dp, bottom = 6.dp))
        Box(
            Modifier
                .fillMaxWidth()
                .height(52.dp)
                .clip(RoundedCornerShape(26.dp))
                .background(t.c.text.copy(alpha = 0.06f))
                .border(1.dp, t.c.text.copy(alpha = 0.1f), RoundedCornerShape(26.dp))
                .padding(horizontal = 18.dp),
            contentAlignment = Alignment.CenterStart,
        ) {
            BasicTextField(
                value, onChange, singleLine = true,
                textStyle = (if (mono) Type.code else Type.body).copy(color = t.c.text),
                cursorBrush = SolidColor(t.c.text),
                keyboardOptions = KeyboardOptions(capitalization = caps, keyboardType = type, imeAction = ImeAction.Done, autoCorrectEnabled = false),
                modifier = Modifier.fillMaxWidth(),
            )
        }
    }
}

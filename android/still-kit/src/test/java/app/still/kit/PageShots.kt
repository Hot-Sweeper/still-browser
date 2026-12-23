package app.still.kit

import android.app.Activity
import android.graphics.Bitmap
import android.graphics.Canvas
import app.still.kit.packs.Json
import app.still.kit.packs.Look
import app.still.kit.packs.StillPacks
import app.still.kit.packs.obj
import java.io.File

/** Leaves a picture of [activity]'s window in build/shots (STILL_KIT_SHOTS); [over] draws on it. Call on the UI thread. */
internal fun shoot(activity: Activity, name: String, over: (Canvas) -> Unit = {}) {
    val v = activity.window.decorView
    val b = Bitmap.createBitmap(v.width, v.height, Bitmap.Config.ARGB_8888)
    Canvas(b).let { v.draw(it); over(it) }
    val f = File(System.getProperty("still.shots") ?: "build/shots", "$name.png").apply { parentFile!!.mkdirs() }
    f.outputStream().use { b.compress(Bitmap.CompressFormat.PNG, 100, it) }
    b.recycle()
}

/** An app that offers lists, positions and gestures (contract-deep.json), with Base on: tabs to order and a place for them. */
internal fun arrangeable(activity: Activity, lang: String = "en"): PacksState {
    val contract = Json.parse(File(System.getProperty("still.fixtures"), "contract-deep.json").readText()).obj()
    return PacksState(StillPacks("still-music", "Still Music", "phone", contract, lang = lang).apply { setOn(Look.BASE_ID, true) }, activity)
}

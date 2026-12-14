package app.still.browser.web

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import app.still.browser.StillApp

/**
 * Measures the on-phone summary models, started from USB debugging only
 * (the receiver needs the DUMP permission, which only the debugging shell
 * holds): `adb shell am broadcast -n app.still.browser/.web.ModelBench
 * --es model <file in the models folder> --es backend gpu|cpu|npu|tensor
 * --es spec off|on|adaptive --es mode bench|answer --ez think false`.
 * Results go to the log under "StillBench".
 */
class ModelBench : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val app = context.applicationContext as StillApp
        OnDeviceModel.bench(
            app,
            intent.getStringExtra("model") ?: OnDeviceModel.variant(app).file,
            intent.getStringExtra("backend") ?: "gpu",
            intent.getStringExtra("spec") ?: "off",
            intent.getStringExtra("mode") ?: "bench",
            intent.getBooleanExtra("think", false),
        )
    }
}

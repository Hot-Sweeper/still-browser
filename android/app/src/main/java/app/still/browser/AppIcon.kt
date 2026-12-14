package app.still.browser

import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager

// The launcher icon matches the chosen theme: the dark tile for dark and OLED,
// the light tile for light. Switched while Still is in the background, since
// some launchers redraw (or briefly drop) the icon when it changes.
object AppIcon {
    private const val DARK = "app.still.browser.IconDark"
    private const val LIGHT = "app.still.browser.IconLight"

    fun apply(context: Context, dark: Boolean) {
        val pm = context.packageManager
        val on = ComponentName(context, if (dark) DARK else LIGHT)
        val off = ComponentName(context, if (dark) LIGHT else DARK)
        if (pm.getComponentEnabledSetting(on) == PackageManager.COMPONENT_ENABLED_STATE_ENABLED &&
            pm.getComponentEnabledSetting(off) == PackageManager.COMPONENT_ENABLED_STATE_DISABLED) return
        // Enable the new one first, so there is never a moment without a launcher entry.
        pm.setComponentEnabledSetting(on, PackageManager.COMPONENT_ENABLED_STATE_ENABLED, PackageManager.DONT_KILL_APP)
        pm.setComponentEnabledSetting(off, PackageManager.COMPONENT_ENABLED_STATE_DISABLED, PackageManager.DONT_KILL_APP)
    }
}

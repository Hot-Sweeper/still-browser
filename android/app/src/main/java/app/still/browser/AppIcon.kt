package app.still.browser

import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager

// The launcher icon matches the chosen theme: a pure black tile for OLED, the
// dark tile for dark, the light tile for light. Switched while Still is in the
// background, since some launchers redraw (or briefly drop) the icon when it changes.
object AppIcon {
    private val looks = mapOf(
        "oled" to "app.still.browser.IconOled",
        "dark" to "app.still.browser.IconDark",
        "light" to "app.still.browser.IconLight",
    )

    /** [look] is the resolved theme: "oled", "dark" or "light". */
    fun apply(context: Context, look: String) {
        val pm = context.packageManager
        val wanted = looks[look] ?: looks.getValue("dark")
        val on = ComponentName(context, wanted)
        val others = looks.values.filter { it != wanted }.map { ComponentName(context, it) }
        if (pm.getComponentEnabledSetting(on) == PackageManager.COMPONENT_ENABLED_STATE_ENABLED &&
            others.all { pm.getComponentEnabledSetting(it) == PackageManager.COMPONENT_ENABLED_STATE_DISABLED }) return
        // Enable the new one first, so there is never a moment without a launcher entry.
        pm.setComponentEnabledSetting(on, PackageManager.COMPONENT_ENABLED_STATE_ENABLED, PackageManager.DONT_KILL_APP)
        others.forEach { pm.setComponentEnabledSetting(it, PackageManager.COMPONENT_ENABLED_STATE_DISABLED, PackageManager.DONT_KILL_APP) }
    }
}

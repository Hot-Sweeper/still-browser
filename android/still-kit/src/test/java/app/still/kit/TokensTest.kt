// Still alone equals today: the built-in Still pack, resolved by the Kotlin engine, gives
// exactly the generated StillTokens, and both match tokens.json.
package app.still.kit

import androidx.compose.ui.graphics.Color
import app.still.kit.packs.Json
import app.still.kit.packs.Look
import app.still.kit.packs.StillPacks
import app.still.kit.packs.obj
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class TokensTest {
    private val alone = StillPacks(app = "still-music", form = "phone")

    @Test fun stillAloneEqualsTodaysTokens() {
        val look = StillLook.of(alone.resolved.look)
        assertEquals(StillLook.Still.oled, look.oled)
        assertEquals(StillLook.Still.dark, look.dark)
        assertEquals(StillLook.Still.light, look.light)
        assertEquals(StillLook.Still.shape, look.shape)
        val a = StillLook.Still.motion
        val b = look.motion
        assertEquals(a.toString(), b.toString())
        for (e in listOf(a.ease to b.ease, a.easeOut to b.easeOut, a.easeOutStrong to b.easeOutStrong, a.easeOvershoot to b.easeOvershoot, a.easeInOut to b.easeInOut, a.easeDrawer to b.easeDrawer)) {
            for (t in listOf(0.1f, 0.3f, 0.5f, 0.7f, 0.9f)) assertEquals(e.first.transform(t), e.second.transform(t), 0f)
        }
        assertEquals(StillLook.Still.typeScale, look.typeScale)
        assertEquals("inter", look.font)
        assertEquals("normal", look.haptics)
        assertTrue(alone.resolved.notes.isEmpty())
    }

    @Test fun theTokensMatchTokensJson() {
        val path = System.getProperty("still.tokens") ?: return
        val t = Json.parse(File(path).readText()).obj()
        val colors = t["colors"].obj()
        for (cx in Look.CONTEXTS) {
            val mine = if (cx == "oled") LinkedHashMap(colors["dark"].obj()).apply { putAll(colors["oled"].obj()) } else colors[cx].obj()
            fun real(v: String): String = Regex("^var\\(--([\\w-]+)\\)$").matchEntire(v)?.let { real(mine[it.groupValues[1]] as String) } ?: v
            for ((k, v) in mine) {
                val got = alone.resolved.look.color(cx, k)
                if (k.endsWith("-shadow")) assertEquals("$cx $k", StillLook.shadows(v as String), StillLook.shadows(got!!))
                else assertEquals("$cx $k", StillLook.argb(real(v as String)), StillLook.argb(got))
            }
        }
        for ((k, v) in t["durations"].obj()) assertEquals(k, (v as Number).toDouble(), (alone.resolved.look.motion[k]!!.value as Number).toDouble(), 0.0)
        for ((k, v) in t["springs"].obj()) assertEquals(k, Json.stringify(v), Json.stringify(alone.resolved.look.motion["${k}_SPRING"]?.value ?: alone.resolved.look.motion[k]!!.value))
        for ((k, v) in t["easings"].obj()) assertEquals(k, Json.stringify(v), Json.stringify(alone.resolved.look.motion[k]!!.value))
        for ((k, v) in t["shape"].obj()) assertEquals(k, (v as Number).toDouble(), (alone.resolved.look.shape[k]!!.value as Number).toDouble(), 0.0)
    }

    @Test fun aPackLookFillsTheSameTypes() {
        val packs = StillPacks(app = "still-music", form = "phone")
        packs.addManifest(linkedMapOf("format" to 1.0, "id" to "org.test.ink", "name" to "Ink", "version" to "1.0.0", "author" to "Test",
            "look" to listOf(mapOf("colors" to mapOf("dark" to mapOf("still-accent" to "#b9a7ff")), "shape" to mapOf("radius" to 1.25), "type" to mapOf("scale" to 1.1), "feel" to mapOf("haptics" to "light")))))
        val look = StillLook.of(packs.resolved.look)
        assertEquals(Color(0xFFB9A7FF), look.dark.accent)
        // OLED takes what the pack leaves out of it from the same pack's dark.
        assertEquals(Color(0xFFB9A7FF), look.oled.accent)
        assertEquals(StillTokens.light.accent, look.light.accent)
        assertEquals(1.25f, look.shape.radius)
        assertEquals(1.1f, look.typeScale)
        assertEquals("light", look.haptics)
        assertEquals(StillTokens.oled.canvas, look.oled.canvas)
    }

    /** Quiet lines take the muted colour, a pack's as it is and never its accent; Still's own light one stays the darker grey. */
    @Test fun quietLinesTakeTheMutedColour() {
        fun quiet(name: String, light: Map<String, String>): Color {
            val packs = StillPacks("still-test")
            if (light.isNotEmpty()) assertTrue(packs.addManifest(mapOf("format" to 1.0, "id" to "org.test.clay", "name" to "Clay", "version" to "1.0.0", "author" to "Test", "look" to listOf(mapOf("colors" to mapOf("light" to light, "dark" to light.mapValues { "#c9b8ad" }))))).ok)
            return theme(name, name != "light", StillLook.of(packs.look())).quiet
        }
        assertEquals(StillTokens.light.accent, quiet("light", emptyMap()))
        assertEquals(StillTokens.dark.muted, quiet("dark", emptyMap()))
        assertEquals("a pack's accent never", StillTokens.light.accent, quiet("light", mapOf("still-accent" to "#a03a17")))
        assertEquals(Color(0xFF765343), quiet("light", mapOf("still-accent" to "#a03a17", "still-muted" to "#765343")))
        assertEquals(Color(0xFFC9B8AD), quiet("dark", mapOf("still-accent" to "#a03a17", "still-muted" to "#765343")))
    }
}

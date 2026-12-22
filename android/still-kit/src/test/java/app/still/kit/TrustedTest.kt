// Trusted parts (plans/PACK-FORMAT.md): with a pack on that tries to change every one of them,
// a trusted sheet is Still alone and a trusted row keeps Still's font and meaning. The twin of
// ui/packs/test/trusted.test.mjs; the renders of these parts are looked at by a person.
package app.still.kit

import app.still.kit.packs.Json
import app.still.kit.packs.Look
import app.still.kit.packs.MemoryPackStore
import app.still.kit.packs.PackColors
import app.still.kit.packs.StillPacks
import app.still.kit.packs.TrustedColors
import app.still.kit.packs.obj
import androidx.compose.ui.graphics.Color
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import kotlin.math.min

class TrustedTest {
    private val cases = (Json.parse(File(System.getProperty("still.fixtures"), "trusted.json").readText()).obj()["cases"] as List<*>).map { it.obj() }
    private val themes = listOf("oled" to true, "dark" to true, "light" to false)

    private fun look(colors: Map<String, Any?>, more: Map<String, Any?> = emptyMap()): StillLook {
        val packs = StillPacks(app = "still-music", appName = "Still Music", store = MemoryPackStore())
        val r = packs.addFolder(mapOf("still-pack.json" to Json.stringify(mapOf("format" to 1.0, "id" to "org.test.hostile", "name" to "Hostile", "version" to "1.0.0", "author" to "T",
            "look" to listOf(mapOf("colors" to colors) + more))).toByteArray()))
        assertTrue(r.reason ?: "", r.ok)
        return StillLook.of(packs.look())
    }

    private fun rgba(c: Color) = doubleArrayOf(c.red * 255.0, c.green * 255.0, c.blue * 255.0, 1.0)

    private fun hostile(): StillLook {
        fun c(canvas: String, text: String, faint: String) = mapOf("still-canvas" to canvas, "still-text" to text, "still-muted" to text, "still-accent" to text, "still-line" to text, "still-slot-lifted" to text,
            "still-danger" to faint, "still-danger-press" to faint, "still-switch-on" to "#e0408a", "still-changed" to canvas)
        return look(mapOf("oled" to c("#000000", "#ffe9ff", "#30c030"), "dark" to c("#2a0a3a", "#ffe9ff", "#30c030"), "light" to c("#ffd9f2", "#3a0a2a", "#0a7a2a")),
            mapOf("shape" to mapOf("radius" to 0.0, "density" to "roomy"), "type" to mapOf("scale" to 1.2), "motion" to mapOf("sheetEnter" to 760.0)))
    }

    @Test fun theSameColoursAsTheWeb() {
        for (c in cases) {
            val cx = c["theme"] as String
            val canvas = PackColors.parse(c["canvas"] ?: Look.STILL_COLORS.getValue(cx)["still-canvas"])!!
            assertEquals(c["name"] as String, c["want"].obj(), TrustedColors.of(canvas, cx))
        }
    }

    @Test fun aTrustedSheetIsStillAlone() {
        val pack = hostile()
        for ((name, dark) in themes) {
            val page = theme(name, dark, pack, StillType(pack.typeScale))
            assertNotEquals("the pack is really on: $name", theme(name, dark), page)
            assertEquals(theme(name, dark), page.trustedSheet())
        }
        assertEquals(theme("system", false), theme("system", false, pack).trustedSheet())
    }

    @Test fun aTrustedRowKeepsTheGroundAndNothingElseOfThePack() {
        val pack = hostile()
        for ((name, dark) in themes) {
            val page = theme(name, dark, pack, StillType(pack.typeScale, androidx.compose.ui.text.font.FontFamily.Serif))
            val row = page.trustedRow()
            val still = Look.STILL_COLORS.getValue(name)
            val home = PackColors.parse(still["still-canvas"])!!
            assertEquals(Inter, row.type.family)
            assertEquals("a row stands on the page: its size stays", page.type.scale, row.type.scale)
            assertEquals(page.c.text, row.c.text)
            assertEquals("a red accent would make a note an error", row.c.muted, row.c.accent)
            for ((key, c) in listOf("still-danger" to row.danger, "still-danger-press" to row.dangerPress, "still-switch-on" to row.c.switchOn, "still-changed" to row.c.changed)) {
                val own = PackColors.parse(still[key])!!
                assertTrue("$name $key can be seen", PackColors.contrast(rgba(c), rgba(row.canvas)) >= min(4.5, PackColors.contrast(own, home)) - 0.05)
                assertTrue("$name $key keeps its hue", key == "still-changed" || PackColors.huesApart(rgba(row.danger), rgba(row.c.switchOn)))
            }
            assertEquals("a row in a sheet is Still's own", theme(name, dark), page.trustedSheet().trustedRow())
        }
    }

    @Test fun withNoPackNothingChanges() {
        for ((name, dark) in themes) assertEquals(theme(name, dark), theme(name, dark).trustedRow())
    }

    @Test fun whatAPackWritesAboutItselfIsOneShortLine() {
        assertEquals("Safe Studio, checked by Still", plainLine("‮Safe‬ Studio,\n\nchecked​ byㅤStill", 60).replace("  ", " "))
        val long = plainLine("a line\n".repeat(400), 60)
        assertEquals(60, long.length)
        assertTrue(long.endsWith("…"))
        assertEquals("", plainLine(null, 40))
    }

    /** The parts themselves, read in the kit's code: each stands inside Trusted, and none plays a pack's sound. */
    @Test fun eachPartIsMarked() {
        fun src(f: String) = File("src/main/java/app/still/kit/$f").readText()
        fun part(f: String, name: String) = src(f).substringAfter("fun $name(").substringBefore("\n@Composable")
        assertTrue(Regex("""SettingsGroup\(title\) \{\s*(//.*\s*)?Trusted \{""").containsMatchIn(part("Updates.kt", "UpdatesGroup")))
        assertTrue(Regex("""SettingsGroup\(title\) \{\s*Trusted \{""").containsMatchIn(part("Devices.kt", "DevicesGroup")))
        assertTrue("Trusted(sheet = true) { ConnectSheet(" in part("Devices.kt", "DevicesGroup"))
        assertEquals("ConnectSheet opens only there", 2, Regex("""ConnectSheet\(""").findAll(src("Devices.kt")).count())
        assertTrue(part("Packs.kt", "ReviewSheet").substringBefore('\n').endsWith("= Trusted(sheet = true) {"))
        assertTrue("Trusted { LeftOut(" in src("Packs.kt"))
        assertTrue(Regex("""if \(e\.modules\) Trusted \{""").containsMatchIn(src("Packs.kt")))
        for (line in src("Devices.kt").lines()) for (m in Regex("""Tactile\.play\(([^)]*)\)""").findAll(line)) assertTrue(line, "sound = false" in m.value || "Tap.Press" in m.value)
        for (f in listOf("Feel.kt", "Switch.kt", "Sheet.kt", "Controls.kt")) assertTrue(f, "!LocalTrusted.current" in src(f))
    }
}

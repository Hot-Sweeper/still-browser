// Every value of the Look contract must change something a person can see or feel
// (plans/PACK-FORMAT.md, Look): each key goes through the engine, what comes out in StillLook
// must be read by the kit's own code, or fixtures/look-app-only.json names the app that does.
// The twin of ui/packs/test/look.test.mjs.
package app.still.kit

import app.still.kit.packs.Json
import app.still.kit.packs.Look
import app.still.kit.packs.StillPacks
import app.still.kit.packs.obj
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class LookReachTest {
    private val sources = File("src/main/java/app/still/kit").listFiles()!!.filter { it.extension == "kt" && it.name != "StillTokens.kt" }
        .associate { it.name to it.readText().replace(Regex("/\\*[\\s\\S]*?\\*/"), "").replace(Regex("(?m)//.*$"), "") }
    private val code = sources.values.joinToString("\n")
    private val appOnly = Json.parse(File(System.getProperty("still.fixtures"), "look-app-only.json").readText()).obj()["android"].obj()

    /** The fields of a look, one level into its groups. */
    private fun flat(o: Any, at: String = ""): Map<String, Any?> = o.javaClass.declaredFields.filter { !java.lang.reflect.Modifier.isStatic(it.modifiers) }.flatMap { f ->
        f.isAccessible = true
        val v = f.get(o)
        if (v is StillColors || v is StillMotion || v is StillShape) flat(v, "$at${f.name}.").entries.map { it.key to it.value } else listOf("$at${f.name}" to v)
    }.toMap()

    private fun other(key: String, cx: String, was: Any?): Any = when {
        "shadow" in key -> (was as String).replace(Regex("rgba?\\([^)]*\\)|#[0-9a-fA-F]{3,8}"), "rgba(10, 20, 30, .5)")
        key == "still-canvas" -> if (cx == "light") "#fff8f0" else "#1a1210"
        key == "still-pill" && cx == "light" -> "rgba(255, 250, 244, .95)"
        key == "still-switch-on" -> if (cx == "light") "#1c6f9f" else "#2f9fd0"
        key == "still-danger" -> if (cx == "light") "#a02a10" else "#d8452f"
        key == "still-danger-press" -> if (cx == "light") "#8a2410" else "#c03a26"
        cx == "light" -> if (Regex("pill|fill|edge|line").containsMatchIn(key)) "rgba(200, 120, 60, .3)" else "#4a2210"
        else -> if (Regex("pill|fill|edge|line|lifted").containsMatchIn(key)) "rgba(200, 120, 60, .2)" else "#ffe0c8"
    }

    /** Every key a pack may set, with a look that sets it to something else. */
    private fun keys(): List<Pair<String, Map<String, Any?>>> = buildList {
        for (cx in Look.CONTEXTS) for (k in Look.colors) {
            val was = Look.STILL_COLORS.getValue(cx)[k]
            // OLED's canvas stays black, and a theme without a shadow has none to tint.
            if ((cx == "oled" && k == "still-canvas") || was.toString().endsWith("transparent")) continue
            add("colors.$k" to mapOf("colors" to mapOf(cx to mapOf(k to other(k, cx, was)))))
        }
        val motion = (Look.STILL_PACK["look"] as List<*>)[0].obj()["motion"].obj()
        for (k in Look.motion) {
            val was = motion[k]
            val now: Any = when (was) { is List<*> -> listOf(0.1, 0.4, 0.6, 1.0); is Number -> Math.round(was.toDouble() * 1.5).toDouble(); else -> mapOf("omega" to 12.5, "zeta" to 0.8) }
            add("motion.$k" to mapOf("motion" to mapOf(k to now)))
        }
        for ((k, v) in mapOf("radius" to 1.5, "density" to "roomy", "pressScale" to 0.9, "rowPressScale" to 0.95, "liftScale" to 1.08)) add("shape.$k" to mapOf("shape" to mapOf(k to v)))
        add("type.scale" to mapOf("type" to mapOf("scale" to 1.2)))
        add("feel.haptics" to mapOf("feel" to mapOf("haptics" to "firm")))
    }

    private fun readBy(field: String): Boolean = when (field) {
        "shape.density" -> Regex("\\.densityScale\\b").containsMatchIn(code)
        "typeScale" -> "StillType(look.typeScale" in code
        "haptics" -> "Tactile.strength = look.haptics" in code && Regex("\\bstrength\\b").findAll(sources.getValue("Feel.kt")).count() > 1
        else -> Regex("\\.${field.substringAfter('.')}\\b").containsMatchIn(code)
    }

    @Test fun everyContractValueChangesSomethingTheKitReadsOrAnAppIsNamed() {
        val still = flat(StillLook.of(StillPacks("still-music", "Still Music").look()))
        val read = LinkedHashMap<String, Boolean>()
        for ((id, look) in keys()) {
            val packs = StillPacks("still-music", "Still Music")
            val r = packs.addManifest(mapOf("format" to 1.0, "id" to "org.test.look", "name" to "Look", "version" to "1.0.0", "author" to "Test", "look" to listOf(look)))
            assertTrue("$id: ${r.reason}", r.ok)
            assertEquals("$id: the test's own value was refused", emptyList<Any>(), r.left)
            val moved = flat(StillLook.of(packs.look())).filter { (k, v) -> still[k] != v }.keys
            assertTrue("$id changes nothing the kit gets", moved.isNotEmpty())
            read[id] = read[id] == true || moved.any(::readBy)
        }
        assertEquals("in the Look contract, but nothing in the kit reads them (use them, or name the app that does in fixtures/look-app-only.json)", emptyList<String>(), read.filter { !it.value && it.key !in appOnly }.keys.toList())
        assertEquals("the kit reads these now: take them out of look-app-only.json", emptyList<String>(), read.filter { it.value && it.key in appOnly }.keys.toList())
        assertEquals("not in the Look contract any more", emptyList<String>(), appOnly.keys.filter { it !in read })
    }

    @Test fun noTimeCornerOrSizeIsOutOfAPacksReach() {
        // Endless turning is not a gesture's answer; everything else moves in the look's time.
        val times = sources.flatMap { (f, s) -> s.lines().filter { Regex("tween\\(\\s*\\d").containsMatchIn(it) && "infiniteRepeatable" !in it }.map { "$f: ${it.trim()}" } }
        assertEquals("a duration a pack cannot change (glide, fold or a token)", emptyList<String>(), times)
        // Round by what they are, whatever the look says: the switch (13) and the sheet's handle (2).
        val pills = setOf("2", "13")
        val corners = sources.flatMap { (f, s) -> Regex("RoundedCornerShape\\((\\d+)\\.dp").findAll(s).filter { it.groupValues[1] !in pills }.map { "$f: ${it.value}" } }
        assertEquals("a corner a pack cannot change (rounded, pill)", emptyList<String>(), corners)
        // A knob, a swatch, a line, a dot. A pill or a round button is pill(its height): square at corners 0.
        val circles = sources.filterKeys { it != "Look.kt" }.mapValues { (_, s) -> Regex("(?<!import androidx.compose.foundation.shape.)CircleShape|percent = 50").findAll(s).count() }.filterValues { it > 0 }
        assertEquals("round by what it is, or pill()?", mapOf("Settings.kt" to 6, "ColorSheet.kt" to 1, "Switch.kt" to 2, "Arrangement.kt" to 1, "Packs.kt" to 1), circles)
        val sizes = sources.filterKeys { it != "Look.kt" }.flatMap { (f, s) -> s.lines().filter { Regex("fontSize = [^,)]*\\.sp(?! \\*)").containsMatchIn(it) && "scale" !in it }.map { "$f: ${it.trim()}" } }
        assertEquals("a font size without the look's scale", emptyList<String>(), sizes)
    }
}

// Arrangement, gestures and keys, backgrounds: the shared fixtures (arrange.json, deep/), what
// a person sets, and app contracts from before all this. The twin of
// ui/packs/test/arrange.test.mjs.
package app.still.kit.packs

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class ArrangeTest {
    private fun read(name: String) = Json.parse(File(Fx.dir, name).readText()).obj()
    private val fx = read("arrange.json")
    private val deep = read("contract-deep.json")
    private fun engine(form: String = "phone", lang: String = "en", contract: Map<String, Any?> = deep) =
        StillPacks(app = "still-music", appName = "Still Music", form = form, contract = contract, lang = lang)
    private fun cases(key: String) = (fx[key] as List<*>).map { it.obj() }
    private fun texts(v: Any?) = (v as? List<*>)?.map { it as String }.orEmpty()

    private fun at(r: Resolved, key: String): Any? {
        val rest = key.split('.').drop(1)
        return when (key.substringBefore('.')) {
            "layout" -> if (rest.isEmpty()) r.layout.name else r.layout.options[rest.drop(1).joinToString(".")]?.value
            "settings" -> r.settings[rest.joinToString(".")]?.value
            "gestures" -> r.gestures[rest.joinToString(".")]?.value
            "backgrounds" -> r.backgrounds[rest[0]]?.get(rest[1])?.path
            "images" -> r.images[rest.joinToString(".")]?.path
            else -> r.sounds[rest.joinToString(".")]?.path
        }
    }
    private fun all(r: Resolved, want: Any?, note: String) { for ((k, v) in want.obj()) assertJson(v, at(r, k), "$note: $k") }

    @Test fun arrangeTriggersAndScrimsGiveTheSharedResults() {
        for (c in cases("arrange")) {
            val s = c["spec"].obj()
            val a = Arrange.arrange(texts(s["members"]), texts(s["required"]), texts(s["default"]), (s["max"] as? Number)?.toInt(), c["value"] as List<*>)
            assertJson(c["expect"], linkedMapOf("list" to a.list, "unknown" to a.unknown, "added" to a.added, "cut" to a.cut), c["value"].toString())
        }
        for (c in cases("triggers")) {
            val t = c["trigger"] as String
            assertEquals(t, c["kind"], Arrange.triggerKind(t))
            if (c["en"] != null) { assertEquals(c["en"], Arrange.triggerTitle(t)); assertEquals(c["de"], Arrange.triggerTitle(t, "de")) }
        }
        val still = PackValidator.validate(Look.STILL_PACK, emptyMap(), PackContext(builtin = true)).pack
        for (c in cases("scrims")) {
            val mine = c["colors"]?.let { listOf(Layer(PackValidator.validate(Fx.pack("look" to listOf(mapOf("colors" to it)))).pack)) }.orEmpty()
            val look = PackResolver.resolve(mine + Layer(still), "still").look
            val px = (c["pixels"] as List<*>).map { p -> (p as List<*>).map { asDouble(it) }.toDoubleArray() }
            assertEquals(c["name"] as String, asDouble(c["expect"]), scrimFor(look, c["context"] as String, px), 1e-9)
        }
    }

    @Test fun deepArrangementGesturesIconsBackgroundsThenThePersonOnTop() {
        val want = read("deep/expected.json")
        val packs = engine()
        val r = packs.addFolder(Fx.folder("deep"))
        assertTrue(r.reason ?: "", r.ok)
        assertEquals(texts(want["leftOut"]).sorted(), r.left.map { it.where }.sorted())
        all(packs.resolved, want["resolved"], "defaults")
        for ((k, v) in want["withOptions"].obj()) assertNull(k, packs.setOption(r.id!!, k, v))
        all(packs.resolved, want["resolvedWithOptions"], "options")
        val user = want["user"].obj(); val refused = want["refusedUser"].obj()
        for ((k, v) in user["layout"].obj()) assertNull(k, packs.setLayoutOption(k, v))
        for ((k, v) in user["gestures"].obj()) assertNull(k, packs.setUserGesture(k, v as String))
        for ((k, v) in refused["layout"].obj()) assertNotNull(k, packs.setLayoutOption(k, v))
        for ((k, v) in refused["gestures"].obj()) assertNotNull(k, packs.setUserGesture(k, v as String))
        all(packs.resolved, want["resolvedWithUser"], "the person")
        packs.setForm("desktop")
        all(packs.resolved, want["desktop"], "desktop")
        // Taking it back gives what the packs say.
        packs.setForm("phone")
        packs.setLayoutOption("tabs.position", null)
        packs.setUserGesture("row.swipeLeft", null)
        assertEquals("top", packs.layout().options["tabs.position"])
        assertNull(packs.gesture("row.swipeLeft")) // the pack's option says none
    }

    @Test fun rowsOnlyWhatHasATitleInThePersonsLanguage() {
        val packs = engine(lang = "de")
        packs.addFolder(Fx.folder("deep"))
        val rows = packs.arrangement()
        assertEquals(listOf("tabs.position", "tabs.shown"), rows.map { it.key })
        assertEquals(listOf("Oben", "Unten"), rows[0].choices!!.map { it.title })
        assertEquals("org.example.deep", rows[0].from)
        assertEquals(listOf("Start", "Einstellungen"), rows[1].members!!.filter { it.required }.map { it.title })
        packs.setLayoutOption("tabs.shown", listOf("settings", "home"))
        val after = packs.arrangement()[1]
        assertEquals(listOf(listOf("settings", "home"), listOf("search", "home", "settings"), true, "user"), listOf(after.value, after.usual, after.changed, after.from))
        val g = packs.gestures()
        assertEquals(listOf("row.swipeLeft", "row.swipeRight", "cover.doubleTap", "mini.swipeDown"), g.map { it.trigger })
        assertEquals("Eine Zeile nach links wischen", g[0].title)
        assertEquals(listOf("like" to "Gefällt mir", "none" to "Nichts"), g[2].choices.map { it.value to it.title })
        val m = packs.options("org.example.deep").first { it.type == "list" }.members!![0]
        assertEquals(listOf("home", "Home", true), listOf(m.value, m.title, m.required))
    }

    @Test fun thePersonsArrangementStaysWhenAnotherPackPicksTheLayoutAndSurvivesARestart() {
        val store = MemoryPackStore()
        val packs = StillPacks(app = "still-music", form = "phone", contract = deep, store = store)
        packs.addFolder(Fx.folder("deep"))
        packs.setLayoutOption("tabs.shown", listOf("home", "settings"))
        packs.setUserGesture("cover.doubleTap", "none")
        packs.setOn("org.example.deep", false)
        assertEquals("still", packs.layout().name)
        packs.setOn(Look.BASE_ID, true)
        assertEquals("base", packs.layout().name)
        assertEquals(listOf("home", "settings"), packs.layout().options["tabs.shown"])
        val again = StillPacks(app = "still-music", form = "phone", contract = deep, store = store)
        assertEquals(listOf("home", "settings"), again.layout().options["tabs.shown"])
        assertNull(again.gesture("cover.doubleTap"))
    }

    @Test fun aNewVersionWithTheSameFileNamesSaysItsFilesMayBeOthers() {
        val packs = engine()
        fun files(v: String, d: String) = mapOf(
            "still-pack.json" to """{"format":1,"id":"org.t.same","name":"Same","version":"$v","author":"T","images":[{"files":{"icons/play":"images/play.svg"}}]}""".toByteArray(),
            "images/play.svg" to """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="$d"/></svg>""".toByteArray(),
        )
        assertTrue(packs.addFolder(files("1.0.0", "M4 4h16v16z")).ok)
        var changed = emptyList<String>()
        packs.on { changed = it.changed }
        assertTrue(packs.addFolder(files("1.1.0", "M9 9h16v16z")).updated)
        assertTrue(changed.containsAll(listOf("images", "sounds", "look")))
        assertTrue("M9 9" in packs.resolved.images.getValue("icons/play").svg!!)
    }

    @Test fun nothingOnAGestureCanReachSafety() {
        val v = PackValidator.validate(
            Fx.pack("gestures" to listOf(mapOf("values" to mapOf("mini.swipeDown" to "home.disconnect", "back" to "close", "key.tab" to "close")))),
            ctx = PackContext("still-music", contract = deep),
        )
        assertTrue((v.pack.gestures[0]["values"] as Map<*, *>).isEmpty())
        assertEquals(3, v.dropped.size)
        // Even an app that declares Escape does not offer it.
        assertFalse(engine().gestures().any { it.trigger == "key.escape" })
    }

    @Test fun aContractFromBeforeAllThisResolvesAsItDid() {
        val packs = engine(contract = Fx.contract)
        assertTrue(packs.arrangement().isEmpty() && packs.gestures().isEmpty())
        assertNull(packs.gesture("row.swipeLeft"))
        assertEquals(mapOf("home" to mapOf("oled" to null, "dark" to null, "light" to null)), packs.resolved.backgrounds)
        packs.setUserLayout("base", mapOf("tabs.position" to "top"))
        assertEquals(mapOf("tabs.position" to "top", "player.open" to "sheet"), packs.layout().options)
    }

    @Test fun keyPressToTrigger() {
        assertEquals("key.ctrl-k", Arrange.keyTrigger("k", ctrl = true))
        assertEquals("key.l", Arrange.keyTrigger("L"))
        assertEquals("key.space", Arrange.keyTrigger(" "))
        assertEquals("key.plus", Arrange.keyTrigger("+", shift = true))
        assertEquals("key.shift-left", Arrange.keyTrigger("left", shift = true))
        for (key in listOf("escape", "tab", "enter", "back", "meta")) assertNull(key, Arrange.keyTrigger(key))
        assertNull(Arrange.keyTrigger("left", alt = true))
        assertNull(Arrange.keyTrigger("k", meta = true))
    }

    @Test fun aNameAboutSafetyIsKnownByAnyWordInIt() {
        val f = read("never.json")
        for (k in texts(f["never"])) assertTrue(k, Look.isNever(k))
        for (k in texts(f["fine"])) assertFalse(k, Look.isNever(k))
        for (k in f["kinds"] as List<*>) (k as Map<*, *>).let { assertEquals("$it", it["never"], Look.isNever(it["key"] as String, it["kind"] as String)) }
        // A layout option like that is no pack's either.
        val contract = Json.parse("""{"app":"still-music","layouts":[{"name":"still","options":[{"key":"updates.auto","type":"switch","default":true},{"key":"rows","type":"switch","default":true}]}]}""").obj()
        val v = PackValidator.validate(Json.parse("""{"format":1,"id":"org.t.t","name":"T","version":"1.0.0","author":"T","layouts":[{"layout":"still","options":{"updates.auto":false,"rows":false}}]}""").obj(), emptyMap(), PackContext("still-music", "Still Music", contract))
        assertJson(mapOf("rows" to false), v.pack.layouts[0]["options"], "options")
    }
}

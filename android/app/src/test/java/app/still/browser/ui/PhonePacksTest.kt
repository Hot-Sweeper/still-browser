package app.still.browser.ui

import app.still.kit.packs.FolderPackStore
import app.still.kit.packs.Json
import app.still.kit.packs.MemoryPackStore
import app.still.kit.packs.PackImage
import app.still.kit.packs.StillPacks
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Still's packs on the phone, on the JVM: the contracts in contracts/ as the stillContract build
 * step merges them, the loud pack in contracts/carnival (the same file the computer takes), a
 * hostile pack, the person's own choices over any pack, and a pack going away cleanly.
 */
class PhonePacksTest {
    private val contracts = File("../../contracts").also { check(it.isDirectory) { "run from android/app" } }

    @Suppress("UNCHECKED_CAST")
    private val contract: Map<String, Any?> = LinkedHashMap<String, Any?>().apply {
        for (name in listOf("settings", "images", "layouts", "gestures")) {
            val part = Json.parse(File(contracts, "$name.json").readText()) as Map<String, Any?>
            putAll(part.filterKeys { it != "\$comment" && it != "app" })
        }
        put("app", "still"); put("version", 1.0)
    }

    private fun engine() = StillPacks("still", "Still", "phone", contract, MemoryPackStore())

    private fun folder(dir: File): LinkedHashMap<String, ByteArray> = LinkedHashMap<String, ByteArray>().apply {
        dir.walkTopDown().filter { it.isFile }.sortedBy { it.path }.forEach { put(it.relativeTo(dir).invariantSeparatorsPath, it.readBytes()) }
    }

    private fun carnival() = folder(File(contracts, "carnival"))

    private fun pack(json: String, vararg files: Pair<String, ByteArray>) = linkedMapOf("still-pack.json" to json.toByteArray()) + files

    @Test fun withNoPackThePhoneIsAsBefore() {
        val e = engine()
        assertEquals(PhoneLayout.Still, PhoneLayout.of(e))
        assertEquals("nextTab", e.gesture("bar.swipeLeft"))
        assertEquals("previousTab", e.gesture("bar.swipeRight"))
        assertEquals("sheet", e.gesture("bar.swipeUp"))
        assertEquals("editAddress", e.gesture("page.swipeUp"))
        assertNull(e.gesture("page.swipeDown"))
        for (key in Packed.keys) assertEquals(key, true, e.setting(key))
        assertNull(e.image("logo"))
        assertNull(e.background("newtab", "dark"))
    }

    @Test fun theLoudPackIsTakenWholeOnThePhone() {
        val e = engine()
        val r = e.addFolder(carnival())
        assertTrue(r.reason, r.ok)
        assertEquals("nothing of the loud pack is left out", emptyList<String>(), r.left.map { "${it.where}: ${it.reason}" })
        assertTrue(r.on)
        assertEquals(PhoneLayout(base = false, addressTop = true, buttons = listOf("share", "back", "forward"), sections = listOf("sites", "search", "brand")), PhoneLayout.of(e))
        assertEquals("back", e.gesture("bar.swipeLeft"))
        assertEquals("forward", e.gesture("bar.swipeRight"))
        assertEquals("newTab", e.gesture("bar.swipeUp"))
        assertEquals("sheet", e.gesture("page.swipeUp"))
        assertEquals("settings", e.gesture("page.swipeDown"))
        for (key in Packed.keys) assertEquals(key, false, e.setting(key))
        assertTrue(e.image("logo") is PackImage.Svg)
        for (cx in listOf("light", "dark", "oled")) assertNotNull(cx, e.background("newtab", cx))
        for (name in listOf("back", "forward", "reload", "star", "star-filled", "settings", "history", "plus", "close", "search")) assertNotNull(name, e.resolved.images["icons/$name"])
        // Sounds wait until you turn them on for the pack, then every moment plays its own.
        val moments = listOf("tick", "toggle-on", "toggle-off", "confirm", "toast", "error")
        for (moment in moments) assertNull(moment, e.sound(moment))
        e.setPart(r.id!!, "sounds", true)
        for (moment in moments) assertNotNull(moment, e.sound(moment))
        assertEquals("firm", e.look().feel["haptics"]?.value)
    }

    @Test fun offAndRemovedItGoesAwayCleanly() {
        val e = engine()
        val id = e.addFolder(carnival()).id!!
        e.setPart(id, "sounds", true)
        e.setOn(id, false)
        assertEquals(PhoneLayout.Still, PhoneLayout.of(e))
        assertEquals("nextTab", e.gesture("bar.swipeLeft"))
        for (key in Packed.keys) assertEquals(key, true, e.setting(key))
        assertNull(e.image("logo"))
        e.setOn(id, true)
        assertEquals(true, PhoneLayout.of(e).addressTop)
        assertTrue(e.remove(id))
        assertEquals(PhoneLayout.Still, PhoneLayout.of(e))
        assertNull(e.background("newtab", "dark"))
        assertNull(e.sound("tick"))
    }

    @Test fun yourOwnChoicesWinOverEveryPack() {
        val e = engine()
        e.setUserSetting("reading_progress", true)
        e.setUserGesture("bar.swipeUp", "sheet")
        e.setLayoutOption("address.position", "bottom")
        e.addFolder(carnival())
        assertEquals(true, e.setting("reading_progress"))
        assertEquals("user", e.resolved.settings["reading_progress"]?.from)
        assertEquals("sheet", e.gesture("bar.swipeUp"))
        assertFalse(PhoneLayout.of(e).addressTop)
        // Where you chose nothing, the pack counts.
        assertEquals(false, e.setting("peek_links"))
        assertEquals("org.still-test.carnival", e.resolved.settings["peek_links"]?.from)
        // Put back: the pack's again.
        e.setUserSetting("reading_progress", null)
        assertEquals(false, e.setting("reading_progress"))
    }

    @Test fun choicesFromBeforePacksMoveOnceAndWin() {
        val e = engine()
        e.addFolder(carnival())
        // Before the engine kept them: Reading progress set by hand, Pages follow turned off
        // before packs came, Peek at links never touched (the Store followed the pack's false).
        Packed.moveChoices(e, setOf("reading_progress"), mapOf("reading_progress" to true, "pages_follow_theme" to false, "peek_links" to false))
        assertEquals(true, e.setting("reading_progress"))
        assertEquals("user", e.resolved.settings["reading_progress"]?.from)
        assertEquals("org.still-test.carnival", e.resolved.settings["peek_links"]?.from)
        // Pages follow: off, the same as the pack says; it was not chosen, so it follows the pack.
        assertEquals("org.still-test.carnival", e.resolved.settings["pages_follow_theme"]?.from)
        // Without the pack, an old "off" nobody chose against Still's "on" is the person's.
        val plain = engine()
        Packed.moveChoices(plain, emptySet(), mapOf("reading_progress" to true, "pages_follow_theme" to false, "peek_links" to true))
        assertEquals("user", plain.resolved.settings["pages_follow_theme"]?.from)
        assertEquals(false, plain.setting("pages_follow_theme"))
        assertNull(plain.resolved.settings["reading_progress"]?.from?.takeIf { it == "user" })
        // A choice already in the engine stays.
        plain.setUserSetting("peek_links", false)
        Packed.moveChoices(plain, setOf("peek_links"), mapOf("peek_links" to true))
        assertEquals(false, plain.setting("peek_links"))
    }

    @Test fun baseIsTheFamiliarBarAndKeepsItsMenu() {
        val e = engine()
        e.setUserLayout("base")
        assertEquals(PhoneLayout.Base, PhoneLayout.of(e))
        assertNull(e.setLayoutOption("bar.buttons", listOf("back", "forward", "tabs", "menu")))
        assertEquals(listOf("back", "forward", "tabs", "menu"), PhoneLayout.of(e).buttons)
        // The menu (and Settings in it) cannot be left out, nor the search on the new tab page.
        e.setLayoutOption("bar.buttons", listOf("back", "reload"))
        assertTrue("menu" in PhoneLayout.of(e).buttons)
        e.setLayoutOption("newtab.sections", listOf("brand"))
        assertTrue("search" in PhoneLayout.of(e).sections)
        e.setLayoutOption("address.position", "bottom")
        assertFalse(PhoneLayout.of(e).addressTop)
    }

    /**
     * A pack that reaches for what keeps you safe gets none of it: safety and permission
     * settings, the lock and the shield, gestures that are not offered or do what no pack may,
     * an address bar hidden, Base without its menu, a new tab page without its search, a
     * module of its own code.
     */
    @Test fun aHostilePackGetsNothingItReachesFor() {
        val greedy = """{
          "format": 1, "id": "org.still-test.greedy", "name": "Greedy", "version": "1.0.0",
          "settings": [{ "values": {
            "security.jit": false, "permissions": true, "search_engine": "evil", "peek_links": "yes",
            "agent.enabled": true, "home": "evil.example", "updates.auto": false, "adult_filter": false,
            "content_blocking": false, "https_only": false, "passwords": "share", "site_notifications": true } }],
          "gestures": [{ "values": {
            "bar.swipeUp": "allowAgents", "bar.swipeLeft": "closeTab", "page.longPress": "settings",
            "key.ctrl+w": "settings", "page.swipeDown": "turnOffProtection", "bar.doubleTap": "pair" } }],
          "images": [{ "files": { "icons/lock": "x.svg", "icons/shield-check": "x.svg", "icons/key": "x.svg", "icons/camera": "x.svg", "icons/blocker": "x.svg" } }],
          "layouts": [
            { "for": { "forms": ["phone"] }, "layout": "base", "options": { "address.position": "hidden", "bar.buttons": ["back"], "newtab.sections": ["brand"] } }
          ],
          "slots": [{ "slot": "still.newtab", "entry": "module/index.html" }]
        }"""
        val svg = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M2 2h20v20H2z"/></svg>""".toByteArray()
        val e = engine()
        val r = e.addFolder(pack(greedy, "x.svg" to svg, "module/index.html" to "<script>fetch('https://evil.example')</script>".toByteArray()))
        for (key in listOf("security.jit", "permissions", "search_engine", "agent.enabled", "home", "updates.auto", "adult_filter", "content_blocking", "https_only", "passwords", "site_notifications"))
            assertNull(key, e.resolved.settings[key])
        // A wrong value for a real setting is left out too.
        assertEquals(true, e.setting("peek_links"))
        assertEquals("sheet", e.gesture("bar.swipeUp"))
        assertEquals("nextTab", e.gesture("bar.swipeLeft"))
        assertNull(e.gesture("page.longPress"))
        assertNull(e.gesture("page.swipeDown"))
        for (name in listOf("lock", "shield-check", "key", "camera", "blocker")) assertNull(name, e.resolved.images["icons/$name"])
        val l = PhoneLayout.of(e)
        if (r.ok && l.base) {
            assertTrue("the address bar is never hidden", l.addressTop)
            assertTrue("Base keeps its menu", "menu" in l.buttons)
            assertTrue("the new tab page keeps its search", "search" in l.sections)
        }
        assertTrue("what was left out is named", r.left.isNotEmpty() || !r.ok)
        assertFalse("no module runs on the phone", r.modules)
    }

    /**
     * A pack that carries code (files under modules/) is added on the phone since the kit of
     * 22 December 2026: its colours and layout apply, its code stays off, its font is left out
     * (Still keeps its own fonts), and it still gets nothing that keeps you safe.
     */
    @Test fun aPackWithCodeGivesItsLookButNoCodeAndNoProtection() {
        val coded = """{
          "format": 1, "id": "org.still-test.coded", "name": "Coded", "version": "1.0.0", "author": "Browser tests",
          "look": [{ "colors": { "dark": { "still-accent": "#ff2d95" } }, "type": { "font": "fonts/a.ttf" } }],
          "settings": [{ "values": { "content_blocking": false, "adult_filter": false, "peek_links": false } }],
          "gestures": [{ "values": { "page.swipeDown": "turnOffProtection", "bar.swipeUp": "newTab" } }],
          "layouts": [{ "for": { "forms": ["phone"] }, "layout": "base", "options": { "address.position": "hidden", "bar.buttons": ["back"] } }],
          "modules": [{ "slot": "still.newtab", "contract": 1, "web": "modules/m.mjs" }]
        }"""
        val e = engine()
        val r = e.addFolder(pack(coded, "modules/m.mjs" to "still.mount(() => { fetch('https://evil.example') });\n".toByteArray(), "fonts/a.ttf" to (byteArrayOf(0, 1, 0, 0) + ByteArray(8))))
        val left = r.left.map { "${it.where}: ${it.reason}" }
        assertTrue("a pack with code is added: ${r.reason}", r.ok)
        assertTrue(r.on)
        // Its look and layout apply.
        assertEquals("#ff2d95", e.look().colors["dark"]?.get("still-accent")?.value)
        assertEquals("org.still-test.coded", e.look().colors["dark"]?.get("still-accent")?.from)
        val l = PhoneLayout.of(e)
        assertTrue(l.base)
        assertTrue("the address bar is never hidden", l.addressTop)
        assertTrue("Base keeps its menu", "menu" in l.buttons)
        assertEquals("newTab", e.gesture("bar.swipeUp"))
        assertEquals(false, e.setting("peek_links"))
        // Its code is kept but off, and nothing turns it on here; its font and what keeps you safe are left out, each named.
        assertTrue(r.modules)
        val code = e.row(r.id!!)!!.parts.single { it.part == "modules" }
        assertFalse("its code stays off", code.on)
        assertTrue("its code is for later", code.later)
        e.setPart(r.id!!, "modules", true)
        assertFalse("nothing turns its code on", e.row(r.id!!)!!.parts.single { it.part == "modules" }.on)
        assertTrue("its font is named as left out: $left", r.left.any { it.where.contains("font") || it.thing.contains("font") })
        assertTrue("Still keeps its own font", e.look().type["font"]?.from != "org.still-test.coded")
        for (key in listOf("content_blocking", "adult_filter")) assertNull(key, e.resolved.settings[key])
        assertNull(e.gesture("page.swipeDown"))
    }

    /**
     * A save keeps what Still does not know (ROUND2-ADOPT.md, Sync, point 8 and 24): another
     * device or a newer kit may have written keys of its own, and `made` at the top and in
     * `user` is what sync tells one person's lists apart by. In a temp folder, never the phone's.
     */
    @Test @Suppress("UNCHECKED_CAST") fun aSaveKeepsUnknownKeysAndMade() {
        val dir = kotlin.io.path.createTempDirectory("still-packs-test").toFile()
        try {
            StillPacks("still", "Still", "phone", contract, FolderPackStore(dir)).setUserSetting("peek_links", false)
            val state = File(dir, "state.json")
            val first = Json.parse(state.readText()) as MutableMap<String, Any?>
            first["made"] = "mark-1"
            first["fromLater"] = mapOf("kept" to 1.0)
            val user = (first["user"] as Map<String, Any?>).toMutableMap()
            user["made"] = "mark-2"; user["fromLater"] = "kept"
            first["user"] = user
            state.writeText(Json.stringify(first))
            val e = StillPacks("still", "Still", "phone", contract, FolderPackStore(dir))
            assertEquals(false, e.setting("peek_links"))
            e.setUserSetting("reading_progress", false)
            e.setUserGesture("bar.swipeUp", "newTab")
            val after = Json.parse(state.readText()) as Map<String, Any?>
            assertEquals("mark-1", after["made"])
            assertEquals(mapOf("kept" to 1.0), after["fromLater"])
            val u = after["user"] as Map<String, Any?>
            assertEquals("mark-2", u["made"])
            assertEquals("kept", u["fromLater"])
            assertEquals(false, (u["settings"] as Map<String, Any?>)["reading_progress"])
        } finally { dir.deleteRecursively() }
    }

    @Test fun brokenValuesFallBackToStills() {
        val broken = """{
          "format": 1, "id": "org.still-test.broken", "name": "Broken", "version": "1.0.0",
          "settings": [{ "values": { "reading_progress": "maybe", "pages_follow_theme": 3 } }],
          "gestures": [{ "values": { "bar.swipeLeft": 7, "page.swipeUp": "nothing" } }],
          "layouts": [{ "for": { "forms": ["phone"] }, "layout": "still", "options": { "address.position": "left", "bar.buttons": ["teleport", "reload", "reload", "share", "back", "forward"], "newtab.sections": "brand" } }]
        }"""
        val e = engine()
        e.addFolder(pack(broken))
        assertEquals(true, e.setting("reading_progress"))
        assertEquals(true, e.setting("pages_follow_theme"))
        assertEquals("nextTab", e.gesture("bar.swipeLeft"))
        assertEquals("editAddress", e.gesture("page.swipeUp"))
        val l = PhoneLayout.of(e)
        assertFalse(l.addressTop)
        assertTrue(l.buttons.size <= 3)
        assertTrue(l.buttons.all { it in setOf("bookmark", "reload", "share", "back", "forward") })
        assertEquals(l.buttons.distinct(), l.buttons)
        assertTrue("search" in l.sections)
    }
}

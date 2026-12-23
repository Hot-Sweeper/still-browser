// Ports of ui/packs/test/packs.test.mjs: files, SVG, colours, stacking, options, undo,
// follow, events and persistence, with the same messages.
package app.still.kit.packs

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.util.zip.CRC32
import java.util.zip.Deflater

class PackEngineTest {
    private fun enc(s: String) = s.toByteArray()
    private fun packJson(vararg extra: Pair<String, Any?>) = Json.stringify(Fx.pack(*extra))

    /** A real deflated zip (method 8), as zip tools write them. */
    private fun deflatedZip(entries: List<Triple<String, ByteArray, Boolean>>, top: String = ""): ByteArray {
        val out = ByteArrayOutputStream()
        val dir = ByteArrayOutputStream()
        fun le(o: ByteArrayOutputStream, n: Long, size: Int) { for (k in 0 until size) o.write(((n ushr (8 * k)) and 255).toInt()) }
        var off = 0L
        for ((name, data, link) in entries) {
            val d = Deflater(Deflater.DEFAULT_COMPRESSION, true).apply { setInput(data); finish() }
            val buf = ByteArray(data.size + 64)
            val n = d.deflate(buf)
            val comp = buf.copyOf(n)
            val crc = CRC32().apply { update(data) }.value
            val nm = (top + name).toByteArray()
            le(out, 0x04034b50, 4); le(out, 20, 2); le(out, 0, 2); le(out, 8, 2); le(out, 0, 4); le(out, crc, 4); le(out, comp.size.toLong(), 4); le(out, data.size.toLong(), 4); le(out, nm.size.toLong(), 2); le(out, 0, 2)
            out.write(nm); out.write(comp)
            le(dir, 0x02014b50, 4); le(dir, 0x0314, 2); le(dir, 20, 2); le(dir, 0, 2); le(dir, 8, 2); le(dir, 0, 4); le(dir, crc, 4); le(dir, comp.size.toLong(), 4); le(dir, data.size.toLong(), 4); le(dir, nm.size.toLong(), 2); le(dir, 0, 2); le(dir, 0, 2); le(dir, 0, 2); le(dir, 0, 2)
            le(dir, ((if (link) 0xA1FF else 0x81A4).toLong() shl 16), 4); le(dir, off, 4)
            dir.write(nm)
            off += 30 + nm.size + comp.size
        }
        val cd = dir.toByteArray()
        out.write(cd)
        le(out, 0x06054b50, 4); le(out, 0, 4); le(out, entries.size.toLong(), 2); le(out, entries.size.toLong(), 2); le(out, cd.size.toLong(), 4); le(out, off, 4); le(out, 0, 2)
        return out.toByteArray()
    }
    private fun e(name: String, body: String, link: Boolean = false) = Triple(name, enc(body), link)

    @Test fun readsADeflatedZipWithOneTopFolder() {
        val zip = deflatedZip(listOf(e("still-pack.json", packJson("look" to listOf(mapOf("colors" to mapOf("dark" to mapOf("still-accent" to "#9fd3c7"))))))), top = "test-pack/")
        val packs = Fx.engine()
        val r = packs.add(zip)
        assertTrue(r.reason ?: "", r.ok)
        assertEquals("#9fd3c7", packs.resolved.look.colors["dark"]!!["still-accent"]!!.value)
    }

    @Test fun aPacksWordsFollowTheAppsLanguageThenEnglishThenTheFirst() {
        fun tabs(lang: String): OptionRow {
            val packs = Fx.engine(form = "phone", lang = lang)
            val r = packs.addFolder(Fx.folder("full"))
            return packs.options(r.id!!).first { it.key == "tabs" }
        }
        val de = tabs("de")
        assertEquals(listOf("Tabs", "Wo die Tabs sitzen", listOf("Unten", "Oben")), listOf(de.title, de.line, de.choices!!.map { it.title }))
        assertEquals(listOf("Bottom", "Top"), tabs("en").choices!!.map { it.title })
        assertEquals(listOf("Bottom", "Top"), tabs("fr").choices!!.map { it.title })
        val packs = Fx.engine(lang = "fr")
        val r = packs.addManifest(Fx.pack("options" to listOf(mapOf("key" to "side", "type" to "choice", "default" to "a", "title" to mapOf("de" to "Seite", "nl" to "Kant"),
            "choices" to listOf(mapOf("value" to "a", "title" to mapOf("de" to "Links")), mapOf("value" to "b", "title" to "B"))))))
        val o = packs.options(r.id!!)[0]
        assertEquals(listOf("Seite", listOf("Links", "B")), listOf(o.title, o.choices!!.map { it.title }))
        // A language map must name languages and give each a word.
        for (title in listOf(emptyMap<String, Any?>(), mapOf("de" to ""), mapOf("deutsch" to "Unten"), mapOf("de" to 3.0))) {
            val bad = Fx.engine().addManifest(Fx.pack("options" to listOf(mapOf("key" to "side", "type" to "choice", "default" to "a", "title" to "Side",
                "choices" to listOf(mapOf("value" to "a", "title" to title), mapOf("value" to "b", "title" to "B"))))))
            assertEquals(listOf("option \"side\""), bad.left.map { it.where })
        }
    }

    @Test fun baseSaysWhichAppsItsLayoutIsKnownFrom() {
        fun base(like: Any?, lang: String, form: String = "phone") = StillPacks("still-music", "Still Music", form, mapOf("app" to "still-music", "version" to 1.0, "layouts" to listOf(
            mapOf("name" to "still", "forms" to listOf("phone"), "options" to emptyList<Any>()),
            mapOf("name" to "base", "forms" to listOf("phone"), "options" to emptyList<Any>()) + (if (like == null) emptyMap() else mapOf("like" to like)))), lang = lang).list().first { it.id == Look.BASE_ID }.description
        val like = mapOf("en" to "music apps", "de" to "Musik-Apps")
        assertEquals(listOf("The layout you know from other music apps, in Still's look", "Die Anordnung, die du von anderen Musik-Apps kennst, in Stills Aussehen"), listOf(base(like, "en"), base(like, "de")))
        assertEquals(listOf("The layout you know from other apps of this kind, in Still's look", "Die Anordnung, die du von anderen Apps dieser Art kennst, in Stills Aussehen"), listOf(base(null, "en"), base(null, "de")))
    }

    @Test fun speaksGermanWhenTheAppDoes() {
        val de = Fx.engine(lang = "de")
        assertEquals("Das ist keine .stillpack-Datei", de.add(byteArrayOf(1, 2, 3)).reason)
        assertEquals("Braucht eine neuere Version von Still Music", de.add(deflatedZip(listOf(e("still-pack.json", packJson("format" to 2.0))))).reason)
        assertTrue(Regex("^logo\\.svg: Bilder gehören nach images/$").matches(de.add(deflatedZip(listOf(e("still-pack.json", packJson()), e("logo.svg", "<svg/>")))).reason!!))
        val r = de.addManifest(Fx.pack(
            "options" to listOf(mapOf("key" to "tint", "type" to "color", "title" to "Farbe", "default" to "lila")),
            "look" to listOf(mapOf("colors" to mapOf("dark" to mapOf("still-accent" to "red-ish")), "shape" to mapOf("radius" to 4.0)))))
        assertTrue(r.ok)
        assertEquals(listOf("sein Standardwert: \"lila\" ist keine Farbe, die Still liest (#rgb, #rrggbb, rgb(), rgba())", "\"red-ish\" ist keine Farbe, die Still liest (#rgb, #rrggbb, rgb(), rgba())", "4 liegt nicht zwischen 0 und 1,5"), r.left.map { it.reason })
        assertEquals("Aussehen. 3 Werte ausgelassen", r.summary)
        assertEquals("Test und Still", de.describe())
        assertEquals(listOf("Aussehen"), de.list()[0].parts.map { it.title })
        assertEquals("Diese Option gibt es nicht", de.setOption("org.test.pack", "nope", 1.0))
        // An app changes a line with its own words.
        val own = Fx.engine(lang = "de", words = object : GermanPackWords() { override val notZip = "Kein Pack, sorry" })
        assertEquals("Kein Pack, sorry", own.add(byteArrayOf(1, 2, 3)).reason)
        // A colour that fell through, in German.
        de.addManifest(Fx.pack("id" to "org.test.calm", "name" to "Calm", "look" to listOf(mapOf("colors" to mapOf("dark" to mapOf("still-accent" to "#9fd3c7"))))))
        de.addManifest(Fx.pack("id" to "org.test.ink", "name" to "Ink",
            "options" to listOf(mapOf("key" to "accent", "type" to "color", "default" to "#202020", "title" to "Tinte")),
            "look" to listOf(mapOf("colors" to mapOf("dark" to mapOf("still-accent" to mapOf("option" to "accent")))))))
        assertEquals("Zu blass zum Lesen, nimmt die Farbe von Calm", de.options("org.test.ink")[0].note)
        assertTrue(Regex("^zu blass im (OLED-Design|dunklen Design) \\(\\d,\\d:1, braucht \\d,\\d:1\\)$").matches(de.resolved.notes["org.test.ink"]!![0].why))
        assertEquals("2 Farben von Still oder dem nächsten Pack, damit alles lesbar bleibt", de.list().first { it.id == "org.test.ink" }.notes.last())
        val ok = de.addManifest(Fx.pack("id" to "org.test.two", "look" to listOf(mapOf("colors" to mapOf("dark" to mapOf("still-accent" to "#9fd3c7")))),
            "options" to listOf(mapOf("key" to "a", "type" to "switch", "title" to "A", "default" to true), mapOf("key" to "b", "type" to "switch", "title" to "B", "default" to true))))
        assertEquals("Aussehen und 2 Optionen", ok.summary)
    }

    @Test fun whatAnAddedPackSaysItBringsCountsOnlyTheOptionsThisAppShowsAsItIsLaidOutNow() {
        fun sw(key: String, forWhom: Map<String, Any?>? = null) = mapOf("key" to key, "type" to "switch", "title" to key, "default" to true) + (forWhom?.let { mapOf("for" to it) } ?: emptyMap())
        val desk = sw("desk", mapOf("forms" to listOf("desktop")))
        val look = "look" to listOf(mapOf("colors" to mapOf("dark" to mapOf("still-accent" to "#9fd3c7"))))
        val p = Fx.pack(look, "options" to listOf(sw("all"), desk, sw("other", mapOf("apps" to listOf("still-player")))))
        fun line(form: String): List<Any?> { val e = Fx.engine(form); val r = e.addManifest(p); return listOf(r.summary, e.row(r.id!!)!!.summary, e.options(r.id!!).size) }
        assertEquals(listOf("Look and 2 options", "Look and 2 options", 2), line("desktop"))
        assertEquals(listOf("Look and 1 option", "Look and 1 option", 1), line("phone"))
        assertEquals("Look", Fx.engine("phone").addManifest(Fx.pack(look, "options" to listOf(desk))).summary)
    }

    @Test fun refusesWithOnePlainLine() {
        val p = packJson()
        val cases = listOf(
            "a path that climbs out" to (listOf(e("still-pack.json", p), e("images/../../x.svg", "<svg/>")) to Regex("file names")),
            "capital letters in a path" to (listOf(e("still-pack.json", p), e("images/Logo.svg", "<svg/>")) to Regex("file names")),
            "a program" to (listOf(e("still-pack.json", p), e("run.exe", "MZ")) to Regex("\\.exe files are not allowed")),
            "a picture outside images/" to (listOf(e("still-pack.json", p), e("logo.svg", "<svg/>")) to Regex("belong in images/")),
            "a zip inside" to (listOf(e("still-pack.json", p), e("more.zip", "PK")) to Regex("zips inside")),
            "a link" to (listOf(e("still-pack.json", p), e("images/a.svg", "/etc/passwd", link = true)) to Regex("links are not allowed")),
            "no manifest" to (listOf(e("images/a.svg", "<svg/>")) to Regex("still-pack.json is missing")),
            "a broken manifest" to (listOf(e("still-pack.json", "{ nope")) to Regex("not valid JSON")),
            "a newer format" to (listOf(e("still-pack.json", packJson("format" to 2.0))) to Regex("^Needs a newer Still Music$")),
            "a reserved id" to (listOf(e("still-pack.json", packJson("id" to "app.still.fake"))) to Regex("belong to Still's own packs")),
            "no version" to (listOf(e("still-pack.json", packJson("version" to "one"))) to Regex("\"version\"")),
        )
        for ((what, c) in cases) {
            val r = Fx.engine().add(deflatedZip(c.first))
            assertFalse(what, r.ok)
            assertTrue("$what: ${r.reason}", c.second.containsMatchIn(r.reason!!))
            assertFalse(what, r.reason!!.contains('\n'))
        }
    }

    @Test fun refusesTooManyFilesOrABigImage() {
        val many = linkedMapOf("still-pack.json" to enc(packJson()))
        for (i in 0 until 401) many["images/i$i.svg"] = enc("<svg/>")
        assertTrue(Regex("400 at most").containsMatchIn(Fx.engine().addFolder(many).reason!!))
        val big = linkedMapOf("still-pack.json" to enc(packJson()), "images/big.png" to ByteArray(4 * 1024 * 1024 + 1))
        assertTrue(Regex("images/big.png: an image may be 4 MB at most").containsMatchIn(Fx.engine().addFolder(big).reason!!))
    }

    @Test fun notAZipAtAll() {
        assertTrue(Regex("not a .stillpack").containsMatchIn(Fx.engine().add(byteArrayOf(1, 2, 3)).reason!!))
    }

    @Test fun unknownFieldsAndPartsAreSkipped() {
        val r = Fx.engine().addManifest(Fx.pack("glow" to true, "sparkles" to listOf(mapOf("a" to 1.0)), "look" to listOf(mapOf("shimmer" to 1.0, "colors" to mapOf("dark" to mapOf("still-future-colour" to "#fff"))))))
        assertTrue(r.ok)
        assertEquals(emptyList<LeftOut>(), r.left)
    }

    @Test fun svgIsRebuiltFromShapesOnly() {
        val r = PackSvg.clean("<svg viewBox=\"0 0 24 24\" onload=\"x()\"><script>alert(1)</script><style>*{}</style><foreignObject><p>hi</p></foreignObject><a href=\"https://e.org\"><path d=\"M1 1\"/></a><path d=\"M2 2\" fill=\"currentColor\" onclick=\"y()\" style=\"fill:red\"/><use href=\"#a\"/><image href=\"https://e.org/x.png\"/></svg>")
        assertEquals("<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\"><path d=\"M2 2\" fill=\"currentColor\"/></svg>", (r as PackSvg.Result.Clean).svg)
        assertEquals("defines its own entities", (PackSvg.clean("<!DOCTYPE svg [<!ENTITY a \"b\">]><svg/>") as PackSvg.Result.Refused).why)
        assertTrue(Regex("<path/>").containsMatchIn((PackSvg.clean("<svg><path fill=\"url(https://e.org/x)\"/></svg>") as PackSvg.Result.Clean).svg))
        assertEquals("points outside itself", (PackSvg.clean("<svg><path fill=\"url(#g)\"/></svg>") as PackSvg.Result.Refused).why)
        assertTrue(Regex("linearGradient id=\"g\"").containsMatchIn((PackSvg.clean("<svg><defs><linearGradient id=\"g\"><stop offset=\"0\" stop-color=\"#fff\"/></linearGradient></defs><path fill=\"url(#g)\"/></svg>") as PackSvg.Result.Clean).svg))
        assertTrue(Regex("viewBox=\"0 0 24 24\"").containsMatchIn((PackSvg.clean("<svg viewBox=\"0 0 20 20\"/>", grid = 24) as PackSvg.Result.Refused).why))
        assertTrue(Regex("currentColor").containsMatchIn((PackSvg.clean("<svg><path fill=\"#f00\"/></svg>", mono = true) as PackSvg.Result.Refused).why))
    }

    @Test fun colourFormsContrastAndHueGaps() {
        assertEquals(listOf(170.0, 187.0, 204.0, 1.0), PackColors.parse("#abc")!!.toList())
        assertEquals(listOf(255.0, 255.0, 255.0, 0.28), PackColors.parse("rgba(255, 255, 255, .28)")!!.toList())
        assertNull(PackColors.parse("#ffffff80"))
        assertNull(PackColors.parse("hsl(10, 50%, 50%)"))
        assertNull(PackColors.parse("rgb(300, 0, 0)"))
        assertEquals(21.0, PackColors.contrast(doubleArrayOf(255.0, 255.0, 255.0, 1.0), doubleArrayOf(0.0, 0.0, 0.0, 1.0)), 1e-9)
        assertTrue(PackColors.huesApart(PackColors.parse("#1fa35c")!!, PackColors.parse("#c84646")!!))
        assertFalse(PackColors.huesApart(PackColors.parse("#e0803a")!!, PackColors.parse("#c84646")!!))
        assertFalse(PackColors.huesApart(PackColors.parse("#888888")!!, PackColors.parse("#c84646")!!))
    }

    private fun dark(vararg kv: Pair<String, Any?>) = listOf(mapOf("colors" to mapOf("dark" to mapOf(*kv))))

    @Test fun oledKeepsATrueBlackCanvas() {
        val packs = Fx.engine()
        packs.addManifest(Fx.pack("look" to dark("still-canvas" to "#14141c")))
        assertEquals("#14141c", packs.resolved.look.colors["dark"]!!["still-canvas"]!!.value)
        assertEquals("#000", packs.resolved.look.colors["oled"]!!["still-canvas"]!!.value)
    }

    @Test fun theFloorNeverAsksMoreOfAPackThanOfStill() {
        val packs = Fx.engine()
        packs.addManifest(Fx.pack("look" to listOf(mapOf("colors" to mapOf("light" to mapOf("still-muted" to "#777b78"))))))
        assertEquals("org.test.pack", packs.resolved.look.colors["light"]!!["still-muted"]!!.from)
        assertTrue(packs.resolved.notes.isEmpty())
    }

    @Test fun aFaintColourFallsToTheNextPack() {
        val packs = Fx.engine()
        packs.addManifest(Fx.pack("id" to "org.test.calm", "name" to "Calm", "look" to dark("still-accent" to "#9fd3c7")))
        packs.addManifest(Fx.pack("id" to "org.test.ink", "name" to "Ink",
            "options" to listOf(mapOf("key" to "accent", "type" to "color", "default" to "#202020", "title" to "Ink colour", "line" to "Links")),
            "look" to dark("still-accent" to mapOf("option" to "accent"))))
        assertEquals("#9fd3c7", packs.resolved.look.colors["dark"]!!["still-accent"]!!.value)
        assertTrue(Regex("^Too faint on (OLED|dark), using Calm's colour$").matches(packs.options("org.test.ink")[0].note!!))
    }

    @Test fun topWinsGapsComeFromBelowStillLast() {
        val packs = Fx.engine(form = "phone")
        packs.addManifest(Fx.pack("id" to "org.test.calm", "name" to "Calm",
            "look" to listOf(mapOf("colors" to mapOf("dark" to mapOf("still-accent" to "#9fd3c7", "still-muted" to "#a0a8a4")), "motion" to mapOf("sheetExit" to 300.0))),
            "layouts" to listOf(mapOf("for" to mapOf("apps" to listOf("still-music"), "forms" to listOf("phone")), "layout" to "base"))))
        packs.addManifest(Fx.pack("id" to "org.test.ink", "name" to "Ink",
            "look" to listOf(mapOf("colors" to mapOf("dark" to mapOf("still-accent" to "#b9a7ff")), "motion" to mapOf("sheetEnter" to 440.0))),
            "settings" to listOf(mapOf("values" to mapOf("rows.swipeLeft" to "like")))))
        val r = packs.resolved
        assertEquals("org.test.ink", r.look.colors["dark"]!!["still-accent"]!!.from)
        assertEquals("org.test.calm", r.look.colors["dark"]!!["still-muted"]!!.from)
        assertEquals(Look.STILL_ID, r.look.colors["dark"]!!["still-text"]!!.from)
        assertEquals(440.0, r.look.motion["sheetEnter"]!!.value)
        assertEquals(300.0, r.look.motion["sheetExit"]!!.value)
        assertEquals("base", packs.layout().name)
        assertEquals(listOf("org.test.ink", "org.test.calm", Look.BASE_ID, Look.STILL_ID), packs.list().map { it.id })
        assertEquals("Ink, Calm and Still", packs.describe())
        assertEquals("Ink, Calm und Still", PackText.andList(listOf("Ink", "Calm", "Still"), PackWords.DE.and))

        packs.move("org.test.calm", 0)
        assertEquals("#9fd3c7", packs.resolved.look.colors["dark"]!!["still-accent"]!!.value)
        packs.setPart("org.test.calm", "layouts", false)
        assertEquals("still", packs.layout().name)
        packs.setOn("org.test.calm", false)
        assertEquals("#b9a7ff", packs.resolved.look.colors["dark"]!!["still-accent"]!!.value)

        // Your own change wins over every pack.
        assertEquals("like", packs.setting("rows.swipeLeft"))
        packs.setUserSetting("rows.swipeLeft", "next")
        assertEquals("next", packs.setting("rows.swipeLeft"))
    }

    @Test fun perFormAndPerAppEntriesAndOptionsInWhen() {
        val packs = Fx.engine(form = "desktop")
        val r = packs.addManifest(Fx.pack(
            "options" to listOf(mapOf("key" to "warm", "type" to "switch", "default" to false, "title" to "Warm", "line" to "Warmer text")),
            "look" to listOf(
                mapOf("for" to mapOf("forms" to listOf("phone")), "feel" to mapOf("haptics" to "firm")),
                mapOf("for" to mapOf("apps" to listOf("still-player")), "colors" to mapOf("dark" to mapOf("still-text" to "#ffffff"))),
                mapOf("when" to mapOf("option" to "warm", "is" to true), "colors" to mapOf("dark" to mapOf("still-text" to "#f3ece4"))),
            ),
        ))
        assertEquals("normal", packs.resolved.look.feel["haptics"]!!.value)
        packs.setForm("phone")
        assertEquals("firm", packs.resolved.look.feel["haptics"]!!.value)
        assertEquals(Look.STILL_ID, packs.resolved.look.colors["dark"]!!["still-text"]!!.from)
        packs.setOption(r.id!!, "warm", true)
        assertEquals("#f3ece4", packs.resolved.look.colors["dark"]!!["still-text"]!!.value)
        assertNotNull(packs.setOption(r.id!!, "warm", "yes"))
    }

    @Test fun baseIsOffAtFirstAndGivesTheFamiliarLayoutWhenOn() {
        val packs = Fx.engine(form = "desktop")
        val base = packs.list().first { it.id == Look.BASE_ID }
        assertFalse(base.on)
        assertFalse(base.canRemove)
        assertEquals("still", packs.layout().name)
        packs.setOn(Look.BASE_ID, true)
        val l = packs.layout()
        assertEquals("base", l.name)
        assertEquals(Look.BASE_ID, l.from)
        assertEquals(mapOf("library.view" to "list"), l.options)
    }

    @Test fun anOptionWhoseRangeDoesNotFitIsRefusedWithItsUses() {
        val r = Fx.engine().addManifest(Fx.pack(
            "options" to listOf(mapOf("key" to "big", "type" to "number", "min" to 0.0, "max" to 3.0, "default" to 1.0, "title" to "Corners", "line" to "Round")),
            "look" to listOf(mapOf("shape" to mapOf("radius" to mapOf("option" to "big")))),
        ))
        assertTrue(r.ok)
        assertEquals(listOf("option \"big\" goes from 0 to 3, radius takes 0 to 1.5", "refused: option \"big\" goes from 0 to 3, radius takes 0 to 1.5"), r.left.map { it.reason })
    }

    @Test fun removeThenUndoPutsThePackBackInItsPlace() {
        var t = 1_000_000L
        val store = MemoryPackStore()
        val packs = Fx.engine(store = store, now = { t })
        packs.addManifest(Fx.pack("id" to "org.test.a", "name" to "A"))
        packs.addManifest(Fx.pack("id" to "org.test.b", "name" to "B"))
        packs.setOn("org.test.a", false)
        assertTrue(packs.remove("org.test.a"))
        assertEquals(listOf("A"), packs.removed().map { it.name })
        assertEquals(listOf("org.test.b", Look.BASE_ID, Look.STILL_ID), packs.list().map { it.id })
        assertTrue(packs.restore("org.test.a"))
        assertEquals(listOf("org.test.b", "org.test.a", Look.BASE_ID, Look.STILL_ID), packs.list().map { it.id })
        assertFalse(packs.list()[1].on)
        assertTrue(packs.removed().isEmpty())

        // After ten minutes Undo is gone, and so is the file.
        packs.remove("org.test.b")
        assertEquals(2, store.packs.size)
        t += 10 * 60 * 1000
        assertTrue(packs.removed().isEmpty())
        assertEquals(1, store.packs.size)
        assertFalse(packs.restore("org.test.b"))
    }

    @Test fun anAppCanLeaveTheSharedListForItsOwnCopy() {
        val store = MemoryPackStore()
        val music = Fx.engine(store = store)
        music.addManifest(Fx.pack("id" to "org.test.a", "name" to "A", "look" to dark("still-accent" to "#9fd3c7")))
        music.follow = false
        music.setOn("org.test.a", false)
        val player = StillPacks(app = "still-player", store = store, form = "desktop")
        assertTrue(player.list()[0].on)
        assertEquals("#9fd3c7", player.resolved.look.colors["dark"]!!["still-accent"]!!.value)
        assertEquals(Look.STILL_ID, music.resolved.look.colors["dark"]!!["still-accent"]!!.from)
    }

    @Test fun changeEventsSayWhatChanged() {
        val packs = Fx.engine()
        val seen = ArrayList<PacksEvent>()
        packs.on { seen += it }
        val r = packs.addManifest(Fx.pack(
            "options" to listOf(mapOf("key" to "r", "type" to "number", "min" to 0.5, "max" to 1.5, "default" to 1.25, "title" to "Corners", "line" to "Round")),
            "look" to listOf(mapOf("shape" to mapOf("radius" to mapOf("option" to "r")))),
        ))
        packs.setOption(r.id!!, "r", 1.5)
        assertEquals(listOf("add", "option"), seen.map { it.kind })
        assertTrue(seen[0].changed.contains("look") && seen[0].changed.contains("list"))
        assertEquals(listOf("look", "options"), seen[1].changed)
        assertEquals(1.5, packs.resolved.look.shape["radius"]!!.value)
    }

    @Test fun theListAndOptionValuesSurviveARestart() {
        val store = MemoryPackStore()
        val a = Fx.engine(store = store)
        val r = a.addManifest(Fx.pack(
            "options" to listOf(mapOf("key" to "c", "type" to "color", "default" to "#b9a7ff", "title" to "Ink", "line" to "Links")),
            "look" to dark("still-accent" to mapOf("option" to "c")),
        ))
        a.setOption(r.id!!, "c", "#9fd3c7")
        val b = Fx.engine(store = store)
        assertEquals("#9fd3c7", b.resolved.look.colors["dark"]!!["still-accent"]!!.value)
    }

    @Test fun aFolderStoreKeepsPacksByFingerprint() {
        val dir = kotlin.io.path.createTempDirectory("still-packs").toFile()
        try {
            val a = Fx.engine(store = FolderPackStore(dir))
            val r = a.addFolder(Fx.folder("full"))
            a.setOn(r.id!!, true)
            assertTrue(java.io.File(dir, "files/${r.fingerprint}.stillpack").isFile)
            assertTrue(java.io.File(dir, "state.json").isFile)
            val b = Fx.engine(store = FolderPackStore(dir), form = "phone")
            assertEquals("#b9a7ff", b.resolved.look.colors["dark"]!!["still-accent"]!!.value)
            assertEquals(r.fingerprint, b.list().first().fingerprint)
            assertTrue(b.image("logo") is PackImage.Svg)
        } finally { dir.deleteRecursively() }
    }

    @Test fun fontsWithoutACmapAreSkippedWoff2WaitsForTheDevice() {
        val ttf = ByteArray(12).also { it[1] = 1 }
        assertEquals(false, PackZip.fontCovers(ttf))
        assertNull(PackZip.fontCovers(enc("wOF2....")))
    }

    @Test fun deviceChecksDropAWoff2FontWithoutTheLetters() {
        val files = linkedMapOf(
            "still-pack.json" to enc(packJson("look" to listOf(mapOf("type" to mapOf("font" to "fonts/a.woff2")))) ),
            "fonts/a.woff2" to enc("wOF2...."),
        )
        for ((covers, why) in listOf(false to "It lacks some letters", null to "This phone cannot read this font file")) {
            val checks = object : PackChecks {
                override fun fontCovers(bytes: ByteArray, letters: String) = covers
            }
            val packs = StillPacks(app = "still-music", contract = Fx.contract, checks = checks)
            val r = packs.addFolder(files)
            assertEquals(listOf("look.type.font" to why), r.left.map { it.where to it.why })
            assertNull(packs.font())
        }
    }

    @Test fun aSoundIsReadForItsLengthAndLeftOutWhenItIsNone() {
        val real = Fx.folder("full").getValue("sounds/on.ogg")
        val long = real.copyOf().also { b ->
            // The last page says it ends after four seconds.
            var at = 0; var last = 0
            while (at < b.size) { last = at; val n = b[at + 26].toInt() and 0xff; at += 27 + n + (0 until n).sumOf { b[at + 27 + it].toInt() and 0xff } }
            java.nio.ByteBuffer.wrap(b).order(java.nio.ByteOrder.LITTLE_ENDIAN).putLong(last + 6, 4L * 48000)
        }
        val packs = Fx.engine()
        val r = packs.addFolder(linkedMapOf(
            "still-pack.json" to enc(packJson("sounds" to listOf(mapOf("files" to mapOf("toggle-on" to "sounds/on.ogg", "toggle-off" to "sounds/long.ogg", "tick" to "sounds/none.ogg"))))),
            "sounds/on.ogg" to real, "sounds/long.ogg" to long, "sounds/none.ogg" to enc("OggS not a sound"),
        ))
        assertEquals(listOf("sounds[0].files.toggle-off", "sounds[0].files.tick"), r.left.map { it.where })
        assertTrue(r.left[0].reason.contains("longer than 2 s"))
        assertTrue(r.summary, r.summary.endsWith("2 values left out"))
        // After Undo and after a restart the same parts and the same count.
        val before = packs.row("org.test.pack")!!
        packs.remove("org.test.pack"); packs.restore("org.test.pack")
        val after = packs.row("org.test.pack")!!
        assertEquals(before.parts.map { it.part }, after.parts.map { it.part })
        assertEquals(before.left.size, after.left.size)
        assertEquals(before.summary, after.summary)
    }

    @Test fun theListsBothKitsReadTheSame() {
        val f = Json.parse(java.io.File(Fx.dir, "lists.json").readText()).obj()
        for (c0 in f["cases"] as List<*>) {
            val c = c0.obj()
            for ((app, w) in c["expect"].obj()) {
                val want = w.obj()
                val store = MemoryPackStore()
                StillPacks(app = app, store = store).also { e -> for (m in f["packs"] as List<*>) assertTrue(e.addManifest(m.obj()).ok) }
                val state = Json.parse(store.loadState()!!).obj()
                state["shared"] = c["shared"]; state["apps"] = c["apps"]
                store.saveState(Json.stringify(state))
                val e = StillPacks(app = app, store = store)
                val what = "${c["name"]}, $app"
                assertJson(want["list"], e.list().filter { it.id != Look.STILL_ID }.map { listOf(it.id, it.on) }, what)
                assertJson(want["available"], e.available().map { it.id }, what)
                val a = e.resolved.look.colors["dark"]!!["still-accent"]!!
                assertEquals(what, want["accent"], if (a.from == Look.STILL_ID) "still" else a.value)
            }
        }
    }

    @Test fun anOwnListIsThisAppsAloneBothWays() {
        val store = MemoryPackStore()
        val music = StillPacks(app = "still-music", store = store)
        music.follow = false
        assertTrue(music.addManifest(Fx.pack()).ok)
        val player = StillPacks(app = "still-player", store = store)
        assertEquals(listOf("org.test.pack"), player.available().map { it.id })
        assertTrue(player.list().none { it.id == "org.test.pack" })
        // A save by the other app says nothing about it either.
        player.setOn(Look.BASE_ID, true)
        assertTrue(!store.loadState()!!.let { Json.parse(it).obj()["shared"].obj()["packs"].obj() }.containsKey("org.test.pack"))
        assertTrue(player.addManifest(Fx.pack("id" to "org.test.other")).ok)
        music.reload()
        assertEquals(listOf("org.test.other"), music.available().map { it.id })
        // Undo of an add of a pack another list has: out of this list only.
        val r = player.addManifest(Fx.pack())
        assertTrue(r.same && !r.updated)
        assertEquals("org.test.pack", player.list().first().id)
        r.undo()
        assertEquals(listOf("org.test.pack"), player.available().map { it.id })
        music.reload()
        assertTrue(music.list().first().let { it.id == "org.test.pack" && it.on })
    }

    @Test fun aWhenOnARefusedOptionFollowsItsDefault() {
        // The refused option stays at its default (1): an entry whose "when" needs 2 never
        // applies, one whose "when" needs 1 does. Never unconditional by accident.
        val packs = Fx.engine()
        packs.addManifest(Fx.pack(
            "options" to listOf(mapOf("key" to "big", "type" to "number", "min" to 0.0, "max" to 3.0, "default" to 1.0, "title" to "Corners", "line" to "Round")),
            "look" to listOf(
                mapOf("shape" to mapOf("radius" to mapOf("option" to "big"))),
                mapOf("when" to mapOf("option" to "big", "is" to 2.0), "colors" to mapOf("dark" to mapOf("still-accent" to "#9fd3c7"))),
                mapOf("when" to mapOf("option" to "big", "is" to 1.0), "motion" to mapOf("sheetEnter" to 300.0)),
            ),
            "settings" to listOf(mapOf("when" to mapOf("option" to "big", "is" to 2.0), "values" to mapOf("rows.swipeLeft" to "like"))),
        ))
        assertEquals(Look.STILL_ID, packs.resolved.look.colors["dark"]!!["still-accent"]!!.from)
        assertEquals("org.test.pack", packs.resolved.look.motion["sheetEnter"]!!.from)
        assertEquals(Look.STILL_ID, packs.resolved.settings["rows.swipeLeft"]!!.from)
    }
}

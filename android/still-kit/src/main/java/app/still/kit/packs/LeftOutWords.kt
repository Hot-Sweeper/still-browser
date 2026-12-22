// What a value left out is called and why, for whoever uses the pack: no path, no key where
// the app or the pack has a name for it. The path and the exact reason stay with it for
// whoever makes the pack. The twin of leftOutWords in ui/still-packs.js, held to the same
// words by ui/packs/fixtures/why.json.
package app.still.kit.packs

/** The names and short reasons in one language (PackWords.names). */
class LeftOutNames(
    val plain: Map<String, String>, val color: Map<String, String>, val context: Map<String, String>, val look: Map<String, String>,
    val image: Map<String, String>, val sound: Map<String, String>, val about: Map<String, String>,
    val layout: String, val setting: String, val gesture: String, val option: String, val module: String, val quote: (String) -> String,
) {
    companion object {
        val EN = LeftOutNames(
            plain = mapOf(
                "value" to "The pack's value does not fit here", "none" to "This app does not have it", "never" to "Packs may not change this", "unknown" to "Still does not know this",
                "file" to "Its file is missing or cannot be read", "long" to "It is longer than 2 seconds", "big" to "The picture is too large", "letters" to "It lacks some letters", "read" to "This phone cannot read this font file", "fonts" to "This app keeps its own fonts",
                "oled" to "OLED always stays black", "code" to "Its code does not follow the rules",
                "desktop" to "Only on the desktop", "phone" to "Only on the phone",
            ),
            color = mapOf("canvas" to "Background colour", "text" to "Text colour", "muted" to "Quiet text colour", "accent" to "Accent colour", "line" to "Line colour", "danger" to "Warning colour", "switch" to "Switch colour", "changed" to "Colour of what changed", "pill" to "Button colour", "slot" to "Card colour", "soul" to "Glow colour", "title" to "Title colour", "shadow" to "Shadow", "" to "Colour"),
            context = mapOf("oled" to "OLED", "dark" to "dark", "light" to "light"),
            look = mapOf("radius" to "Corners", "density" to "Spacing", "liftScale" to "Lifted cards", "pressScale" to "Pressed buttons", "rowPressScale" to "Pressed rows", "font" to "Font", "fontBold" to "Bold font", "scale" to "Text size", "haptics" to "Vibration", "motion" to "Motion"),
            image = mapOf("logo" to "App mark", "cover" to "Default cover", "background" to "Background picture", "icon" to "Icon", "" to "Picture"),
            sound = mapOf("tick" to "Tick sound", "toggle-on" to "Switch-on sound", "toggle-off" to "Switch-off sound", "confirm" to "Confirm sound", "toast" to "Message sound", "error" to "Error sound", "" to "Sound"),
            about = mapOf("description" to "Description", "homepage" to "Website", "updates" to "Update address", "license" to "Licence"),
            layout = "Layout", setting = "Setting", gesture = "Gesture", option = "Option", module = "Part with code", quote = { "\"$it\"" },
        )
        val DE = LeftOutNames(
            plain = mapOf(
                "value" to "Der Wert aus dem Pack passt hier nicht", "none" to "Das gibt es in dieser App nicht", "never" to "Das dürfen Packs nicht ändern", "unknown" to "Das kennt Still nicht",
                "file" to "Die Datei fehlt oder ist nicht lesbar", "long" to "Länger als 2 Sekunden", "big" to "Das Bild ist zu groß", "letters" to "Es fehlen Buchstaben", "read" to "Dieses Handy kann diese Schriftdatei nicht lesen", "fonts" to "Diese App behält ihre eigenen Schriften",
                "oled" to "OLED bleibt immer schwarz", "code" to "Der Code hält sich nicht an die Regeln",
                "desktop" to "Nur am Desktop", "phone" to "Nur am Handy",
            ),
            color = mapOf("canvas" to "Hintergrundfarbe", "text" to "Textfarbe", "muted" to "Farbe für leisen Text", "accent" to "Akzentfarbe", "line" to "Linienfarbe", "danger" to "Warnfarbe", "switch" to "Schalterfarbe", "changed" to "Farbe für Geändertes", "pill" to "Knopffarbe", "slot" to "Kartenfarbe", "soul" to "Leuchtfarbe", "title" to "Titelfarbe", "shadow" to "Schatten", "" to "Farbe"),
            context = mapOf("oled" to "OLED", "dark" to "dunkel", "light" to "hell"),
            look = mapOf("radius" to "Ecken", "density" to "Abstände", "liftScale" to "Angehobene Karten", "pressScale" to "Gedrückte Knöpfe", "rowPressScale" to "Gedrückte Zeilen", "font" to "Schrift", "fontBold" to "Fette Schrift", "scale" to "Textgröße", "haptics" to "Vibration", "motion" to "Bewegung"),
            image = mapOf("logo" to "App-Zeichen", "cover" to "Standard-Cover", "background" to "Hintergrundbild", "icon" to "Symbol", "" to "Bild"),
            sound = mapOf("tick" to "Tick-Klang", "toggle-on" to "Klang beim Einschalten", "toggle-off" to "Klang beim Ausschalten", "confirm" to "Klang beim Bestätigen", "toast" to "Klang bei Meldungen", "error" to "Klang bei Fehlern", "" to "Klang"),
            about = mapOf("description" to "Beschreibung", "homepage" to "Website", "updates" to "Update-Adresse", "license" to "Lizenz"),
            layout = "Anordnung", setting = "Einstellung", gesture = "Geste", option = "Option", module = "Teil mit Code", quote = { "„$it“" },
        )
    }
}

internal object LeftOutWords {
    private val WHERE = Regex("^(\\w+)(?:\\[\\d+\\])?(?:\\.(\\w+)(?:\\.(.+))?)?")
    private val OPTION = Regex("^option \"(.+)\"$")
    private val SLOT = Regex("\\(([\\w.-]+)\\)")
    private val GROUP = Regex("^still-(canvas|text|muted|accent|line|danger|switch|changed|pill|slot|soul|title)")
    private fun spaced(key: String) = key.replace(Regex("([a-z0-9])([A-Z])"), "$1 $2").replace(Regex("[._/-]+"), " ").trim().lowercase().take(40)

    fun of(where: String, reason: String, kind: String, c: Contract, w: PackWords, titles: Map<String, String>): LeftOut {
        val t = w.names
        fun named(title: Any?) = title?.let { PackText.of(it, w.lang) }?.ifEmpty { null }
        fun quoted(word: String?, key: String) = "$word ${t.quote(spaced(key))}"
        val g = WHERE.find(where)?.groupValues
        val part = g?.get(1) ?: ""
        val sub = g?.get(2) ?: ""
        val key = g?.get(3) ?: ""
        val option = OPTION.find(where)?.groupValues?.get(1)
        val thing: String? = when {
            option != null -> titles[option] ?: quoted(t.option, option)
            where in t.about -> t.about[where]
            part == "options" -> t.option
            part == "modules" -> SLOT.find(where)?.groupValues?.get(1)?.let { named(c.slotTitles[it]) } ?: t.module
            part == "look" && sub == "colors" -> {
                val name = key.substringAfter('.', "")
                val group = if (name.endsWith("-shadow")) "shadow" else GROUP.find(name)?.groupValues?.get(1) ?: ""
                t.color.getValue(group) + (t.context[key.substringBefore('.')]?.let { " ($it)" } ?: "")
            }
            part == "look" && sub.isNotEmpty() -> if (sub == "motion") t.look["motion"] else t.look[key]
            part == "layouts" -> if (sub == "options") named(c.layouts.firstNotNullOfOrNull { it.options[key]?.title }) ?: quoted(t.layout, key) else t.layout
            part == "settings" && key.isNotEmpty() -> named(c.settings[key]?.title) ?: quoted(t.setting, key)
            part == "gestures" && key.isNotEmpty() -> named(c.gestures.find { it.trigger == key }?.title)
                ?: if (Arrange.triggerKind(key) in listOf("gesture", "key")) Arrange.triggerTitle(key, w.lang) else quoted(t.gesture, key)
            part == "images" && sub == "files" -> {
                val rest = key.substringAfter('/', "")
                val of = mapOf("background" to "background", "icons" to "icon")[key.substringBefore('/')]
                if (of != null && rest.isNotEmpty()) quoted(t.image[of], rest) else if (key == "logo" || key == "cover") t.image[key] else quoted(t.image[""], key)
            }
            part == "sounds" && sub == "files" -> t.sound[key]?.takeIf { key.isNotEmpty() } ?: quoted(t.sound[""], key)
            else -> null
        }
        return LeftOut(where, reason, thing ?: w.part[part] ?: w.part.getValue("look"), t.plain[kind] ?: t.plain.getValue("value"))
    }
}

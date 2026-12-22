// What a pack may call itself and its maker (still-packs.js, nameProblem; PACK-FORMAT.md, Names).
// Both stand in the review sheet beside what Still itself says there, so neither may sound like
// Still. Both kits are held to ui/packs/fixtures/names.json.
package app.still.kit.packs

import java.text.Normalizer

internal object PackNames {
    enum class What { Name, Author }
    enum class Problem { Empty, Hidden, Marks, Claim }

    // Letters that look like others, after NFKD: the plain one, then its lookalikes. "|" is an i or an l.
    private val LOOKALIKES = listOf("aаαɑᴀꓮᎪΑА", "bЬьƅʙꓐᏴΒВвɓ", "cсϲᴄꓚᏟСϹⲥ", "dԁᴅꓓᎠɗđԀ", "eеεєҽᴇꓰᎬΕЕɛ", "fƒꜰꓝϝϜ", "gɡԍɢցꓖᏀǥɠԌ", "hһнʜꓧᎻհħΗНҺ",
  "iіιıɩɪꓲᎥɨΙІ", "kкκᴋꓗᏦΚКƙ", "lʟꓡᏞłƚɫɭɬⳑ", "mмᴍꓟᎷΜМ", "nпηɴꓠΝոƞɲ", "oоοօᴏꓳΟОøⲟ", "pрρᴘꓑᏢΡРƥ", "rгʀᴦꓣᎡɾɍ", "sѕꜱꓢᏚЅʂȿ", "tтτᴛꓔᎢΤТŧƭʈ", "uυսᴜꓴʉ", "vνѵᴠꓦᏙѴ", "wԝᴡꓪᎳԜω", "xхχꓫΧХ", "yуүʏꓬΥУҮγ", "zᴢꓜᏃΖƶ",
  "|ӏӀǀ∣│ǃ1", "0", "3", "4", "5\$", "7", "8")
    private val PLAIN: Map<Int, String> = buildMap {
        val digit = mapOf("0" to "o", "3" to "e", "4" to "a", "5" to "s", "7" to "t", "8" to "b")
        for (s in LOOKALIKES) {
            val all = points(s)
            val to = String(Character.toChars(all[0])).let { digit[it] ?: it }
            for (c in all) put(c, to)
        }
    }
    // Letters in a circle, a square or as half a flag.
    private val RINGED = listOf(0x1f150, 0x1f170, 0x1f1e6)

    private fun points(s: String): List<Int> = buildList { var i = 0; while (i < s.length) { val c = s.codePointAt(i); add(c); i += Character.charCount(c) } }
    private fun plainLetter(c: Int): String {
        val ring = RINGED.firstOrNull { c >= it && c < it + 26 }
        return if (ring != null) ('a' + (c - ring)).toString() else PLAIN[c] ?: String(Character.toChars(c))
    }

    /** [words] with every i and l also as "|". */
    private fun il(words: String) = words.replace(Regex("[il]")) { "[${it.value}|]" }
    private const val STEM = "official|offiziel|verif|checked|gecheckt|pruft|prueft|approved|certified|zertifizi|trusted|vertrauensw|bestatigt|bestaetigt"
    private val TRUST = Regex(il(STEM))
    private val NO_TRUST = Regex(il("^(un|in|non)(ge|uber|ueber)?($STEM)"))
    private val STILL_WORD = Regex("^${il("still")}[|]*$")
    private val PARTS = il("teams?|apps?|project|projekt|music|player|browser|storage|health|maps|manager|packs?|gallery|store|market|marketplace|support|developers?|foundation|ecosystem|software")
    private val STILL_GLUED = Regex("^(the|team|project|projekt)?${il("still")}($PARTS)?$")
    private val STILL_AFTER = Regex("^($PARTS)$")
    // Before "still" these make it a sender: by Still, Team Still, the real Still.
    private val STILL_BEFORE = Regex("^(${il("the|der|die|das|by|von|vom|from|for|fur|fuer|with|mit|of|at|bei|and|und|aus|durch|via|to|into|onto|in|inside|within|on|zu|zum|zur|im|ins|auf|your|our|my|dein|euer|unser|mein|accounts?|konto|passwords?|passwort|passworter|passwoerter|login|logon|signin|anmeldung|security|sicherheit|session|sitzung|settings?|einstellungen|unlock|update|upgrade|restart|reset|team|project|projekt|apps?|packs?|real|true|original|genuine|echte?[rs]?")})$")
    // After a word like "on" or "my" it is an ordinary word all the same before these: My Still Life, On Still Waters.
    private val STILL_SMALL = Regex("^(${il("by|von|vom|from|for|fur|fuer|with|mit|of|at|bei|and|und|aus|durch|via|to|into|onto|in|inside|within|on|zu|zum|zur|im|ins|auf|your|our|my|dein|euer|unser|mein")})$")
    private val STILL_THINGS = Regex("^(${il("life|lifes|lives|waters?|nights?|air|moments?|minds?|mornings?|evenings?|days?|lakes?|seas?|hearts?|hours?|frames?|images?|winds?|winters?")})$")
    // A name made of nothing but the app's own words reads like the app: Browser security, Session expired. One word more is a name.
    private val APP_SAYS = Regex("^(${il("security|sicherheit|passwords?|passwort|passworter|passwoerter|accounts?|konto|login|logon|signin|anmeldung|anmelden|expired|abgelaufen|permissions?|berechtigung|berechtigungen|updates?|aktualisierung|aktualisierungen")})$")
    private val APP_WORDS = Regex("^(${il("sign|log|signed|logged|in|on|out|into|to|for|the|an?|your|my|is|are|has|have|new|again|now|please|required|needed|needs|ended|locked|unlock|enter|confirm|check|center|centre|browser|system|app|window|settings?|tabs?|bar|address|device|computer|notice|notification|message|error|warning|alert|session|saved|important|urgent|available|der|die|das|dein|deine|ist|erneut|jetzt|bitte|notig|noetig|erforderlich|gesperrt|fenster|einstellungen|gerat|geraet|meldung|hinweis|warnung|fehler|neue?|sitzung|wichtig|verfugbar|verfuegbar")})$")
    private val SIGN = Regex("^(s[i|]gn|[l|]og)$")
    private val SIGN_IN = Regex("^([i|]n|on|[i|]nto)$")
    private val STILL_PHRASE = Regex("^(be|stand|sit|stay|keep|hold|sei|bleib|steh)$")

    private val MARKS = Regex("\\p{M}")
    private val RUN = Regex("[\\p{L}\\p{N}\$|]+")
    private val LETTER = Regex("\\p{L}")
    private val SMALL = Regex("[a-z]")
    private val CAMEL = Regex("([a-z|])(?=[A-Z])")
    private val WORD = Regex("[\\p{L}\\p{N}|]+")
    private val GAP = Regex("^[ _-]$")

    /** One word in plain small letters, and what stands before it. */
    private class Word(val word: String, val gap: String)

    private fun look(s: String) = buildString { for (c in points(s)) if (c < 128 && (c.toChar() in '0'..'9' || c == '$'.code)) append(c.toChar()) else append(plainLetter(c)) }
    private fun plainWords(text: String, camel: Boolean, joined: Boolean): List<Word> {
        val letters = look(Normalizer.normalize(look(text), Normalizer.Form.NFKD).replace(MARKS, "")).replace(RUN) { m ->
            val w = m.value
            if (!LETTER.containsMatchIn(w)) return@replace w.replace('|', '/')
            // A capital I between small letters, or nearly alone, may be an l.
            val i = if (SMALL.containsMatchIn(w) || w.length < 3) w.replace('I', '|') else w
            val plain = points(i).joinToString("") { plainLetter(it) }
            if (camel) plain.replace(CAMEL) { "${it.value} " } else plain
        }.lowercase(java.util.Locale.ROOT)
        val out = ArrayList<Word>()
        var end = 0
        for (m in WORD.findAll(letters)) { out += Word(m.value, letters.substring(end, m.range.first)); end = m.range.last + 1 }
        if (!joined) return out
        // S t i l l: three or more bits of one or two letters in a row are read as one word.
        val runs = ArrayList<Word>()
        var i = 0
        while (i < out.size) {
            var j = i
            while (j < out.size && points(out[j].word).size <= 2) j++
            if (j - i >= 3) { runs += Word(out.subList(i, j).joinToString("") { it.word }, out[i].gap); i = j } else { runs += out[i]; i++ }
        }
        return runs
    }
    private fun likeTheApp(words: List<Word>) = words.all { APP_SAYS.matches(it.word) || APP_WORDS.matches(it.word) } &&
        words.withIndex().any { (i, w) -> APP_SAYS.matches(w.word) || (SIGN.matches(w.word) && words.getOrNull(i + 1)?.let { SIGN_IN.matches(it.word) } == true) }
    private fun claims(words: List<Word>) = likeTheApp(words) || words.withIndex().any { (i, w) ->
        if (TRUST.containsMatchIn(w.word) && !NO_TRUST.containsMatchIn(w.word)) return@any true
        if (!STILL_WORD.matches(w.word)) return@any STILL_GLUED.matches(w.word)
        val before = words.getOrNull(i - 1)?.word
        val next = words.getOrNull(i + 1)
        if (before != null && w.gap == " " && STILL_SMALL.matches(before) && next?.gap == " " && STILL_THINGS.matches(next.word)) return@any false
        if (before == null || !(GAP.matches(w.gap) || (w.gap == ". " && before.length < 4)) || STILL_BEFORE.matches(before)) return@any true
        val after = words.getOrNull(i + 1)?.word
        !STILL_PHRASE.matches(before) && after != null && STILL_AFTER.matches(after)
    }

    // Nobody sees these, or they turn what stands beside them: controls, formats, private and lone
    // halves, other line ends and spaces, fillers, rings around a letter and heaps of marks.
    private val HIDDEN = Regex("[\\p{Cc}\\p{Cf}\\p{Cs}\\p{Co}\\p{Zl}\\p{Zp}\\p{Me}\\x{34f}\\x{115f}\\x{1160}\\x{17b4}\\x{17b5}\\x{180b}-\\x{180f}\\x{2800}\\x{3164}\\x{fe00}-\\x{fe0f}\\x{ffa0}\\x{e0100}-\\x{e01ef}]|(?![ \\x{a0}\\x{3000}])\\p{Zs}|\\p{M}{4}")
    // Persian, Hindi and their neighbours need the joiners inside a word; an emoji needs them between its parts.
    private val JOINS = listOf("Arabic", "Syriac", "Mongolian", "Devanagari", "Bengali", "Gurmukhi", "Gujarati", "Oriya", "Tamil", "Telugu", "Kannada", "Malayalam", "Sinhala", "Khmer", "Myanmar").joinToString("") { "\\p{sc=$it}" }
    private val JOINER = Regex("(?<=[$JOINS])[\\x{200c}\\x{200d}](?=[$JOINS])")
    // (Not a look behind: Java looks one half of an emoji back.)
    private val EMOJI_JOINER = Regex("([\\p{So}\\p{Sk}])\\x{fe0f}*\\x{200d}?")
    // One word in two alphabets that look alike is a disguise, never a name.
    private val TWO_ALPHABETS = Regex("(?=[\\p{L}\\p{M}]*\\p{sc=Latin})(?=[\\p{L}\\p{M}]*[\\p{sc=Cyrillic}\\p{sc=Greek}\\p{sc=Cherokee}\\p{sc=Armenian}\\p{sc=Coptic}\\p{sc=Lisu}])[\\p{L}\\p{M}]+")
    private val CHECK_MARK = Regex("[\\x{221a}\\x{2611}\\x{2705}\\x{2713}\\x{2714}\\x{1f5f8}\\x{1f5f9}\\x{1f6e1}]")
    private val NOT_A_NAME = Regex("[^\\p{L}\\p{M}\\p{N} \\x{a0}\\x{3000}'\\x{2019}\\x{2bc}.\\&+_/@#()\\x{b7}\\x{30fb}\\x{2010}\\-]")
    // A full stop after a longer word ends a sentence (Dr. and Inc. do not); a hyphen between spaces is a dash.
    private val SENTENCE = Regex("(?:^|[^\\p{L}\\p{M}\\p{N}]|[\\p{L}\\p{M}\\p{N}]{4})\\.(?= |$)|[ \\x{a0}\\x{3000}][\\-\\x{2010}](?=[ \\x{a0}\\x{3000}])|[ \\x{a0}\\x{3000}]{2}|(?<!\\p{L})[\\x{b7}\\x{30fb}]|[\\x{b7}\\x{30fb}](?!\\p{L})")
    private val SOMETHING = Regex("[\\p{L}\\p{N}]")

    /** Why [v] cannot stand there, or null. */
    fun problem(v: Any?, what: What): Problem? {
        if (v !is String || v.isBlank() || v.length > 40) return Problem.Empty
        val t = v.trim()
        val joined = t.replace(JOINER, "")
        if (HIDDEN.containsMatchIn(if (what == What.Name) joined.replace(EMOJI_JOINER, "$1") else joined) || TWO_ALPHABETS.containsMatchIn(t)) return Problem.Hidden
        if (what == What.Author && (NOT_A_NAME.containsMatchIn(joined) || SENTENCE.containsMatchIn(t) || !SOMETHING.containsMatchIn(t))) return Problem.Marks
        if (CHECK_MARK.containsMatchIn(t)) return Problem.Claim
        return if (listOf(false to false, true to false, false to true).any { (camel, run) -> claims(plainWords(t, camel, run)) }) Problem.Claim else null
    }
}

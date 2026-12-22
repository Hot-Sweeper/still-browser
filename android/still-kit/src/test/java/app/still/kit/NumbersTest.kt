// Amounts as each language writes them (ui/packs/fixtures/numbers.json), as ui/packs/test/numbers.test.mjs reads them.
package app.still.kit

import app.still.kit.packs.Json
import app.still.kit.packs.obj
import org.junit.Assert.assertEquals
import org.junit.Test
import java.io.File
import java.util.Locale

class NumbersTest {
    @Test fun amountsAreGroupedAndNamesAreNot() {
        for (c in (Json.parse(File(System.getProperty("still.fixtures"), "numbers.json").readText()).obj()["cases"] as List<*>).map { it.obj() })
            for ((lang, locale) in listOf("en" to Locale.US, "de" to Locale.GERMANY))
                assertEquals("${c["v"]} $lang", c[lang], numberText(c["v"] as Number, locale, group = c["group"] != false))
        assertEquals("a slider's own number", "1,25", numberText(1.25f, Locale.GERMANY))
    }
}

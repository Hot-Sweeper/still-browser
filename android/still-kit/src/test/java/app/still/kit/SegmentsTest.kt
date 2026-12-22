// How words share a segmented track, the rule of still-ui.js segments (ui/sync/test/segments.test.mjs):
// equal parts, else as wide as the words, else chips.
package app.still.kit

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SegmentsTest {
    private fun SegmentParts.widths(n: Int) = (0 until n).map { width(it) }

    @Test fun equalWhileEveryWordFits() {
        assertEquals(listOf(100f, 100f, 100f), segmentParts(listOf(40f, 100f, 60f), 300f)!!.widths(3))
    }

    @Test fun aLongWordGetsTheRoomItNeeds() {
        val need = listOf(40f, 60f, 70f, 130f)
        val parts = segmentParts(need, 340f)!!
        assertEquals(listOf(50f, 70f, 80f, 140f), parts.widths(4))
        for (i in need.indices) assertTrue("word $i is whole", parts.width(i) >= need[i])
        assertNotNull("to the last px", segmentParts(need, 300f))
        assertNull("too wide side by side: chips", segmentParts(need, 299f))
    }

    @Test fun thePillFollowsTheFingerThroughUnequalParts() {
        val parts = segmentParts(listOf(40f, 60f, 70f, 130f), 300f)!!
        assertEquals(listOf(0f, 40f, 100f, 170f), (0..3).map { parts.leftAt(it.toFloat()) })
        assertEquals(20f, parts.leftAt(0.5f), 0f)
        assertEquals(50f, parts.widthAt(0.5f), 0f)
        assertEquals(130f, parts.widthAt(3f), 0f)
        var p = -0.6f
        while (p < 3.6f) { assertEquals("at $p", p, parts.at(parts.leftAt(p)), 1e-4f); p += 0.05f }
        assertEquals(listOf(0, 0, 1, 2, 3, 3), listOf(-5f, 39f, 40f, 169f, 170f, 999f).map { parts.under(it) })
    }
}

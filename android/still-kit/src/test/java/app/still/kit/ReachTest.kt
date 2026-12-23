// The plain rules behind sounds, reordering and gestures.
package app.still.kit

import android.app.NotificationManager
import android.media.AudioManager
import androidx.compose.ui.unit.dp
import app.still.kit.packs.Look
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.abs

class ReachTest {
    @Test fun sixMomentsFromTheTaps() {
        assertEquals((Look.SOUND_MOMENTS - "toast").toSet(), Tap.entries.mapNotNull { Moments.of(it) }.toSet())
        assertEquals(null, Moments.of(Tap.Press))
    }

    @Test fun oneSoundAtOnceTheOneThatSaysMore() {
        assertTrue(Moments.heard("tick", 1000, null, 0))
        assertFalse(Moments.heard("toast", 1010, "confirm", 1000))
        assertTrue(Moments.heard("error", 1010, "toast", 1000))
        assertTrue(Moments.heard("tick", 1060, "error", 1000))
    }

    @Test fun quietWheneverAnythingElseMatters() {
        val all = NotificationManager.INTERRUPTION_FILTER_ALL
        val on = AudioManager.RINGER_MODE_NORMAL
        assertFalse(Moments.quiet(false, on, all, false, true))
        assertTrue("media", Moments.quiet(true, on, all, false, true))
        assertTrue("vibrate", Moments.quiet(false, AudioManager.RINGER_MODE_VIBRATE, all, false, true))
        assertTrue("do not disturb", Moments.quiet(false, on, NotificationManager.INTERRUPTION_FILTER_PRIORITY, false, true))
        assertTrue("a call", Moments.quiet(false, on, all, true, true))
        assertTrue("behind another app", Moments.quiet(false, on, all, false, false))
    }

    @Test fun aLiftedRowGoesWhereItsLeadingEdgeIs() {
        val h = listOf(40f, 60f, 40f)
        assertEquals(0, reorderTarget(h, 0f, 0, 0f))
        assertEquals(1, reorderTarget(h, 0f, 0, 60f))
        assertEquals(2, reorderTarget(h, 0f, 0, 400f))
        assertEquals(0, reorderTarget(h, 0f, 2, -400f))
        // An open, tall card gets above a short one, and a short one past a tall one.
        val cards = listOf(80f, 400f)
        assertEquals(1, reorderTarget(cards, 12f, 1, -40f))
        assertEquals(0, reorderTarget(cards, 12f, 1, -60f))
        assertEquals(0, reorderTarget(cards, 12f, 0, 190f))
        assertEquals(1, reorderTarget(cards, 12f, 0, 220f))
        assertEquals(100f, reorderTravel(h, 0f, 0, 2), 0f)
        assertEquals(-100f, reorderTravel(h, 0f, 2, 0), 0f)
        assertEquals(0f, reorderTravel(h, 8f, 1, 1), 0f)
    }

    @Test fun swipesNameTheirSideArmAndNeverRunAway() {
        assertEquals("swipeLeft", swipeSide(Axis.Sideways, -30f, 4f))
        assertEquals("swipeUp", swipeSide(Axis.Upright, 3f, -30f))
        val s = StillTokens.shape
        assertEquals(s.rowSwipeArm * 1.5f * 2f, swipeArm(Axis.Sideways, 2000f, s, 2f), 0.01f)
        assertEquals(100f * s.swipeCommitFraction, swipeArm(Axis.Upright, 100f, s, 2f), 0.01f)
        assertTrue(abs(stretch(-1e6f, 400f)) <= 30f)
        assertEquals(100f, rubber(100f, 108f), 0f)
        assertEquals(-118f, rubber(-148f, 108f), 0.01f)
    }

    @Test fun cornersAndTimesAreStillsOwnWithoutAPack() {
        val t = theme("oled", true)
        assertEquals(10.dp, t.corner(10.dp))
        assertEquals(300, t.motion.glide(300))
        assertEquals(140, t.motion.fold(140))
        val slow = t.copy(look = t.look.copy(motion = t.motion.copy(segmentSlideMs = t.motion.segmentSlideMs * 2), shape = t.shape.copy(radius = 0f)))
        assertEquals(600, slow.motion.glide(300))
        assertEquals(0.dp, slow.corner(10.dp))
    }
}

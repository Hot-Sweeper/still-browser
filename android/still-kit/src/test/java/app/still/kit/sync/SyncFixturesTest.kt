// The shared sync fixtures (ui/sync/fixtures), as ui/sync/test/sync.test.mjs runs them:
// the Kotlin merge core must give what the JavaScript one gives, case by case.
package app.still.kit.sync

import app.still.kit.packs.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.io.File

private object SyncFx {
    /** Beside the kit in the ecosystem; in an app's copy, wherever kit/sync.mjs puts them. */
    val dir: File? = listOfNotNull(System.getProperty("still.syncFixtures"), "../ui/sync/fixtures", "src/test/sync-fixtures")
        .map(::File).firstOrNull { File(it, "packs.json").isFile }

    @Suppress("UNCHECKED_CAST")
    fun load(name: String): Map<String, Any?> {
        assumeTrue("the sync fixtures are not beside this copy of the kit", dir != null)
        return Json.parse(File(dir, name).readText()) as Map<String, Any?>
    }
}

@Suppress("UNCHECKED_CAST")
private fun Any?.m() = this as Map<String, Any?>
@Suppress("UNCHECKED_CAST")
private fun Any?.l() = this as List<Any?>
private fun Any?.long() = (this as Number).toLong()
private fun clockOf(v: Any?) = Clock(v.m()["l"].long(), v.m()["c"].long().toInt())
private fun cases(f: Map<String, Any?>, k: String) = f.getValue(k).l().map { it.m() }
private fun strings(v: Any?) = (v as? List<*>)?.map { it as String } ?: emptyList()

private fun merged(r: StillSync.Merged) = linkedMapOf("fields" to wireOf(r.fields), "changed" to r.changed, "refused" to r.refused)
private fun applied(r: StillSync.Applied) = linkedMapOf("state" to r.state, "pending" to r.pending, "need" to r.need, "removed" to r.removed, "held" to r.held, "locked" to r.locked)
private fun same(expect: Any?, actual: Any?, name: Any?) = assertEquals(name.toString(), canonical(expect), canonical(actual))

class SyncFixturesTest {
    @Test fun clock() {
        val f = SyncFx.load("clock.json")
        for (c in cases(f, "tick")) assertEquals(c["name"].toString(), clockOf(c["expect"]), Hlc.tick(clockOf(c["clock"]), c["wall"].long()))
        for (c in cases(f, "receive")) assertEquals(c["name"].toString(), clockOf(c["expect"]), Hlc.receive(clockOf(c["clock"]), c["stamp"] as String, c["wall"].long()))
        for (c in cases(f, "format")) {
            val s = Stamp.format(c["l"].long(), c["c"].long().toInt(), c["device"] as String)
            assertEquals(c["expect"], s)
            assertEquals(Stamp(c["l"].long(), c["c"].long().toInt(), c["device"] as String), Stamp.parse(s))
        }
        for (o in f.getValue("order").l()) {
            val (a, b, sign) = o.l()
            assertEquals("$a $b", (sign as Number).toInt(), Integer.signum((a as String).compareTo(b as String)))
        }
    }

    @Test fun merge() {
        val f = SyncFx.load("merge.json")
        for (c in cases(f, "merge")) {
            val notAfter = (c["notAfter"] as? Number)?.toLong() ?: Long.MAX_VALUE
            val local = Field.fieldsFrom(c["local"])
            same(c["expect"], merged(StillSync.mergeFields(local, c["remote"].m(), notAfter)), c["name"])
            if (c["notAfter"] == null) {
                // The same in any order, and twice.
                val ab = StillSync.mergeFields(local, c["remote"].m()).fields
                val ba = StillSync.mergeFields(Field.fieldsFrom(c["remote"]), c["local"].m()).fields
                same(wireOf(ab), wireOf(ba), "${c["name"]}: commutative")
                assertTrue("${c["name"]}: idempotent", StillSync.mergeFields(ab, c["remote"].m()).changed.isEmpty())
            }
        }
        for (c in cases(f, "prune")) same(c["expect"], wireOf(StillSync.prune(Field.fieldsFrom(c["fields"]), c["now"].long())), c["name"])
        for (c in cases(f, "rejoin")) same(c["expect"], wireOf(StillSync.rejoin(Field.fieldsFrom(c["fields"]), c["lastSynced"].long())), c["name"])
    }

    @Test fun places() {
        val f = SyncFx.load("places.json")
        for (c in cases(f, "assign")) {
            val got = StillSync.assignPlaces(strings(c["order"]), c["existing"].m())
            same(c["expect"], got, c["name"])
            assertEquals("${c["name"]}: the places give the order back", strings(c["order"]), StillSync.orderFromPlaces(got))
        }
        for (c in cases(f, "order")) {
            val places = c["places"].m().mapValues { (it.value as Number).toDouble() }
            assertEquals(c["name"].toString(), strings(c["expect"]), StillSync.orderFromPlaces(places))
        }
    }

    @Test fun packsState() {
        val f = SyncFx.load("packs.json")
        for (c in cases(f, "diff")) {
            val got = StillSync.diffPacksState(Field.fieldsFrom(c["fields"]), c["state"].m(), c["at"] as String, strings(c["pending"]), c["join"] == true, strings(c["held"]), strings(c["locked"]), strings(c["local"]))
            same(c["expect"], wireOf(got), c["name"])
        }
        for (c in cases(f, "apply")) {
            val r = StillSync.applyPacksState(
                Field.fieldsFrom(c["fields"]), c["state"].m(), strings(c["files"]), c["whole"] == true, c["now"].long(), strings(c["confirm"]),
                c["checked"] as? Map<*, *>, (c["approved"] as? Map<*, *>) ?: emptyMap<String, Any?>(), strings(c["local"]),
            )
            same(c["expect"], applied(r), c["name"])
        }
        for (c in cases(f, "converge")) {
            fun side(d: Map<String, Any?>): Map<String, Field> {
                val fields = Field.fieldsFrom(d["fields"])
                return StillSync.mergeFields(fields, wireOf(StillSync.diffPacksState(fields, d["state"].m(), d["at"] as String))).fields
            }
            val a = c["a"].m(); val b = c["b"].m()
            val fa = side(a); val fb = side(b)
            val files = strings(c["files"])
            same(c["expect"], StillSync.applyPacksState(StillSync.mergeFields(fa, wireOf(fb)).fields, a["state"].m(), files).state, "${c["name"]}: on a")
            same(c["expect"], StillSync.applyPacksState(StillSync.mergeFields(fb, wireOf(fa)).fields, b["state"].m(), files).state, "${c["name"]}: on b")
        }
    }
}

class SyncSchemaTest {
    @Test fun schema() {
        val f = SyncFx.load("schema.json")
        for (c in cases(f, "fields")) {
            val name = "${c["type"]}|${c["key"]} ${c["path"]} ${Json.stringify(c["field"])}"
            assertEquals(name, c["ok"], fieldOk(c["type"] as String, c["key"] as String, c["path"] as String, Field.from(c["field"])))
        }
        for (c in cases(f, "settings")) {
            same(c["expect"], StillSync.syncedSettings(c["contract"].m(), c["values"].m()), c["name"])
            assertEquals(c["name"].toString(), strings(c["local"]), StillSync.localSettings(c["contract"].m()))
        }
    }

    @Test fun prototypeNamesStayOut() {
        val at = Stamp.format(1766300000000L, 0, "aaaaaaaaaaaaaaaa")
        val store = SyncStore()
        val r = store.merge(PACKS_STATE, "", mapOf(
            "list/shared/__proto__/asked" to mapOf("v" to true, "at" to at), "__proto__" to mapOf("v" to mapOf("polluted" to true), "at" to at),
            "list/shared/ink/on" to mapOf("v" to true, "at" to at), "list/shared/ink/part/modules" to mapOf("v" to true, "at" to at),
        ))
        assertEquals(listOf("list/shared/ink/on"), r.changed)
        assertEquals(listOf("__proto__", "list/shared/__proto__/asked", "list/shared/ink/part/modules"), r.refused)
        assertEquals(listOf("x"), store.merge("tabs", "", mapOf("x" to mapOf("v" to 1.0, "at" to at))).refused)
        // The default notAfter is this device's clock plus ten minutes, never forever.
        val far = Stamp.format(System.currentTimeMillis() + 60 * 60 * 1000L, 0, "aaaaaaaaaaaaaaaa")
        assertEquals(listOf("x"), StillSync.mergeFields(emptyMap(), mapOf("x" to mapOf("v" to 1.0, "at" to far))).refused)
    }
}

class SyncCoreTest {
    private val a = "aaaaaaaaaaaaaaaa"
    private val t = 1766300000000L

    @Test fun clockNeverGoesBack() {
        var wall = t
        val clock = SyncClock(a, { wall })
        val seen = arrayListOf(clock.stamp())
        wall -= 5000 // the phone's clock was set back
        seen += clock.stamp()
        clock.receive(Stamp.format(t + 9000, 3, "bbbbbbbbbbbbbbbb"))
        seen += clock.stamp()
        for (i in 1 until seen.size) assertTrue("${seen[i]} after ${seen[i - 1]}", seen[i] > seen[i - 1])
    }

    @Test fun storeSeqChangesSincePrune() {
        val store = SyncStore()
        fun at(dt: Long) = Stamp.format(t + dt, 0, a)
        store.merge(PACKS_STATE, "", mapOf("pack/ink" to mapOf("v" to mapOf("file" to "a".repeat(64)), "at" to at(0))))
        store.merge("settings", "still-music", mapOf("crossfade" to mapOf("v" to 4.0, "at" to at(1), "sig" to "kept")))
        assertEquals(2L, store.seq)
        same(listOf(mapOf("type" to "settings", "key" to "still-music", "fields" to mapOf("crossfade" to mapOf("v" to 4.0, "at" to at(1), "sig" to "kept")))), store.changesSince(1), "changes since 1, the signature travels")
        assertEquals(listOf("pack/ink"), store.merge(PACKS_STATE, "", mapOf("pack/ink" to mapOf("gone" to true, "at" to at(2)))).changed)
        assertEquals(3L, store.records.getValue("packs-state|").fields.getValue("pack/ink").seq)
        store.prune(t + 31 * DAY_MS)
        assertEquals(null, store.records.getValue("packs-state|").fields["pack/ink"])
    }

    @Test fun flatValues() {
        val at = Stamp.format(t, 0, a)
        val fields = StillSync.mergeFields(emptyMap(), wireOf(StillSync.diffValues(emptyMap(), StillSync.flatValues(mapOf("cover-light" to true, "a/b" to 2.0)), at))).fields
        assertEquals(listOf("a%2Fb", "cover-light"), fields.keys.sorted())
        same(mapOf("a/b" to 2.0, "cover-light" to true), StillSync.objectOf(fields), "objectOf")
        assertEquals(listOf("list", "shared", "a/b%", "on"), splitKey(key("list", "shared", "a/b%", "on")))
    }
}

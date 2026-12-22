// The shared sync fixtures (ui/sync/fixtures), as ui/sync/test/sync.test.mjs runs them:
// the Kotlin merge core must give what the JavaScript one gives, case by case.
package app.still.kit.sync

import app.still.kit.packs.Json
import app.still.kit.packs.Own
import app.still.kit.packs.Undefined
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
private fun applied(r: StillSync.Applied) = linkedMapOf("state" to r.state, "pending" to r.pending, "need" to r.need, "removed" to r.removed, "held" to r.held, "locked" to r.locked, "base" to r.base.json())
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
            val local = Field.fieldsFrom(c["local"])
            same(c["expect"], merged(StillSync.mergeFields(local, c["remote"].m())), c["name"])
            // The same in any order, and twice.
            val ab = StillSync.mergeFields(local, c["remote"].m()).fields
            val ba = StillSync.mergeFields(Field.fieldsFrom(c["remote"]), c["local"].m()).fields
            same(wireOf(ab), wireOf(ba), "${c["name"]}: commutative")
            assertTrue("${c["name"]}: idempotent", StillSync.mergeFields(ab, c["remote"].m()).changed.isEmpty())
        }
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
            val got = StillSync.diffPacksState(Field.fieldsFrom(c["fields"]), c["state"].m(), StillSync.PacksBase.from(c["base"]), c["at"] as String, c["join"] == true)
            same(c["expect"], mapOf("changes" to wireOf(got.changes), "base" to got.base.json()), c["name"])
        }
        for (c in cases(f, "apply")) {
            val r = StillSync.applyPacksState(
                Field.fieldsFrom(c["fields"]), c["state"].m(), (c["lists"] as? List<*>)?.let { strings(it) }, strings(c["files"]), c["now"].long(), strings(c["confirm"]),
                c["checked"] as? Map<*, *>, (c["approved"] as? Map<*, *>) ?: emptyMap<String, Any?>(), strings(c["held"]),
            )
            same(c["expect"], applied(r), c["name"])
        }
        for (c in cases(f, "converge")) {
            fun side(d: Map<String, Any?>): Map<String, Field> {
                val fields = Field.fieldsFrom(d["fields"])
                return StillSync.mergeFields(fields, wireOf(StillSync.diffPacksState(fields, d["state"].m(), StillSync.PacksBase.from(d["base"]), d["at"] as String).changes)).fields
            }
            val a = c["a"].m(); val b = c["b"].m()
            val fa = side(a); val fb = side(b)
            val files = strings(c["files"])
            same(c["expect"], StillSync.applyPacksState(StillSync.mergeFields(fa, wireOf(fb)).fields, a["state"].m(), files = files).state, "${c["name"]}: on a")
            same(c["expect"], StillSync.applyPacksState(StillSync.mergeFields(fb, wireOf(fa)).fields, b["state"].m(), files = files).state, "${c["name"]}: on b")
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
    }

    /** A person's own choices, out and in, as ui/sync/test/sync.test.mjs runs them. (mergeOwn is the computer's: a phone's app writes on sync's own thread.) */
    @Test fun ownChoices() {
        val f = SyncFx.load("own.json")
        same(f["declared"], Own.declared(f["contract"].m()), "declared")
        same(f["declared"], Own.declared(f["declared"].m()), "said again, it is the same")
        val at = f["at"] as String
        for (contract in listOf(f["contract"].m(), f["declared"].m())) {
            val own = Own.of(contract)!!
            assertEquals(strings(f["paths"]), own.paths)
            for (c in cases(f, "check")) same(c["expect"], own.check(c["path"] as String, c["value"]).let { if (it === Undefined) null else it }, "${c["path"]} ${Json.stringify(c["value"])}")
            for (c in cases(f, "diff")) {
                val d = StillSync.diffOwn(Field.fieldsFrom(c["fields"]), c["user"].m(), c["base"] as? Map<*, *>, at, own, c["join"] == true)
                same(c["expect"], mapOf("changes" to wireOf(d.changes), "base" to d.base), c["name"])
            }
            for (c in cases(f, "apply")) {
                val r = StillSync.applyOwn(Field.fieldsFrom(c["fields"]), c["user"].m(), own, c["base"] as? Map<*, *>)
                same(c["expect"], mapOf("user" to r.user, "base" to r.base), c["name"])
                assertEquals("${c["name"]}: and nothing of it reads as a change here", 0, StillSync.diffOwn(Field.fieldsFrom(c["fields"]), r.user, r.base, at, own).changes.size)
            }
        }
        assertEquals("more keys the app keeps here", false, "setting/crossfade" in Own.of(f["contract"].m(), listOf("crossfade"))!!.paths)
        assertEquals(null, Own.of(null))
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
    }

    /** What a device says is checked before it is read: too deep, half a letter, a removal that is not exactly true. */
    @Test fun whatNoDeviceMaySay() {
        fun deep(n: Int): String = "[".repeat(n) + "]".repeat(n)
        val at = Stamp.format(1766300000000L, 0, "aaaaaaaaaaaaaaaa")
        fun ok(v: Any?) = fieldOk("profile", "still-music/evening", "x", Field(v, at))
        assertTrue(ok(Json.parse(deep(VALUE_DEPTH))))
        assertEquals(false, ok(Json.parse(deep(VALUE_DEPTH + 1))))
        for (n in listOf(100, 2000, 200_000)) try { Json.parse(deep(n)); error("read $n deep") } catch (_: app.still.kit.packs.JsonError) {}
        var made: Any? = 1.0
        repeat(20_000) { made = listOf(made) }
        assertEquals("one that never was text", false, ok(made))
        for (half in listOf("\ud800", "x\udc00", "\ud800x", "\udc00\ud800")) { assertEquals(false, ok(half)); assertEquals(false, ok(mapOf(half to 1.0))); assertEquals(false, fieldOk("profile", "still-music/evening", "x$half", Field(1.0, at))) }
        assertTrue(ok("\ud83c\udfb5"))
        assertEquals(null, Field.from(mapOf("gone" to 1.0, "at" to at)))
        assertEquals(null, Field.from(mapOf("gone" to false, "v" to 1.0, "at" to at)))
        assertEquals(true, Field.from(mapOf("gone" to true, "at" to at))?.gone)
    }

    /** Who counts and what is kept, as ui/sync/test/sync.test.mjs runs it. */
    @Test fun trust() {
        val f = SyncFx.load("trust.json")
        val me = f["me"].m().let { SyncMe(it["id"] as String, PublicKeys(it["x"] as String, it["s"] as String)) }
        val check = object : SyncCheck {
            override fun signed(publicKey: String, message: String, sig: String) = sig == "ok:$publicKey"
            override fun idOf(x: String, s: String) = s.take(16)
        }
        val sign = { _: String -> "ok:" + me.keys.s }
        val u = f["uses"].m()
        val uses = usesOf(u["contracts"].m().mapValues { Own.of(it.value.m())!! }, strings(u["lists"]), u["packs"].m().mapValues { strings(it.value) }, strings(u["unread"]))
        for (c in cases(f, "usesOf")) assertEquals("uses: ${Json.stringify(c)}", c["ok"], uses(c["type"] as String, c["key"] as String, c["path"] as String, Field(c["field"].m()["v"], "")))
        val now = f["now"].long()
        fun store(raw: Any?) = SyncStore(raw.m()["seq"].long()).also { s ->
            for ((id, r) in raw.m()["records"].m()) s.records[id] = SyncRecord(r.m()["type"] as String, r.m()["key"] as String,
                r.m()["fields"].m().mapValuesTo(LinkedHashMap()) { (_, x) -> Field.from(x)!!.copy(seq = x.m()["seq"].long()) })
        }
        fun said(s: SyncStore) = mapOf("seq" to s.seq, "records" to s.records.mapValues { (_, r) ->
            mapOf("type" to r.type, "key" to r.key, "fields" to r.fields.mapValues { (_, x) -> x.wire() + ("seq" to x.seq) })
        })
        for (c in cases(f, "take")) {
            val s = store(c["store"])
            val l = c["limits"] as? Map<*, *>
            val d = SyncStore.Limits()
            val limits = if (l == null) d else SyncStore.Limits((l["fields"] as? Number)?.toInt() ?: d.fields, (l["bytes"] as? Number)?.toLong() ?: d.bytes, (l["allFields"] as? Number)?.toInt() ?: d.allFields, (l["allBytes"] as? Number)?.toLong() ?: d.allBytes)
            val got = s.take(me, c["records"].l(), now, check, uses, limits)
            same(c["expect"], mapOf("got" to mapOf("changed" to got.changed, "refused" to got.refused, "waiting" to got.waiting, "newest" to got.newest), "store" to said(s)), c["name"])
        }
        for (c in cases(f, "settle")) {
            val s = store(c["store"])
            val dropped = s.settle(me, uses, sign)
            same(c["expect"], mapOf("dropped" to dropped, "store" to said(s)), c["name"])
        }
        for (c in cases(f, "heal")) {
            val s = store(c["store"])
            val clock = SyncClock(me.id, { now }, clockOf(c["clock"]))
            val healed = s.heal(me, clock, now, sign)
            same(c["expect"], mapOf("healed" to healed, "clock" to mapOf("l" to clock.state.l, "c" to clock.state.c), "store" to said(s)), c["name"])
        }
    }

    /** A number in a signed message reads as JavaScript writes it, for every double. */
    @Test fun numbers() {
        val f = SyncFx.load("numbers.json")
        fun double(hex: String) = Double.fromBits(java.lang.Long.parseUnsignedLong(hex, 16))
        for (c in f["cases"].l()) assertEquals(c.l()[0].toString(), c.l()[1], canonical(double(c.l()[0] as String)))
        val r = f["random"].m()
        var s = r["seed"].long()
        fun next(): Long { s = (s * 1664525 + 1013904223) and 0xffffffffL; return s }
        val all = java.security.MessageDigest.getInstance("SHA-256")
        var n = 0
        while (n < r["count"].long()) {
            val hi = next(); val lo = next()
            val d = if (n % 2 == 0) (lo % 1_000_000_000).toDouble() / Math.pow(10.0, (hi % 13).toDouble()) else Double.fromBits((hi shl 32) or lo)
            if (!d.isFinite()) continue
            all.update((canonical(d) + "\n").toByteArray())
            n++
        }
        assertEquals(r["sha256"], all.digest().joinToString("") { "%02x".format(it) })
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

    @Test fun storeSeqAndChangesSince() {
        val store = SyncStore()
        fun at(dt: Long) = Stamp.format(t + dt, 0, a)
        store.merge(PACKS_STATE, "", mapOf("pack/ink" to mapOf("v" to mapOf("file" to "a".repeat(64)), "at" to at(0))))
        store.merge("settings", "still-music", mapOf("crossfade" to mapOf("v" to 4.0, "at" to at(1), "sig" to "kept")))
        assertEquals(2L, store.seq)
        same(listOf(mapOf("type" to "settings", "key" to "still-music", "fields" to mapOf("crossfade" to mapOf("v" to 4.0, "at" to at(1), "sig" to "kept")))), store.changesSince(1), "changes since 1, the signature travels")
        assertEquals(listOf("pack/ink"), store.merge(PACKS_STATE, "", mapOf("pack/ink" to mapOf("gone" to true, "at" to at(2)))).changed)
        assertEquals(3L, store.records.getValue("packs-state|").fields.getValue("pack/ink").seq)
        // This phone's own change is never refused, whatever its clock says.
        assertEquals(listOf("crossfade"), store.merge("settings", "still-music", mapOf("crossfade" to mapOf("v" to 5.0, "at" to Stamp.format(System.currentTimeMillis() + 900 * 24 * 3600_000L, 0, a)))).changed)
    }

    /** A cursor names the count it is from: one of another start, or past this one, is no count here. */
    @Test fun cursors() {
        val store = SyncStore(5, id = "0123456789abcdef")
        assertEquals("0123456789abcdef-5", store.cursor())
        for ((c, n) in listOf("" to 0L, "0123456789abcdef-3" to 3L, "0123456789abcdef-6" to 0L, "0123456789abcdee-3" to 0L, "nonsense" to 0L)) assertEquals(c, n, store.seqOf(c))
        for (c in listOf(3.0, null, "0123456789abcdef-", "0123456789ABCDEF-3", "0123456789abcdef-3x", "0123456789abcdef--3")) assertEquals("$c", false, Cursor.ok(c))
        val a = "0123456789abcdef"; val b = "fedcba9876543210"
        for ((x, y, ok) in listOf(Triple("$a-3", "$a-3", true), Triple("$a-3", "$a-4", false), Triple("$b-9", "$a-4", false), Triple("", "$a-0", true), Triple("", "", true), Triple("", "$a-1", false)))
            assertEquals("$x reaches $y", ok, Cursor.reaches(x, y))
    }

    @Test fun flatValues() {
        val at = Stamp.format(t, 0, a)
        val fields = StillSync.mergeFields(emptyMap(), wireOf(StillSync.diffValues(emptyMap(), StillSync.flatValues(mapOf("cover-light" to true, "a/b" to 2.0)), emptyMap(), at))).fields
        assertEquals(listOf("a%2Fb", "cover-light"), fields.keys.sorted())
        same(mapOf("a/b" to 2.0, "cover-light" to true), StillSync.objectOf(fields), "objectOf")
        assertEquals(listOf("list", "shared", "a/b%", "on"), splitKey(key("list", "shared", "a/b%", "on")))
    }
}

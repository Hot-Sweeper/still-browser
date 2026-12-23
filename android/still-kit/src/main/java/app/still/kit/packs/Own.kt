// What of a person's own choices ({ settings, layout, arrange, gestures }) goes to their other
// devices: only what the app's contract offers, and only values it takes. Never what the
// contract marks `local: true` (volume, window size), and never what is about safety
// (Look.isNever): each device keeps those. Sync (sync/StillSync.kt, diffOwn and
// applyOwn) asks this before a value goes out and again before one comes in. The twin of
// declaredContract and ownOf in ui/still-packs.js, run against ui/sync/fixtures/own.json.
package app.still.kit.packs

/**
 * What takes part, from a contract. A path is setting/<key>, layout/<form>,
 * arrange/<form>/<option> or gesture/<trigger>.
 */
class Own private constructor(private val at: Map<String, List<Place>>) {
    private class Place(val spec: Spec?, val layouts: List<LayoutSpec> = emptyList())

    val paths: List<String> = at.keys.sorted()

    /** The value as this app takes it, or [Undefined] when it does not. */
    fun check(path: String, v: Any?): Any? {
        for (p in at[path].orEmpty()) {
            if (p.spec != null) { taken(p.spec, v).let { if (it !== Undefined) return it }; continue }
            val m = v as? Map<*, *> ?: continue
            val l = p.layouts.firstOrNull { it.name == m["layout"] } ?: continue
            val out = linkedMapOf<String, Any?>("layout" to l.name)
            (m["options"] as? Map<*, *>)?.let { given ->
                val options = LinkedHashMap<String, Any?>()
                for ((k, raw) in given) l.options[k.toString()]?.let { spec -> taken(spec, raw).let { if (it !== Undefined) options[k.toString()] = it } }
                out["options"] = options
            }
            return out
        }
        return Undefined
    }

    // A list goes as the person's app keeps it: what a newer app knows and this one does not is no reason to drop it.
    private fun taken(spec: Spec, v: Any?): Any? = (fits(spec, v) as? Fit.Ok)?.let { if (spec.type == "list") v else it.value } ?: Undefined

    companion object {
        private val FORMS = listOf("desktop", "phone")

        private fun list(v: Any?) = (v as? List<*>).orEmpty().filterIsInstance<Map<*, *>>().filter { it["local"] != true }
        private fun value(v: Any?) = if (v is Map<*, *>) v["value"] else v
        private fun bare(o: Map<*, *>): Map<String, Any?> = linkedMapOf<String, Any?>("key" to o["key"].toString(), "type" to o["type"]).also { b ->
            for (k in listOf("min", "max")) if (isNum(o[k])) b[k] = o[k]
            for (k in listOf("choices", "members")) (o[k] as? List<*>)?.let { b[k] = it.map(::value) }
            (o["required"] as? List<*>)?.let { b["required"] = it }
            if (o["type"] == "list") (o["default"] as? List<*>)?.let { b["default"] = it }
        }

        /** An app's contract with only that in it: no words, nothing that stays on the device. */
        fun declared(contract: Map<*, *>?): Map<String, Any?> {
            val c = contract ?: emptyMap<String, Any?>()
            // A key the contract names twice (an option of two layouts) is local when one of them is.
            fun here(v: Any?) = (v as? List<*>).orEmpty().filterIsInstance<Map<*, *>>().filter { it["local"] == true }.map { it["key"].toString() }.toSet()
            val mine = here(c["settings"])
            val placed = here((c["layouts"] as? List<*>).orEmpty().filterIsInstance<Map<*, *>>().flatMap { (it["options"] as? List<*>).orEmpty() })
            fun MutableMap<String, Any?>.forms(o: Map<*, *>) { (o["forms"] as? List<*>)?.let { this["forms"] = it } }
            return LinkedHashMap<String, Any?>().also { out ->
                if (c["layouts"] is List<*>) out["layouts"] = list(c["layouts"]).map { l ->
                    linkedMapOf<String, Any?>("name" to l["name"]).also { m -> m.forms(l); if (l["options"] is List<*>) m["options"] = list(l["options"]).filter { o -> o["key"].toString().let { !Look.isNever(it, "option") && it !in placed } }.map(::bare) }
                }
                out["settings"] = list(c["settings"]).filter { !Look.isNever(it["key"].toString()) && it["key"].toString() !in mine }.map(::bare)
                out["actions"] = list(c["actions"]).filter { a -> (a["name"] as? String)?.let { !Look.isNever(it, "action") } == true }.map { mapOf("name" to it["name"]) }
                out["gestures"] = list(c["gestures"]).map { g -> linkedMapOf<String, Any?>("trigger" to g["trigger"]).also { m -> m.forms(g); (g["actions"] as? List<*>)?.let { m["actions"] = it } } }
            }
        }

        /** [local]: more setting keys that stay on this device. null: no contract, or one that cannot be read. */
        fun of(contract: Map<String, Any?>?, local: Collection<String> = emptyList()): Own? {
            if (contract == null) return null
            val c = try { Contract.of(declared(contract)) } catch (_: Exception) { return null }
            val at = LinkedHashMap<String, MutableList<Place>>()
            fun add(path: String, p: Place) { at.getOrPut(path) { ArrayList() } += p }
            for ((k, spec) in c.settings) if (spec.type != "none" && k !in local) add("setting/$k", Place(spec))
            for (form in FORMS) {
                val offered = c.layouts.filter { form in it.forms }
                if (offered.isNotEmpty()) add("layout/$form", Place(null, offered))
                for (l in offered) for ((k, spec) in l.options) if (spec.type != "none") add("arrange/$form/$k", Place(spec))
            }
            for (g in c.gestures) add("gesture/${g.trigger}", Place(Spec("choice", choices = g.choices)))
            return Own(at)
        }
    }
}

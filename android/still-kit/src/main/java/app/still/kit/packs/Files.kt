// The .stillpack file: a zip read by hand (stored and deflated entries only), the file
// rules and limits, the fingerprint, and the picture and font checks that need no
// decoder. The same rules and the same one plain line as ui/still-packs.js.
package app.still.kit.packs

import java.security.MessageDigest
import java.util.zip.CRC32
import java.util.zip.Inflater

/** A pack that cannot be read at all: one plain line that says why. */
class PackError(private val line: (PackWords) -> String) : Exception(line(PackWords.EN)) {
    constructor(message: String) : this({ message })
    /** The line in the person's words (the message is the English one, like the web's PackError). */
    fun say(words: PackWords): String = line(words)
}

internal fun refuse(line: String): Nothing = throw PackError(line)
internal fun refuse(line: (PackWords) -> String): Nothing = throw PackError(line)

object PackLimits {
    private const val MB = 1024 * 1024
    const val TOTAL = 25 * MB
    const val FILES = 400
    const val IMAGE = 4 * MB
    const val IMAGE_PX = 4096
    const val SOUND = 200 * 1024
    const val SOUND_SECONDS = 2.0
    const val FONT = 2 * MB
}

/** The files of a pack by path, in the order they came. */
typealias PackFiles = LinkedHashMap<String, ByteArray>

object PackZip {
    private fun u16(b: ByteArray, o: Int) = (b[o].toInt() and 255) or ((b[o + 1].toInt() and 255) shl 8)
    private fun u32(b: ByteArray, o: Int): Long =
        ((b[o].toLong() and 255) or ((b[o + 1].toLong() and 255) shl 8) or ((b[o + 2].toLong() and 255) shl 16) or ((b[o + 3].toLong() and 255) shl 24))

    private val NESTED = Regex("\\.(zip|stillpack|stillplugin|jar|apk)$", RegexOption.IGNORE_CASE)

    /** Reads a zip. Refuses encrypted entries, links, zips inside and anything past the limits. */
    fun read(b: ByteArray): PackFiles {
        try {
            return readOrThrow(b)
        } catch (e: PackError) {
            throw e
        } catch (e: Exception) {
            refuse { it.zipDamaged }
        }
    }

    private fun readOrThrow(b: ByteArray): PackFiles {
        var eocd = -1
        var i = b.size - 22
        val stop = maxOf(0, b.size - 65557)
        while (i >= stop) { if (u32(b, i) == 0x06054b50L) { eocd = i; break }; i-- }
        if (eocd < 0) refuse { it.notZip }
        val count = u16(b, eocd + 10)
        val cdOff = u32(b, eocd + 16)
        if (count == 0xffff || cdOff == 0xffffffffL) refuse { it.zip64 }
        if (count > PackLimits.FILES + 64) refuse { it.tooManyFiles(PackLimits.FILES) }
        val files = PackFiles()
        var total = 0L
        var p = cdOff.toInt()
        repeat(count) {
            if (u32(b, p) != 0x02014b50L) refuse { it.zipDamaged }
            val flags = u16(b, p + 8); val method = u16(b, p + 10)
            val csize = u32(b, p + 20); val usize = u32(b, p + 24)
            val nlen = u16(b, p + 28); val xlen = u16(b, p + 30); val clen = u16(b, p + 32)
            val ext = u32(b, p + 38); val local = u32(b, p + 42).toInt()
            val name = String(b, p + 46, nlen, Charsets.UTF_8)
            p += 46 + nlen + xlen + clen
            if (name.endsWith("/")) return@repeat
            if (flags and 1 != 0) refuse { it.encrypted(name) }
            if (((ext ushr 16) and 0xf000L) == 0xa000L) refuse { it.link(name) }
            if (NESTED.containsMatchIn(name)) refuse { it.zipInside(name) }
            if (method != 0 && method != 8) refuse { it.packedOdd(name) }
            total += usize
            if (total > PackLimits.TOTAL) refuse { it.unpacksBig(PackLimits.TOTAL / (1024 * 1024)) }
            if (u32(b, local) != 0x04034b50L) refuse { it.damaged(name) }
            val start = local + 30 + u16(b, local + 26) + u16(b, local + 28)
            val end = minOf(b.size.toLong(), start + csize).toInt()
            val raw = b.copyOfRange(start, end)
            val data = if (method == 0) raw else inflate(raw, usize)
            if (data.size.toLong() != usize) refuse { it.damaged(name) }
            files[name] = data
        }
        return files
    }

    private fun inflate(raw: ByteArray, size: Long): ByteArray {
        val inf = Inflater(true)
        try {
            inf.setInput(raw)
            val out = java.io.ByteArrayOutputStream(minOf(size, PackLimits.TOTAL.toLong()).toInt())
            val buf = ByteArray(64 * 1024)
            while (!inf.finished()) {
                val n = inf.inflate(buf)
                if (n == 0 && (inf.needsInput() || inf.needsDictionary())) break
                out.write(buf, 0, n)
                if (out.size() > size) break
            }
            return out.toByteArray()
        } finally { inf.end() }
    }

    /** A stored (uncompressed) zip of [files]: Share, the store and the tests. */
    fun write(files: Map<String, ByteArray>): ByteArray {
        val out = java.io.ByteArrayOutputStream()
        val dir = java.io.ByteArrayOutputStream()
        fun le(o: java.io.OutputStream, n: Long, size: Int) { for (k in 0 until size) o.write(((n ushr (8 * k)) and 255).toInt()) }
        var off = 0L
        for ((name, data) in files) {
            val nm = name.toByteArray(Charsets.UTF_8)
            val crc = CRC32().apply { update(data) }.value
            le(out, 0x04034b50, 4); le(out, 20, 2); le(out, 0, 2); le(out, 0, 2); le(out, 0, 4)
            le(out, crc, 4); le(out, data.size.toLong(), 4); le(out, data.size.toLong(), 4); le(out, nm.size.toLong(), 2); le(out, 0, 2)
            out.write(nm); out.write(data)
            le(dir, 0x02014b50, 4); le(dir, 20, 2); le(dir, 20, 2); le(dir, 0, 2); le(dir, 0, 2); le(dir, 0, 4)
            le(dir, crc, 4); le(dir, data.size.toLong(), 4); le(dir, data.size.toLong(), 4); le(dir, nm.size.toLong(), 2)
            le(dir, 0, 2); le(dir, 0, 2); le(dir, 0, 2); le(dir, 0, 2); le(dir, 0, 4); le(dir, off, 4)
            dir.write(nm)
            off += 30 + nm.size + data.size
        }
        val cd = dir.toByteArray()
        out.write(cd)
        le(out, 0x06054b50, 4); le(out, 0, 2); le(out, 0, 2); le(out, files.size.toLong(), 2); le(out, files.size.toLong(), 2)
        le(out, cd.size.toLong(), 4); le(out, off, 4); le(out, 0, 2)
        return out.toByteArray()
    }

    fun sha256(bytes: ByteArray): String = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

    /**
     * sha256 over every file's path and its own sha256, paths sorted, as for home plugins:
     * a zip and an unpacked copy of the same pack match.
     */
    fun fingerprint(files: Map<String, ByteArray>): String {
        val lines = StringBuilder()
        for (p in files.keys.sorted()) lines.append(p).append('\u0000').append(sha256(files.getValue(p))).append('\n')
        return sha256(lines.toString().toByteArray(Charsets.UTF_8))
    }

    private val CODE = Regex("^(modules|fonts)/")
    /** One text for one value: names sorted, nothing between them. */
    private fun canonical(v: Any?): String = when (v) {
        is Map<*, *> -> v.keys.map { it.toString() }.sorted().joinToString(",", "{", "}") { "${Json.stringify(it)}:${canonical(v[it])}" }
        is List<*> -> v.joinToString(",", "[", "]") { canonical(it) }
        else -> Json.stringify(v)
    }
    /**
     * What a yes to a pack's code stands for (PACK-FORMAT.md, Safety): its id, name and author, its
     * `modules` as written, and every file under modules/ and fonts/. Nothing else, so another colour,
     * picture or version asks nobody again. As ui/still-packs.js works it out (fixtures/code-print.json).
     */
    fun codePrint(manifest: Map<*, *>, files: Map<String, ByteArray>): String {
        val lines = StringBuilder("still-pack code 1\u0000").append(canonical(listOf("id", "name", "author", "modules").filter { manifest.containsKey(it) }.associateWith { manifest[it] })).append('\n')
        for (p in files.keys.filter { CODE.containsMatchIn(it) }.sorted()) lines.append(p).append('\u0000').append(sha256(files.getValue(p))).append('\n')
        return sha256(lines.toString().toByteArray(Charsets.UTF_8))
    }

    /** "3f2a 9c1b 77e0 41d8", the way plugins show theirs. */
    fun shortPrint(fp: String?): String = (fp ?: "").take(16).chunked(4).joinToString(" ")

    private val KINDS = mapOf("json" to "json", "svg" to "image", "png" to "image", "webp" to "image", "woff2" to "font", "ttf" to "font", "otf" to "font", "ogg" to "sound", "opus" to "sound")
    private val FOLDER = mapOf("image" to "images/", "font" to "fonts/", "sound" to "sounds/")
    private val PATH = Regex("^[a-z0-9._\\-/]+$")

    /** The file rules: one top folder is fine, still-pack.json at the root, names, kinds, folders and sizes. */
    fun normalise(input: Map<String, ByteArray>): PackFiles {
        var raw = PackFiles().apply { putAll(input) }
        if (!raw.containsKey("still-pack.json")) {
            val tops = raw.keys.map { it.substringBefore('/') }.toSet()
            if (tops.size == 1 && raw.keys.all { it.contains('/') }) {
                val top = "${tops.first()}/"
                raw = PackFiles().apply { for ((n, d) in raw) put(n.substring(top.length), d) }
            }
        }
        if (!raw.containsKey("still-pack.json")) refuse { it.noManifest }
        if (raw.size > PackLimits.FILES) refuse { it.fileCount(raw.size, PackLimits.FILES) }
        var total = 0L
        var inModules = 0L
        for ((name, data) in raw) {
            total += data.size
            if (!PATH.matches(name) || name.startsWith("/") || name.split('/').any { it == "" || it == ".." || it == "." }) refuse { it.fileName(name) }
            if (name.startsWith("modules/")) {
                // Module code and its own pictures, checked in Modules.kt.
                ModuleCheck.file(name, data)
                inModules += data.size
                if (inModules > ModuleLimits.TOTAL) refuse { it.modulesBig(ModuleLimits.TOTAL / (1024 * 1024)) }
                continue
            }
            val ext = name.substringAfterLast('.')
            val kind = KINDS[ext] ?: refuse { it.fileType(name, ext) }
            FOLDER[kind]?.let { dir -> if (!name.startsWith(dir)) refuse { it.folder(name, kind, dir) } }
            if (kind == "image" && data.size > PackLimits.IMAGE) refuse { it.imageBig(name, PackLimits.IMAGE / (1024 * 1024)) }
            if (kind == "font" && data.size > PackLimits.FONT) refuse { it.fontBig(name, PackLimits.FONT / (1024 * 1024)) }
            if (kind == "sound" && data.size > PackLimits.SOUND) refuse { it.soundBig(name, PackLimits.SOUND / 1024) }
        }
        if (total > PackLimits.TOTAL) refuse { it.packBig(PackLimits.TOTAL / (1024 * 1024)) }
        return raw
    }

    /** Width, height and type from a PNG or WebP header, without decoding. */
    fun pictureSize(b: ByteArray): Triple<Int, Int, String>? {
        if (b.size < 30) return if (b.size >= 24 && u32(b, 0) == 0x474e5089L) pngSize(b) else null
        if (u32(b, 0) == 0x474e5089L) return pngSize(b)
        if (u32(b, 0) == 0x46464952L && u32(b, 8) == 0x50424557L) {
            val chunk = String(byteArrayOf(b[12], b[13], b[14], b[15]), Charsets.ISO_8859_1)
            fun x(i: Int) = b[i].toInt() and 255
            return when (chunk) {
                "VP8 " -> Triple(u16(b, 26) and 0x3fff, u16(b, 28) and 0x3fff, "webp")
                "VP8L" -> { val v = u32(b, 21); Triple(((v and 0x3fff) + 1).toInt(), (((v ushr 14) and 0x3fff) + 1).toInt(), "webp") }
                "VP8X" -> Triple(1 + (x(24) or (x(25) shl 8) or (x(26) shl 16)), 1 + (x(27) or (x(28) shl 8) or (x(29) shl 16)), "webp")
                else -> null
            }
        }
        return null
    }

    private fun pngSize(b: ByteArray): Triple<Int, Int, String> {
        fun be(o: Int) = ((b[o].toLong() and 255) shl 24 or ((b[o + 1].toLong() and 255) shl 16) or ((b[o + 2].toLong() and 255) shl 8) or (b[o + 3].toLong() and 255))
        return Triple(be(16).toInt(), be(20).toInt(), "png")
    }

    const val LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyzäöüßÄÖÜ"

    /**
     * For .ttf and .otf: does the cmap hold every Latin and German letter? null when the
     * file cannot be read here (woff2).
     */
    fun fontCovers(b: ByteArray): Boolean? {
        if (b.size < 12) return if (b.size >= 4 && tagOk(b)) false else null
        fun be16(o: Int) = if (o + 1 < b.size) ((b[o].toInt() and 255) shl 8) or (b[o + 1].toInt() and 255) else 0
        fun be32(o: Int): Long = if (o + 3 < b.size) (((b[o].toLong() and 255) shl 24) or ((b[o + 1].toLong() and 255) shl 16) or ((b[o + 2].toLong() and 255) shl 8) or (b[o + 3].toLong() and 255)) else 0
        if (!tagOk(b)) return null
        val n = be16(4)
        var cmap = -1L
        for (i in 0 until n) if (be32(12 + i * 16) == 0x636d6170L) cmap = be32(12 + i * 16 + 8)
        if (cmap < 0) return false
        val c0 = cmap.toInt()
        val has = HashSet<Int>()
        val subtables = be16(c0 + 2)
        for (i in 0 until subtables) {
            val off = (c0 + be32(c0 + 4 + i * 8 + 4)).toInt()
            when (be16(off)) {
                4 -> {
                    val segs = be16(off + 6) / 2; val ends = off + 14; val starts = ends + segs * 2 + 2
                    for (s in 0 until segs) {
                        var c = be16(starts + s * 2)
                        val e = be16(ends + s * 2)
                        while (c <= e && c < 0x10000) { if (LETTERS.indexOf(c.toChar()) >= 0) has += c; c++ }
                    }
                }
                12 -> {
                    val groups = be32(off + 12)
                    for (g in 0 until groups) {
                        val a = be32(off + 16 + g.toInt() * 12); val z = be32(off + 20 + g.toInt() * 12)
                        for (ch in LETTERS) if (ch.code in a..z) has += ch.code
                    }
                }
            }
        }
        return LETTERS.all { has.contains(it.code) }
    }

    private fun tagOk(b: ByteArray): Boolean {
        val tag = u32be(b)
        return tag == 0x00010000L || tag == 0x4f54544fL || tag == 0x74727565L
    }

    private fun u32be(b: ByteArray): Long = ((b[0].toLong() and 255) shl 24) or ((b[1].toLong() and 255) shl 16) or ((b[2].toLong() and 255) shl 8) or (b[3].toLong() and 255)
}

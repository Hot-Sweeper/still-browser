// A pack's font, written new. A font file is read by old, native code, and
// Still would have to let that code run in its own window and in the process
// of its extension, which may read every site (firefox/SECURITY.md, Packs). So
// no reader ever sees the pack's file: here, in JavaScript, only the numbers
// are taken out of it (which letter is which shape, the points of the shape,
// its width), each one checked, and a plain new font is written from them. The
// parts that are programs (hinting, letter rules, variations) stay behind, and
// so does every byte that was not understood. Of the letter rules one is
// read, as numbers: how close two letters stand ("To").
//
//   plainFont(bytes)   a TrueType font (.ttf) as a new one; throws on anything
//                      else: an .otf with other outlines, a .woff2, a broken file
//   plainFaces(faces)  what engine.fonts() gives, with new bytes; [] when one
//                      of them cannot be read, and then the words stay Inter
//   wearFaces(win, faces)  one of Still's own pages has these faces now, and
//                      no older ones. Never a website: nobody calls it there
//   fontVars(faces)    the names the kit's styles know a font by

const MAX_BYTES = 2 * 1024 * 1024, MAX_POINTS = 600000, MAX_PARTS = 40000, MAX_LETTERS = 70000, FAR = 16000;
const bad = (why) => { throw new Error(`Font: ${why}`); };
const need = (yes, why) => { if (!yes) bad(why); };
const tag = (word) => [...word].reduce((sum, c) => sum * 256 + c.charCodeAt(0), 0);

/** Where the tables are. A view ends where its table ends: reading past it throws. */
function tables(bytes) {
  const file = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  need([0x00010000, tag("true")].includes(file.getUint32(0)), "not a TrueType font");
  const found = new Map();
  for (let i = 0, count = Math.min(64, file.getUint16(4)); i < count; i++) {
    const at = 12 + 16 * i, from = file.getUint32(at + 8), size = file.getUint32(at + 12);
    need(from + size <= bytes.byteLength, "a table lies outside the file");
    found.set(file.getUint32(at), new DataView(bytes.buffer, bytes.byteOffset + from, size));
  }
  return (name, must = true) => found.get(tag(name)) || (must ? bad(`it has no ${name}`) : null);
}

/** Letter to shape: [[code, glyph]], sorted. */
function letters(cmap, glyphs) {
  let full = null, short = null;
  for (let i = 0, count = Math.min(64, cmap.getUint16(2)); i < count; i++) {
    const platform = cmap.getUint16(4 + 8 * i), kind = cmap.getUint16(6 + 8 * i), at = cmap.getUint32(8 + 8 * i);
    if (platform !== 0 && !(platform === 3 && (kind === 1 || kind === 10))) continue;
    const format = cmap.getUint16(at);
    if (format === 12) full ??= at;
    if (format === 4) short ??= at;
  }
  const found = new Map();
  const put = (code, glyph) => {
    if (glyph > 0 && glyph < glyphs && code >= 32 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) && !found.has(code)) found.set(code, glyph);
  };
  let left = MAX_LETTERS;
  const each = (from, to, what) => {
    for (let code = from; code <= to; code++) { need(left-- > 0, "too many letters"); put(code, what(code)); }
  };
  if (full !== null) {
    for (let i = 0, count = cmap.getUint32(full + 12); i < count; i++) {
      const at = full + 16 + 12 * i, from = cmap.getUint32(at), first = cmap.getUint32(at + 8);
      each(from, cmap.getUint32(at + 4), (code) => first + code - from);
    }
  } else if (short !== null) {
    const count = cmap.getUint16(short + 6) >> 1, ends = short + 14, starts = ends + 2 * count + 2, deltas = starts + 2 * count, ranges = deltas + 2 * count;
    for (let i = 0; i < count; i++) {
      const from = cmap.getUint16(starts + 2 * i), delta = cmap.getUint16(deltas + 2 * i), range = cmap.getUint16(ranges + 2 * i);
      each(from, Math.min(0xfffe, cmap.getUint16(ends + 2 * i)), (code) => {
        if (!range) return (code + delta) & 0xffff;
        const glyph = cmap.getUint16(ranges + 2 * i + range + 2 * (code - from));
        return glyph && (glyph + delta) & 0xffff;
      });
    }
  } else bad("it has no list of letters");
  return [...found].sort((a, b) => a[0] - b[0]);
}

/** One shape as closed lines: [[[x, y, on the line?]]]. A letter made of others (an umlaut) is put together. */
function shapes(table, glyphs) {
  const wide = table("head").getInt16(50) === 1, loca = table("loca"), glyf = table("glyf");
  const where = (id) => wide ? loca.getUint32(4 * id) : 2 * loca.getUint16(2 * id);
  let points = MAX_POINTS, parts = MAX_PARTS;
  const pointOf = (x, y, on) => {
    need(Math.abs(x) <= FAR && Math.abs(y) <= FAR, "a shape is too large"); // NaN too
    return [Math.round(x), Math.round(y), on];
  };
  return function shape(id, depth = 0) {
    need(id < glyphs && depth <= 6 && parts-- > 0, "a letter made of too many others");
    const from = where(id), to = where(id + 1);
    if (from >= to) return [];
    const count = glyf.getInt16(from);
    let at = from + 10;
    if (count < 0) {
      const lines = [];
      for (let flags = 0x20; flags & 0x20;) {
        flags = glyf.getUint16(at);
        const part = glyf.getUint16(at + 2);
        need(flags & 2, "a letter whose parts hang on points");
        const [dx, dy] = flags & 1 ? [glyf.getInt16(at + 4), glyf.getInt16(at + 6)] : [glyf.getInt8(at + 4), glyf.getInt8(at + 5)];
        at += flags & 1 ? 8 : 6;
        const share = () => { at += 2; return glyf.getInt16(at - 2) / 16384; };
        let a = 1, b = 0, c = 0, d = 1;
        if (flags & 8) a = d = share();
        else if (flags & 0x40) { a = share(); d = share(); }
        else if (flags & 0x80) { a = share(); b = share(); c = share(); d = share(); }
        for (const line of shape(part, depth + 1)) {
          points -= line.length;
          need(points > 0, "too many points");
          lines.push(line.map(([x, y, on]) => pointOf(a * x + c * y + dx, b * x + d * y + dy, on)));
        }
      }
      return lines;
    }
    const ends = [];
    for (let i = 0; i < count; i++, at += 2) {
      ends.push(glyf.getUint16(at));
      need(!i || ends[i] > ends[i - 1], "a shape that is out of order");
    }
    const total = count ? ends[count - 1] + 1 : 0;
    points -= total;
    need(points > 0, "too many points");
    at += 2 + glyf.getUint16(at); // the shape's own program
    const flags = [];
    while (flags.length < total) {
      const flag = glyf.getUint8(at++);
      flags.push(flag);
      if (flag & 8) for (let again = glyf.getUint8(at++); again > 0; again--) flags.push(flag);
    }
    const axis = (small, same) => {
      const out = [];
      let value = 0;
      for (let i = 0; i < total; i++) {
        if (flags[i] & small) value += (flags[i] & same ? 1 : -1) * glyf.getUint8(at++);
        else if (!(flags[i] & same)) { value += glyf.getInt16(at); at += 2; }
        out.push(value);
      }
      return out;
    };
    const xs = axis(2, 16), ys = axis(4, 32);
    return ends.map((end, i) => {
      const line = [];
      for (let p = i ? ends[i - 1] + 1 : 0; p <= end; p++) line.push(pointOf(xs[p], ys[p], flags[p] & 1));
      return line;
    });
  };
}

/** How much closer (or further) two letters stand: Map(left * 65536 + right, units), for the glyphs given. */
function pairs(gpos, glyphs, em) {
  const all = new Map(), wanted = new Set(glyphs), u = (at) => gpos.getUint16(at), s = (at) => gpos.getInt16(at);
  let steps = 1500000;
  const step = () => need(steps-- > 0, "too many pairs");
  /** The place of each glyph in a list of glyphs. */
  const placed = (at) => {
    const out = new Map(), count = u(at + 2);
    for (let i = 0; i < count; i++) {
      if (u(at) === 1) { step(); out.set(u(at + 4 + 2 * i), i); continue; }
      for (let glyph = u(at + 4 + 6 * i), end = u(at + 6 + 6 * i), n = u(at + 8 + 6 * i); glyph <= end; glyph++, n++) { step(); out.set(glyph, n); }
    }
    return out;
  };
  const classes = (at) => {
    const out = new Map(), plain = u(at) === 1;
    if (plain) for (let i = 0, from = u(at + 2), count = u(at + 4); i < count; i++) { step(); out.set(from + i, u(at + 6 + 2 * i)); }
    else for (let i = 0, count = u(at + 2); i < count; i++) for (let glyph = u(at + 4 + 6 * i), end = u(at + 6 + 6 * i); glyph <= end; glyph++) { step(); out.set(glyph, u(at + 8 + 6 * i)); }
    return out;
  };
  const words = (bits) => { let n = 0; for (; bits; bits &= bits - 1) n++; return n; };
  const lookups = new Set(), features = u(6), list = u(8);
  for (let i = 0, count = u(features); i < count; i++) {
    if (gpos.getUint32(features + 2 + 6 * i) !== tag("kern")) continue;
    const at = features + u(features + 6 + 6 * i);
    for (let k = 0, many = u(at + 2); k < many; k++) { step(); lookups.add(u(at + 4 + 2 * k)); }
  }
  for (const index of lookups) {
    const lookup = list + u(list + 2 + 2 * index), told = new Map();
    for (let i = 0, count = u(lookup + 4); i < count; i++) {
      step();
      let at = lookup + u(lookup + 6 + 2 * i), kind = u(lookup);
      if (kind === 9) { kind = u(at + 2); at += gpos.getUint32(at + 4); }
      if (kind !== 2) continue;
      // Only the width of the left letter counts: that is what brings two letters together.
      const first = u(at + 4), size = 2 * words(first) + 2 * words(u(at + 6)), advance = first & 4 ? 2 * words(first & 3) : -1;
      const covered = placed(at + u(at + 2));
      const tell = (left, right, where) => { const key = left * 65536 + right; if (!told.has(key)) told.set(key, advance < 0 ? 0 : s(where + advance)); };
      if (u(at) === 1) {
        for (const left of glyphs) {
          step();
          if (!covered.has(left)) continue;
          const set = at + u(at + 10 + 2 * covered.get(left));
          for (let k = 0, many = u(set); k < many; k++) { step(); const pair = set + 2 + k * (2 + size); if (wanted.has(u(pair))) tell(left, u(pair), pair + 2); }
        }
      } else {
        const lefts = classes(at + u(at + 8)), rights = classes(at + u(at + 10)), across = u(at + 14);
        for (const left of glyphs) {
          step();
          if (covered.has(left)) for (const right of glyphs) {
            step();
            tell(left, right, at + 16 + ((lefts.get(left) || 0) * across + (rights.get(right) || 0)) * size);
          }
        }
      }
    }
    for (const [key, value] of told) all.set(key, Math.max(-em / 2, Math.min(em / 2, (all.get(key) || 0) + value)));
  }
  return new Map([...all].filter(([, value]) => value));
}

/** Numbers written one after another, high byte first. */
class Table {
  constructor() { this.bytes = []; }
  u8(...list) { for (const v of list) this.bytes.push(v & 255); return this; }
  u16(...list) { for (const v of list) this.bytes.push((v >> 8) & 255, v & 255); return this; }
  u32(...list) { for (const v of list) this.u16(Math.floor(v / 0x10000), v % 0x10000); return this; }
  get size() { return this.bytes.length; }
}

/** The distances of the letters people write with, as the old, plain list of pairs. A font without them is a font too. */
function kern(gpos, map, order, em) {
  if (!gpos) return null;
  try {
    for (const last of [0x17f, 0xff, 0x7e]) {
      const glyphs = [...new Set(map.filter(([code]) => code <= last || code >= 0x2010 && code <= 0x203a).map(([, glyph]) => glyph))];
      const found = [...pairs(gpos, glyphs, em)].map(([key, value]) => [order.get(Math.floor(key / 65536)) * 65536 + order.get(key % 65536), Math.round(value)]).sort((a, b) => a[0] - b[0]);
      if (!found.length) return null;
      if (found.length > 10000) continue; // its length is written in two bytes
      const step = Math.floor(Math.log2(found.length)), half = 6 * 2 ** step;
      const out = new Table().u16(0, 1, 0, 14 + 6 * found.length, 1, found.length, half, step, 6 * found.length - half);
      for (const [key, value] of found) out.u32(key).u16(value);
      return out;
    }
  } catch { /* its rules are not clean: the letters stand as far apart as they are wide */ }
  return null;
}

function write(list) {
  const parts = Object.entries(list).sort(([a], [b]) => a < b ? -1 : 1);
  const step = 2 ** Math.floor(Math.log2(parts.length)) * 16;
  const head = new Table().u32(0x00010000).u16(parts.length, step, Math.log2(step / 16), parts.length * 16 - step);
  let size = 12 + 16 * parts.length;
  const out = new Uint8Array(size + parts.reduce((all, [, table]) => all + Math.ceil(table.size / 4) * 4, 0));
  const view = new DataView(out.buffer);
  const sum = (from, to) => { let all = 0; for (let at = from; at < to; at += 4) all = (all + view.getUint32(at)) >>> 0; return all; };
  let adjust = 0;
  for (const [word, table] of parts) {
    out.set(table.bytes, size);
    const end = size + Math.ceil(table.size / 4) * 4;
    if (word === "head") adjust = size + 8;
    head.u32(tag(word), sum(size, end), size, table.size);
    size = end;
  }
  out.set(head.bytes, 0);
  view.setUint32(adjust, (0xb1b0afba - sum(0, out.length)) >>> 0);
  return out;
}

const done = new WeakMap();
export function plainFont(bytes) {
  if (done.has(bytes)) return done.get(bytes);
  need(bytes instanceof Uint8Array || Object.prototype.toString.call(bytes) === "[object Uint8Array]", "no bytes");
  need(bytes.byteLength <= MAX_BYTES, "it is too large");
  const table = tables(bytes), head = table("head"), hhea = table("hhea"), hmtx = table("hmtx"), glyphs = table("maxp").getUint16(4);
  const em = head.getUint16(18), widths = hhea.getUint16(34);
  need(em >= 16 && em <= 16384 && glyphs > 0 && widths > 0 && widths <= glyphs, "its sizes make no sense");
  const map = letters(table("cmap"), glyphs), shape = shapes(table, glyphs);
  need(map.length, "it has no letters");

  // Only the shapes a letter needs, in a new order: 0 is the box for a letter that is missing.
  const order = new Map([[0, 0]]);
  for (const [, glyph] of map) if (!order.has(glyph)) order.set(glyph, order.size);
  const box = [FAR, FAR, -FAR, -FAR], most = { points: 0, lines: 0, width: 0, right: FAR, reach: -FAR };
  const glyf = new Table(), loca = new Table(), sides = new Table();
  for (const glyph of order.keys()) {
    loca.u32(glyf.size);
    const width = Math.min(FAR, hmtx.getUint16(4 * Math.min(glyph, widths - 1)));
    const lines = shape(glyph).filter((line) => line.length > 2), points = lines.flat();
    most.width = Math.max(most.width, width);
    if (!points.length) { sides.u16(width, 0); continue; }
    need(points.length < 0xffff, "a shape with too many points");
    const mine = [FAR, FAR, -FAR, -FAR];
    for (const [x, y] of points) { mine[0] = Math.min(mine[0], x); mine[1] = Math.min(mine[1], y); mine[2] = Math.max(mine[2], x); mine[3] = Math.max(mine[3], y); }
    for (const i of [0, 1]) { box[i] = Math.min(box[i], mine[i]); box[i + 2] = Math.max(box[i + 2], mine[i + 2]); }
    most.points = Math.max(most.points, points.length);
    most.lines = Math.max(most.lines, lines.length);
    most.right = Math.min(most.right, width - mine[2]);
    most.reach = Math.max(most.reach, mine[2]);
    sides.u16(width, mine[0]);
    glyf.u16(lines.length, ...mine);
    let end = -1;
    for (const line of lines) glyf.u16(end += line.length);
    glyf.u16(0);
    for (const [, , on] of points) glyf.u8(on ? 1 : 0);
    for (const i of [0, 1]) { let was = 0; for (const point of points) { glyf.u16(point[i] - was); was = point[i]; } }
    while (glyf.size % 4) glyf.u8(0);
  }
  loca.u32(glyf.size);
  if (!most.points) bad("it has no shapes");

  // Which letters: one group for each run that counts up on both sides.
  const groups = [];
  for (const [code, glyph] of map) {
    const last = groups.at(-1), now = order.get(glyph);
    if (last && code === last[1] + 1 && now === last[2] + code - last[0]) last[1] = code; else groups.push([code, code, now]);
  }
  const cmap = new Table().u16(0, 1, 3, 10).u32(12).u16(12, 0).u32(16 + 12 * groups.length, 0, groups.length);
  for (const group of groups) cmap.u32(...group);

  // Its heights, as far as they are ones a line of text can have.
  const height = (value, most_ = 3 * em) => Math.max(-most_, Math.min(most_, value));
  const up = height(hhea.getInt16(4)), down = -Math.abs(height(hhea.getInt16(6))), gap = Math.max(0, height(hhea.getInt16(8)));
  const more = table("OS/2", false), about = (at, or) => more && more.byteLength >= at + 2 ? height(more.getInt16(at)) : or;
  const small = Math.max(0, about(86, 0)) || Math.round(em / 2), large = Math.max(0, about(88, 0)) || Math.round(em * 0.7);
  const post = table("post", false), line = post && post.byteLength >= 12 ? [height(post.getInt16(8)), Math.max(1, height(post.getInt16(10)))] : [Math.round(-em / 10), Math.round(em / 20)];
  const codes = map.map(([code]) => Math.min(0xffff, code));

  const words = ["Still Pack", "Regular", "Still Pack", "Still Pack", "1", "StillPack"], name = new Table().u16(0, words.length, 6 + 12 * words.length);
  let said = 0;
  words.forEach((word, i) => { name.u16(3, 1, 0x409, i + 1, 2 * word.length, said); said += 2 * word.length; });
  for (const word of words) for (const c of word) name.u16(c.charCodeAt(0));

  const spaces = kern(table("GPOS", false), map, order, em);
  const out = write({
    ...(spaces ? { kern: spaces } : {}),
    head: new Table().u32(0x00010000, 0x00010000, 0, 0x5f0f3cf5).u16(3, em).u32(0, 0, 0, 0).u16(...box, 0, 6, 2, 1, 0),
    hhea: new Table().u32(0x00010000).u16(up, down, gap, most.width, Math.min(0, box[0]), most.right, most.reach, 1, 0, 0, 0, 0, 0, 0, 0, order.size),
    maxp: new Table().u32(0x00010000).u16(order.size, most.points, most.lines, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0),
    "OS/2": new Table().u16(4, Math.round(em / 2), 400, 5, 0, ...[em * 0.65, em * 0.6, 0, em * 0.08, em * 0.65, em * 0.6, 0, em * 0.35, em * 0.05, em * 0.3].map(Math.round), 0)
      .u8(0, 0, 0, 0, 0, 0, 0, 0, 0, 0).u32(3, 0, 0, 0, tag("STIL")).u16(more && more.byteLength >= 64 && more.getUint16(62) & 0x80 ? 0xc0 : 0x40, codes[0], codes.at(-1))
      .u16(about(68, up), about(70, down), Math.max(0, about(72, gap)), Math.abs(about(74, up)), Math.abs(about(76, down))).u32(1, 0).u16(small, large, 0, 32, 0),
    hmtx: sides, cmap, loca, glyf, name,
    post: new Table().u32(0x00030000, 0).u16(...line).u32(post && post.byteLength >= 16 && post.getUint32(12) ? 1 : 0, 0, 0, 0, 0)
  });
  done.set(bytes, out);
  done.set(out, out);
  return out;
}

export function plainFaces(faces) {
  try { return faces.map((face) => ({ ...face, bytes: plainFont(face.bytes) })); } catch (error) { console.error(error); return []; }
}

const worn = new WeakMap();
export function wearFaces(win, faces) {
  const { document } = win, before = worn.get(document) || [];
  if (before.length === faces.length && faces.every((face, i) => face.family === before[i].family && face.bytes === before[i].bytes)) return;
  for (const { made } of before) document.fonts.delete(made);
  worn.set(document, faces.map(({ family, weight, bytes }) => {
    const made = new win.FontFace(family, Cu.cloneInto(bytes, win), Cu.cloneInto({ weight }, win));
    document.fonts.add(made);
    made.load().catch(console.error);
    return { family, bytes, made };
  }));
}
export const fontVars = ([face]) => face ? {
  "--st-font": `"Still Hyphen", "${face.family}", "Still Inter", Inter, system-ui, sans-serif`,
  "--st-font-plain": `"${face.family}", "Still Inter", sans-serif`
} : {};

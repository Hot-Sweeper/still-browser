#!/usr/bin/env node
// A pack's font is written new before anything reads it (StillFont.sys.mjs):
// the letters are the same afterwards, nothing else of the file is left, and
// whatever somebody does to a font file, what comes out is a whole, plain
// font or nothing.
//
//   node firefox/tools/check-font.mjs [how many damaged files, 300]
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { plainFont } from '../chrome/content/StillFont.sys.mjs';

const file = new Uint8Array(fs.readFileSync(new URL('../../android/app/src/main/assets/still-pages/inter.ttf', import.meta.url)));
const TABLES = ['OS/2', 'cmap', 'glyf', 'head', 'hhea', 'hmtx', 'loca', 'maxp', 'name', 'post'];

const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
function tablesOf(bytes) {
  const v = view(bytes), out = {};
  for (let i = 0; i < v.getUint16(4); i++) out[String.fromCharCode(...bytes.subarray(12 + 16 * i, 16 + 16 * i))] = { from: v.getUint32(20 + 16 * i), size: v.getUint32(24 + 16 * i), sum: v.getUint32(16 + 16 * i) };
  return out;
}
/** Holds a font to the format, strictly, and gives its letters: code to [width, left, right, points]. */
function read(bytes) {
  const v = view(bytes), t = tablesOf(bytes), at = (name, off) => t[name].from + off;
  assert.deepEqual(Object.keys(t).filter((name) => name !== 'kern'), TABLES, 'the tables of a plain font and no other');
  let end = 12 + 16 * Object.keys(t).length, all = 0;
  for (const { from, size, sum } of Object.values(t)) {
    assert.equal(from, end, 'one table after the other');
    end = from + Math.ceil(size / 4) * 4;
    let mine = 0;
    for (let i = from; i < end; i += 4) mine = (mine + v.getUint32(i)) >>> 0;
    if (from !== t.head.from) assert.equal(mine, sum, 'its sum');
  }
  assert.equal(end, bytes.length, 'and nothing behind them');
  for (let i = 0; i < end; i += 4) all = (all + v.getUint32(i)) >>> 0;
  assert.equal(all, 0xb1b0afba, 'the sum of all of it');
  const glyphs = v.getUint16(at('maxp', 4)), most = [v.getUint16(at('maxp', 6)), v.getUint16(at('maxp', 8))];
  assert.ok(glyphs > 1);
  assert.deepEqual([v.getUint32(at('head', 12)), v.getUint16(at('head', 50)), v.getUint16(at('hhea', 34)), t.hmtx.size, t.loca.size], [0x5f0f3cf5, 1, glyphs, 4 * glyphs, 4 * glyphs + 4]);
  for (let i = 16; i < 32; i += 2) assert.equal(v.getUint16(at('maxp', i)), 0, 'no programs');
  const shapes = [];
  let was = 0;
  for (let id = 0; id < glyphs; id++) {
    const from = v.getUint32(at('loca', 4 * id)), to = v.getUint32(at('loca', 4 * id + 4));
    assert.ok(from === was && to >= from && to <= t.glyf.size, 'each shape in its place');
    was = to;
    const width = v.getUint16(at('hmtx', 4 * id)), side = v.getInt16(at('hmtx', 4 * id + 2));
    if (from === to) { shapes.push([width, 0, 0, 0]); continue; }
    let p = at('glyf', from);
    const lines = v.getInt16(p), box = [2, 4, 6, 8].map((o) => v.getInt16(p + o));
    assert.ok(lines > 0 && lines <= most[1], 'made of lines, not of other letters');
    p += 10;
    let last = -1;
    for (let i = 0; i < lines; i++, p += 2) { const now = v.getUint16(p); assert.ok(now >= last + 3, 'a line has three points at least'); last = now; }
    assert.equal(v.getUint16(p), 0, 'without a program');
    p += 2;
    const points = last + 1;
    assert.ok(points <= most[0]);
    for (let i = 0; i < points; i++) assert.ok(v.getUint8(p++) <= 1, 'plain points');
    for (const axis of [0, 1]) {
      let value = 0, low = Infinity, high = -Infinity;
      for (let i = 0; i < points; i++, p += 2) { value += v.getInt16(p); low = Math.min(low, value); high = Math.max(high, value); }
      assert.deepEqual([low, high], [box[axis], box[axis + 2]], 'inside its own box');
    }
    assert.ok(to - (p - t.glyf.from) < 4 && to >= p - t.glyf.from, 'read to its end');
    assert.equal(side, box[0]);
    shapes.push([width, box[0], box[2], points]);
  }
  const c = at('cmap', 12), groups = v.getUint32(c + 12), letters = new Map();
  assert.equal(t.cmap.size, 28 + 12 * groups);
  let code = 31;
  for (let i = 0; i < groups; i++) {
    const [from, to, glyph] = [0, 4, 8].map((o) => v.getUint32(c + 16 + 12 * i + o));
    assert.ok(from > code && to >= from && glyph > 0 && glyph + to - from < glyphs, 'letters in order, each with a shape');
    code = to;
    for (let k = from; k <= to; k++) letters.set(k, [...shapes[glyph + k - from], glyph + k - from]);
  }
  // How close two letters stand: the old list of pairs, in order, each of two shapes there are.
  const close = new Map();
  if (t.kern) {
    const count = v.getUint16(at('kern', 10));
    assert.deepEqual([v.getUint32(at('kern', 0)), v.getUint16(at('kern', 6)), v.getUint16(at('kern', 8)), t.kern.size], [1, t.kern.size - 4, 1, 18 + 6 * count]);
    let last = -1;
    for (let i = 0; i < count; i++) {
      const pair = v.getUint32(at('kern', 18 + 6 * i));
      assert.ok(pair > last && pair >>> 16 < glyphs && (pair & 0xffff) < glyphs);
      last = pair;
      close.set(pair, v.getInt16(at('kern', 22 + 6 * i)));
    }
  }
  letters.close = (word) => close.get(letters.get(word.codePointAt(0))[4] * 65536 + letters.get(word.codePointAt(1))[4]) || 0;
  return letters;
}

/** A letter's width and box in the file as it came. */
function original(letter) {
  const v = view(file), t = tablesOf(file), code = letter.codePointAt(0);
  let glyph = 0;
  for (let i = 0; i < v.getUint16(t.cmap.from + 2); i++) {
    const at = t.cmap.from + v.getUint32(t.cmap.from + 8 + 8 * i);
    if (v.getUint16(at) === 12) for (let g = 0; g < v.getUint32(at + 12); g++) {
      const [from, to, first] = [0, 4, 8].map((o) => v.getUint32(at + 16 + 12 * g + o));
      if (code >= from && code <= to) glyph = first + code - from;
    }
  }
  assert.ok(glyph, letter);
  const shape = t.glyf.from + v.getUint32(t.loca.from + 4 * glyph);
  return [v.getUint16(t.hmtx.from + 4 * glyph), v.getInt16(shape + 2), v.getInt16(shape + 6)];
}

const made = plainFont(file), letters = read(made);
for (const letter of 'ABCXYZabcxyzäöüßÄÖÜéñ0189&@%') {
  const now = letters.get(letter.codePointAt(0)), then = original(letter);
  assert.equal(now[0], then[0], `${letter} is as wide as it was`);
  // A letter made of parts is put together, so its box may round by a unit.
  assert.ok(Math.abs(now[1] - then[1]) <= 1 && Math.abs(now[2] - then[2]) <= 1, `${letter} has its shape: ${now} ${then}`);
}
assert.ok(letters.get(32)[0] > 0 && !letters.get(32)[3], 'a space is a width without a shape');
assert.ok(letters.close('To') < -50 && letters.close('AV') < -50 && letters.close('Tä') < -20 && letters.close('HI') === 0, `"To" stands close, "HI" does not: ${['To', 'AV', 'Tä', 'HI'].map(letters.close)}`);
assert.equal(plainFont(file), made, 'the same file is written once');
assert.equal(plainFont(made), made, 'and what Still wrote is taken as it is');
assert.deepEqual([...read(plainFont(made.slice()))], [...letters], 'written again it is the same');

for (const [what, bytes] of Object.entries({
  nothing: new Uint8Array(0), words: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'an address': 'https://example.test/font.ttf',
  'an .otf': Uint8Array.from([0x4f, 0x54, 0x54, 0x4f, ...file.subarray(4)]), 'a .woff2': Uint8Array.from([0x77, 0x4f, 0x46, 0x32, ...file.subarray(4)]),
  'half a file': file.slice(0, 4000), 'too large': new Uint8Array(3 * 1024 * 1024)
})) assert.throws(() => plainFont(bytes), undefined, what);

// Letter rules made to be read for hours: 40,000 lists lying over each other, each with
// thousands of rules that say nothing. They are given up, and the font is worn without them.
{
  const rules = new Uint8Array(200000), v = view(rules), many = 40000;
  v.setUint16(6, 10);
  v.setUint16(8, 30);
  v.setUint16(10, 1);
  v.setUint32(12, 0x6b65726e); // kern
  v.setUint16(16, 6);
  v.setUint16(18, many);
  for (let i = 0; i < many; i++) v.setUint16(20 + 2 * i, i);
  for (let at = 100; at < 60000; at += 2) if (!v.getUint16(at)) v.setUint16(at, 0xffff);
  const both = new Uint8Array(file.length + rules.length);
  both.set(file);
  both.set(rules, file.length);
  const all = view(both);
  for (let i = 0; i < all.getUint16(4); i++) if (all.getUint32(12 + 16 * i) === 0x47504f53) { all.setUint32(20 + 16 * i, file.length); all.setUint32(24 + 16 * i, rules.length); }
  const before = performance.now();
  read(plainFont(both));
  assert.ok(performance.now() - before < 4000, 'letter rules that lead nowhere do not keep Still busy');
}

// Damage: a few bytes of the parts that are read, by a fixed dice, so a fault can be met again.
let seed = 20261225;
const dice = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return Math.floor(seed / 2 ** 32 * n); };
const from = tablesOf(file), READ = ['GPOS', 'head', 'hhea', 'maxp', 'cmap', 'loca', 'glyf', 'hmtx', 'OS/2', 'post'];
const rounds = Number(process.argv[2]) || 300, seen = { whole: 0, none: 0 };
let slowest = 0;
for (let round = 0; round < rounds; round++) {
  const hurt = file.slice(), many = 1 + dice(round % 3 ? 6 : 60);
  for (let i = 0; i < many; i++) {
    const { from: at, size } = dice(12) ? from[READ[dice(READ.length)]] : { from: 0, size: 12 + 16 * Object.keys(from).length };
    hurt[at + dice(Math.min(size, dice(2) ? 64 : size))] = [0, 255, 127, 128, dice(256)][dice(5)];
  }
  const before = performance.now();
  let out = null;
  try { out = plainFont(hurt); } catch { seen.none++; }
  slowest = Math.max(slowest, performance.now() - before);
  if (out) { read(out); seen.whole++; }
}
assert.ok(seen.whole > rounds / 20 && seen.none > rounds / 20, `both happen: ${JSON.stringify(seen)}`);
assert.ok(slowest < 4000, `no file keeps Still busy (${Math.round(slowest)} ms)`);
console.log(`PASS fonts: ${letters.size} letters written new, ${rounds} damaged files gave ${seen.whole} plain fonts and ${seen.none} times none, the slowest took ${Math.round(slowest)} ms`);

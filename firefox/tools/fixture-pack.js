// A pack folder under firefox/tools/fixtures as { manifest, files } and as the
// bytes of a .stillpack, zipped by the kit's own writer.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const kit = () => import(path.join(__dirname, '../chrome/content/ui/still-packs.js'));
function readPack(name = 'carnival') {
  const dir = path.join(__dirname, 'fixtures', name);
  const files = {};
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    files[path.relative(dir, file).split(path.sep).join('/')] = new Uint8Array(fs.readFileSync(file));
  }
  return { manifest: JSON.parse(new TextDecoder().decode(files['still-pack.json'])), files };
}
/** Still's Inter with every letter twice as wide: a pack's font whose words can be told from Still's by measuring them. */
async function wideFont() {
  const { plainFont } = await import(path.join(__dirname, '../chrome/content/StillFont.sys.mjs'));
  const font = plainFont(new Uint8Array(fs.readFileSync(path.join(__dirname, '../../android/app/src/main/assets/still-pages/inter.ttf')))).slice();
  const view = new DataView(font.buffer);
  for (let i = 0; i < view.getUint16(4); i++) {
    const at = 12 + 16 * i;
    if (view.getUint32(at) !== 0x686d7478) continue; // hmtx
    for (let from = view.getUint32(at + 8), end = from + view.getUint32(at + 12); from < end; from += 4) view.setUint16(from, 2 * view.getUint16(from));
  }
  return font;
}
/** The archive as base64, to hand to a page. change(manifest) may alter it first, more: files beside the pack's own. */
async function packBytes(name = 'carnival', change = null, more = {}) {
  const { manifest, files } = readPack(name);
  const wanted = change ? change(structuredClone(manifest)) || manifest : manifest;
  const { writeZip } = await kit();
  const zip = await writeZip({ ...files, ...more, 'still-pack.json': JSON.stringify(wanted) });
  return Buffer.from(zip instanceof Blob ? await zip.arrayBuffer() : zip).toString('base64');
}
/** Adds it in a running Still (m: its Marionette), as the Packs page does. */
const addPack = (m, base64) => m.runAsync(`const done = arguments[arguments.length - 1], pages = document.getElementById("still-pages").contentWindow;
  pages.engine.add(pages.Uint8Array.from(atob(arguments[0]), (c) => c.charCodeAt(0)))
    .then((r) => done({ ok: r.ok, reason: r.reason, left: (r.left || []).map((one) => one.where) }), (error) => done({ ok: false, reason: String(error) }));`, [base64]);
/** Opens the Packs page and one pack in it, and holds the page to what the
    engine says: every pack has its row, every option its own control. Carnival
    has an option of every type, so none can go missing unseen. */
async function checkPacksPage(m, id = 'org.still-test.carnival') {
  const run = (script) => m.run(`const w = document.getElementById("still-pages").contentWindow, d = w.document, pack = d.querySelector('[data-id="${id}"]'); ${script}`);
  await run('w.openPacks()');
  await wait(400);
  const rows = await run('return [w.engine.list().map((p) => p.id), [...d.querySelectorAll(".st-pack")].map((n) => n.dataset.id)]');
  assert.deepEqual(rows[0].filter((one) => !rows[1].includes(one)), [], 'the Packs page shows every pack');
  assert.ok(rows[1].includes(id), 'and this one');
  await run('if (!pack.querySelector("[data-option]")) pack.querySelector(".st-pack-head").click()');
  await wait(400);
  const drawn = await run(`const CONTROL = { color: ".st-color-swatch", number: "input[type=range]", choice: "[role=radio], .st-choice button, [aria-haspopup]", switch: '[role="switch"], .st-switch', list: ".st-order [role=listitem]" };
    return w.engine.row("${id}").options.map((o) => { const row = pack.querySelector('[data-option="' + o.key + '"]'), box = row?.getBoundingClientRect(), found = row ? row.querySelectorAll(CONTROL[o.type]).length : 0;
      return { key: o.key, type: o.type, title: Boolean(row?.textContent.includes(o.title)), size: Boolean(box && box.width > 200 && box.height > 20), control: o.type === "list" ? found === o.members.length : o.type === "choice" ? found >= 2 || found === 1 && o.choices.length > 5 : found > 0,
        value: o.type !== "number" || row?.querySelector(".st-slide-value")?.textContent.trim() !== "" && Number(row.querySelector("input").value) === o.value }; });`);
  assert.deepEqual([...new Set(drawn.map((one) => one.type))].toSorted(), ['choice', 'color', 'list', 'number', 'switch'], 'the pack has an option of every type');
  for (const one of drawn) assert.deepEqual([one.title, one.size, one.control, one.value], [true, true, true, true], `the option "${one.key}" (${one.type}) is on the Packs page`);
}
module.exports = { kit, readPack, packBytes, wideFont, addPack, checkPacksPage };

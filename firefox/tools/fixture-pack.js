// A pack folder under firefox/tools/fixtures as { manifest, files } and as the
// bytes of a .stillpack, zipped by the kit's own writer.
const fs = require('node:fs');
const path = require('node:path');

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
/** The archive as base64, to hand to a page. change(manifest) may alter it first. */
async function packBytes(name = 'carnival', change = null) {
  const { manifest, files } = readPack(name);
  const wanted = change ? change(structuredClone(manifest)) || manifest : manifest;
  const { writeZip } = await kit();
  const zip = await writeZip({ ...files, 'still-pack.json': JSON.stringify(wanted) });
  return Buffer.from(zip instanceof Blob ? await zip.arrayBuffer() : zip).toString('base64');
}
/** Adds it in a running Still (m: its Marionette), as the Packs page does. */
const addPack = (m, base64) => m.runAsync(`const done = arguments[arguments.length - 1], pages = document.getElementById("still-pages").contentWindow;
  pages.engine.add(pages.Uint8Array.from(atob(arguments[0]), (c) => c.charCodeAt(0)))
    .then((r) => done({ ok: r.ok, reason: r.reason, left: (r.left || []).map((one) => one.where) }), (error) => done({ ok: false, reason: String(error) }));`, [base64]);
module.exports = { kit, readPack, packBytes, addPack };

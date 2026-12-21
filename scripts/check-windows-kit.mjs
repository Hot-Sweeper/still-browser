#!/usr/bin/env node
// The Windows build's (src/) copy of the Still web kit, "web:windows" in still-app.json.
//
//   node scripts/check-windows-kit.mjs          fail when the copy was edited (pin, from
//       KIT.json alone) or the ecosystem's kit is newer (fresh, when it is beside us)
//   node scripts/check-windows-kit.mjs --sync   copy the kit again from still-ecosystem
//
// src/ never loads the Firefox chrome's copy (firefox/chrome/content/ui/): it has its own.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KEY = 'web:windows';
const dir = JSON.parse(fs.readFileSync(path.join(root, 'still-app.json'), 'utf8')).kits?.[KEY];
if (!dir) { console.error(`still-app.json names no "${KEY}" kit`); process.exit(1); }
const full = path.join(root, dir);

const ecosystem = [process.env.STILL_ECOSYSTEM, path.join(root, '..', 'still-ecosystem'), path.join(os.homedir(), 'Projects', 'still-ecosystem')]
  .filter(Boolean).find((p) => fs.existsSync(path.join(p, 'kit', 'sync.mjs')));
const kitSync = async () => import(pathToFileURL(path.join(ecosystem, 'kit', 'sync.mjs')));

if (process.argv.includes('--sync')) {
  if (!ecosystem) { console.error('still-ecosystem is not beside this repo: set STILL_ECOSYSTEM'); process.exit(1); }
  const { kits } = (await kitSync()).sync(root, { only: KEY });
  console.log(`Synced Still web kit ${kits[0].kit.version} into ${dir}.`);
  process.exit(0);
}

const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const walk = (d, base = d) => (fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(d, e.name);
  return e.isDirectory() ? walk(p, base) : [path.relative(base, p).split(path.sep).join('/')];
}) : []);

const lines = [];
let pin = null;
try { pin = JSON.parse(fs.readFileSync(path.join(full, 'KIT.json'), 'utf8')); } catch { lines.push(`${dir}/KIT.json is missing: npm run kit:sync-windows`); }
if (pin) {
  for (const [f, want] of Object.entries(pin.files || {})) {
    const file = path.join(full, f);
    if (!fs.existsSync(file)) lines.push(`${dir}/${f} is missing`);
    else if (sha(file) !== want) lines.push(`${dir}/${f} was edited here: change it in still-ecosystem/ui, then npm run kit:sync-windows`);
  }
  for (const f of walk(full)) if (f !== 'KIT.json' && !(f in (pin.files || {}))) lines.push(`${dir}/${f} is not part of the kit: keep app files outside ${dir}`);
}

// src/ loads its own copy, never the Firefox chrome's.
for (const f of walk(path.join(root, 'src')).filter((x) => /\.(html|css|js)$/.test(x) && !x.startsWith('vendor/'))) {
  if (/firefox\/chrome\/content\/(ui\/|fonts\/)/.test(fs.readFileSync(path.join(root, 'src', f), 'utf8'))) lines.push(`src/${f} loads the Firefox chrome's kit copy: use ${path.relative(path.join(root, 'src'), full)}/ instead`);
}

if (pin && ecosystem) {
  lines.push(...(await kitSync()).check(root, { only: KEY }).filter((l) => / older than /.test(l)).map((l) => l.replace(/: sync it$/, ': npm run kit:sync-windows')));
}

if (lines.length) { for (const l of lines) console.error(l); process.exit(1); }
console.log(`Still web kit ${pin.version} in ${dir} is pinned${ecosystem ? ' and current' : ''}.`);

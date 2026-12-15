#!/usr/bin/env node
// Copies the shared Still UI library (still-ecosystem/ui, the only source)
// into firefox/chrome/content/ui/, for the parts of Still on the desktop that
// use the shared components as they are (What's new). The copy is
// committed, so building Still never needs the ecosystem checkout.
//
//   node firefox/tools/sync-ui.js          write the copy
//   node firefox/tools/sync-ui.js --check  fail when it is stale
//
// The ecosystem is ~/Projects/still-ecosystem, or STILL_ECOSYSTEM.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ecosystem = process.env.STILL_ECOSYSTEM || path.join(os.homedir(), 'Projects', 'still-ecosystem');
const source = path.join(ecosystem, 'ui');
const target = path.join(__dirname, '..', 'chrome', 'content', 'ui');
// The classic script twin (no module imports), the components' styles and
// the tokens. Inter is Still's own copy (content/fonts, the same file).
const FILES = ['still-ui.global.js', 'still-ui.css', 'still-tokens.css'];
const adapt = (file, bytes) => (file === 'still-ui.css'
  ? Buffer.from(bytes.toString('utf8').replaceAll('url("fonts/', 'url("../fonts/'))
  : bytes);

const check = process.argv.includes('--check');
let stale = [];
for (const file of FILES) {
  const from = path.join(source, file);
  const to = path.join(target, file);
  const wanted = adapt(file, fs.readFileSync(from));
  const have = fs.existsSync(to) ? fs.readFileSync(to) : null;
  if (have && have.equals(wanted)) continue;
  stale.push(file);
  if (!check) {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, wanted);
  }
}
if (check && stale.length) {
  console.error(`The shared Still UI copy is stale: ${stale.join(', ')}. Run node firefox/tools/sync-ui.js`);
  process.exit(1);
}
console.log(stale.length ? `${check ? 'Stale' : 'Updated'}: ${stale.join(', ')}` : 'The shared Still UI copy is current');

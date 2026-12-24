#!/usr/bin/env node
// The update test every release has to pass: publish.js refuses a build without it.
// 0.14.17 would have crashed at every start with a page open, and only this found it.
//
//   npm run android:check-update -- --serial emulator-5600
//
// On an emulator (never a phone: it removes Still there first) it installs the build
// that is published now, opens three pages, sets a few things and a bookmark, puts the
// new release build over it as a phone would, starts it cold five times with those pages
// open, and compares what Still had before with what it has after. A pass is noted in
// app/build/update-check.json for exactly these two APKs.
//
// --from <apk>, --to <apk>: other builds. --starts <n>: more starts.
// --moved a,b: settings this release moves elsewhere on purpose.
'use strict';
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const APP = 'app.still.browser';
const STATE = `/data/data/${APP}/files/state.json`;
const SLOTS = `/data/data/${APP}/files/slots.json`;
const appDir = () => process.env.STILL_APP_DIR || path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'still', 'android');
const built = path.join(__dirname, '..', 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk');
const noteFile = path.join(__dirname, '..', 'app', 'build', 'update-check.json');
const sha256 = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const sleep = ms => new Promise(done => setTimeout(done, ms));

/** Did [to] pass as an update over [from]? Both are sha256 sums. */
function passed(from, to) {
  try {
    const note = JSON.parse(fs.readFileSync(noteFile, 'utf8'));
    return note.from === from && note.to === to;
  } catch { return false; }
}

/** What [after] lost or changed against [before]; empty when all is kept. */
function lost(before, after, moved = []) {
  // These move on with every start.
  const free = new Set(['at', 'slots', 'history', 'pendingVisits', 'currentSlot', 'lastSync', 'barHolds', ...moved]);
  const out = [];
  for (const key of Object.keys(before)) {
    if (!free.has(key) && JSON.stringify(before[key]) !== JSON.stringify(after[key])) out.push(`${key}: ${JSON.stringify(before[key])} became ${JSON.stringify(after[key])}`);
  }
  before.slots.forEach((slot, i) => {
    if (slot && after.slots?.[i]?.url !== slot.url) out.push(`slot ${i + 1}: ${slot.url} became ${after.slots?.[i]?.url ?? 'empty'}`);
  });
  const visits = new Set((after.history || []).map(v => `${v.url} ${v.at}`));
  for (const v of before.history) if (!visits.has(`${v.url} ${v.at}`)) out.push(`history: ${v.url} is gone`);
  return out;
}

async function run(args) {
  const flag = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  const serial = flag('--serial');
  if (!/^emulator-\d+$/.test(serial || '')) throw new Error('Name your own emulator: --serial emulator-<port>. Still is removed there first, so never a phone.');
  const from = flag('--from') || path.join(appDir(), 'still.apk');
  const to = flag('--to') || built;
  for (const file of [from, to]) if (!fs.existsSync(file)) throw new Error(`There is no ${file}.`);
  const starts = Number(flag('--starts') || 5);
  const moved = (flag('--moved') || '').split(',').filter(Boolean);
  const sums = { from: sha256(from), to: sha256(to) };
  fs.rmSync(noteFile, { force: true });

  const adb = (...a) => execFileSync('adb', ['-s', serial, ...a], { encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'pipe'] });
  const sh = command => adb('shell', command).trim();
  const alive = () => { try { return sh(`pidof ${APP}`).split(' ')[0]; } catch { return ''; } };
  const crash = () => adb('logcat', '-d', '-b', 'crash').split('\n').filter(line => line.includes(APP)).slice(0, 3).join('\n');
  const version = () => /versionName=(\S+)/.exec(sh(`dumpsys package ${APP}`))?.[1];
  // Since 0.14.19 the slots have a file of their own, which is the newer one while reading.
  const state = () => {
    const kept = JSON.parse(sh(`su 0 cat ${STATE}`));
    const pages = sh(`su 0 cat ${SLOTS} 2>/dev/null || true`);
    if (pages && kept.at) { const own = JSON.parse(pages); if (own.at >= kept.at) kept.slots = own.slots; }
    return kept;
  };
  const stop = async () => { sh('input keyevent HOME'); await sleep(3000); sh(`am force-stop ${APP}`); };

  /** A cold start from the launcher; it has to be up, and the same process, ten seconds on. */
  async function start(what) {
    sh(`am force-stop ${APP}`);
    adb('logcat', '-b', 'all', '-c');
    sh(`monkey -p ${APP} -c android.intent.category.LAUNCHER 1`);
    await sleep(4000);
    const first = alive();
    await sleep(8000);
    if (!first || alive() !== first || crash()) throw new Error(`${what} did not stay open.\n${crash() || 'The app is gone, without a crash in the log.'}`);
  }

  // Pages of our own, so nothing on the web decides this. They hand out a cookie once.
  const token = crypto.randomBytes(8).toString('hex');
  const seen = [];
  const server = http.createServer((request, response) => {
    seen.push({ url: request.url, cookie: request.headers.cookie || '' });
    const head = { 'content-type': 'text/html; charset=utf-8' };
    if (request.url === '/one') head['set-cookie'] = `kept=${token}; Max-Age=86400; Path=/`;
    response.writeHead(200, head);
    response.end(`<!doctype html><meta name=viewport content="width=device-width"><title>${request.url.slice(1)}</title><body style="font:20px sans-serif;background:${request.url === '/two' ? '#123' : '#fff'}">${'<p>A page to scroll.'.repeat(80)}`);
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const port = server.address().port;
  const page = name => `http://127.0.0.1:${port}/${name}`;
  async function open(name) {
    const had = seen.length;
    sh(`am start -a android.intent.action.VIEW -d ${page(name)} -n ${APP}/.MainActivity`);
    for (let i = 0; i < 90; i++) { if (seen.slice(had).some(s => s.url === `/${name}`)) { await sleep(4000); return seen.findLast(s => s.url === `/${name}`); } await sleep(1000); }
    throw new Error(`Page ${name} never loaded.\n${crash()}`);
  }

  try {
    if (sh('getprop ro.kernel.qemu') !== '1' && sh('getprop ro.boot.qemu') !== '1') throw new Error(`${serial} is not an emulator.`);
    adb('reverse', `tcp:${port}`, `tcp:${port}`);
    try { adb('uninstall', APP); } catch { /* not there */ }
    adb('install', from);
    const old = version();
    for (const name of ['one', 'two', 'three']) await open(name);
    await stop();

    // What a person would have set, written into the app's own file.
    const set = state();
    if (set.slots.filter(Boolean).length !== 3) throw new Error(`Still ${old} kept ${set.slots.filter(Boolean).length} of 3 pages, so there is nothing to compare.`);
    Object.assign(set, { theme: 'light', welcomed: true, readingProgress: !set.readingProgress, haptics: false });
    const at = Date.now();
    set.bookmarks.push({ guid: 'updateCheck1', kind: 'bookmark', parent: 'mobile______', title: 'kept', url: page('one'), modified: at, added: at });
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'still-update-')), 'state.json');
    fs.writeFileSync(file, JSON.stringify(set));
    adb('push', file, '/data/local/tmp/still-state.json');
    fs.rmSync(path.dirname(file), { recursive: true });
    sh(`su 0 sh -c "cat /data/local/tmp/still-state.json > ${STATE}"; rm /data/local/tmp/still-state.json`);
    await start(`Still ${old}, before the update,`);
    await stop();
    const before = state();
    if (before.theme !== 'light' || !before.bookmarks.some(b => b.title === 'kept')) throw new Error(`Still ${old} did not take the settings, so there is nothing to compare.`);

    adb('install', '-r', to);
    const now = version();
    console.log(`Still ${old} updated to ${now}.`);
    for (let i = 1; i <= starts; i++) { await start(`Start ${i} of ${starts} after the update`); console.log(`Start ${i} of ${starts}: open, no crash.`); }
    await stop();
    const gone = lost(before, state(), moved);
    if (gone.length) throw new Error(`The update did not keep everything:\n${gone.join('\n')}`);
    if (!(await open('four')).cookie.includes(token)) throw new Error('The update lost the cookies.');
    fs.mkdirSync(path.dirname(noteFile), { recursive: true });
    fs.writeFileSync(noteFile, JSON.stringify({ ...sums, fromVersion: old, toVersion: now, starts, at: new Date().toISOString() }, null, 2));
    console.log(`Passed: ${old} to ${now} kept its pages, history, bookmarks, settings and cookies.`);
  } finally {
    try { adb('reverse', '--remove', `tcp:${port}`); } catch { /* gone with the emulator */ }
    server.close();
    server.closeAllConnections();
  }
}

module.exports = { passed, lost };

if (require.main === module) run(process.argv.slice(2)).catch(error => { console.error(`Failed: ${error.message}`); process.exitCode = 1; });

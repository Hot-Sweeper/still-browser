// The shared packs folder of every Still app on this computer
// (plans/PACK-FORMAT.md, Where packs live), with the kit's one save path, for
// a shell in Node (Electron: desktop/packs-folder.mjs of the template) and for
// the pack maker's tool (kit/pack.mjs watch):
//
//   packs/
//     files/<fingerprint>.stillpack   every pack, by fingerprint
//     state.json                      the shared list: order, on or off, parts, options, what is installed
//     apps/<app>.json                 this app's own list when it does not follow the shared one,
//                                     and the layout and settings the person chose in this app
//
// The page keeps the lists with StillUI.packs.sharedStore(host, first): it
// reads { state, hash } and writes (state, hash), and this module answers
// { ok, hash } or { conflict: true } (compare and swap). The kit's
// packsFolder turns the files into the engine's state and back, so this
// module only moves bytes. All of a write is under packs/.lock, also the look
// at which pack files are there (sync takes away those nobody names): both
// lists are hashed again, the pack files go first, then the lists, only when
// they are still what the merge read. A list that says the same stays as it
// is: when a file was written is the time sync gives what changed in it.
// Values only: nothing in a pack runs here.
//
// app null: only the shared list. No app's file is read or written then (a tool
// that is no app must not leave a list of its own behind).
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import os from 'node:os';
import { packsFolder, approvalRecord, approvalAfter, APPROVALS_FILE } from '../still-packs.js';

const PRINT = /^[0-9a-f]{64}$/;
const APP = /^[a-z0-9-]{3,64}$/;
const STALE_MS = 10 * 1000; // a lock older than this was left behind (PACK-FORMAT.md)
const WAIT_MS = 2000;

/** STILL_PACKS_DIR for tests and test profiles, else the shared folder. */
export function folder({ env = process.env, platform = process.platform, home = os.homedir() } = {}) {
  if (env.STILL_PACKS_DIR) return env.STILL_PACKS_DIR;
  if (platform === 'win32') return path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Still', 'packs');
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'Still', 'packs');
  return path.join(env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'still', 'packs');
}

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const checkApp = (app) => { if (app !== null && !APP.test(app)) throw new Error('app id'); };
const lists = (base, app) => [path.join(base, 'state.json'), app === null ? null : path.join(base, 'apps', `${app}.json`)];
async function bytes(file) {
  if (!file) return Buffer.alloc(0);
  try { return await fsp.readFile(file); } catch (e) { if (e.code === 'ENOENT') return Buffer.alloc(0); throw e; }
}
/** sha256 of state.json, a newline, sha256 of apps/<app>.json (of no bytes when missing). */
const hashOf = (a, b) => `${sha(a)}\n${sha(b)}`;

/** Whether a list says the same as the bytes there, whoever wrote those (sync and other apps lay JSON out in their own way). */
function saysTheSame(text, there) {
  try { return isDeepStrictEqual(JSON.parse(text), JSON.parse(there.toString('utf8'))); } catch { return false; }
}

/** Temp file beside it, fsync, rename: a reader sees the old bytes or the new ones. */
async function writeAtomic(file, data, mode = 0o644) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  const fh = await fsp.open(tmp, 'w', mode);
  try {
    try { await fh.writeFile(data); await fh.sync(); } finally { await fh.close(); }
    await fsp.rename(tmp, file);
  } catch (e) { await fsp.rm(tmp, { force: true }).catch(() => {}); throw e; } // a full disk keeps no half of it
}

/** packs/.lock, shared with every Still app: exclusive create, our pid inside. */
async function takeLock(base) {
  const file = path.join(base, '.lock');
  const until = Date.now() + WAIT_MS;
  for (;;) {
    try {
      const fh = await fsp.open(file, 'wx', 0o644);
      await fh.writeFile(String(process.pid));
      await fh.close();
      return () => fsp.rm(file, { force: true });
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try { if (Date.now() - (await fsp.stat(file)).mtimeMs > STALE_MS) { await fsp.rm(file, { force: true }); continue; } } catch { continue; }
      if (Date.now() > until) return null;
      await new Promise((r) => setTimeout(r, 15));
    }
  }
}

/** The fingerprints a state.json names (installed and removed for Undo). */
function named(stateBytes) {
  let disk = null;
  try { disk = JSON.parse(stateBytes.toString('utf8')); } catch {}
  const out = new Set();
  for (const r of Object.values(disk?.installed || {})) if (PRINT.test(r?.fingerprint || '')) out.add(r.fingerprint);
  for (const r of Array.isArray(disk?.removed) ? disk.removed : []) {
    const fp = r?.installed?.fingerprint || r?.fingerprint;
    if (PRINT.test(fp || '')) out.add(fp);
  }
  return out;
}

/** { state, hash }: the engine's state as the folder has it, and the hash of the bytes read. */
export async function read(base, app) {
  checkApp(app);
  const [stateFile, appFile] = lists(base, app);
  const [stateBytes, appBytes] = [await bytes(stateFile), await bytes(appFile)];
  const files = {};
  for (const fp of named(stateBytes)) {
    try { files[fp] = new Uint8Array(await fsp.readFile(path.join(base, 'files', `${fp}.stillpack`))); } catch {}
  }
  const state = await packsFolder.read({ state: stateBytes.length ? stateBytes.toString('utf8') : null, app: appBytes.length ? appBytes.toString('utf8') : null, files }, { app: app ?? undefined });
  return { state, hash: hashOf(stateBytes, appBytes) };
}

/** Writes state when both lists still hash to hash: { ok, hash } or { conflict: true }.
    arrived: { fingerprint: bytes }, packs written byte for byte as they came. */
export async function write(base, app, state, hash, { arrived = {} } = {}) {
  checkApp(app);
  await fsp.mkdir(path.join(base, 'apps'), { recursive: true });
  const release = await takeLock(base);
  if (!release) return { conflict: true };
  try {
    const [stateFile, appFile] = lists(base, app);
    const there = [await bytes(stateFile), await bytes(appFile)];
    if (hashOf(...there) !== hash) return { conflict: true };
    let have = new Set();
    try { have = new Set((await fsp.readdir(path.join(base, 'files'))).map((f) => f.replace(/\.stillpack$/, '')).filter((f) => PRINT.test(f))); } catch {}
    const out = packsFolder.write(state, { app: app ?? undefined, have, arrived });
    for (const [fp, data] of Object.entries(out.files)) await writeAtomic(path.join(base, 'files', `${fp}.stillpack`), data);
    const now = [];
    for (const [i, [file, text]] of [[stateFile, out.state], [appFile, out.app]].entries()) {
      if (!file || saysTheSame(text, there[i])) { now.push(there[i]); continue; }
      await writeAtomic(file, text);
      now.push(Buffer.from(text));
    }
    return { ok: true, hash: hashOf(...now) };
  } finally {
    await release();
  }
}

/** Pack files the caller wrote before (by fingerprint) that no list and no Undo names any more, gone. */
export async function tidy(base, prints) {
  const release = await takeLock(base);
  if (!release) return;
  try {
    const keep = named(await bytes(path.join(base, 'state.json')));
    for (const fp of prints) if (PRINT.test(fp) && !keep.has(fp)) await fsp.rm(path.join(base, 'files', `${fp}.stillpack`), { force: true });
  } finally {
    await release();
  }
}

/** Calls tell() when the lists changed on disk (another app, or sync); returns stop(). */
export function watch(base, tell) {
  let timer = 0;
  const watchers = [];
  for (const d of [base, path.join(base, 'apps')]) {
    try {
      fs.mkdirSync(d, { recursive: true });
      watchers.push(fs.watch(d, (_e, name) => {
        if (name && !/\.json$/.test(String(name))) return;
        clearTimeout(timer);
        timer = setTimeout(tell, 200);
      }));
    } catch {}
  }
  return { stop: () => { clearTimeout(timer); for (const w of watchers) w.close(); } };
}

/* ---------------------------------------------------------- approvals
   packs/approvals.json: this computer's module approvals (PACK-FORMAT.md,
   Safety), shared by every Still app here and never synced:
   { v: 1, packs: { <id>: { fingerprint, code, at, slots, hosts, off, revoked } } }.
   The page (the kit's hostApprovals) sends only what it changed, { id:
   record or null }; it is applied to the file as it is now, under
   packs/.lock (temp file, fsync, rename), so two apps never undo each other.
   A record says in was what it is made from (null: there was none). It counts
   only while the file still says that, so a yes somebody took back meanwhile
   stays taken back; taking back and switching off count always. */
const MOST_APPROVALS = 1000;
/** The file as { v: 1, packs }: only records with a pack id and an exact fingerprint. */
export async function readApprovals(base) {
  let raw = null;
  try { raw = JSON.parse((await bytes(path.join(base, APPROVALS_FILE))).toString('utf8') || 'null'); } catch {}
  const packs = {};
  const given = raw && typeof raw === 'object' && raw.packs && typeof raw.packs === 'object' && !Array.isArray(raw.packs) ? raw.packs : {};
  for (const [id, r] of Object.entries(given)) { const ok = approvalRecord(id, r); if (ok) packs[id] = ok; }
  return { v: 1, packs };
}
/** Applies { id: record | null } under packs/.lock and returns the file after. */
export async function writeApprovals(base, changes) {
  if (!changes || typeof changes !== 'object' || Array.isArray(changes) || Object.keys(changes).length > 64) throw new Error('approvals: changes');
  const tidy = {};
  for (const [id, r] of Object.entries(changes)) {
    if (r === null) { if (!approvalRecord(id, { fingerprint: '0'.repeat(64) })) throw new Error('approvals: id'); tidy[id] = null; continue; }
    const ok = approvalRecord(id, r);
    if (!ok) throw new Error('approvals: record');
    tidy[id] = 'was' in r ? { ...ok, was: approvalRecord(id, r.was) } : ok;
  }
  await fsp.mkdir(base, { recursive: true });
  const release = await takeLock(base);
  if (!release) throw new Error('the packs folder is busy');
  try {
    const now = await readApprovals(base);
    for (const [id, r] of Object.entries(tidy)) now.packs[id] = approvalAfter(now.packs[id] || null, r);
    for (const id of Object.keys(tidy)) if (!now.packs[id]) delete now.packs[id];
    if (Object.keys(now.packs).length > MOST_APPROVALS) throw new Error('approvals: too many');
    await writeAtomic(path.join(base, APPROVALS_FILE), `${JSON.stringify(now, null, 1)}\n`, 0o600);
    return now;
  } finally {
    await release();
  }
}

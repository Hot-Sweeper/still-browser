// The bridge between the packs folder every Still app on this computer
// shares (plans/PACK-FORMAT.md, Where packs live) and the sync peer
// (./peer.mjs, plans/HOME-SYNC.md).
//
// The apps keep packs by fingerprint (files/<fingerprint>.stillpack,
// installed: { id: { fingerprint, source, added } }) and each app's own list
// in apps/<app>.json, with what the person set in that app beside it (user).
// The peer speaks the sync records: a pack names its file
// by the sha256 of the .stillpack as it arrived, and every list sits in one
// state, each app's user under own. So the peer works on a view of its own (sync/view/: state.json,
// files/<sha256>.stillpack), and this bridge moves it in and out under the
// peer's lock:
//
//   pull()  the apps' folder into the view, before the peer reads it
//   push()  what the peer changed back into the apps' folder, with the kit's
//           one save path: a three way merge with what an app wrote meanwhile
//           (mergeState), written only while the lists still hash to what the
//           merge read, under packs/.lock (compare and swap)
//
// A file that arrived by sync reaches the apps' folder only after the peer
// checked it like a dropped file (validatePack), marked arrived: an app keeps
// a pack with modules that arrived off until the person approves it on this
// device. packs/approvals.json (those approvals) is never read, written or
// sent by sync.
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { mergeState, sameValue, readZip, fingerprint, BASE_ID } from '../still-packs.js';
import { mergeOwn } from '../still-sync.js';

const FP = /^[0-9a-f]{64}$/;
const APP_FILE = /^(still(?:-[a-z0-9]+)*)\.json$/;
const STALE_MS = 10 * 1000; // a lock older than this was left behind (PACK-FORMAT.md)
const WAIT_MS = 2000;
const TRIES = 6;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const parse = (b) => { try { const v = b?.length ? JSON.parse(b.toString('utf8')) : null; return isObj(v) ? v : null; } catch { return null; } };
const text = (v) => `${JSON.stringify(v, null, 1)}\n`;

async function bytes(file) {
  try { return await fsp.readFile(file); } catch (e) { if (e.code === 'ENOENT') return Buffer.alloc(0); throw e; }
}
/** Temp file beside it, fsync, rename: a reader sees the old bytes or the new ones. */
async function writeAtomic(file, data, mode) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  const fh = await fsp.open(tmp, 'w', mode);
  try { await fh.writeFile(data); await fh.sync(); } finally { await fh.close(); }
  await fsp.rename(tmp, file);
}

/** packs/.lock, shared with every Still app: exclusive create, our pid inside. */
async function takeLock(dir) {
  const file = path.join(dir, '.lock');
  const until = Date.now() + WAIT_MS;
  for (;;) {
    try {
      const fh = await fsp.open(file, 'wx', 0o644);
      await fh.writeFile(String(process.pid));
      await fh.close();
      return async () => { await fsp.rm(file, { force: true }); };
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try { if (Date.now() - (await fsp.stat(file)).mtimeMs > STALE_MS) { await fsp.rm(file, { force: true }); continue; } } catch { continue; }
      if (Date.now() > until) return null;
      await new Promise((r) => setTimeout(r, 15));
    }
  }
}

/**
 * The folder's lists as one object: { shared, installed, removed, apps: { app: list },
 * rest: { other state.json keys }, appRest: { app: other keys of its file } }, with
 * the bytes they came from (for compare and swap). Older shapes read too.
 */
async function readLists(dir) {
  const raw = { state: await bytes(path.join(dir, 'state.json')), apps: {} };
  let names = [];
  try { names = (await fsp.readdir(path.join(dir, 'apps'))).filter((f) => APP_FILE.test(f)); } catch {}
  for (const f of names.sort()) raw.apps[APP_FILE.exec(f)[1]] = await bytes(path.join(dir, 'apps', f));
  const disk = parse(raw.state) || {};
  const lists = { shared: null, installed: {}, removed: [], apps: {}, rest: {}, appRest: {} };
  for (const [k, v] of Object.entries(disk)) if (!['shared', 'installed', 'removed', 'order', 'packs', 'format', '$comment', 'v'].includes(k)) lists.rest[k] = v;
  lists.shared = isObj(disk.shared) ? disk.shared : { order: Array.isArray(disk.order) ? disk.order : [BASE_ID], packs: isObj(disk.packs) ? disk.packs : {} };
  if (isObj(disk.installed)) for (const [id, r] of Object.entries(disk.installed)) if (isObj(r)) lists.installed[id] = r;
  if (Array.isArray(disk.removed)) lists.removed = disk.removed.filter(isObj);
  for (const [app, b] of Object.entries(raw.apps)) {
    const file = parse(b) || {};
    const list = isObj(file.list) ? file.list : Object.fromEntries(Object.entries(file).filter(([k]) => !['user', 'v', 'format', '$comment'].includes(k)));
    lists.apps[app] = list;
    lists.appRest[app] = Object.fromEntries(Object.entries(file).filter(([k]) => !['list', 'v'].includes(k) && (isObj(file.list) || ['user', 'format', '$comment'].includes(k))));
  }
  return { lists, raw };
}

/** The state the merge works on: one object, every list in it. */
const mergeable = (L) => ({ shared: L.shared, installed: L.installed, removed: L.removed, apps: L.apps, ...L.rest });
const listsOf = (m, prev) => ({
  shared: m.shared, installed: m.installed || {}, removed: m.removed || [], apps: m.apps || {},
  rest: Object.fromEntries(Object.entries(m).filter(([k]) => !['shared', 'installed', 'removed', 'apps'].includes(k))),
  appRest: prev.appRest,
});
const sameRaw = (a, b) => a.state.equals(b.state)
  && Object.keys(a.apps).length === Object.keys(b.apps).length
  && Object.entries(a.apps).every(([k, v]) => b.apps[k] && v.equals(b.apps[k]));

/**
 * bridge({ packs, view, log }): packs is the apps' folder, view the peer's own.
 * Returns { pull, push, names(ids), dirty }.
 */
export function createFolderBridge({ packs, view, log = () => {} }) {
  const viewState = path.join(view, 'state.json');
  const viewFiles = path.join(view, 'files');
  const realFiles = path.join(packs, 'files');
  let base = null; // { lists, raw } as the last pull read them
  let written = null; // the view's state as the last pull wrote it
  let dirty = false; // a push that did not get through: the view is the newer one
  const shaOf = new Map(); // fingerprint -> { size, mtime, sha }

  async function fileSha(fp) {
    const file = path.join(realFiles, `${fp}.stillpack`);
    let st;
    try { st = await fsp.stat(file); } catch { return null; }
    const c = shaOf.get(fp);
    if (c && c.size === st.size && c.mtime === st.mtimeMs) return c.sha;
    const b = await fsp.readFile(file);
    const s = sha(b);
    shaOf.set(fp, { size: st.size, mtime: st.mtimeMs, sha: s });
    if (!fs.existsSync(path.join(viewFiles, `${s}.stillpack`))) await writeAtomic(path.join(viewFiles, `${s}.stillpack`), b);
    return s;
  }

  /** The apps' folder into the view. */
  async function pull() {
    if (dirty) { await push(); if (dirty) return; } // never overwrite changes that did not reach the folder yet
    const read = await readLists(packs);
    const L = read.lists;
    const before = parse(await bytes(viewState)) || {};
    const installed = {};
    for (const [id, r] of Object.entries(L.installed)) {
      const fp = typeof r.fingerprint === 'string' && FP.test(r.fingerprint) ? r.fingerprint : null;
      const s = fp && await fileSha(fp);
      if (s) installed[id] = { file: s, ...(r.source !== undefined ? { source: r.source } : {}), ...(r.added !== undefined ? { added: r.added } : {}), fingerprint: fp };
      // A pack whose file is gone here is not a removal: it stays as the view last had it.
      else if (isObj(before.installed?.[id])) installed[id] = before.installed[id];
    }
    const apps = {};
    for (const [app, list] of Object.entries(L.apps)) {
      const a = {};
      for (const k of ['follow', 'order', 'packs']) if (list[k] !== undefined) a[k] = clone(list[k]);
      apps[app] = a;
    }
    // What the person set in each app here, with the contract the app wrote beside it.
    const own = Object.fromEntries(Object.entries(L.appRest).filter(([, r]) => isObj(r.user) && isObj(r.user.contract)).map(([app, r]) => [app, clone(r.user)]));
    const next = { v: 1, shared: clone(L.shared), apps, installed, removed: [], own };
    if (!sameValue(next, before)) await writeAtomic(viewState, text(next), 0o600);
    base = read;
    written = next;
  }

  /** The view's state as the apps' folder keeps it, from what the folder had (prev). */
  async function translate(after, prev) {
    const out = { shared: clone(after.shared ?? prev.shared), installed: {}, removed: clone(prev.removed), apps: {}, rest: clone(prev.rest), appRest: { ...prev.appRest } };
    for (const [app, user] of Object.entries(isObj(after.own) ? after.own : {})) {
      const had = prev.appRest[app];
      if (isObj(user) && isObj(had?.user) && !sameValue(user, had.user)) out.appRest[app] = { ...had, user: clone(user) };
    }
    const asReal = async (r) => {
      if (!isObj(r) || typeof r.file !== 'string' || !FP.test(r.file)) return null;
      let fp = typeof r.fingerprint === 'string' && FP.test(r.fingerprint) ? r.fingerprint : null;
      const realFile = fp && path.join(realFiles, `${fp}.stillpack`);
      if (!fp || !fs.existsSync(realFile)) {
        const b = await fsp.readFile(path.join(viewFiles, `${r.file}.stillpack`)).catch(() => null);
        if (!b || sha(b) !== r.file) return null;
        // Named by what this computer works out from the bytes, never by what another device claims.
        let mine;
        try { mine = await fingerprint(await readZip(new Uint8Array(b))); } catch { return null; }
        if (fp && mine !== fp) { log?.('folder', `refused ${r.file}: it is not the pack its record names`); return null; }
        fp = mine;
        // The pack as it arrived, written as it is (the peer checked it first).
        if (!fs.existsSync(path.join(realFiles, `${fp}.stillpack`))) await writeAtomic(path.join(realFiles, `${fp}.stillpack`), b);
      }
      return { fingerprint: fp, ...(r.source !== undefined ? { source: r.source } : {}), ...(r.added !== undefined ? { added: r.added } : {}) };
    };
    for (const [id, r] of Object.entries(after.installed || {})) {
      const real = await asReal(r);
      if (!real) continue;
      const had = prev.installed[id];
      // New here, or other files than this device had: it came from another device.
      out.installed[id] = isObj(had) && had.fingerprint === real.fingerprint ? { ...clone(had), ...real } : { ...real, arrived: true };
    }
    for (const e of Array.isArray(after.removed) ? after.removed : []) {
      if (!isObj(e)) continue;
      const inst = isObj(e.installed) ? { fingerprint: e.installed.fingerprint, source: e.installed.source, added: e.installed.added } : {};
      out.removed = out.removed.filter((x) => !(isObj(x) && x.id === e.id));
      out.removed.push({ ...clone(e), installed: inst });
    }
    const appIds = new Set([...Object.keys(prev.apps), ...Object.keys(after.apps || {})]);
    for (const app of appIds) {
      const a = isObj(after.apps?.[app]) ? after.apps[app] : null;
      const had = isObj(prev.apps[app]) ? prev.apps[app] : {};
      if (!a) { if (prev.apps[app]) out.apps[app] = clone(had); continue; }
      const list = Object.fromEntries(Object.entries(had).filter(([k]) => !['follow', 'order', 'packs'].includes(k)));
      for (const k of ['follow', 'order', 'packs']) if (a[k] !== undefined) list[k] = clone(a[k]);
      out.apps[app] = list;
    }
    return out;
  }

  async function writeLists(L, theirs) {
    const stateObj = { v: 1, ...L.rest, shared: L.shared, installed: L.installed, removed: L.removed };
    const s = Buffer.from(text(stateObj));
    if (!s.equals(theirs.raw.state)) await writeAtomic(path.join(packs, 'state.json'), s);
    for (const [app, list] of Object.entries(L.apps)) {
      const b = Buffer.from(text({ v: 1, ...(L.appRest[app] || {}), list }));
      if (!theirs.raw.apps[app] || !b.equals(theirs.raw.apps[app])) await writeAtomic(path.join(packs, 'apps', `${app}.json`), b);
    }
  }

  /** What the peer changed, into the apps' folder. */
  async function push() {
    if (!base) return;
    const after = parse(await bytes(viewState));
    if (!after || (!dirty && sameValue(after, written))) return;
    const mine = await translate(after, base.lists);
    for (let i = 0; i < TRIES; i++) {
      const release = await takeLock(packs);
      if (!release) continue;
      try {
        const theirs = await readLists(packs);
        let out = mine;
        if (!sameRaw(theirs.raw, base.raw)) {
          // An app wrote meanwhile: the kit's merge, then the same compare and swap.
          const merged = mergeState(mergeable(base.lists), mergeable(mine), mergeable(theirs.lists));
          out = listsOf(merged, theirs.lists);
          out.appRest = {};
          for (const app of Object.keys(out.apps)) {
            const t = theirs.lists.appRest[app], m = mine.appRest[app];
            out.appRest[app] = !t ? m || {} : m && isObj(t.user) ? { ...t, user: mergeOwn(base.lists.appRest[app]?.user, m.user, t.user) } : t;
          }
        }
        await writeLists(out, theirs);
        dirty = false;
        written = after;
        base = await readLists(packs);
        return;
      } catch (e) {
        log('packs folder', e);
      } finally {
        await release();
      }
    }
    dirty = true;
    log('packs folder busy: kept for the next sync');
  }

  /** Pack names for people, from the files as they are here: { id: name }. */
  async function names(ids) {
    const out = {};
    const st = parse(await bytes(viewState)) || {};
    for (const id of ids) {
      const r = st.installed?.[id];
      out[id] = id;
      if (!isObj(r) || !FP.test(r.file || '')) continue;
      try {
        const z = await readZip(new Uint8Array(await fsp.readFile(path.join(viewFiles, `${r.file}.stillpack`))));
        const m = JSON.parse(new TextDecoder().decode(z.get('still-pack.json')));
        if (typeof m.name === 'string' && m.name.trim()) out[id] = m.name.trim().slice(0, 80);
      } catch {}
    }
    return out;
  }

  return { pull, push, names, get dirty() { return dirty; } };
}

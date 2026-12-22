// A Still sync peer for desktop apps (Node): plans/HOME-SYNC.md.
//
// One per device: it keeps the device's keys, its connected devices and the
// records (ui/still-sync.js), mirrors the packs folder
// (~/.local/share/still/packs: state.json and files/<sha256>.stillpack), and
// talks to other peers over HTTP on 127.0.0.1, put on the tailnet by
// `tailscale serve` (Tailscale only, no plain local network): pairing with a
// code shown on both screens, then sessions that follow
// Noise_KK_25519_AESGCM_SHA256 exactly (./crypto.mjs), every request and
// answer sealed. Every field change is signed by the device that made it,
// and a Disconnect spreads to every device as a signed revocation. No third
// party, no account, no relay.
//
//   const peer = await openPeer({ dir, packs, name: 'Space Station', kind: 'computer' });
//   await peer.listen({ port: 4750 });
//   peer.openPairing(); peer.onPairing = ({ code, name }) => show(code); peer.confirmPairing(true);
//   const p = await other.pair(url); p.code; await p.confirm();
//   await other.sync(peer.id);
//
// Desktop apps run it inside the one sync service per computer (./service.mjs).
import http from 'node:http';
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import * as S from '../still-sync.js';
import * as C from './crypto.mjs';
import { createPacks, memoryStore, ownOf, readZip } from '../still-packs.js';

export const PAIR_MS = 2 * 60 * 1000;
/** An asker whose code is not on screen yet holds a place in the Connect window this long. */
export const ASK_MS = 10 * 1000;
/** An asker whose code is on screen keeps it there this long after its last word. */
export const SHOW_MS = 60 * 1000;
const ASKERS = 4;
const SESSION_IDLE_MS = 10 * 60 * 1000;
const SESSIONS_PER_PEER = 4;
const SESSIONS_MAX = 64;
const HELLOS_MAX = 4096;
const MAX_JSON = 32 * 1024 * 1024; // a whole store fits (LIMITS in still-sync.js), so an exchange needs no pages
const MAX_FILE = 26 * 1024 * 1024; // a pack is at most 25 MB (PACK-FORMAT.md)
/** Pack files kept here: past this no more are taken from other devices. */
const MAX_FILES = 1024 * 1024 * 1024;
/** A pack file not here this long after it was first missed, and after another sync, is said to be missing. */
const MISSING_MS = 10 * 60 * 1000;
/** Devices that knew this one by its old keys are told so, and named as missing, this long. */
const LEAVE_MS = 30 * 24 * 60 * 60 * 1000;
/** One sync moves pack files no longer than this; the next one goes on. */
const FILES_MS = 10 * 60 * 1000;
/** No request waits longer for the other device, whatever it does: a word, or one with records or a pack file. */
const WORD_MS = 30 * 1000;
const LOAD_MS = 2 * 60 * 1000;
/** Rounds one sync may take: what only joined after hearing from the other goes out in the next. */
const ROUNDS = 3;
const SALT = Buffer.from('still-sync-v1');
const SHA = /^[0-9a-f]{64}$/;
const API = '/sync/v1';
/** Bound into every session handshake and pairing transcript: the protocol version and the cipher suite. */
export const PROLOGUE = Buffer.from(`still-sync/${S.SYNC_PROTOCOL} ${C.SUITE}`);

/* ------------------------------------------------------------------ crypto */

const { b64, unb64, sha256 } = C;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const own = (o, k) => isObj(o) && Object.hasOwn(o, k);
/** Length-prefixed parts, so no two different lists read the same. */
export const T = (...parts) => Buffer.concat(parts.flatMap((p) => {
  const b = Buffer.isBuffer(p) ? p : Buffer.from(String(p));
  const n = Buffer.alloc(4); n.writeUInt32BE(b.length);
  return [n, b];
}));
const hkdf = (ikm, info, len = 32) => Buffer.from(crypto.hkdfSync('sha256', ikm, SALT, info, len));
const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();
const sameBytes = (a, b) => Buffer.isBuffer(a) && Buffer.isBuffer(b) && a.length === b.length && crypto.timingSafeEqual(a, b);
const key32 = (s) => typeof s === 'string' && unb64(s).length === 32;
/** A request or answer sealed with a session key and its counter (Noise's AESGCM, the counter as its nonce). */
export const seal = (key, seq, aad, plain) => C.encrypt(key, seq, aad, plain);
const open = (key, seq, aad, sealed) => C.decrypt(key, seq, aad, sealed);

/**
 * What each side of a pairing sends once its person said the codes are the same. old: the two are not
 * connected by it, it says that one of them is Disconnected at the other (onPair and pair).
 */
const confirmed = (k, transcript, side, old) => hmac(k, T(`still-pair-${old ? 'old' : 'confirm'}-${side}`, transcript));
/** Six digits from both devices' keys and both nonces; neither side can choose them (HOME-SYNC.md, Pairing). */
export function pairCode(I, R, nI, nR) {
  const n = sha256(T('still-pair-code', PROLOGUE, I.x, I.s, R.x, R.s, nI, nR)).readUInt32BE(0) % 1_000_000;
  const s = String(n).padStart(6, '0');
  return `${s.slice(0, 3)} ${s.slice(3)}`;
}

/* ------------------------------------------------------------------ network gate */

const loopback = (a = '') => a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
const LOOPBACK_NAMES = ['127.0.0.1', 'localhost', '::1', '[::1]'];
/**
 * Who may knock at all. Neither is the real check: that is the key (pairing,
 * then a Noise session). Any process on this computer can reach 127.0.0.1 and
 * send any header, Tailscale-User-Login included; `tailscale serve` sets that
 * header itself (and drops one a client sent) only for what it forwards from
 * the tailnet. So the login names a tailnet person, never proves one here.
 */
export const gates = {
  /** This computer only (tests). */
  loopback: (req) => loopback(req.socket.remoteAddress) && !req.headers['x-forwarded-for'] && !req.headers['tailscale-user-login'],
  /** Behind `tailscale serve`: only requests serve forwards from the owner's own tailnet login. */
  tailscaleServe: (owner) => (req) => loopback(req.socket.remoteAddress) && !req.headers['tailscale-funnel-request']
    && typeof req.headers['tailscale-user-login'] === 'string' && !!owner
    && req.headers['tailscale-user-login'].toLowerCase() === owner.toLowerCase(),
};

/**
 * A device's address as it may be kept and asked: https on a tailnet name
 * (`tailscale serve`), or http on this computer (tests). No path, no login,
 * nothing else. Returns its origin, or null.
 */
export function peerUrl(u) {
  try {
    const x = new URL(String(u));
    if (x.username || x.password || x.search || x.hash || (x.pathname !== '/' && x.pathname !== '')) return null;
    if (x.protocol === 'https:' && /^[a-z0-9-]+(\.[a-z0-9-]+)*\.ts\.net$/.test(x.hostname)) return x.origin;
    if (x.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(x.hostname) && x.port) return x.origin;
    return null;
  } catch { return null; }
}

/* ------------------------------------------------------------------ files */

async function readJson(file, fallback) {
  try { return JSON.parse(await fsp.readFile(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return fallback; throw e; }
}
/** On the disk when it returns, also after the power goes: the file, then its name. */
export async function writeAtomic(file, data, mode) {
  const dir = path.dirname(file);
  await fsp.mkdir(dir, { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    const fh = await fsp.open(tmp, 'w', mode);
    try { await fh.writeFile(data); await fh.sync(); } finally { await fh.close(); }
    await fsp.rename(tmp, file);
  } catch (e) { await fsp.rm(tmp, { force: true }).catch(() => {}); throw e; }
  const d = await fsp.open(dir, 'r').catch(() => null); // not every system opens a folder
  try { await d?.sync(); } catch { /* nor syncs one */ } finally { await d?.close(); }
}
/** Files a stop in the middle of a write left behind: this kit's own names, never younger than an hour. */
export async function sweep(dir) {
  for (const f of await fsp.readdir(dir).catch(() => [])) {
    if (!/^\.?.+\.\d+\.[0-9a-f]{8}\.tmp$/.test(f)) continue;
    const st = await fsp.stat(path.join(dir, f)).catch(() => null);
    if (st && Date.now() - st.mtimeMs > 60 * 60 * 1000) await fsp.rm(path.join(dir, f), { force: true }).catch(() => {});
  }
}
/** Why a file could not be written, for the person. */
export const whyNot = (e) => (['ENOSPC', 'EDQUOT'].includes(e?.code) ? 'disk' : 'files');
const writeJson = (file, v, mode) => writeAtomic(file, `${JSON.stringify(v, null, 1)}\n`, mode);

function readBody(req, max) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let n = 0;
    req.on('data', (c) => { n += c.length; if (n > max) { reject(new PeerError(413, 'too-big')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

class PeerError extends Error {
  constructor(status, code, message = code) { super(message); this.status = status; this.code = code; }
  /** More for the answer beside the code, or what an answer said beside it. */
  with(said) { this.said = said; return this; }
}
const bad = (code = 'bad-request') => new PeerError(400, code);
function parseJson(buf) { try { return S.parseJson(buf.toString() || '{}'); } catch { throw bad(); } }
/** An answer's bytes, no more than max. */
async function readAll(res, max) {
  const chunks = [];
  let n = 0;
  for await (const c of res.body || []) { n += c.length; if (n > max) throw new PeerError(502, 'too-big'); chunks.push(c); }
  return Buffer.concat(chunks);
}

/** An exchange as it must arrive (its numbers: 0 when not said); anything else is a 400, never a 500. */
function exchangeBody(b) {
  if (!isObj(b) || (b.records !== undefined && !Array.isArray(b.records))) throw bad();
  const out = { records: b.records || [] };
  for (const r of out.records) if (!isObj(r) || typeof r.type !== 'string' || typeof r.key !== 'string' || !isObj(r.fields)) throw bad();
  for (const k of ['since', 'from', 'seq', 'have']) {
    out[k] = b[k] === undefined ? '' : b[k];
    if (!S.isCursor(out[k])) throw bad();
  }
  if (!Number.isSafeInteger(b.t) || b.t < 0) throw bad();
  out.t = b.t;
  return out;
}

/** One thing at a time on the records and the packs folder. ahead: before everything that waits (a Disconnect). */
function lock() {
  const queue = [];
  let on = false;
  const run = async () => {
    if (on) return;
    on = true;
    while (queue.length) await queue.shift()();
    on = false;
  };
  return (fn, ahead = false) => new Promise((resolve, reject) => {
    const job = () => Promise.resolve().then(fn).then(resolve, reject);
    if (ahead) queue.unshift(job); else queue.push(job);
    run();
  });
}

/* ------------------------------------------------------------------ the peer */

/**
 * advertise: the address other devices keep for this one (its tailnet name
 * behind `tailscale serve`), or a function giving it; this listener's own
 * address when not given.
 * folder: { pull(), push() } around every step that reads or writes the packs
 * folder, under the peer's own lock (sync/folder.mjs bridges the apps' shared
 * folder this way). Each says false when the folder could not be read or
 * written; the records are kept either way, and the folder is tried again at
 * the next step.
 *
 * state.json may hold own: { app: { settings, layout, arrange, gestures, contract } },
 * what the person set in each app and what that app's contract takes of it.
 */
export async function openPeer({ dir, packs, name = 'Still', kind = 'computer', now = Date.now, allow = gates.loopback, hosts = [], advertise = null, folder = null, heard = null, log = () => {}, maxFiles = MAX_FILES } = {}) {
  if (!dir) throw new Error('openPeer needs a folder for its key and records');
  await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
  const files = Object.fromEntries(['device', 'peers', 'store', 'former'].map((n) => [n, path.join(dir, `${n}.json`)]));
  await sweep(dir);
  if (packs) for (const d of [packs, path.join(packs, 'files')]) await sweep(d);

  /* This device's own files. One that is no JSON any more (a broken disk) is as good as none: it goes
     aside, and the service starts. One that cannot be read right now is an error: its content may be fine. */
  async function mineOf(n) {
    try {
      const v = await readJson(files[n], null);
      if (v === null || isObj(v)) return v;
    } catch (e) { if (!(e instanceof SyntaxError)) throw e; }
    log(n, `${n}.json is broken: started without it`);
    broken.push(n);
    await fsp.rename(files[n], `${files[n]}.broken`);
    return null;
  }
  const broken = [];

  // Identity: an X25519 key (Noise) and an Ed25519 key (signatures); the id covers both.
  let device, me, mine, mark, clock;
  const be = (d) => { device = d; me = C.loadIdentity(d); mine = { x: d.x, s: d.s }; mark = { id: me.id, ...mine }; };
  async function newKeys() {
    const d = { v: 2, name, kind, ...C.newIdentity() };
    d.id = C.deviceIdOf(d.x, d.s);
    await writeJson(files.device, d, 0o600);
    be(d);
  }
  const kept = await mineOf('device');
  try { if (kept?.v !== 2) throw new Error('none'); be(kept); if (me.id !== kept.id) throw new Error('not its keys'); } catch { if (kept) broken.push('device'); await newKeys(); }

  // Records and devices belong to the keys they were made with: beside others they count for nothing.
  const ours = (v) => (v?.device === me.id ? v : null);
  const saidPeers = await mineOf('peers');
  const peers = ours(saidPeers)?.peers || {}; // id -> { name, kind, x, s, url, theirs, mine, lastSync, paired }
  const saved = ours(await mineOf('store'));
  // The count has a new name at every start (still-sync.js, cursors), so nothing told before a power cut or a restored backup counts as told now.
  const countId = () => crypto.randomBytes(8).toString('hex');
  const store = Object.assign(S.emptyStore(countId()), saved?.records ? { seq: saved.seq, records: saved.records } : {});
  if (!saved) for (const p of Object.values(peers)) p.theirs = ''; // no records: all of them, from everyone, again
  clock = S.createClock(me.id, { now, state: saved?.clock });
  // since: sha256 -> when this device began to wait for that file.
  let waiting = { pending: saved?.pending || [], need: saved?.need || [], since: saved?.since || {} };
  // What this device found checking each pack file as if dropped: sha256 -> { id, fingerprint, modules, options, arrived } or { refused }.
  const checked = saved?.checked || {};
  // Removals waiting for the person (more than two at once).
  let held = saved?.held || { ids: [], by: null };
  /* What the keys of this device never held alone. shut: id -> { name, x, s, at, sig }, the devices the
     person Disconnected on this one, with the word as it was signed then: they stay out whatever keys
     this device has (vouch). From before it got new keys: again: id -> { name, since }, the devices that need Connect
     again; leave: id -> { as, x, s, url, since }, those not told yet, with the keys they know
     (keys: id -> device). lost: since when the devices are gone, their names too, with a broken file. */
  const former = { shut: {}, again: {}, leave: {}, keys: {}, lost: null, ...await mineOf('former') };
  const saveFormer = async () => {
    const used = new Set(Object.values(former.leave).map((l) => l.as));
    for (const id of Object.keys(former.keys)) if (!used.has(id)) delete former.keys[id];
    await writeJson(files.former, former, 0o600);
  };
  if (broken.includes('peers')) former.lost = now();
  if (saidPeers && !ours(saidPeers)) for (const [id, p] of Object.entries(isObj(saidPeers.peers) ? saidPeers.peers : {})) if (!own(former.shut, id)) former.again[id] ??= { name: p.name, since: now() }; // those of keys that are gone
  if (former.lost !== null || Object.keys(former.again).length) await saveFormer();
  // The apps' folder as this device last left it (ui/still-sync.js, diffPacksState and diffOwn): what the
  // person changed since is told against this. packs: the packs and lists, own: app -> its own values.
  // made: the mark of the shared list.
  const markOf = (x) => (typeof x?.made === 'string' ? x.made : null);
  let base = { packs: saved?.base?.packs || null, own: isObj(saved?.base?.own) ? saved.base.own : {}, made: markOf(saved?.base) };
  const serial = lock();
  /** Written only when it is not what is there already. */
  const wrote = {};
  async function save(n, v) {
    const text = `${JSON.stringify(v, null, 1)}\n`;
    const h = sha256(text).toString('hex');
    if (wrote[n] === h) return;
    delete wrote[n];
    await writeAtomic(files[n], text, 0o600);
    wrote[n] = h;
  }
  const saveStore = () => save('store', { v: 4, device: me.id, seq: store.seq, clock: clock.state, pending: waiting.pending, need: waiting.need, since: waiting.since, checked, held, base, records: store.records });
  const savePeers = () => save('peers', { v: 3, device: me.id, peers });

  /** Each field change signed by this device: the others check it wherever it travels. */
  const sign = (message) => b64(C.sign(me.s, message));
  function signed(type, k, changes) {
    for (const [p, f] of Object.entries(changes)) f.sig = sign(S.fieldMessage(type, k, p, f));
    return changes;
  }
  const check = { signed: (pub, message, sig) => C.verify(unb64(pub), message, unb64(sig)), idOf: (x, s) => C.deviceIdOf(x, s) };

  /* ---------------------------------------------------------- one step

     Everything that touches the records or the apps' folder is one step, one
     at a time, always in this order:

       1  the folder is read; what the person changed goes into the records
       2  hear(): what another device said goes into the records
       3  after a Disconnect, its values are this device's own word, or gone
       4  the records are saved
       5  the folder gets what the records say; only then it counts as told

     A folder that cannot be read or written holds back 1, 3 and 5, never 2 and
     4: what this device answers for is on its disk, a Disconnect first of all.
     When 4 fails the step fails, and the other device is not told "taken".
     A stop between 4 and 5 is harmless: the folder still is what this device
     last left, so nothing in it reads as the person's change.

     Another device is heard only while its clock and this one agree
     (sameTime), and only then a wrong time here is put right (storeHeal).
     ahead: before the steps that wait. */
  const step = ({ first = () => {}, hear = null, confirm = [], then = () => {}, ahead = false } = {}) => serial(async () => {
    const state = await readFolder();
    const healed = !!hear && S.storeHeal(store, mark, clock, { now: now(), sign }) > 0;
    vouch();
    await first();
    if (state) tell(state);
    const uses = usesOf(state);
    const heard = hear ? hear(uses) : null;
    forgetRevoked();
    // Something left the records: everyone is asked for everything once more.
    const dropped = !!state && S.storeSettle(store, mark, { uses, sign }) > 0;
    if (dropped || healed) for (const p of Object.values(peers)) p.theirs = '';
    const joined = !!state && !!hear && tell(state, { join: true });
    const left = state && await bring(state, { confirm });
    const out = then({ all: !!heard && !heard.waiting && !dropped && !healed, received: heard?.changed || 0, more: joined || healed });
    try {
      await saveStore();
      await savePeers();
      if (left && await writeFolder(state, left.state)) { base = left.base; stuck.folder = null; await tidy(left.state); await saveStore(); }
      stuck.own = null;
    } catch (e) { stuck.own = whyNot(e); throw e; }
    return out;
  }, ahead);
  /* Why nothing goes on here, for the person: own: this device's own files cannot be written,
     folder: the apps' folder cannot be read or written ('list', 'lock', 'disk', 'files'), apps: those left out. */
  const stuck = { own: null, folder: null, apps: [] };
  const sameTime = (t) => { if (Math.abs(t - now()) > S.MAX_AHEAD_MS) throw bad('clock-off'); };

  /* ---------------------------------------------------------- devices */

  const revoked = () => S.countedDevices(store, mark).gone;
  /** Connected, and not Disconnected anywhere. */
  const known = (id) => own(peers, id) && !revoked().has(id);
  /**
   * What this device stands for, with the keys it has now: the devices it is connected to, with their
   * keys (the others take changes from those too), and those the person Disconnected here (with their
   * keys, so that also one who never met them knows whom it is about). Whatever is missing in the
   * records is said again: after new keys, a stop in the middle of them, or a lost store.
   * What is said about devices counts by being there, whenever it was said, so it moves no clock
   * (stamp(0)): what the folder holds untold is told after it, and with its own time.
   */
  function vouch() {
    const say = (type, k, p, v) => { if (!own(store.records[S.recordId(type, k)]?.fields, p)) S.storeMerge(store, type, k, signed(type, k, { [p]: { v, at: clock.stamp(0) } })); };
    for (const [id, p] of [...Object.entries(peers), ...Object.entries(former.shut)]) say(S.DEVICES, me.id, id, { x: p.x, s: p.s });
    for (const [id, d] of Object.entries(former.shut)) say(S.REVOKED, '', S.key('device', id), { name: d.name });
  }
  /** The person Disconnects this one here: kept apart from the keys, then the word itself. Saved by the caller, before the word counts. */
  function shutOut(id) {
    const { name, x, s } = peers[id];
    const p = S.key('device', id);
    const { [p]: f } = signed(S.REVOKED, '', { [p]: { v: { name }, at: clock.stamp(0) } });
    former.shut[id] = { name, x, s, at: f.at, sig: f.sig };
    return { [p]: f };
  }
  /** A device revoked anywhere is forgotten here: no session, no pairing, no changes from it. */
  function forgetRevoked() {
    for (const id of revoked()) {
      delete peers[id];
      outgoing.delete(id);
      for (const [sid, s] of sessions) if (s.peer === id) sessions.delete(sid);
    }
  }

  /* ---------------------------------------------------------- packs folder */

  const packsFile = packs && path.join(packs, 'state.json');
  const filesDir = packs && path.join(packs, 'files');
  const filePath = (sha) => path.join(filesDir, `${sha}.stillpack`);
  async function haveFiles() {
    try { return (await fsp.readdir(filesDir)).map((f) => /^([0-9a-f]{64})\.stillpack$/.exec(f)?.[1]).filter(Boolean); } catch { return []; }
  }
  /** Whether the pack files here take all the room they may. */
  async function filesFull() {
    let n = 0;
    for (const sha of await haveFiles()) n += (await fsp.stat(filePath(sha)).catch(() => null))?.size || 0;
    return n >= maxFiles;
  }
  const packsRecord = () => store.records[S.recordId(S.PACKS_STATE)]?.fields || {};
  /** The apps' folder as it is now, or null while it cannot be read. */
  async function readFolder() {
    if (!packs) return {};
    try {
      const got = await folder?.pull?.();
      if (got === false) { stuck.folder = folder.why || 'files'; return null; }
      const state = await readJson(packsFile, {});
      stuck.apps = unreadApps(state);
      changedAt = got?.at ?? { shared: (await fsp.stat(packsFile).catch(() => null))?.mtimeMs };
      return state;
    } catch (e) { log('packs folder', e.message); stuck.folder = e instanceof SyntaxError ? 'list' : whyNot(e); return null; }
  }
  /** When each list of the apps' folder was last written ({ shared, app: ... }): a change found in it was made then, however late it is found. */
  let changedAt = {};
  /** A stamp for each list, the oldest first, as no stamp is before one given already: name -> stamp. */
  function stamps(names) {
    const when = (n) => changedAt[n] ?? changedAt.shared ?? now();
    return Object.fromEntries([...names].sort((a, b) => when(a) - when(b)).map((n) => [n, clock.stamp(when(n))]));
  }
  /** next into the folder; whether it got there. */
  async function writeFolder(state, next) {
    if (!packs) return true;
    try {
      if (S.canonical(next) !== S.canonical(state)) await writeJson(packsFile, { v: 1, ...next });
      const there = await folder?.push?.() !== false;
      if (!there) stuck.folder = folder.why || 'files';
      return there;
    } catch (e) { log('packs folder', e.message); stuck.folder = whyNot(e); return false; }
  }

  /** A pack file, checked exactly as a dropped file is (the validator every app runs). */
  async function checkFile(bytes) {
    const engine = createPacks({ app: 'still', appName: 'Still', root: null, store: memoryStore(), approvals: memoryStore(), autoApply: false });
    try {
      const r = await engine.add(new Uint8Array(bytes), { source: 'sync' });
      if (!r.ok) return { refused: true };
      const { options } = JSON.parse(new TextDecoder().decode((await readZip(new Uint8Array(bytes))).get('still-pack.json')));
      return { id: r.id, fingerprint: r.fingerprint, modules: !!r.modules, options: (Array.isArray(options) ? options : []).map((o) => String(o?.key)) };
    } catch { return { refused: true }; }
  }
  /** Every file in packs/files/ checked once (the result is kept by sha256). */
  async function checkAll() {
    for (const sha of await haveFiles()) {
      if (checked[sha]) continue;
      const bytes = await fsp.readFile(filePath(sha)).catch(() => null);
      checked[sha] = bytes && sha256(bytes).toString('hex') === sha ? await checkFile(bytes) : { refused: true };
    }
  }
  /** A file from another device: kept only with the right bytes, only when it passes the check, and only when it is the pack a record says it is. */
  async function keepFile(sha, bytes) {
    if (sha256(bytes).toString('hex') !== sha) return false;
    const c = await checkFile(bytes);
    const right = !c.refused && (S.filesOf(packsRecord()).get(sha) || []).includes(c.id);
    checked[sha] = { ...c, ...(right ? { arrived: true } : c.refused ? {} : { other: true }) };
    if (right) await writeAtomic(filePath(sha), bytes);
    return right;
  }
  /**
   * Pack files stay while a record, an installed pack or an Undo names them, then they go, and with
   * them what is known about them. In the apps' folder only a file that sync brought is sync's to take away.
   */
  async function tidy(state) {
    if (!packs) return;
    const named = new Set([...S.filesOf(packsRecord()).keys(), ...[...Object.values(state.installed || {}), ...(state.removed || []).map((r) => r?.installed)].map((r) => r?.file)]);
    for (const sha of await haveFiles()) if (!named.has(sha)) await fsp.rm(filePath(sha), { force: true }).catch(() => {});
    const loose = Object.entries(checked).filter(([sha, c]) => c.arrived && !named.has(sha));
    const still = new Set(loose.length && folder?.tidy ? await folder.tidy(loose.map(([, c]) => c.fingerprint)).catch(() => loose.map(([, c]) => c.fingerprint)) : []);
    for (const [sha, c] of Object.entries(checked)) {
      if (!named.has(sha) && !(c.arrived && still.has(c.fingerprint)) && !(c.id && own(packsRecord(), S.key('pack', c.id)))) delete checked[sha];
    }
  }

  /** The apps here whose own values take part: [app, what the person set, ownOf(its contract)]. */
  const ownApps = (state) => Object.entries(isObj(state?.own) ? state.own : {})
    .filter(([app, user]) => S.isAppId(app) && isObj(user) && isObj(user.contract))
    .map(([app, user]) => [app, user, ownOf(user.contract)]).filter(([, , takes]) => takes);
  /** What something here uses: the apps here, by their contracts, and the packs this device has or had. */
  const usesOf = (state) => S.usesOf({
    contracts: Object.fromEntries(ownApps(state).map(([app, , takes]) => [app, takes])),
    lists: Object.keys(isObj(state?.apps) ? state.apps : {}),
    packs: Object.fromEntries(Object.values(checked).filter((c) => c.id && !c.other).map((c) => [c.id, c.options || []])),
    unread: unreadApps(state),
  });
  /** Apps here whose file cannot be read this time: what this device last left there still counts. */
  const unreadApps = (state) => (Array.isArray(state?.unread) ? state.unread : []);
  const unreadOwn = (state) => Object.fromEntries(unreadApps(state).filter((app) => own(base.own, app)).map((app) => [app, base.own[app]]));

  /** What the person changed in the folder, into the records. join: another device was heard, so what is fresh here joins. True when there was anything. */
  function tell(state, { join = false } = {}) {
    let told = false;
    const say = (type, k, changes) => { if (S.storeMerge(store, type, k, signed(type, k, changes)).changed.length) told = true; };
    // Another mark on a file (made): it started anew, and so does the list in it. Nothing was removed.
    const anew = ownApps(state).filter(([app, user]) => own(base.own, app) && base.own[app].made !== markOf(user)).map(([app]) => app);
    const made = markOf(state);
    if (base.made && made !== base.made) anew.push('shared'); // state.json, with what is installed. (A list from before there were marks gets its first one from any app: the same list.)
    const at = stamps(new Set(['shared', ...Object.keys(isObj(state.apps) ? state.apps : {}), ...Object.keys(isObj(state.own) ? state.own : {})]));
    const P = S.diffPacksState(packsRecord(), state, S.withoutLists(base.packs, anew), (path) => at[S.listOfPath(path)] ?? at.shared, { join });
    say(S.PACKS_STATE, '', P.changes);
    const mineNow = unreadOwn(state); // an app that is gone, or says no contract, is fresh when it comes back
    for (const [app, user, takes] of ownApps(state)) {
      const O = S.diffOwn(S.ownFields(store, app), user, base.own[app], at[app], { own: takes, join });
      mineNow[app] = O.base;
      for (const [path, f] of Object.entries(O.changes)) { const [type, k, p] = S.ownRecord(app, path); say(type, k, { [p]: f }); }
    }
    base = { packs: S.withLists(P.base, base.packs, unreadApps(state)), own: mineNow, made };
    return told;
  }

  /**
   * What the records say, for the folder: { state, base }. Modules are the
   * apps' business: packs/approvals.json is this device's own and sync never
   * reads it. A pack that arrived with modules is marked arrived in the folder
   * (folder.mjs): it counts at once, and the apps say that its code waits for
   * the person's yes here (still-packs.js).
   */
  async function bring(state, { confirm }) {
    if (!packs) return { state, base };
    await checkAll();
    const r = S.applyPacksState(packsRecord(), state, { lists: base.packs.lists, files: await haveFiles(), now: now(), confirm, held: held.ids, checked });
    waiting = { pending: r.pending, need: r.need, since: Object.fromEntries(r.need.map((sha) => [sha, own(waiting.since, sha) ? waiting.since[sha] : now()])) };
    const tomb = r.held.map((id) => packsRecord()[S.key('pack', id)]).find((f) => f?.gone);
    held = { ids: r.held, by: r.held.length ? S.parseStamp(tomb?.at)?.device || null : null };
    const mineNow = unreadOwn(state);
    for (const [app, user, takes] of ownApps(state)) {
      const o = S.applyOwn(S.ownFields(store, app), user, { own: takes, base: base.own[app] });
      r.state.own[app] = o.user;
      mineNow[app] = o.base;
    }
    return { state: r.state, base: { packs: S.withLists(r.base, base.packs, unreadApps(state)), own: mineNow, made: markOf(r.state) } };
  }

  /** Records from another device, by the rules of takeRecords (ui/still-sync.js). */
  const take = (records) => (uses) => {
    const got = S.takeRecords(store, mark, records, { now: now(), check, uses });
    if (got.newest) clock.receive(got.newest);
    return got;
  };

  /* ---------------------------------------------------------- pairing */

  // The device that shows "Connect a device" answers; the other one asks.
  // Several may ask at once, each in its own short slot; one code is on screen at a time.
  let pairing = null; // { until, fails, askers: Map(pid -> asker), shown: pid, onShow }

  const pairingOpen = () => pairing && pairing.until > now();
  async function remember(them, url, asked = false) {
    former.lost = null;
    for (const [id, a] of Object.entries(former.again)) if (id === them.id || a.name === them.name) delete former.again[id];
    delete former.leave[them.id];
    await saveFormer();
    // It answered at the address of one here: that one has new keys now, and its old ones answer no more.
    if (asked) for (const [id, p] of Object.entries(peers)) if (id !== them.id && p.url === peerUrl(url)) { delete peers[id]; outgoing.delete(id); }
    peers[them.id] = { name: String(them.name || 'Device').slice(0, 80), kind: String(them.kind || 'computer').slice(0, 20), x: them.x, s: them.s, url: peerUrl(url) || peerUrl(peers[them.id]?.url) || null, theirs: '', mine: '', lastSync: 0, paired: now() };
    return savePeers();
  }
  function expireAskers() {
    for (const [pid, a] of pairing.askers) {
      if (a.done || now() - a.last > (pairing.shown === pid ? SHOW_MS : ASK_MS)) {
        pairing.askers.delete(pid);
        if (pairing.shown === pid) pairing.shown = null;
      }
    }
  }

  /**
   * The signed words that a device is Disconnected, as records, for that device. The word there is may be
   * from one it Disconnected itself, whose word counts nothing there; so this device adds its own, now,
   * and the one of its former keys, which are the ones that device may know.
   */
  function proof(id) {
    const p = S.key('device', id);
    const f = store.records[S.recordId(S.REVOKED)]?.fields[p];
    if (!f) return [];
    const by = (at) => S.parseStamp(at)?.device;
    const was = former.shut[id];
    return [
      { v: f.v, at: f.at, sig: f.sig },
      ...(by(f.at) !== me.id ? [signed(S.REVOKED, '', { [p]: { v: f.v, at: clock.stamp(0) } })[p]] : []),
      ...(was && by(was.at) !== me.id && was.at !== f.at ? [{ v: { name: was.name }, at: was.at, sig: was.sig }] : []),
    ].map((x) => ({ type: S.REVOKED, key: '', fields: { [p]: x } }));
  }
  /** Signed words that devices are Disconnected, from one that is not in a sync: those this device can check count. */
  const words = (records) => (Array.isArray(records) ? records.slice(0, 8) : []).filter((r) => isObj(r) && r.type === S.REVOKED && r.key === '' && isObj(r.fields));
  const takeProof = (records) => S.takeRecords(store, mark, words(records), { now: now(), check });
  /**
   * Whether one it was connected to itself says so, also one the person Disconnected here: each on its own
   * then Disconnected the other. Not one Disconnected before this device got its keys: it never met these.
   */
  const crossed = (records) => {
    const p = S.key('device', me.id);
    const met = store.records[S.recordId(S.DEVICES, me.id)]?.fields || {};
    return words(records).some(({ fields: { [p]: f } }) => {
      const by = f && S.fieldOk(S.REVOKED, '', p, f) ? S.parseStamp(f.at).device : null;
      if (own(former.shut, by) && S.parseStamp(former.shut[by].at)?.device !== me.id) return false;
      return own(met, by) && typeof f.sig === 'string' && check.signed(met[by].v.s, S.fieldMessage(S.REVOKED, '', p, f), f.sig);
    });
  };
  /**
   * Another device says this one was Disconnected: only new keys can come back, which the person here
   * decides. They cost this device its connections, so while it has any the word must be a signed one,
   * by a device that counts or one this device was connected to itself. Any other word counts once the
   * two people compared the six digits (old in onPair and pair): then it is theirs, not the device's.
   */
  async function isOld(records) {
    await step({ ahead: true, first: () => { takeProof(records); } });
    return revoked().has(me.id) || !Object.keys(peers).length || crossed(records);
  }

  async function onPair(what, body) {
    if (!pairingOpen()) throw new PeerError(404, 'not-pairing');
    const p = pairing;
    expireAskers();
    if (what === 'hello') {
      if (p.askers.size >= ASKERS) throw new PeerError(429, 'busy');
      if (!key32(body.x) || !key32(body.s) || C.deviceIdOf(body.x, body.s) !== body.id) throw bad('bad-key');
      if (body.id === me.id) throw bad('self');
      const old = revoked().has(body.id) ? 'they-disconnected' : null;
      // old: it cannot check that word. Then the codes are compared for the word alone: nothing is connected by it.
      if (old && body.old !== true) throw new PeerError(403, 'disconnected').with({ records: proof(body.id) });
      const nR = crypto.randomBytes(16);
      const pid = b64(crypto.randomBytes(16));
      const them = { id: body.id, name: typeof body.name === 'string' ? body.name : 'Device', kind: typeof body.kind === 'string' ? body.kind : 'computer', x: body.x, s: body.s };
      p.askers.set(pid, { id: pid, them, url: peerUrl(body.url), nR, old, last: now() });
      return { pairing: pid, id: me.id, name: device.name, kind: device.kind, x: mine.x, s: mine.s, commit: b64(sha256(T('still-pair-commit', PROLOGUE, mine.x, mine.s, them.x, them.s, nR))) };
    }
    const c = typeof body.pairing === 'string' ? p.askers.get(body.pairing) : null;
    if (!c || c.done) throw new PeerError(410, 'gone');
    c.last = now();
    if (what === 'old') {
      if (!await isOld(body.records)) throw new PeerError(403, 'refused');
      if (pairing === p) { pairing = null; p.onOld?.(); }
      return { ok: true };
    }
    if (what === 'nonce') {
      if (c.nI) throw new PeerError(409, 'again');
      if (p.shown && p.shown !== c.id) throw new PeerError(409, 'busy');
      const nI = unb64(body.nonce);
      if (nI.length !== 16) throw bad('bad-nonce');
      if (body.old === true) c.old ||= 'disconnected'; // it says this device is Disconnected there, and this one could not check it
      c.nI = nI;
      c.code = pairCode(c.them, mine, c.nI, c.nR);
      c.k = hkdf(C.dh(me.x, unb64(c.them.x)), T('still-pair', PROLOGUE, ...[mine.x, c.them.x].sort()));
      c.transcript = T(PROLOGUE, c.them.x, c.them.s, mine.x, mine.s, c.nI, c.nR);
      p.shown = c.id;
      p.onShow?.({ code: c.code, id: c.them.id, name: c.them.name, kind: c.them.kind });
      return { nonce: b64(c.nR) };
    }
    if (what === 'confirm') {
      if (!c.code) throw new PeerError(409, 'early');
      if (!sameBytes(unb64(body.proof), confirmed(c.k, c.transcript, 'i', c.old))) {
        c.done = true;
        if (p.shown === c.id) p.shown = null;
        if (++p.fails >= 3) pairing = null;
        throw new PeerError(403, 'wrong-proof');
      }
      c.there = true;
      if (!c.here) return { status: 202, body: { waiting: true } };
      if (!c.old && !c.stored) await remember(c.them, c.url);
      c.done = true;
      if (pairing === p) pairing = null;
      if (c.old) p.onEnd?.(c.old, c.them.id);
      return { proof: b64(confirmed(c.k, c.transcript, 'r', c.old)) };
    }
    throw new PeerError(404, 'no-step');
  }

  /* ---------------------------------------------------------- sessions (Noise KK) */

  const sessions = new Map(); // server side: sid -> { peer, kIn, kOut, last, used }
  const outgoing = new Map(); // client side: peer id -> { sid, kOut, kIn, seq }
  const hellos = new Map(); // first handshake messages seen in the last 20 minutes: ephemeral key -> when

  /** Devices this one asked, whose person pressed Connect here: id -> their key. In that moment the other side may
      have finished already and sync at once, before this one has heard it. That is "busy", not "I do not know you". */
  const joining = new Map();
  const joins = (body) => {
    const x = body.to === me.id && typeof body.from === 'string' ? joining.get(body.from) : null;
    if (!x) return false;
    // Only to the one with those keys.
    try { new C.HandshakeKK({ initiator: false, prologue: PROLOGUE, s: me.x, rs: unb64(x) }).read(unb64(body.m)); return true; } catch { return false; }
  };

  function onSession(body) {
    if (!isObj(body) || body.v !== S.SYNC_PROTOCOL) throw bad('protocol');
    const them = typeof body.from === 'string' && known(body.from) && !revoked().has(me.id) ? peers[body.from] : null;
    if (!them || body.to !== me.id) {
      if (joins(body)) throw new PeerError(409, 'busy');
      const no = new PeerError(403, 'not-paired');
      // One that was Disconnected learns it here, not only when its person presses Connect.
      throw typeof body.from === 'string' && revoked().has(body.from) ? no.with({ records: proof(body.from) }) : no;
    }
    const m1 = unb64(body.m);
    if (m1.length < 48 || m1.length > 1024) throw bad();
    for (const [e, t] of hellos) if (now() - t > 2 * S.MAX_AHEAD_MS) hellos.delete(e);
    const seen = m1.subarray(0, 32).toString('hex');
    if (hellos.has(seen)) throw new PeerError(403, 'replay');
    if (hellos.size >= HELLOS_MAX) throw new PeerError(503, 'busy');
    const hs = new C.HandshakeKK({ initiator: false, prologue: PROLOGUE, s: me.x, rs: unb64(them.x) });
    let hello;
    try { hello = JSON.parse(hs.read(m1).toString()); } catch { throw new PeerError(403, 'not-paired'); }
    hellos.set(seen, now());
    const t = Number(hello?.t);
    if (!Number.isFinite(t) || Math.abs(t - now()) > S.MAX_AHEAD_MS) { apart.add(body.from); throw bad('clock-off'); }
    const sid = b64(crypto.randomBytes(16));
    const m2 = hs.write(Buffer.from(JSON.stringify({ session: sid })));
    const { send, receive } = hs.split();
    for (const [k, s] of sessions) if (now() - s.used > SESSION_IDLE_MS) sessions.delete(k);
    const theirs = [...sessions].filter(([, s]) => s.peer === body.from);
    if (theirs.length >= SESSIONS_PER_PEER) sessions.delete(theirs[0][0]);
    if (sessions.size >= SESSIONS_MAX) sessions.delete(sessions.keys().next().value);
    sessions.set(sid, { peer: body.from, kIn: receive.k, kOut: send.k, last: 0, used: now() });
    return { m: b64(m2) };
  }

  /** Devices that asked while their clock and this one were apart: a phone's wrong clock shows here too. */
  const apart = new Set();

  /** A new session with a device: { sid, kOut, kIn, seq }. */
  async function connect(id, them, who = me) {
    const url = peerUrl(them?.url);
    if (!url) throw new PeerError(404, 'no-address');
    const hs = new C.HandshakeKK({ initiator: true, prologue: PROLOGUE, s: who.x, rs: unb64(them.x) });
    const m1 = hs.write(Buffer.from(JSON.stringify({ t: now() })));
    const res = await post(url, 'session', { v: S.SYNC_PROTOCOL, from: who.id, to: id, m: b64(m1) });
    let ready;
    try { ready = JSON.parse(hs.read(unb64(res.m)).toString()); } catch { throw new PeerError(403, 'not-them'); }
    if (typeof ready?.session !== 'string') throw new PeerError(403, 'not-them');
    const { send, receive } = hs.split();
    return { sid: ready.session, kOut: send.k, kIn: receive.k, seq: 0 };
  }

  /** A sealed request in a session: { status, body }, or null when the other side no longer has the session. */
  async function send(them, s, route, body, { raw = false } = {}) {
    const method = 'POST';
    const seq = ++s.seq;
    const plain = body === undefined ? Buffer.alloc(0) : Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
    const res = await fetch(`${peerUrl(them.url)}${API}/${route}`, {
      method, headers: { 'content-type': 'application/octet-stream', 'still-session': s.sid, 'still-seq': String(seq) },
      body: seal(s.kOut, seq, T('still-req', method, `${API}/${route}`, s.sid), plain), redirect: 'error',
      signal: AbortSignal.timeout(route === 'disconnect' ? WORD_MS : LOAD_MS),
    });
    const bytes = await readAll(res, (raw ? MAX_FILE : MAX_JSON) + 64);
    if (res.status === 401) return null;
    if (res.status === 429) throw new PeerError(429, 'busy');
    let out;
    try { out = open(s.kIn, seq, T('still-res', method, `${API}/${route}`, s.sid, res.status), bytes); } catch { throw new PeerError(502, 'not-sealed', `${res.status} ${bytes.toString().slice(0, 200)}`); }
    return { status: res.status, body: raw ? out : (out.length ? S.parseJson(out.toString()) : null) };
  }
  /** The same to a connected device, in the session there is or a new one. body: an object (JSON) or a Buffer. */
  async function call(id, route, body, opts) {
    for (const fresh of [false, true]) {
      stillKnown(id);
      const them = peers[id];
      if (fresh) outgoing.delete(id);
      const s = outgoing.get(id) || await connect(id, them);
      if (known(id)) outgoing.set(id, s);
      const r = await send(them, s, route, body, opts);
      if (r) return r;
    }
    throw new PeerError(401, 'session');
  }

  /* ---------------------------------------------------------- sync */

  /**
   * Sync with one connected device, both ways: records, then the pack files
   * either side lacks. Each side counts what it takes in (seq); the one that
   * takes says how far it got (have), so nothing it could not take is ever
   * counted as taken: it comes again.
   *
   *   asks:    { t, since, from, seq, records }   records: this side's from..seq
   *   answers: { t, have, seq, records, want }    records: its since..seq
   *
   * since, from, seq and have are cursors (still-sync.js), t is the time there:
   * more than ten minutes apart, and nothing is said or taken (clock-off).
   */
  async function sync(id) {
    for (let last = false; ; last = true) {
      try { return await exchangeWith(id); } catch (e) {
        // Asleep between a question and its answer: the times are apart, the clocks are not. Once more tells.
        if (e.code === 'clock-off' && !last) continue;
        if (e.code === 'not-paired' && e.said?.records) {
          await step({ ahead: true, first: () => { takeProof(e.said.records); } });
          if (revoked().has(me.id)) throw new PeerError(403, 'disconnected');
        }
        throw e;
      }
    }
  }
  async function exchangeWith(id, round = 1) {
    if (revoked().has(me.id)) throw new PeerError(403, 'disconnected');
    if (!own(peers, id)) throw new PeerError(404, 'not-paired');
    const out = await step({ then: () => {
      const from = S.seqOf(store, peers[id].mine);
      return { t: now(), since: peers[id].theirs, from: S.cursorOf(store, from), seq: S.cursorOf(store), records: S.changesSince(store, from) };
    } });
    // The lock is never held across the network: two peers syncing each other at once would wait forever.
    const r = await call(id, 'exchange', out);
    if (r.status !== 200) throw new PeerError(r.status, r.body?.error || 'exchange');
    const res = exchangeBody(r.body);
    sameTime(res.t);
    const { received, again } = await step({ hear: (uses) => { stillKnown(id); return take(res.records)(uses); }, then: ({ all, received: n, more }) => {
      const p = peers[id];
      if (p) {
        p.mine = res.have;
        if (all && p.theirs === out.since) p.theirs = res.seq;
        p.lastSync = now();
        apart.delete(id);
      }
      return { received: n, again: !!p && round < ROUNDS && (more || S.seqOf(store, res.have) < S.seqOf(store, out.from)) };
    } });
    const sent = out.records.reduce((n, x) => n + Object.keys(x.fields).length, 0);
    if (!known(id)) return { sent, received, files: { got: 0, gave: 0 } }; // Disconnected in this very exchange
    if (again) {
      const then = await exchangeWith(id, round + 1);
      return { ...then, sent: sent + then.sent, received: received + then.received };
    }
    // Files: fetch what this device lacks, hand over what the peer asked for.
    let got = 0, gave = 0;
    const until = Date.now() + FILES_MS;
    for (const sha of [...waiting.need]) {
      if (Date.now() > until || await filesFull()) break;
      const r2 = await call(id, `file/get/${sha}`, undefined, { raw: true });
      if (r2.status !== 200) continue;
      if (await keepFile(sha, r2.body)) got++; // never kept: the wrong bytes, or a file that fails the check
    }
    for (const sha of Array.isArray(r.body.want) ? new Set(r.body.want.filter((s) => SHA.test(s))) : []) {
      if (Date.now() > until) break;
      const bytes = await fsp.readFile(filePath(sha)).catch(() => null);
      if (!bytes) continue;
      const r2 = await call(id, `file/put/${sha}`, bytes);
      if (r2.status === 200) gave++;
    }
    if (got) await step();
    return { sent, received, files: { got, gave } };
  }
  /** Asked again once this device has the lock: a Disconnect may have come first. */
  const stillKnown = (id) => { if (!known(id)) throw new PeerError(403, 'not-paired'); };

  function onExchange(from, body) {
    const ex = exchangeBody(body);
    try { sameTime(ex.t); } catch (e) { apart.add(from); throw e; }
    apart.delete(from);
    return step({ hear: (uses) => { stillKnown(from); return take(ex.records)(uses); }, then: ({ all }) => {
      const p = peers[from];
      if (!p) return null; // Disconnected in this very exchange: said by handle
      if (all && S.reaches(p.theirs, ex.from)) p.theirs = ex.seq;
      p.lastSync = now();
      heard?.(from);
      const sentHere = new Set(ex.records.flatMap((r) => Object.entries(r.fields).map(([p2, f]) => `${r.type}|${r.key}|${p2}|${f?.at}`)));
      const records = S.changesSince(store, S.seqOf(store, ex.since), { skip: (type, k, p2, f) => sentHere.has(`${type}|${k}|${p2}|${f.at}`) });
      return { t: now(), have: p.theirs, seq: S.cursorOf(store), records, want: [...waiting.need] };
    } });
  }

  async function onFile(how, sha, bytes) {
    if (!SHA.test(sha) || !packs) throw new PeerError(404, 'no-file');
    if (how === 'get') {
      try { return { raw: await fsp.readFile(filePath(sha)) }; } catch { throw new PeerError(404, 'no-file'); }
    }
    // Only a file this device is waiting for, only with the right bytes, only one that passes the check.
    if (!waiting.need.includes(sha)) throw new PeerError(409, 'not-needed');
    if (await filesFull()) throw new PeerError(507, 'full');
    if (sha256(bytes).toString('hex') !== sha) throw bad('wrong-bytes');
    const kept = await keepFile(sha, bytes);
    await step();
    if (!kept) throw new PeerError(422, 'not-a-pack');
    return { ok: true };
  }

  /* ---------------------------------------------------------- HTTP */

  async function post(url, route, body) {
    const res = await fetch(`${url}${API}/${route}`, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(WORD_MS), headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    let out;
    try { out = S.parseJson((await readAll(res, 64 * 1024)).toString()); } catch { /* no word of a Still device */ }
    if (!isObj(out)) out = {};
    if (!res.ok && res.status !== 202) throw new PeerError(res.status, out.error || 'refused').with(out);
    return Object.assign(out, { status: res.status });
  }

  const json = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
  const mediaType = (req) => String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  /** The Host a request may name: this listener on 127.0.0.1, or the tailnet name `tailscale serve` uses (hosts). */
  const hostOk = (req) => {
    const h = String(req.headers.host || '').toLowerCase();
    const port = server?.address()?.port;
    return hosts.map((x) => String(x).toLowerCase()).includes(h) || (!!port && LOOPBACK_NAMES.map((n) => `${n.includes(':') && !n.startsWith('[') ? `[${n}]` : n}:${port}`).includes(h));
  };

  async function handle(req, res) {
    // Never a browser: pages send an Origin, and a body a page can send without asking first
    // (text/plain, a form, or no type at all) is refused, so no page can reach this.
    if (req.headers.origin !== undefined) { req.resume(); return json(res, 403, { error: 'browser' }); }
    if (!hostOk(req)) { req.resume(); return json(res, 403, { error: 'host' }); }
    if (!allow(req)) { req.resume(); return json(res, 403, { error: 'not-allowed' }); }
    const url = new URL(req.url, 'http://still.invalid');
    const route = url.pathname.startsWith(`${API}/`) ? url.pathname.slice(API.length + 1) : null;
    if (route === null) { req.resume(); return json(res, 404, { error: 'no-route' }); }
    // Open steps: hello (says nothing about who this is), pairing, session.
    if (route === 'hello' && req.method === 'GET') return json(res, 200, { still: 'sync', protocol: S.SYNC_PROTOCOL, suite: C.SUITE });
    if (req.method !== 'POST') { req.resume(); return json(res, 405, { error: 'post' }); }
    if (route.startsWith('pair/') || route === 'session') {
      if (mediaType(req) !== 'application/json') { req.resume(); return json(res, 415, { error: 'json' }); }
      try {
        const body = parseJson(await readBody(req, 64 * 1024));
        if (!isObj(body)) throw bad();
        const out = route === 'session' ? onSession(body) : await onPair(route.slice(5), body);
        return json(res, out.status || 200, out.body || out);
      } catch (e) { return json(res, e instanceof PeerError ? e.status : 400, { ...(e.said || {}), error: e.code || 'bad-request' }); }
    }
    // Everything else is sealed inside a session.
    if (mediaType(req) !== 'application/octet-stream') { req.resume(); return json(res, 415, { error: 'sealed' }); }
    const sid = String(req.headers['still-session'] || '');
    const s = sessions.get(sid);
    const seq = Number(req.headers['still-seq']);
    if (!s || !Number.isSafeInteger(seq) || seq <= s.last || now() - s.used > SESSION_IDLE_MS || !own(peers, s.peer)) {
      req.resume();
      return json(res, 401, { error: 'session' });
    }
    // One request at a time from each device, until its answer is out: so no device makes the others wait, or fills the memory. A Disconnect is always heard.
    if (route !== 'disconnect') {
      if (busy.has(s.peer)) { req.resume(); return json(res, 429, { error: 'busy' }); }
      const id = s.peer;
      busy.add(id);
      const late = setTimeout(() => res.destroy(), 2 * LOAD_MS);
      late.unref?.();
      res.once('close', () => { clearTimeout(late); busy.delete(id); });
    }
    let plain;
    try { plain = open(s.kIn, seq, T('still-req', req.method, url.pathname, sid), await readBody(req, route === 'exchange' ? MAX_JSON : route === 'disconnect' ? 64 * 1024 : MAX_FILE + 64)); }
    catch { return json(res, 401, { error: 'session' }); }
    // Its body may have taken a while: meanwhile the device may have been Disconnected, or this request answered already.
    if (sessions.get(sid) !== s || seq <= s.last || !known(s.peer)) return json(res, 401, { error: 'session' });
    s.last = seq;
    s.used = now();
    let status = 200, out;
    try {
      const file = /^file\/(get|put)\/(.+)$/.exec(route);
      if (route === 'exchange') out = await onExchange(s.peer, parseJson(plain));
      else if (file) out = await onFile(file[1], file[2], plain);
      else if (route === 'disconnect') { await left(s.peer, parseJson(plain)); out = { ok: true }; }
      else throw new PeerError(404, 'no-route');
    } catch (e) { status = e instanceof PeerError ? e.status : 500; out = { error: e.code || 'failed' }; }
    if (route !== 'disconnect' && !known(s.peer)) return json(res, 401, { error: 'session' }); // Disconnected while this was worked out
    const bytes = out?.raw ? out.raw : Buffer.from(JSON.stringify(out));
    res.writeHead(status, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(seal(s.kOut, seq, T('still-res', req.method, url.pathname, sid, status), bytes));
  }

  const busy = new Set(); // devices with a request in work
  /** Another device forgets this one: so does this one. With the signed Disconnect this device knows that its keys count nowhere any more. */
  const left = (id, body) => step({ ahead: true, first: () => {
    takeProof(body?.records);
    delete peers[id];
    outgoing.delete(id);
    for (const [sid, s] of sessions) if (s.peer === id) sessions.delete(sid);
  } });

  let server = null;
  // From a stop in the middle: what this device stands for counts before anybody asks.
  vouch();
  forgetRevoked();

  const peer = {
    get id() { return me.id; },
    get name() { return device.name; },
    /** This device's public keys: { x (X25519), s (Ed25519) }. */
    get keys() { return { ...mine }; },
    get url() { return server ? `http://${server.address().address.includes(':') ? `[${server.address().address}]` : server.address().address}:${server.address().port}` : null; },
    /** The records as they are (for checks and Still Manager). */
    get store() { return store; },
    get waiting() { return { ...waiting }; },
    /** Removals held for the person: { ids, by } ("3 packs were removed on Space Station. Remove them here too?"). */
    get held() { return { ids: [...held.ids], by: held.by }; },
    /** Devices Disconnected anywhere: never synced with again. */
    get revoked() { return [...revoked()].sort(); },
    /** This device was Disconnected on another one: only new keys (renew) can connect it again. */
    get disconnected() { return revoked().has(me.id); },
    /** Devices that need Connect again since this one got new keys, by name. */
    get again() { return Object.values(former.again).filter((a) => now() - a.since < LEAVE_MS).map((a) => a.name); },
    /** The connections were lost with a broken file: nothing is connected until the next Connect. */
    get lost() { return former.lost !== null && now() - former.lost < LEAVE_MS; },
    /** Pack files wait because those of other devices take all the room here. */
    async full() { return waiting.need.length > 0 && filesFull(); },
    /**
     * Why sync stands still here, for the person: [{ why, app }]. list: the shared list is damaged,
     * lock: another program holds the folder, disk: it is full, files: it cannot be written,
     * app: that app's file is damaged, so it is left out.
     */
    get trouble() { return [...new Set([stuck.own, stuck.folder].filter(Boolean))].map((why) => ({ why })).concat(stuck.apps.map((app) => ({ why: 'app', app }))); },
    /** Packs whose file came from no device though they were asked since: they would wait for good. */
    async missing() {
      if (!waiting.need.length || await filesFull()) return [];
      const named = S.filesOf(packsRecord());
      const late = waiting.need.filter((sha) => Object.values(peers).some((p) => p.lastSync > waiting.since[sha] + MISSING_MS));
      return [...new Set(late.flatMap((sha) => named.get(sha) || []))].sort();
    },
    /** The person gives such a pack up: removed everywhere, as any other. */
    async removeMissing(id) {
      if (!(await peer.missing()).includes(id)) return false;
      await step({ first: () => { const p = S.key('pack', id); S.storeMerge(store, S.PACKS_STATE, '', signed(S.PACKS_STATE, '', { [p]: { gone: true, at: clock.stamp() } })); }, confirm: [id] });
      return true;
    },
    /** An app changed its folder: what the person changed is told now, with its time, whoever is in reach. */
    note: () => step(),
    /** reachable: false for a device that only asks (a phone: no address, it never listens). */
    peers: () => Object.entries(peers).map(([id, p]) => ({ id, name: p.name, kind: p.kind, lastSync: p.lastSync, reachable: !!peerUrl(p.url), ...(apart.has(id) ? { apart: true } : {}) })),

    /** The person's answer to held removals: remove them here too (with Undo), or keep them (everywhere again). */
    async answerHeld(remove) {
      const ids = [...held.ids];
      if (!ids.length) return false;
      // Kept: as if they were new here, so all of them is said again.
      await step(remove ? { confirm: ids } : { first: () => { if (base.packs) base.packs = S.forgetPacks(base.packs, ids); } });
      return true;
    },

    /** Listen on this computer only; `tailscale serve` puts the port on the tailnet. There is no plain local network mode. */
    async listen({ host = '127.0.0.1', port = 0 } = {}) {
      if (!LOOPBACK_NAMES.includes(host)) throw new Error('Tailscale only: listen on 127.0.0.1 and put the port on the tailnet with tailscale serve');
      server = http.createServer({ requestTimeout: LOAD_MS }, (req, res) => { handle(req, res).catch(() => { if (!res.headersSent) json(res, 500, { error: 'failed' }); }); });
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, resolve); });
      return peer.url;
    },
    async close() { if (server) await new Promise((r) => { server.close(r); server.closeAllConnections?.(); }); server = null; },

    /** Show "Connect a device" for two minutes. onShow({ code, name }) when an asker's code is ready; onOld() when the asker knows this device as Disconnected; onEnd(why, id) when both people compared the codes and one of the two is: 'disconnected' (this one) or 'they-disconnected'. */
    openPairing({ onShow, onOld, onEnd } = {}) { pairing = { until: now() + PAIR_MS, fails: 0, askers: new Map(), shown: null, onOld, onEnd, onShow: onShow || ((x) => peer.onPairing?.(x)) }; },
    closePairing() { pairing = null; },
    /** The person compared the code and pressed Connect (true) or Cancel (false). */
    async confirmPairing(yes) {
      if (!pairingOpen()) return false;
      expireAskers();
      const c = pairing.shown ? pairing.askers.get(pairing.shown) : null;
      if (!c?.code || c.done) return false;
      if (!yes) { c.done = true; pairing = null; return false; }
      c.here = true;
      // The other side's proof is already checked: keep it now; its next ask gets this side's proof.
      if (c.there && !c.old) { c.stored = true; await remember(c.them, c.url); }
      return true;
    },

    /** Ask a device showing "Connect a device" at url. Returns its code and confirm() / cancel(). */
    async pair(address) {
      const url = peerUrl(address);
      if (!url) throw bad('bad-address');
      if (peer.disconnected) throw new PeerError(403, 'disconnected');
      const hi = { id: me.id, name: device.name, kind: device.kind, x: mine.x, s: mine.s, url: (typeof advertise === 'function' ? advertise() : advertise) || peer.url };
      // That one of the two is Disconnected is only ever this device's own finding: checked here, or said by the one whose code the people compared.
      // Said by an answer alone, at whatever step, it is a no like any other, as it would cost this device its connections.
      const say = (step, body) => post(url, `pair/${step}`, body).catch((e) => { throw ['disconnected', 'they-disconnected'].includes(e.code) ? new PeerError(403, 'refused') : e; });
      // old: that word, which this device (disconnected) or the other one cannot check: the people compare the codes for it alone.
      let old = null;
      const hello = await post(url, 'pair/hello', hi).catch(async (e) => {
        if (e.code !== 'disconnected' || await isOld(e.said.records)) throw e;
        old = 'disconnected';
        return say('hello', { ...hi, old: true });
      });
      if (!key32(hello.x) || !key32(hello.s) || C.deviceIdOf(hello.x, hello.s) !== hello.id) throw bad('bad-key');
      if (revoked().has(hello.id)) { // the other one needs new keys: it is told, and its person decides
        const taken = await post(url, 'pair/old', { pairing: hello.pairing, records: proof(hello.id) }).then(() => true, (e) => e.code !== 'refused');
        if (taken) throw new PeerError(403, 'they-disconnected');
        old = 'they-disconnected';
      }
      const nI = crypto.randomBytes(16);
      const { nonce } = await say('nonce', { pairing: hello.pairing, nonce: b64(nI), ...(old === 'they-disconnected' ? { old: true } : {}) });
      const nR = unb64(nonce);
      if (!sameBytes(sha256(T('still-pair-commit', PROLOGUE, hello.x, hello.s, mine.x, mine.s, nR)), unb64(hello.commit))) throw new PeerError(403, 'commit');
      const them = { id: hello.id, name: hello.name, kind: hello.kind, x: hello.x, s: hello.s };
      const k = hkdf(C.dh(me.x, unb64(them.x)), T('still-pair', PROLOGUE, ...[mine.x, them.x].sort()));
      const transcript = T(PROLOGUE, mine.x, mine.s, them.x, them.s, nI, nR);
      let cancelled = false;
      return {
        code: pairCode(mine, them, nI, nR), id: them.id, name: them.name, kind: them.kind,
        cancel() { cancelled = true; },
        /** After the person pressed Connect here: waits up to two minutes for the other side. */
        async confirm({ every = 250, within = PAIR_MS } = {}) {
          const until = Date.now() + within;
          const proof = b64(confirmed(k, transcript, 'i', old));
          if (!old) joining.set(them.id, them.x);
          try {
            for (;;) {
              if (cancelled) throw new PeerError(410, 'cancelled');
              const r = await say('confirm', { pairing: hello.pairing, proof });
              if (r.status === 200) {
                if (!sameBytes(unb64(r.proof), confirmed(k, transcript, 'r', old))) throw new PeerError(403, 'not-them');
                if (old) throw new PeerError(403, old);
                await remember(them, url, true);
                return peer.peers().find((p) => p.id === them.id);
              }
              if (Date.now() > until) throw new PeerError(408, 'timeout');
              await new Promise((r2) => setTimeout(r2, every));
            }
          } finally { joining.delete(them.id); }
        },
      };
    },

    sync,
    /**
     * Disconnect: a signed revocation that reaches every device at their next
     * sync (a lost phone is shut out everywhere), and the device is forgotten
     * here, with every session it has. Only then it is told, when it can be
     * reached. A Disconnected device needs a new key to be connected again.
     */
    async disconnect(id) {
      if (!own(peers, id) || id === me.id) return false;
      const them = { ...peers[id] };
      const s = outgoing.get(id);
      await step({ ahead: true, first: async () => {
        if (!own(peers, id)) return; // meanwhile, by another
        const word = shutOut(id);
        await saveFormer(); // first: a stop after this loses nothing, vouch says it
        S.storeMerge(store, S.REVOKED, '', word);
      } });
      try { await send(them, s || await connect(id, them), 'disconnect', { records: proof(id) }); } catch { /* gone or off: forgotten here anyway */ }
      return true;
    },
    /**
     * New keys and no records: a device Disconnected elsewhere starts again as a new one. The others
     * know only the old keys: they need Connect again too (again), and tellFormer tells each to
     * drop the old entry. What is in the apps' folder stays, and joins at the next sync. What stays too:
     * the Disconnects the person made here (shut), said again with the new keys. out: more of them,
     * not done yet. Never those of others: one that is gone may have Disconnected good devices.
     */
    renew: ({ out = [] } = {}) => serial(async () => {
      for (const id of out) if (known(id)) {
        shutOut(id);
        if (peerUrl(peers[id].url)) former.leave[id] = { as: me.id, x: peers[id].x, s: peers[id].s, url: peers[id].url, since: now() };
        delete peers[id];
      }
      for (const [id, p] of Object.entries(peers)) {
        former.again[id] = { name: p.name, since: now() };
        if (peerUrl(p.url)) former.leave[id] = { as: me.id, x: p.x, s: p.s, url: p.url, since: now() };
      }
      former.keys[me.id] = device;
      await saveFormer(); // first: a stop after this loses nobody
      await newKeys(); // the switch: what belongs to the old keys counts no more
      for (const id of Object.keys(peers)) delete peers[id];
      sessions.clear(); outgoing.clear(); apart.clear(); pairing = null;
      Object.assign(store, S.emptyStore(countId()));
      clock = S.createClock(me.id, { now });
      vouch();
      base = { packs: null, own: {} };
      waiting = { pending: [], need: [], since: {} };
      held = { ids: [], by: null };
      await saveStore();
      await savePeers();
    }, true),
    /** Each device that knew the old keys drops them. One that does not answer is tried again at the next call, for 30 days. */
    async tellFormer() {
      for (const [id, l] of Object.entries(former.leave)) {
        const done = async () => { if (former.leave[id] === l) { delete former.leave[id]; await saveFormer(); } };
        if (now() - l.since > LEAVE_MS || !former.keys[l.as]) { await done(); continue; }
        try {
          const r = await send(l, await connect(id, l, C.loadIdentity(former.keys[l.as])), 'disconnect', { records: proof(id) }); // those the person Disconnected get the word of it
          if (r?.status === 200) await done();
        } catch (e) { if (e.status === 403 && e.code === 'not-paired') await done(); }
      }
    },
    /** For checks: a raw request inside the session, to prove replays and changed bytes are refused. */
    _session: (id) => outgoing.get(id),
    /** For checks: fields signed by this device, as a device gone bad could send them. */
    _sign: (type, k, changes) => signed(type, k, changes),
    /** For checks: how many sessions and remembered handshakes this side holds. */
    _tables: () => ({ sessions: sessions.size, hellos: hellos.size }),
  };
  return peer;
}

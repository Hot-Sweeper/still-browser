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
import { createPacks, memoryStore, ownOf } from '../still-packs.js';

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
const MAX_JSON = 16 * 1024 * 1024;
const MAX_FILE = 26 * 1024 * 1024; // a pack is at most 25 MB (PACK-FORMAT.md)
const MAX_RECORDS = 10000;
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
async function writeAtomic(file, data, mode) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  await fsp.writeFile(tmp, data, mode ? { mode } : undefined);
  await fsp.rename(tmp, file);
}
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
}
const bad = (code = 'bad-request') => new PeerError(400, code);
function parseJson(buf) { try { return JSON.parse(buf.toString() || '{}'); } catch { throw bad(); } }

/** An exchange as it must arrive; anything else is a 400, never a 500. */
function exchangeBody(b) {
  if (!isObj(b) || (b.records !== undefined && !Array.isArray(b.records))) throw bad();
  const records = b.records || [];
  if (records.length > MAX_RECORDS) throw bad();
  for (const r of records) if (!isObj(r) || typeof r.type !== 'string' || typeof r.key !== 'string' || !isObj(r.fields)) throw bad();
  if (b.keys !== undefined && !isObj(b.keys)) throw bad();
  const since = b.since === undefined ? 0 : Number(b.since);
  if (!Number.isSafeInteger(since) || since < 0) throw bad();
  return { records, keys: b.keys || {}, since };
}

/** One thing at a time on the records and the packs folder. */
function lock() {
  let tail = Promise.resolve();
  return (fn) => { const run = tail.then(fn, fn); tail = run.catch(() => {}); return run; };
}

/* ------------------------------------------------------------------ the peer */

/**
 * advertise: the address other devices keep for this one (its tailnet name
 * behind `tailscale serve`), or a function giving it; this listener's own
 * address when not given.
 * folder: { pull(), push(), dirty } around every step that reads or writes the
 * packs folder, under the peer's own lock (sync/folder.mjs bridges the apps'
 * shared folder this way).
 *
 * state.json may hold own: { app: { settings, layout, arrange, gestures, contract } },
 * what the person set in each app and what that app's contract takes of it.
 */
export async function openPeer({ dir, packs, name = 'Still', kind = 'computer', now = Date.now, allow = gates.loopback, hosts = [], advertise = null, folder = null } = {}) {
  if (!dir) throw new Error('openPeer needs a folder for its key and records');
  await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
  const files = { device: path.join(dir, 'device.json'), peers: path.join(dir, 'peers.json'), store: path.join(dir, 'store.json') };

  // Identity: an X25519 key (Noise) and an Ed25519 key (signatures); the id covers both.
  let device = await readJson(files.device, null);
  if (device?.v !== 2) {
    device = { v: 2, name, kind, ...C.newIdentity() };
    device.id = C.deviceIdOf(device.x, device.s);
    await writeJson(files.device, device, 0o600);
  }
  const me = C.loadIdentity(device);
  if (me.id !== device.id) throw new Error('device.json does not match its keys');
  const mine = { x: device.x, s: device.s };

  const peers = await readJson(files.peers, {}); // id -> { name, kind, x, s, url, theirs, mine, lastSync, paired }
  const saved = await readJson(files.store, null);
  const store = saved?.records ? { seq: saved.seq, records: saved.records } : S.emptyStore();
  // Keys of devices whose changes this one keeps or relays: id -> { x, s }.
  const keys = isObj(saved?.keys) ? saved.keys : {};
  const clock = S.createClock(device.id, { now, state: saved?.clock });
  let waiting = { pending: saved?.pending || [], need: saved?.need || [] };
  let lastSync = saved?.lastSync || 0;
  // What this device found checking each pack file as if dropped: sha256 -> { id, fingerprint, modules } or { refused }.
  const checked = saved?.checked || {};
  // Removals waiting for the person (more than two at once).
  let held = saved?.held || { ids: [], by: null };
  // Packs an older service locked off here: their on is left alone until the next apply writes the records' on.
  let locked = saved?.locked || [];
  // Each app's own values as this device last left them (ui/still-sync.js, diffOwn): app -> base.
  let ownBase = isObj(saved?.own) ? saved.own : {};
  // The same after what is being applied now: it counts once that reached the folder.
  let ownNext = null;
  const serial = lock();
  /** One step on the packs folder: the bridge brings it in first and takes it out after. */
  const onFolder = (fn) => serial(async () => {
    await folder?.pull?.();
    ownNext = null;
    const out = await fn();
    await folder?.push?.();
    if (ownNext) ownBase = ownNext;
    // Only now, with the folder written: kept earlier, a stop in between would read the folder's
    // old values as the person's newest change. A folder that stayed busy is tried again first.
    if (!folder?.dirty) { await saveStore(); await savePeers(); }
    return out;
  });
  const saveStore = () => writeJson(files.store, { v: 2, seq: store.seq, clock: clock.state, lastSync, pending: waiting.pending, need: waiting.need, checked, held, locked, own: ownBase, keys, records: store.records }, 0o600);
  const savePeers = () => writeJson(files.peers, peers, 0o600);

  /** Each field change signed by this device: the others check it wherever it travels. */
  function signed(type, k, changes) {
    for (const [p, f] of Object.entries(changes)) f.sig = b64(C.sign(me.s, S.fieldMessage(type, k, p, f)));
    return changes;
  }

  /* ---------------------------------------------------------- revocations */

  const revokedRecord = () => store.records[S.recordId(S.REVOKED)]?.fields || {};
  const revoked = () => new Set(Object.entries(revokedRecord()).filter(([, f]) => !f.gone).map(([p]) => S.splitKey(p)[1]));
  /** A device revoked anywhere is forgotten here: no session, no pairing, no changes from it. */
  function forgetRevoked() {
    const gone = revoked();
    let changed = false;
    for (const id of gone) {
      if (own(peers, id)) { delete peers[id]; changed = true; }
      outgoing.delete(id);
      for (const [sid, s] of sessions) if (s.peer === id) sessions.delete(sid);
    }
    return changed;
  }

  /* ---------------------------------------------------------- packs folder */

  const packsFile = packs && path.join(packs, 'state.json');
  const filesDir = packs && path.join(packs, 'files');
  const filePath = (sha) => path.join(filesDir, `${sha}.stillpack`);
  async function haveFiles() {
    try { return (await fsp.readdir(filesDir)).map((f) => /^([0-9a-f]{64})\.stillpack$/.exec(f)?.[1]).filter(Boolean); } catch { return []; }
  }
  const packsRecord = () => store.records[S.recordId(S.PACKS_STATE)]?.fields || {};
  const leftAlone = () => ({ pending: waiting.pending, held: held.ids, locked });

  /** A pack file, checked exactly as a dropped file is (the validator every app runs). */
  async function checkFile(bytes) {
    const engine = createPacks({ app: 'still', appName: 'Still', root: null, store: memoryStore(), approvals: memoryStore(), autoApply: false });
    try {
      const r = await engine.add(new Uint8Array(bytes), { source: 'sync' });
      return r.ok ? { id: r.id, fingerprint: r.fingerprint, modules: !!r.modules } : { refused: true };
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
  /** A file from another device: kept only with the right bytes and only when it passes the check. */
  async function keepFile(sha, bytes) {
    if (sha256(bytes).toString('hex') !== sha) return false;
    const c = { ...await checkFile(bytes), arrived: true };
    checked[sha] = c;
    if (c.refused) return false;
    await writeAtomic(filePath(sha), bytes);
    return true;
  }
  /** This device's own changes to packs/state.json into the records. */
  async function refresh() {
    if (!packs) return;
    const state = await readJson(packsFile, null);
    if (!state) return;
    const changes = S.diffPacksState(packsRecord(), state, clock.stamp(), leftAlone());
    if (Object.keys(changes).length) S.storeMerge(store, S.PACKS_STATE, '', signed(S.PACKS_STATE, '', changes));
    refreshOwn(state);
  }

  /** The apps here whose own values take part: [app, what the person set, ownOf(its contract)]. */
  const ownApps = (state) => Object.entries(isObj(state?.own) ? state.own : {})
    .filter(([app, user]) => S.isAppId(app) && isObj(user) && isObj(user.contract))
    .map(([app, user]) => [app, user, ownOf(user.contract)]).filter(([, , takes]) => takes);

  /** What the person set in each app since the last time, into the records. join: true when that added something. */
  function refreshOwn(state, { join = false } = {}) {
    const next = {};
    let added = false;
    for (const [app, user, takes] of ownApps(state)) {
      const { changes, base } = S.diffOwn(S.ownFields(store, app), user, ownBase[app], clock.stamp(), { own: takes, join });
      next[app] = base;
      for (const [path, f] of Object.entries(changes)) {
        const [type, k, p] = S.ownRecord(app, path);
        S.storeMerge(store, type, k, signed(type, k, { [p]: f }));
        added = true;
      }
    }
    ownBase = next; // an app that is gone, or says no contract, is fresh when it comes back
    return added;
  }

  /** A device syncing for the first time: what the others have wins; only what is new here is added. */
  async function join() {
    if (!packs) return;
    const state = await readJson(packsFile, null);
    if (!state) return;
    const changes = S.diffPacksState(packsRecord(), state, clock.stamp(), { ...leftAlone(), join: true });
    if (Object.keys(changes).length) S.storeMerge(store, S.PACKS_STATE, '', signed(S.PACKS_STATE, '', changes));
  }

  /** The records back into packs/state.json, written only when something changed. heard: right after take(). True when own values here were new to the records. */
  async function applyPacks({ whole = false, confirm = [], heard = false } = {}) {
    if (!packs) return false;
    const before = await readJson(packsFile, {});
    await checkAll();
    // Modules are the apps' business: packs/approvals.json is this device's
    // own and sync never reads it. A pack that arrived with modules is marked
    // arrived in the folder (folder.mjs), and the apps keep it off until the
    // person approves it here (still-packs.js).
    const r = S.applyPacksState(packsRecord(), before, { files: await haveFiles(), whole, now: now(), confirm, checked, lock: false });
    waiting = { pending: r.pending, need: r.need };
    const tomb = r.held.map((id) => packsRecord()[S.key('pack', id)]).find((f) => f?.gone);
    held = { ids: r.held, by: r.held.length ? S.parseStamp(tomb?.at)?.device || null : null };
    locked = r.locked;
    // Each app's own values, only right after another device spoke: what is fresh here joins first.
    const added = heard && refreshOwn(before, { join: true });
    const left = { ...ownBase };
    if (heard) for (const [app, user, takes] of ownApps(before)) {
      const o = S.applyOwn(S.ownFields(store, app), user, { own: takes, whole });
      r.state.own[app] = o.user;
      left[app] = o.base;
    }
    if (S.canonical(r.state) !== S.canonical(before)) await writeJson(packsFile, { v: 1, ...r.state });
    if (heard) ownNext = left;
    return added;
  }

  /**
   * Take records from a peer. Every field must carry a valid signature of the
   * device its stamp names: the sender's own, or one the sender relays with
   * the original signature (the origin's keys come along, and its id must be
   * theirs). Fields from a revoked device, stamps far ahead and anything the
   * core refuses stay out. Revocations are taken first.
   */
  function take(records = [], offered = {}) {
    const notAfter = now() + S.MAX_AHEAD_MS;
    const keyOf = (dev) => {
      if (dev === me.id) return me.s.pub;
      if (own(peers, dev)) return unb64(peers[dev].s);
      if (own(keys, dev)) return unb64(keys[dev].s);
      const o = own(offered, dev) && isObj(offered[dev]) ? offered[dev] : null;
      if (o && key32(o.x) && key32(o.s) && C.deviceIdOf(o.x, o.s) === dev) { keys[dev] = { x: o.x, s: o.s }; return unb64(o.s); }
      return null;
    };
    let changed = 0, refused = 0;
    const ordered = [...records.filter((r) => r.type === S.REVOKED), ...records.filter((r) => r.type !== S.REVOKED)];
    for (const r of ordered) {
      const gone = revoked();
      const ok = {};
      for (const [p, f] of Object.entries(r.fields)) {
        const st = isObj(f) ? S.parseStamp(f.at) : null;
        const pub = st && !gone.has(st.device) ? keyOf(st.device) : null;
        if (pub && typeof f.sig === 'string' && C.verify(pub, S.fieldMessage(r.type, r.key, p, f), unb64(f.sig))) ok[p] = f;
        else refused++;
      }
      const res = S.storeMerge(store, r.type, r.key, ok, { notAfter });
      for (const p of res.changed) clock.receive(store.records[S.recordId(r.type, r.key)].fields[p].at);
      changed += res.changed.length;
      refused += res.refused.length;
      if (r.type === S.REVOKED && res.changed.length) forgetRevoked();
    }
    return { changed, refused };
  }

  /** The keys of every device whose fields go out, so the other side can check them. */
  function keysFor(records) {
    const out = {};
    for (const r of records) for (const f of Object.values(r.fields)) {
      const dev = S.parseStamp(f.at)?.device;
      if (!dev || own(out, dev)) continue;
      if (dev === me.id) out[dev] = mine;
      else if (own(peers, dev)) out[dev] = { x: peers[dev].x, s: peers[dev].s };
      else if (own(keys, dev)) out[dev] = keys[dev];
    }
    return out;
  }

  /* ---------------------------------------------------------- pairing */

  // The device that shows "Connect a device" answers; the other one asks.
  // Several may ask at once, each in its own short slot; one code is on screen at a time.
  let pairing = null; // { until, fails, askers: Map(pid -> asker), shown: pid, onShow }

  const pairingOpen = () => pairing && pairing.until > now();
  function remember(them, url) {
    peers[them.id] = { name: String(them.name || 'Device').slice(0, 80), kind: String(them.kind || 'computer').slice(0, 20), x: them.x, s: them.s, url: peerUrl(url) || peerUrl(peers[them.id]?.url) || null, theirs: 0, mine: 0, lastSync: 0, paired: now() };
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

  async function onPair(step, body) {
    if (!pairingOpen()) throw new PeerError(404, 'not-pairing');
    const p = pairing;
    expireAskers();
    if (step === 'hello') {
      if (p.askers.size >= ASKERS) throw new PeerError(429, 'busy');
      if (!key32(body.x) || !key32(body.s) || C.deviceIdOf(body.x, body.s) !== body.id) throw bad('bad-key');
      if (body.id === me.id) throw bad('self');
      if (revoked().has(body.id)) throw new PeerError(403, 'disconnected');
      const nR = crypto.randomBytes(16);
      const pid = b64(crypto.randomBytes(16));
      const them = { id: body.id, name: typeof body.name === 'string' ? body.name : 'Device', kind: typeof body.kind === 'string' ? body.kind : 'computer', x: body.x, s: body.s };
      p.askers.set(pid, { id: pid, them, url: peerUrl(body.url), nR, last: now() });
      return { pairing: pid, id: me.id, name: device.name, kind: device.kind, x: mine.x, s: mine.s, commit: b64(sha256(T('still-pair-commit', PROLOGUE, mine.x, mine.s, them.x, them.s, nR))) };
    }
    const c = typeof body.pairing === 'string' ? p.askers.get(body.pairing) : null;
    if (!c || c.done) throw new PeerError(410, 'gone');
    c.last = now();
    if (step === 'nonce') {
      if (c.nI) throw new PeerError(409, 'again');
      if (p.shown && p.shown !== c.id) throw new PeerError(409, 'busy');
      const nI = unb64(body.nonce);
      if (nI.length !== 16) throw bad('bad-nonce');
      c.nI = nI;
      c.code = pairCode(c.them, mine, c.nI, c.nR);
      c.k = hkdf(C.dh(me.x, unb64(c.them.x)), T('still-pair', PROLOGUE, ...[mine.x, c.them.x].sort()));
      c.transcript = T(PROLOGUE, c.them.x, c.them.s, mine.x, mine.s, c.nI, c.nR);
      p.shown = c.id;
      p.onShow?.({ code: c.code, id: c.them.id, name: c.them.name, kind: c.them.kind });
      return { nonce: b64(c.nR) };
    }
    if (step === 'confirm') {
      if (!c.code) throw new PeerError(409, 'early');
      if (!sameBytes(unb64(body.proof), hmac(c.k, T('still-pair-confirm-i', c.transcript)))) {
        c.done = true;
        if (p.shown === c.id) p.shown = null;
        if (++p.fails >= 3) pairing = null;
        throw new PeerError(403, 'wrong-proof');
      }
      c.there = true;
      if (!c.here) return { status: 202, body: { waiting: true } };
      if (!c.stored) await remember(c.them, c.url);
      c.done = true;
      pairing = null;
      return { proof: b64(hmac(c.k, T('still-pair-confirm-r', c.transcript))) };
    }
    throw new PeerError(404, 'no-step');
  }

  /* ---------------------------------------------------------- sessions (Noise KK) */

  const sessions = new Map(); // server side: sid -> { peer, kIn, kOut, last, used }
  const outgoing = new Map(); // client side: peer id -> { sid, kOut, kIn, seq }
  const hellos = new Map(); // first handshake messages seen in the last 20 minutes: ephemeral key -> when

  function onSession(body) {
    if (!isObj(body) || body.v !== S.SYNC_PROTOCOL) throw bad('protocol');
    const them = typeof body.from === 'string' && own(peers, body.from) ? peers[body.from] : null;
    if (!them || body.to !== me.id || revoked().has(body.from)) throw new PeerError(403, 'not-paired');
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
    if (!Number.isFinite(t) || Math.abs(t - now()) > S.MAX_AHEAD_MS) throw bad('clock-off');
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

  async function connect(id) {
    const them = peers[id];
    const url = peerUrl(them?.url);
    if (!url) throw new PeerError(404, 'no-address');
    const hs = new C.HandshakeKK({ initiator: true, prologue: PROLOGUE, s: me.x, rs: unb64(them.x) });
    const m1 = hs.write(Buffer.from(JSON.stringify({ t: now() })));
    const res = await post(url, 'session', { v: S.SYNC_PROTOCOL, from: me.id, to: id, m: b64(m1) });
    let ready;
    try { ready = JSON.parse(hs.read(unb64(res.m)).toString()); } catch { throw new PeerError(403, 'not-them'); }
    if (typeof ready?.session !== 'string') throw new PeerError(403, 'not-them');
    const { send, receive } = hs.split();
    const s = { sid: ready.session, kOut: send.k, kIn: receive.k, seq: 0 };
    outgoing.set(id, s);
    return s;
  }

  /** A sealed request to a connected device. body: an object (JSON) or a Buffer. Returns { status, body }. */
  async function call(id, route, body, { raw = false, again = true } = {}) {
    const method = 'POST';
    const s = outgoing.get(id) || await connect(id);
    const seq = ++s.seq;
    const plain = body === undefined ? Buffer.alloc(0) : Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
    const res = await fetch(`${peerUrl(peers[id].url)}${API}/${route}`, {
      method, headers: { 'content-type': 'application/octet-stream', 'still-session': s.sid, 'still-seq': String(seq) },
      body: seal(s.kOut, seq, T('still-req', method, `${API}/${route}`, s.sid), plain),
    });
    const bytes = Buffer.from(await res.arrayBuffer());
    if (res.status === 401 && again) { outgoing.delete(id); return call(id, route, body, { raw, again: false }); }
    let out;
    try { out = open(s.kIn, seq, T('still-res', method, `${API}/${route}`, s.sid, res.status), bytes); } catch { throw new PeerError(502, 'not-sealed', `${res.status} ${bytes.toString().slice(0, 200)}`); }
    return { status: res.status, body: raw ? out : (out.length ? JSON.parse(out) : null) };
  }

  /* ---------------------------------------------------------- sync */

  /** Sync with one connected device, both ways: records, then the pack files either side lacks. */
  async function sync(id) {
    if (revoked().has(me.id)) throw new PeerError(403, 'disconnected');
    if (!own(peers, id)) throw new PeerError(404, 'not-paired');
    // Never synced: first take what the others have, then add what is new here, then send it.
    const first = !lastSync;
    // Away longer than the tombstone window: keep only what changed here since, ask for everything.
    const away = !first && now() - lastSync > S.TOMBSTONE_DAYS * S.DAY_MS;
    const cut = () => Object.fromEntries(Object.entries(store.records).map(([k, rec]) => [k, { ...rec, fields: S.rejoin(rec.fields, lastSync) }]));
    const out = await onFolder(async () => {
      if (!first) await refresh();
      // The records themselves are cut down once the other side answered: an exchange that fails changes nothing here.
      const records = first ? [] : away ? S.changesSince({ records: cut() }) : S.changesSince(store, peers[id].mine);
      return { mine: store.seq, records, since: first || away ? 0 : peers[id].theirs };
    });
    // The lock is never held across the network: two peers syncing each other at once would wait forever.
    const r = await call(id, 'exchange', { since: out.since, records: out.records, keys: keysFor(out.records) });
    if (r.status !== 200) throw new PeerError(r.status, r.body?.error || 'exchange');
    const res = r.body;
    const sent = out.records.reduce((n, x) => n + Object.keys(x.fields).length, 0);
    let more = false;
    const received = await onFolder(async () => {
      // What an app here changed while this waited for the network, before the records are applied over it.
      if (!first) await refresh();
      if (away) store.records = cut();
      const got = take(exchangeBody(res).records, res.keys);
      const theirSeq = Number(res.seq) || 0;
      const mineNow = first ? store.seq : out.mine;
      if (first) await join();
      S.storePrune(store, now());
      more = await applyPacks({ whole: away, heard: true }) || first;
      if (own(peers, id)) peers[id] = { ...peers[id], theirs: theirSeq, mine: mineNow, lastSync: now() };
      lastSync = now();
      return got.changed;
    });
    if (!own(peers, id)) return { sent, received, files: { got: 0, gave: 0 } }; // revoked in this very exchange
    if (more) { // what was only added after hearing from it goes out now
      const then = await sync(id);
      return { ...then, sent: sent + then.sent, received: received + then.received };
    }
    // Files: fetch what this device lacks, hand over what the peer asked for.
    let got = 0, gave = 0;
    for (const sha of [...waiting.need]) {
      const r2 = await call(id, `file/get/${sha}`, undefined, { raw: true });
      if (r2.status !== 200) continue;
      if (await keepFile(sha, r2.body)) got++; // never kept: the wrong bytes, or a file that fails the check
    }
    for (const sha of Array.isArray(res.want) ? res.want.filter((s) => SHA.test(s)) : []) {
      const bytes = await fsp.readFile(filePath(sha)).catch(() => null);
      if (!bytes) continue;
      const r2 = await call(id, `file/put/${sha}`, bytes);
      if (r2.status === 200) gave++;
    }
    if (got) await onFolder(async () => { await refresh(); await applyPacks(); });
    return { sent, received, files: { got, gave } };
  }

  async function onExchange(from, body) {
    const ex = exchangeBody(body);
    return onFolder(async () => {
      await refresh();
      take(ex.records, ex.keys);
      S.storePrune(store, now());
      await applyPacks({ heard: true });
      const sentHere = new Set(ex.records.flatMap((r) => Object.entries(r.fields).map(([p, f]) => `${r.type}|${r.key}|${p}|${f?.at}`)));
      const out = S.changesSince(store, ex.since, { skip: (type, k, p, f) => sentHere.has(`${type}|${k}|${p}|${f.at}`) });
      lastSync = now();
      if (own(peers, from)) peers[from] = { ...peers[from], lastSync: now() };
      return { records: out, keys: keysFor(out), seq: store.seq, want: [...waiting.need] };
    });
  }

  async function onFile(how, sha, bytes) {
    if (!SHA.test(sha) || !packs) throw new PeerError(404, 'no-file');
    if (how === 'get') {
      try { return { raw: await fsp.readFile(filePath(sha)) }; } catch { throw new PeerError(404, 'no-file'); }
    }
    // Only a file this device is waiting for, only with the right bytes, only one that passes the check.
    if (!waiting.need.includes(sha)) throw new PeerError(409, 'not-needed');
    if (sha256(bytes).toString('hex') !== sha) throw bad('wrong-bytes');
    const kept = await keepFile(sha, bytes);
    await onFolder(async () => { await refresh(); await applyPacks(); });
    if (!kept) throw new PeerError(422, 'not-a-pack');
    return { ok: true };
  }

  /* ---------------------------------------------------------- HTTP */

  async function post(url, step, body) {
    const res = await fetch(`${url}${API}/${step}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const out = await res.json().catch(() => ({}));
    if (!res.ok && res.status !== 202) throw new PeerError(res.status, out.error || 'refused');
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
      } catch (e) { return json(res, e instanceof PeerError ? e.status : 400, { error: e.code || 'bad-request' }); }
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
    let plain;
    try { plain = open(s.kIn, seq, T('still-req', req.method, url.pathname, sid), await readBody(req, route === 'exchange' ? MAX_JSON : MAX_FILE + 64)); }
    catch { return json(res, 401, { error: 'session' }); }
    s.last = seq;
    s.used = now();
    let status = 200, out;
    try {
      const file = /^file\/(get|put)\/(.+)$/.exec(route);
      if (route === 'exchange') out = await onExchange(s.peer, parseJson(plain));
      else if (file) out = await onFile(file[1], file[2], plain);
      else if (route === 'disconnect') { delete peers[s.peer]; await savePeers(); out = { ok: true }; }
      else throw new PeerError(404, 'no-route');
    } catch (e) { status = e instanceof PeerError ? e.status : 500; out = { error: e.code || 'failed' }; }
    const bytes = out?.raw ? out.raw : Buffer.from(JSON.stringify(out));
    res.writeHead(status, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(seal(s.kOut, seq, T('still-res', req.method, url.pathname, sid, status), bytes));
  }

  let server = null;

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
    /** reachable: false for a device that only asks (a phone: no address, it never listens). */
    peers: () => Object.entries(peers).map(([id, p]) => ({ id, name: p.name, kind: p.kind, lastSync: p.lastSync, reachable: !!peerUrl(p.url) })),

    /** The person's answer to held removals: remove them here too (with Undo), or keep them (everywhere again). */
    async answerHeld(remove) {
      return onFolder(async () => {
        const ids = [...held.ids];
        if (!ids.length) return false;
        if (remove) await applyPacks({ confirm: ids });
        else { held = { ids: [], by: null }; await refresh(); }
        return true;
      });
    },

    /** Listen on this computer only; `tailscale serve` puts the port on the tailnet. There is no plain local network mode. */
    async listen({ host = '127.0.0.1', port = 0 } = {}) {
      if (!LOOPBACK_NAMES.includes(host)) throw new Error('Tailscale only: listen on 127.0.0.1 and put the port on the tailnet with tailscale serve');
      server = http.createServer((req, res) => { handle(req, res).catch(() => { if (!res.headersSent) json(res, 500, { error: 'failed' }); }); });
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, resolve); });
      return peer.url;
    },
    async close() { if (server) await new Promise((r) => { server.close(r); server.closeAllConnections?.(); }); server = null; },

    /** Show "Connect a device" for two minutes. onShow({ code, name }) when an asker's code is ready. */
    openPairing({ onShow } = {}) { pairing = { until: now() + PAIR_MS, fails: 0, askers: new Map(), shown: null, onShow: onShow || ((x) => peer.onPairing?.(x)) }; },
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
      if (c.there) { c.stored = true; await remember(c.them, c.url); }
      return true;
    },

    /** Ask a device showing "Connect a device" at url. Returns its code and confirm() / cancel(). */
    async pair(address) {
      const url = peerUrl(address);
      if (!url) throw bad('bad-address');
      const hello = await post(url, 'pair/hello', { id: me.id, name: device.name, kind: device.kind, x: mine.x, s: mine.s, url: (typeof advertise === 'function' ? advertise() : advertise) || peer.url });
      if (!key32(hello.x) || !key32(hello.s) || C.deviceIdOf(hello.x, hello.s) !== hello.id) throw bad('bad-key');
      if (revoked().has(hello.id)) throw new PeerError(403, 'disconnected');
      const nI = crypto.randomBytes(16);
      const { nonce } = await post(url, 'pair/nonce', { pairing: hello.pairing, nonce: b64(nI) });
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
          const proof = b64(hmac(k, T('still-pair-confirm-i', transcript)));
          for (;;) {
            if (cancelled) throw new PeerError(410, 'cancelled');
            const r = await post(url, 'pair/confirm', { pairing: hello.pairing, proof });
            if (r.status === 200) {
              if (!sameBytes(unb64(r.proof), hmac(k, T('still-pair-confirm-r', transcript)))) throw new PeerError(403, 'not-them');
              await remember(them, url);
              return peer.peers().find((p) => p.id === them.id);
            }
            if (Date.now() > until) throw new PeerError(408, 'timeout');
            await new Promise((r2) => setTimeout(r2, every));
          }
        },
      };
    },

    sync,
    /**
     * Disconnect: a signed revocation that reaches every device at their next
     * sync (a lost phone is shut out everywhere), then forget the device here
     * and tell it when it can be reached. A Disconnected device needs a new
     * key to be connected again.
     */
    async disconnect(id) {
      if (!own(peers, id) || id === me.id) return false;
      const f = { v: { name: peers[id].name }, at: clock.stamp() };
      await serial(async () => { S.storeMerge(store, S.REVOKED, '', signed(S.REVOKED, '', { [S.key('device', id)]: f })); await saveStore(); });
      try { await call(id, 'disconnect', {}); } catch { /* gone or off: forgotten here anyway */ }
      forgetRevoked();
      await savePeers();
      return true;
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

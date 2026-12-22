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
import { createPacks, memoryStore, ownOf, readZip, BASE_ID } from '../still-packs.js';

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
    out[k] = b[k] === undefined ? 0 : b[k];
    if (!Number.isSafeInteger(out[k]) || out[k] < 0) throw bad();
  }
  return out;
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
 * folder: { pull(), push() } around every step that reads or writes the packs
 * folder, under the peer's own lock (sync/folder.mjs bridges the apps' shared
 * folder this way). Each says false when the folder could not be read or
 * written; the records are kept either way, and the folder is tried again at
 * the next step.
 *
 * state.json may hold own: { app: { settings, layout, arrange, gestures, contract } },
 * what the person set in each app and what that app's contract takes of it.
 */
export async function openPeer({ dir, packs, name = 'Still', kind = 'computer', now = Date.now, allow = gates.loopback, hosts = [], advertise = null, folder = null, log = () => {}, maxFiles = MAX_FILES } = {}) {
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
  if (!saved) for (const p of Object.values(peers)) Object.assign(p, { theirs: 0, mine: 0 }); // no records: all of them, from everyone, again
  const clock = S.createClock(device.id, { now, state: saved?.clock });
  let waiting = { pending: saved?.pending || [], need: saved?.need || [] };
  // What this device found checking each pack file as if dropped: sha256 -> { id, fingerprint, modules, options } or { refused }.
  const checked = saved?.checked || {};
  // Removals waiting for the person (more than two at once).
  let held = saved?.held || { ids: [], by: null };
  // The apps' folder as this device last left it (ui/still-sync.js, diffPacksState and diffOwn): what the
  // person changed since is told against this. packs: the packs and lists, own: app -> its own values.
  let base = { packs: saved?.base?.packs || null, own: isObj(saved?.base?.own) ? saved.base.own : {} };
  const serial = lock();
  const saveStore = () => writeJson(files.store, { v: 3, seq: store.seq, clock: clock.state, pending: waiting.pending, need: waiting.need, checked, held, base, records: store.records }, 0o600);
  const savePeers = () => writeJson(files.peers, peers, 0o600);

  /** Each field change signed by this device: the others check it wherever it travels. */
  const sign = (message) => b64(C.sign(me.s, message));
  function signed(type, k, changes) {
    for (const [p, f] of Object.entries(changes)) f.sig = sign(S.fieldMessage(type, k, p, f));
    return changes;
  }
  const mark = { id: me.id, ...mine };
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
     last left, so nothing in it reads as the person's change. */
  const step = ({ first = () => {}, hear = null, confirm = [], then = () => {} } = {}) => serial(async () => {
    const state = await readFolder();
    S.storeHeal(store, mark, clock, { now: now(), sign });
    vouch();
    first();
    if (state) tell(state);
    const uses = usesOf(state);
    const heard = hear ? hear(uses) : null;
    forgetRevoked();
    // Something dropped: there is room again, so everyone is asked for everything once more.
    const dropped = !!state && S.storeSettle(store, mark, { uses, sign }) > 0;
    if (dropped) for (const p of Object.values(peers)) p.theirs = 0;
    const joined = !!state && !!hear && tell(state, { join: true });
    const left = state && await bring(state, { confirm });
    const out = then({ all: !!heard && !heard.waiting && !dropped, received: heard?.changed || 0, joined });
    await saveStore();
    await savePeers();
    if (left && await writeFolder(state, left.state)) { base = left.base; await saveStore(); }
    return out;
  });

  /* ---------------------------------------------------------- devices */

  const revoked = () => S.countedDevices(store, mark).gone;
  /** Connected, and not Disconnected anywhere. */
  const known = (id) => own(peers, id) && !revoked().has(id);
  /** Which devices this one is connected to, with their keys: the others take changes from those too. */
  function vouch() {
    const said = store.records[S.recordId(S.DEVICES, me.id)]?.fields || {};
    for (const [id, p] of Object.entries(peers)) if (!own(said, id)) S.storeMerge(store, S.DEVICES, me.id, signed(S.DEVICES, me.id, { [id]: { v: { x: p.x, s: p.s }, at: clock.stamp() } }));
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
    try { return await folder?.pull?.() === false ? null : await readJson(packsFile, {}); } catch (e) { log('packs folder', e.message); return null; }
  }
  /** next into the folder; whether it got there. */
  async function writeFolder(state, next) {
    if (!packs) return true;
    try {
      if (S.canonical(next) !== S.canonical(state)) await writeJson(packsFile, { v: 1, ...next });
      return await folder?.push?.() !== false;
    } catch (e) { log('packs folder', e.message); return false; }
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
  /** A file from another device: kept only with the right bytes and only when it passes the check. */
  async function keepFile(sha, bytes) {
    if (sha256(bytes).toString('hex') !== sha) return false;
    const c = { ...await checkFile(bytes), arrived: true };
    checked[sha] = c;
    if (c.refused) return false;
    await writeAtomic(filePath(sha), bytes);
    return true;
  }

  /** The apps here whose own values take part: [app, what the person set, ownOf(its contract)]. */
  const ownApps = (state) => Object.entries(isObj(state?.own) ? state.own : {})
    .filter(([app, user]) => S.isAppId(app) && isObj(user) && isObj(user.contract))
    .map(([app, user]) => [app, user, ownOf(user.contract)]).filter(([, , takes]) => takes);
  /** What something here uses: the apps here, by their contracts, and the packs this device has or had. */
  const usesOf = (state) => S.usesOf({
    contracts: Object.fromEntries(ownApps(state).map(([app, , takes]) => [app, takes])),
    lists: Object.keys(isObj(state?.apps) ? state.apps : {}),
    packs: { [BASE_ID]: [], ...Object.fromEntries(Object.values(checked).filter((c) => c.id).map((c) => [c.id, c.options || []])) },
  });

  /** What the person changed in the folder, into the records. join: another device was heard, so what is fresh here joins. True when there was anything. */
  function tell(state, { join = false } = {}) {
    let told = false;
    const say = (type, k, changes) => { if (S.storeMerge(store, type, k, signed(type, k, changes)).changed.length) told = true; };
    const P = S.diffPacksState(packsRecord(), state, base.packs, clock.stamp(), { join });
    say(S.PACKS_STATE, '', P.changes);
    const mineNow = {}; // an app that is gone, or says no contract, is fresh when it comes back
    for (const [app, user, takes] of ownApps(state)) {
      const O = S.diffOwn(S.ownFields(store, app), user, base.own[app], clock.stamp(), { own: takes, join });
      mineNow[app] = O.base;
      for (const [path, f] of Object.entries(O.changes)) { const [type, k, p] = S.ownRecord(app, path); say(type, k, { [p]: f }); }
    }
    base = { packs: P.base, own: mineNow };
    return told;
  }

  /**
   * What the records say, for the folder: { state, base }. Modules are the
   * apps' business: packs/approvals.json is this device's own and sync never
   * reads it. A pack that arrived with modules is marked arrived in the folder
   * (folder.mjs), and the apps keep it off until the person approves it here
   * (still-packs.js).
   */
  async function bring(state, { confirm }) {
    if (!packs) return { state, base };
    await checkAll();
    const r = S.applyPacksState(packsRecord(), state, { lists: base.packs.lists, files: await haveFiles(), now: now(), confirm, checked, lock: false });
    waiting = { pending: r.pending, need: r.need };
    const tomb = r.held.map((id) => packsRecord()[S.key('pack', id)]).find((f) => f?.gone);
    held = { ids: r.held, by: r.held.length ? S.parseStamp(tomb?.at)?.device || null : null };
    const mineNow = {};
    for (const [app, user, takes] of ownApps(state)) {
      const o = S.applyOwn(S.ownFields(store, app), user, { own: takes, base: base.own[app] });
      r.state.own[app] = o.user;
      mineNow[app] = o.base;
    }
    return { state: r.state, base: { packs: r.base, own: mineNow } };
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
    const them = typeof body.from === 'string' && known(body.from) ? peers[body.from] : null;
    if (!them || body.to !== me.id) throw new PeerError(403, 'not-paired');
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

  /** A new session with a device: { sid, kOut, kIn, seq }. */
  async function connect(id, them) {
    const url = peerUrl(them?.url);
    if (!url) throw new PeerError(404, 'no-address');
    const hs = new C.HandshakeKK({ initiator: true, prologue: PROLOGUE, s: me.x, rs: unb64(them.x) });
    const m1 = hs.write(Buffer.from(JSON.stringify({ t: now() })));
    const res = await post(url, 'session', { v: S.SYNC_PROTOCOL, from: me.id, to: id, m: b64(m1) });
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
      body: seal(s.kOut, seq, T('still-req', method, `${API}/${route}`, s.sid), plain),
      signal: AbortSignal.timeout(route === 'disconnect' ? WORD_MS : LOAD_MS),
    });
    const bytes = await readAll(res, (raw ? MAX_FILE : MAX_JSON) + 64);
    if (res.status === 401) return null;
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
   *   asks:    { since, from, seq, records }   records: this side's from..seq
   *   answers: { have, seq, records, want }    records: its since..seq
   */
  async function sync(id, round = 1) {
    if (revoked().has(me.id)) throw new PeerError(403, 'disconnected');
    if (!own(peers, id)) throw new PeerError(404, 'not-paired');
    const out = await step({ then: () => {
      const from = peers[id].mine > store.seq ? 0 : peers[id].mine;
      return { since: peers[id].theirs, from, seq: store.seq, records: S.changesSince(store, from) };
    } });
    // The lock is never held across the network: two peers syncing each other at once would wait forever.
    const r = await call(id, 'exchange', out);
    if (r.status !== 200) throw new PeerError(r.status, r.body?.error || 'exchange');
    const res = exchangeBody(r.body);
    const { received, again } = await step({ hear: (uses) => { stillKnown(id); return take(res.records)(uses); }, then: ({ all, received: n, joined }) => {
      const p = peers[id];
      if (p) {
        p.mine = Math.min(res.have, out.seq);
        if (all && p.theirs === out.since) p.theirs = res.seq;
        p.lastSync = now();
      }
      return { received: n, again: !!p && round < ROUNDS && (joined || res.have < out.from) };
    } });
    const sent = out.records.reduce((n, x) => n + Object.keys(x.fields).length, 0);
    if (!known(id)) return { sent, received, files: { got: 0, gave: 0 } }; // Disconnected in this very exchange
    if (again) {
      const then = await sync(id, round + 1);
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
    return step({ hear: (uses) => { stillKnown(from); return take(ex.records)(uses); }, then: ({ all }) => {
      const p = peers[from];
      if (!p) return null; // Disconnected in this very exchange: said by handle
      if (all && ex.from <= p.theirs) p.theirs = ex.seq;
      p.lastSync = now();
      const sentHere = new Set(ex.records.flatMap((r) => Object.entries(r.fields).map(([p2, f]) => `${r.type}|${r.key}|${p2}|${f?.at}`)));
      const records = S.changesSince(store, ex.since > store.seq ? 0 : ex.since, { skip: (type, k, p2, f) => sentHere.has(`${type}|${k}|${p2}|${f.at}`) });
      return { have: p.theirs, seq: store.seq, records, want: [...waiting.need] };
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
    const res = await fetch(`${url}${API}/${route}`, { method: 'POST', signal: AbortSignal.timeout(WORD_MS), headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    let out;
    try { out = S.parseJson((await readAll(res, 64 * 1024)).toString()); } catch { /* no word of a Still device */ }
    if (!isObj(out)) out = {};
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
    // Its body may have taken a while: meanwhile the device may have been Disconnected, or this request answered already.
    if (sessions.get(sid) !== s || seq <= s.last || !known(s.peer)) return json(res, 401, { error: 'session' });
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
    if (route !== 'disconnect' && !known(s.peer)) return json(res, 401, { error: 'session' }); // Disconnected while this was worked out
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
     * sync (a lost phone is shut out everywhere), and the device is forgotten
     * here, with every session it has. Only then it is told, when it can be
     * reached. A Disconnected device needs a new key to be connected again.
     */
    async disconnect(id) {
      if (!own(peers, id) || id === me.id) return false;
      const them = { ...peers[id] };
      const s = outgoing.get(id);
      await step({ first: () => S.storeMerge(store, S.REVOKED, '', signed(S.REVOKED, '', { [S.key('device', id)]: { v: { name: them.name }, at: clock.stamp() } })) });
      try { await send(them, s || await connect(id, them), 'disconnect', {}); } catch { /* gone or off: forgotten here anyway */ }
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

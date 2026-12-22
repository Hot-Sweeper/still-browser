/* Still sync: the merge core (plans/HOME-SYNC.md).

   Pure functions, no I/O, no crypto, no clock of its own: the same code runs
   in a page, in Node (ui/sync/peer.mjs) and, as a Kotlin twin, on the phone
   (android-kit, app.still.kit.sync). Both run the fixtures in ui/sync/fixtures.

   A record is { type, key, fields }. Every field is one value that changes on
   its own (a pack's place, on or off, one option) and carries when and where
   it changed, as a hybrid logical clock stamp:

     { v: <json>, at: "<wall 12 hex>-<count 4 hex>-<device 16 hex>" }
     { gone: true, at }                     removed: a tombstone, kept for good

   Stamps compare as plain strings. The newest stamp wins per field. A missing
   field says nothing: only a tombstone removes.

   Everything a peer sends is checked against what a record may hold
   (fieldOk) before it is merged: a path names only known parts with ids
   that pass the pack, app and key rules, a value is the right kind. A field
   change also carries `sig`, the origin device's signature over
   fieldMessage(); the peer checks it (ui/sync/peer.mjs). */

/** What two devices say to each other (the session, the exchange). */
export const SYNC_PROTOCOL = 2;
/** A stamp further ahead of this device's own clock waits until its time comes. */
export const MAX_AHEAD_MS = 10 * 60 * 1000;
/** Two devices whose clocks agree to within MAX_AHEAD_MS sync; a stamp further ahead than this cannot come from a clock that was right (storeHeal). */
export const HEAL_MS = 2 * MAX_AHEAD_MS;
const COUNT_MAX = 0xffff;

/* ------------------------------------------------------------------ clock */

/** A device id: 16 lower-case hex letters (the first 8 bytes of sha256 of its public key). */
export const isDeviceId = (s) => typeof s === 'string' && /^[0-9a-f]{16}$/.test(s);

export function formatStamp(l, c, device) {
  return `${l.toString(16).padStart(12, '0')}-${c.toString(16).padStart(4, '0')}-${device}`;
}

export function parseStamp(s) {
  const m = /^([0-9a-f]{12})-([0-9a-f]{4})-([0-9a-f]{16})$/.exec(typeof s === 'string' ? s : '');
  if (!m) return null;
  return { l: parseInt(m[1], 16), c: parseInt(m[2], 16), device: m[3] };
}

/** The wall time (ms) a stamp was made at. */
export const stampWall = (s) => parseStamp(s)?.l ?? 0;

const bump = (l, c) => (c > COUNT_MAX ? { l: l + 1, c: 0 } : { l, c });

/** A local change: the clock moves past both its last stamp and the wall clock. */
export function tick(clock, wall) {
  const l = Math.max(clock.l, wall);
  return bump(l, l === clock.l ? clock.c + 1 : 0);
}

/** A stamp heard from another device: the clock moves past it too. */
export function receive(clock, stamp, wall) {
  const r = parseStamp(stamp);
  if (!r) return { ...clock };
  const l = Math.max(clock.l, r.l, wall);
  let c;
  if (l === clock.l && l === r.l) c = Math.max(clock.c, r.c) + 1;
  else if (l === clock.l) c = clock.c + 1;
  else if (l === r.l) c = r.c + 1;
  else c = 0;
  return bump(l, c);
}

/**
 * A clock for one device: { stamp(at), receive(stamp), reset(), state }. now() is
 * the wall clock. stamp(at): for something done at that time, now when not said
 * (never later than now, and always after everything this clock saw).
 * reset(): forget a state from when the wall clock was wrong.
 */
export function createClock(device, { now = Date.now, state = { l: 0, c: 0 } } = {}) {
  if (!isDeviceId(device)) throw new Error('A device id is 16 hex letters');
  let s = { l: state.l || 0, c: state.c || 0 };
  return {
    device,
    stamp(at = Infinity) { s = tick(s, Math.floor(Math.min(at, now()))); return formatStamp(s.l, s.c, device); },
    receive(stamp) { s = receive(s, stamp, now()); },
    reset() { s = { l: 0, c: 0 }; },
    get state() { return { ...s }; },
  };
}

/* ------------------------------------------------------------------ keys */

const seg = (s) => String(s).replace(/%/g, '%25').replace(/\//g, '%2F');
const unseg = (s) => s.replace(/%2F/g, '/').replace(/%25/g, '%');
/** A field's path from its parts: key('list', 'shared', 'ink', 'on') is list/shared/ink/on. */
export const key = (...parts) => parts.map(seg).join('/');
export const splitKey = (k) => k.split('/').map(unseg);

/* ------------------------------------------------------------------ values */

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const sortKeys = (o) => Object.keys(o).sort();

/** JSON with sorted keys, so equal values always read the same. */
export function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (isObj(v)) return `{${sortKeys(v).filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
}

/** How deep a value may nest, and a whole message or file. */
export const VALUE_DEPTH = 8;
export const JSON_DEPTH = 64;
/** Whether nothing in it nests deeper than n (bounded itself, whatever comes). */
export const shallow = (v, n) => v === null || typeof v !== 'object' || (n > 0 && Object.values(v).every((x) => shallow(x, n - 1)));
/** JSON from another device or another program: nested deeper than any real one, it is an error like broken text. */
export function parseJson(text) {
  const v = JSON.parse(text);
  if (!shallow(v, JSON_DEPTH)) throw new SyntaxError('Nested too deep');
  return v;
}
/** Half of a surrogate pair: no text, and written differently by different languages, so a signature over it could not hold. */
const broken = (s) => /\p{Surrogate}/u.test(s);
/** A value every device reads and writes the same: whole text, finite numbers, no prototype names, not deep. */
const sound = (v, n = VALUE_DEPTH) => (typeof v === 'string' ? !broken(v) : typeof v === 'number' ? Number.isFinite(v) : v === null || typeof v !== 'object' ? v !== undefined
  : n > 0 && (Array.isArray(v) ? v.every((x) => sound(x, n - 1)) : Object.entries(v).every(([k, x]) => !broken(k) && !FORBIDDEN.has(k) && sound(x, n - 1))));

const same = (a, b) => canonical(a) === canonical(b);
const fieldBody = (f) => (f.gone ? '{"gone":true}' : canonical({ v: f.v }));
const wire = (f) => {
  const w = f.gone ? { gone: true, at: f.at } : { v: clone(f.v), at: f.at };
  if (typeof f.sig === 'string') w.sig = f.sig;
  return w;
};
const live = (f) => !!f && !f.gone;
const own = (o, k) => o !== null && typeof o === 'object' && Object.hasOwn(o, k);

/** Whether field b wins over field a: the newer stamp; on an equal stamp (never in practice), the larger value. */
export function wins(b, a) {
  if (!a) return true;
  if (b.at !== a.at) return b.at > a.at;
  return fieldBody(b) > fieldBody(a);
}

const validField = (f) => isObj(f) && !!parseStamp(f.at) && (Object.hasOwn(f, 'gone') ? f.gone === true : Object.hasOwn(f, 'v')) && (f.sig === undefined || typeof f.sig === 'string');
/** Names that would reach an object's prototype: never a path segment, never a key. */
const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);
const safePath = (p) => typeof p === 'string' && p.length > 0 && p.length <= 512 && !broken(p) && !splitKey(p).some((s) => FORBIDDEN.has(s) || s === '');

/**
 * Merge fields into others. Per field, the newest stamp wins.
 * Returns { fields, changed: [paths], refused: [paths] }; the inputs stay as they were.
 */
export function mergeFields(local = {}, remote = {}) {
  const fields = Object.assign(Object.create(null), local);
  const changed = [];
  const refused = [];
  if (!isObj(remote)) return { fields, changed, refused };
  for (const path of sortKeys(remote)) {
    const r = remote[path];
    if (!safePath(path) || !validField(r)) { refused.push(path); continue; }
    if (wins(r, own(local, path) ? local[path] : undefined)) { fields[path] = wire(r); changed.push(path); }
  }
  return { fields, changed, refused };
}

/**
 * What changed here, stamped `at`: values as they are now (path to value)
 * against base, the values as this device last knew them. New or different:
 * a change, unless the record says the same already; no longer there: a
 * removal. The record is never the measure of what is missing here.
 * at: one stamp, or path -> stamp (lists from files written at different times).
 */
const atOf = (at, path) => (typeof at === 'function' ? at(path) : at);
export function diffValues(fields, values, base, at) {
  const changes = {};
  for (const path of sortKeys(values)) {
    if (own(base, path) && same(base[path], values[path])) continue;
    const f = own(fields, path) ? fields[path] : null;
    if (!live(f) || !same(f.v, values[path])) changes[path] = { v: clone(values[path]), at: atOf(at, path) };
  }
  for (const path of sortKeys(base)) if (!own(values, path) && own(fields, path) && live(fields[path])) changes[path] = { gone: true, at: atOf(at, path) };
  return changes;
}

/** The live values of a record's fields: path to value. */
export const valuesOf = (fields = {}) => Object.fromEntries(sortKeys(fields).filter((p) => live(fields[p])).map((p) => [p, clone(fields[p].v)]));

/* ------------------------------------------------------------------ store
   What a device keeps: { seq, records: { "<type>|<key>": { type, key, fields } } }.
   seq counts every field this device took in, its own and others'; each field
   remembers the seq it came with, so a peer asks for "everything after 41".
   Such a count is a cursor, "<count's name>-<seq>": the device gives its count
   a new random name (id) at every start, so a count from before a power cut or
   a backup put back never passes for this one; it reads as 0, and everything
   is said again. */

export const recordId = (type, k = '') => `${type}|${k}`;
export const emptyStore = (id = '0'.repeat(16)) => ({ id, seq: 0, records: {} });
/** A cursor as it travels; '' is none yet. */
export const isCursor = (c) => c === '' || (typeof c === 'string' && /^[0-9a-f]{16}-[0-9]{1,15}$/.test(c));
export const cursorOf = (store, seq = store.seq) => `${store.id}-${seq}`;
/** The seq a cursor stands for in this store: 0 when it names another count. */
export function seqOf(store, cursor) {
  const n = isCursor(cursor) && cursor.startsWith(`${store.id}-`) ? Number(cursor.slice(17)) : 0;
  return n <= store.seq ? n : 0;
}
/** Whether all up to cursor b is known to whoever knows all up to cursor a. */
export const reaches = (a, b) => b === '' || Number(b.slice(17)) === 0 || (a.slice(0, 16) === b.slice(0, 16) && Number(b.slice(17)) <= Number(a.slice(17)));

/**
 * This device's own changes into the store, whatever its clock says (a wrong
 * one is put right by storeHeal). A record type this core does not know, and
 * every field fieldOk refuses, stays out. Returns the changed and refused paths.
 */
export function storeMerge(store, type, k, fields) {
  if (!isObj(fields)) return { changed: [], refused: [] };
  if (!recordOk(type, k)) return { changed: [], refused: sortKeys(fields) };
  const ok = Object.create(null);
  const refused = [];
  for (const path of sortKeys(fields)) if (fieldOk(type, k, path, fields[path])) ok[path] = fields[path]; else refused.push(path);
  const id = recordId(type, k);
  const rec = own(store.records, id) ? store.records[id] : (store.records[id] = { type, key: k, fields: {} });
  const m = mergeFields(rec.fields, ok);
  for (const path of m.changed) m.fields[path] = { ...m.fields[path], seq: ++store.seq };
  rec.fields = m.fields;
  return { changed: m.changed, refused: [...refused, ...m.refused].sort() };
}

/** Every field taken in after seq, as records to send: [{ type, key, fields }], fields without seq. */
export function changesSince(store, since = 0, { skip = () => false } = {}) {
  const out = [];
  for (const id of sortKeys(store.records)) {
    const rec = store.records[id];
    const fields = {};
    for (const path of sortKeys(rec.fields)) {
      const f = rec.fields[path];
      if ((f.seq || 0) > since && !skip(rec.type, rec.key, path, f)) fields[path] = wire(f);
    }
    if (Object.keys(fields).length) out.push({ type: rec.type, key: rec.key, fields });
  }
  return out;
}

/* ------------------------------------------------------------ pack places
   A pack's place in a list is a number; the list is sorted by place, then id.
   Moving one pack changes one field, so two devices that move different packs
   both keep their move. */

function longestRising(places) {
  const n = places.length;
  const len = new Array(n).fill(1);
  const prev = new Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < i; j++) {
      if (places[j] < places[i] && len[j] + 1 > len[i]) { len[i] = len[j] + 1; prev[i] = j; }
    }
  }
  let best = -1;
  for (let i = 0; i < n; i++) if (best < 0 || len[i] > len[best]) best = i;
  const keep = new Set();
  for (let i = best; i >= 0; i = prev[i]) keep.add(i);
  return keep;
}

/**
 * Places for an order: packs that kept their relative order keep their place;
 * the others get one between their neighbours. When numbers run too close,
 * every pack gets a new place (1, 2, 3, ...).
 */
export function assignPlaces(order = [], existing = {}) {
  const has = (id) => typeof existing[id] === 'number' && Number.isFinite(existing[id]);
  const known = order.map((id, i) => [i, id]).filter(([, id]) => has(id));
  const keepIdx = longestRising(known.map(([, id]) => existing[id]));
  const kept = new Set([...keepIdx].map((k) => known[k][0]));
  const out = {};
  let lo = null;
  for (let i = 0; i < order.length; i++) {
    const id = order[i];
    if (kept.has(i)) { out[id] = existing[id]; lo = existing[id]; continue; }
    let hi = null;
    for (let j = i + 1; j < order.length; j++) if (kept.has(j)) { hi = existing[order[j]]; break; }
    const place = lo === null && hi === null ? 1 : lo === null ? hi - 1 : hi === null ? lo + 1 : (lo + hi) / 2;
    if ((lo !== null && !(place > lo)) || (hi !== null && !(place < hi))) {
      return Object.fromEntries(order.map((x, k) => [x, k + 1]));
    }
    out[id] = place;
    lo = place;
  }
  return out;
}

/** The order of a list from its places: by place, then by id. */
export function orderFromPlaces(places) {
  return Object.keys(places).sort((a, b) => (places[a] - places[b]) || (a < b ? -1 : a > b ? 1 : 0));
}

/* ------------------------------------------------------------ what a record may hold
   Every path segment that names something must pass its rule (the pack id
   rule of ui/still-packs.js, an app id, an option or setting key), every
   value must be the right kind. A record type not named here is refused. */

export const PACKS_STATE = 'packs-state';
export const REVOKED = 'revoked';
/** devices|<device>: whom that device is connected to, with their public keys. */
export const DEVICES = 'devices';
export const RECORD_TYPES = Object.freeze([PACKS_STATE, 'settings', 'profile', REVOKED, DEVICES]);
/** Parts that sync. `modules` never does: each device approves modules itself. */
export const SYNCED_PARTS = Object.freeze(['look', 'layouts', 'settings', 'gestures', 'images', 'sounds']);
/** What pack/<id> carries. The fingerprint, the files and the manifest stay on each device. */
export const PACK_KEYS = Object.freeze(['file', 'source', 'added']);
const MAX_VALUE = 16 * 1024;
const FORMS = ['desktop', 'phone'];
const rule = (re, min, max) => (s) => typeof s === 'string' && s.length >= min && s.length <= max && re.test(s) && !FORBIDDEN.has(s);
/** The pack id rule of still-packs.js (ID, 3 to 64 letters). */
export const isPackId = rule(/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/, 3, 64);
export const isAppId = rule(/^still(?:-[a-z0-9]+)*$/, 5, 64);
/** The packs every app brings itself: in the lists, never installed. */
export const BUILT_IN = Object.freeze(['app.still.base', 'app.still.still']);
const isOptionKey = rule(/^[a-z0-9]+(?:\.[a-z0-9]+)*$/, 1, 64);
const isSettingKey = rule(/^[A-Za-z0-9]+(?:[._-][A-Za-z0-9]+)*$/, 1, 64);
const isEntry = rule(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/, 1, 128);
const isProfileName = rule(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 1, 40);
/** The profile name kept for a person's own layout, arrangement, gestures and keys (profile|<app>/own). */
export const OWN = 'own';
const isOwn = (type, k) => type === 'profile' && k.split('/')[1] === OWN;
/** A raw public key as base64url. */
const isKey = (s) => typeof s === 'string' && /^[A-Za-z0-9_-]{43}$/.test(s);
const isSha = (s) => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
const isList = (s) => s === 'shared' || isAppId(s);
const names = (x, max) => Array.isArray(x) && x.length <= max && x.every((m) => typeof m === 'string' && m.length > 0 && m.length <= 64);
/** A setting or a layout option: on or off, a number, a short text, or a list of names. */
const plain = (v, max = 256) => names(v, max) || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && v.length <= 200);
const isLayout = (v) => onlyKeys(v, ['layout', 'options']) && typeof v.layout === 'string' && v.layout.length > 0 && v.layout.length <= 64
  && (v.options === undefined || (isObj(v.options) && Object.keys(v.options).length <= 64 && Object.entries(v.options).every(([k, x]) => isSettingKey(k) && plain(x))));
const small = (v) => canonical(v).length <= MAX_VALUE;
const onlyKeys = (o, keys) => isObj(o) && Object.keys(o).every((k) => keys.includes(k));

/** Whether a record (type and key) is one this core knows. */
export function recordOk(type, k) {
  if (type === PACKS_STATE || type === REVOKED) return k === '';
  if (type === DEVICES) return isDeviceId(k);
  if (type === 'settings') return isAppId(k);
  if (type === 'profile') {
    const p = typeof k === 'string' ? k.split('/') : [];
    return p.length === 2 && isAppId(p[0]) && isProfileName(p[1]);
  }
  return false;
}

function pathOk(type, k, p) {
  if (type === PACKS_STATE) {
    const [a, b, c, d, e] = p;
    if (a === 'apps') return p.length === 3 && isAppId(b) && c === 'follow';
    if (a === 'pack') return p.length === 2 && isPackId(b);
    if (a !== 'list' || !isList(b) || !isPackId(c)) return false;
    if (p.length === 4) return ['place', 'on', 'asked'].includes(d);
    return p.length === 5 && ((d === 'part' && SYNCED_PARTS.includes(e)) || (d === 'option' && isOptionKey(e)));
  }
  if (type === 'settings') return p.length === 1 && isSettingKey(p[0]);
  if (isOwn(type, k)) {
    if (p[0] === 'layout') return p.length === 2 && FORMS.includes(p[1]);
    if (p[0] === 'arrange') return p.length === 3 && FORMS.includes(p[1]) && isSettingKey(p[2]);
    return p[0] === 'gesture' && p.length === 2 && isSettingKey(p[1]);
  }
  if (type === 'profile') return p.length >= 1 && p.length <= 4 && p.every(isEntry);
  if (type === REVOKED) return p.length === 2 && p[0] === 'device' && isDeviceId(p[1]);
  if (type === DEVICES) return p.length === 1 && isDeviceId(p[0]) && p[0] !== k;
  return false;
}

function valueOk(type, k, p, v) {
  if (!sound(v) || !small(v)) return false;
  if (type === PACKS_STATE) {
    const what = p[0] === 'list' ? p[3] : p[0] === 'apps' ? 'follow' : p[0];
    if (what === 'follow' || what === 'on' || what === 'asked' || what === 'part') return typeof v === 'boolean';
    if (what === 'place') return typeof v === 'number' && Number.isFinite(v);
    if (what === 'option') return v === null || plain(v, 24);
    if (what === 'pack') return onlyKeys(v, PACK_KEYS) && isSha(v.file) && (v.source === undefined || (typeof v.source === 'string' && v.source.length <= 20)) && (v.added === undefined || (typeof v.added === 'number' && Number.isFinite(v.added)));
    return false;
  }
  if (type === 'settings') return plain(v);
  if (isOwn(type, k)) return p[0] === 'layout' ? isLayout(v) : p[0] === 'arrange' ? plain(v) : typeof v === 'string' && v.length > 0 && v.length <= 64;
  if (type === REVOKED) return onlyKeys(v, ['name']) && (v.name === undefined || (typeof v.name === 'string' && v.name.length <= 80));
  if (type === DEVICES) return onlyKeys(v, ['x', 's']) && isKey(v.x) && isKey(v.s);
  return true;
}

/** Whether a field may be in this record: a known path, the right kind of value, a valid stamp. A revocation and a connection are never removed, and only a device itself says whom it is connected to. */
export function fieldOk(type, k, path, f) {
  if (!recordOk(type, k) || !safePath(path) || !validField(f)) return false;
  const p = splitKey(path);
  if (!pathOk(type, k, p)) return false;
  if (type === DEVICES && parseStamp(f.at).device !== k) return false;
  if (f.gone) return type !== REVOKED && type !== DEVICES;
  return valueOk(type, k, p, f.v);
}

/** What a field's signature covers: the record, the path, the stamp and the value (or the removal). */
export const fieldMessage = (type, k, path, f) => `still-field/1\n${type}\n${k}\n${path}\n${f.at}\n${fieldBody(f)}`;

/* ------------------------------------------------------------ who counts
   Every field is signed by the device its stamp names. A device counts when
   this one is connected to it, or when a device that counts is
   (devices|<device>, with the keys), and nobody Disconnected it. So a made-up
   device counts only through the device that made it up, and goes with it. */

const fieldsOf = (store, type, k = '') => { const id = recordId(type, k); return own(store.records, id) ? store.records[id].fields : {}; };

/**
 * { keys: id -> { x, s } of every device that counts, me first; known: every
 * id one of them names, Disconnected or not; gone: the Disconnected ones }.
 * me: { id, x, s }.
 */
export function countedDevices(store, me) {
  const gone = new Set(Object.keys(fieldsOf(store, REVOKED)).map((p) => splitKey(p)[1]));
  const keys = new Map([[me.id, { x: me.x, s: me.s }]]);
  const known = new Set([me.id]);
  for (const by of keys.keys()) {
    for (const [id, f] of Object.entries(fieldsOf(store, DEVICES, by))) { known.add(id); if (!gone.has(id) && !keys.has(id)) keys.set(id, f.v); }
  }
  return { keys, known, gone };
}

/**
 * Whether something here uses a field: (type, key, path, field) -> boolean.
 * contracts: { app: ownOf(contract) } of the apps here; lists: apps with a pack
 * list here; packs: { id: [option keys] }, the packs this device has or had;
 * unread: apps here whose file cannot be read now, so all about them counts.
 */
export function usesOf({ contracts = {}, lists = [], packs = {}, unread = [] } = {}) {
  const here = new Set(['shared', ...lists, ...unread]);
  return (type, k, path, f) => {
    if (type === 'settings' || isOwn(type, k)) {
      const app = k.split('/')[0];
      if (unread.includes(app)) return true;
      const p = type === 'settings' ? `setting/${path}` : path;
      return own(contracts, app) && contracts[app].paths.includes(p) && (f.gone === true || own(contracts[app].check(p, f.v), 'ok'));
    }
    if (type !== PACKS_STATE) return false;
    const p = splitKey(path);
    if (p[0] === 'apps') return here.has(p[1]);
    const id = p[0] === 'pack' ? p[1] : p[2];
    if (BUILT_IN.includes(id)) return p[0] === 'list' && here.has(p[1]) && p[3] !== 'option';
    return own(packs, id) && (p[0] === 'pack' || here.has(p[1])) && (p[3] !== 'option' || packs[id].includes(p[4]));
  };
}

/**
 * Room for what nothing here uses (it is only passed on): per device that made
 * it, and for all of them. So one device cannot fill a store, and a whole store
 * always fits one exchange. What something here uses always has room.
 */
/** An exchange with more wrong signatures than this is read no further: an honest device passes on none. */
export const MAX_FORGED = 100;
export const LIMITS = Object.freeze({ fields: 10000, bytes: 3 * 1024 * 1024, allFields: 30000, allBytes: 6 * 1024 * 1024 });

function roomIn(store, me, uses, limits) {
  const by = new Map();
  const all = { fields: 0, bytes: 0 };
  const count = (type, k, path, f, n) => {
    const dev = parseStamp(f.at).device;
    if (dev === me.id || type === REVOKED || uses(type, k, path, f)) return null;
    if (!by.has(dev)) by.set(dev, { fields: 0, bytes: 0 });
    const size = path.length + (f.gone ? 0 : canonical(f.v).length);
    for (const c of [by.get(dev), all]) { c.fields += n; c.bytes += n * size; }
    return by.get(dev);
  };
  for (const r of Object.values(store.records)) for (const [path, f] of Object.entries(r.fields)) count(r.type, r.key, path, f, 1);
  /** Counts f where had was. */
  const take = (type, k, path, f, had) => { if (had) count(type, k, path, had, -1); return count(type, k, path, f, 1); };
  /** Whether it has room there. */
  const fits = (type, k, path, f, had) => {
    const c = take(type, k, path, f, had);
    const ok = !c || (c.fields <= limits.fields && c.bytes <= limits.bytes && all.fields <= limits.allFields && all.bytes <= limits.allBytes);
    count(type, k, path, f, -1);
    if (had) count(type, k, path, had, 1);
    return ok;
  };
  return { take, fits };
}

const put = (store, type, k, path, f) => {
  const id = recordId(type, k);
  if (!own(store.records, id)) store.records[id] = { type, key: k, fields: {} };
  store.records[id].fields[path] = { ...wire(f), seq: ++store.seq };
};

/**
 * Take records from another device into the store. A field stays out when the
 * device that made it does not count, its signature does not hold, it is not
 * what a record may hold, or there is no room for it. One stamped too far
 * ahead waits: it is not taken, and waiting says to ask for it again.
 * First who is connected to whom, then who is Disconnected, then the rest.
 *
 * check: { signed(publicKey, message, sig), idOf(x, s) }.
 * Returns { changed, refused, waiting, newest: the newest stamp taken or null }.
 */
export function takeRecords(store, me, records, { now, check, uses = () => false, limits = LIMITS }) {
  const out = { changed: 0, refused: 0, waiting: false, newest: null };
  const room = roomIn(store, me, uses, limits);
  let who = countedDevices(store, me);
  let forged = 0;
  const one = (type, k, path, f) => {
    if (forged > MAX_FORGED) { out.refused++; return false; }
    const had = own(fieldsOf(store, type, k), path) ? fieldsOf(store, type, k)[path] : undefined;
    const no = () => { out.refused++; return false; };
    if (!fieldOk(type, k, path, f)) return no();
    if (!wins(f, had)) return false;
    const by = who.keys.get(parseStamp(f.at).device);
    if (!by || typeof f.sig !== 'string') return no();
    if (type === DEVICES && check.idOf(f.v.x, f.v.s) !== path) return no();
    if (type === REVOKED && !who.known.has(splitKey(path)[1])) return no();
    // Room before the signature: a flood costs no arithmetic.
    if (!room.fits(type, k, path, f, had)) return no();
    if (!check.signed(by.s, fieldMessage(type, k, path, f), f.sig)) { forged++; return no(); }
    if (stampWall(f.at) > now + MAX_AHEAD_MS) { out.waiting = true; return false; }
    room.take(type, k, path, f, had);
    put(store, type, k, path, f);
    out.changed++;
    if (!out.newest || f.at > out.newest) out.newest = f.at;
    return true;
  };
  const list = (Array.isArray(records) ? records : []).filter((r) => isObj(r) && isObj(r.fields) && recordOk(r.type, r.key));
  const each = (r) => { for (const path of sortKeys(r.fields)) one(r.type, r.key, path, r.fields[path]); };
  // A connection counts once the device that says so does, so follow them from here.
  const said = new Map();
  for (const r of list) if (r.type === DEVICES) said.set(r.key, [...(said.get(r.key) || []), r]);
  for (const by of who.keys.keys()) {
    for (const r of said.get(by) || []) for (const id of sortKeys(r.fields)) {
      if (one(DEVICES, by, id, r.fields[id])) { who.known.add(id); if (!who.gone.has(id) && !who.keys.has(id)) who.keys.set(id, r.fields[id].v); }
    }
  }
  for (const r of list) if (r.type === REVOKED) each(r);
  who = countedDevices(store, me);
  for (const r of list) if (r.type !== REVOKED && r.type !== DEVICES) each(r);
  return out;
}

/**
 * After a Disconnect: what a device that no longer counts made is this
 * device's word now (signed again, with the time it was made, so a newer
 * change elsewhere still wins) where something here uses it, and dropped where
 * nothing does. Every device does this for what it keeps, so all end up with
 * the same values. sign(message) -> sig. Returns how many fields were dropped.
 */
export function storeSettle(store, me, { uses = () => false, sign } = {}) {
  const who = countedDevices(store, me);
  let dropped = 0;
  for (const rid of sortKeys(store.records)) {
    const r = store.records[rid];
    for (const path of sortKeys(r.fields)) {
      const f = r.fields[path];
      const st = parseStamp(f.at);
      if (who.keys.has(st.device)) continue;
      const keep = r.type === REVOKED ? who.known.has(splitKey(path)[1]) : r.type !== DEVICES && uses(r.type, r.key, path, f);
      if (keep) again(store, me, r, path, f, formatStamp(st.l, st.c, me.id), sign);
      else { delete r.fields[path]; dropped++; }
    }
    if (!Object.keys(r.fields).length) delete store.records[rid];
  }
  return dropped;
}
/** A field as this device's own word: a new stamp and signature. */
function again(store, me, r, path, f, at, sign) {
  const mine = { ...wire(f), at };
  mine.sig = sign(fieldMessage(r.type, r.key, path, mine));
  put(store, r.type, r.key, path, mine);
}

/**
 * After this computer's clock was ahead: a clock state, and fields here, more
 * than HEAL_MS ahead of the wall clock would win over every change to come.
 * The clock starts again at now, and those fields are stamped again, now.
 * Only while another device's clock says the same time: alone, a clock that is
 * behind now looks just like one that was ahead before.
 */
export function storeHeal(store, me, clock, { now, sign }) {
  const limit = now + HEAL_MS;
  let newest = null;
  const ahead = [];
  for (const rid of sortKeys(store.records)) for (const path of sortKeys(store.records[rid].fields)) {
    const r = store.records[rid];
    const f = r.fields[path];
    if (stampWall(f.at) > limit) ahead.push([r, path, f]);
    else if (!newest || f.at > newest) newest = f.at;
  }
  if (clock.state.l > limit) { clock.reset(); if (newest) clock.receive(newest); }
  for (const [r, path, f] of ahead) {
    if (r.type === DEVICES && r.key !== me.id) delete r.fields[path]; // its own device's word only: it says it again
    else again(store, me, r, path, f, clock.stamp(), sign);
  }
  return ahead.length;
}

/* ------------------------------------------------------------ packs-state
   The synced view of packs/state.json (ui/still-packs.js, PACK-FORMAT.md):

     apps/<app>/follow                 Follow shared packs
     list/<list>/<pack>/place          its place (list: shared, or an app's own)
     list/<list>/<pack>/on             on or off
     list/<list>/<pack>/asked          its required options were answered
     list/<list>/<pack>/part/<part>    a part switched (never modules)
     list/<list>/<pack>/option/<key>   an option value
     pack/<pack>                       the installed pack: { file: sha256 of the
                                       .stillpack, source, added }

   Never synced: the ten-minute Undo list (removed), module approvals
   (packs/approvals.json, and the modules part), the fingerprint, the
   embedded files and manifest a web store keeps, anything this view does
   not name.

   A list says something about the packs that are here (and BUILT_IN), no more:
   a pack whose file is still on its way, or that only a record knows, is in no
   list here until it is, so an app that writes its list says nothing about it.
   Removing a pack is one word, pack/<pack> gone. What the lists said about it
   stays in the record and counts again when it is back: by Undo, or because
   another device updated it after that.

   What changed here is told against base, this view as this device last left
   it: { lists: [names], v: { path: value } }. A list base does not know (a new
   device, an app that just came or came back) is fresh: nothing of it is sent
   until another device was heard; then it joins: what the others have wins,
   and what no device has is added. An old removal is no device having it. */

/** More removals than this in one batch (or every pack, when more than one) wait for the person. */
export const HOLD_REMOVALS = 2;
export const holdRemovals = (count, installed) => count > HOLD_REMOVALS || (count > 1 && count >= installed);

function listsOf(state) {
  const out = [];
  if (isObj(state.shared)) out.push(['shared', state.shared]);
  for (const app of sortKeys(isObj(state.apps) ? state.apps : {})) {
    const a = state.apps[app];
    if (isObj(a) && (Array.isArray(a.order) || isObj(a.packs))) out.push([app, a]);
  }
  return out;
}

/** The list a path belongs to: shared (with the installed packs), or an app. */
export const listOfPath = (path) => { const p = splitKey(path); return p[0] === 'pack' ? 'shared' : p[1]; };
const inLists = (values, lists) => Object.fromEntries(Object.entries(values).filter(([p]) => lists.includes(listOfPath(p))));
/** Whether a pack is here, for the lists: installed, or one every app brings itself. */
const isHere = (installed, id) => BUILT_IN.includes(id) || (isObj(installed) && own(installed, id));
/** The pack a path is about, or null. */
const packOfPath = (path) => { const p = splitKey(path); return p[0] === 'pack' ? p[1] : p[0] === 'list' ? p[2] : null; };
/** The lists this state speaks for. */
const listsHere = (state) => [...(isObj(state.shared) ? ['shared'] : []), ...sortKeys(isObj(state.apps) ? state.apps : {}).filter((app) => isObj(state.apps[app]))];

/** packs/state.json as flat values. had(path): the place a pack had, kept where it can be. */
export function packsValues(state = {}, had = () => undefined) {
  const v = {};
  const apps = isObj(state.apps) ? state.apps : {};
  for (const app of sortKeys(apps)) {
    const a = apps[app];
    if (isObj(a) && typeof a.follow === 'boolean') v[key('apps', app, 'follow')] = a.follow;
  }
  for (const [name, L] of listsOf(state)) {
    const order = Array.isArray(L.order) ? L.order.filter((id, i, all) => typeof id === 'string' && all.indexOf(id) === i) : [];
    const existing = {};
    for (const id of order) {
      const place = had(key('list', name, id, 'place'));
      if (typeof place === 'number') existing[id] = place;
    }
    const places = assignPlaces(order, existing);
    for (const id of order) v[key('list', name, id, 'place')] = places[id];
    const packs = isObj(L.packs) ? L.packs : {};
    for (const id of sortKeys(packs)) {
      const e = packs[id];
      if (!isObj(e)) continue;
      if (typeof e.on === 'boolean') v[key('list', name, id, 'on')] = e.on;
      if (typeof e.asked === 'boolean') v[key('list', name, id, 'asked')] = e.asked;
      for (const p of sortKeys(isObj(e.parts) ? e.parts : {})) if (p !== 'modules') v[key('list', name, id, 'part', p)] = e.parts[p];
      for (const o of sortKeys(isObj(e.options) ? e.options : {})) if (e.options[o] !== undefined) v[key('list', name, id, 'option', o)] = e.options[o];
    }
  }
  const installed = isObj(state.installed) ? state.installed : {};
  for (const id of sortKeys(installed)) {
    const rec = installed[id];
    if (!isObj(rec)) continue;
    const kept = {};
    for (const k of PACK_KEYS) if (rec[k] !== undefined) kept[k] = clone(rec[k]);
    v[key('pack', id)] = kept;
  }
  return v;
}

/**
 * This device's changes to packs/state.json since base, all stamped `at`:
 * { changes, base }. join: right after another device was heard, the fresh
 * lists join.
 */
export function diffPacksState(fields = {}, state = {}, base, at, { join = false } = {}) {
  const here = listsHere(state);
  const known = here.filter((name) => base?.lists?.includes(name));
  const was = inLists(isObj(base?.v) ? base.v : {}, known);
  const told = valuesOf(fields);
  const values = packsValues(state, (path) => (known.includes(listOfPath(path)) ? was : told)[path]);
  const changes = diffValues(fields, inLists(values, known), was, at);
  // A pack that is not here any more: its own removal says it all.
  for (const path of sortKeys(changes)) if (changes[path].gone && path.startsWith('list/') && !isHere(state.installed, packOfPath(path))) delete changes[path];
  if (!join) return { changes, base: { lists: known, v: inLists(values, known) } };
  // A pack no device has (any more) joins with all this device says about it.
  const has = (path) => own(fields, path) && live(fields[path]);
  const newPack = (id) => id !== null && !BUILT_IN.includes(id) && own(values, key('pack', id)) && !has(key('pack', id));
  for (const path of sortKeys(values)) {
    if (known.includes(listOfPath(path)) || (has(path) && (!newPack(packOfPath(path)) || same(fields[path].v, values[path])))) continue;
    changes[path] = { v: clone(values[path]), at: atOf(at, path) };
  }
  return { changes, base: { lists: [...new Set(['shared', ...here])], v: values } };
}

/** base without some packs: the person keeps what other devices removed, so it is all said anew. */
export const forgetPacks = (base, ids) => ({ ...base, v: Object.fromEntries(Object.entries(base.v).filter(([path]) => !ids.includes(packOfPath(path)))) });
/** The part of a base about some lists, on top of another one (the lists of an app whose file cannot be read now stay as they were). */
export function withLists(base, from, names) {
  const keep = (from?.lists || []).filter((n) => names.includes(n) && !base.lists.includes(n));
  return keep.length ? { lists: [...base.lists, ...keep], v: { ...base.v, ...inLists(from.v, keep) } } : base;
}
/** base without some lists: they are fresh again. */
export const withoutLists = (base, names) => (base ? { lists: base.lists.filter((n) => !names.includes(n)), v: Object.fromEntries(Object.entries(base.v).filter(([p]) => !names.includes(listOfPath(p)))) } : base);

/** The pack files the record names: Map of sha256 to the ids of the packs it says are in it. */
export function filesOf(fields = {}) {
  const out = new Map();
  for (const path of sortKeys(fields)) {
    const f = fields[path];
    if (path.startsWith('pack/') && live(f) && fieldOk(PACKS_STATE, '', path, f)) out.set(f.v.file, [...(out.get(f.v.file) || []), packOfPath(path)]);
  }
  return out;
}

/**
 * The record into packs/state.json: what it says is here changes, what it
 * says is gone goes, and what it has no word on stays as it is.
 *
 * lists: the lists that take part (base.lists; the others are still fresh).
 * Only apps that are here get anything: one that comes later joins then.
 * files: sha256 values present in packs/files/. A pack whose file is not
 * there waits: listed in pending, its file in need, and until it arrives an
 * older version here stays.
 * checked: { sha256: { id, fingerprint, modules } or { refused: true } },
 * what this device found when it checked each file as if dropped
 * (validatePack); a file refused, or holding another pack, is never
 * installed. Given, its fingerprint and modules are kept here, locally.
 * approved: { id: fingerprint }, this device's own module approvals. A
 * pack with modules not approved for its fingerprint is locked: off here,
 * whatever the record says. lock: false leaves that to the apps (the
 * desktop service: it never reads packs/approvals.json; the apps keep a
 * pack that arrived with modules off until it is approved there).
 *
 * A pack this device had that the record removes goes into the Undo list
 * (removed, as the engine's own Remove), at `now`. More than HOLD_REMOVALS
 * at once, or every pack, is held instead: kept as it is here and listed in
 * held, until the person answers (confirm: the ids they agreed to remove).
 * What was held before (heldBefore) stays held, however few are left of it.
 *
 * Returns { state, base, pending, need, removed, held, locked }.
 */
export function applyPacksState(fields = {}, state = {}, { lists: known = ['shared', ...listsHere(state)], files = [], now = Date.now(), confirm = [], held: heldBefore = [], checked = null, approved = {}, lock = true } = {}) {
  const have = new Set(files);
  const next = clone(state) || {};
  const paths = sortKeys(fields).filter((p) => fieldOk(PACKS_STATE, '', p, fields[p]) && known.includes(listOfPath(p))).map((p) => [p, splitKey(p), fields[p]]);
  const goneIds = new Set(paths.filter(([, p, f]) => p[0] === 'pack' && f.gone).map(([, p]) => p[1]));
  const mineAll = isObj(state.installed) ? state.installed : {};
  const before = sortKeys(mineAll).filter((id) => isPackId(id) && isObj(mineAll[id]));

  // Removals: into the Undo list, or held when there are too many at once.
  const goneHere = before.filter((id) => goneIds.has(id));
  const unconfirmed = goneHere.filter((id) => !confirm.includes(id));
  const held = holdRemovals(unconfirmed.length, before.length) ? unconfirmed : unconfirmed.filter((id) => heldBefore.includes(id));
  const removed = goneHere.filter((id) => !held.includes(id));

  // Installed packs.
  const pending = [];
  const need = [];
  const installed = { ...(isObj(next.installed) ? next.installed : {}) };
  for (const id of removed) delete installed[id];
  for (const [, p, f] of paths) {
    if (p[0] !== 'pack' || !live(f)) continue;
    const id = p[1];
    const rec = {};
    for (const k of PACK_KEYS) if (f.v[k] !== undefined) rec[k] = clone(f.v[k]);
    const check = checked && own(checked, rec.file) && isObj(checked[rec.file]) ? checked[rec.file] : null;
    if (!have.has(rec.file)) {
      if (check && (check.refused || check.id !== id)) continue; // no pack, or another one: never asked for again
      pending.push(id);
      if (!need.includes(rec.file)) need.push(rec.file);
      continue;
    }
    if (checked && (!check || check.refused || check.id !== id)) continue;
    const mine = own(mineAll, id) && isObj(mineAll[id]) ? mineAll[id] : null;
    const extra = {};
    if (mine && mine.file === rec.file) for (const k of sortKeys(mine)) if (!PACK_KEYS.includes(k) && !FORBIDDEN.has(k)) extra[k] = clone(mine[k]);
    if (check) { extra.fingerprint = check.fingerprint; extra.modules = !!check.modules; }
    installed[id] = { ...rec, ...extra };
  }
  if (isObj(next.installed) || Object.keys(installed).length) next.installed = installed;

  // Modules not approved here: the pack stays off on this device.
  const locked = !lock ? [] : sortKeys(installed).filter((id) => isObj(installed[id]) && installed[id].modules === true
    && !(own(approved, id) && typeof installed[id].fingerprint === 'string' && approved[id] === installed[id].fingerprint));

  // Lists: told: list -> pack -> what the record says about it there: [what, part or option, field].
  const told = new Map();
  for (const [, p, f] of paths) {
    if (p[0] !== 'list') continue;
    const [, name, id, what, sub] = p;
    if (!told.has(name)) told.set(name, new Map());
    if (!told.get(name).has(id)) told.get(name).set(id, []);
    told.get(name).get(id).push([what, sub, f]);
  }
  const listOut = (name, here) => {
    const packs = {};
    const places = {};
    const herePacks = isObj(here.packs) ? here.packs : {};
    const hereOrder = Array.isArray(here.order) ? here.order : [];
    const words = told.get(name);
    const stays = [];
    for (const id of new Set([...words.keys(), ...Object.keys(herePacks), ...hereOrder])) {
      if (FORBIDDEN.has(id) || removed.includes(id)) continue;
      const say = (isHere(installed, id) && !held.includes(id) && words.get(id)) || [];
      const place = say.find(([what]) => what === 'place')?.[2];
      const about = say.filter(([what]) => what !== 'place');
      if (about.some(([, , f]) => live(f)) || (own(herePacks, id) && !about.length && !place?.gone)) {
        // No word on it being on: the list was never told to turn it on (still-packs.js, told).
        const e = { parts: {}, options: {}, ...(isObj(herePacks[id]) ? clone(herePacks[id]) : {}) };
        for (const [what, sub, f] of about) {
          const o = what === 'part' ? e.parts : what === 'option' ? e.options : e;
          if (live(f)) o[sub ?? what] = clone(f.v); else delete o[sub ?? what];
        }
        packs[id] = e;
      }
      if (live(place)) places[id] = place.v; else if (!place && hereOrder.includes(id)) stays.push(id);
    }
    const order = orderFromPlaces(places);
    // No word on its place: where it is here.
    for (const id of stays.sort((a, b) => hereOrder.indexOf(a) - hereOrder.indexOf(b))) order.splice(Math.min(hereOrder.indexOf(id), order.length), 0, id);
    return { order, packs: Object.fromEntries(sortKeys(packs).map((id) => [id, packs[id]])) };
  };
  if (told.has('shared')) next.shared = { ...(isObj(next.shared) ? next.shared : {}), ...listOut('shared', isObj(state.shared) ? state.shared : {}) };

  // The apps here: Follow shared packs, and an app's own list.
  for (const app of sortKeys(isObj(next.apps) ? next.apps : {})) {
    const out = next.apps[app];
    if (!isObj(out)) continue;
    const f = own(fields, key('apps', app, 'follow')) && known.includes(app) ? fields[key('apps', app, 'follow')] : null;
    if (live(f) && typeof f.v === 'boolean') out.follow = f.v; else if (f?.gone) delete out.follow;
    if (!told.has(app)) continue;
    const L = listOut(app, out);
    delete out.order;
    delete out.packs;
    if (L.order.length || Object.keys(L.packs).length) Object.assign(out, L);
  }
  // Locked packs are off here, in every list.
  for (const L of [next.shared, ...Object.values(isObj(next.apps) ? next.apps : {})]) {
    if (!isObj(L) || !isObj(L.packs)) continue;
    for (const id of locked) if (own(L.packs, id) && isObj(L.packs[id])) L.packs[id].on = false;
  }

  // The Undo list, as the engine's own Remove writes it.
  if (removed.length) {
    let undo = Array.isArray(next.removed) ? next.removed : [];
    const hereLists = listsOf(state).filter(([name, L]) => name === 'shared' || Array.isArray(L.order));
    for (const id of removed) {
      const snap = {};
      for (const [name, L] of hereLists) {
        const e = isObj(L.packs) && own(L.packs, id) && isObj(L.packs[id]) ? L.packs[id] : null;
        if (e) snap[name] = { index: Math.max(0, (Array.isArray(L.order) ? L.order : []).indexOf(id)), entry: clone(e) };
      }
      const rec = mineAll[id];
      const tomb = own(fields, key('pack', id)) ? fields[key('pack', id)] : null;
      const entry = { id, at: now, installed: clone(rec), lists: snap, name: typeof rec.name === 'string' ? rec.name : id };
      if (tomb?.gone) entry.by = parseStamp(tomb.at)?.device;
      undo = undo.filter((r) => !(isObj(r) && r.id === id));
      undo.push(entry);
    }
    next.removed = undo;
  }
  const values = packsValues(next, (path) => (own(fields, path) && live(fields[path]) ? fields[path].v : undefined));
  return { state: next, base: { lists: listsHere(next).filter((name) => known.includes(name)), v: inLists(values, known) }, pending, need, removed, held, locked };
}

/* ------------------------------------------------------------ settings and own
   What a person set in one app, for that app on their other devices, as the
   apps keep it ({ settings, layout, arrange, gestures }, PACK-FORMAT.md):

     settings|<app>      <key>                      a setting
     profile|<app>/own   layout/<form>              the layout they picked: { layout, options }
                         arrange/<form>/<option>    one layout option
                         gesture/<trigger>          what they put on a gesture or a key

   Here one path names either: setting/<key>, or the own path as it is.

   Only what the app's contract on this device offers takes part (own:
   ownOf(contract) in still-packs.js: { paths, check }), checked before it
   goes out and again before it comes in: settings marked local, keys and
   values the contract does not have stay where they are, on both sides.

   What changed here is told against base, the values as this device last
   left them ({ made, values: { path: { v } } }, { path: {} } for none), not
   against the record: a value another device's newer app knows and this one
   does not is no removal here. A path seen for the first time is fresh: the
   first sync after it joins (what the others have wins, what no device has is
   added; an old reset is no device having it), unless the person changes it
   before that. A value the contract does not take any more (an app update)
   stays here and in base, so what the person picks next is a change.

   made is the app's own mark on its file (user.made, PACK-FORMAT.md), written
   once when the file is new. Another mark than base has: the app starts with
   a new file, so all is fresh. The same mark and values gone: the person
   reset them, and that goes to the other devices. */

/** The record and its path a value of a person's own sits in: [type, key, path]. */
export const ownRecord = (app, path) => (path.startsWith('setting/') ? ['settings', app, path.slice(8)] : ['profile', `${app}/${OWN}`, path]);

/** One app's own fields from the store, by path. */
export function ownFields(store, app) {
  const of = (type, k) => { const id = recordId(type, k); return own(store.records, id) ? store.records[id].fields : {}; };
  const out = Object.create(null);
  for (const [p, f] of Object.entries(of('settings', app))) out[`setting/${p}`] = f;
  for (const [p, f] of Object.entries(of('profile', `${app}/${OWN}`))) out[p] = f;
  return out;
}

const OWN_PLACE = { setting: 'settings', layout: 'layout', arrange: 'arrange', gesture: 'gestures' };
const ownPlace = (path) => { const [what, ...rest] = splitKey(path); return own(OWN_PLACE, what) ? [OWN_PLACE[what], ...rest] : null; };
/** The value at a path of a person's own ({ settings, layout, arrange, gestures }), or undefined. */
export function ownGet(user, path) {
  let v = user;
  for (const k of ownPlace(path) || ['']) { if (!isObj(v) || !own(v, k)) return undefined; v = v[k]; }
  return v;
}
/** Sets it in place (undefined takes it away). */
export function ownSet(user, path, value) {
  const place = ownPlace(path);
  if (!place || place.some((k) => FORBIDDEN.has(k))) return;
  const last = place.pop();
  let o = user;
  for (const k of place) {
    if (!own(o, k) || !isObj(o[k])) { if (value === undefined) return; o[k] = {}; }
    o = o[k];
  }
  if (value === undefined) delete o[last]; else o[last] = clone(value);
}
/** Every path a person's own has a value at, whatever the contract says. */
export function ownPaths(user) {
  const of = (what, o) => sortKeys(isObj(o) ? o : {}).map((k) => key(what, k));
  const u = isObj(user) ? user : {};
  return [...of('setting', u.settings), ...of('layout', u.layout), ...of('gesture', u.gestures),
    ...sortKeys(isObj(u.arrange) ? u.arrange : {}).flatMap((form) => sortKeys(isObj(u.arrange[form]) ? u.arrange[form] : {}).map((k) => key('arrange', form, k)))].sort();
}

const absent = (v) => v === undefined;
const sameRaw = (a, b) => (absent(a) || absent(b) ? absent(a) && absent(b) : same(a, b));
const checkedOwn = (contract, path, v) => {
  const r = absent(v) ? null : contract.check(path, v);
  return r && own(r, 'ok') ? r.ok : undefined;
};
/** What another device sent, with what of a layout stays on this device (an option marked local) as it was here. */
const withHere = (contract, path, raw, value) => {
  if (!path.startsWith('layout/') || !isObj(raw) || raw.layout !== value.layout || !isObj(raw.options)) return value;
  const taken = checkedOwn(contract, path, raw)?.options || {};
  const stays = Object.entries(raw.options).filter(([k]) => !own(taken, k) && !FORBIDDEN.has(k));
  return stays.length ? { ...value, options: { ...Object.fromEntries(stays), ...value.options } } : value;
};
/** Whether a value the contract takes is one a record can hold. */
const travels = (path, v) => { const [type, k, p] = ownRecord('still', path); return valueOk(type, k, splitKey(p), v); };
const ownScope = (contract) => contract.paths.filter((p) => { const [type, k, path] = ownRecord('still', p); return pathOk(type, k, splitKey(path)); }).sort();

/**
 * What the person changed in one app since base, stamped `at`: { changes, base }.
 * join: right after hearing from another device, fresh values the record has
 * no value for are added.
 */
export function diffOwn(fields, user, base, at, { own: contract, join = false }) {
  const changes = {};
  const next = {};
  const made = isObj(user) && typeof user.made === 'string' ? user.made : null;
  const before = isObj(base?.values) && base.made === made ? base.values : {};
  for (const path of ownScope(contract)) {
    const raw = ownGet(user, path);
    const value = checkedOwn(contract, path, raw);
    const was = own(before, path) && isObj(before[path]) ? before[path] : null;
    if (!absent(raw) && (absent(value) || !travels(path, value))) { // not a value of this contract, or none that can travel: it stays here, and is no removal
      next[path] = { v: clone(raw), ...(!was || was.fresh ? { fresh: true } : {}) };
      continue;
    }
    const moved = !!was && !sameRaw(was.v, raw) && !(was.fresh && absent(raw));
    const f = fields[path];
    next[path] = absent(raw) ? {} : { v: clone(raw) };
    if (moved) {
      if (absent(raw)) { if (live(f)) changes[path] = { gone: true, at }; } else if (!live(f) || !same(f.v, value)) changes[path] = { v: clone(value), at };
    } else if (!was || was.fresh) {
      if (!join) next[path].fresh = true;
      else if (!live(f) && !absent(value)) changes[path] = { v: clone(value), at };
    }
  }
  return { changes, base: { made, values: next } };
}

/**
 * The record into a person's own, for one app: { user, base }. A value this
 * contract does not take leaves what is here, and so does a value here that
 * cannot travel, or one still fresh in base (as diffOwn gave it).
 */
export function applyOwn(fields, user, { own: contract, base }) {
  const next = clone(isObj(user) ? user : {});
  const values = {};
  for (const path of ownScope(contract)) {
    const f = fields[path];
    if (base?.values?.[path]?.fresh) { values[path] = clone(base.values[path]); continue; }
    const here = checkedOwn(contract, path, ownGet(next, path));
    if (!absent(here) && !travels(path, here)) { values[path] = { v: clone(ownGet(next, path)) }; continue; }
    if (live(f)) {
      const value = checkedOwn(contract, path, f.v);
      if (!absent(value) && !sameRaw(here, value)) ownSet(next, path, withHere(contract, path, ownGet(next, path), value));
    } else if (f) ownSet(next, path, undefined);
    const raw = ownGet(next, path);
    values[path] = absent(raw) ? {} : { v: clone(raw) };
  }
  return { user: next, base: { made: typeof next.made === 'string' ? next.made : null, values } };
}

/**
 * Two changes to one person's own at the same time: mine (what sync brought)
 * goes onto theirs (what the app wrote meanwhile) where the app left the
 * value alone. Where it did not, the app's is the newer one and stays.
 */
export function mergeOwn(base, mine, theirs) {
  const out = clone(isObj(theirs) ? theirs : {});
  for (const path of new Set([...ownPaths(base), ...ownPaths(mine)])) {
    const b = ownGet(base, path);
    const m = ownGet(mine, path);
    if (!sameRaw(b, m) && sameRaw(b, ownGet(theirs, path))) ownSet(out, path, m);
  }
  return out;
}

/* ------------------------------------------------------------ profile
   profile|<app>/<name>: one field per entry (a liked song: likes/<id> =
   true; unliking is a tombstone). The name "own" is taken, above. */

/** An object of synced values as flat values, one level: { key: value }. */
export const flatValues = (obj = {}) => Object.fromEntries(sortKeys(obj).filter((k) => obj[k] !== undefined).map((k) => [seg(k), clone(obj[k])]));
/** The object back from a record's fields. */
export const objectOf = (fields = {}) => Object.fromEntries(Object.entries(valuesOf(fields)).map(([k, v]) => [unseg(k), v]));

/* Still sync: the merge core (plans/HOME-SYNC.md).

   Pure functions, no I/O, no crypto, no clock of its own: the same code runs
   in a page, in Node (ui/sync/peer.mjs) and, as a Kotlin twin, on the phone
   (android-kit, app.still.kit.sync). Both run the fixtures in ui/sync/fixtures.

   A record is { type, key, fields }. Every field is one value that changes on
   its own (a pack's place, on or off, one option) and carries when and where
   it changed, as a hybrid logical clock stamp:

     { v: <json>, at: "<wall 12 hex>-<count 4 hex>-<device 16 hex>" }
     { gone: true, at }                     removed: a tombstone, kept 30 days

   Stamps compare as plain strings. The newest stamp wins per field.

   Everything a peer sends is checked against what a record may hold
   (fieldOk) before it is merged: a path names only known parts with ids
   that pass the pack, app and key rules, a value is the right kind. A field
   change also carries `sig`, the origin device's signature over
   fieldMessage(); the peer checks it (ui/sync/peer.mjs). */

export const SYNC_PROTOCOL = 1;
export const DAY_MS = 24 * 60 * 60 * 1000;
export const TOMBSTONE_DAYS = 30;
/** A stamp further ahead of this device's own clock is refused. */
export const MAX_AHEAD_MS = 10 * 60 * 1000;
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

/** A clock for one device: { stamp(), receive(stamp), state }. now() is the wall clock. */
export function createClock(device, { now = Date.now, state = { l: 0, c: 0 } } = {}) {
  if (!isDeviceId(device)) throw new Error('A device id is 16 hex letters');
  let s = { l: state.l || 0, c: state.c || 0 };
  return {
    device,
    stamp() { s = tick(s, now()); return formatStamp(s.l, s.c, device); },
    receive(stamp) { s = receive(s, stamp, now()); },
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

const validField = (f) => isObj(f) && !!parseStamp(f.at) && (f.gone === true || Object.hasOwn(f, 'v')) && (f.sig === undefined || typeof f.sig === 'string');
/** Names that would reach an object's prototype: never a path segment, never a key. */
const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);
const safePath = (p) => typeof p === 'string' && p.length > 0 && p.length <= 512 && !splitKey(p).some((s) => FORBIDDEN.has(s) || s === '');

/**
 * Merge another device's fields into this one's. Per field, the newest stamp wins.
 * notAfter (wall ms): fields stamped later than this are refused (a clock far
 * ahead); by default this computer's clock plus MAX_AHEAD_MS.
 * Returns { fields, changed: [paths], refused: [paths] }; the inputs stay as they were.
 */
export function mergeFields(local = {}, remote = {}, { notAfter = Date.now() + MAX_AHEAD_MS } = {}) {
  const fields = Object.assign(Object.create(null), local);
  const changed = [];
  const refused = [];
  if (!isObj(remote)) return { fields, changed, refused };
  for (const path of sortKeys(remote)) {
    const r = remote[path];
    if (!safePath(path) || !validField(r) || stampWall(r.at) > notAfter) { refused.push(path); continue; }
    if (wins(r, own(local, path) ? local[path] : undefined)) { fields[path] = wire(r); changed.push(path); }
  }
  return { fields, changed, refused };
}

/** Drop tombstones older than the window (30 days), so removals are forgotten only once every device had time to hear them. */
export function prune(fields, now, days = TOMBSTONE_DAYS) {
  const out = {};
  const before = now - days * DAY_MS;
  for (const path of sortKeys(fields)) {
    const f = fields[path];
    if (f.gone && stampWall(f.at) < before) continue;
    out[path] = f;
  }
  return out;
}

/**
 * A device that has not synced for longer than the tombstone window must not
 * bring back what others removed meanwhile: before its first merge it keeps
 * only the fields it changed since it last synced.
 */
export function rejoin(fields, lastSynced) {
  const out = {};
  for (const path of sortKeys(fields)) if (stampWall(fields[path].at) > lastSynced) out[path] = fields[path];
  return out;
}

/**
 * What changed: the flat values (path to value) compared with the record's
 * fields. New or different values get stamp `at`; live fields no longer there
 * become tombstones, unless keep(path) says to leave them (a pack still waiting
 * for its file). One stamp for one moment of change.
 *
 * join: a device syncing for the first time takes what the others already
 * have; only values the record has never seen (not even removed) are added.
 */
export function diffValues(fields = {}, values = {}, at, { keep = () => false, join = false } = {}) {
  const changes = {};
  for (const path of sortKeys(values)) {
    const f = fields[path];
    if (join ? !(path in fields) : !live(f) || !same(f.v, values[path])) changes[path] = { v: clone(values[path]), at };
  }
  if (join) return changes;
  for (const path of sortKeys(fields)) {
    if (live(fields[path]) && !(path in values) && !keep(path)) changes[path] = { gone: true, at };
  }
  return changes;
}

/** The live values of a record's fields: path to value. */
export function valuesOf(fields = {}) {
  const out = {};
  for (const path of sortKeys(fields)) if (live(fields[path])) out[path] = clone(fields[path].v);
  return out;
}

/* ------------------------------------------------------------------ store
   What a device keeps: { seq, records: { "<type>|<key>": { type, key, fields } } }.
   seq counts every field this device took in, its own and others'; each field
   remembers the seq it came with, so a peer asks for "everything after 41". */

export const recordId = (type, k = '') => `${type}|${k}`;
export const emptyStore = () => ({ seq: 0, records: {} });

/**
 * Take fields into the store (a local change or a peer's). A record type this
 * core does not know, and every field fieldOk refuses, stays out.
 * Returns the changed and refused paths.
 */
export function storeMerge(store, type, k, fields, opts) {
  if (!isObj(fields)) return { changed: [], refused: [] };
  if (!recordOk(type, k)) return { changed: [], refused: sortKeys(fields) };
  const ok = Object.create(null);
  const refused = [];
  for (const path of sortKeys(fields)) if (fieldOk(type, k, path, fields[path])) ok[path] = fields[path]; else refused.push(path);
  const id = recordId(type, k);
  const rec = own(store.records, id) ? store.records[id] : (store.records[id] = { type, key: k, fields: {} });
  const m = mergeFields(rec.fields, ok, opts);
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

/** Drop old tombstones in every record. */
export function storePrune(store, now, days = TOMBSTONE_DAYS) {
  for (const rec of Object.values(store.records)) {
    const kept = prune(rec.fields, now, days);
    rec.fields = kept;
  }
  return store;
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
export const RECORD_TYPES = Object.freeze([PACKS_STATE, 'settings', 'profile', REVOKED]);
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
const isOptionKey = rule(/^[a-z0-9]+(?:\.[a-z0-9]+)*$/, 1, 64);
const isSettingKey = rule(/^[A-Za-z0-9]+(?:[._-][A-Za-z0-9]+)*$/, 1, 64);
const isEntry = rule(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/, 1, 128);
const isProfileName = rule(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 1, 40);
/** The profile name kept for a person's own layout, arrangement, gestures and keys (profile|<app>/own). */
export const OWN = 'own';
const isOwn = (type, k) => type === 'profile' && k.split('/')[1] === OWN;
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
    if (a === 'user' && b === 'arrange') return p.length === 4 && FORMS.includes(c) && isSettingKey(d);
    if (a === 'user' && b === 'gesture') return p.length === 3 && isSettingKey(c);
    if (a === 'user') return p.length === 3 && ((b === 'setting' && isSettingKey(c)) || (b === 'layout' && FORMS.includes(c)));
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
  return false;
}

function valueOk(type, k, p, v) {
  if (!small(v)) return false;
  if (type === PACKS_STATE) {
    const what = p[0] === 'list' ? p[3] : p[0] === 'apps' ? 'follow' : p[0];
    if (what === 'follow' || what === 'on' || what === 'asked' || what === 'part') return typeof v === 'boolean';
    if (what === 'place') return typeof v === 'number' && Number.isFinite(v);
    if (what === 'option') return v === null || plain(v, 24);
    if (what === 'pack') return onlyKeys(v, PACK_KEYS) && isSha(v.file) && (v.source === undefined || (typeof v.source === 'string' && v.source.length <= 20)) && (v.added === undefined || (typeof v.added === 'number' && Number.isFinite(v.added)));
    if (what === 'user' && p[1] === 'gesture') return typeof v === 'string' && v.length > 0 && v.length <= 64;
    if (what === 'user' && p[1] === 'arrange') return plain(v, 24);
    if (what === 'user') return p[1] === 'layout' ? isObj(v) : true;
    return false;
  }
  if (type === 'settings') return plain(v);
  if (isOwn(type, k)) return p[0] === 'layout' ? isLayout(v) : p[0] === 'arrange' ? plain(v) : typeof v === 'string' && v.length > 0 && v.length <= 64;
  if (type === REVOKED) return onlyKeys(v, ['name']) && (v.name === undefined || (typeof v.name === 'string' && v.name.length <= 80));
  return true;
}

/** Whether a field may be in this record: a known path, the right kind of value, a valid stamp. Removals of a revocation never are. */
export function fieldOk(type, k, path, f) {
  if (!recordOk(type, k) || !safePath(path) || !validField(f)) return false;
  const p = splitKey(path);
  if (!pathOk(type, k, p)) return false;
  if (f.gone) return type !== REVOKED;
  return valueOk(type, k, p, f.v);
}

/** What a field's signature covers: the record, the path, the stamp and the value (or the removal). */
export const fieldMessage = (type, k, path, f) => `still-field/${SYNC_PROTOCOL}\n${type}\n${k}\n${path}\n${f.at}\n${fieldBody(f)}`;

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
     user/...                          your own settings, layouts and gestures as a
                                       kit before 2026-12-22 sent them, one set for
                                       every app: passed on as they are, never read,
                                       written or removed here (settings and own, below)

   Never synced: the ten-minute Undo list (removed), module approvals
   (packs/approvals.json, and the modules part), the fingerprint, the
   embedded files and manifest a web store keeps, anything this view does
   not name. */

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

/** packs/state.json as flat values. Places keep what the record already has where they can. */
export function packsValues(state = {}, fields = {}) {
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
      const p = key('list', name, id, 'place');
      const f = own(fields, p) ? fields[p] : null;
      if (live(f) && typeof f.v === 'number') existing[id] = f.v;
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

/** The pack a path is about, or null: pack/<id> and list/<list>/<id>/... */
export function packOfPath(path) {
  const p = splitKey(path);
  if (p[0] === 'pack' && p.length === 2) return p[1];
  if (p[0] === 'list' && p.length >= 4) return p[2];
  return null;
}
const isOnPath = (path) => { const p = splitKey(path); return p[0] === 'list' && p.length === 4 && p[3] === 'on'; };

/**
 * This device's changes to packs/state.json since the record last saw it,
 * all stamped `at`. Left alone, neither sent nor turned into removals:
 * pending (packs whose file has not arrived, left out of the state on
 * purpose), held (removals waiting for the person), the on of locked packs
 * (modules not approved here, so off here only), and user/ of an older kit.
 */
export function diffPacksState(fields = {}, state = {}, at, { pending = [], join = false, held = [], locked = [] } = {}) {
  const wait = new Set([...pending, ...held]);
  const lock = new Set(locked);
  const leave = (path) => wait.has(packOfPath(path)) || (lock.has(packOfPath(path)) && isOnPath(path)) || path.startsWith('user/');
  const values = packsValues(state, fields);
  for (const path of Object.keys(values)) if (leave(path)) delete values[path];
  return diffValues(fields, values, at, { keep: leave, join });
}

/**
 * packs/state.json from the record. A section the record knows nothing of
 * (no field, not even a removal) stays as this device has it, unless whole:
 * then the record is all there is (a device back after the tombstone window,
 * whose old fields were dropped by rejoin).
 *
 * files: sha256 values present in packs/files/. A pack whose file is not
 * there waits: left out of `installed`, listed in pending, its file in need.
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
 *
 * Returns { state, pending, need, removed, held, locked }.
 */
export function applyPacksState(fields = {}, state = {}, { files = [], whole = false, now = Date.now(), confirm = [], checked = null, approved = {}, lock = true } = {}) {
  const have = new Set(files);
  const next = clone(state) || {};
  const paths = sortKeys(fields).filter((p) => fieldOk(PACKS_STATE, '', p, fields[p])).map((p) => [p, splitKey(p), fields[p]]);
  const goneIds = new Set(paths.filter(([, p, f]) => p[0] === 'pack' && f.gone).map(([, p]) => p[1]));
  const mineAll = isObj(state.installed) ? state.installed : {};
  const before = sortKeys(mineAll).filter((id) => isPackId(id) && isObj(mineAll[id]));

  // Installed packs.
  const pending = [];
  const need = [];
  const touched = whole || paths.some(([, p]) => p[0] === 'pack');
  if (touched) {
    const installed = {};
    for (const [, p, f] of paths) {
      if (p[0] !== 'pack' || !live(f)) continue;
      const id = p[1];
      const rec = {};
      for (const k of PACK_KEYS) if (f.v[k] !== undefined) rec[k] = clone(f.v[k]);
      const check = checked && own(checked, rec.file) && isObj(checked[rec.file]) ? checked[rec.file] : null;
      if (!have.has(rec.file)) {
        if (check?.refused) continue; // this device already refused that file: never asked for again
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
    next.installed = installed;
  }

  // Removals: into the Undo list, or held when there are too many at once.
  const goneHere = touched ? before.filter((id) => !own(next.installed, id) && !pending.includes(id)) : [];
  const unconfirmed = goneHere.filter((id) => !confirm.includes(id));
  const held = holdRemovals(unconfirmed.length, before.length) ? unconfirmed : [];
  const removed = goneHere.filter((id) => !held.includes(id));
  for (const id of held) next.installed[id] = clone(mineAll[id]);

  // Modules not approved here: the pack stays off on this device.
  const inst = isObj(next.installed) ? next.installed : {};
  const locked = !lock ? [] : sortKeys(inst).filter((id) => isObj(inst[id]) && inst[id].modules === true
    && !(own(approved, id) && typeof inst[id].fingerprint === 'string' && approved[id] === inst[id].fingerprint));

  // Lists.
  const lists = new Map();
  for (const [, p, f] of paths) {
    if (p[0] !== 'list') continue;
    const [, name, id, what, sub] = p;
    let L = lists.get(name);
    if (!L) lists.set(name, L = { places: new Map(), packs: new Map() });
    if (!live(f) || goneIds.has(id)) continue;
    if (what === 'place') { L.places.set(id, f.v); continue; }
    if (!L.packs.has(id)) L.packs.set(id, { parts: {}, options: {} });
    const e = L.packs.get(id);
    if (what === 'on' || what === 'asked') e[what] = f.v;
    else if (what === 'part') e.parts[sub] = f.v;
    else if (what === 'option') e.options[sub] = clone(f.v);
  }
  const localList = (name) => {
    const L = name === 'shared' ? state.shared : isObj(state.apps) && own(state.apps, name) ? state.apps[name] : null;
    return isObj(L) ? L : null;
  };
  const listOut = (name, L) => {
    const here = localList(name);
    const herePacks = here && isObj(here.packs) ? here.packs : {};
    const packs = {};
    for (const id of [...L.packs.keys()].sort()) {
      const e = L.packs.get(id);
      const parts = { ...e.parts };
      const le = own(herePacks, id) && isObj(herePacks[id]) ? herePacks[id] : null;
      if (le && isObj(le.parts) && own(le.parts, 'modules')) parts.modules = le.parts.modules;
      // No word on it: the list was never told to turn it on (still-packs.js, told).
      packs[id] = { ...(typeof e.on === 'boolean' ? { on: e.on } : {}), parts, options: e.options, ...(typeof e.asked === 'boolean' ? { asked: e.asked } : {}) };
    }
    const order = orderFromPlaces(Object.fromEntries(L.places));
    // A held removal keeps its place and entry as they are here.
    const hereOrder = here && Array.isArray(here.order) ? here.order : [];
    const keep = held.filter((id) => hereOrder.includes(id) || own(herePacks, id));
    keep.sort((a, b) => (hereOrder.indexOf(a) >>> 0) - (hereOrder.indexOf(b) >>> 0));
    for (const id of keep) {
      const at = hereOrder.indexOf(id);
      if (!order.includes(id)) order.splice(at < 0 ? order.length : Math.min(at, order.length), 0, id);
      if (own(herePacks, id)) packs[id] = clone(herePacks[id]);
    }
    return { order, packs };
  };
  if (whole && !lists.has('shared')) lists.set('shared', { places: new Map(), packs: new Map() });
  if (lists.has('shared')) next.shared = listOut('shared', lists.get('shared'));

  // Apps: Follow shared packs, and an app's own list.
  const follows = new Map();
  for (const [, p, f] of paths) if (p[0] === 'apps') follows.set(p[1], f);
  const appNames = new Set([...follows.keys(), ...[...lists.keys()].filter((n) => n !== 'shared')]);
  const localApps = isObj(state.apps) ? state.apps : {};
  if (whole) next.apps = {};
  if (appNames.size) {
    next.apps = isObj(next.apps) ? next.apps : {};
    for (const app of [...appNames].sort()) {
      const out = {};
      const f = follows.get(app);
      const mine = own(localApps, app) && isObj(localApps[app]) ? localApps[app] : null;
      if (live(f)) out.follow = f.v;
      else if (!f && !whole && mine && 'follow' in mine) out.follow = mine.follow;
      const L = lists.get(app);
      const lo = L ? listOut(app, L) : null;
      if (lo && (lo.order.length || Object.keys(lo.packs).length)) Object.assign(out, lo);
      else if (!L && !whole && mine) for (const k of ['order', 'packs']) if (k in mine) out[k] = clone(mine[k]);
      next.apps[app] = out;
    }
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
  return { state: next, pending, need, removed, held, locked };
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
   left them ({ path: { v } }, or { path: {} } for none), not against the
   record: a value another device's newer app knows and this one does not is
   no removal here. A path seen for the first time is fresh: the first sync
   after it joins (what the others have wins, the rest is added), unless the
   person changes it before that. */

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
const ownScope = (contract) => contract.paths.filter((p) => { const [type, k, path] = ownRecord('still', p); return pathOk(type, k, splitKey(path)); }).sort();

/**
 * What the person changed in one app since base, stamped `at`: { changes, base }.
 * join: right after hearing from another device, fresh values the record has
 * never seen are added. When nothing is left of more than HOLD_REMOVALS
 * values at once, the app lost its data: that is no removal, all is fresh again.
 */
export function diffOwn(fields, user, base, at, { own: contract, join = false }) {
  const changes = {};
  const next = {};
  const paths = ownScope(contract);
  const before = isObj(base) ? base : {};
  const had = paths.filter((p) => own(before, p) && own(before[p], 'v') && !before[p].fresh);
  const lost = had.length > HOLD_REMOVALS && had.every((p) => absent(ownGet(user, p)));
  for (const path of paths) {
    const raw = ownGet(user, path);
    const value = checkedOwn(contract, path, raw);
    if (!absent(raw) && absent(value)) continue; // not a value of this contract: it stays here, and is no removal
    const was = !lost && own(before, path) && isObj(before[path]) ? before[path] : null;
    const moved = !!was && !sameRaw(was.v, raw) && !(was.fresh && absent(raw));
    const f = fields[path];
    next[path] = absent(raw) ? {} : { v: clone(raw) };
    if (moved) {
      if (absent(raw)) { if (live(f)) changes[path] = { gone: true, at }; } else if (!live(f) || !same(f.v, value)) changes[path] = { v: clone(value), at };
    } else if (!was || was.fresh) {
      if (!join) next[path].fresh = true;
      else if (!f && !absent(value)) changes[path] = { v: clone(value), at };
    }
  }
  return { changes, base: next };
}

/**
 * The record into a person's own, for one app: { user, base }. A value this
 * contract does not take leaves what is here; whole (back after the tombstone
 * window): what the record does not have goes.
 */
export function applyOwn(fields, user, { own: contract, whole = false }) {
  const next = clone(isObj(user) ? user : {});
  const base = {};
  for (const path of ownScope(contract)) {
    const f = fields[path];
    const here = checkedOwn(contract, path, ownGet(next, path));
    if (live(f)) {
      const value = checkedOwn(contract, path, f.v);
      if (!absent(value) && !sameRaw(here, value)) ownSet(next, path, withHere(contract, path, ownGet(next, path), value));
    } else if (f || whole) ownSet(next, path, undefined);
    const raw = ownGet(next, path);
    if (absent(raw)) base[path] = {};
    else if (!absent(checkedOwn(contract, path, raw))) base[path] = { v: clone(raw) };
  }
  return { user: next, base };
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

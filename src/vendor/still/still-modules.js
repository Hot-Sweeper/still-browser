/* Still modules: slots and the code a pack may run in them
   (plans/PACK-FORMAT.md, Modules, phase 2).

   An app lists the parts a pack may replace in contracts/slots.json, each
   with its own version, the state it shows and the actions it offers. A
   pack's module fills one slot. It runs only after the person approved the
   pack on this device (approvals.json, never synced), only in a sealed frame
   (StillUI.slot), and only with what the slot hands it: its state, its
   actions and the resolved look. If anything goes wrong the app's own part
   stays. Never a broken screen.

   This file is pure (no DOM): the slot contract, the module checks (readable
   source, file types, sizes), the frame's content policy and the message
   schemas both ways. still-packs.js validates and resolves with it,
   still-ui.js mounts with it, check.mjs and the marketplace check run it. */

/** The message API between an app and a module's frame. */
export const MODULE_API = 1;
const KB = 1024, MB = 1024 * KB;
export const MODULE_LIMITS = Object.freeze({
  source: 256 * KB, // one .mjs, .js, .css or .kt file
  asset: 512 * KB, // one .svg or .png inside modules/
  wasm: 2 * MB, // one declared .wasm file
  total: 4 * MB, // everything under modules/
  line: 400, // longest line of readable source
  lineFrom: 1 * KB, // files this size and up are held to it
  hosts: 8, // network hosts one module may declare
  ready: 2000, // ms from mount to the module's ready
  message: 64 * KB, // one message from a module, as JSON
  state: 256 * KB, // the state an app hands a slot, as JSON
  rate: 120, // messages from a module per second
  height: 4096, // px a module may ask for
});
/** What may sit under modules/: kind by extension. .kt only under modules/android/ (route A). */
export const MODULE_FILES = Object.freeze({ mjs: 'script', js: 'script', css: 'style', svg: 'asset', png: 'asset', wasm: 'wasm', kt: 'android' });

const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const SLOT_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*(?:\.[a-z0-9]+(?:-[a-z0-9]+)*)+$/;
const ACTION = /^[a-z][a-zA-Z0-9]{0,31}$/;
const APP_ID = /^still(?:-[a-z0-9]+)*$/;
const FORMS = ['phone', 'desktop'];
const HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/* ---------------------------------------------------------------- words
   Merged into the engine's words (packWords in still-packs.js). */
const q = JSON.stringify;
export const MODULE_TEXT = Object.freeze({
  en: {
    // Refused, one plain line.
    moduleType: (name, ext) => `${name}: .${ext} files are not allowed in modules/ (only .mjs, .js, .css, .svg, .png, declared .wasm, and .kt under modules/android/)`,
    moduleKt: (name) => `${name}: .kt files belong in modules/android/`,
    moduleBig: (name, kb) => `${name}: a module file may be ${kb} KB at most`,
    modulesBig: (mb) => `modules/ is larger than ${mb} MB`,
    wasmUndeclared: (name) => `${name}: WebAssembly runs only when a module declares it ("wasm")`,
    assetScript: (name) => `${name}: a picture in modules/ may not carry script, event handlers or embedded pages`,
    assetKind: (name, ext) => `${name} is not a real .${ext} file`,
    // A module left out: after modules[i] (slot).
    moduleSlot: 'needs a slot like still-music.player',
    moduleContract: 'needs "contract", the slot version it was made for',
    moduleWeb: (p) => `${q(p)} is not an .mjs or .js file under modules/ in the pack`,
    moduleCss: (p) => `${q(p)} is not a .css file under modules/ in the pack`,
    moduleWasm: (p) => `${q(p)} is not a .wasm file under modules/ in the pack`,
    moduleHost: (h) => `${q(h)} is not a host name like music.example.org (https only, no ports or wildcards)`,
    moduleHosts: (n) => `declares more than ${n} hosts`,
    moduleTwice: (slot) => `a second module for ${slot}; the last one counts`,
    moduleFor: '"for" names apps (still-*) and forms (phone, desktop)',
    // Not readable source, after the file's name.
    srcUtf8: 'is not UTF-8 text',
    srcMinified: (n) => `has a line of ${n} characters (minified code is not readable source)`,
    srcBlob: 'carries an encoded blob',
    srcMap: 'points at a source map; ship the source itself',
    srcPacked: 'is packed code',
    srcEscapes: 'hides text in escapes',
    srcScriptEnd: 'contains </script or <!--, which ends inline code; write \'<\' + \'/script\'',
    // Notes on the Packs page.
    // slot: its title from the app's contract, quoted (slotTitle).
    slotMissing: (slot, app) => `${app} has no part called ${slot}, so that code waits`,
    slotNewer: (slot, app) => `${slot} needs a newer ${app}; the next one down shows`,
    slotOlder: (slot, app) => `${slot} was made for an older ${app}; the next one down shows`,
    moduleStopped: (slot, why) => `${slot} stopped (${why}); the next one down shows`,
    slotShows: (slot, where) => `${slot} shows ${where}`,
    shows: (where) => `Shows ${where}`,
    showsIn: { phone: 'in the phone layout', desktop: 'in the wide window' },
    slotQuote: (title) => `"${title}"`,
    slotTitles: { tabs: 'Tabs', player: 'Player', controls: 'Player controls', overview: 'Overview', today: 'Today', library: 'Library', toast: 'Toasts', sheet: 'Sheets', 'settings.rows': 'Settings rows' },
    codeOff: 'Its code is off on this device. Turn on Modules to use it',
    codeChanged: 'Its code, name or font changed, so its modules stay off until you turn them on again',
    // Why a module stopped, inside moduleStopped.
    whyTimeout: 'not ready in 2 s',
    whyThrew: (m) => `it failed: ${m}`,
    whyBlocked: (what) => `it tried to reach ${what}`,
    whyCode: 'it tried to run code it does not ship',
    whyMessage: (m) => `a message the slot does not take: ${m}`,
    whyAction: (a) => `an action the slot does not offer: ${a}`,
    whyRate: 'too many messages',
    whyLeft: 'it tried to leave its frame',
    whyLoad: 'it did not load',
    whyHost: 'this app cannot seal modules yet',
    whyFocus: 'it kept taking the keyboard focus',
    whyFrame: 'it tried to open a frame of its own',
    whyAsked: (what) => `it asked for ${what}`,
    whyPassword: 'it asked for a password, which no module may',
    whyTitle: 'it named itself in the computer\'s media controls',
    whyStuck: 'it stopped answering',
    whyMemory: 'it needed too much memory',
    whyBusy: 'it kept the processor busy without a pause',
  },
  de: {
    moduleType: (name, ext) => `${name}: .${ext} Dateien sind in modules/ nicht erlaubt (nur .mjs, .js, .css, .svg, .png, angemeldetes .wasm und .kt in modules/android/)`,
    moduleKt: (name) => `${name}: .kt Dateien gehören nach modules/android/`,
    moduleBig: (name, kb) => `${name}: eine Moduldatei darf höchstens ${kb} KB haben`,
    modulesBig: (mb) => `modules/ ist größer als ${mb} MB`,
    wasmUndeclared: (name) => `${name}: WebAssembly läuft nur, wenn ein Modul es anmeldet ("wasm")`,
    assetScript: (name) => `${name}: ein Bild in modules/ darf kein Skript, keine Ereignis-Handler und keine eingebetteten Seiten tragen`,
    assetKind: (name, ext) => `${name} ist keine echte .${ext} Datei`,
    moduleSlot: 'braucht einen Platz wie still-music.player',
    moduleContract: 'braucht "contract", die Version des Platzes, für die es gebaut ist',
    moduleWeb: (p) => `${q(p)} ist keine .mjs oder .js Datei in modules/ im Pack`,
    moduleCss: (p) => `${q(p)} ist keine .css Datei in modules/ im Pack`,
    moduleWasm: (p) => `${q(p)} ist keine .wasm Datei in modules/ im Pack`,
    moduleHost: (h) => `${q(h)} ist kein Hostname wie music.example.org (nur https, ohne Port und Platzhalter)`,
    moduleHosts: (n) => `nennt mehr als ${n} Hosts`,
    moduleTwice: (slot) => `ein zweites Modul für ${slot}; das letzte zählt`,
    moduleFor: '"for" nennt Apps (still-*) und Formen (phone, desktop)',
    srcUtf8: 'ist kein UTF-8 Text',
    srcMinified: (n) => `hat eine Zeile mit ${n} Zeichen (verkleinerter Code ist kein lesbarer Quelltext)`,
    srcBlob: 'trägt einen kodierten Block',
    srcMap: 'verweist auf eine Source Map; liefere den Quelltext selbst',
    srcPacked: 'ist gepackter Code',
    srcEscapes: 'versteckt Text in Escapes',
    srcScriptEnd: 'enthält </script oder <!--, das beendet eingebetteten Code; schreib \'<\' + \'/script\'',
    slotMissing: (slot, app) => `${app} hat keinen Teil namens ${slot}, darum wartet dieser Code`,
    slotNewer: (slot, app) => `${slot} braucht ein neueres ${app}; es zeigt sich das nächste darunter`,
    slotOlder: (slot, app) => `${slot} ist für ein älteres ${app} gebaut; es zeigt sich das nächste darunter`,
    moduleStopped: (slot, why) => `${slot} wurde beendet (${why}); es zeigt sich das nächste darunter`,
    slotShows: (slot, where) => `${slot} ist ${where} zu sehen`,
    shows: (where) => `Zu sehen ${where}`,
    showsIn: { phone: 'in der Telefon-Ansicht', desktop: 'im breiten Fenster' },
    slotQuote: (title) => `„${title}“`,
    slotTitles: { tabs: 'Tabs', player: 'Player', controls: 'Player-Steuerung', overview: 'Übersicht', today: 'Heute', library: 'Mediathek', toast: 'Hinweise', sheet: 'Blätter', 'settings.rows': 'Zeilen der Einstellungen' },
    codeOff: 'Sein Code ist auf diesem Gerät aus. Schalte Module ein, um ihn zu nutzen',
    codeChanged: 'Code, Name oder Schrift haben sich geändert, darum bleiben seine Module aus, bis du sie wieder einschaltest',
    whyTimeout: 'nicht in 2 s bereit',
    whyThrew: (m) => `Fehler: ${m}`,
    whyBlocked: (what) => `wollte ${what} erreichen`,
    whyCode: 'wollte Code ausführen, den es nicht mitbringt',
    whyMessage: (m) => `eine Nachricht, die der Platz nicht annimmt: ${m}`,
    whyAction: (a) => `eine Aktion, die der Platz nicht anbietet: ${a}`,
    whyRate: 'zu viele Nachrichten',
    whyLeft: 'wollte seinen Rahmen verlassen',
    whyLoad: 'ließ sich nicht laden',
    whyHost: 'diese App kann Module noch nicht abschotten',
    whyFocus: 'hat immer wieder den Tastaturfokus genommen',
    whyFrame: 'wollte einen eigenen Rahmen öffnen',
    whyAsked: (what) => `hat nach ${what} gefragt`,
    whyPassword: 'hat nach einem Passwort gefragt, das darf kein Modul',
    whyTitle: 'hat sich in der Mediensteuerung des Computers einen Namen gegeben',
    whyStuck: 'antwortet nicht mehr',
    whyMemory: 'brauchte zu viel Speicher',
    whyBusy: 'hat den Prozessor ohne Pause beschäftigt',
  },
});

/* --------------------------------------------------------------- schemas
   The tiny schema language a slot's state and its actions' arguments are
   written in (contracts/slots.json):

     "string" | "number" | "integer" | "boolean"
     { "type": "string", "max": 200, "null": true }
     { "type": "number", "min": 0, "max": 1 }
     { "type": "enum", "of": ["a", "b"] }
     { "type": "array", "of": <schema>, "max": 500 }
     { "type": "object", "props": { key: <schema> }, "optional": ["key"] }
     { key: <schema>, ... }   (an object, every key required)

   Objects never take keys they do not name. Strings are 2000 letters at
   most unless "max" says otherwise; arrays 1000 items. */
const SCALARS = ['string', 'number', 'integer', 'boolean'];
/** A schema as written -> its full form, or throws with the reason. */
export function schemaOf(s, where = 'schema', depth = 0) {
  if (depth > 8) throw new Error(`${where}: nested too deep`);
  if (typeof s === 'string') {
    if (!SCALARS.includes(s)) throw new Error(`${where}: "${s}" is not one of ${SCALARS.join(', ')}`);
    return { type: s };
  }
  if (!isObj(s)) throw new Error(`${where}: not a schema`);
  if (!own(s, 'type')) return schemaOf({ type: 'object', props: s }, where, depth);
  const t = s.type;
  const out = { type: t };
  if (s.null === true) out.null = true;
  if (SCALARS.includes(t)) {
    for (const k of ['min', 'max']) if (s[k] != null) { if (typeof s[k] !== 'number') throw new Error(`${where}: ${k} must be a number`); out[k] = s[k]; }
    return out;
  }
  if (t === 'enum') {
    if (!Array.isArray(s.of) || !s.of.length || !s.of.every((x) => ['string', 'number', 'boolean'].includes(typeof x))) throw new Error(`${where}: enum needs "of", a list of plain values`);
    return { ...out, of: [...s.of] };
  }
  if (t === 'array') {
    if (s.max != null && !(Number.isInteger(s.max) && s.max > 0)) throw new Error(`${where}: max must be a whole number`);
    return { ...out, of: schemaOf(s.of, `${where}[]`, depth + 1), max: s.max ?? 1000 };
  }
  if (t === 'object') {
    if (!isObj(s.props)) throw new Error(`${where}: object needs "props"`);
    const props = {};
    for (const [k, v] of Object.entries(s.props)) props[k] = schemaOf(v, `${where}.${k}`, depth + 1);
    const optional = Array.isArray(s.optional) ? s.optional.filter((k) => own(props, k)) : [];
    return { ...out, props, optional };
  }
  throw new Error(`${where}: unknown type "${t}"`);
}
/** null when v fits, otherwise the reason ("tabs[2].title: not a string"). */
export function checkValue(schema, v, where = 'value') {
  if (v === null && schema.null) return null;
  switch (schema.type) {
    case 'string':
      if (typeof v !== 'string') return `${where}: not a string`;
      if (v.length > (schema.max ?? 2000)) return `${where}: longer than ${schema.max ?? 2000}`;
      return null;
    case 'number': case 'integer':
      if (typeof v !== 'number' || !Number.isFinite(v)) return `${where}: not a number`;
      if (schema.type === 'integer' && !Number.isInteger(v)) return `${where}: not a whole number`;
      if (schema.min != null && v < schema.min) return `${where}: below ${schema.min}`;
      if (schema.max != null && v > schema.max) return `${where}: above ${schema.max}`;
      return null;
    case 'boolean': return typeof v === 'boolean' ? null : `${where}: not true or false`;
    case 'enum': return schema.of.includes(v) ? null : `${where}: not one of ${schema.of.join(', ')}`;
    case 'array': {
      if (!Array.isArray(v)) return `${where}: not a list`;
      if (v.length > schema.max) return `${where}: more than ${schema.max} items`;
      for (let i = 0; i < v.length; i++) { const why = checkValue(schema.of, v[i], `${where}[${i}]`); if (why) return why; }
      return null;
    }
    case 'object': {
      if (!isObj(v) || Object.getPrototypeOf(v) !== Object.prototype && Object.getPrototypeOf(v) !== null) return `${where}: not an object`;
      for (const k of Object.keys(v)) if (!own(schema.props, k)) return `${where}.${k}: not part of this slot`;
      for (const [k, s] of Object.entries(schema.props)) {
        if (!own(v, k) || v[k] === undefined) { if (schema.optional.includes(k)) continue; return `${where}.${k}: missing`; }
        const why = checkValue(s, v[k], `${where}.${k}`);
        if (why) return why;
      }
      return null;
    }
    default: return `${where}: unknown schema`;
  }
}
const jsonSize = (v) => { try { return JSON.stringify(v).length; } catch { return Infinity; } };

/* ---------------------------------------------------------------- slots
   contracts/slots.json: { app, version, slots: [{ id, version, area, state,
   actions, sees, title, forms, shows }] }. area: "strip" | "pane" | "row" | "sheet", or
   { kind, minHeight, maxHeight }. actions: { name: <args schema> }. sees:
   what the slot shows a module, in plain words ({ en, de }), for the review sheet.
   title: its name for a person ("Section tabs"), in every message. forms: where the
   app shows it, when not everywhere (["phone"]), and shows: that place in words that
   follow "Shows" ("on the phone's tab bar"). adds: true when the app has nothing of
   its own there, so a module adds the part instead of replacing one. */
export const AREAS = ['strip', 'pane', 'row', 'sheet'];
/** The slots of one app: Map id -> { id, version, area, state, actions, sees }. Throws on a bad contract. */
export function normaliseSlots(slots = [], app = null) {
  const out = new Map();
  for (const [i, s] of (Array.isArray(slots) ? slots : []).entries()) {
    const where = `slots[${i}]`;
    if (!isObj(s) || typeof s.id !== 'string' || !SLOT_ID.test(s.id)) throw new Error(`${where}: "id" must look like ${app || 'still-music'}.player`);
    if (app && s.id.split('.')[0] !== app) throw new Error(`${where}: ${s.id} must start with ${app}.`);
    if (out.has(s.id)) throw new Error(`${where}: ${s.id} is listed twice`);
    if (!Number.isInteger(s.version) || s.version < 1) throw new Error(`${where}: "version" must be a whole number from 1`);
    const a = typeof s.area === 'string' ? { kind: s.area } : isObj(s.area) ? s.area : { kind: 'pane' };
    if (!AREAS.includes(a.kind)) throw new Error(`${where}: area must be one of ${AREAS.join(', ')}`);
    const area = { kind: a.kind, minHeight: Number.isFinite(a.minHeight) ? a.minHeight : 0, maxHeight: Math.min(Number.isFinite(a.maxHeight) ? a.maxHeight : MODULE_LIMITS.height, MODULE_LIMITS.height) };
    const state = schemaOf(s.state ?? {}, `${s.id} state`);
    if (state.type !== 'object') throw new Error(`${where}: state must be an object schema`);
    const actions = {};
    for (const [name, args] of Object.entries(isObj(s.actions) ? s.actions : {})) {
      if (!ACTION.test(name)) throw new Error(`${where}: action "${name}" must be a short camelCase name`);
      actions[name] = schemaOf(args ?? {}, `${s.id} ${name}`);
    }
    // What the slot shows a module, in plain words for the review sheet:
    // { en, de } (an app's build turns its strings key into this) or one string.
    const sees = typeof s.sees === 'string' ? { en: s.sees } : isObj(s.sees) ? s.sees : null;
    if (!sees || typeof sees.en !== 'string' || !sees.en.trim() || Object.values(sees).some((x) => typeof x !== 'string' || x.length > 200)) {
      throw new Error(`${where}: "sees" must say in plain words what the slot shows a module (strings, at most 200 characters)`);
    }
    // Its name and where it shows, in the app's words; an older contract has neither.
    const words = (v) => (typeof v === 'string' && v.trim() ? { en: v } : isObj(v) && typeof v.en === 'string' && v.en.trim() ? { ...v } : null);
    const forms = Array.isArray(s.forms) && s.forms.length && s.forms.every((f) => f === 'phone' || f === 'desktop') ? [...s.forms] : ['desktop', 'phone'];
    out.set(s.id, { id: s.id, version: s.version, area, state, actions, sees: { ...sees }, title: words(s.title), forms, shows: words(s.shows), adds: s.adds === true });
  }
  return out;
}
const slotPart = (slot) => slot.split('.').slice(1).join('.');

/* --------------------------------------------------- readable source
   Modules ship the source a person can read: no minified-only files, no
   encoded blobs, no packed code.

   This is a speed bump, not a security boundary. It turns away code that is
   plainly not meant to be read and keeps honest packs reviewable, but a
   determined author gets past it (known cases, kept as tests in
   packs/test/slot.test.mjs: a blob split into short strings, numbers turned
   into text with String.fromCharCode, long lines in a file under 1 KB,
   escapes kept under the count). What keeps a module in its place is the
   sealed frame and the host guard; what keeps bad modules off the
   marketplace is people reading them. */
/** null, or [key, ...args] in MODULE_TEXT saying why a file is not readable source. */
export function sourceProblem(path, bytes) {
  let s;
  try { s = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return ['srcUtf8']; }
  const long = s.split(/\r?\n/).reduce((m, l) => Math.max(m, l.length), 0);
  if (bytes.length >= MODULE_LIMITS.lineFrom && long > MODULE_LIMITS.line) return ['srcMinified', long];
  if (/[A-Za-z0-9+/=]{200,}/.test(s)) return ['srcBlob'];
  // From a line's own start, so a file of empty lines is read once and not once per line.
  if (/(?:^|[\n\r\u2028\u2029])[^\S\n\r\u2028\u2029]*(?:\/\/|\/\*)[#@]\s*sourceMappingURL=/.test(s)) return ['srcMap'];
  if (/eval\s*\(\s*function\s*\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k/.test(s)) return ['srcPacked'];
  if ((s.match(/\\x[0-9a-f]{2}|\\u[0-9a-f]{4}/gi) || []).length > 40) return ['srcEscapes'];
  if (/\.(mjs|js)$/.test(path) && /<\/script|<!--|<script/i.test(s)) return ['srcScriptEnd'];
  return null;
}
const sayIn = (W, key, args = []) => { const v = W?.[key] ?? MODULE_TEXT.en[key]; return typeof v === 'function' ? v(...args) : v ?? key; };

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const WASM_MAGIC = [0x00, 0x61, 0x73, 0x6d];
const startsWith = (data, magic) => data.length >= magic.length && magic.every((b, i) => data[i] === b);
/* What would make a picture run: script, handlers, links to javascript:,
   embedded pages or styles that fetch. Cheap and strict; a real icon has none. */
const SVG_ACTIVE = /<\s*(script|foreignObject|iframe|embed|object|handler|listener)\b|\son[a-z]+\s*=|javascript:|data:text\/html|@import|<!ENTITY/i;
/** A file under modules/ on install: null, or [refusal key, ...args]. */
export function moduleFileProblem(name, data) {
  const ext = name.split('.').pop();
  const kind = own(MODULE_FILES, ext) ? MODULE_FILES[ext] : null;
  if (!kind) return ['moduleType', name, ext];
  if (kind === 'android' && !name.startsWith('modules/android/')) return ['moduleKt', name];
  const cap = kind === 'wasm' ? MODULE_LIMITS.wasm : kind === 'asset' ? MODULE_LIMITS.asset : MODULE_LIMITS.source;
  if (data.length > cap) return ['moduleBig', name, cap / KB];
  // Pictures are pictures and WebAssembly is WebAssembly, nothing that decodes as script.
  if (ext === 'png' && !startsWith(data, PNG_MAGIC)) return ['assetKind', name, ext];
  if (ext === 'wasm' && !startsWith(data, WASM_MAGIC)) return ['assetKind', name, ext];
  if (ext === 'svg') {
    let s;
    try { s = new TextDecoder('utf-8', { fatal: true }).decode(data); } catch { return ['assetKind', name, ext]; }
    if (!/<svg[\s>]/i.test(s)) return ['assetKind', name, ext];
    if (SVG_ACTIVE.test(s)) return ['assetScript', name];
  }
  return null;
}

const forOk = (f) => isObj(f) && (f.apps == null || (Array.isArray(f.apps) && f.apps.every((a) => typeof a === 'string' && APP_ID.test(a)))) && (f.forms == null || (Array.isArray(f.forms) && f.forms.every((x) => FORMS.includes(x))));
/**
 * The pack's module entries, checked: { modules, dropped }. Each module:
 * { slot, contract, web, css, wasm: [paths], hosts: [names], android, for }.
 * A module with neither a web file nor an Android build is kept as declared:
 * it shows on the review sheet and never runs (the marketplace refuses it).
 * A module that breaks a rule is left out with a reason; the pack's values
 * still install. W: the engine's words.
 */
export function checkModules(entries, files = new Map(), W = null) {
  const modules = [], dropped = [], places = new Map();
  const isFile = (p, re) => typeof p === 'string' && p.startsWith('modules/') && !p.startsWith('modules/android/') && re.test(p) && files.has(p);
  for (const [i, x] of (Array.isArray(entries) ? entries : []).entries()) {
    const where = `modules[${i}]${isObj(x) && typeof x.slot === 'string' ? ` (${x.slot})` : ''}`;
    const drop = (key, ...args) => dropped.push({ where, reason: sayIn(W, key, args) });
    if (!isObj(x) || typeof x.slot !== 'string' || !SLOT_ID.test(x.slot)) { drop('moduleSlot'); continue; }
    if (!Number.isInteger(x.contract) || x.contract < 1) { drop('moduleContract'); continue; }
    const web = x.web == null ? null : x.web;
    if (web != null && !isFile(web, /\.(mjs|js)$/)) { drop('moduleWeb', web); continue; }
    const css = x.css == null ? null : x.css;
    if (css != null && !isFile(css, /\.css$/)) { drop('moduleCss', css); continue; }
    const wasm = Array.isArray(x.wasm) ? x.wasm : x.wasm == null ? [] : [x.wasm];
    const badWasm = wasm.find((p) => !isFile(p, /\.wasm$/));
    if (badWasm !== undefined) { drop('moduleWasm', badWasm); continue; }
    const net = Array.isArray(x.permissions?.network) ? x.permissions.network : [];
    if (net.length > MODULE_LIMITS.hosts) { drop('moduleHosts', MODULE_LIMITS.hosts); continue; }
    const badHost = net.find((h) => typeof h !== 'string' || !HOST.test(h));
    if (badHost !== undefined) { drop('moduleHost', badHost); continue; }
    if (x.for != null && !forOk(x.for)) { drop('moduleFor'); continue; }
    const android = isObj(x.android) ? (x.android.web === true ? { web: true } : typeof x.android.build === 'string' ? { build: x.android.build.replace(/\/?$/, '/') } : null) : null;
    let unreadable = null;
    for (const p of [web, css].filter(Boolean)) { const why = sourceProblem(p, files.get(p)); if (why) { unreadable = `${p} ${sayIn(W, why[0], why.slice(1))}`; break; } }
    if (!unreadable && android?.build) {
      for (const p of [...files.keys()].filter((f) => f.startsWith(android.build) && f.endsWith('.kt'))) { const why = sourceProblem(p, files.get(p)); if (why) { unreadable = `${p} ${sayIn(W, why[0], why.slice(1))}`; break; } }
    }
    if (unreadable) { dropped.push({ where, reason: unreadable }); continue; }
    const m = { slot: x.slot, contract: x.contract, web, css, wasm: [...wasm], hosts: [...new Set(net)], android };
    if (x.for != null) m.for = x.for;
    // The last entry for a place counts, as everywhere: one for the desktop and one for the phone stand side by
    // side, and one that is for all an earlier one is for takes its place.
    const all = (one) => ['apps', 'forms'].every((k) => !m.for?.[k] || (Array.isArray(one.for?.[k]) && one.for[k].every((v) => m.for[k].includes(v))));
    for (const one of modules.filter((o) => o.slot === m.slot && o.contract === m.contract && all(o))) {
      modules.splice(modules.indexOf(one), 1);
      dropped.push({ where: places.get(one), reason: sayIn(W, 'moduleTwice', [m.slot]) });
    }
    places.set(m, where);
    modules.push(m);
  }
  return { modules, dropped };
}
/** Every .wasm under modules/ some module declares, or the first one none does. */
export function undeclaredWasm(entries, files) {
  const declared = new Set((Array.isArray(entries) ? entries : []).flatMap((x) => (isObj(x) ? (Array.isArray(x.wasm) ? x.wasm : x.wasm ? [x.wasm] : []) : [])));
  return [...files.keys()].find((p) => p.startsWith('modules/') && p.endsWith('.wasm') && !declared.has(p)) || null;
}

/**
 * Readable source for every module of a manifest: [reason]. Empty when each
 * module's code is there and a person can read it. The marketplace check
 * refuses a pack with any reason; the apps leave that module out.
 */
export function moduleSourceProblems(manifest, files = new Map()) {
  const out = [];
  const modules = Array.isArray(manifest?.modules) ? manifest.modules : [];
  modules.forEach((m, i) => {
    const where = `modules[${i}]${m?.slot ? ` (${m.slot})` : ''}`;
    const sources = [];
    if (typeof m?.web === 'string') sources.push(m.web);
    if (typeof m?.css === 'string') sources.push(m.css);
    const build = typeof m?.android?.build === 'string' ? m.android.build.replace(/\/?$/, '/') : null;
    if (build) {
      const kt = [...(files?.keys?.() || [])].filter((p) => p.startsWith(build) && p.endsWith('.kt'));
      if (!kt.length) out.push(`${where}: android build ${build} has no .kt source`);
      sources.push(...kt);
    }
    if (!sources.length) { out.push(`${where} has no readable source in the pack`); return; }
    for (const p of sources) {
      if (!files?.has?.(p)) { out.push(`${where}: ${p} is not in the pack`); continue; }
      if (!/^modules\//.test(p) || !/\.(mjs|js|css|kt)$/.test(p)) { out.push(`${where}: ${p} must be an .mjs, .js, .css or .kt file under modules/`); continue; }
      const why = sourceProblem(p, files.get(p));
      if (why) out.push(`${where}: ${p} ${sayIn(null, why[0], why.slice(1))}`);
    }
  });
  const w = undeclaredWasm(modules, files || new Map());
  if (w) out.push(`${w}: ${MODULE_TEXT.en.wasmUndeclared(w).split(': ')[1]}`);
  return out;
}

/* ------------------------------------------------------------ resolving
   Which module fills a slot: the top pack that is on, approved on this
   device, has a module for the slot made for the slot's version, and has
   not failed in this session. Others give way with a note. */
/**
 * layers: [{ id, name, modules, approved, failed: Set(slot) }] top first.
 * Returns { layer, module } or null, and pushes notes { id, key, args }.
 */
/** A pack's module for a slot here: the last entry that fits, before one made for another version of it. */
export function moduleFor(modules, slot, form = null) {
  const mine = modules.filter((x) => x.slot === slot.id && x.web && (!x.for?.forms || !form || x.for.forms.includes(form))).reverse();
  return mine.find((x) => x.contract === slot.version) || mine[0] || null;
}
export function resolveSlot(layers, slot, { form = null, notes = [] } = {}) {
  for (const L of layers) {
    const m = moduleFor(L.modules, slot, form);
    if (!m || !L.approved) continue;
    if (L.failed?.has(slot.id)) continue;
    if (m.contract > slot.version) { notes.push({ id: L.id, key: 'slotNewer', slot: slot.id }); continue; }
    if (m.contract < slot.version) { notes.push({ id: L.id, key: 'slotOlder', slot: slot.id }); continue; }
    return { layer: L, module: m };
  }
  return null;
}
/** The notes a pack's modules get from the app's slots, without mounting: [{ key, slot }]. */
export function slotNotes(modules, slots, app) {
  const out = [];
  for (const m of modules) {
    if (!m.web || m.slot.split('.')[0] !== app || out.some((n) => n.slot === m.slot)) continue;
    const s = slots.get(m.slot);
    if (s && modules.some((x) => x.web && x.slot === m.slot && x.contract === s.version)) continue;
    if (!s) out.push({ key: 'slotMissing', slot: m.slot });
    else if (m.contract > s.version) out.push({ key: 'slotNewer', slot: m.slot });
    else if (m.contract < s.version) out.push({ key: 'slotOlder', slot: m.slot });
  }
  return out;
}
const inLang = (v, lang) => v?.[lang] || v?.en || null;
/** What each Still app calls its slots, for a pack looked at in another app, whose own contract does not know them.
    kit/test/reference.test.mjs holds this to reference/contracts.json. */
export const SLOT_NAMES = Object.freeze({
  'still.newtab': { en: 'New tab section', de: 'Bereich im neuen Tab' },
  'still.strip': { en: 'Strip in the bar', de: 'Streifen in der Leiste' },
  'still-music.tabs': { en: 'Section tabs', de: 'Tabs der Bereiche' },
  'still-music.player': { en: 'Player bar', de: 'Player-Leiste' },
  'still-music.full': { en: 'Full player', de: 'Großer Player' },
  'still-music.panel': { en: 'Now playing panel', de: 'Läuft gerade' },
  'still-music.library': { en: 'Library head', de: 'Kopf der Mediathek' },
  'still-player.controls': { en: 'Player controls', de: 'Steuerung' },
  'still-player.song': { en: 'Song card', de: 'Liedkarte' },
  'still-storage.overview': { en: 'Drive summary', de: 'Laufwerksübersicht' },
  'still-storage.details': { en: 'Details', de: 'Details' },
  'still-health.today': { en: 'Progress of the day', de: 'Fortschritt des Tages' },
  'still-health.water': { en: 'Water amount', de: 'Trinkmenge' },
});
/** What a person calls a slot: its title in the app's contract, the one its own app gives it, a usual name, or its id made readable. Never the id itself. */
export function slotTitle(slots, id, W = MODULE_TEXT.en, lang = 'en') {
  const part = slotPart(id) || id;
  const plain = part.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[._-]+/g, ' ').toLowerCase();
  return inLang(slots?.get(id)?.title, lang) || inLang(SLOT_NAMES[id], lang) || W.slotTitles?.[part] || plain.charAt(0).toUpperCase() + plain.slice(1);
}
/** Where a module shows when it is not in this form: "on the phone's tab bar", or null when it shows here. */
export function slotElsewhere(slot, module, form, W = MODULE_TEXT.en, lang = 'en') {
  if (!slot || !form) return null;
  const own = module?.for?.forms, forms = slot.forms.filter((f) => !own || own.includes(f));
  if (forms.includes(form) || !forms.length) return null;
  return (forms.length === slot.forms.length && inLang(slot.shows, lang)) || W.showsIn[forms[0]];
}

/* ------------------------------------------------------------ approvals
   packs/approvals.json, per device, never synced:
   { v: 1, packs: { <id>: { fingerprint, code, at, slots, hosts, off, revoked } } }.
   A yes holds for the pack's code (code: codePrint). fingerprint is the whole
   pack as it was then: kits before 2026-12-22 hold a yes against that alone,
   and one of them wrote the code print there. So one record serves them all.
   A person takes a yes back by removing the record or with off. revoked is a
   mark an older kit sets by itself when the files are others than it knows:
   it says nothing about this code, and this kit neither sets nor follows it. */
export function approvalsOf(raw) {
  const a = isObj(raw) ? raw : {};
  return { ...a, v: 1, packs: isObj(a.packs) ? { ...a.packs } : {} };
}
/** Does this record hold for a pack with this fingerprint and code print? codeOf: the code print of another whole
    fingerprint seen here, for a record from before a change of colours that an older app stripped of its code. */
export function yesFor(record, { fingerprint, code } = {}, codeOf = null) {
  if (!record || !fingerprint || !code) return false;
  return record.fingerprint === fingerprint || record.code === code || record.fingerprint === code || codeOf?.(record.fingerprint) === code;
}
/** True when id's modules may run with these prints (a yes, and not turned off). */
export function approvedFor(approvals, id, prints, codeOf = null) {
  const r = approvals?.packs?.[id];
  return yesFor(r, prints, codeOf) && r.off !== true;
}
/** What a review sheet shows as new against the last approval: { slots, hosts }. */
export function newSince(approval, modules) {
  const slots = [...new Set(modules.map((m) => m.slot))];
  const hosts = [...new Set(modules.flatMap((m) => m.hosts))];
  if (!approval) return { slots, hosts, first: true };
  const had = new Set(approval.slots || []), reached = new Set(approval.hosts || []);
  return { slots: slots.filter((s) => !had.has(s)), hosts: hosts.filter((h) => !reached.has(h)), first: false };
}

/* --------------------------------------------------------------- frame
   The frame a module runs in: <iframe sandbox="allow-scripts"> on the kit's
   slot-frame.html, so it has an opaque origin of its own and none of the
   app's content policy. Its static policy is loose enough to start the
   frame's own runtime; the runtime then adds the module's policy below
   before any module code runs. Policies only ever add up, so the module
   lives under both. */
export const FRAME_SANDBOX = 'allow-scripts';
/** Every powerful feature the frame could ask for, denied by permissions
    policy (the iframe's allow attribute). Autoplay too: sound and video in a
    module start only after a press inside it. Hosts deny the same again in
    their permission handlers (slot-guard.cjs, slot_guard_qt.py). */
export const FRAME_DENY = Object.freeze(['camera', 'microphone', 'speaker-selection', 'geolocation', 'display-capture', 'clipboard-read', 'clipboard-write', 'fullscreen', 'payment', 'usb', 'serial', 'hid', 'midi', 'publickey-credentials-get', 'publickey-credentials-create', 'otp-credentials', 'identity-credentials-get', 'autoplay', 'encrypted-media', 'picture-in-picture', 'screen-wake-lock', 'idle-detection', 'local-fonts', 'window-management', 'keyboard-map', 'accelerometer', 'gyroscope', 'magnetometer', 'gamepad', 'storage-access', 'xr-spatial-tracking', 'compute-pressure', 'browsing-topics', 'private-state-token-issuance', 'private-state-token-redemption', 'sync-xhr']);
export const FRAME_ALLOW = FRAME_DENY.map((f) => `${f} 'none'`).join('; ');
/** The content policy a module runs under: only its own script, only its declared hosts. */
export function modulePolicy({ hash, hosts = [], wasm = false }) {
  const net = hosts.flatMap((h) => [`https://${h}`, `wss://${h}`]).join(' ');
  const https = hosts.map((h) => `https://${h}`).join(' ');
  return [
    "default-src 'none'",
    `script-src 'sha256-${hash}'${wasm ? " 'wasm-unsafe-eval'" : ''}`,
    "style-src 'unsafe-inline'",
    `img-src data:${https ? ` ${https}` : ''}`,
    `media-src data:${https ? ` ${https}` : ''}`,
    "font-src data:",
    `connect-src ${net || "'none'"}`,
    "form-action 'none'",
    "base-uri 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    "manifest-src 'none'",
    "object-src 'none'",
  ].join('; ');
}

/* ------------------------------------------------------------- messages
   Over a MessageChannel, every message { v: 1, type, ... }.
   App to module: init, state, look, motion, focus, and for the frame's own
   runtime keys (the keyboard is the module's now) and ping (objects).
   Module to app: ready, height, act, key, touch, rest, here, outside, pong,
   big, error, blocked, as
   JSON text: the frame's runtime turns each one into text and checks its
   length before it posts, and the app takes nothing but a string of 64 KB
   at most, so a module cannot make the app copy a large object.
   checkFromModule is the app's gate: a message that is not exactly one of
   these, too large, or an action the slot does not offer, stops the module.
   Keys: only a real Escape, nothing else, never with modifiers; the app's
   shortcuts are the app's. */
const KEY = /^(Escape|Tab)$/;
const plain = (v, depth = 0) => {
  if (v === null || ['string', 'number', 'boolean'].includes(typeof v)) return typeof v !== 'number' || Number.isFinite(v);
  if (depth > 12) return false;
  if (Array.isArray(v)) return v.every((x) => plain(x, depth + 1));
  if (!isObj(v)) return false;
  const p = Object.getPrototypeOf(v);
  return (p === Object.prototype || p === null) && Object.values(v).every((x) => plain(x, depth + 1));
};
/** { ok: true, msg } or { ok: false, why: [key, ...args] } for a message from a module (JSON text). */
export function checkFromModule(raw, slot) {
  const bad = (m) => ({ ok: false, why: ['whyMessage', m] });
  // Size first, before anything is parsed or copied.
  if (typeof raw !== 'string') return bad('not text');
  if (raw.length > MODULE_LIMITS.message) return bad('too large');
  let msg;
  try { msg = JSON.parse(raw); } catch { return bad('not JSON'); }
  if (!plain(msg) || !isObj(msg)) return bad('not plain data');
  if (msg.v !== MODULE_API) return bad(`version ${msg.v}`);
  const keys = (...k) => Object.keys(msg).every((x) => ['v', 'type', ...k].includes(x));
  switch (msg.type) {
    case 'ready': return keys() ? { ok: true, msg } : bad('ready takes nothing');
    case 'height':
      if (!keys('px') || typeof msg.px !== 'number' || !(msg.px >= 0)) return bad('height needs px');
      return { ok: true, msg: { ...msg, px: Math.min(Math.ceil(msg.px), slot.area.maxHeight) } };
    case 'act': {
      if (!keys('name', 'args') || typeof msg.name !== 'string') return bad('act needs name and args');
      if (!own(slot.actions, msg.name)) return { ok: false, why: ['whyAction', msg.name.slice(0, 40)] };
      const why = checkValue(slot.actions[msg.name], msg.args ?? {}, msg.name);
      return why ? bad(why) : { ok: true, msg: { ...msg, args: msg.args ?? {} } };
    }
    case 'key':
      if (!keys('key') || typeof msg.key !== 'string' || !KEY.test(msg.key)) return bad('key');
      return { ok: true, msg };
    // A real pointer or key press inside the frame: focus may follow it.
    case 'touch': return keys('finger') && typeof msg.finger === 'boolean' ? { ok: true, msg } : bad('touch needs finger');
    // Focus came in and nothing in the frame asked for it (a screen reader). soon: right after a key or something that opened.
    case 'outside': return keys('soon') && typeof msg.soon === 'boolean' ? { ok: true, msg } : bad('outside needs soon');
    // That press is over: did it end in a field people write in? turn: which stay of the focus this is (keys answers it).
    case 'rest': return keys('text', 'turn') && typeof msg.text === 'boolean' && Number.isInteger(msg.turn) ? { ok: true, msg } : bad('rest needs text and turn');
    // The focus is in the frame, and it hears nothing before the app says why.
    case 'here': return keys('turn') && Number.isInteger(msg.turn) ? { ok: true, msg } : bad('here needs turn');
    // It still answers (ping).
    case 'pong': return keys() ? { ok: true, msg } : bad('pong takes nothing');
    // The runtime refused to send something over 64 KB.
    case 'big': return bad('too large');
    case 'error': case 'blocked':
      if (!keys('message') || typeof msg.message !== 'string') return bad(msg.type);
      return { ok: true, msg: { ...msg, message: msg.message.slice(0, 200) } };
    default: return bad(`type ${String(msg.type).slice(0, 20)}`);
  }
}
/** The state an app hands a slot: null when it fits, else the reason. */
export function checkState(slot, state) {
  if (jsonSize(state) > MODULE_LIMITS.state) return 'state is too large';
  return checkValue(slot.state, state ?? {}, 'state');
}
/** A rate gate: true while under `rate` per second. */
export function rateGate(rate = MODULE_LIMITS.rate, now = () => Date.now()) {
  let start = now(), n = 0;
  return () => { const t = now(); if (t - start >= 1000) { start = t; n = 0; } return ++n <= rate; };
}
/** sha256 of a text, base64, as a content policy hash wants it. */
export async function policyHash(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  let s = '';
  for (const b of new Uint8Array(d)) s += String.fromCharCode(b);
  return btoa(s);
}
/** Why a module stopped, in words: reason [key, ...args] -> line. */
export function whyWords(W, why) { return sayIn(W, why[0], why.slice(1)); }
export const moduleSay = sayIn;

/* Still packs: arrangement, gestures and keys (plans/PACK-FORMAT.md, Layouts
   and Gestures). The shared words every app declares with, so a pack and a
   person say the same thing in every Still app:

     - an ordered list of parts (which ones, in this order, the rest hidden),
       with members that must stay, and members that came after the list was
       made, which show although it does not name them,
     - the usual positions and shapes a part can take, with their names,
     - the triggers a gesture or a key can have. Back, Escape and the
       system's own gestures are not in it, and never can be.

   Values and words only: no DOM, no state. The Android kit has the same in
   packs/Arrange.kt, run against the same fixtures. */

/* ----------------------------------------------------- an ordered list */

/**
 * What a list value means at a place: { list, unknown, added, cut }.
 * spec: { members: [value], required: [value], default: [value], max, since: { value: day } }.
 * Order is the order on screen; a member left out is hidden. Members the app
 * does not have and doubles go. A required member that is missing comes back
 * after the last part it usually follows, so nothing can remove Settings or back.
 * isNew(member): whoever wrote the list could not know this one (newToPack,
 * newToPerson). It goes to its usual place too, when the app usually shows it
 * and there is room: it never pushes out what the list says.
 */
export function arrange(spec, value, isNew = null) {
  const members = spec.members || [], required = (spec.required || []).filter((m) => members.includes(m));
  const list = [], unknown = [], added = [], cut = [];
  for (const m of Array.isArray(value) ? value : []) {
    if (!members.includes(m)) { if (!unknown.includes(m)) unknown.push(m); } else if (!list.includes(m)) list.push(m);
  }
  const shown = (spec.default || []).filter((m) => members.includes(m));
  const usual = [...shown, ...members.filter((m) => !shown.includes(m))];
  const put = (m) => {
    const before = usual.slice(0, usual.indexOf(m));
    list.splice(Math.max(0, ...list.map((x, i) => (before.includes(x) ? i + 1 : 0))), 0, m);
  };
  for (const m of usual) if (required.includes(m) && !list.includes(m)) { put(m); added.push(m); }
  // Too many: the last ones that may go, go.
  for (let i = list.length - 1; spec.max && list.length > Math.max(spec.max, required.length) && i >= 0; i--) if (!required.includes(list[i])) cut.unshift(...list.splice(i, 1));
  if (isNew) for (const m of shown) if (!list.includes(m) && !cut.includes(m) && isNew(m) && !(spec.max && list.length >= spec.max)) put(m);
  return { list, unknown, added, cut };
}

/* New parts (PACK-FORMAT.md, New parts of an app). A list hides what it does not
   name, but only what its writer could know. A member says in the app's contract
   since which day it is there (none: always), a pack says until which day its
   maker knew the apps (made), and a person's list says what it hides. */

/** What says nothing of its day, a pack or a person's list, knew what was there on this one. */
export const LISTS_FROM = '2026-12-23';
/** A day as contracts and packs write it: 2027-01-10. */
export const isDay = (d) => typeof d === 'string' && /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(d);
/** isNew for a pack's list: members that came after the day it was made. */
export const newToPack = (spec, made = null) => { const day = isDay(made) ? made : LISTS_FROM; return (m) => (spec.since?.[m] ?? '') > day; };

/* A person's list as it is kept: the shown ones in order, then what they hid as
   "-name", or a lone "-" when they hid nothing. A list without any of these is
   from before, and is read like a pack's from that day. An app from before drops
   the marks as names it does not know. */
const marked = (list) => list.some((x) => typeof x === 'string' && x.startsWith('-'));
const bare = (x) => String(x).replace(/^-/, '');
/** isNew for a person's list: members it neither shows nor hides. */
export function newToPerson(spec, value) {
  const list = Array.isArray(value) ? value : [];
  if (!marked(list)) return newToPack(spec);
  const said = new Set(list.map(bare));
  return (m) => !said.has(m);
}
/**
 * The list to keep when a person set one: value (what they see now, or a kept
 * list) for this spec. kept: the list kept until now, or null. Names in it this app does
 * not have are a newer app's: they stay, shown ones after what they followed.
 */
export function keepList(spec, value, kept = null) {
  const members = spec.members || [], given = Array.isArray(value) ? value : [];
  const out = arrange(spec, given, marked(given) ? newToPerson(spec, given) : null).list, hidden = members.filter((m) => !out.includes(m));
  let at = -1;
  for (const x of marked(given) || !Array.isArray(kept) ? given : kept) {
    const name = bare(x);
    if (members.includes(name)) at = Math.max(at, out.indexOf(name));
    else if (x.startsWith('-')) { if (name && !hidden.includes(name) && !out.includes(name)) hidden.push(name); } else if (!out.includes(x)) out.splice(++at, 0, x);
  }
  return [...out, ...(hidden.length ? hidden.map((m) => `-${m}`) : ['-'])];
}

/* ------------------------------------------------------ positions, named
   The usual values of a layout's choices. An app's own title wins; a value
   named here needs none. */
export const PLACES = Object.freeze({
  top: { en: 'Top', de: 'Oben' }, bottom: { en: 'Bottom', de: 'Unten' },
  left: { en: 'Left', de: 'Links' }, right: { en: 'Right', de: 'Rechts' },
  side: { en: 'Side', de: 'Seite' }, hidden: { en: 'Hidden', de: 'Aus' },
  floating: { en: 'Floating', de: 'Schwebend' }, slides: { en: 'Slides in', de: 'Gleitet ein' },
  over: { en: 'Over it', de: 'Darüber' }, fixed: { en: 'Fixed', de: 'Fest' },
  bar: { en: 'Bar', de: 'Leiste' }, sheet: { en: 'Sheet', de: 'Blatt' }, full: { en: 'Full screen', de: 'Ganzer Bildschirm' },
  list: { en: 'List', de: 'Liste' }, grid: { en: 'Grid', de: 'Raster' },
  selector: { en: 'At the top', de: 'Oben' }, sidebar: { en: 'Sidebar', de: 'Seitenleiste' },
  on: { en: 'On', de: 'An' }, off: { en: 'Off', de: 'Aus' }, none: { en: 'Nothing', de: 'Nichts' },
});

/* ---------------------------------------------------- triggers, named
   <place>.<gesture> for the pointer and the finger, key.<key> for keys. */
const PLACE = {
  row: ['a row', 'eine Zeile'], cover: ['the cover', 'das Cover'], mini: ['the mini player', 'den Mini-Player'],
  bar: ['the bar', 'die Leiste'], tab: ['a tab', 'einen Tab'], video: ['the video', 'das Video'],
  map: ['the map', 'die Karte'], page: ['the page', 'die Seite'],
};
const GESTURE = {
  swipeLeft: [(p) => `Swipe ${p} left`, (p) => `${p} nach links wischen`],
  swipeRight: [(p) => `Swipe ${p} right`, (p) => `${p} nach rechts wischen`],
  swipeUp: [(p) => `Swipe ${p} up`, (p) => `${p} nach oben wischen`],
  swipeDown: [(p) => `Swipe ${p} down`, (p) => `${p} nach unten wischen`],
  doubleTap: [(p) => `Double tap ${p}`, (p) => `${p} doppelt tippen`],
  longPress: [(p) => `Hold ${p}`, (p) => `${p} gedrückt halten`],
  doubleClick: [(p) => `Double click ${p}`, (p) => `${p} doppelt klicken`],
  middleClick: [(p) => `Middle click ${p}`, (p) => `${p} mit der mittleren Taste klicken`],
  wheel: [(p) => `Wheel over ${p}`, (p) => `Mausrad über ${p.replace(/^den /, 'dem ').replace(/^die /, 'der ').replace(/^das /, 'dem ').replace(/^eine /, 'einer ').replace(/^einen /, 'einem ')}`],
};
export const GESTURES = Object.freeze(Object.keys(GESTURE));
export const GESTURE_PLACES = Object.freeze(Object.keys(PLACE));
const KEY_NAMES = {
  space: ['Space', 'Leertaste'], left: ['Left arrow', 'Pfeil links'], right: ['Right arrow', 'Pfeil rechts'], up: ['Up arrow', 'Pfeil hoch'], down: ['Down arrow', 'Pfeil runter'],
  home: ['Home', 'Pos1'], end: ['End', 'Ende'], pageup: ['Page up', 'Bild auf'], pagedown: ['Page down', 'Bild ab'], insert: ['Insert', 'Einfg'], delete: ['Delete', 'Entf'],
  comma: [',', ','], period: ['.', '.'], slash: ['/', '/'], minus: ['-', '-'], plus: ['+', '+'],
};
const MODS = { ctrl: ['Ctrl', 'Strg'], alt: ['Alt', 'Alt'], shift: ['Shift', 'Umschalt'] };
const KEY = /^key\.(ctrl-)?(alt-)?(shift-)?([a-z0-9]+)$/;
/* Never anyone's to change: back, Escape, moving focus and pressing what has
   it, the system's keys and gestures, and a window's own close and quit. */
const NEVER_KEYS = new Set(['escape', 'esc', 'back', 'browserback', 'tab', 'enter', 'return', 'meta', 'super', 'win', 'cmd', 'os', 'menu', 'power', 'recents']);
const NEVER_COMBOS = new Set(['alt-left', 'alt-right', 'alt-home', 'alt-f4', 'alt-space', 'ctrl-w', 'ctrl-q', 'ctrl-alt-delete']);

/** What a trigger is: 'gesture', 'key', 'never' (back, Escape, the system's own) or null (not a trigger Still knows). */
export function triggerKind(t) {
  if (typeof t !== 'string') return null;
  if (/^(back|escape|system|edge|home|recents)(\.|$)/i.test(t)) return 'never';
  if (/^key\./i.test(t)) {
    const parts = t.slice(4).toLowerCase().split('-'), last = parts[parts.length - 1];
    if (NEVER_KEYS.has(last) || parts.some((p) => ['meta', 'super', 'win', 'cmd', 'os'].includes(p)) || NEVER_COMBOS.has(parts.join('-'))) return 'never';
    const m = KEY.exec(t);
    return m && (/^([a-z0-9]|f([1-9]|1[0-2]))$/.test(m[4]) || Object.hasOwn(KEY_NAMES, m[4])) ? 'key' : null;
  }
  const [p, g, ...rest] = t.split('.');
  return !rest.length && Object.hasOwn(PLACE, p) && Object.hasOwn(GESTURE, g) ? 'gesture' : null;
}
/** A trigger in words: "Swipe a row left", "Ctrl K", "L key". */
export function triggerTitle(t, lang = 'en') {
  const i = lang === 'de' ? 1 : 0;
  const kind = triggerKind(t);
  if (kind === 'gesture') { const [p, g] = t.split('.'); const s = GESTURE[g][i](PLACE[p][i]); return s[0].toUpperCase() + s.slice(1); }
  if (kind !== 'key') return String(t);
  const [, c, a, s, k] = KEY.exec(t);
  // A lone letter needs the word: "L key".
  if (!c && !a && !s && k.length === 1) return i ? `Taste ${k.toUpperCase()}` : `${k.toUpperCase()} key`;
  return [c && MODS.ctrl[i], a && MODS.alt[i], s && MODS.shift[i], KEY_NAMES[k]?.[i] ?? k.toUpperCase()].filter(Boolean).join(' ');
}
/** The trigger a keydown is: 'key.ctrl-k', or null (a key nobody may change, or one Still does not name). */
export function keyTrigger(e) {
  if (!e || e.metaKey || e.isComposing || typeof e.key !== 'string') return null;
  const named = { ' ': 'space', ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down', PageUp: 'pageup', PageDown: 'pagedown', ',': 'comma', '.': 'period', '/': 'slash', '-': 'minus', '+': 'plus' };
  const k = named[e.key] || e.key.toLowerCase();
  // Shift made the sign itself ("+"): it is not a modifier then.
  const shift = e.shiftKey && !(e.key.length === 1 && e.key !== ' ' && !/[a-z0-9]/i.test(e.key));
  const t = `key.${e.ctrlKey ? 'ctrl-' : ''}${e.altKey ? 'alt-' : ''}${shift ? 'shift-' : ''}${k}`;
  return triggerKind(t) === 'key' ? t : null;
}

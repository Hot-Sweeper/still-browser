/* Still packs: arrangement, gestures and keys (plans/PACK-FORMAT.md, Layouts
   and Gestures). The shared words every app declares with, so a pack and a
   person say the same thing in every Still app:

     - an ordered list of parts (which ones, in this order, the rest hidden),
       with members that must stay,
     - the usual positions and shapes a part can take, with their names,
     - the triggers a gesture or a key can have. Back, Escape and the
       system's own gestures are not in it, and never can be.

   Values and words only: no DOM, no state. The Android kit has the same in
   packs/Arrange.kt, run against the same fixtures. */

/* ----------------------------------------------------- an ordered list */

/**
 * What a list value means at a place: { list, unknown, added, cut }.
 * spec: { members: [value], required: [value], default: [value], max }.
 * Order is the order on screen; a member left out is hidden. Members the app
 * does not have and doubles go. A required member that is missing comes back
 * after the last part it usually follows, so nothing can remove Settings or back.
 */
export function arrange(spec, value) {
  const members = spec.members || [], required = (spec.required || []).filter((m) => members.includes(m));
  const list = [], unknown = [], added = [], cut = [];
  for (const m of Array.isArray(value) ? value : []) {
    if (!members.includes(m)) { if (!unknown.includes(m)) unknown.push(m); } else if (!list.includes(m)) list.push(m);
  }
  const usual = [...(spec.default || []).filter((m) => members.includes(m)), ...members.filter((m) => !(spec.default || []).includes(m))];
  for (const m of usual) {
    if (!required.includes(m) || list.includes(m)) continue;
    const before = usual.slice(0, usual.indexOf(m));
    list.splice(Math.max(0, ...list.map((x, i) => (before.includes(x) ? i + 1 : 0))), 0, m);
    added.push(m);
  }
  // Too many: the last ones that may go, go.
  for (let i = list.length - 1; spec.max && list.length > Math.max(spec.max, required.length) && i >= 0; i--) if (!required.includes(list[i])) cut.unshift(...list.splice(i, 1));
  return { list, unknown, added, cut };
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

/* Still UI: behaviour for the shared components (still-ui.css).
   An ES module exporting StillUI, also set on window.StillUI. Pages opened
   as files use still-ui.global.js, the classic twin build-tokens.mjs makes
   from this file. Gestures are ported from still-music/app/gestures.js,
   which learned them from Still for Android: the finger owns what it
   touches (1:1), the axis locks after the touch slop, release hands the
   finger's speed to a critically damped spring, edges stretch. */
import { createUpdateRow } from './still-update.mjs';
import { TOKENS } from './still-tokens.js';
import { icon, iconInner, playPause, setPlayPause, setIcons, redrawIcons, setIconMotion, ICONS, ICON_NAMES } from './icons/still-icons.js';
import * as StillModules from './still-modules.js';
import * as StillPacks from './still-packs.js';

const doc = typeof document !== 'undefined' ? document : null;
const mq = (q) => (typeof matchMedia === 'function' ? matchMedia(q) : { matches: false, addEventListener() {} });
const reduce = mq('(prefers-reduced-motion: reduce)');
const SYSTEM_LIGHT = mq('(prefers-color-scheme: light)');
// Live copies: a pack's look (StillUI.packs) retunes them; TOKENS stays Still's.
const SPRINGS = Object.fromEntries(Object.entries(TOKENS.springs).map(([k, v]) => [k, { ...v }]));
const { DROP, STRIP } = SPRINGS;
const D = { ...TOKENS.durations };
const EASE = Object.fromEntries(Object.entries(TOKENS.easings).map(([k, v]) => [k, typeof v === 'string' ? v.match(/-?[\d.]+/g).map(Number) : [...v]]));
const SHAPE = { ...TOKENS.shape };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const h = (html) => { const t = doc.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };

/* Trusted parts (PACK-FORMAT.md, Trusted parts): the review sheet, Connect,
   permission and update rows, every warning. Inside .st-trusted a pack changes
   no icon, picture, font, sound or colour that means something; with
   .st-trusted-sheet (a surface of its own) nothing at all. The kit marks its
   own; an app marks what it draws itself with trusted(el, { sheet }). */
const inTrusted = (el) => !!el?.closest?.('.st-trusted');
function trusted(el, { sheet = false } = {}) {
  el.classList.add('st-trusted');
  if (sheet) el.classList.add('st-trusted-sheet');
  redrawIcons(el);
  redrawParts();
  return el;
}

/* Glyphs come from the shared icon set (icons/icons.json), never inline paths. */
const ICON = {
  get chevron() { return icon('chevron-right', { cls: 'st-chevron' }); },
  get down() { return icon('chevron-down', { cls: 'st-chevron' }); },
  get close() { return icon('close'); },
  get check() { return icon('check', { cls: 'st-ic' }); },
  get next() { return icon('play-next', { cls: 'st-ic' }); },
  get queue() { return icon('add-to-queue', { cls: 'st-ic' }); },
  get gear() { return icon('settings'); },
};

/* ---------------------------------------------------------------- haptics
   A tick when something switches, a firmer tap when a threshold arms, a
   double tap to confirm. The same call plays the moment's sound when a pack
   brings one (sounds, below); `moment` names another ('error'), null none. */
let hapticsOn = true;
let nativeHaptic = null;
// A pack's feel: light, normal or firm. The system constants stay the same;
// the strength rides along for native handlers and scales the web buzz.
let hapticStrength = 'normal';
const STRENGTH = { light: .6, normal: 1, firm: 1.4 };
const BUZZ = { tick: 6, arm: 12, confirm: [8, 50, 14], toggleOn: 10, toggleOff: 7, reject: [14, 40, 14, 40, 14] };
function haptic(kind = 'tick', moment = MOMENT[kind]) {
  if (moment) playSound(moment);
  if (!hapticsOn) return;
  if (nativeHaptic) { try { nativeHaptic(kind, { strength: hapticStrength }); } catch {} return; }
  const k = STRENGTH[hapticStrength] || 1;
  const b = BUZZ[kind] ?? BUZZ.tick;
  try { navigator.vibrate?.(Array.isArray(b) ? b.map((x, i) => (i % 2 ? x : Math.max(1, Math.round(x * k)))) : Math.max(1, Math.round(b * k))); } catch {}
}
/** Takes a resolved look's motion and feel (packs.script()) into the live values. */
function useLook(look) {
  Object.assign(D, look.durations);
  for (const [k, v] of Object.entries(look.springs)) Object.assign(SPRINGS[k] ||= {}, v);
  Object.assign(EASE, look.easings);
  Object.assign(SHAPE, look.shape);
  setIconMotion({ ms: D.segmentSlide * 1.25, ease: EASE['still-ease'] });
  hapticStrength = look.haptics || 'normal';
}

/* ----------------------------------------------------------------- sounds
   Silent by default. A pack may bring six moments (PACK-FORMAT.md, Sounds),
   once the person turns its Sounds part on; they play from the same places
   that already answer in the hand, so an app does nothing for them. Quiet
   while anything plays, while the window is hidden, and when the app says so:
   StillUI.sounds.quietWhen(() => true while the app itself plays elsewhere).
   What only the computer knows, Do Not Disturb and another app's media, comes
   from the shell: StillUI.sounds.quietFrom(watch). One at a time, at half
   volume. */
const MOMENT = { tick: 'tick', arm: 'tick', confirm: 'confirm', toggleOn: 'toggle-on', toggleOff: 'toggle-off' };
const RANK = { tick: 0, toast: 1, 'toggle-on': 2, 'toggle-off': 2, confirm: 2, error: 3 };
const soundFiles = new Map(); // moment -> { blob, buffer }
let audio = null, voice = null, quietFn = null, soundSet = 0;
// The shell's watch (still-quiet.mjs, still_quiet.py, still_quiet_qt.h): it runs only while a
// pack's sounds are on, and until its first answer they stay silent.
let shellWatch = null, shellOn = null;
function askShell() {
  if (shellWatch && soundFiles.size) {
    if (shellOn) return;
    const me = shellOn = { quiet: true, stop: null };
    try { me.stop = shellWatch((quiet) => { me.quiet = !!quiet; }); } catch { me.quiet = false; }
  } else if (shellOn) {
    const { stop } = shellOn;
    shellOn = null;
    try { if (typeof stop === 'function') stop(); } catch {}
  }
}
function quietFrom(watch) {
  const next = typeof watch === 'function' ? watch : null;
  if (next === shellWatch) return;
  shellWatch = null;
  askShell();
  shellWatch = next;
  askShell();
}
// No pack's sound answers in a trusted part, nor while a trusted sheet is open.
const inTrustedNow = () => openSheets().some((s) => s.trusted) || inTrusted(globalThis.event?.target);
const quietNow = () => {
  if (doc.hidden || shellOn?.quiet || navigator.mediaSession?.playbackState === 'playing') return true;
  try { if (quietFn?.()) return true; } catch { return true; }
  return [...doc.querySelectorAll('audio, video')].some((m) => !m.paused && !m.ended && !m.muted && m.volume > 0);
};
async function playSound(moment) {
  const f = soundFiles.get(moment);
  if (!f || inTrustedNow()) return false;
  const at = performance.now();
  // A press that also shows a toast makes one sound, the one that says more.
  if (voice && at - voice.at < 60 && RANK[moment] <= RANK[voice.moment]) return false;
  if (quietNow()) return false;
  voice?.stop();
  const me = voice = { moment, at, stop() {} };
  try {
    audio ||= new (globalThis.AudioContext || globalThis.webkitAudioContext)();
    if (audio.state === 'suspended') await audio.resume();
    f.buffer ||= await audio.decodeAudioData(await f.blob.arrayBuffer());
    // Late is worse than silent (a page nobody has pressed yet may not play).
    if (voice !== me || performance.now() - at > 400) return false;
    const src = audio.createBufferSource(), gain = audio.createGain();
    src.buffer = f.buffer;
    gain.gain.value = .5;
    src.connect(gain).connect(audio.destination);
    src.start(0, 0, 2);
    me.stop = () => { try { gain.gain.setTargetAtTime(0, audio.currentTime, .01); src.stop(audio.currentTime + .05); } catch {} };
    return true;
  } catch { return false; }
}
async function loadSounds(packs) {
  const set = ++soundSet;
  const got = await Promise.all(StillPacks.SOUND_MOMENTS.map(async (m) => [m, await packs.sound(m).catch(() => null)]));
  if (set !== soundSet) return;
  soundFiles.clear();
  for (const [m, s] of got) if (s) soundFiles.set(m, { blob: s.blob, buffer: null });
  askShell();
}

/* ----------------------------------------------------------------- spring */

/** Moves a value to `to` like Still's springs, starting at the finger's speed (px/s). */
function spring(from, to, v0, { omega, zeta }, frame, done) {
  if (reduce.matches) { frame(to); done?.(); return () => {}; }
  let x = from, v = v0 || 0, last = performance.now(), raf = 0;
  const step = (now) => {
    const dt = Math.min(.064, (now - last) / 1000);
    last = now;
    const n = Math.max(1, Math.ceil(dt / .004)), hh = dt / n;
    for (let i = 0; i < n; i++) {
      v += (-omega * omega * (x - to) - 2 * zeta * omega * v) * hh;
      x += v * hh;
    }
    if (Math.abs(x - to) < .3 && Math.abs(v) < 12) { frame(to); done?.(); return; }
    frame(x);
    raf = requestAnimationFrame(step);
  };
  raf = requestAnimationFrame(step);
  return () => cancelAnimationFrame(raf);
}

/** Still's edge stretch: past the end a page moves at most 7.5 % of its width. */
const stretch = (dx, w) => {
  const d = Math.abs(dx) / w;
  return Math.sign(dx) * w * .075 * d / (d + .35);
};
/** Soft rubber band past a limit. */
const rubber = (x, limit) => {
  const a = Math.abs(x);
  if (a <= limit) return x;
  return Math.sign(x) * (limit + (a - limit) * .25);
};

/* ------------------------------------------------------------------ drag */

let swallowUntil = 0;
doc?.addEventListener('click', (e) => {
  if (performance.now() < swallowUntil) { e.stopPropagation(); e.preventDefault(); }
}, true);

/** Something in the hand can be put back: Escape (which then closes nothing else), or the window
    losing the keyboard. on(): is it in the hand; back(): it goes home. Returns what ends it. */
function letGo(on, back, touch = false) {
  const key = (e) => { if (e.key !== 'Escape' || !on()) return; e.preventDefault(); e.stopImmediatePropagation(); back(); };
  const gone = () => { if (on()) back(); };
  addEventListener('keydown', key, true);
  if (!touch) addEventListener('blur', gone); // a finger taken by the system says pointercancel itself
  return () => { removeEventListener('keydown', key, true); removeEventListener('blur', gone); };
}

/**
 * One finger, one element. `pick` finds the element under the pointer,
 * `down` may refuse, `start` runs once the axis is known (return false to
 * let the browser have it), `move` follows, `end` gets the release speed,
 * `tap` runs when the finger never moved, `after` always runs last.
 */
function drag(root, { pick = () => root, axis = 'both', down, start, move, end, tap, after }) {
  const onDown = (e) => {
    if (e.button !== 0 || !e.isPrimary) return;
    const el = pick(e);
    if (!el || (down && down(e, el) === false)) return;
    const g = { el, x0: e.clientX, y0: e.clientY, dx: 0, dy: 0, vx: 0, vy: 0, lock: null, on: false, pts: [[e.timeStamp, e.clientX, e.clientY]] };
    const mv = (ev) => {
      if (ev.pointerId !== e.pointerId) return;
      if (ev.pointerType === 'mouse' && !(ev.buttons & 1)) return stop('cancel'); // let go where nobody saw it
      g.dx = ev.clientX - g.x0;
      g.dy = ev.clientY - g.y0;
      g.pts.push([ev.timeStamp, ev.clientX, ev.clientY]);
      if (g.pts.length > 12) g.pts.shift();
      if (!g.lock) {
        if (Math.hypot(g.dx, g.dy) < 8) return;
        g.lock = Math.abs(g.dx) > Math.abs(g.dy) ? 'x' : 'y';
        if ((axis !== 'both' && g.lock !== axis) || (start && start(g) === false)) return stop('abandon');
        try { el.setPointerCapture(e.pointerId); } catch {}
        g.on = true;
      }
      if (ev.cancelable) ev.preventDefault();
      move(g);
    };
    const up = (ev) => { if (ev.pointerId === e.pointerId) stop(ev.type === 'pointercancel' ? 'cancel' : 'up', ev); };
    const leave = letGo(() => g.on, () => stop('cancel'), e.pointerType !== 'mouse');
    const stop = (how, ev) => {
      removeEventListener('pointermove', mv);
      removeEventListener('pointerup', up);
      removeEventListener('pointercancel', up);
      leave();
      if (g.on) {
        const [t1, x1, y1] = g.pts[g.pts.length - 1];
        const old = g.pts.find(([t]) => t1 - t <= 100) || g.pts[0];
        const dt = Math.max(8, t1 - old[0]);
        g.vx = (x1 - old[1]) / dt * 1000;
        g.vy = (y1 - old[2]) / dt * 1000;
        g.cancelled = how === 'cancel';
        swallowUntil = performance.now() + 350;
        end?.(g);
      } else if (how === 'up') tap?.(g, ev);
      after?.(g);
    };
    addEventListener('pointermove', mv, { passive: false });
    addEventListener('pointerup', up);
    addEventListener('pointercancel', up);
  };
  root.addEventListener('pointerdown', onDown);
  return () => root.removeEventListener('pointerdown', onDown);
}

/* ------------------------------------------------------------------ theme
   System, Light, Dark or OLED, kept in localStorage `still-theme`. System
   follows the computer's light or dark and never means OLED. The theme
   lands on <html data-still-theme>. */
const THEMES = ['system', 'light', 'dark', 'oled'];
const THEME_NAMES = { system: 'System', light: 'Light', dark: 'Dark', oled: 'OLED' };
const THEME_KEY = 'still-theme';
const themeChoice = () => {
  try { const v = localStorage.getItem(THEME_KEY); return THEMES.includes(v) ? v : 'oled'; } catch { return 'oled'; }
};
const themeFor = (choice) => (choice === 'system' ? (SYSTEM_LIGHT.matches ? 'light' : 'dark') : choice);
let themeTurn = 0;
function applyTheme(choice = themeChoice(), { persist = false } = {}) {
  if (!THEMES.includes(choice)) choice = 'oled';
  const th = themeFor(choice);
  if (persist) { try { localStorage.setItem(THEME_KEY, choice); } catch {} }
  if (!doc) return th;
  const root = doc.documentElement;
  // The cross-fade draws a moment later: when two choices come fast, only the last one lands.
  const turn = ++themeTurn;
  const go = () => {
    if (turn !== themeTurn) return;
    root.dataset.stillTheme = th;
    const meta = doc.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = cssVar('still-canvas') || TOKENS.colors[th]['still-canvas'];
    for (const p of doc.querySelectorAll('.st-theme-picker')) markPicker(p, choice);
    doc.dispatchEvent(new CustomEvent('still-theme', { detail: { choice, theme: th } }));
  };
  if (persist && th !== root.dataset.stillTheme && doc.startViewTransition && !reduce.matches) { const t = doc.startViewTransition(go); for (const x of [t.ready, t.finished]) x?.catch?.(() => {}); }
  else go();
  return th;
}
const theme = {
  choices: THEMES,
  names: THEME_NAMES,
  /** The choice: system, light, dark or oled. */
  get: themeChoice,
  /** What is drawn now: light, dark or oled. */
  resolved: () => themeFor(themeChoice()),
  set: (choice) => applyTheme(String(choice).toLowerCase(), { persist: true }),
};
if (doc) {
  applyTheme();
  SYSTEM_LIGHT.addEventListener('change', () => { if (themeChoice() === 'system') applyTheme('system'); });
}

/* ---------------------------------------------------------------- toast
   A true pill at the bottom centre. 3200 ms, 6000 ms with an action.
   error: it says that something failed (DESIGN.md, Components, Something failed): Still's
   own look, whatever a pack changes, its own sound, a refusal in the hand ('reject'), and
   a screen reader says it at once. The same failure again while it is still there only
   keeps it there: no second sound, tap or voice. It waits while the pointer moves on it or the focus is in
   it; while it offers Undo, Ctrl+Z is that Undo. onClose(acted): it is over (its time, the
   next toast, or its action).
   toastInset(what): what the app keeps at the bottom (a playing bar, player
   controls, a tab bar), said once: an element or a list of them, a number of
   px, or a function giving px (a bar in another document or window). Every toast
   then stands clear above it, also when that part grows, moves or goes. null: nothing there. A tab bar (.st-tabbar)
   at the bottom of the window is seen by itself. */
let toastEl = null, toastFollow = 0, toastNow = null, inset = null;
let toastCry = null, cryTimer = 0; // what failed, for a screen reader: there before its words, which come a moment later, so they are heard
function cry(text) {
  clearTimeout(cryTimer);
  if (text) cryTimer = setTimeout(() => { toastCry.textContent = text; }, 100);
  else toastCry.textContent = '';
}
function placeToast() {
  if (!toastEl) return;
  const v = typeof inset === 'function' ? inset() : inset;
  let px = typeof v === 'number' ? v : 0;
  const tabs = [...doc.querySelectorAll('.st-tabbar')].filter((el) => { const r = el.getBoundingClientRect(); return r.bottom > innerHeight - 24 && r.width > innerWidth / 2; });
  for (const el of [typeof v === 'number' ? null : v, tabs].flat()) {
    const r = el?.isConnected && el.getBoundingClientRect();
    // Only what stands at the bottom now: not a bar slid out of the window or a tall side.
    if (r && r.height && r.top < innerHeight && r.bottom > innerHeight - 160 && r.height < innerHeight / 2) px = Math.max(px, innerHeight - r.top);
  }
  if (px > 0) toastEl.style.setProperty('--st-toast-bottom', `${Math.round(px + 12)}px`);
  else toastEl.style.removeProperty('--st-toast-bottom');
}
function toastInset(what) { inset = what; placeToast(); }
globalThis.addEventListener?.('resize', placeToast);
// Ctrl+Z is the Undo a toast offers, as long as it does: nobody has to reach it with Tab in time.
const UNDO = new Set(['Undo', 'Rückgängig']);
const writing = (t) => !!t?.closest?.('input, textarea, select, [contenteditable="true"]');
doc?.addEventListener('keydown', (e) => {
  if (!toastNow?.undo || e.defaultPrevented || e.shiftKey || e.altKey || !(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'z' || writing(e.target)) return;
  e.preventDefault();
  toastNow.act();
});
function toastPlace() {
  toastEl = h('<div class="st-toast st-ui" role="status" aria-live="polite"></div>');
  toastCry = h('<div class="st-toast-cry" role="alert"></div>');
  // It waits while the pointer or the keys are on it, and gives the focus back when it goes.
  let back = null;
  const wait = () => toastNow?.wait(), go = () => { if (!toastEl.matches(':hover') && !toastEl.contains(doc.activeElement)) toastNow?.go(); };
  // Moved on it, not only under it: a toast that comes up beneath a resting pointer still goes.
  toastEl.addEventListener('pointermove', wait);
  toastEl.addEventListener('pointerleave', () => setTimeout(go));
  toastEl.addEventListener('focusin', (e) => { if (e.relatedTarget && !toastEl.contains(e.relatedTarget)) back = e.relatedTarget; wait(); });
  toastEl.addEventListener('focusout', () => setTimeout(go));
  toastEl.back = () => { if (!toastEl.contains(doc.activeElement)) return; if (holdsFocus(back)) back.focus({ preventScroll: true }); else doc.activeElement.blur(); };
}
function toast(message, { action, onAction, onClose, bold, duration, error = false, waits = true } = {}) {
  if (!toastEl) toastPlace();
  const again = error && toastNow?.failed === String(message);
  toastNow?.end(); // the one before it is over: its action is gone from the screen
  // Over a native modal dialog only what is in it can be seen and pressed.
  const modal = [...doc.querySelectorAll('dialog:modal')].at(-1), home = modal || doc.body;
  if (toastEl.parentNode !== home || toastCry.parentNode !== home) { toastCry.textContent = ''; home.append(toastEl, toastCry); }
  modal?.addEventListener('close', () => { if (toastEl.parentNode === modal) { toastCry.textContent = ''; doc.body.append(toastEl, toastCry); } }, { once: true });
  let text = esc(message);
  const name = bold && esc(bold), at = name ? text.indexOf(name) : -1;
  if (at >= 0) text = `${text.slice(0, at)}<b>${name}</b>${text.slice(at + name.length)}`;
  toastEl.back();
  // Heard once: a failure from its own place, everything else from here.
  toastEl.setAttribute('aria-live', error ? 'off' : 'polite');
  if (!again) cry(error ? String(message) : '');
  toastEl.innerHTML = `<span${error ? ' aria-hidden="true"' : ''}>${text}</span>${action ? `<button class="st-toast-action" type="button">${esc(action)}</button>` : ''}`;
  let timer = 0, over = false;
  const end = (acted = false) => { if (over) return; over = true; clearTimeout(timer); clearInterval(toastFollow); if (toastNow === mine) toastNow = null; onClose?.(acted); };
  const close = (acted) => { if (over) return; toastEl.back(); toastEl.classList.remove('st-show'); cry(''); end(acted === true); };
  const full = duration ?? (action ? D.toastWithAction : D.toast);
  const mine = toastNow = {
    undo: UNDO.has(action),
    failed: error ? String(message) : null,
    act() { if (over) return; close(true); haptic('confirm'); onAction?.(); },
    held: false,
    wait() { if (waits) { mine.held = true; clearTimeout(timer); } },
    go() { if (!mine.held) return; mine.held = false; clearTimeout(timer); if (!over) timer = setTimeout(close, Math.min(full, 2400)); },
    end,
  };
  if (action) toastEl.querySelector('button').onclick = mine.act;
  toastEl.classList.remove('st-show');
  for (const c of ['st-trusted', 'st-trusted-sheet']) toastEl.classList.toggle(c, error);
  placeToast();
  void toastEl.offsetWidth;
  toastEl.classList.add('st-show');
  if (!again) playSound(error ? 'error' : 'toast');
  if (error && !again) haptic('reject', null);
  clearInterval(toastFollow);
  toastFollow = setInterval(placeToast, 250);
  timer = setTimeout(close, full);
  return { close };
}

/* ----------------------------------------------------------------- menu
   items: { label, icon (svg markup), run, danger, checked, disabled } |
   '-' (a line) | { head }. anchor: an element (opens under it), a mouse
   event or { x, y } (opens at the point, like a right click menu).
   One highlight glides to the row under the pointer or the keys, and the lit row is
   always the one Enter runs. Opened with the pointer nothing is lit until it moves;
   opened with the keys, the first row is. over: true, for a choice of one: up to
   seven choices open over their button with the chosen one where the button was, a
   longer list opens under it, scrolled to the chosen one. label: its name for a
   screen reader (else the button's). keys: opened with the keys or not, where the focus
   does not tell (a text field shows its ring for the mouse too). */
let menuEl = null, menuClose = null;
/** The gliding highlight of a menu (any .st-menu). light(row) moves it there, light(null) takes it away. */
function menuGlide(el) {
  let lit = null;
  el.classList.add('st-glides');
  return (row) => {
    if (row === lit) return;
    lit?.classList.remove('st-lit');
    lit = row || null;
    if (!row) { el.classList.remove('st-lights'); return; }
    row.classList.add('st-lit');
    el.style.setProperty('--st-lit-y', `${row.offsetTop}px`);
    el.style.setProperty('--st-lit-h', `${row.offsetHeight}px`);
    el.classList.toggle('st-lit-danger', row.classList.contains('st-danger'));
    // It appears where it is needed, and only then glides: the place is settled before it may move.
    if (!el.classList.contains('st-lights')) { void getComputedStyle(el, '::before').transform; el.classList.add('st-lights'); }
  };
}
function menu(anchor, items, { align = 'start', over = false, label, keys: byKeys } = {}) {
  const button = anchor instanceof Element ? anchor : null;
  // Its own button again: a second press closes it.
  if (menuEl && button?.getAttribute('aria-expanded') === 'true') { menuClose?.(); return () => {}; }
  menuClose?.();
  const ret = doc.activeElement;
  const el = h('<div class="st-menu st-scroll-bar st-ui" role="menu" tabindex="-1"></div>');
  const name = label || button?.getAttribute('aria-label') || button?.querySelector('strong')?.textContent || button?.textContent.trim();
  if (name) el.setAttribute('aria-label', name);
  el.innerHTML = items.map((it, i) => (it === '-' ? '<hr class="st-menu-sep">'
    : it.head ? `<div class="st-menu-head">${esc(it.head)}</div>`
    : `<button class="st-menu-item${it.danger ? ' st-danger' : ''}" type="button" tabindex="-1" role="${it.checked != null ? 'menuitemradio' : 'menuitem'}" data-i="${i}"${it.checked != null ? ` aria-checked="${!!it.checked}"` : ''}${it.disabled ? ' disabled' : ''}>${it.icon || ''}<span>${esc(it.label)}</span>${it.checked ? ICON.check : ''}</button>`)).join('');
  doc.body.append(el);
  menuEl = el;
  const rows = () => [...el.querySelectorAll('.st-menu-item:not(:disabled)')];
  const chosen = over ? el.querySelector('.st-menu-item[aria-checked="true"]') : null;
  const inPlace = !!(chosen && button && items.length <= 7);
  if (chosen && !inPlace) el.classList.add('st-menu-long');
  if (el.scrollHeight > el.clientHeight) el.classList.add('st-menu-scrolls');
  // Place: over the button, under it, or at the point, kept 8 px inside the window.
  const w = el.offsetWidth, hh = el.offsetHeight;
  const middle = chosen ? chosen.offsetTop + chosen.offsetHeight / 2 : 0;
  let x, y, up = false;
  if (button) {
    const r = button.getBoundingClientRect();
    x = align === 'end' ? r.right : r.left;
    y = inPlace ? r.top + r.height / 2 - middle : r.bottom + 6;
    if (!inPlace && y + hh > innerHeight - 8) { y = r.top - 6; up = true; }
  } else ({ x, y } = { x: anchor.clientX ?? anchor.x, y: anchor.clientY ?? anchor.y });
  if (button && align === 'end') x -= w;
  if (up) y -= hh;
  const left = Math.max(8, Math.min(x, innerWidth - w - 8));
  const top = Math.max(8, Math.min(y, innerHeight - hh - 8));
  // It grows out of the chosen row, the button's side or the point.
  const from = inPlace ? middle : up ? hh : y - top;
  Object.assign(el.style, { left: `${left}px`, top: `${top}px`, transformOrigin: `${button && align === 'end' ? w : x - left}px ${from}px` });
  if (chosen && !inPlace) el.scrollTop = middle - el.clientHeight / 2;
  if (inPlace) el.classList.add('st-over');
  el.classList.add('st-show');
  showScroll(el);
  button?.setAttribute('aria-expanded', 'true');

  const light = menuGlide(el);
  let at = -1; // the row the arrows go on from, also after the pointer left
  const go = (row, scroll = false) => {
    if (!row) return;
    row.focus({ preventScroll: true });
    if (scroll) row.scrollIntoView({ block: 'nearest' });
  };
  el.addEventListener('focusin', (e) => {
    const row = e.target.closest('.st-menu-item');
    if (row) at = rows().indexOf(row);
    light(row);
  });
  const mouse = (e) => e.pointerType !== 'touch';
  // Moved, not only under it: a list the keys scroll must not hand the light to a resting pointer.
  el.addEventListener('pointermove', (e) => {
    const row = mouse(e) && e.target.closest('.st-menu-item');
    if (row === false || row === doc.activeElement) return;
    if (row && !row.disabled) go(row); else el.focus({ preventScroll: true });
  });
  el.addEventListener('pointerleave', (e) => { if (mouse(e) && menuEl === el && !chosen) el.focus({ preventScroll: true }); });
  // The wheel turns the list under a resting pointer: the light goes to the row that is there now.
  el.addEventListener('wheel', (e) => requestAnimationFrame(() => {
    const row = menuEl === el && doc.elementFromPoint(e.clientX, e.clientY)?.closest('.st-menu-item:not(:disabled)');
    if (row && el.contains(row)) go(row);
  }), { passive: true });
  el.addEventListener('pointerdown', (e) => { if (!mouse(e)) light(e.target.closest('.st-menu-item:not(:disabled)')); });

  if (chosen) go(chosen);
  else if (byKeys ?? ret?.matches?.(':focus-visible')) go(rows()[0]);
  else el.focus({ preventScroll: true });

  const close = (refocus = true) => {
    if (menuEl !== el) return;
    menuEl = null; menuClose = null;
    button?.setAttribute('aria-expanded', 'false');
    doc.removeEventListener('pointerdown', outside, true);
    removeEventListener('blur', gone);
    removeEventListener('resize', gone);
    if (refocus) ret?.focus?.({ preventScroll: true });
    if (reduce.matches || !el.animate) { el.remove(); return; }
    // On its way out it is not there any more, for the pointer, the keys and a screen reader.
    el.inert = true;
    el.style.pointerEvents = 'none';
    const out = el.animate([{}, { opacity: 0, scale: .98 }], { duration: D.menu * .58, easing: 'ease-in', fill: 'forwards' });
    out.onfinish = out.oncancel = () => el.remove();
  };
  const outside = (e) => { if (!el.contains(e.target) && !button?.contains(e.target)) close(false); };
  const gone = () => close(false);
  el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-i]');
    if (!b || menuEl !== el) return;
    e.stopPropagation();
    const it = items[b.dataset.i];
    close();
    it.run?.();
  });
  el.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); });
  el.addEventListener('keydown', (e) => {
    // A plain key in a menu is the menu's: the app behind it hears none of them (Delete, Space, an arrow).
    // A shortcut (Ctrl+W, F11) is the app's: the menu goes and the key goes on.
    if (e.key === 'F11' || ((e.ctrlKey || e.metaKey || e.altKey) && !['Control', 'Meta', 'Alt', 'AltGraph', 'Shift'].includes(e.key))) return close();
    e.stopPropagation();
    const bs = rows();
    const step = (k) => { e.preventDefault(); if (bs.length) go(bs[(k + bs.length) % bs.length], true); };
    if (e.key === 'ArrowDown') step(at + 1);
    else if (e.key === 'ArrowUp') step(at < 0 ? -1 : at - 1);
    else if (e.key === 'Home') step(0);
    else if (e.key === 'End') step(bs.length - 1);
    else if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); close(); }
    else if (e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      // Type to jump to the next item starting with that letter.
      const k = e.key.toLowerCase();
      const starts = (b) => b.textContent.trim().toLowerCase().startsWith(k);
      const n = bs.findIndex((b, j) => j > at && starts(b));
      const m = n >= 0 ? n : bs.findIndex(starts);
      if (m >= 0) step(m);
    }
  });
  doc.addEventListener('pointerdown', outside, true);
  addEventListener('blur', gone);
  addEventListener('resize', gone);
  menuClose = close;
  return close;
}
/** Right click menus styled like Still's, never the bare system menu. */
function contextMenu(el, itemsFor) {
  el.addEventListener('contextmenu', (e) => {
    const items = itemsFor(e);
    if (!items?.length) return;
    e.preventDefault();
    menu(e, items);
  });
}
/* fieldMenu({ run, labels }): a right click or the menu key in any text field of the page opens
   the kit's menu with what that field can do now: Cut, Copy, Paste, Select all. Call it once.
   run(command) hands 'cut', 'copy', 'paste' or 'selectAll' to the shell, which does it in the field
   that has the focus (Electron: still-shell.cjs serveEdit; Qt: still_shell_qt.py edit), so the page
   needs no right to read the clipboard and never sees what is in it. Without run (a page in a
   browser) the browser's own menu stays. A field the app answers itself (preventDefault) stays the
   app's. Returns what takes it away again. */
const FIELD_WORDS = {
  en: { cut: 'Cut', copy: 'Copy', paste: 'Paste', selectAll: 'Select all' },
  de: { cut: 'Ausschneiden', copy: 'Kopieren', paste: 'Einfügen', selectAll: 'Alles auswählen' },
};
const TEXT_TYPES = new Set(['text', 'search', 'url', 'tel', 'email', 'password', 'number']);
function fieldMenu({ run, labels = {} } = {}) {
  if (typeof run !== 'function' || !doc) return () => {};
  const onMenu = (e) => {
    const field = e.target;
    if (e.defaultPrevented || !field?.matches?.('textarea, input') || (field.matches('input') && !TEXT_TYPES.has(field.type)) || field.disabled) return;
    let from = null, to = null, way;
    try { ({ selectionStart: from, selectionEnd: to, selectionDirection: way } = field); } catch {}
    // A number or an address does not say where its selection is, only that there is one.
    const some = from != null ? to > from : doc.activeElement === field && !!String(getSelection());
    const secret = field.type === 'password', fixed = field.readOnly;
    const can = { cut: some && !fixed && !secret, copy: some && !secret, paste: !fixed, selectAll: !!field.value && !(from === 0 && to === field.value.length) };
    const L = { ...FIELD_WORDS[/^de/i.test(doc.documentElement.lang) ? 'de' : 'en'], ...labels };
    const items = Object.keys(can).filter((c) => can[c]).map((c) => ({
      label: L[c],
      run() {
        if (!field.isConnected) return;
        field.focus({ preventScroll: true });
        try { field.setSelectionRange(from, to, way); } catch {}
        run(c);
      },
    }));
    if (!items.length) return;
    e.preventDefault();
    menu(e, items, { keys: e.button !== 2 && e.pointerType !== 'touch' });
  };
  // On the window: whatever listens in the page comes first.
  addEventListener('contextmenu', onMenu);
  return () => removeEventListener('contextmenu', onMenu);
}

/* --------------------------------------------------------- settings rows */
const copy = (title, note) => `<span class="st-settings-copy"><strong>${esc(title)}</strong>${note != null ? `<small>${esc(note)}</small>` : ''}</span>`;
const SWITCH = '<span class="st-switch" aria-hidden="true"><span class="st-switch-knob"></span></span>';

/** A settings row that is a switch, whole row clickable. */
function switchRow({ title, note, checked = false, disabled = false, onChange } = {}) {
  const row = h(`<button class="st-settings-row" type="button" role="switch" aria-checked="${!!checked}"${disabled ? ' aria-disabled="true"' : ''}>${copy(title, note)}${SWITCH}</button>`);
  const set = (on) => {
    row.setAttribute('aria-checked', String(on));
    haptic(on ? 'toggleOn' : 'toggleOff');
    onChange?.(on, row);
  };
  row.addEventListener('click', () => {
    if (row.getAttribute('aria-disabled') === 'true') return;
    set(row.getAttribute('aria-checked') !== 'true');
  });
  grabSwitch(row.querySelector('.st-switch'), {
    on: () => row.getAttribute('aria-checked') === 'true',
    disabled: () => row.getAttribute('aria-disabled') === 'true',
    set,
  });
  row.setNote = (text) => { const s = row.querySelector('small'); if (s) s.textContent = text; };
  return row;
}
/** The knob can be grabbed and slid: it follows the finger 1:1, the track
    fills green as it goes, a tick marks the middle, and on release it lands
    on the side it is nearer (or where a flick sends it). A tap still flips.
    Apps that draw their own switch rows give it the row's `.st-switch` and
    say how to read and flip it; the click after a slide is swallowed, so
    `set` must flip the setting itself (one flip per gesture). */
function grabSwitch(sw, { on, disabled, set }) {
  if (!sw) return;
  const travel = () => sw.offsetWidth - sw.offsetHeight;
  let k = 0, side = false;
  drag(sw, {
    axis: 'x',
    down: () => { if (disabled()) return false; sw.classList.add('st-held'); },
    start() { k = on() ? 1 : 0; side = k > .5; sw.classList.add('st-dragging'); },
    move(g) {
      const t = Math.max(1, travel());
      k = Math.min(1, Math.max(0, (on() ? 1 : 0) + g.dx / t));
      sw.style.setProperty('--st-k', String(k));
      if ((k > .5) !== side) { side = k > .5; haptic('tick'); }
    },
    end(g) {
      sw.classList.remove('st-dragging');
      sw.style.removeProperty('--st-k');
      if (g.cancelled) return;
      const next = Math.abs(g.vx) > 300 ? g.vx > 0 : k > .5;
      if (next !== on()) set(next);
    },
    after() { sw.classList.remove('st-held'); },
  });
}
/** A row that opens or does something (a chevron at the end). */
function actionRow({ title, note, run } = {}) {
  const row = h(`<button class="st-settings-row" type="button">${copy(title, note)}${ICON.chevron}</button>`);
  row.addEventListener('click', () => run?.(row));
  return row;
}
/** A row that only reports. Notes report live state: change it with row.setNote. */
function infoRow({ title, note } = {}) {
  const row = h(`<div class="st-settings-row st-info">${copy(title, note)}</div>`);
  row.setNote = (text) => { const s = row.querySelector('small'); if (s) s.textContent = text; };
  return row;
}

/* A row that cannot be drawn never takes the page with it: its name stays,
   made without markup, and what went wrong goes to the console. */
function plainRow({ title, note, tag = 'div', cls = 'st-info' } = {}) {
  const make = (t, c, text) => { const el = doc.createElement(t); if (c) el.className = c; if (text != null) el.textContent = text; return el; };
  const row = make(tag, `st-settings-row ${cls}`), box = make('span', 'st-settings-copy'), small = make('small', '', note);
  box.append(make('strong', '', title), small);
  row.append(box);
  row.setNote = (t) => { small.textContent = t; };
  return row;
}
function drawn(make, instead) { try { return make(); } catch (e) { console.error(e); return instead?.() ?? null; } }

/* ---------------------------------------------------------- theme picker */
// Swatches come from the tokens: each theme's canvas; Dark shows the dark
// lifted fill (#2b2e2c) since its canvas is nearly black. System is split
// between light and dark.
function swatchFor(choice) {
  const C = TOKENS.colors;
  const light = C.light['still-canvas'], dark = C.dark['still-slot-lifted'], oled = C.oled['still-canvas'];
  const [a, b] = { system: [light, dark], light: [light, light], dark: [dark, dark], oled: [oled, oled] }[choice];
  return `<span class="st-swatch" style="--a:${a};--b:${b}"></span>`;
}
function markPicker(picker, choice) {
  for (const b of picker.querySelectorAll('[data-theme-pick]')) { const on = b.dataset.themePick === choice; b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1; }
  placeCaption(picker);
}
/** The chosen name glides to sit centred under its swatch. */
function placeCaption(picker) {
  requestAnimationFrame(() => {
    const cap = picker.querySelector('.st-swatch-caption');
    const marked = picker.querySelector('[data-theme-pick][aria-checked="true"]');
    if (!cap || !marked) return;
    const label = cap.firstElementChild;
    label.textContent = picker.names?.[marked.dataset.themePick] || THEME_NAMES[marked.dataset.themePick];
    // Layout offsets, not screen boxes: a page still sliding or scaling in would skew those.
    const center = marked.offsetLeft + marked.offsetWidth / 2 - cap.offsetLeft;
    const x = Math.max(0, Math.min(center - label.offsetWidth / 2, cap.clientWidth - label.offsetWidth));
    cap.style.setProperty('--st-caption-x', `${Math.round(x)}px`);
  });
}
function themePicker({ names = THEME_NAMES, label = 'Theme' } = {}) {
  const now = themeChoice();
  const picks = THEMES.map((k) => `<button class="st-swatch-pick" type="button" role="radio" data-theme-pick="${k}" aria-checked="${k === now}" aria-label="${esc(names[k])}" title="${esc(names[k])}" tabindex="${k === now ? 0 : -1}">${swatchFor(k)}</button>`).join('');
  const el = h(`<div class="st-theme-picker"><div class="st-swatches" role="radiogroup" aria-label="${esc(label)}">${picks}</div><div class="st-swatch-caption" aria-hidden="true"><span>${esc(names[now])}</span></div></div>`);
  el.names = names;
  // Measure again whenever the picker gets its real size (mounted late, fonts, resize).
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => placeCaption(el)).observe(el);
  el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-theme-pick]');
    if (!b) return;
    haptic('tick');
    theme.set(b.dataset.themePick);
  });
  // Radio keys: arrows move and choose.
  el.addEventListener('keydown', (e) => {
    const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!d) return;
    e.preventDefault();
    const i = (THEMES.indexOf(themeChoice()) + d + THEMES.length) % THEMES.length;
    theme.set(THEMES[i]);
    const b = el.querySelector(`[data-theme-pick="${THEMES[i]}"]`);
    el.querySelectorAll('[data-theme-pick]').forEach((x) => { x.tabIndex = x === b ? 0 : -1; });
    b.focus();
  });
  placeCaption(el);
  return el;
}

/* -------------------------------------------------------------- settings
   settings({ title, note, closeLabel, onClose, groups: [{ title, rows, more, picker }] })
   rows: elements, or specs { switch: {...} } | { action: {...} } | { info: {...} }.
   A group with `more: true` is folded under a "More" button. Esc closes
   while the page is in the document. A row that opens a page of its own (Packs,
   Language) and comes back finds Settings as it was: the same row under the
   eye and in focus, More still open. So does a page built again over the one
   on screen (another language, the phone layout). Closing Settings forgets it, and so does
   settings.forget(): call it when a page that Settings opened is left for another part of the
   app (the gear, a tab), so Settings starts at the top the next time. */
let settingsAt = null; // { row, index, top, more, focus, inRow }: where the person was
let settingsOn = null; // the last page built with remember
let packsAt = null; // { packs, k, top }: on the Packs page, the row that opened a page of the app's own
const shownNow = (el) => !!el?.isConnected && el.getClientRects().length > 0;
const pressables = (el) => [...el.querySelectorAll('button, input, [tabindex]')];
/** Where the person is on the page now: the row in focus, else the first one in sight. */
function placeOn(el) {
  const rows = [...el.querySelectorAll('.st-settings-row')];
  const at = el.contains(doc.activeElement) ? doc.activeElement : null;
  const box = scrollerOf(el), top = !box || box === doc.scrollingElement ? 0 : box.getBoundingClientRect().top;
  const row = at?.closest('.st-settings-row') || rows.find((r) => r.getClientRects().length && r.getBoundingClientRect().top >= top) || rows[0];
  if (!row) return null;
  return { row: rowKey(row), index: rows.indexOf(row), top: row.getBoundingClientRect().top, more: !!el.querySelector('.st-more[aria-expanded="true"]'), focus: at ? pressables(el).indexOf(at) : -1, inRow: at && row.contains(at) ? [row, ...pressables(row)].indexOf(at) : -1 };
}
const rowKey = (el) => el.dataset.row || el.querySelector('strong')?.textContent || '';
const scrollerOf = (el) => { for (let x = el.parentElement; x; x = x.parentElement) if (/(auto|scroll)/.test(getComputedStyle(x).overflowY) && x.scrollHeight > x.clientHeight) return x; return doc.scrollingElement; };
function comeBack(el) {
  const at = settingsAt;
  if (!at) return;
  settingsAt = null;
  // Its own row first, also when rows came or went above it; the same place only when it is gone.
  const rows = [...el.querySelectorAll('.st-settings-row')], old = rows[at.index];
  const row = old && rowKey(old) === at.row ? old : rows.find((r) => rowKey(r) === at.row) || old;
  if (!row) return;
  const box = scrollerOf(row);
  if (box) { quietScroll(box); box.scrollTop += row.getBoundingClientRect().top - at.top; }
  if (at.focus != null) { if (at.focus >= 0) (at.inRow >= 0 ? [row, ...pressables(row)][at.inRow] : pressables(el)[at.focus])?.focus({ preventScroll: true }); return; }
  (row.matches('button, [tabindex]') ? row : row.querySelector('[aria-checked="true"], button'))?.focus({ preventScroll: true });
}
function updateRow(spec) {
  return createUpdateRow(doc, (name) => h(icon(name)), spec);
}
function rowFrom(spec) {
  if (spec instanceof Element) return spec;
  if (spec.switch) return switchRow(spec.switch);
  if (spec.action) return actionRow(spec.action);
  if (spec.update) return updateRow(spec.update);
  if (spec.info) return infoRow(spec.info);
  throw new Error('StillUI.settings: unknown row');
}
function settings({ title = 'Settings', note, closeLabel = 'Close', moreLabel = 'More', onClose, groups = [], remember = false } = {}) {
  if (remember && !settingsAt && shownNow(settingsOn)) settingsAt = placeOn(settingsOn);
  if (remember) packsAt = null; // the first page of Settings: Packs starts at the top again
  const el = h(`<div class="st-settings st-ui">
    <header class="st-settings-head"><div><h1 class="st-h1">${esc(title)}</h1>${note ? `<p>${esc(note)}</p>` : ''}</div>
      <button class="st-settings-close" type="button" aria-label="${esc(closeLabel)}" title="${esc(closeLabel)}">${ICON.close}</button></header>
    <div class="st-settings-body"></div></div>`);
  const body = el.querySelector('.st-settings-body');
  for (const g of groups.filter(Boolean)) {
    const sec = h('<section class="st-settings-group"></section>');
    if (g.id) sec.dataset.group = g.id;
    if (g.more) {
      const btn = h(`<button class="st-more" type="button" aria-expanded="false"><span>${esc(g.title || moreLabel)}</span>${ICON.down}</button>`);
      const rows = h('<div class="st-settings-rows" hidden></div>');
      if (remember && settingsAt?.more) { rows.hidden = false; btn.setAttribute('aria-expanded', 'true'); }
      btn.addEventListener('click', () => {
        const open = rows.hidden;
        rows.hidden = !open;
        btn.setAttribute('aria-expanded', String(open));
      });
      sec.append(btn, rows);
      g.rows?.forEach((r) => rows.append(rowFrom(r)));
    } else {
      if (g.title) sec.append(h(`<h3>${esc(g.title)}</h3>`));
      if (g.picker) sec.append(g.picker === true ? themePicker() : g.picker);
      if (g.rows?.length) {
        const rows = h('<div class="st-settings-rows"></div>');
        g.rows.forEach((r) => rows.append(rowFrom(r)));
        sec.append(rows);
      }
    }
    body.append(sec);
  }
  const close = () => { if (remember) settingsAt = null; onClose?.(el); };
  el.querySelector('.st-settings-close').addEventListener('click', close);
  if (remember) {
    // Before the row's own handler: it may take this page off at once.
    el.addEventListener('click', (e) => {
      const row = e.target.closest('.st-settings-row');
      if (!row || row.getAttribute('role') === 'switch') return;
      const at = settingsAt = { row: rowKey(row), index: [...el.querySelectorAll('.st-settings-row')].indexOf(row), top: row.getBoundingClientRect().top, more: !!el.querySelector('.st-more[aria-expanded="true"]') };
      // Still on this page: the row opened no page of its own.
      setTimeout(() => { if (settingsAt === at && el.getClientRects().length) settingsAt = null; }, 600);
      // Settings hidden from the page that row opened (the gear, a tab): forgotten too.
      const host = el.parentElement;
      if (host && typeof ResizeObserver === 'function') {
        const seen = new ResizeObserver(() => {
          if (settingsAt !== at) return seen.disconnect();
          if (host.isConnected && !host.getClientRects().length) { settingsAt = null; seen.disconnect(); }
        });
        seen.observe(host);
      }
    }, true);
    settingsOn = el;
    el.comeBack = () => comeBack(el);
    if (settingsAt) requestAnimationFrame(() => { if (el.isConnected) comeBack(el); });
  }
  escapeCloses(el, close);
  return el;
}
/** Escape closes a page while it is on screen. The document knows the page only weakly: one that was closed is let go. */
const closers = new WeakMap();
function escapeCloses(el, close) {
  closers.set(el, close);
  const ref = new WeakRef(el);
  const onKey = (e) => {
    const page = ref.deref();
    if (!page) return doc.removeEventListener('keydown', onKey);
    // A page that is hidden (another view in front, Settings closed) leaves the key alone.
    if (e.key === 'Escape' && !menuEl && !e.defaultPrevented && page.getClientRects().length) { e.preventDefault(); closers.get(page)(); }
  };
  doc.addEventListener('keydown', onKey);
}
/** The person went on to another part of the app from a page Settings opened: it starts at the top the next time. */
settings.forget = () => { settingsAt = packsAt = null; };

/* --------------------------------------------------------- settings page
   settingsPage(spec): the one Settings page of every Still app (DESIGN.md,
   Settings page). The app gives what is its own; the kit names, words and
   orders everything shared, in English and German, and leaves out a row that
   could not do anything here.

   { lang, app: { name, version }, onClose, labels,
     groups:   [{ title, rows }]            the app's own, first
     packs, onPacks,                         the engine, and what opens its page
     theme:    { rows }                      the app's own rows under Theme
     haptics:  { on, onChange }              phones only
     agents:   { on, onChange }              asks before it turns on
     devices:  { host, home, packs, ... }    home: false | 'library' | { en, de } | true
     more:     [rows], language: { value: 'system' | 'en' | 'de', onChange }
     updates:  { row, auto: { on, onChange }, onWhatsNew, back: { version, run, undo } } }
   updates.row: the update row's state, which the kit words (updateState, below), or a
   whole spec with a title of the app's own (updateRow); none without a release
   source: then the version and one line say so, and neither Update by itself
   nor Go back is shown. updates.back: going back is never a question (DESIGN.md, Updates):
   run() only marks the kept version for the next start, the page says so in a toast, and
   undo() takes the mark away. Without undo the app says it itself. Returns the page, with
   .updateRow and .devices. */
const SETTINGS_WORDS = {
  en: {
    title: 'Settings', close: 'Close', more: 'More', theme: 'Theme', themes: { system: 'System', light: 'Light', dark: 'Dark', oled: 'OLED' },
    haptics: 'Haptics', hapticsLine: 'Controls answer in your hand',
    agents: 'Agents', agentsLine: 'Let AI agents use this app as you, after a warning',
    agentsAsk: (app) => `Let agents use ${app}?`, agentsWhat: (app) => `An agent on this device can then do what you can do in ${app}. Turn it off here at any time.`, turnOn: 'Turn on', cancel: 'Cancel',
    language: 'Language', languageLine: 'Follows your system unless you choose one', languages: { system: 'System', en: 'English', de: 'Deutsch' },
    updates: 'Updates', noSource: 'This app cannot look for new versions yet. A new one comes as a new copy of the app.',
    upToDate: (name) => `${name}, up to date`, checking: 'Checking', unreachable: "Couldn't check for updates", tryAgain: 'Try again',
    auto: 'Update by itself', autoLine: 'Installs while you are away, never mid use',
    whatsNew: "What's new", whatsNewLine: (v) => `What changed in ${v}`,
    ready: (v) => (v ? `Update ready, ${v}` : 'Update ready'), downloading: (p) => (p == null ? 'Downloading' : `Downloading, ${p} %`), onClose: (app) => `Installs when you close ${app}`,
    restart: 'Restart to update', restarting: 'Restarting', failed: "Couldn't finish the update", checkedAt: (when) => `Checked ${when}`,
    back: 'Go back to the previous version', backLine: (v) => `${v} is kept on this device`,
    goingBack: (name) => `Going back to ${name}`, nextStart: 'At the next start', restartNow: 'Restart now', comesBack: (name) => `${name} comes back at the next start`, undo: 'Undo',
  },
  de: {
    title: 'Einstellungen', close: 'Schließen', more: 'Mehr', theme: 'Design', themes: { system: 'System', light: 'Hell', dark: 'Dunkel', oled: 'OLED' },
    haptics: 'Haptik', hapticsLine: 'Bedienelemente antworten in deiner Hand',
    agents: 'Agenten', agentsLine: 'Lass KI-Agenten diese App als du nutzen, nach einer Warnung',
    agentsAsk: (app) => `Agenten ${app} nutzen lassen?`, agentsWhat: (app) => `Ein Agent auf diesem Gerät kann dann tun, was du in ${app} tun kannst. Hier jederzeit ausschalten.`, turnOn: 'Einschalten', cancel: 'Abbrechen',
    language: 'Sprache', languageLine: 'Folgt deinem System, außer du wählst eine', languages: { system: 'System', en: 'English', de: 'Deutsch' },
    updates: 'Updates', noSource: 'Diese App kann noch nicht nach neuen Versionen suchen. Eine neue kommt als neue Kopie der App.',
    upToDate: (name) => `${name}, aktuell`, checking: 'Wird geprüft', unreachable: 'Konnte nicht nach Updates suchen', tryAgain: 'Nochmal versuchen',
    auto: 'Von selbst aktualisieren', autoLine: 'Installiert, während du weg bist, nie mittendrin',
    whatsNew: 'Was ist neu', whatsNewLine: (v) => `Was sich in ${v} geändert hat`,
    ready: (v) => (v ? `Update bereit, ${v}` : 'Update bereit'), downloading: (p) => (p == null ? 'Wird geladen' : `Wird geladen, ${p} %`), onClose: (app) => `Installiert sich, wenn du ${app} schließt`,
    restart: 'Neu starten', restarting: 'Startet neu', failed: 'Das Update hat nicht geklappt', checkedAt: (when) => `Geprüft ${when}`,
    back: 'Zur vorherigen Version zurück', backLine: (v) => `${v} ist auf diesem Gerät aufgehoben`,
    goingBack: (name) => `Zurück zu ${name}`, nextStart: 'Beim nächsten Start', restartNow: 'Neu starten', comesBack: (name) => `${name} kommt beim nächsten Start zurück`, undo: 'Rückgängig',
  },
};
/** The page's words in a language, with the app's own lines over them. */
const settingsWords = (lang = 'en', labels = {}) => ({ ...SETTINGS_WORDS.en, ...SETTINGS_WORDS[lang], ...labels });
/* The update row's state in the kit's words, so every app says the same. Returns a spec for updateRow.
   s.state, with what goes along:
     none            the version alone, not checked yet: onCheck
     'checking'      at least 600 ms, so it can be read
     'current'       a check worked and there is nothing newer (only then the tick): when (ms), onCheck
     'unreachable'   the check failed: why (one more line), onCheck
     'downloading'   version, progress (0 to 1), notes (lines)
     'ready'         version, notes, auto (it installs by itself when the app closes), onRestart
     'restarting'    version
     'failed'        an update that could not be put in place: version, why, onRestart
     'back'          the kept version comes back at the next start: version, onRestart
   note adds a line of the app's own, title says the heading another way. The older flags
   { checked, checking, unreachable } mean the states of the same name. */
function updateState(s = {}, { lang = 'en', app = {}, labels = {} } = {}) {
  const L = settingsWords(lang, labels);
  const mine = [app.name, app.version].filter(Boolean).join(' '), state = s.state || (s.checking ? 'checking' : s.unreachable ? 'unreachable' : s.checked ? 'current' : '');
  const lines = (...all) => all.flat().filter(Boolean).join('\n');
  const because = (what) => (s.why ? [what, s.why].map((x) => `${String(x).replace(/\.$/, '')}.`).join(' ') : what);
  const coming = { icon: 'download', title: L.ready(s.version), label: L.restart }, notes = (s.notes || []).slice(0, 3);
  const said = {
    checking: () => ({ title: mine, note: L.checking, checking: true, onCheck: s.onCheck }),
    current: () => ({ title: L.upToDate(mine), note: s.when ? L.checkedAt(dayOrTime(s.when, lang)) : '', checked: true, onCheck: s.onCheck }),
    unreachable: () => ({ title: mine, note: because(L.unreachable), ...(s.onCheck ? { label: L.tryAgain, onAction: s.onCheck } : {}) }),
    downloading: () => ({ ...coming, note: lines(notes, L.downloading(s.progress == null ? null : Math.round(s.progress * 100))), progress: s.progress ?? 0 }),
    ready: () => ({ ...coming, note: lines(notes, s.auto && L.onClose(app.name)), onAction: s.onRestart }),
    restarting: () => ({ ...coming, note: L.restarting }),
    failed: () => ({ ...coming, icon: 'alert', note: because(L.failed), label: L.tryAgain, onAction: s.onRestart }),
    back: () => ({ icon: 'history', title: L.goingBack(withName(app.name, s.version)), note: L.nextStart, label: L.restartNow, onAction: s.onRestart }),
  }[state]?.() || { title: mine, note: '', onCheck: s.onCheck };
  return { ...said, ...(s.title ? { title: s.title } : {}), ...(s.note != null ? { note: lines(state === 'ready' || state === 'downloading' ? said.note : '', s.note) } : {}) };
}
/** "Still Music 0.9.9", also when the version already comes with the name. */
const withName = (name, version) => (!name || String(version || '').startsWith(name) ? String(version || '') : [name, version].filter(Boolean).join(' '));
/** 14:32 today, else 24 December. */
function dayOrTime(ms, lang) {
  const at = new Date(ms);
  return new Date().toDateString() === at.toDateString() ? at.toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' }) : at.toLocaleDateString(lang, { day: 'numeric', month: 'long' });
}
function settingsPage({ lang = 'en', app = {}, onClose, labels = {}, groups = [], packs, onPacks, packLabels, theme: look = {}, haptics, agents, devices: dev, more = [], language, updates = {}, sheetHost } = {}) {
  const L = settingsWords(lang, labels);
  const named = (row, name) => { row.dataset.row = name; return row; };
  let page;
  const shared = [];
  shared.push({ id: 'theme', title: L.theme, picker: themePicker({ names: L.themes, label: L.theme }), rows: [...(packs && onPacks ? [named(packsRow(packs, { onOpen: onPacks, labels: packLabels }), 'packs')] : []), ...(look.rows || [])] });
  if (haptics) shared.push({ id: 'haptics', title: L.haptics, rows: [named(switchRow({ title: L.haptics, note: L.hapticsLine, checked: haptics.on, onChange: haptics.onChange }), 'haptics')] });
  if (agents) {
    const row = switchRow({
      title: L.agents, note: L.agentsLine, checked: agents.on,
      onChange: (on) => {
        if (!on) { agents.onChange?.(false); return; }
        // On only after the warning was read; closing it any other way leaves it off.
        ask({ title: L.agentsAsk(app.name), text: L.agentsWhat(app.name), yes: L.turnOn, no: L.cancel, host: sheetHost?.() || hostFor(page),
          onAnswer: (yes) => { if (yes) agents.onChange?.(true); else row.setAttribute('aria-checked', 'false'); } });
      },
    });
    shared.push({ id: 'agents', title: L.agents, rows: [trusted(named(row, 'agents'))] });
  }
  const near = dev?.host ? devicesGroup(dev.host, { lang, packs, sheetHost, ...dev }) : null;
  if (near) shared.push({ ...near, id: 'devices' });
  const rare = [...(language ? [named(chipsRow({ title: L.language, note: L.languageLine, value: language.value || 'system', choices: ['system', 'en', 'de'].map((value) => ({ value, title: L.languages[value] })), onChange: language.onChange }), 'language')] : []), ...more];
  if (rare.length) shared.push({ id: 'more', more: true, title: L.more, rows: rare });
  const worded = (st) => (st.title && !st.state ? st : updateState(st, { lang, app, labels }));
  const row = updateRow(worded(updates.row || { note: L.noSource }));
  const setRow = row.setUpdate;
  row.setUpdate = (s) => setRow(worded(s));
  const { back } = updates;
  const goBack = !back?.undo ? back?.run : async () => {
    if (await back.run() !== false) toast(L.comesBack(withName(app.name, back.version)), { action: L.undo, onAction: back.undo });
  };
  shared.push({ id: 'updates', title: L.updates, rows: [
    named(row, 'update'),
    ...(updates.row && updates.auto ? [named(switchRow({ title: L.auto, note: L.autoLine, checked: updates.auto.on, onChange: updates.auto.onChange }), 'auto')] : []),
    ...(updates.onWhatsNew ? [named(actionRow({ title: L.whatsNew, note: L.whatsNewLine(app.version), run: updates.onWhatsNew }), 'whatsnew')] : []),
    ...(updates.row && back ? [named(actionRow({ title: L.back, note: L.backLine(back.version), run: goBack }), 'back')] : []),
  ].map((x) => trusted(x)) });
  page = settings({ title: L.title, closeLabel: L.close, moreLabel: L.more, onClose, remember: true, groups: [...groups.filter(Boolean).map((g) => ({ id: 'own', ...g })), ...shared] });
  page.updateRow = row;
  page.devices = near?.devices || null;
  return page;
}

/* ------------------------------------------------------ quiet scrollbars
   A scrollbar is out of sight until its pane scrolls: it fades in, stays a second
   after the last scroll and fades out again; under the pointer or held it is there
   at once (still-ui.css, Scrollbars). For .st-scroll, and for any scroller of the
   app's own with .st-scroll-bar on it or on what holds it. Nothing to call.
   A menu, a long choice list and a sheet with more in it than fits show theirs for a
   moment as they open; so does what an app opens itself with
     showScroll(el)    el: the pane, or what holds it (a dialog)
   and a page that comes back to its place, or a list that sets its own scrollTop, says
     quietScroll(el)   in the same go as it moves it: that jump shows nothing
   One passive listener serves every pane; it reads no layout, one timer looks again
   when the time is up, and nothing runs while nothing scrolls. Chromium does not draw
   a scrollbar again for a transition, so the few frames of a fade are set from here.
   Firefox keeps its own thin bar. From Still Music. */
const SCROLLERS = '.st-scroll, .st-scroll-bar, .st-scroll-bar *';
const LINGER = 1000, AT_OPENING = 1600, QUIETLY = 120; // ms: after a scroll, as something opens, for a jump made by code
const canHide = !!doc && !!globalThis.CSS?.supports?.('selector(::-webkit-scrollbar)');
const barsOn = new Map(); // pane -> { until, a, to, raf }, only while its bar is there
const barsStill = new WeakMap(); // pane -> { until, top, left }: where code put it
let barsTimer = 0;
/** How far one of Still's curves [x1, y1, x2, y2] is after the share x of its time. */
function onCurve([x1, y1, x2, y2], x) {
  const at = (a, b, t) => 3 * a * t * (1 - t) ** 2 + 3 * b * t * t * (1 - t) + t ** 3;
  let lo = 0, hi = 1;
  for (let i = 0; i < 20; i++) { const m = (lo + hi) / 2; if (at(x1, x2, m) < x) lo = m; else hi = m; }
  return at(y1, y2, hi);
}
function fadeBar(el, s, to) {
  if (s.to === to) return;
  s.to = to;
  cancelAnimationFrame(s.raf);
  const from = s.a, t0 = performance.now(), ms = (reduce.matches ? 0 : to ? D.hover : D.slide) * Math.abs(to - from);
  const frame = (now) => {
    const k = ms ? Math.min(1, Math.max(0, now - t0) / ms) : 1;
    s.a = from + (to - from) * (k < 1 ? onCurve(EASE['still-ease-out'], k) : 1);
    if (!s.a) { el.style.removeProperty('--st-scroll-on'); barsOn.delete(el); return; }
    el.style.setProperty('--st-scroll-on', s.a.toFixed(3));
    s.raf = k < 1 ? requestAnimationFrame(frame) : 0;
  };
  s.raf = requestAnimationFrame(frame);
}
function barsRest() {
  barsTimer = 0;
  const now = performance.now();
  let next = Infinity;
  for (const [el, s] of barsOn) {
    if (!s.to) continue;
    if (s.until <= now) fadeBar(el, s, 0); else next = Math.min(next, s.until - now);
  }
  if (next < Infinity) barsTimer = setTimeout(barsRest, next);
}
function barFor(el, ms) {
  if (el === doc.documentElement && doc.body?.matches(SCROLLERS)) el = doc.body; // the page's own bar takes its look from <body>
  const s = barsOn.get(el) || { until: 0, a: 0, to: 0, raf: 0 };
  barsOn.set(el, s);
  s.until = Math.max(s.until, performance.now() + ms);
  fadeBar(el, s, 1);
  barsTimer ||= setTimeout(barsRest, ms);
}
if (canHide) {
  doc.documentElement.dataset.stillBars = 'quiet';
  doc.addEventListener('scroll', (e) => {
    const el = e.target === doc ? doc.documentElement : e.target;
    if (!el.matches?.(SCROLLERS)) return;
    const put = barsStill.get(el);
    // Still where code put it: nobody scrolled. Anywhere else the person's hand is in it too.
    if (put && performance.now() < put.until && Math.abs(el.scrollTop - put.top) < 1 && Math.abs(el.scrollLeft - put.left) < 1) return;
    barFor(el, LINGER);
  }, { capture: true, passive: true });
}
function showScroll(el) {
  if (!canHide || !el) return;
  for (const x of [el, ...el.querySelectorAll(SCROLLERS)]) {
    if (x.matches(SCROLLERS) && (x.scrollHeight > x.clientHeight + 1 || x.scrollWidth > x.clientWidth + 1) && /auto|scroll/.test(getComputedStyle(x).overflow)) barFor(x, AT_OPENING);
  }
}
function quietScroll(el) {
  if (!canHide || !el) return;
  const mark = { until: performance.now() + QUIETLY, top: NaN, left: NaN };
  barsStill.set(el, mark);
  queueMicrotask(() => { mark.top = el.scrollTop; mark.left = el.scrollLeft; }); // once it has moved
}

/* ----------------------------------------------------------- search field
   searchClear(input, { onClose }): Still's round x at the end of a .st-search field, there
   while it has text (the css sees that by itself, so words an app puts in need no call).
   It empties the field and the focus stays; Ctrl+Z brings the words back. Escape does the
   same first, and only with an empty field does it what it did before. onClose is for a field
   that stands in the place of something else (Storage's over its tabs): then the x stays with
   an empty field too and closes it. Call it again to give another onClose, or after
   the app drew the field's surroundings anew.
   searchTyping(input, { find, show, failed }): search while typing. find(words) runs 250 ms
   after the last key, at once on Enter and at once with an empty field; show(answer, words)
   comes only while the field still says those words, so a late answer to older ones is
   dropped. No answer (null, or a throw, which goes to failed) leaves what is there, and Enter
   asks again. For a list that is already here, listen to input and filter: it needs no wait.
   Once for each input. Returns { now }: asks again for the same words, when what is searched has changed. */
const SEARCH_WORDS = { en: { clear: 'Clear search', close: 'Close search' }, de: { clear: 'Suche leeren', close: 'Suche schließen' } };
const SEARCH_WAIT = 250;
const searchFields = new WeakMap();
function searchClear(input, { onClose } = {}) {
  let field = searchFields.get(input);
  if (!field) {
    const L = SEARCH_WORDS[/^de/i.test(pagePacks?.lang || input.ownerDocument.documentElement.lang) ? 'de' : 'en'];
    const round = (name, press) => {
      const b = h(`<button class="st-search-${name}" type="button" aria-label="${L[name]}" title="${L[name]}">${icon('close', { cls: 'st-ic' })}</button>`);
      // The press never takes the focus from the field: no keyboard goes down and up on a phone.
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', (e) => { e.preventDefault(); press(); });
      return b;
    };
    const empty = () => {
      input.focus({ preventScroll: true });
      input.select();
      // As if the person had deleted it: the app hears input, and undo knows the words.
      if (input.ownerDocument.execCommand?.('delete') && !input.value) return;
      input.value = '';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    field = { clear: round('clear', empty), close: round('close', () => field.onClose?.()) };
    input.placeholder ||= ' '; // the css reads "empty" from it
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || e.isComposing || !input.value) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      empty();
    }, true);
    searchFields.set(input, field);
  }
  if (field.clear.parentNode !== input.parentNode) input.after(field.clear, field.close); // also after the app drew around its field
  field.onClose = onClose;
  field.close.hidden = !onClose;
  return input;
}
function searchTyping(input, { find, show, failed, wait = SEARCH_WAIT } = {}) {
  let timer = 0, turn = 0, asked = input.value.trim();
  const ask = async () => {
    clearTimeout(timer);
    const words = asked = input.value.trim(), mine = ++turn;
    let answer = null;
    try { answer = await find(words); } catch (err) { if (mine === turn) { asked = null; if (failed) failed(err, words); else console.error(err); } return; }
    if (mine !== turn) return;
    if (answer == null) asked = null;
    else show?.(answer, words);
  };
  input.addEventListener('input', () => {
    const words = input.value.trim();
    clearTimeout(timer);
    if (words === asked) return;
    turn++; asked = null; // whatever is on its way answers older words
    if (words) timer = setTimeout(ask, wait); else ask();
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing && input.value.trim() !== asked) ask(); });
  return { now: ask };
}

/* ------------------------------------------------------------------ seam
   seam(el, { get, min, max, onResize, onSnap, axis: 'x' | 'y', invert, step })
   get() returns the size the seam controls now; drag reports get() + the
   distance (minus with invert, for a pane on the far side). Double-click
   or Enter snaps. Arrows move 16 px (Shift 64), Home and End go to the
   limits. Mark it up as <div class="st-seam st-v" tabindex="0"><span></span></div>. */
function seam(el, { get, min = 0, max = Infinity, onResize, onSnap, axis = 'x', invert = false, step = 16, label } = {}) {
  el.setAttribute('role', 'separator');
  el.setAttribute('aria-orientation', axis === 'x' ? 'vertical' : 'horizontal');
  if (!el.hasAttribute('tabindex')) el.tabIndex = 0;
  if (label) el.setAttribute('aria-label', label);
  if (!el.querySelector('span')) el.append(doc.createElement('span'));
  el.classList.add('st-seam', axis === 'x' ? 'st-v' : 'st-h');
  const clamp = (v) => Math.round(Math.max(min, Math.min(max, v)));
  const sync = () => {
    el.setAttribute('aria-valuemin', min);
    if (Number.isFinite(max)) el.setAttribute('aria-valuemax', max);
    if (get) el.setAttribute('aria-valuenow', Math.round(get()));
  };
  const resize = (v) => { onResize?.(clamp(v)); sync(); };
  let d = null;
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    d = { p: axis === 'x' ? e.clientX : e.clientY, v: get ? get() : 0 };
    el.classList.add('st-dragging');
    doc.documentElement.classList.add('st-resizing');
    doc.documentElement.style.cursor = axis === 'x' ? 'col-resize' : 'row-resize';
  });
  el.addEventListener('pointermove', (e) => {
    if (!d) return;
    const delta = (axis === 'x' ? e.clientX : e.clientY) - d.p;
    resize(d.v + (invert ? -delta : delta));
  });
  const end = () => {
    if (!d) return;
    d = null;
    el.classList.remove('st-dragging');
    doc.documentElement.classList.remove('st-resizing');
    doc.documentElement.style.cursor = '';
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('lostpointercapture', end);
  const snap = () => { onSnap?.(); sync(); };
  el.addEventListener('dblclick', snap);
  el.addEventListener('keydown', (e) => {
    const s = e.shiftKey ? step * 4 : step;
    const keys = axis === 'x' ? { ArrowLeft: -1, ArrowRight: 1 } : { ArrowUp: -1, ArrowDown: 1 };
    const dir = keys[e.key];
    const cur = get ? get() : 0;
    if (dir) resize(cur + dir * s * (invert ? -1 : 1));
    else if (e.key === 'Home') resize(min);
    else if (e.key === 'End' && Number.isFinite(max)) resize(max);
    else if (e.key === 'Enter') snap();
    else return;
    e.preventDefault();
  });
  sync();
  return { sync };
}

/* ----------------------------------------------------------------- sheet
   A phone bottom sheet. Opens on the drawer curve (380 ms), leaves in
   210 ms. Pull it down from the grab handle, or anywhere while its body
   is scrolled to the top: it follows the finger 1:1, closes past 35 % of
   its height or on a 900 px/s flick, and otherwise springs back (DROP). */
function sheet(el, { onClose, onOpen, scrim = true } = {}) {
  el.classList.add('st-sheet');
  if (!el.querySelector('.st-sheet-grab')) el.prepend(h('<span class="st-sheet-grab" aria-hidden="true"></span>'));
  el.setAttribute('role', el.getAttribute('role') || 'dialog');
  let scrimEl = null;
  if (scrim) {
    scrimEl = h('<div class="st-scrim" aria-hidden="true"></div>');
    el.before(scrimEl);
    scrimEl.addEventListener('click', () => api.close());
  }
  const H = () => el.offsetHeight || innerHeight;
  let y = 0, anim = null, ret = null, release = null;
  if (scrim) el.setAttribute('aria-modal', 'true');
  const set = (v) => {
    y = v;
    el.style.translate = `0 ${v}px`;
    if (scrimEl) scrimEl.style.opacity = String(.32 * Math.max(0, 1 - v / H()));
  };
  const clear = () => { el.style.translate = ''; el.style.transition = ''; if (scrimEl) { scrimEl.style.opacity = ''; scrimEl.style.transition = ''; } };
  const api = {
    get open() { return el.classList.contains('st-open'); },
    show() {
      anim?.(); clear();
      if (!api.open) ret = doc.activeElement;
      el.classList.add('st-open');
      scrimEl?.classList.add('st-show');
      showScroll(el);
      release ??= scrim ? holdKeys(el, () => api.close()) : null;
      onOpen?.();
    },
    close(fromDrag = false) {
      if (!el.classList.contains('st-open')) { release?.(); release = null; return; }
      release?.();
      release = null;
      anim?.();
      if (!fromDrag) clear();
      el.classList.remove('st-open');
      scrimEl?.classList.remove('st-show');
      if (fromDrag) requestAnimationFrame(clear);
      ret?.focus?.({ preventScroll: true });
      onClose?.();
    },
  };
  const body = () => el.querySelector('.st-sheet-body');
  drag(el, {
    axis: 'y',
    start(g) {
      const b = body();
      const onBody = b && b.contains(g.el === el ? doc.elementFromPoint(g.x0, g.y0) : g.el);
      if (g.dy < 0 || (onBody && b.scrollTop > 2)) return false;
      anim?.();
      el.style.transition = 'none';
      if (scrimEl) scrimEl.style.transition = 'none';
      return true;
    },
    move(g) { set(Math.max(0, g.dy) || rubber(g.dy, 0) * .12); },
    end(g) {
      const close = !g.cancelled && (y / H() > SHAPE.sheetCloseFraction || g.vy > SHAPE.sheetCloseVelocity);
      if (close) haptic('tick');
      anim = spring(y, close ? H() : 0, g.vy, DROP, set, () => {
        if (close) api.close(true);
        else clear();
      });
    },
  });
  el.addEventListener('keydown', (e) => { if (e.key === 'Escape' && api.open) { e.preventDefault(); api.close(); } });
  return api;
}

/* --------------------------------------------------------------- row swipe
   rowSwipe(container, { rows: '.st-swipe-row', onRight, onLeft, arm, when })
   Right plays next, left adds to the queue. The hint grows under the
   finger and arms at 80 px with a firmer haptic; letting go armed runs the
   action with the confirm haptic, then the row springs home (DROP).
   `when()` decides if swipes are on (default: phone layout or touch).
   sides() => { right, left }, each { name, icon, run(row) } or null, gives
   the two actions at the moment of the swipe (gestures, below). */
function rowSwipe(container, { rows = '.st-swipe-row', onRight, onLeft, arm: armAt, when, icons = {}, sides } = {}) {
  const both = sides || (() => ({
    right: onRight ? { name: 'next', icon: icons.next || ICON.next, run: onRight } : null,
    left: onLeft ? { name: 'queue', icon: icons.queue || ICON.queue, run: onLeft } : null,
  }));
  const on = when || ((el) => !!el.closest('.st-phone') || mq('(pointer: coarse)').matches);
  return drag(container, {
    axis: 'x',
    pick: (e) => { const r = e.target.closest(rows); return r && container.contains(r) && on(r) ? r : null; },
    start: (g) => {
      g.sides = both();
      if (!g.sides.right && !g.sides.left) return false;
      g.hint = h('<span class="st-swipe-hint" aria-hidden="true"></span>');
      g.el.append(g.hint);
      g.el.classList.add('st-swiping');
      return true;
    },
    move: (g) => {
      // A one-way action must also disarm when the finger reverses.
      const arm = armAt ?? SHAPE.rowSwipeArm;
      const side = g.dx > 0 ? g.sides.right : g.sides.left;
      const x = side ? rubber(g.dx, arm * 1.35) : 0;
      g.hint.hidden = !side;
      g.x = x;
      g.el.style.translate = `${x}px 0`;
      const right = x > 0;
      if (side && g.side !== side) {
        g.side = side;
        g.hint.dataset.kind = side.name;
        g.hint.innerHTML = side.icon;
      }
      g.hint.style.width = `${Math.abs(x)}px`;
      g.hint.style.setProperty('--k', Math.min(1, Math.abs(x) / arm));
      g.hint.classList.toggle('st-right', right);
      const armed = Math.abs(x) >= arm;
      if (armed !== !!g.armed) { g.armed = armed; g.hint.classList.toggle('st-armed', armed); if (armed) haptic('arm'); }
    },
    end: (g) => {
      const row = g.el;
      if (g.armed && !g.cancelled) {
        haptic('confirm');
        g.side.run(row);
      }
      spring(g.x || 0, 0, g.x ? g.vx : 0, DROP, (x) => {
        row.style.translate = `${x}px 0`;
        if (g.hint) g.hint.style.width = `${Math.abs(x)}px`;
      }, () => {
        row.style.translate = '';
        g.hint?.remove();
        row.classList.remove('st-swiping');
      });
    },
  });
}

/* ------------------------------------------------------- window controls
   windowControls({ utility, utilityLabel, onUtility, onMinimize, onMaximize, onClose, labels })
   Returns the group; .setMaximized(bool) switches maximize to restore. A
   desktop window has them at every width, also in the phone layout. window:
   false: a page without a window of its own (a phone's browser), so the
   utility button stands alone. utilityKey: the key the utility button's tooltip
   names, "Settings (Ctrl+,)": the action's name in contracts/gestures.json
   ('settings'), which follows what a pack or the person chose, or a fixed
   trigger ('key.ctrl-comma'). lang: of that key ("Strg"), else the page's.
   topBand(el, { onToggleMaximize }) makes a frameless window's top band
   drag the window (app-region) and double-click maximize. */
function windowControls({ window: own = true, utility = false, utilityIcon = ICON.gear, utilityKey, packs, lang, onUtility, onMinimize, onMaximize, onClose, labels = {} } = {}) {
  const L = { utility: 'Settings', minimize: 'Minimize', maximize: 'Maximize', restore: 'Restore', close: 'Close', ...labels };
  const el = h(`<div class="st-window-controls st-ui">
    ${utility ? `<button class="st-wc st-wc-utility" type="button" aria-label="${esc(L.utility)}" title="${esc(L.utility)}" aria-expanded="false"><span class="st-wc-stage">${utilityIcon}</span></button>` : ''}${own ? `
    <button class="st-wc st-wc-min" type="button" aria-label="${esc(L.minimize)}" title="${esc(L.minimize)}"><svg class="st-wc-icon" viewBox="0 0 24 24" aria-hidden="true">${iconInner('window-minimize')}</svg></button>
    <button class="st-wc st-wc-max" type="button" aria-label="${esc(L.maximize)}" title="${esc(L.maximize)}"><svg class="st-wc-icon" viewBox="0 0 24 24" aria-hidden="true"><path class="st-wc-back" d="M9.5 6.5h6.3a1.7 1.7 0 0 1 1.7 1.7v6.3"/><g class="st-wc-front">${iconInner('window-maximize')}</g></svg></button>
    <button class="st-wc st-wc-close" type="button" aria-label="${esc(L.close)}" title="${esc(L.close)}"><svg class="st-wc-icon" viewBox="0 0 24 24" aria-hidden="true">${iconInner('window-close')}</svg></button>` : ''}
  </div>`);
  const max = el.querySelector('.st-wc-max'), gear = el.querySelector('.st-wc-utility');
  gear?.addEventListener('click', (e) => onUtility?.(e.currentTarget));
  if (gear && utilityKey) {
    const say = (key) => { gear.title = key ? `${L.utility} (${keySign(key, lang)})` : L.utility; };
    if (utilityKey.startsWith('key.')) say(utilityKey);
    else keepPart(gear, packs, (_, engine) => say(engine.gestures().find((g) => g.trigger.startsWith('key.') && g.value === utilityKey)?.trigger));
  }
  el.querySelector('.st-wc-min')?.addEventListener('click', () => onMinimize?.());
  max?.addEventListener('click', () => onMaximize?.());
  el.querySelector('.st-wc-close')?.addEventListener('click', () => onClose?.());
  el.setMaximized = (on) => {
    if (!max) return;
    max.classList.toggle('st-restore', !!on);
    max.setAttribute('aria-label', on ? L.restore : L.maximize);
    max.title = on ? L.restore : L.maximize;
  };
  return el;
}
/** A key as a tooltip writes it: "Ctrl+,", "Strg+,". */
const keySign = (trigger, lang) => StillPacks.triggerTitle(trigger, /^de/i.test(lang || pagePacks?.lang || doc?.documentElement.lang || 'en') ? 'de' : 'en').replace(/\b(Ctrl|Strg|Alt|Shift|Umschalt) /g, '$1+');
/** The window's size after Ctrl with plus, minus or 0. The shell's zoom calls it (still-shell.cjs, still_shell_qt.py). */
function windowSize(percent) {
  const de = /^de/i.test(doc.documentElement.lang);
  toast(`${de ? 'Größe' : 'Size'} ${percent} %${percent === 100 ? '' : de ? ', Strg+0 setzt zurück' : ', Ctrl+0 resets'}`);
}
function topBand(el, { onToggleMaximize } = {}) {
  el.classList.add('st-topband');
  el.addEventListener('dblclick', (e) => {
    if (e.target.closest('a, button, input, label, select, textarea, [role="button"], .st-no-drag')) return;
    onToggleMaximize?.();
  });
}

/* ------------------------------------------------------------ what's new
   whatsNew(notes, { onClose, phone, container, open = true, labels })
   lang: 'en' or 'de'; labels: an app's own words over them, { kicker, new, more,
   changed, removed, was, done }. picture: what stands on top when the first new
   feature brings neither media nor a demo: { src, alt } or an element (the
   app's own drawing); without one the words lead.
   notes: { app, version, date?, summary?,
            new:     [{ title, line?, media?, demo?: 'switch' | 'tabs', tab? }],
            changed: [{ title, was?, now?, line?, media? }],
            removed: [{ title, line? }] }
   media: { src, alt, kind: 'image' | 'video' }. The first new item leads.
   Additional features and changes fold. Removals stay visible. Centred on the desktop, the
   draggable bottom sheet on phones. Shown once per version: see
   whatsNew.due(key, version) and whatsNew.seen(key, version). */
const WHATSNEW_WORDS = {
  en: { kicker: "What's new", new: 'New', more: 'Also new', changed: 'Changed', removed: 'Removed', was: 'was', done: 'Continue' },
  de: { kicker: 'Was ist neu', new: 'Neu', more: 'Außerdem neu', changed: 'Geändert', removed: 'Entfernt', was: 'vorher', done: 'Weiter' },
};
function whatsNew(notes = {}, { onClose, phone, container = doc.body, open = true, lang = 'en', labels = {}, picture } = {}) {
  const L = { ...WHATSNEW_WORDS.en, ...WHATSNEW_WORDS[lang], ...labels };
  const el = (tag, cls, text) => {
    const n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = String(text);
    return n;
  };
  let order = 0;
  const rise = (n) => { n.classList.add('st-wn-in'); n.style.setProperty('--i', String(Math.min(order++, 10))); return n; };
  const media = (m) => {
    if (!m?.src) return null;
    const frame = el('div', 'st-wn-media');
    if (m.kind === 'video') {
      const v = el('video');
      Object.assign(v, { src: m.src, muted: true, loop: true, playsInline: true, autoplay: !reduce.matches });
      v.setAttribute('aria-label', m.alt || '');
      v.controls = true;
      frame.append(v);
    } else {
      const img = el('img');
      Object.assign(img, { src: m.src, alt: m.alt || '', decoding: 'async' });
      frame.append(img);
    }
    frame.firstChild.addEventListener('error', () => frame.remove(), { once: true });
    return frame;
  };
  // The tabs themselves teach the gesture. No remote pages, timers or
  // simulated browser controls: each tab opens a real release highlight.
  function chapters(items) {
    const feature = rise(el('section', 'st-wn-chapters'));
    const rail = el('div', 'st-wn-rail');
    rail.setAttribute('role', 'group');
    rail.setAttribute('aria-label', L.kicker);
    const marker = el('span', 'st-wn-marker');
    rail.append(marker);
    const viewport = el('div', 'st-wn-viewport');
    const strip = el('div', 'st-wn-strip');
    viewport.append(strip);
    let active = 0;
    const buttons = items.map((item, i) => {
      const button = el('button', '', item.tab);
      button.type = 'button';
      button.onclick = () => select(i);
      button.onkeydown = event => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? 2 : (i + (event.key === 'ArrowRight' ? 1 : 2)) % 3;
        select(next);
        buttons[next].focus({ preventScroll: true });
      };
      rail.append(button);
      const page = el('div', 'st-wn-page');
      const heading = i ? el('h2', '', item.title) : title;
      page.append(heading, el('p', 'st-wn-sum', item.line));
      strip.append(page);
      return button;
    });
    function position(index) {
      marker.style.transform = `translateX(${index * 100}%)`;
      strip.style.transform = `translateX(${-index * 100}%)`;
    }
    function select(index) {
      active = index;
      buttons.forEach((button, i) => {
        button.setAttribute('aria-pressed', String(i === index));
        strip.children[i].setAttribute('aria-hidden', String(i !== index));
      });
      position(index);
    }
    let from, current;
    drag(rail, {
      axis: 'x',
      start() { from = current = active; feature.classList.add('st-tracking'); },
      move(g) {
        const rect = rail.getBoundingClientRect();
        const at = Math.max(0, Math.min(2, 3 * (g.x0 + g.dx - rect.left) / rect.width - .5));
        const next = Math.round(at);
        if (next !== current) { current = next; select(next); haptic('tick'); }
        if (!reduce.matches) position(at);
      },
      end(g) {
        feature.classList.remove('st-tracking');
        select(g.cancelled ? from : current);
      },
    });
    feature.append(rail, viewport);
    select(0);
    return feature;
  }
  const isPhone = phone ?? doc.documentElement.classList.contains('st-phone');
  const root = el('div', `st-ui st-whatsnew ${isPhone ? '' : 'st-review'}`.trim());
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  const body = el('div', isPhone ? 'st-sheet-body' : 'st-review-body st-scroll-bar');
  const head = rise(el('header', 'st-wn-head'));
  const fresh = Array.isArray(notes.new) ? notes.new : [];
  const lead = fresh[0];
  const showTabs = lead?.demo === 'tabs' && fresh.length >= 3 && fresh.slice(0, 3).every(item => item.tab && item.line);
  const rest = fresh.slice(showTabs ? 3 : 1);
  const version = [notes.app, notes.version].filter(Boolean).join(' ');
  const byline = el('div', 'st-wn-byline');
  byline.append(el('span', 'st-wn-kicker', L.kicker), el('span', 'st-wn-version', version));
  head.append(byline);
  const title = el('h2', '', lead?.title || notes.summary || L.kicker);
  title.id = `st-wn-${Math.random().toString(36).slice(2, 8)}`;
  root.setAttribute('aria-labelledby', title.id);
  body.append(head);
  if (showTabs) {
    byline.id = title.id + '-byline';
    root.setAttribute('aria-labelledby', byline.id);
    body.append(chapters(fresh.slice(0, 3)));
  } else if (lead) {
    const fig = rise(el('figure', 'st-wn-feature st-wn-new'));
    // Only local, built-in examples. A note can never change a preference.
    if (lead.demo === 'switch') {
      const trial = switchRow({ title: lead.title });
      trial.classList.add('st-wn-trial');
      fig.append(trial);
    } else if (lead.media?.src) fig.append(media(lead.media));
    else if (picture instanceof Element) { const frame = el('div', 'st-wn-media'); frame.append(picture); fig.append(frame); }
    else if (picture?.src) fig.append(media(picture));
    const cap = el('figcaption');
    cap.append(title);
    if (lead.line || notes.summary) cap.append(el('p', 'st-wn-sum', lead.line || notes.summary));
    fig.append(cap);
    body.append(fig);
  } else head.append(title);

  const groups = { new: rest, changed: notes.changed || [], removed: notes.removed || [] };
  for (const [kind, items] of Object.entries(groups)) {
    if (!Array.isArray(items) || !items.length) continue;
    const fold = kind !== 'removed';
    const section = rise(el(fold ? 'details' : 'section', `st-wn-group st-wn-${kind}`));
    const label = el(fold ? 'summary' : 'h3', '');
    label.append(el('span', 'st-wn-label', kind === 'new' ? L.more : L[kind]));
    if (fold) label.append(el('span', 'st-wn-count', items.length), h(icon('chevron-down', { cls: 'st-ic' })));
    section.append(label);
    const list = el('ul');
    for (const item of items) {
      const li = el('li', 'st-wn-item');
      const copy = el('div', 'st-wn-copy');
      if (item.title !== item.now || !item.was) copy.append(el('b', '', item.title));
      if (kind === 'changed' && (item.was || item.now)) {
        const was = el('span', 'st-wn-was');
        if (item.was) {
          const s = el('s', '', item.was);
          s.setAttribute('aria-label', `${L.was} ${item.was}`);
          was.append(s);
        }
        if (item.was && item.now) was.append(h(icon('arrow-right', { cls: 'st-ic' })));
        if (item.now) was.append(el('span', '', item.now));
        copy.append(was);
      }
      if (item.line) copy.append(el('span', '', item.line));
      const m = media(item.media);
      if (m) copy.append(m);
      li.append(copy);
      list.append(li);
    }
    section.append(list);
    body.append(section);
  }
  const foot = el('div', 'st-review-foot');
  const done = el('button', 'st-pill st-primary', L.done);
  done.type = 'button';
  foot.append(done);
  root.append(body, foot);
  container.append(root);

  let api;
  if (isPhone) {
    api = sheet(root, { onOpen: () => done.focus({ preventScroll: true }), onClose: () => { onClose?.(); setTimeout(() => { root.previousElementSibling?.classList.contains('st-scrim') && root.previousElementSibling.remove(); root.remove(); }, 400); } });
    done.addEventListener('click', () => { haptic('tick'); api.close(); });
  } else {
    const scrim = h('<div class="st-scrim" aria-hidden="true"></div>');
    root.before(scrim);
    let ret = null, release = null;
    const close = () => {
      release?.();
      release = null;
      if (!root.classList.contains('st-open')) return;
      root.classList.remove('st-open');
      scrim.classList.remove('st-show');
      ret?.focus?.({ preventScroll: true });
      onClose?.();
      setTimeout(() => { scrim.remove(); root.remove(); }, 400);
    };
    api = {
      get open() { return root.classList.contains('st-open'); },
      show() {
        ret = doc.activeElement;
        root.getBoundingClientRect();
        root.classList.add('st-open');
        scrim.classList.add('st-show');
        showScroll(root);
        release ??= holdKeys(root, close);
        requestAnimationFrame(() => done.focus({ preventScroll: true }));
      },
      close,
    };
    scrim.addEventListener('click', close);
    done.addEventListener('click', close);
  }
  body.tabIndex = 0;
  if (open) requestAnimationFrame(() => api.show());
  return { el: root, show: () => api.show(), close: () => api.close() };
}
const seenKey = (key) => `still-whatsnew-${key}`;
/** Is it time to show it by itself: only after a real update, never on a fresh install
    (nothing seen before) and never after going back. seen: the version last opened here. */
whatsNew.after = (seen, version) => !!seen && !!version && StillPacks.compareVersions(String(version), String(seen)) > 0;
/** The same, kept in this page's own storage. A first start is remembered, and says no. */
whatsNew.due = (key, version) => { try { const seen = localStorage.getItem(seenKey(key)); if (seen == null) { whatsNew.seen(key, version); return false; } return whatsNew.after(seen, version); } catch { return false; } };
whatsNew.seen = (key, version) => { try { localStorage.setItem(seenKey(key), String(version)); } catch {} };

/* ------------------------------------------------------------ phone mode
   autoPhone(): puts .st-phone on <html> while the window is phone wide. */
function autoPhone(query = '(max-width: 760px)') {
  const m = mq(query);
  const set = () => doc.documentElement.classList.toggle('st-phone', m.matches);
  m.addEventListener('change', set);
  set();
  return m;
}

/* --------------------------------------------------------------- views
   views({ label, items: [{ value, label, icon, disabled }], value, onChange, at })
   The app's views, the same list in three places: at 'top' the compact
   selector in the top band, 'side' a list down the left edge (Base), 'bottom'
   tabs across a narrow window. onChange(value) also comes when the view that is
   lit already is pressed again, so an app that shows Settings leaves them for
   it. Returns the element with setValue(value); for another place build it
   again. Toasts stand clear of the tabs by themselves. */
function views({ label, items, value, onChange, at = 'top' } = {}) {
  if (at === 'top') return segments({ label, items, value, onChange, onAgain: onChange });
  const side = at === 'side';
  const el = h(`<div class="${side ? 'st-side' : 'st-tabbar'}" role="group"></div>`);
  el.setAttribute('aria-label', label || '');
  const buttons = items.map((item) => {
    const b = h(`<button class="${side ? 'st-row' : 'st-tab'}" type="button">${item.icon ? icon(item.icon, { cls: 'st-ic' }) : ''}</button>`);
    b.append(item.label);
    b.dataset.value = item.value;
    b.disabled = !!item.disabled;
    b.addEventListener('click', () => { if (!side) haptic('tick'); el.setValue(item.value); onChange?.(item.value); });
    return b;
  });
  el.append(...buttons);
  el.addEventListener('keydown', (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const on = buttons.filter((b) => !b.disabled), i = on.indexOf(doc.activeElement);
    const next = { [side ? 'ArrowUp' : 'ArrowLeft']: i - 1, [side ? 'ArrowDown' : 'ArrowRight']: i + 1, Home: 0, End: on.length - 1 }[e.key];
    if (next == null || i < 0) return;
    e.preventDefault();
    on[(next + on.length) % on.length].focus();
  });
  el.setValue = (v) => { for (const b of buttons) if (b.dataset.value === String(v)) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); };
  el.setValue(value);
  return el;
}

/** Single-choice view switcher. Drag previews the position and commits once.
    onAgain(value): the chosen one was pressed again. */
function segments({ label, items, value, onChange, onAgain }) {
  const root = h('<div class="st-segments" role="radiogroup"><span class="st-segment-selection" aria-hidden="true"></span></div>');
  root.setAttribute('aria-label', label);
  const marker = root.firstChild, count = items.length;
  root.style.setProperty('--segments', count);
  let active = 0, pending = 0;
  // Equal parts while every word fits its own. Else each part is as wide as its word needs
  // (st-fit), and when even that is too wide the words stand as chips on two lines (st-wrap).
  let boxes = null, wide = -1;
  function position(i) {
    if (!boxes) { marker.style.width = ''; marker.style.transform = 'translateX(' + i * 100 + '%)'; return; }
    const a = boxes[Math.floor(i)], b = boxes[Math.ceil(i)], k = i - Math.floor(i);
    marker.style.width = `${a.w + (b.w - a.w) * k}px`;
    marker.style.transform = `translateX(${a.x + (b.x - a.x) * k - 3}px)`;
  }
  function fit() {
    if (!root.clientWidth) return;
    wide = root.clientWidth;
    root.classList.remove('st-fit', 'st-wrap');
    root.classList.add('st-measure');
    const need = buttons.map((b) => b.offsetWidth), room = wide - 6;
    root.classList.remove('st-measure');
    boxes = null;
    if (Math.max(...need) > room / count) {
      const wrap = need.reduce((a, b) => a + b, 0) > room;
      root.classList.add(wrap ? 'st-wrap' : 'st-fit');
      if (!wrap) boxes = buttons.map((b) => ({ x: b.offsetLeft, w: b.offsetWidth }));
    }
    position(active);
  }
  function select(index, notify = false) {
    const changed = index !== active;
    active = index;
    buttons.forEach((b, i) => {
      b.setAttribute('aria-checked', String(i === index));
      b.tabIndex = i === index ? 0 : -1;
    });
    position(index);
    if (changed && notify) {
      if (root.closest('.st-phone')) haptic('tick');
      onChange?.(items[index].value);
    }
  }
  const buttons = items.map((item, i) => {
    const b = h('<button type="button" role="radio"></button>');
    if (item.icon) b.innerHTML = icon(item.icon);
    b.append(item.label);
    if (item.title) b.title = item.title;
    b.onclick = () => { if (i === active) onAgain?.(item.value); else select(i, true); };
    b.onkeydown = e => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const next = { ArrowLeft: (i+count-1)%count, ArrowRight: (i+1)%count, Home: 0, End: count-1 }[e.key];
      if (next == null) return;
      e.preventDefault();
      select(next, true);
      buttons[next].focus({ preventScroll: true });
    };
    root.append(b);
    return b;
  });
  root.setValue = key => select(Math.max(0, items.findIndex(item => item.value === key)));
  root.setValue(value);
  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(() => { if (root.clientWidth !== wide) fit(); }).observe(root);
    doc.fonts?.ready.then(fit);
  }
  drag(root, {
    axis: 'x',
    start() { if (root.classList.contains('st-wrap')) return false; pending = active; root.classList.add('st-tracking'); },
    move(g) {
      const first = buttons[0].getBoundingClientRect();
      let at = (g.x0+g.dx-first.left)/first.width - .5;
      if (boxes) {
        // Between the middles of the two parts around the pointer.
        const x = g.x0 + g.dx - first.left + boxes[0].x, mid = boxes.map((b) => b.x + b.w / 2);
        const i = Math.max(0, mid.findLastIndex((m) => m <= x));
        at = i === count - 1 || x < mid[0] ? i : i + (x - mid[i]) / (mid[i + 1] - mid[i]);
      }
      at = Math.max(0, Math.min(count-1, at));
      pending = Math.round(at);
      position(reduce.matches ? pending : at);
    },
    end(g) {
      root.classList.remove('st-tracking');
      select(g.cancelled ? active : pending, true);
      if (root.contains(doc.activeElement)) buttons[active].focus({ preventScroll: true });
    }
  });
  return root;
}

/** An amount as the page's language writes it: 1.25 and 1,250, in German 1,25 and 1.250.
    lang: the page's (or the packs engine's) by default. group: false where the number is
    a name and not an amount: a year, a port. */
function num(v, { digits = 4, lang, group = true } = {}) {
  const [point, comma] = /^de/i.test(lang || pagePacks?.lang || doc?.documentElement.lang || 'en') ? [',', '.'] : ['.', ','];
  const [whole, part] = String(+Number(v).toFixed(digits)).split('.');
  return (group ? whole.replace(/\B(?=(\d{3})+$)/g, comma) : whole) + (part ? point + part : '');
}
/* ----------------------------------------------------------- choice rows
   chipsRow({ title, note, choices: [{ value, title }], value, onChange })
   Two or three choices as chips; more become the segmented control.
   sliderRow({ title, note, min, max, step, value, defaultValue, unit, format, onChange })
   ticks on each step, firmer at the ends and at the default.
   colorRow({ title, note, value, defaultValue, palette, onChange })
   the swatch at the row's end opens the swatch sheet. Every change applies
   at once. Each row has setValue(v) and setNote(text). */
/** A set of choices is one stop for Tab: the chosen one, or the first when none is chosen (a colour typed as a code). */
const oneStop = (buttons) => { if (buttons.length && !buttons.some((b) => b.tabIndex === 0)) buttons[0].tabIndex = 0; };
function chipsRow({ title, note, choices = [], value, onChange } = {}) {
  const row = h(`<div class="st-settings-row st-choice">${copy(title, note)}</div>`);
  let current = value;
  if (choices.length > 3) {
    const seg = segments({ label: title, items: choices.map((c) => ({ value: c.value, label: c.title })), value, onChange: (v) => { current = v; onChange?.(v, row); } });
    row.append(seg);
    row.setValue = (v) => { current = v; seg.setValue(v); };
  } else {
    const group = h(`<div class="st-chips" role="radiogroup" aria-label="${esc(title)}"></div>`);
    const buttons = choices.map((c) => {
      const b = h(`<button class="st-chip" type="button" role="radio" data-value="${esc(c.value)}">${esc(c.title)}</button>`);
      b.addEventListener('click', () => pick(c.value, true));
      return b;
    });
    group.append(...buttons);
    group.addEventListener('keydown', (e) => {
      const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
      if (!d) return;
      e.preventDefault();
      const at = buttons.indexOf(e.target.closest('button')), i = ((at < 0 ? 0 : at) + d + choices.length) % choices.length;
      pick(choices[i].value, true);
      buttons[i].focus();
    });
    const pick = (v, user) => {
      const changed = v !== current;
      current = v;
      buttons.forEach((b, i) => { const on = choices[i].value === v; b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1; });
      oneStop(buttons);
      if (user && changed) { haptic('tick'); onChange?.(v, row); }
    };
    pick(value, false);
    row.append(group);
    row.setValue = (v) => pick(v, false);
  }
  row.setNote = (t) => { const s = row.querySelector('small'); if (s) s.textContent = t; };
  return row;
}
function sliderRow({ title, note, min = 0, max = 1, step, value, defaultValue, unit, format, lang, onChange } = {}) {
  const st = step || (max - min) / 100;
  const show = format || ((v) => `${num(v, { lang })}${unit === '%' ? ' %' : unit ? ` ${unit}` : ''}`);
  const row = h(`<div class="st-settings-row st-slide"><span class="st-slide-head">${copy(title, note)}<span class="st-slide-value" aria-hidden="true"></span></span><input class="st-range" type="range" min="${min}" max="${max}" aria-label="${esc(title)}"></div>`);
  const input = row.querySelector('input'), out = row.querySelector('.st-slide-value');
  input.step = String(st); // not in the markup: Firefox takes that one away in its own pages (chrome-page.test.mjs)
  let last = value;
  const paint = (v) => {
    input.value = String(v);
    input.style.setProperty('--p', `${((v - min) / (max - min)) * 100}%`);
    out.textContent = show(v);
    input.setAttribute('aria-valuetext', out.textContent);
  };
  input.addEventListener('input', () => {
    const v = Number(input.value);
    paint(v);
    if (v === last) return;
    last = v;
    const firm = v === min || v === max || (defaultValue != null && Math.abs(v - defaultValue) < st / 2);
    haptic(firm ? 'arm' : 'tick');
    onChange?.(v, row);
  });
  paint(value);
  row.setValue = (v) => { last = v; if (doc.activeElement !== input) paint(v); };
  row.setNote = (t) => { const s = row.querySelector('small'); if (s) s.textContent = t; };
  return row;
}
// Colours a person can pick for a pack's option. Content, not chrome: the
// pack decides where they go, and the contrast floor checks the result.
const PALETTE = ['#eef0ee', '#c5cac6', '#f0a45d', '#f2c46b', '#b5d68a', '#84d6aa', '#7fd1d1', '#8cc4f0', '#a9b6f5', '#b9a7ff', '#e0a6f0', '#f2a0b8', '#f29a8a', '#5b45c9', '#2f6f8f', '#9a4f12'];
function colorRow({ title, note, value, defaultValue, palette = PALETTE, onChange, sheetHost, labels = {} } = {}) {
  const row = h(`<button class="st-settings-row st-color" type="button" aria-haspopup="dialog">${copy(title, note)}<span class="st-color-swatch" aria-hidden="true"></span></button>`);
  let current = value;
  const paint = () => { row.querySelector('.st-color-swatch').style.setProperty('--c', current); row.setAttribute('aria-label', `${title}, ${current}`); };
  row.addEventListener('click', () => colorSheet({
    title, note, value: current, defaultValue, palette, labels, host: sheetHost?.() || hostFor(row),
    onChange: (v) => { current = v; paint(); onChange?.(v, row); },
  }));
  paint();
  row.setValue = (v) => { current = v; paint(); };
  row.setNote = (t) => { const s = row.querySelector('small'); if (s) s.textContent = t; };
  return row;
}
/* --------------------------------------------------------------- reorder
   reorder(listEl, { items, handle, ignore, move(el, from, to, byKey) })
   Drag an item by its handle (a long press first on touch), or Alt+Up and
   Alt+Down. The item follows 1:1, the others make room on Still's ease with
   a tick at each new place, and on release it settles on the DROP spring
   before `move` runs. items: a selector for the direct children that move. */
function reorder(listEl, { items, handle, ignore, move: moved }) {
  const all = () => [...listEl.children].filter((x) => x.matches(items));
  // Registered once, so the browser knows before a touch starts that a
  // lifted item may keep the page from scrolling.
  let holding = false, busy = false; // busy: from the press until it has landed, one at a time
  listEl.addEventListener('touchmove', (ev) => { if (holding && ev.cancelable) ev.preventDefault(); }, { passive: false });
  listEl.addEventListener('keydown', (e) => {
    if (!e.altKey || !['ArrowUp', 'ArrowDown'].includes(e.key)) return;
    const g = e.target.closest(items);
    if (!g || g.parentElement !== listEl) return;
    e.preventDefault();
    e.stopPropagation();
    const movable = all();
    const i = movable.indexOf(g), j = i + (e.key === 'ArrowUp' ? -1 : 1);
    if (j >= 0 && j < movable.length) moved(g, i, j, true);
  });
  listEl.addEventListener('pointerdown', (e) => {
    const g = e.target.closest(handle)?.closest(items);
    if (!g || busy || !e.isPrimary || e.button !== 0 || g.parentElement !== listEl || (ignore && e.target.closest(ignore))) return;
    const movable = all();
    if (movable.length < 2) return;
    const touch = e.pointerType !== 'mouse';
    const x0 = e.clientX, y0 = e.clientY, i0 = movable.indexOf(g);
    const tops = movable.map((x) => x.offsetTop), hs = movable.map((x) => x.offsetHeight);
    const gap = tops[1] - tops[0] - hs[0];
    let lifted = false, held = !touch, target = i0, dy = 0, timer = 0;
    const pts = [];
    busy = true;
    const lift = () => {
      lifted = true;
      holding = true;
      g.classList.add('st-lifted');
      movable.forEach((x) => x !== g && x.classList.add('st-shift'));
      haptic(touch ? 'arm' : 'tick');
    };
    if (touch) timer = setTimeout(() => { held = true; lift(); }, 380);
    const place = () => {
      // The edge that goes first passes the middle of the others: so a tall one gets above a short one too.
      const top = tops[i0] + dy, end = top + hs[i0], mid = (j) => tops[j] + hs[j] / 2;
      let t = i0;
      if (dy < 0) while (t > 0 && top < mid(t - 1)) t--;
      else while (t < movable.length - 1 && end > mid(t + 1)) t++;
      if (t !== target) { target = t; haptic('tick'); }
      movable.forEach((x, j) => {
        if (j === i0) return;
        const s = i0 < target && j > i0 && j <= target ? -(hs[i0] + gap) : target < i0 && j >= target && j < i0 ? hs[i0] + gap : 0;
        x.style.translate = s ? `0 ${s}px` : '';
      });
    };
    const move = (ev) => {
      if (ev.pointerId !== e.pointerId) return;
      if (!touch && !(ev.buttons & 1)) return stop(false); // let go where nobody saw it
      const dx = ev.clientX - x0;
      dy = ev.clientY - y0;
      pts.push([ev.timeStamp, ev.clientY]);
      if (pts.length > 8) pts.shift();
      if (!lifted) {
        if (Math.hypot(dx, dy) < 6) return;
        if (!held || Math.abs(dx) > Math.abs(dy)) return stop(false);
        lift();
      }
      if (ev.cancelable) ev.preventDefault();
      g.style.translate = `0 ${dy}px`;
      place();
    };
    const up = (ev) => { if (ev.pointerId === e.pointerId) stop(ev.type !== 'pointercancel' && g.parentElement === listEl && listEl.isConnected); }; // drawn anew under the hand: nothing moves
    const leave = letGo(() => lifted, () => stop(false), touch);
    const stop = (commit) => {
      clearTimeout(timer);
      leave();
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', up);
      removeEventListener('pointercancel', up);
      holding = false;
      if (!lifted) { busy = false; return; }
      swallowUntil = performance.now() + 350;
      const t = commit ? target : i0;
      const goal = t > i0 ? tops[t] + hs[t] - tops[i0] - hs[i0] : tops[t] - tops[i0];
      const [t1, y1] = pts[pts.length - 1] || [0, 0];
      const old = pts.find(([ts]) => t1 - ts <= 100) || pts[0] || [0, 0];
      const vy = (y1 - old[1]) / Math.max(8, t1 - old[0]) * 1000;
      if (!commit) movable.forEach((x) => { x.style.translate = ''; });
      spring(dy, goal, vy, DROP, (y) => { g.style.translate = `0 ${y}px`; }, () => {
        g.classList.remove('st-lifted');
        movable.forEach((x) => { x.classList.remove('st-shift'); x.style.translate = ''; });
        busy = false;
        if (t !== i0) moved(g, i0, t, false);
      });
    };
    addEventListener('pointermove', move, { passive: false });
    addEventListener('pointerup', up);
    addEventListener('pointercancel', up);
  });
}

/* ------------------------------------------------ an ordered list, a pick
   listRow({ title, note, members: [{ value, title, required }], value: [value], max, onChange, lang, labels })
   the parts of something, in order: drag or Alt+Up and Alt+Down to move one
   (Up and Down on its grip too), the switch hides it, a required one stays.
   pickRow({ title, note, choices: [{ value, title }], value, onChange })
   one of many: the value at the row's end, Still's menu under it. */
const ORDER_WORDS = {
  en: { stays: 'Always there', show: (n) => `Show ${n}`, grip: (n, i, c) => `Move ${n}, place ${i} of ${c}`, hidden: (n) => `${n}, hidden`, moved: (n, i, c) => `${n} is now ${i} of ${c}` },
  de: { stays: 'Bleibt immer', show: (n) => `${n} zeigen`, grip: (n, i, c) => `${n} verschieben, Stelle ${i} von ${c}`, hidden: (n) => `${n}, ausgeblendet`, moved: (n, i, c) => `${n} ist jetzt an Stelle ${i} von ${c}` },
};
function listRow({ title, note, members = [], value = [], max, onChange, lang = 'en', labels = {} } = {}) {
  const L = { ...(ORDER_WORDS[lang] || ORDER_WORDS.en), ...labels };
  const row = h(`<div class="st-settings-row st-choice st-order-row">${copy(title, note)}<div class="st-order" role="list" aria-label="${esc(title)}"></div><span class="st-packs-live" role="status" aria-live="polite"></span></div>`);
  const box = row.querySelector('.st-order'), live = row.querySelector('.st-packs-live');
  const names = members.map((m) => m.value);
  let list = value.filter((v) => names.includes(v));
  const set = (next) => { list = next; paint(); onChange?.([...list], row); };
  const place = (v, to, tick) => {
    const from = list.indexOf(v), at = Math.max(0, Math.min(list.length - 1, to));
    if (from < 0 || at === from) return;
    const next = [...list];
    next.splice(from, 1);
    next.splice(at, 0, v);
    if (tick) haptic('tick');
    set(next);
    live.textContent = L.moved(members.find((m) => m.value === v).title, at + 1, list.length);
  };
  const items = new Map(members.map((m) => {
    const el = h(`<div class="st-order-item" role="listitem" data-value="${esc(m.value)}"><button class="st-order-grip" type="button">${icon('grip', { cls: 'st-ic' })}</button><span class="st-order-title">${esc(m.title)}</span>${m.required ? `<span class="st-order-stays">${esc(L.stays)}</span>` : `<button class="st-order-switch" type="button" role="switch" aria-label="${esc(L.show(m.title))}">${SWITCH}</button>`}</div>`);
    const sw = el.querySelector('.st-order-switch');
    const flip = (on) => {
      if (on === list.includes(m.value)) return;
      haptic(on ? 'toggleOn' : 'toggleOff');
      // Back where it usually is, not at the end.
      set(on ? StillPacks.arrange({ members: names, required: [m.value], default: names }, list).list : list.filter((x) => x !== m.value));
    };
    const off = () => sw.getAttribute('aria-disabled') === 'true';
    sw?.addEventListener('click', () => { if (!off()) flip(!list.includes(m.value)); });
    if (sw) grabSwitch(sw.firstElementChild, { on: () => list.includes(m.value), disabled: off, set: flip });
    el.querySelector('.st-order-grip').addEventListener('keydown', (e) => {
      if (e.altKey || !['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
      e.preventDefault();
      const i = list.indexOf(m.value);
      place(m.value, { ArrowUp: i - 1, ArrowDown: i + 1, Home: 0, End: list.length - 1 }[e.key], true);
    });
    return [m.value, el];
  }));
  function paint() {
    const had = doc.activeElement;
    const order = [...list, ...names.filter((v) => !list.includes(v))];
    order.forEach((v, i) => { if (box.children[i] !== items.get(v)) box.insertBefore(items.get(v), box.children[i] || null); });
    for (const m of members) {
      const el = items.get(m.value), i = list.indexOf(m.value), on = i >= 0;
      el.classList.toggle('st-order-off', !on);
      el.toggleAttribute('data-movable', on && list.length > 1);
      const grip = el.querySelector('.st-order-grip');
      grip.disabled = !on || list.length < 2;
      grip.setAttribute('aria-label', on ? L.grip(m.title, i + 1, list.length) : L.hidden(m.title));
      const sw = el.querySelector('.st-order-switch');
      sw?.setAttribute('aria-checked', String(on));
      sw?.setAttribute('aria-disabled', String(!on && !!max && list.length >= max));
    }
    if (had && box.contains(had) && doc.activeElement !== had) had.focus({ preventScroll: true });
  }
  reorder(box, { items: '.st-order-item[data-movable]', handle: '.st-order-item', ignore: '.st-order-switch', move: (el, from, to, byKey) => place(el.dataset.value, to, byKey) });
  paint();
  row.setValue = (v) => { if (JSON.stringify(v) !== JSON.stringify(list)) { list = v.filter((x) => names.includes(x)); paint(); } };
  row.setNote = (t) => { const s = row.querySelector('small'); if (s) s.textContent = t; };
  return row;
}
function pickRow({ title, note, choices = [], value, onChange } = {}) {
  const row = h(`<button class="st-settings-row st-pick" type="button" aria-haspopup="menu" aria-expanded="false">${copy(title, note)}<span class="st-pick-value"></span>${icon('chevron-down', { cls: 'st-chevron' })}</button>`);
  let current = value;
  const paint = () => { row.querySelector('.st-pick-value').textContent = choices.find((c) => c.value === current)?.title ?? ''; };
  row.addEventListener('click', () => menu(row, choices.map((c) => ({
    label: c.title, checked: c.value === current,
    run: () => { if (c.value === current) return; current = c.value; paint(); haptic('tick'); onChange?.(c.value, row); },
  })), { align: 'end', over: true, label: title }));
  paint();
  row.setValue = (v) => { current = v; paint(); };
  row.setNote = (t) => { const s = row.querySelector('small'); if (s) s.textContent = t; };
  return row;
}

/* What an open sheet does with the keys, the same for every one of them. */
// Sheets open now, the last on top: Escape closes only that one.
const sheets = [];
// One an app took off the page without closing it asks nothing any more.
const openSheets = () => { for (const close of [...sheets]) if (!close.el.isConnected) close(); return sheets; };
// Tab goes round in the sheet (and to a toast's Undo), never on to the page behind it.
function keepTab(el, e) {
  if (e.altKey || e.ctrlKey || e.metaKey) return;
  const stops = [...el.querySelectorAll('a[href], button, input, select, textarea, summary, video[controls], audio[controls], iframe, [contenteditable="true"], [tabindex]')].filter((n) => n.tabIndex >= 0 && holdsFocus(n));
  const all = [...stops, ...(toastEl?.classList.contains('st-show') ? toastEl.querySelectorAll('button') : [])];
  const now = doc.activeElement, at = all.indexOf(now), to = at + (e.shiftKey ? -1 : 1);
  if (at < 0 && now !== el && el.contains(now)) return;
  if (at >= 0 && at < stops.length && to >= 0 && to < stops.length) return;
  e.preventDefault();
  (at < 0 ? (e.shiftKey ? stops.at(-1) : stops[0]) : all[(to + all.length) % all.length])?.focus();
}
/** The sheet el is open: Escape closes the one on top, Tab stays in it, wherever the focus is; a menu
    open over it goes first. Returns what ends it. */
function holdKeys(el, close, { trusted: own = false } = {}) {
  const key = (e) => {
    if (menuEl || openSheets().at(-1) !== close) return;
    if (e.key === 'Escape' && (e.isComposing || (searchFields.has(e.target) && e.target.value))) return; // half a letter, or the words in a search field, go first
    if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); close(); }
    else if (e.key === 'Tab') keepTab(el, e);
  };
  Object.assign(close, { el, trusted: own });
  sheets.push(close);
  doc.addEventListener('keydown', key, true);
  return () => {
    if (sheets.includes(close)) sheets.splice(sheets.indexOf(close), 1);
    doc.removeEventListener('keydown', key, true);
  };
}
/* A sheet in the review sheet's style: centred on the desktop, a bottom
   sheet on phones, Esc or the scrim closes it. Focus returns where it was. */
function hostFor(el) {
  const ph = el?.closest?.('.st-phone');
  return ph && ph !== doc.documentElement ? ph : doc.body;
}
function reviewSheet({ host = doc.body, build, label, onClose, trusted: own = false } = {}) {
  const ret = doc.activeElement;
  const scrim = h('<div class="st-scrim" aria-hidden="true"></div>');
  const el = h(`<div class="st-review st-ui" role="dialog" aria-modal="true" aria-label="${esc(label || '')}"><div class="st-review-body st-scroll-bar"></div><div class="st-review-foot"></div></div>`);
  if (host !== doc.body || doc.documentElement.classList.contains('st-phone')) el.classList.add('st-as-sheet');
  if (own) for (const x of [scrim, el]) trusted(x, { sheet: true });
  host.append(scrim, el);
  let open = true;
  const close = () => {
    if (!open) return;
    open = false;
    release();
    fit?.disconnect();
    el.classList.remove('st-open');
    scrim.classList.remove('st-show');
    setTimeout(() => { el.remove(); scrim.remove(); }, reduce.matches ? 0 : (own ? TOKENS.durations : D).sheetExit);
    if (el.isConnected || doc.activeElement === doc.body) ret?.focus?.({ preventScroll: true });
    onClose?.();
  };
  const release = holdKeys(el, close, { trusted: own });
  scrim.addEventListener('click', close);
  build(el.querySelector('.st-review-body'), el.querySelector('.st-review-foot'), close);
  // It stands centred by half its height, so that is an even number: else Firefox can lose the line at its
  // lower edge between two rows of the screen. Again whenever what is in it grows or shrinks.
  let fit = null;
  if (!el.classList.contains('st-as-sheet')) {
    const even = () => {
      const had = el.style.minHeight;
      el.style.minHeight = '';
      const h = parseFloat(getComputedStyle(el).height), next = h > 0 ? `${2 * Math.ceil(h / 2 - .001)}px` : had;
      el.style.minHeight = next;
    };
    even();
    fit = new ResizeObserver(even);
    for (const x of [el, el.firstElementChild, el.lastElementChild]) fit.observe(x);
  }
  requestAnimationFrame(() => {
    el.classList.add('st-open');
    scrim.classList.add('st-show');
    showScroll(el);
    (el.querySelector('[aria-checked="true"]') || el.querySelector('button, input'))?.focus({ preventScroll: true });
  });
  return { el, close };
}
/* ask({ title, text, note, yes, no, danger, content, host, onAnswer }): one
   question in the kit's sheet, always in Still's own look (a trusted part).
   text: a line, or a list of them; note: a quieter one in a box; content(body, close):
   what the question needs besides (a field, a list). yes: what happens, as a verb
   ("Turn on"); no: Cancel by itself, in lang. danger: it cannot be taken back, so the
   button is red under the pointer. Cancel has the focus, so Enter never says yes by itself. Cancel, Escape and a tap
   outside all answer no. Returns { el, close, answer }: answer is a promise of
   true or false, told to onAnswer too. */
function ask({ title, text = [], note, yes, no, lang, danger = false, content, host, onAnswer } = {}) {
  let sure = false, tell;
  const answer = new Promise((done) => { tell = done; });
  const sheet = reviewSheet({
    host: host || doc.body, label: title, trusted: true, onClose: () => { tell(sure); onAnswer?.(sure); },
    build(body, foot, close) {
      body.innerHTML = `<h2>${esc(title)}</h2>${[text].flat().filter(Boolean).map((t) => `<p class="st-review-what">${esc(t)}</p>`).join('')}${note ? `<p class="st-review-note">${esc(note)}</p>` : ''}`;
      content?.(body, close);
      foot.innerHTML = `<button class="st-pill" type="button">${esc(no || settingsWords(lang || pagePacks?.lang).cancel)}</button><button class="st-pill ${danger ? 'st-danger' : 'st-primary'}" type="button" data-act="on">${esc(yes)}</button>`;
      foot.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { sure = b.dataset.act === 'on'; if (sure) haptic('confirm'); close(); } });
    },
  });
  return { ...sheet, answer };
}
function colorSheet({ title, note, value, defaultValue, palette = PALETTE, onChange, host, labels = {} } = {}) {
  const L = { done: 'Done', code: 'Colour code', standard: 'The pack’s own', ...labels };
  let current = value;
  return reviewSheet({
    host, label: title,
    build(body, foot, close) {
      const list = [...new Set([defaultValue, current, ...palette].filter((c) => StillPacks.parseColor(c)))];
      body.innerHTML = `<h2>${esc(title)}</h2>${note ? `<p class="st-review-what">${esc(note)}</p>` : ''}
        <div class="st-color-grid" role="radiogroup" aria-label="${esc(title)}">${list.map((c) => `<button class="st-swatch-pick" type="button" role="radio" data-c="${esc(c)}" aria-label="${esc(c === defaultValue ? `${L.standard}, ${c}` : c)}" title="${esc(c === defaultValue ? `${L.standard}, ${c}` : c)}"><span class="st-swatch" style="--a:${esc(c)};--b:${esc(c)}"></span></button>`).join('')}</div>
        <label class="st-color-code"><small>${esc(L.code)}</small><input class="st-field" spellcheck="false" autocomplete="off" maxlength="7"></label>`;
      foot.innerHTML = `<button class="st-pill st-primary" type="button">${esc(L.done)}</button>`;
      foot.querySelector('button').addEventListener('click', close);
      const field = body.querySelector('input');
      const mark = () => {
        const all = [...body.querySelectorAll('[data-c]')];
        for (const b of all) { const on = b.dataset.c.toLowerCase() === String(current).toLowerCase(); b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1; }
        oneStop(all);
        if (doc.activeElement !== field) field.value = current;
      };
      const choose = (c) => { if (c === current) return; current = c; haptic('tick'); mark(); onChange?.(c); };
      body.querySelector('.st-color-grid').addEventListener('click', (e) => { const b = e.target.closest('[data-c]'); if (b) choose(b.dataset.c); });
      body.querySelector('.st-color-grid').addEventListener('keydown', (e) => {
        const bs = [...body.querySelectorAll('[data-c]')];
        const cols = Math.max(1, Math.round(body.querySelector('.st-color-grid').clientWidth / bs[0].offsetWidth));
        const d = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: cols, ArrowUp: -cols }[e.key];
        if (!d) return;
        e.preventDefault();
        const i = Math.max(0, Math.min(bs.length - 1, Math.max(0, bs.indexOf(e.target.closest('[data-c]'))) + d));
        choose(bs[i].dataset.c);
        bs[i].focus();
      });
      field.addEventListener('input', () => {
        const v = field.value.trim();
        if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(v)) { current = v.toLowerCase(); mark(); onChange?.(current); }
      });
      mark();
    },
  });
}

/* ------------------------------------------------------------------ packs
   StillUI.packs.create(opts) makes the engine (still-packs.js) and keeps
   the kit's own motion and haptics in step with the stacked look.
   packsRow(packs, { onOpen }) is the Settings row ("Ember and Still").
   packsPage(packs, opts) is the Packs page: Follow shared packs, the
   list (top wins, Still last), Not used here, Add a pack. */
const PACK_WORDS = {
  title: 'Packs',
  note: 'Top wins. What a pack leaves out comes from the next one down.',
  noteFirst: 'A pack changes how this app looks and where things are',
  row: 'Packs',
  rowLine: 'Looks and layouts',
  rowInUse: (packs) => `Looks and layouts: ${packs}`,
  follow: 'Follow shared packs',
  followLine: 'What you change here changes every Still app that follows',
  ownLine: 'This app has its own packs now. Turn it on to use the shared ones again.',
  list: 'Top wins',
  ownLooks: 'From Still',
  ownLooksLine: 'Press one to use it. Each has its own OLED, dark and light.',
  still: "Still's own look",
  noLook: (name) => `${name} could not be put on`,
  unused: 'Not used here',
  available: 'Available',
  availableLine: 'Added in another app or on another device. Turn one on to use it here.',
  missing: 'Its file has not come from any of your devices. Add it again on one of them, or remove it.',
  missingNewer: 'Its file has not come from any of your devices. Remove it, then add it again.',
  add: 'Add a pack',
  addFile: 'Add from file',
  addLine: 'Drop a .stillpack here, or choose one',
  parts: 'Parts',
  more: 'More',
  share: 'Share',
  remove: 'Remove',
  undo: 'Undo',
  why: 'Why', authors: 'For pack authors',
  notDrawn: 'This cannot be shown here',
  continue: 'Continue',
  close: 'Close',
  required: 'Set this before it applies.',
  quote: (t) => `“${t}”`,
  by: (author, version) => `by ${author} · version ${version}`,
  added: (name, summary) => `${name} added: ${summary}`,
  addedOnly: (name) => `${name} added`,
  addedOff: (name) => `${name} added, off for now`,
  same: (name, version) => `${name} ${version} is already here`,
  updated: (name, version) => `${name} updated to ${version}`,
  removed: (name) => `${name} removed`,
  notAdded: (reason) => `Not added. ${reason}`,
  leftOut: (n) => `${n} ${n === 1 ? 'value' : 'values'} left out`,
  moved: (name, i, n) => `${name} moved to place ${i} of ${n}`,
  // Browse packs (the marketplace).
  browse: 'Browse packs',
  browseLine: 'Packs others made, each checked before it is added',
  looking: 'Looking for packs',
  empty: 'No packs here yet',
  get: 'Add',
  getting: 'Adding',
  got: 'Added',
  update: 'Update',
  updateTo: (version) => `Update to ${version}`,
  madeBy: (author) => `by ${author}`,
  everyApp: 'Works in every Still app',
  worksIn: (apps) => `Works in ${apps}`,
  size: (bytes) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`),
  hasCode: 'Has code',
  code: 'Has code',
  replaces: (thing) => `Replaces ${thing}`,
  adds: (thing, app) => `Adds ${thing} to ${app}`,
  changedMeanwhile: 'The pack changed while this was open. This is what it brings now.',
  slotIn: (thing, app) => `${thing} in ${app}`,
  reachesNothing: 'Reaches nothing on the internet',
  reaches: (hosts) => `Reaches ${hosts}`,
  codeStaysOff: 'Cancel leaves its code off; the rest applies. You can turn Modules on later.',
  codeOff: 'Its code stays off',
  // Turning Modules on: the review sheet (PACK-FORMAT.md, Packs with modules).
  turnOn: 'Turn on',
  wasm: 'Runs compiled code (WebAssembly)',
  sealed: (hosts) => `It runs sealed off: it sees only what that part shows and can use only what that part offers${hosts ? ', and reaches only the hosts above' : ''}.`,
  print: 'Check number', printWhat: 'The same number is the same code, here and on every device',
  perDevice: 'Asked on each device. Turning it on here turns it on only here.',
  isNew: (line) => `New: ${line}`,
  modulesOn: (name) => `${name}: modules on`,
  from: 'From the Still packs marketplace. The file matched the sha256 the marketplace lists.',
  cancel: 'Cancel',
  // The person's own arrangement and gestures.
  layout: 'Layout',
  gestures: 'Gestures and keys',
  layoutLine: 'What sits where', gesturesLine: 'What your mouse, keys and fingers do',
  window: 'Window', windowKeys: 'F11 turns full screen on and off. Ctrl+Plus and Ctrl+Minus make everything bigger or smaller, Ctrl+0 brings the usual size back. Ctrl+Q quits.',
  yours: (usual) => (usual ? `Yours, usually ${usual}` : 'Yours'),
  putBack: 'Put back',
  putBackLine: 'The way your packs and Still have it',
  putBackLayout: 'The way your packs and Still have it, in every layout',
  isBack: 'Back to the usual',
  part: { look: 'Look', layouts: 'Layouts', settings: 'Settings', images: 'Images', sounds: 'Sounds', modules: 'Modules' },
};
// The same words in German, taken when the engine was made with lang 'de'.
// An app's labels still win over both.
const PACK_WORDS_DE = {
  title: 'Packs',
  note: 'Oben gewinnt. Was ein Pack auslässt, kommt vom nächsten darunter.',
  noteFirst: 'Ein Pack ändert, wie diese App aussieht und wo was ist',
  row: 'Packs',
  rowLine: 'Aussehen und Anordnung',
  rowInUse: (packs) => `Aussehen und Anordnung: ${packs}`,
  follow: 'Gemeinsamen Packs folgen',
  followLine: 'Was du hier änderst, ändert jede Still App, die ihnen folgt',
  ownLine: 'Diese App hat jetzt eigene Packs. Schalte es ein, um wieder die gemeinsamen zu nutzen.',
  list: 'Oben gewinnt',
  ownLooks: 'Von Still',
  ownLooksLine: 'Drück eins an, um es zu nutzen. Jedes hat sein eigenes OLED, Dunkel und Hell.',
  still: 'Stills eigenes Aussehen',
  noLook: (name) => `${name} ließ sich nicht anlegen`,
  unused: 'Hier nicht genutzt',
  available: 'Verfügbar',
  availableLine: 'In einer anderen App oder auf einem anderen Gerät hinzugefügt. Schalte eins ein, um es hier zu nutzen.',
  missing: 'Die Datei von diesem Pack kam von keinem deiner Geräte. Füg es auf einem davon neu hinzu, oder entfern es.',
  missingNewer: 'Die Datei von diesem Pack kam von keinem deiner Geräte. Entfern es, dann füg es neu hinzu.',
  add: 'Pack hinzufügen',
  addFile: 'Aus Datei hinzufügen',
  addLine: 'Lege eine .stillpack hier ab oder wähle eine',
  parts: 'Teile',
  more: 'Mehr',
  share: 'Teilen',
  remove: 'Entfernen',
  undo: 'Rückgängig',
  why: 'Warum', authors: 'Für Pack-Autoren',
  notDrawn: 'Das lässt sich hier nicht zeigen',
  continue: 'Weiter',
  close: 'Schließen',
  required: 'Leg das fest, bevor es gilt.',
  quote: (t) => `„${t}“`,
  by: (author, version) => `von ${author} · Version ${version}`,
  added: (name, summary) => `${name} hinzugefügt: ${summary}`,
  addedOnly: (name) => `${name} hinzugefügt`,
  addedOff: (name) => `${name} hinzugefügt, noch aus`,
  same: (name, version) => `${name} ${version} ist schon da`,
  updated: (name, version) => `${name} auf ${version} aktualisiert`,
  removed: (name) => `${name} entfernt`,
  notAdded: (reason) => `Nicht hinzugefügt. ${reason}`,
  leftOut: (n) => `${n} ${n === 1 ? 'Wert' : 'Werte'} ausgelassen`,
  moved: (name, i, n) => `${name} ist jetzt an Stelle ${i} von ${n}`,
  browse: 'Packs entdecken',
  browseLine: 'Packs von anderen, jedes geprüft, bevor es hinzukommt',
  looking: 'Suche nach Packs',
  empty: 'Hier gibt es noch keine Packs',
  get: 'Hinzufügen',
  getting: 'Wird hinzugefügt',
  got: 'Hinzugefügt',
  update: 'Aktualisieren',
  updateTo: (version) => `Auf ${version} aktualisieren`,
  madeBy: (author) => `von ${author}`,
  everyApp: 'Läuft in jeder Still App',
  worksIn: (apps) => `Läuft in ${apps}`,
  size: (bytes) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1).replace('.', ',')} MB`),
  hasCode: 'Enthält Code',
  code: 'Enthält Code',
  replaces: (thing) => `Ersetzt ${thing}`,
  adds: (thing, app) => `Fügt ${thing} zu ${app} hinzu`,
  changedMeanwhile: 'Das Pack hat sich geändert, während das hier offen war. Das bringt es jetzt mit.',
  slotIn: (thing, app) => `${thing} in ${app}`,
  reachesNothing: 'Erreicht nichts im Internet',
  reaches: (hosts) => `Erreicht ${hosts}`,
  codeStaysOff: 'Mit Abbrechen bleibt der Code aus, der Rest gilt. Module kannst du später einschalten.',
  codeOff: 'Der Code bleibt aus',
  turnOn: 'Einschalten',
  wasm: 'Führt kompilierten Code aus (WebAssembly)',
  sealed: (hosts) => `Es läuft abgeschottet: Es sieht nur, was dieser Teil zeigt, und nutzt nur, was dieser Teil anbietet${hosts ? ', und erreicht nur die Hosts oben' : ''}.`,
  print: 'Prüfnummer', printWhat: 'Gleiche Nummer, gleicher Code, hier und auf jedem Gerät',
  perDevice: 'Wird auf jedem Gerät gefragt. Hier eingeschaltet gilt es nur hier.',
  isNew: (line) => `Neu: ${line}`,
  modulesOn: (name) => `${name}: Module an`,
  from: 'Vom Still Packs Marktplatz. Die Datei passt zur sha256, die der Marktplatz nennt.',
  cancel: 'Abbrechen',
  layout: 'Anordnung',
  gestures: 'Gesten und Tasten',
  layoutLine: 'Was wo sitzt', gesturesLine: 'Was Maus, Tasten und Finger tun',
  window: 'Fenster', windowKeys: 'F11 schaltet das Vollbild ein und aus. Strg+Plus und Strg+Minus machen alles größer oder kleiner, Strg+0 bringt die übliche Größe zurück. Strg+Q beendet.',
  yours: (usual) => (usual ? `Deine Wahl, sonst ${usual}` : 'Deine Wahl'),
  putBack: 'Zurücksetzen',
  putBackLine: 'So wie deine Packs und Still es vorgeben',
  putBackLayout: 'So wie deine Packs und Still es vorgeben, in jeder Anordnung',
  isBack: 'Wieder wie gewohnt',
  color: { done: 'Fertig', code: 'Farbcode', standard: 'Die des Packs' },
};
const PACK_WORDS_BY = { de: PACK_WORDS_DE };
/** The Packs page's words: the engine's language, then the app's labels. */
function packWordsFor(packs, labels = {}) {
  const lang = PACK_WORDS_BY[packs?.lang] || {};
  return {
    ...PACK_WORDS, ...lang, ...labels,
    part: { ...PACK_WORDS.part, ...packs?.words?.part, ...labels.part },
    slot: { ...labels.slot }, // an app's own words for a part; its contract's title otherwise
    color: { ...lang.color, ...labels.color },
  };
}
/* ------------------------------------------------- packs on the page
   What a pack brings besides values, drawn by the kit (PACK-FORMAT.md):
     background(el, 'home')      a pack's picture behind this page, readable
     cover(el)                   a pack's default cover in place of the app's own
     logo(el)                    a pack's mark in place of the app's own
     layoutGroup(packs, { waiting })   the layout's options as settings rows, for the person
     gesturesGroup(packs)        the gestures and keys as settings rows
     gestures(el, { place, rows, actions })   the triggers of one place, resolved
     keys({ actions })           the keys, resolved
   Each follows the page's engine (the last packs.create) unless told { packs }. */
let pagePacks = null;
const parts = new Set(); // { ref: WeakRef(el), packs }
const partDraws = new WeakMap(); // el -> Map(part -> draw(el, packs)): a draw knows its element, so only the element may hold it
const drawPart = (p, el, engine) => partDraws.get(el)?.get(p)?.(el, engine);
function keepPart(el, packs, draw) {
  const p = { ref: new WeakRef(el), packs };
  parts.add(p);
  partDraws.set(el, (partDraws.get(el) || new Map()).set(p, draw));
  const engine = packs || pagePacks;
  if (engine) draw(el, engine);
  return { refresh: () => { const e = packs || pagePacks; if (e) draw(el, e); }, stop: () => { parts.delete(p); partDraws.get(el)?.delete(p); } };
}
/** Every part that follows this engine; without one, every part. */
function redrawParts(engine) {
  for (const p of parts) {
    const el = p.ref.deref(), its = p.packs || pagePacks;
    if (!el) parts.delete(p);
    else if (its && (!engine || engine === its)) drawPart(p, el, its);
  }
}
if (doc) doc.addEventListener('still-theme', () => { for (const p of parts) { const el = p.ref.deref(), e = p.packs || pagePacks; if (el && e) drawPart(p, el, e); } });
/* A page that hears the engine (and the theme) only as long as somebody still has it: nothing here
   holds on to it, so a Settings or Packs page that was closed is let go. hear(change) gets what
   changed, or { kind: 'theme' }. */
const heard = new WeakMap(); // el -> { hear, seen }
const hearing = new Set(); // WeakRef(el)
function listenFor(packs, el, hear) {
  heard.set(el, { hear, seen: false });
  const ref = new WeakRef(el);
  hearing.add(ref);
  const off = packs.on((d) => tellHeard(ref, d) || (off(), hearing.delete(ref)));
}
function tellHeard(ref, change) {
  const el = ref.deref(), its = el && heard.get(el);
  if (!its || (its.seen && !el.isConnected)) return false;
  if (el.isConnected) its.seen = true;
  its.hear(change);
  return true;
}
if (doc) doc.addEventListener('still-theme', () => { for (const ref of hearing) if (!ref.deref()) hearing.delete(ref); else if (ref.deref().isConnected) tellHeard(ref, { kind: 'theme' }); });
const themeOf = (el) => el.closest?.('[data-still-theme]')?.dataset.stillTheme || doc.documentElement.dataset.stillTheme || 'oled';

/* A page's picture: give it the page's frame, not the part that scrolls.
   How much canvas lies over it comes from the picture's own pixels
   (packs.scrim), so text keeps Still's contrast on any picture. In OLED it
   shows only when the pack made one for OLED; otherwise black stays black. */
const drawnBackground = new WeakMap(); // el -> what is drawn
function background(el, place, { packs } = {}) {
  return keepPart(el, packs, async (node, engine) => {
    const theme = themeOf(node);
    const r = !inTrusted(node) && engine.resolved.backgrounds[place]?.[theme];
    const key = r ? JSON.stringify([engine.edition, theme, r, engine.mutedOnPicture(theme), engine.look().colors[theme]['still-canvas'], engine.look().colors[theme]['still-pill'], engine.look().colors[theme]['still-text'], engine.look().colors[theme]['still-accent']]) : null;
    if ((drawnBackground.get(node) ?? null) === key) return;
    drawnBackground.set(node, key);
    const gone = () => { node.querySelector(':scope > .st-background')?.remove(); node.classList.remove('st-on-picture'); node.style.removeProperty('--st-picture-muted'); };
    if (!r) { gone(); return; }
    let pic = null;
    try {
      const b = await engine.background(place, theme);
      const bmp = b && await createImageBitmap(b.blob);
      if (bmp) {
        const k = Math.min(1, 2560 / Math.max(bmp.width, bmp.height));
        pic = Object.assign(doc.createElement('canvas'), { width: Math.max(1, Math.round(bmp.width * k)), height: Math.max(1, Math.round(bmp.height * k)) });
        pic.getContext('2d').drawImage(bmp, 0, 0, pic.width, pic.height);
        bmp.close?.();
      }
    } catch (e) { console.warn('Still: a background could not be drawn', e); }
    if (drawnBackground.get(node) !== key) return; // something newer won
    if (!pic) { gone(); return; }
    // Small, over the canvas, so a see-through picture is judged as it looks.
    const small = Object.assign(doc.createElement('canvas'), { width: 48, height: 48 });
    const c = small.getContext('2d', { willReadFrequently: true });
    c.fillStyle = cssVar('still-canvas', node) || '#000';
    c.fillRect(0, 0, 48, 48);
    c.drawImage(pic, 0, 0, 48, 48);
    const d = c.getImageData(0, 0, 48, 48).data, pixels = [];
    for (let i = 0; i < d.length; i += 4) pixels.push([d[i], d[i + 1], d[i + 2]]);
    const layer = h('<span class="st-background" aria-hidden="true"><span class="st-background-veil"></span></span>');
    layer.prepend(pic);
    layer.lastChild.style.opacity = String(engine.scrim(theme, pixels));
    node.querySelector(':scope > .st-background')?.remove();
    if (getComputedStyle(node).position === 'static') node.style.position = 'relative';
    node.style.setProperty('--st-picture-muted', engine.mutedOnPicture(theme));
    node.classList.add('st-on-picture');
    node.prepend(layer);
  });
}

/* The default cover: el holds the app's own; a pack's lies in its place. */
const coverOf = new WeakMap(); // engine -> { key, src: Promise<{ svg } | { url } | null> }
function coverFor(engine) {
  const r = engine.resolved.images.cover, key = r ? JSON.stringify([engine.edition, r]) : 'null';
  const had = coverOf.get(engine);
  if (had?.key === key) return had;
  const src = !r ? Promise.resolve(null) : engine.image('cover').then(async (i) => {
    if (!i) return null;
    if (i.svg) return { svg: i.svg };
    const bmp = await createImageBitmap(i.blob);
    const k = Math.min(1, 640 / Math.max(bmp.width, bmp.height));
    const c = Object.assign(doc.createElement('canvas'), { width: Math.max(1, Math.round(bmp.width * k)), height: Math.max(1, Math.round(bmp.height * k)) });
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    return { url: c.toDataURL('image/webp', .9) };
  }).catch(() => null);
  const now = { key, src };
  coverOf.set(engine, now);
  return now;
}
function cover(el, { packs } = {}) {
  el.classList.add('st-cover');
  let drawn = 'null';
  return keepPart(el, packs, async (node, engine) => {
    const { key, src } = inTrusted(node) ? { key: 'null', src: null } : coverFor(engine);
    if (key === drawn) return;
    drawn = key;
    const c = await src;
    if (drawn !== key) return;
    node.querySelector(':scope > .st-cover-pack')?.remove();
    if (!c) { delete node.dataset.cover; return; }
    const pic = c.svg ? h(c.svg) : Object.assign(h('<img alt="">'), { decoding: 'async' });
    if (c.url) pic.src = c.url;
    else pic.setAttribute('preserveAspectRatio', 'xMidYMid slice');
    pic.classList.add('st-cover-pack');
    pic.setAttribute('aria-hidden', 'true');
    node.append(pic);
    node.dataset.cover = 'pack';
  });
}

/* The app's mark: el holds the app's own (its size is the mark's), a pack's
   lies in its place, drawn in the text colour around it. The picture lives in
   a shadow root, so it looks as its file says, outlined or filled, whatever
   the app's CSS does to its own SVG. Never put a pack's logo in an <img>:
   currentColor is black there. */
function logo(el, { packs } = {}) {
  el.classList.add('st-logo');
  let drawn = null;
  return keepPart(el, packs, (node, engine) => {
    const svg = (!inTrusted(node) && engine.resolved.images.logo?.svg) || null;
    if (svg === drawn) return;
    drawn = svg;
    node.querySelector(':scope > .st-logo-pack')?.remove();
    if (!svg) { delete node.dataset.logo; return; }
    const box = h('<span class="st-logo-pack" aria-hidden="true"></span>');
    const root = box.attachShadow({ mode: 'open' });
    root.innerHTML = svg;
    const pic = root.querySelector('svg');
    // A shape that names no fill takes the text colour, never SVG's own black.
    for (const [k, v] of [['fill', 'currentColor'], ['stroke', 'none'], ['stroke-width', '1']]) box.style.setProperty(k, v);
    for (const [k, v] of [['display', 'block'], ['width', '100%'], ['height', '100%']]) pic.style.setProperty(k, v);
    node.append(box);
    node.dataset.logo = 'pack';
  });
}

/* The person's own arrangement and gestures, as settings groups for
   settings({ groups }) (the Packs page shows both itself). Their value beats
   every pack's; Put back returns to what the packs and Still give. A group
   whose app offers nothing here hides itself.
   layoutGroup(packs, { waiting: (key) => 'Swipe hides the tabs' }): why an
   option does nothing right now, in one short line, or nothing. Its row is
   then quiet and cannot be pressed. Asked again whenever the packs change;
   the group's refresh() asks at once, for a change only the app knows of.
   gesturesGroup(packs, { fixed: [{ title, note }, 'window'] }): what cannot be
   changed, in plain rows under the ones that can: { title: 'Space', note:
   'Shows a photo, a song or a video' }. 'window' is the kit's own row for the
   keys of the window (still-shell.cjs, still_shell_qt.py): only for an app
   whose window has them. Never on a phone. */
function waitingRow({ title, why }) {
  const row = infoRow({ title, note: why });
  row.classList.add('st-waiting');
  row.setAttribute('role', 'group');
  row.setAttribute('aria-disabled', 'true');
  row.setAttribute('aria-label', `${title}. ${why}`);
  return row;
}
function ownRows(packs, L, { read, set, putBack, waiting, backLine = L.putBackLine }) {
  const box = h('<div class="st-arrange"></div>');
  let rows = new Map(); // key -> { row, shape }
  const back = actionRow({ title: L.putBack, note: backLine, run: () => {
    const undo = putBack();
    haptic('confirm');
    toast(L.isBack, { action: L.undo, onAction: undo });
  } });
  back.querySelector('.st-chevron').replaceWith(h(icon('history', { cls: 'st-chevron' })));
  function draw() {
    const list = read().map((o) => ({ ...o, why: String(waiting?.(o.key) ?? '').trim() }));
    const order = [...rows.keys()].join('\n');
    const had = rows;
    rows = new Map(list.map((o) => {
      const { value, usual, from, changed, ...rest } = o;
      const shape = JSON.stringify(rest), was = had.get(o.key);
      if (was?.shape === shape) {
        if (!o.why) { if (was.row.setValue) was.row.setValue(value); else was.row.setAttribute('aria-checked', String(value)); }
        return [o.key, was];
      }
      const base = { title: o.title, note: o.line, value, onChange: (v) => { const r = set(o.key, v); if (r && !r.ok) toast(r.reason, { error: true }); } };
      const row = drawn(() => (o.why ? waitingRow(o)
        : o.type === 'list' ? listRow({ ...base, members: o.members, max: o.max, lang: packs.lang })
        : o.type === 'number' ? sliderRow({ ...base, min: o.min, max: o.max, defaultValue: usual })
        : o.type === 'choice' ? (o.choices.length > 3 ? pickRow : chipsRow)({ ...base, choices: o.choices })
        : switchRow({ ...base, checked: value })), () => plainRow({ title: o.title, note: L.notDrawn }));
      row.dataset.key = o.key;
      return [o.key, { row, shape }];
    }));
    // Only what is new is put in, so the row in use keeps the focus while another one starts to wait.
    if (order === [...rows.keys()].join('\n')) { for (const [key, { row }] of rows) if (row !== had.get(key).row) had.get(key).row.replaceWith(row); }
    else box.replaceChildren(...[...rows.values()].map((r) => r.row));
    for (const o of list) {
      const copyEl = rows.get(o.key).row.querySelector('.st-settings-copy');
      copyEl.querySelector('.st-own')?.remove();
      if (o.changed) copyEl.append(h(`<small class="st-own">${esc(L.yours(o.value === o.usual ? null : o.choices?.find((c) => c.value === o.usual)?.title))}</small>`));
    }
    if (list.some((o) => o.changed)) box.append(back); else back.remove();
  }
  draw();
  keepPart(box, packs, draw);
  box.refresh = draw;
  return box;
}
function layoutGroup(packs, { title, labels = {}, waiting } = {}) {
  const L = packWordsFor(packs, labels);
  const rows = ownRows(packs, L, {
    waiting, backLine: L.putBackLayout, // a choice counts in every layout that takes it
    read: () => packs.arrangement(), set: (k, v) => packs.setLayoutOption(k, v),
    putBack() {
      const had = packs.arrangement().filter((o) => o.changed).map((o) => [o.key, packs.ownLayoutOption(o.key)]);
      for (const [k] of had) packs.setLayoutOption(k, undefined);
      return () => { for (const [k, v] of had) packs.setLayoutOption(k, v); };
    },
  });
  return { title: title ?? L.layout, rows: [rows], refresh: rows.refresh };
}
function fixedKeys(packs, L, fixed) {
  const box = h('<div class="st-arrange"></div>');
  const rows = fixed.filter(Boolean).map((x) => infoRow(x === 'window' ? { title: L.window, note: L.windowKeys } : x));
  let shown = false;
  keepPart(box, packs, () => {
    const keys = packs.input !== 'phone';
    if (keys !== shown) box.replaceChildren(...((shown = keys) ? rows : []));
  });
  return box;
}
function gesturesGroup(packs, { title, labels = {}, fixed = [] } = {}) {
  const L = packWordsFor(packs, labels);
  const rows = ownRows(packs, L, {
    read: () => packs.gestures().map((g) => ({ ...g, key: g.trigger, type: 'choice' })), set: (k, v) => packs.setUserGesture(k, v),
    putBack() {
      const had = packs.gestures().filter((g) => g.changed);
      for (const g of had) packs.setUserGesture(g.trigger, undefined);
      return () => { for (const g of had) packs.setUserGesture(g.trigger, g.value); };
    },
  });
  return { title: title ?? L.gestures, rows: [rows, ...(fixed.length ? [fixedKeys(packs, L, fixed)] : [])], refresh: rows.refresh };
}

/* gestures(el, { place, rows, actions, icons, when, packs }): the triggers of
   one place (row, cover, mini, bar, tab, video, map, page), each doing what
   the person, a pack or the app chose. actions: { name: (target, info) => {} }
   with the names the app declares (contracts/gestures.json); info:
   { trigger, event, step } (step: +1 or -1 for the wheel). rows: a selector,
   for many targets inside el. Rows swipe with the hint and the 80 px arm;
   anything else leans with the finger and acts past the look's swipe commit
   (a share of its size, or a flick). A trigger with nothing on it is left to
   the page: scrolling, single taps and right clicks stay as they are. */
function gestures(el, { place, rows, actions = {}, icons = {}, when, packs } = {}) {
  const engine = () => packs || pagePacks;
  const act = (g) => {
    const name = engine()?.gesture(`${place}.${g}`), run = name && actions[name];
    return run ? { name, icon: icons[name] ? (icons[name].startsWith('<') ? icons[name] : icon(icons[name], { cls: 'st-ic' })) : '', run: (target, info = {}) => run(target, { trigger: `${place}.${g}`, ...info }) } : null;
  };
  const target = (e) => { const t = rows ? e.target.closest?.(rows) : el; return t && el.contains(t) && (!when || when(t)) ? t : null; };
  const offs = [];
  const on = (type, fn, opt) => { el.addEventListener(type, fn, opt); offs.push(() => el.removeEventListener(type, fn, opt)); };
  const HOLD = 500;
  let hold = 0, held = false, lastTap = null, lastType = 'mouse';

  if (place === 'row') offs.push(rowSwipe(el, { rows: rows || '.st-swipe-row', when, sides: () => ({ right: act('swipeRight'), left: act('swipeLeft') }) }));
  else {
    const sideOf = (g) => (g.lock === 'x' ? (g.dx > 0 ? 'swipeRight' : 'swipeLeft') : g.dy > 0 ? 'swipeDown' : 'swipeUp');
    offs.push(drag(el, {
      pick: target,
      start: (g) => !held && !!act(sideOf(g)),
      move(g) {
        const x = g.lock === 'x', d = x ? g.dx : g.dy, size = (x ? g.el.offsetWidth : g.el.offsetHeight) || 1;
        g.act = act(sideOf(g));
        g.at = g.act ? stretch(d, size) * 2 : 0;
        g.el.style.translate = x ? `${g.at}px 0` : `0 ${g.at}px`;
        // A wide bar arms like a row at most: no thumb crosses a third of a desktop.
        const armed = !!g.act && Math.abs(d) >= Math.min(size * SHAPE.swipeCommitFraction, x ? SHAPE.rowSwipeArm * 1.5 : SHAPE.rowSwipeArm);
        if (armed !== !!g.armed) { g.armed = armed; if (armed) haptic('arm'); }
      },
      end(g) {
        const x = g.lock === 'x', v = x ? g.vx : g.vy, d = x ? g.dx : g.dy;
        const flick = Math.abs(v) > SHAPE.swipeCommitVelocity * 1000 && Math.sign(v) === Math.sign(d);
        if (g.act && !g.cancelled && (g.armed || flick)) { haptic('confirm'); g.act.run(g.el, {}); }
        spring(g.at || 0, 0, 0, STRIP, (p) => { g.el.style.translate = x ? `${p}px 0` : `0 ${p}px`; }, () => { g.el.style.translate = ''; });
      },
    }));
  }
  on('pointerdown', (e) => {
    lastType = e.pointerType;
    held = false;
    clearTimeout(hold);
    const t = target(e);
    if (e.button === 1 && t && act('middleClick')) e.preventDefault(); // no autoscroll
    if (e.pointerType === 'mouse' || !t || !act('longPress')) return;
    const x0 = e.clientX, y0 = e.clientY;
    const done = () => { clearTimeout(hold); removeEventListener('pointermove', far); removeEventListener('pointerup', done); removeEventListener('pointercancel', done); if (held) swallowUntil = performance.now() + 350; };
    const far = (ev) => { if (Math.hypot(ev.clientX - x0, ev.clientY - y0) > 8 && !held) done(); };
    addEventListener('pointermove', far);
    addEventListener('pointerup', done);
    addEventListener('pointercancel', done);
    hold = setTimeout(() => { const a = act('longPress'); if (!a) return; held = true; haptic('arm'); a.run(t, { event: e }); }, HOLD);
  });
  on('contextmenu', (e) => { if (lastType !== 'mouse' && target(e) && act('longPress')) { e.preventDefault(); e.stopPropagation(); } }, true);
  on('pointerup', (e) => {
    if (e.pointerType === 'mouse' || held) return;
    const t = target(e), now = e.timeStamp, a = t && act('doubleTap');
    if (a && lastTap && lastTap.t === t && now - lastTap.at < 300 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 40) { lastTap = null; haptic('confirm'); a.run(t, { event: e }); } else lastTap = a ? { t, at: now, x: e.clientX, y: e.clientY } : null;
  });
  on('dblclick', (e) => { const t = lastType === 'mouse' && target(e), a = t && act('doubleClick'); if (a) { e.preventDefault(); a.run(t, { event: e }); } });
  on('auxclick', (e) => { const t = e.button === 1 && target(e), a = t && act('middleClick'); if (a) { e.preventDefault(); a.run(t, { event: e }); } });
  // The wheel only where it does something: elsewhere the page must scroll without waiting for us.
  let turned = 0, turnedAt = 0;
  const wheel = (e) => {
    const t = target(e), a = t && !e.ctrlKey && act('wheel');
    if (!a) return;
    e.preventDefault();
    if (e.timeStamp - turnedAt > 250) turned = 0;
    turnedAt = e.timeStamp;
    turned += e.deltaMode === 1 ? e.deltaY * 20 : e.deltaMode === 2 ? e.deltaY * 60 : e.deltaY;
    while (Math.abs(turned) >= 50) { const step = turned > 0 ? -1 : 1; turned += step * 50; a.run(t, { event: e, step }); if (Math.abs(turned) > 200) turned = 0; }
  };
  let wheeling = false;
  const follow = () => {
    const want = !!act('wheel');
    if (want !== wheeling) { wheeling = want; el[want ? 'addEventListener' : 'removeEventListener']('wheel', wheel, { passive: false }); }
    if (place !== 'row' && !rows) {
      const x = act('swipeLeft') || act('swipeRight'), y = act('swipeUp') || act('swipeDown');
      el.style.touchAction = x && y ? 'none' : x ? 'pan-y' : y ? 'pan-x' : '';
    }
  };
  const part = keepPart(el, packs, follow);
  offs.push(() => { part.stop(); clearTimeout(hold); el.removeEventListener('wheel', wheel, { passive: false }); el.style.touchAction = ''; });
  return () => { for (const off of offs) off(); };
}
/* keys({ actions, root, when, packs }): the keys (key.space, key.ctrl-k, ...)
   the app offers. Typing stays typing: a plain key is left alone in a field,
   while a menu is open, and on the control that needs it (Space on a button).
   While one of the kit's sheets asks something, no key does anything else. */
function keys({ actions = {}, root = doc, when, packs } = {}) {
  const onKey = (e) => {
    if (e.defaultPrevented || e.isComposing || menuEl || openSheets().length || (when && !when(e))) return;
    const trigger = StillPacks.keyTrigger(e), engine = packs || pagePacks;
    const name = trigger && engine?.gesture(trigger), run = name && actions[name];
    if (!run) return;
    const t = e.target instanceof Element ? e.target : null, plain = !e.ctrlKey && !e.altKey;
    if (plain && t?.closest('input:not([type="checkbox"], [type="radio"], [type="button"]), textarea, select, [contenteditable=""], [contenteditable="true"], [role="slider"], [role="menu"], [role="listbox"]')) return;
    if (plain && e.key === ' ' && t?.closest('button, a[href], summary, [role="button"], [role="switch"], [role="tab"], [role="radio"]')) return;
    if (plain && /^(Arrow|Home|End|Page)/.test(e.key) && t?.closest('[role="radiogroup"], [role="tablist"], [role="separator"], .st-order')) return;
    e.preventDefault();
    run(t, { trigger, event: e });
  };
  root.addEventListener('keydown', onKey);
  return () => root.removeEventListener('keydown', onKey);
}

// A save of the packs folder that did not work (a full disk) says so in every app, once, and goes on trying.
if (doc) StillPacks.onSaveFailed((e) => {
  console.warn('packs: not saved', e);
  toast(/^de/i.test(pagePacks?.lang || doc.documentElement.lang) ? 'Deine Packs konnten nicht gespeichert werden' : 'Could not save your packs', { error: true });
});
function createPacksUI(opts = {}) {
  const packs = StillPacks.createPacks(opts);
  const sync = () => useLook(packs.script());
  // An engine that only reads (autoApply: false) never touches the page's icons and sounds.
  const own = opts.autoApply !== false && !!doc;
  const icons = () => setIcons(Object.fromEntries(Object.entries(packs.resolved.images).filter(([k, v]) => k.startsWith('icons/') && v.svg).map(([k, v]) => [k.slice(6), v.svg])));
  sync();
  if (own) { pagePacks = packs; icons(); loadSounds(packs); redrawParts(packs); }
  packs.on((d) => {
    if (d.changed.includes('look')) sync();
    if (own && pagePacks === packs) {
      if (d.changed.includes('images')) icons();
      if (d.changed.includes('sounds')) loadSounds(packs);
    }
    redrawParts(packs);
  });
  return packs;
}
function packsRow(packs, { onOpen, labels = {} } = {}) {
  const L = packWordsFor(packs, labels);
  // What it is for, and the packs in use once there is one besides Still.
  const line = () => { const used = packs.describe(); return used === StillPacks.text(StillPacks.STILL_PACK.name, packs.lang) ? L.rowLine : L.rowInUse(used); };
  const row = actionRow({ title: L.row, note: line(), run: () => onOpen?.(row) });
  listenFor(packs, row, (d) => { if (d.kind !== 'theme') row.querySelector('small').textContent = line(); });
  return row;
}
/** 'Replaces "Section tabs" in Still Music', or 'Adds ... to Still' where the app has nothing of its own, with the app's name for it. */
function slotLine(L, m, packs) {
  const [app, ...rest] = m.slot.split('.');
  const thing = L.slot[rest.join('.')] || packs.words.slotQuote(m.title), title = StillPacks.appTitle(app);
  return m.adds ? L.adds(thing, title) : L.replaces(L.slotIn(thing, title));
}
/* moduleReview(packs, id, { labels, host }): the review sheet before a pack's
   modules run on this device (PACK-FORMAT.md, Packs with modules): who made
   it, what it replaces, what it may reach, its fingerprint. On an update
   only what is new is marked. Turn on approves it for this fingerprint. When
   the pack changed while the question was open, nobody saw what is here now:
   nothing is approved and the question comes again with the new code (again),
   its Turn on resting for a second, so a double click never answers it.
   added: right after adding it, where Cancel only leaves the code off and
   the page says the rest (no toast here); market: it came from there. */
/** "Strip: modules on", and where to find it when that is not here. */
function modulesOnLine(L, packs, info) {
  const where = info.modules.map((m) => m.shows).find(Boolean);
  return `${L.modulesOn(info.name)}${where ? `. ${packs.words.shows(where)}` : ''}`;
}
// A pack's own words in the review sheet: one line, plain letters (nothing that turns the
// reading direction or hides), and never so long that what follows is pushed out of sight.
const plainLine = (v, max) => {
  const t = String(v ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u115f\u1160\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufeff\uffa0]+/g, ' ').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
};
// The author's own sentence stands in quotation marks there, so it never reads as Still's word; marks inside it become single ones.
const quoted = (v, max) => plainLine(v, max).replace(/["\u201c\u201d\u201e\u201f\u00ab\u00bb\uff02\u2033\u275d\u275e\u301d-\u301f]/g, "'");
const AGAIN_MS = 1000;
// What a yes to a pack's code stands for, short, with a word for what it is good for.
const codeNumber = (L, print) => `<span class="st-fingerprint" title="${esc(L.printWhat)}"><small>${esc(L.print)}</small> <span data-print>${esc(StillPacks.shortPrint(print))}</span></span>`;
function moduleReview(packs, id, { labels = {}, host, onDone, added = false, market = false, again = false } = {}) {
  const L = packWordsFor(packs, labels);
  const its = packs.review(id);
  if (!its) return null;
  const info = { ...its, name: plainLine(its.name, 40), author: plainLine(its.author, 40), description: quoted(its.description, 140) };
  let chose = false;
  return reviewSheet({
    host: host || doc.body, label: info.name, trusted: true, onClose: () => { if (!chose) onDone?.(false); },
    build(b, foot, close) {
      const fresh = (line, isNew) => [isNew && !info.new.first ? L.isNew(line) : line, isNew && !info.new.first];
      // Per module: what it replaces, then what that part shows it, in the app's own words (contracts/slots.json, sees).
      const lines = info.modules.flatMap((m) => [
        [icon('file', { cls: 'st-ic' }), ...fresh(slotLine(L, m, packs), info.new.slots.includes(m.slot))],
        ...(m.shows ? [[icon('devices', { cls: 'st-ic' }), packs.words.shows(m.shows), false]] : []),
        ...(m.sees ? [[icon('eye', { cls: 'st-ic' }), m.sees, info.new.slots.includes(m.slot) && !info.new.first]] : []),
      ]);
      lines.push(info.hosts.length ? [icon('globe', { cls: 'st-ic' }), ...fresh(L.reaches(info.hosts.join(', ')), info.new.hosts.length > 0)] : [icon('globe', { cls: 'st-ic' }), L.reachesNothing, false]);
      if (info.modules.some((m) => m.wasm)) lines.push([icon('alert', { cls: 'st-ic' }), L.wasm, true]);
      b.innerHTML = `<h2>${esc(info.name)}</h2><p class="st-review-by">${esc(L.by(info.author, info.version))}</p>${info.description ? `<p class="st-review-what">${esc(L.quote(info.description))}</p>` : ''}${again ? `<p class="st-review-note st-new" role="alert">${esc(L.changedMeanwhile)}</p>` : ''}
        <p class="st-review-label">${esc(L.code)}</p><ul class="st-perms">${lines.map(([ic, t, mark]) => `<li${mark ? ' class="st-new"' : ''}>${ic}<span>${esc(t)}</span></li>`).join('')}</ul>
        <p class="st-review-note">${esc(L.sealed(info.hosts.length > 0))}</p><p class="st-review-note">${esc(added ? `${L.perDevice} ${L.codeStaysOff}` : L.perDevice)}</p>${market ? `<p class="st-review-note">${esc(L.from)}</p>` : ''}`;
      foot.innerHTML = `${codeNumber(L, info.fingerprint)}<button class="st-pill" type="button" data-act="cancel">${esc(L.cancel)}</button><button class="st-pill st-primary" type="button" data-act="on">${esc(L.turnOn)}</button>`;
      const yes = foot.querySelector('[data-act="on"]');
      if (again) { yes.disabled = true; setTimeout(() => { yes.disabled = false; }, AGAIN_MS); }
      foot.addEventListener('click', (ev) => {
        const act = ev.target.closest('[data-act]')?.dataset.act;
        if (!act) return;
        chose = true;
        close();
        const ok = act === 'on' && packs.approve(id, its.fingerprint);
        if (act === 'on' && !ok && (packs.review(id)?.fingerprint ?? its.fingerprint) !== its.fingerprint) {
          moduleReview(packs, id, { labels, host, onDone, added, market, again: true });
          return;
        }
        if (ok) haptic('confirm');
        if (ok && !added) toast(modulesOnLine(L, packs, info), { bold: info.name });
        onDone?.(!!ok);
      });
    },
  });
}
const REMOVED_HERE = new WeakMap(); // engine -> the packs removed on this page
/* ----- the looks Still brings along (ui/packs/themes)
   They lie beside the kit as scripts, so they come without any network and under any
   page's rules (a page's CSP rarely lets it fetch): the list when a Packs page opens,
   a pack when somebody puts it on. from: the folder, for an app that keeps it elsewhere. */
const { THEME_ID } = StillPacks;
const kitScript = (name, from) => new Promise((done) => {
  const s = doc.createElement('script');
  s.onload = s.onerror = (e) => { s.remove(); done(e.type === 'load'); };
  s.src = new URL(name, from ? new URL(String(from).replace(/\/?$/, '/'), doc.baseURI) : new URL('packs/themes/', KIT_BASE || doc.baseURI)).href;
  doc.head.append(s);
});
let themeList = null;
/** Promise of the list, [] where an app's copy of the kit has none. */
const stillLooks = (from) => (themeList ||= (async () => (globalThis.StillThemes?.list || (await kitScript('index.js', from) && globalThis.StillThemes?.list) || []))().catch(() => []));
/** The pack's zip, or null. Kept nowhere: it is in the packs folder from now on. */
async function lookBytes(t, from) {
  const all = globalThis.StillThemes?.files;
  if (!all || (!all[t.id] && !await kitScript(`${t.file}.js`, from)) || !all[t.id]) return null;
  const zipped = Uint8Array.from(atob(all[t.id]), (c) => c.charCodeAt(0));
  delete all[t.id];
  return new Uint8Array(await new Response(new Blob([zipped]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
}
/* The group on the Packs page: one tile per look, drawn from the pack's own colours for the
   theme on screen, its name in its own font. One at a time, like the theme picker above it:
   a press puts it on in the place of the one before, Still takes it off again (wearTheme in
   still-packs.js). has(id): it is a tile here, so it needs no card while it is off. */
function looksGroup(packs, L, { from, onWorn, onNone } = {}) {
  const el = h(`<section class="st-settings-group st-looks" hidden><h3>${esc(L.ownLooks)}</h3><p class="st-settings-note">${esc(L.ownLooksLine)}</p><div class="st-look-tiles" role="radiogroup" aria-label="${esc(L.ownLooks)}"></div></section>`);
  const tiles = el.querySelector('.st-look-tiles');
  const looks = [{ id: '', name: 'Still', line: L.still, vars: null }];
  let wanted, turn = 0, ready = false;
  const on = () => packs.list().find((p) => p.on && p.id.startsWith(THEME_ID))?.id || '';
  const chosen = () => wanted ?? on();
  const context = () => el.closest('[data-still-theme]')?.dataset.stillTheme || doc.documentElement.dataset.stillTheme || 'oled';
  const newer = (look) => StillPacks.compareVersions(look.pack.version, packs.row(look.id)?.version) > 0;
  function read(t) {
    const still = StillPacks.validatePack(StillPacks.STILL_PACK, new Map(), { builtin: true }).pack;
    const stack = [{ pack: still, on: true }];
    if (t) stack.unshift({ pack: StillPacks.validatePack(t.pack, new Map(), { app: packs.app }).pack, on: true });
    return StillPacks.lookVars(StillPacks.resolveStack(stack, { app: packs.app, form: packs.form }).look);
  }
  function tile(look) {
    const w = look.word;
    // The part under the line hangs below it, so every name stands on the same line.
    const word = w ? `<svg viewBox="${w.box.join(' ')}" style="height:${(w.box[3] / w.em).toFixed(4)}em;margin-bottom:${(-(w.box[1] + w.box[3]) / w.em).toFixed(4)}em"><path d="${esc(w.d)}"/></svg>` : esc(look.name);
    const b = h(`<button class="st-look" type="button" role="radio" aria-label="${esc(look.name)}" title="${esc(look.line)}" data-look="${esc(look.id)}"><span class="st-look-window" aria-hidden="true"><span class="st-look-word">${word}</span><span class="st-look-row"><i></i><span><b></b><b></b></span></span></span></button>`);
    b.addEventListener('click', () => { if (look.id === chosen()) return; haptic('tick'); wear(look); });
    return b;
  }
  function paint() {
    // One that is on but no tile here (it came with a newer app): none is marked, and the keys start at the first.
    const now = chosen(), cx = context(), start = looks.some((x) => x.id === now) ? now : '';
    for (const b of tiles.children) {
      const look = looks.find((x) => x.id === b.dataset.look);
      b.setAttribute('aria-checked', String(b.dataset.look === now));
      b.tabIndex = b.dataset.look === start ? 0 : -1;
      if (look.cx === cx || !look.vars) continue;
      look.cx = cx;
      const win = b.firstElementChild;
      for (const [k, v] of Object.entries({ ...look.vars.root, ...look.vars[cx] })) win.style.setProperty(k, v);
    }
  }
  /** Reads one and adds it, unless when() says by then that nobody wants it any more. */
  async function put(look, when) {
    try {
      const bytes = await lookBytes(look, from);
      return bytes ? await packs.add(bytes, { source: 'still', when }) : { ok: false };
    } catch (e) { console.error(e); return { ok: false }; }
  }
  async function wear(look) {
    const mine = ++turn;
    wanted = look.id;
    paint();
    if (look.id && newer(look)) { // not here yet, or in an older version
      const r = await put(look, () => mine === turn);
      if (mine !== turn) return; // another one was pressed while this one came: that one stays
      if (!r.ok) {
        wanted = undefined;
        paint();
        toast([L.noLook(look.name), r.reason].filter(Boolean).join('. '), { bold: look.name, error: true });
        return;
      }
    }
    wanted = undefined;
    packs.wearTheme(look.id);
    paint();
    onWorn?.();
  }
  tiles.addEventListener('keydown', (e) => {
    const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!d) return;
    e.preventDefault();
    const i = ([...tiles.children].indexOf(e.target.closest('.st-look')) + d + looks.length) % looks.length;
    if (looks[i].id !== chosen()) { haptic('tick'); wear(looks[i]); }
    tiles.children[i].focus();
  });
  stillLooks(from).then((list) => {
    for (const t of list) { try { looks.push({ ...t, name: t.pack.name, line: StillPacks.text(t.pack.description, packs.lang), vars: read(t) }); } catch (e) { console.error(e); } }
    if (looks.length === 1) { onNone?.(); return; }
    ready = true;
    looks[0].vars = read(null);
    tiles.append(...looks.map(tile));
    el.hidden = false;
    paint();
    // One that is off and no tile here: it was held back until now, and gets its card.
    if ([...packs.list(), ...packs.available()].some((p) => p.id.startsWith(THEME_ID) && !p.on && !has(p.id))) onWorn?.();
    // A newer version came with the app: whoever wears it gets it, in its place and with their own choices.
    // Not when it was taken off, or taken away, while the newer one was read.
    const worn = looks.find((x) => x.id && x.id === on()), was = turn;
    if (worn && newer(worn)) put(worn, () => turn === was && on() === worn.id && newer(worn));
  });
  const has = (id) => id.startsWith(THEME_ID) && (!ready || looks.some((x) => x.id === id));
  return Object.assign(el, { paint, has });
}

function packsPage(packs, { labels = {}, onClose, onShare, closeLabel, sheetHost, index, fetch: fetchFn, market, marketStore, follow: showFollow = true, arrange: arrangeToo = true, waiting, fixed, sync = null, looks: looksFrom } = {}) {
  const L = packWordsFor(packs, labels);
  const page = settings({ title: L.title, note: L.note, closeLabel: closeLabel || L.close, onClose, groups: [] });
  page.classList.add('st-packs');
  const body = page.querySelector('.st-settings-body');
  const live = h('<div class="st-packs-live" role="status" aria-live="polite"></div>');
  page.append(live);
  const host = () => sheetHost?.() || hostFor(page);
  const file = h('<input type="file" accept=".stillpack,.zip,.json,application/zip" multiple hidden>');
  page.append(file);
  const rowsOf = new Map(); // pack id -> { group, head, options: Map(key -> row), parts, notes }
  let openNotes = new Set(), openAuthors = new Set();
  // Browse packs (PACK-FORMAT.md, Marketplace; still-packs.js createMarket).
  // There only while the marketplace is open (MARKET.open), and it asks only when pressed.
  // index: the index.json address (false leaves Browse out); fetch and
  // marketStore stand in for the network and the kept list (tests, gallery).
  const shop = market ?? (index === false ? null : StillPacks.createMarket({
    index: index || StillPacks.MARKET.index, fetch: fetchFn, lang: packs.lang,
    store: marketStore || StillPacks.localStore('still-packs-market'),
  }));
  let browsing = false, listing = null;
  let lost = []; // [{ id, name }]: see askSync
  const updates = new Map(); // pack id -> { to, entry }: newer in the marketplace
  const busy = new Set(); // entry ids being downloaded
  const pictures = new Map(); // entry id -> object URL of its preview

  // After any add: the refusal, or what still needs an answer (the options it
  // cannot do without, then whether its code may run), then the toast with Undo.
  // One pack at a time: the next one waits for this one's answers.
  function added(r, { market = false } = {}) {
    if (!r.ok) { toast(L.notAdded(r.reason), { error: true }); return Promise.resolve(); }
    haptic('confirm');
    return new Promise((done) => {
      const say = (on, code = '') => {
        const version = packs.row(r.id)?.version || '';
        const line = r.updated ? (r.same ? L.same : L.updated)(r.name, version) : !on ? L.addedOff(r.name) : code !== L.codeOff ? L.added(r.name, r.summary) : r.summaryNoCode ? L.added(r.name, r.summaryNoCode) : L.addedOnly(r.name);
        toast(`${line}${code && `. ${code}`}`, { bold: r.name, action: r.updated ? undefined : L.undo, onAction: r.undo });
        done();
      };
      const code = (on) => askCode(r.id, on && !r.same, { market }, (yes, info) => say(on, yes == null ? '' : yes ? (info.modules.some((m) => m.shows) ? packs.words.shows(info.modules.find((m) => m.shows).shows) : '') : L.codeOff));
      if (r.required.length) requiredSheet(r.id, code);
      else code(packs.row(r.id)?.on === true);
    });
  }
  // Whether a pack's code may run here, asked once, when it has a place in this app: then(true | false | null when there is nothing to ask).
  function askCode(id, on, { market } = {}, then) {
    if (!on || !packs.asks(id)) { then(null); return; }
    const info = packs.review(id);
    moduleReview(packs, id, { labels, host: host(), added: true, market, onDone: (ok) => then(ok, packs.review(id) || info) });
  }
  async function addFiles(list) {
    for (const f of list) await added(await packs.add(f));
  }

  // The looks Still brings along; looks: false leaves them out, an address says where they are.
  // While they are here, one that is off is a tile and nothing more: no second card for it below.
  let looks = looksFrom === false ? null : looksGroup(packs, L, { from: looksFrom, onWorn: () => page.isConnected && render(), onNone: () => {
    // None here: the empty group goes, and nothing else moves unless a card waited for its tile.
    const hid = packs.list().some(isTile);
    looks?.remove();
    looks = null;
    if (hid) render();
  } });
  const isTile = (p) => !!looks && !p.on && p.id.startsWith(THEME_ID);

  /* ----- the marketplace */
  const installed = () => [...packs.list(), ...packs.available()].filter((x) => !x.builtin && x.version).map((x) => ({ id: x.id, version: x.version }));
  const versionOf = (id) => installed().find((x) => x.id === id)?.version || null;
  // Newer versions of what is installed, from the list as last read: this
  // look asks nothing of the internet.
  async function lookForUpdates() {
    if (!shop) return;
    const found = await shop.updates(installed(), { ask: false }).catch(() => []);
    updates.clear();
    for (const u of found) updates.set(u.id, u);
    if (page.isConnected && found.length) render();
  }
  async function openBrowse(on) {
    browsing = on;
    if (!on) { render(); return; }
    listing = shop.cached() ? { ...shop.cached(), loading: true } : { loading: true, packs: [] };
    render();
    const got = await shop.browse();
    listing = got;
    for (const u of StillPacks.marketUpdates(got.packs || [], installed())) updates.set(u.id, u);
    if (page.isConnected) render();
  }
  // Download, check against the index, then the normal add, which asks about code.
  async function fromMarket(e) {
    if (busy.has(e.id)) return;
    busy.add(e.id);
    paintMarket();
    const done = () => { busy.delete(e.id); paintMarket(); };
    const d = await shop.download(e);
    if (!d.ok) { done(); toast(L.notAdded(d.reason), { error: true }); return; }
    const r = await packs.add(d.bytes, { source: 'market' });
    if (r.ok) updates.delete(r.id);
    busy.delete(e.id);
    render();
    added(r, { market: true });
  }
  function marketSection() {
    const sec = h(`<section class="st-settings-group st-market" aria-label="${esc(L.browse)}"><div class="st-settings-rows st-market-list" aria-busy="${!!listing?.loading}"></div></section>`);
    const list = sec.firstChild;
    const line = listing?.loading && !listing.packs?.length ? L.looking : listing?.line || (listing && !listing.loading && !listing.packs?.length ? L.empty : null);
    if (line) list.append(h(`<div class="st-settings-row st-info st-market-line" role="status"><small>${esc(line)}</small></div>`));
    // Packs for this app first, the rest after, each in the index's order.
    const entries = [...(listing?.packs || [])].sort((a, b) => b.apps.includes(packs.app) - a.apps.includes(packs.app));
    for (const e of entries) list.append(marketCard(e));
    return sec;
  }
  function marketCard(e) {
    const have = versionOf(e.id);
    const newer = have && StillPacks.compareVersions(e.version, have) > 0;
    const every = StillPacks.MARKET.apps.every((a) => e.apps.includes(a));
    const apps = every ? L.everyApp : L.worksIn(e.apps.map(StillPacks.appTitle).join(', ').replace(/, ([^,]*)$/, ` ${packs.words.and} $1`));
    const desc = StillPacks.text(e.description, packs.lang);
    const row = h(`<div class="st-settings-row st-info st-market-card" data-id="${esc(e.id)}">
      <span class="st-market-preview" aria-hidden="true"><span>${esc(e.name.charAt(0))}</span></span>
      <span class="st-settings-copy"><strong>${esc(e.name)} <small>${esc(e.version)}</small></strong>${desc ? `<small>${esc(desc)}</small>` : ''}<small>${esc(`${L.madeBy(e.author)} · ${L.size(e.size)}`)}</small><small>${esc(apps)}</small>${e.modules ? `<small class="st-market-code st-trusted">${icon('alert', { cls: 'st-ic' })}${esc(L.hasCode)}</small>` : ''}</span>
      <button class="st-pill st-sm" type="button"></button>
    </div>`);
    const pic = pictures.get(e.id);
    if (pic) row.querySelector('.st-market-preview').replaceChildren(h(`<img alt="" src="${esc(pic)}">`));
    else if (e.previews.length) shop.preview(e).then((r) => {
      if (!r.ok) return;
      if (!pictures.has(e.id)) pictures.set(e.id, URL.createObjectURL(new Blob([r.bytes], { type: r.type })));
      for (const box of body.querySelectorAll(`.st-market-card[data-id="${CSS.escape(e.id)}"] .st-market-preview`)) box.replaceChildren(h(`<img alt="" src="${esc(pictures.get(e.id))}">`));
    });
    const btn = row.querySelector('button');
    btn.addEventListener('click', () => fromMarket(e));
    paintCard(row, e, have, newer);
    return row;
  }
  function paintCard(row, e, have = versionOf(e.id), newer = have && StillPacks.compareVersions(e.version, have) > 0) {
    const btn = row.querySelector('button');
    const working = busy.has(e.id);
    btn.textContent = working ? L.getting : newer ? L.update : have ? L.got : L.get;
    btn.classList.toggle('st-primary', !have || newer);
    btn.disabled = working || (have && !newer);
    btn.setAttribute('aria-busy', String(working));
    btn.setAttribute('aria-label', `${btn.textContent}, ${e.name}`);
  }
  function paintMarket() {
    for (const row of body.querySelectorAll('.st-market-card')) {
      const e = listing?.packs?.find((x) => x.id === row.dataset.id);
      if (e) paintCard(row, e);
    }
    for (const b of body.querySelectorAll('[data-act="update"]')) {
      const working = busy.has(b.closest('.st-pack')?.dataset.id);
      b.disabled = working;
      b.setAttribute('aria-busy', String(working));
    }
  }
  file.addEventListener('change', () => { addFiles([...file.files]); file.value = ''; });
  // The whole page takes a dropped pack; the add row shows it will be taken.
  let depth = 0;
  const dropRow = () => page.querySelector('.st-drop');
  page.addEventListener('dragenter', (e) => { if (!e.dataTransfer?.types.includes('Files')) return; e.preventDefault(); depth++; dropRow()?.classList.add('st-drop-on'); });
  page.addEventListener('dragover', (e) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); });
  page.addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; dropRow()?.classList.remove('st-drop-on'); } });
  page.addEventListener('drop', (e) => {
    if (!e.dataTransfer?.files.length) return;
    e.preventDefault();
    depth = 0;
    dropRow()?.classList.remove('st-drop-on');
    addFiles([...e.dataTransfer.files]);
  });

  // On at once; taken into this list just now, its code asks, as after adding it.
  function turnOn(id) {
    const fresh = packs.row(id)?.available;
    packs.setOn(id, true);
    if (fresh) askCode(id, true, {}, () => {});
  }

  // Before a pack with required options first applies: those options, set to
  // their defaults. Continue turns it on; closing it any other way (Cancel,
  // Escape, a tap outside) leaves the pack in the list, off.
  function requiredSheet(id, then) {
    const p = packs.row(id);
    let go = false;
    reviewSheet({
      host: host(), label: p.name, onClose: () => { if (go) turnOn(id); then?.(go); },
      build(b, foot, close) {
        b.innerHTML = `<h2>${esc(p.name)}</h2><p class="st-review-by">${esc(L.by(p.author, p.version))}</p>${p.description ? `<p class="st-review-what">${esc(p.description)}</p>` : ''}<p class="st-review-label">${esc(L.required)}</p>`;
        const rows = h('<div class="st-settings-rows" style="margin-top:10px"></div>');
        for (const o of p.options.filter((x) => x.required)) rows.append(optionRow(id, o));
        b.append(rows);
        foot.innerHTML = `<button class="st-pill" type="button" data-act="cancel">${esc(L.cancel)}</button><button class="st-pill st-primary" type="button" data-act="on">${esc(L.continue)}</button>`;
        foot.addEventListener('click', (ev) => {
          const act = ev.target.closest('[data-act]')?.dataset.act;
          if (act) { go = act === 'on'; close(); }
        });
      },
    });
  }

  function optionRow(id, o) {
    const set = (v) => { const r = packs.setOption(id, o.key, v); if (!r.ok) toast(r.reason, { error: true }); };
    const note = o.note || o.line;
    const row = drawn(() => optionControl(o, note, set), () => { const r = plainRow({ title: o.title, note: L.notDrawn }); delete r.setNote; return r; });
    row.dataset.option = o.key;
    return row;
  }
  function optionControl(o, note, set) {
    let row;
    if (o.type === 'color') row = colorRow({ title: o.title, note, value: o.value, defaultValue: o.default, onChange: set, sheetHost: host, labels: L.color });
    else if (o.type === 'number') row = sliderRow({ title: o.title, note, min: o.min, max: o.max, step: o.step, value: o.value, defaultValue: o.default, unit: o.unit, onChange: set });
    else if (o.type === 'list') row = listRow({ title: o.title, note, members: o.members, value: o.value, lang: packs.lang, onChange: set });
    else if (o.type === 'choice') row = (o.choices.length > 5 ? pickRow : chipsRow)({ title: o.title, note, choices: o.choices, value: o.value, onChange: set });
    else row = switchRow({ title: o.title, note, checked: o.value, onChange: set });
    return row;
  }

  // A pack's switch row: its name and version, its line, on or off here.
  function headRow(p) {
    const back = () => row.setAttribute('aria-checked', 'false');
    const row = switchRow({ title: p.name, note: p.description, checked: p.on, onChange: (on) => {
      if (on && !packs.row(p.id).asked) { back(); requiredSheet(p.id); } else if (!on) packs.setOn(p.id, false); else turnOn(p.id);
    } });
    row.querySelector('strong').insertAdjacentHTML('beforeend', ` <small>${esc(p.version)}</small>`);
    return row;
  }
  // After a Remove the cards close up, so other controls slide under the
  // pointer: they wait until it has moved (or a moment, for a finger).
  let removedToast = null;
  // What was removed here has its Undo in the toast; a row only for what went another way.
  const byHand = REMOVED_HERE.get(packs) || REMOVED_HERE.set(packs, new Map()).get(packs); // id -> when
  let removing = null;
  function settle(e) {
    const at = { x: e.clientX, y: e.clientY };
    const go = (ev) => {
      if (ev?.type === 'pointermove' && ev.pointerType === 'mouse' && Math.hypot(ev.clientX - at.x, ev.clientY - at.y) < 12) return;
      body.classList.remove('st-settling');
      for (const t of ['pointermove', 'wheel']) page.removeEventListener(t, go);
    };
    body.classList.add('st-settling');
    for (const t of ['pointermove', 'wheel']) page.addEventListener(t, go, { passive: true });
    if (e.pointerType !== 'mouse') setTimeout(go, 700);
  }
  function remove(p, e) {
    const byKey = e.detail === 0;
    if (!byKey) settle(e);
    const next = [...body.querySelectorAll('.st-pack')].find((g, i, all) => all[i - 1]?.dataset.id === p.id)?.dataset.id;
    removing = p.id;
    const { undo } = packs.remove(p.id);
    removing = null;
    const at = packs.removed().find((r) => r.id === p.id)?.at;
    byHand.set(p.id, at);
    haptic('confirm');
    removedToast = { id: p.id, ...toast(L.removed(p.name), { bold: p.name, action: L.undo, onAction: undo, onClose: (acted) => {
      // The toast is over (its time, or the next pack removed): the row with Undo takes over, for as long as the pack is kept.
      if (byHand.get(p.id) !== at) return;
      byHand.delete(p.id);
      if (!acted && !removing && page.isConnected) removedRows();
    } }) };
    if (byKey) rowsOf.get(next)?.head?.focus({ preventScroll: true });
  }

  // A pack whose card cannot be drawn can still be switched off and removed.
  function bareGroup(p) {
    const g = doc.createElement('div'), head = plainRow({ title: p.name, note: L.notDrawn, tag: 'button', cls: 'st-pack-head' });
    g.className = 'st-pack st-settings-rows';
    g.dataset.id = p.id;
    Object.assign(head, { type: 'button' }).setAttribute('role', 'switch');
    const sw = Object.assign(doc.createElement('span'), { className: 'st-switch' });
    sw.setAttribute('aria-hidden', 'true');
    sw.append(Object.assign(doc.createElement('span'), { className: 'st-switch-knob' }));
    head.append(sw);
    head.addEventListener('click', () => { if (packs.row(p.id)?.on) packs.setOn(p.id, false); else turnOn(p.id); });
    g.append(head);
    if (p.canRemove) {
      const acts = Object.assign(doc.createElement('div'), { className: 'st-plugin-actions' }), b = Object.assign(doc.createElement('button'), { className: 'st-pill st-sm st-danger', type: 'button', textContent: L.remove });
      b.dataset.act = 'remove';
      b.addEventListener('click', (e) => remove(p, e));
      acts.append(b);
      g.append(acts);
    }
    rowsOf.set(p.id, { group: g, head, bare: true });
    return g;
  }
  const card = (p) => drawn(() => group(p), () => bareGroup(p));
  function group(p) {
    const g = h(`<div class="st-pack st-settings-rows" role="group" aria-label="${esc(p.name)}" data-id="${esc(p.id)}"${p.canMove ? ' data-movable=""' : ''}></div>`);
    if (p.id === StillPacks.STILL_ID) {
      g.classList.add('st-pack-still');
      g.append(infoRow({ title: p.name, note: p.description }));
      return g;
    }
    const head = headRow(p);
    head.classList.add('st-pack-head');
    head.querySelector('.st-switch').before(h('<span class="st-pack-swatches" aria-hidden="true"></span>'));
    g.append(head);
    const bodyEl = h('<div class="st-pack-body"></div>');
    const rows = new Map();
    const shown = p.options.filter((o) => !o.more), more = p.options.filter((o) => o.more);
    for (const o of shown) { const r = optionRow(p.id, o); rows.set(o.key, r); bodyEl.append(r); }
    if (more.length) {
      const fold = h(`<button class="st-settings-row st-fold" type="button" aria-expanded="false"><span>${esc(L.more)}</span>${ICON.down}</button>`);
      const box = h('<div class="st-pack-more" hidden></div>');
      for (const o of more) { const r = optionRow(p.id, o); rows.set(o.key, r); box.append(r); }
      fold.addEventListener('click', () => { box.hidden = !box.hidden; fold.setAttribute('aria-expanded', String(!box.hidden)); });
      bodyEl.append(fold, box);
    }
    // Parts only when there is a choice: one part off is the pack off.
    // Modules always show theirs: they start off and ask first.
    let parts = null;
    if (p.parts.length > 1 || p.parts.some((x) => x.part === 'modules')) {
      parts = chipsLike(p);
      bodyEl.append(parts);
    }
    const notes = h('<div class="st-pack-notes st-trusted" hidden></div>');
    bodyEl.append(notes);
    g.append(bodyEl);
    if (p.canRemove) {
      const up = updates.get(p.id);
      const acts = h(`<div class="st-plugin-actions">${p.parts.some((x) => x.part === 'modules') ? codeNumber(L, p.code) : ''}${up ? `<button class="st-pill st-sm st-primary" type="button" data-act="update">${esc(L.updateTo(up.to))}</button>` : ''}<button class="st-pill st-sm" type="button" data-act="share">${esc(L.share)}</button><button class="st-pill st-sm st-danger" type="button" data-act="remove">${esc(L.remove)}</button></div>`);
      if (!acts.querySelector('.st-fingerprint')) acts.prepend(h('<span class="st-fingerprint" aria-hidden="true"></span>'));
      acts.addEventListener('click', (e) => {
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (act === 'update' && up) fromMarket(up.entry);
        if (act === 'remove') remove(p, e);
        if (act === 'share') {
          const zip = packs.exportPack(p.id);
          const name = `${p.id}-${p.version}.stillpack`;
          const blob = new Blob([zip], { type: 'application/zip' });
          if (onShare) onShare(blob, name);
          else { const a = Object.assign(doc.createElement('a'), { download: name }); a.href = URL.createObjectURL(blob); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); }
        }
      });
      g.append(acts);
    }
    rowsOf.set(p.id, { group: g, head, rows, parts, notes });
    return g;
  }
  function chipsLike(p) {
    const row = h(`<div class="st-settings-row st-choice">${copy(L.parts)}<div class="st-chips" role="group" aria-label="${esc(L.parts)}"></div></div>`);
    const box = row.querySelector('.st-chips');
    for (const part of p.parts) {
      const b = h(`<button class="st-chip" type="button" aria-pressed="${part.on}" data-part="${part.part}">${esc(L.part[part.part] || part.title)}</button>`);
      b.addEventListener('click', () => {
        const on = b.getAttribute('aria-pressed') !== 'true';
        b.setAttribute('aria-pressed', String(on));
        haptic('tick');
        // Modules ask first, on this device, for this fingerprint.
        if (packs.setPart(p.id, part.part, on)?.review) { b.setAttribute('aria-pressed', 'false'); moduleReview(packs, p.id, { labels, host: host() }); }
      });
      box.append(b);
    }
    return row;
  }

  function render() {
    const focusId = doc.activeElement?.closest?.('.st-pack')?.dataset.id;
    // Keep focus on Browse or on a card's button across a redraw.
    const offer = doc.activeElement?.closest?.('.st-market-card')?.dataset.id;
    const focusMarket = offer ? `.st-market-card[data-id="${CSS.escape(offer)}"] button` : doc.activeElement?.closest?.('.st-market-browse') ? '.st-market-browse' : null;
    const focusOwn = ownGroups.some((g) => g.contains(doc.activeElement)) ? doc.activeElement : null; // the same rows, put in again
    rowsOf.clear();
    for (const x of [...body.children]) if (x !== looks) x.remove(); // the tiles stay where they are: the ring goes on moving, the focus stays in them
    const tiled = (p) => isTile(p) && looks.has(p.id); // one from a newer app has no tile here, and keeps its card
    const list = packs.list().filter((p) => !tiled(p));
    const used = list.filter((p) => p.usedHere || p.id === StillPacks.STILL_ID);
    const unused = list.filter((p) => !p.usedHere && p.id !== StillPacks.STILL_ID);
    // follow: false leaves the switch out (Still Manager edits the shared list itself).
    const follow = showFollow ? h('<section class="st-settings-group"><div class="st-settings-rows"></div></section>') : null;
    follow?.firstChild.append(switchRow({ title: L.follow, note: packs.follow ? L.followLine : L.ownLine, checked: packs.follow, onChange: (on) => { packs.follow = on; } }));
    // Which one wins is a question only once there are two to choose from; Still is always under them.
    const several = used.filter((p) => p.id !== StillPacks.STILL_ID).length > 1;
    const note = page.querySelector('.st-settings-head p');
    if (note) note.textContent = labels.note || (several ? L.note : L.noteFirst);
    const main = h(`<section class="st-settings-group">${several ? `<h3>${esc(L.list)}</h3>` : ''}<div class="st-pack-list"></div></section>`);
    const listEl = main.querySelector('.st-pack-list');
    for (const p of used) listEl.append(card(p));
    reorder(listEl, { items: '.st-pack[data-movable]', handle: '.st-pack-head', ignore: '.st-switch', move(g, from, to, byKey) {
      const movable = [...listEl.querySelectorAll(':scope > .st-pack[data-movable]')];
      moveTo(g.dataset.id, movable[to].dataset.id, movable.length, to, byKey);
    } });
    if (looks?.parentNode === body) looks.before(...[follow].filter(Boolean)); else body.append(...[follow, looks].filter(Boolean));
    body.append(main);
    const more = packs.available().filter((p) => !tiled(p));
    if (more.length) {
      const sec = h(`<section class="st-settings-group st-packs-available"><h3>${esc(L.available)}</h3><p class="st-settings-note">${esc(L.availableLine)}</p><div class="st-settings-rows"></div></section>`);
      for (const p of more) { const row = headRow(p); row.dataset.id = p.id; sec.lastElementChild.append(row); }
      body.append(sec);
    }
    if (lost.length) {
      const rows = h('<div class="st-settings-rows"></div>');
      for (const p of lost) {
        const row = h(`<div class="st-settings-row st-info st-devices-act" data-missing="${esc(p.id)}">${copy(p.name || p.id, [...list, ...more].some((x) => x.id === p.id) ? L.missingNewer : L.missing)}<button class="st-pill st-sm st-danger" type="button">${esc(L.remove)}</button></div>`);
        row.querySelector('button').addEventListener('click', () => { haptic('confirm'); askSync('pack.remove', { id: p.id }); });
        rows.append(row);
      }
      const sec = h('<section class="st-settings-group st-packs-missing"></section>');
      sec.append(rows);
      body.append(sec);
    }
    body.append(...ownGroups);
    shown = members();
    if (unused.length) {
      const sec = h(`<section class="st-settings-group"><button class="st-more" type="button" aria-expanded="false"><span>${esc(`${L.unused} (${unused.length})`)}</span>${ICON.down}</button><div class="st-pack-list" hidden></div></section>`);
      const box = sec.querySelector('.st-pack-list');
      for (const p of unused) box.append(card({ ...p, canMove: false }));
      sec.querySelector('.st-more').addEventListener('click', (e) => { box.hidden = !box.hidden; e.currentTarget.setAttribute('aria-expanded', String(!box.hidden)); });
      body.append(sec);
    }
    const add = h(`<section class="st-settings-group"><h3>${esc(L.add)}</h3><div class="st-settings-rows st-packs-add"></div></section>`);
    const addRows = add.querySelector('.st-packs-add');
    const pick = actionRow({ title: L.addFile, note: L.addLine, run: () => file.click() });
    pick.classList.add('st-drop');
    pick.querySelector('.st-chevron').replaceWith(h(icon('plus', { cls: 'st-chevron' })));
    addRows.append(pick);
    if (shop?.open) {
      const browse = h(`<button class="st-settings-row st-market-browse" type="button" aria-expanded="${browsing}">${copy(L.browse, L.browseLine)}${ICON.down}</button>`);
      browse.addEventListener('click', () => { haptic('tick'); openBrowse(!browsing); });
      addRows.append(browse);
    }
    addRows.append(...removedList());
    body.append(add);
    if (shop && browsing) body.append(drawn(marketSection) || '');
    refresh();
    if (focusId) rowsOf.get(focusId)?.head.focus({ preventScroll: true });
    else if (focusMarket) body.querySelector(focusMarket)?.focus({ preventScroll: true });
    else focusOwn?.focus({ preventScroll: true });
  }
  /** One line per removed pack that can still come back; one whose Undo is in the toast has none yet. */
  function removedList() {
    return packs.removed().filter((r) => r.id !== removing && byHand.get(r.id) !== r.at).map((r) => {
      const row = h(`<div class="st-settings-row st-info" style="grid-template-columns:minmax(0,1fr) auto">${copy(L.removed(r.name))}<button class="st-pill st-sm" type="button">${esc(L.undo)}</button></div>`);
      row.dataset.removed = r.id;
      row.querySelector('button').addEventListener('click', () => { packs.restore(r.id); haptic('confirm'); });
      return row;
    });
  }
  /** Only these lines again, so nothing else on the page moves or loses the focus. */
  function removedRows() {
    const box = body.querySelector('.st-packs-add');
    if (!box) return;
    const had = new Map([...box.querySelectorAll('[data-removed]')].map((x) => [x.dataset.removed, x]));
    const now = removedList();
    for (const [id, x] of had) if (!now.some((r) => r.dataset.removed === id)) x.remove();
    for (const r of now) if (!had.has(r.dataset.removed)) box.append(r);
  }

  // The person's own layout and gestures: over every pack, under the list.
  // arrange: false for an app that has neither, { layout: fn, gestures: fn } for one that shows
  // them on pages of its own: a row each, in the same place, that opens them. Back from there the
  // app shows this page again, the same or a new one, and the person is where they were.
  // waiting: as in layoutGroup, fixed: as in gesturesGroup.
  const own = typeof arrangeToo === 'object' && arrangeToo ? arrangeToo : { layout: !!arrangeToo, gestures: !!arrangeToo };
  const ownParts = [own.layout === true && (() => layoutGroup(packs, { labels, waiting })), own.gestures === true && (() => gesturesGroup(packs, { labels, fixed }))].filter(Boolean).map((make) => drawn(make)).filter(Boolean);
  const doors = ['layout', 'gestures'].filter((k) => typeof own[k] === 'function').map((k) => {
    const row = actionRow({ title: L[k], note: L[`${k}Line`], run: () => {
      const at = packsAt = { packs, k, top: row.getBoundingClientRect().top };
      // Still on this page: the row opened no page.
      setTimeout(() => { if (packsAt === at && shownNow(page)) packsAt = null; }, 600);
      own[k](row);
    } });
    row.dataset.opens = k;
    return row;
  });
  const ownGroups = ownParts.map((g) => {
    const sec = h(`<section class="st-settings-group"><h3>${esc(g.title)}</h3><div class="st-settings-rows"></div></section>`);
    sec.lastElementChild.append(...g.rows);
    return sec;
  });
  if (doors.length) {
    const sec = h('<section class="st-settings-group"><div class="st-settings-rows"></div></section>');
    sec.lastElementChild.append(...doors);
    ownGroups.unshift(sec);
  }

  // What changes without rebuilding: on and off, parts, option values and
  // notes, the pack's colours. Keeps a slider or a switch under the finger.
  const members = () => [...packs.list(), null, ...packs.available()].map((p) => p?.id).join(' ');
  let shown = '';
  function refresh() {
    looks?.paint();
    for (const p of packs.list()) {
      const r = rowsOf.get(p.id);
      if (!r) continue;
      r.group.classList.toggle('st-off', !p.on);
      if (r.head.getAttribute('aria-checked') !== String(p.on)) r.head.setAttribute('aria-checked', String(p.on));
      if (r.bare) continue;
      const print = r.group.querySelector('[data-print]');
      if (print) print.textContent = StillPacks.shortPrint(p.code); // once its files are checked
      r.head.querySelector('.st-pack-swatches').innerHTML = p.on ? p.swatches.map((c) => `<span style="--c:${esc(c)}"></span>`).join('') : '';
      for (const o of p.options) {
        const row = r.rows.get(o.key);
        if (!row) continue;
        row.setValue?.(o.value);
        row.setNote?.(o.note || o.line);
      }
      for (const b of r.parts?.querySelectorAll('[data-part]') || []) b.setAttribute('aria-pressed', String(p.parts.find((x) => x.part === b.dataset.part)?.on));
      const lines = [...p.notes];
      if (p.left.length) lines.push(L.leftOut(p.left.length));
      r.notes.hidden = !lines.length;
      if (lines.length) {
        // What each value is and one short why; paths and exact reasons only for whoever makes the pack.
        const open = p.left.length && openNotes.has(p.id), author = open && openAuthors.has(p.id);
        const list = (rows, cls = '') => `<ul class="st-perms${cls}">${rows.join('')}</ul>`;
        const html = `${esc(lines.join('. '))}.${p.left.length ? ` <button type="button" data-fold="why" aria-expanded="${!!open}">${esc(L.why)}</button>` : ''}`
          + (open ? list(p.left.map((d) => `<li>${icon('alert', { cls: 'st-ic' })}<span><b>${esc(d.thing)}</b> ${esc(d.why)}</span></li>`))
            + `<button class="st-pack-authors" type="button" data-fold="authors" aria-expanded="${!!author}">${esc(L.authors)}</button>` : '')
          + (author ? list(p.left.map((d) => `<li><span><code>${esc(d.where)}</code> ${esc(d.reason)}</span></li>`), ' st-pack-paths') : '');
        if (r.notesHtml !== html) {
          const held = r.notes.contains(doc.activeElement) ? doc.activeElement.dataset.fold : null;
          r.notesHtml = html;
          r.notes.innerHTML = html;
          for (const b of r.notes.querySelectorAll('[data-fold]')) {
            const set = b.dataset.fold === 'why' ? openNotes : openAuthors;
            b.addEventListener('click', () => { if (!set.delete(p.id)) set.add(p.id); refresh(); });
          }
          if (held) r.notes.querySelector(`[data-fold="${held}"]`)?.focus({ preventScroll: true });
        }
      }
    }
  }

  function moveTo(id, besideId, count, visual, tick = true) {
    const order = packs.list().map((x) => x.id).filter((x) => x !== StillPacks.STILL_ID);
    packs.move(id, order.indexOf(besideId));
    if (tick) haptic('tick');
    const name = packs.row(id)?.name;
    live.textContent = L.moved(name, visual + 1, count);
    rowsOf.get(id)?.head.focus({ preventScroll: true });
  }

  // Packs another device added whose file never came (the sync service says it).
  // sync: the host of the Devices group; without it nothing is asked.
  async function askSync(name, args) {
    const st = await Promise.resolve(sync?.call(name, args)).catch(() => null);
    if (!Array.isArray(st?.missing)) return;
    const was = JSON.stringify(lost);
    lost = st.missing;
    if (JSON.stringify(lost) !== was) render();
  }

  const STRUCTURE = ['add', 'update', 'remove', 'restore', 'follow', 'order', 'form', 'outside', 'checked'];
  listenFor(packs, page, (d) => {
    if (!page.isConnected) return;
    // The pack's colours follow the theme on screen.
    if (d.kind === 'theme') return refresh();
    // A pack taken into this list (or left out of it by Undo) is another card.
    if (STRUCTURE.includes(d.kind) || shown !== members()) render(); else refresh();
    if (d.kind === 'restore') {
      if (removedToast?.id === d.id) { removedToast.close(); removedToast = null; }
      rowsOf.get(d.id)?.group.scrollIntoView({ block: 'nearest', behavior: reduce.matches ? 'auto' : 'smooth' });
    }
  });
  render();
  // Back from the page a row here opened: the same place, the row in focus.
  if (packsAt?.packs === packs) {
    const { k, top } = packsAt, row = doors.find((r) => r.dataset.opens === k);
    packsAt = null;
    if (row) requestAnimationFrame(() => {
      if (!page.isConnected) return;
      const box = scrollerOf(row);
      if (box) { quietScroll(box); box.scrollTop += row.getBoundingClientRect().top - top; }
      row.focus({ preventScroll: true });
    });
  }
  lookForUpdates();
  if (sync) askSync('status', {});
  /** Looks again at what the app says (waiting), in place: the row in use keeps the focus. */
  page.refresh = () => { refresh(); for (const g of ownParts) g.refresh(); };
  return page;
}

/* ---------------------------------------------------------------- devices
   The Devices group of every desktop app's Settings (plans/HOME-SYNC.md):
   Home, held removals, the connected devices and Connect. It talks to the
   computer's one sync service through the app's host:
     host.call(name, args) -> Promise<status>
   with the service's calls (status, connect.start, connect.ask { url },
   connect.confirm, connect.cancel, disconnect { id, undo },
   disconnect.undo { id }, disconnect.flush, held.answer { remove },
   home.set { on }, sync.now, pack.remove { id }) plus install. While the
   service does not run it answers { running: false, installed, runtime,
   devices }: they are still connected, so they stay in the list, with
   Start (install) above them.
   Disconnect goes to the service at once with its Undo window (the service
   keeps it on disk and does it when the window ends), so closing the page
   cannot lose it; Undo takes it back. When the page hides or closes, or
   Settings close, every window ends at once (disconnect.flush). A call
   that fails is tried again with a growing wait, with a quiet line until
   it went through.
   devicesGroup(host, opts) is the settings group { title, rows };
   devices(host, opts) the element alone (refresh(), flush(), stop()). opts: lang,
   labels (any line), sheetHost, home: false where the app already shows
   its own Home row (Still Music), packs: the engine, so packs that
   arrived from another device say that their code waits for a yes here. */
const SYNC_WORDS = {
  en: {
    title: 'Devices',
    home: 'Home',
    homeLine: 'Your packs and settings the same, through your own home',
    homeLibrary: 'Sync and one library through your own home',
    connect: 'Connect a device',
    connectLine: 'Your packs and settings the same on your own devices, over Tailscale',
    connectTitle: 'Connect a device',
    startWhat: 'Continue starts a small sync service on this computer. It keeps your packs and settings the same on your own devices, also while no Still app is open.',
    startNet: 'Only you can reach it, over your own Tailscale network.',
    startOff: 'To turn it off, disconnect every device here. With none left, it stops by itself.',
    goOn: 'Continue',
    connectWhat: 'Open Settings on the other device and press Connect a device there too. Then pick it here, or there.',
    looking: 'Looking for your devices',
    nobody: 'No other device is showing Connect yet.',
    asking: (name) => `Asking ${name}`,
    sameCode: 'Same code on both?',
    on: (name) => `On ${name}`,
    waitingFor: (name) => `Waiting for ${name}`,
    connected: (name) => `${name} connected`,
    connectBtn: 'Connect',
    cancel: 'Cancel',
    tryAgain: 'Try again',
    close: 'Close',
    connectAgain: 'Connect again',
    disconnect: 'Disconnect',
    disconnected: (name) => `${name} disconnected from all your devices`,
    disconnecting: (name) => `Disconnecting ${name}, not done yet`,
    undo: 'Undo',
    lastSynced: (when) => `Last synced ${when}`,
    notYet: 'Not synced yet',
    notReached: (when) => (when ? `Not reached, last synced ${when}` : 'Not reached yet'),
    cannotSave: 'It cannot save anything right now. Open its Devices settings to see why.',
    clockOff: 'The time on one of the two devices is wrong. Set it right, then they sync again.',
    notKnown: 'Does not know this device any more. Press Connect a device on both.',
    outTitle: 'This device was disconnected on another one',
    outLine: 'Press Connect a device to connect it again',
    againTitle: (names) => `Connect again: ${names}`,
    againLine: 'This device is new to them. Press Connect a device here and on each of them.',
    lostTitle: 'Connect your devices again',
    lostLine: 'The list of them was damaged on this device',
    fullTitle: 'Packs fill their 1 GB here',
    fullLine: 'Remove packs you do not need, then the rest arrive',
    othersToo: (names) => `These need Connect again after that too: ${names}.`,
    comesOver: 'Settings and packs from your other devices then come over here, and what you removed meanwhile may come back.',
    start: 'Start',
    stopped: ['Sync is not running', 'Your devices stay connected. Start goes on where it stopped.'],
    trouble: {
      list: () => ['Sync has stopped: the list of packs on this computer is damaged', 'It goes on once a Still app writes the list again'],
      lock: () => ['Sync waits: another program is using the packs folder', 'Close the other Still apps, then it goes on'],
      disk: () => ['Sync has stopped: the disk of this computer is full', 'Make room, then it goes on by itself'],
      files: () => ['Sync has stopped: it cannot write its files on this computer', 'The disk may be read only. Once it can be written, sync goes on by itself.'],
      app: (name) => [`${name} does not sync here, its file is damaged`, 'Open it and change any setting, then it is written anew'],
    },
    justNow: 'just now',
    minutes: (n) => `${n} min ago`,
    hours: (n) => `${n} h ago`,
    yesterday: 'yesterday',
    days: (n) => `${n} days ago`,
    held: (n, by) => `${n === 1 ? '1 pack was' : `${n} packs were`} removed on ${by || 'another device'}. Remove ${n === 1 ? 'it' : 'them'} here too?`,
    remove: 'Remove',
    keep: 'Keep',
    codeWaits: (name) => `${name} has parts that run code. Turn on Modules under Packs to use them here.`,
    needs: {
      runtime: 'Connecting devices needs Node.js on this computer. Install it, then try again.',
      'tailscale-missing': 'Tailscale is not on this computer. Install it and sign in, then try again.',
      'tailscale-off': 'Tailscale is off. Turn it on, then try again.',
      'tailscale-operator': 'Tailscale does not let Still share its connection yet. Run tailscale set --operator=$USER once, then try again.',
      'tailscale-serve': 'Tailscale could not share the connection. Try again.',
      busy: 'The other device is busy connecting. Try again in a moment.',
      refused: 'The other device said no.',
      disconnected: 'This device was disconnected on another one. Connect again adds it as a new device.',
      'they-disconnected': 'The other device was disconnected from yours. Press Connect again there first, then here.',
      'not-open': 'The other device is not showing Connect. Press Connect a device there first.',
      time: 'Time ran out. Try again.',
      cancelled: 'Cancelled on the other device.',
      unreachable: 'The other device does not answer.',
      install: 'Sync could not start on this computer.',
      failed: 'That did not work. Try again.',
    },
  },
  de: {
    title: 'Geräte',
    home: 'Zuhause',
    homeLine: 'Deine Packs und Einstellungen gleich, über dein eigenes Zuhause',
    homeLibrary: 'Abgleich und eine Mediathek über dein eigenes Zuhause',
    connect: 'Gerät verbinden',
    connectLine: 'Deine Packs und Einstellungen gleich auf deinen eigenen Geräten, über Tailscale',
    connectTitle: 'Gerät verbinden',
    startWhat: 'Weiter startet einen kleinen Dienst für den Abgleich auf diesem Computer. Er hält deine Packs und Einstellungen auf deinen eigenen Geräten gleich, auch wenn keine Still App offen ist.',
    startNet: 'Nur du erreichst ihn, über dein eigenes Tailscale-Netz.',
    startOff: 'Zum Ausschalten trenn hier alle Geräte. Ist keins mehr da, hört er von selbst auf.',
    goOn: 'Weiter',
    connectWhat: 'Öffne die Einstellungen auf dem anderen Gerät und drück dort auch Gerät verbinden. Dann wähl es hier aus, oder dort.',
    looking: 'Suche deine Geräte',
    nobody: 'Noch zeigt kein anderes Gerät Verbinden.',
    asking: (name) => `Frage ${name}`,
    sameCode: 'Gleicher Code auf beiden?',
    on: (name) => `Auf ${name}`,
    waitingFor: (name) => `Warte auf ${name}`,
    connected: (name) => `${name} verbunden`,
    connectBtn: 'Verbinden',
    cancel: 'Abbrechen',
    tryAgain: 'Nochmal versuchen',
    close: 'Schließen',
    connectAgain: 'Nochmal verbinden',
    disconnect: 'Trennen',
    disconnected: (name) => `${name} von allen deinen Geräten getrennt`,
    disconnecting: (name) => `${name} wird getrennt, noch nicht fertig`,
    undo: 'Rückgängig',
    lastSynced: (when) => `Zuletzt abgeglichen ${when}`,
    notYet: 'Noch nicht abgeglichen',
    notReached: (when) => (when ? `Nicht erreicht, zuletzt abgeglichen ${when}` : 'Noch nicht erreicht'),
    cannotSave: 'Es kann gerade nichts speichern. Warum, steht dort in den Einstellungen unter Geräte.',
    clockOff: 'Auf einem der beiden Geräte stimmt die Uhrzeit nicht. Stell sie richtig, dann gleichen sie wieder ab.',
    notKnown: 'Kennt dieses Gerät nicht mehr. Drück auf beiden Gerät verbinden.',
    outTitle: 'Dieses Gerät wurde auf einem anderen getrennt',
    outLine: 'Drück Gerät verbinden, um es wieder zu verbinden',
    againTitle: (names) => `Nochmal verbinden: ${names}`,
    againLine: 'Für sie ist dieses Gerät neu. Drück hier und auf jedem davon Gerät verbinden.',
    lostTitle: 'Verbinde deine Geräte nochmal',
    lostLine: 'Die Liste der Geräte war hier beschädigt',
    fullTitle: 'Packs füllen hier ihr 1 GB',
    fullLine: 'Entfern Packs, die du nicht brauchst, dann kommen die übrigen',
    othersToo: (names) => `Danach brauchen auch diese nochmal Verbinden: ${names}.`,
    comesOver: 'Einstellungen und Packs deiner anderen Geräte kommen dann hierher, und inzwischen Entferntes kann wieder da sein.',
    start: 'Starten',
    stopped: ['Der Abgleich läuft nicht', 'Deine Geräte bleiben verbunden. Er macht weiter, wo er aufgehört hat.'],
    trouble: {
      list: () => ['Der Abgleich steht: Die Liste der Packs auf diesem Computer ist beschädigt', 'Er geht weiter, sobald eine Still App die Liste neu schreibt'],
      lock: () => ['Der Abgleich wartet: Ein anderes Programm nutzt gerade den Ordner der Packs', 'Schließ die anderen Still Apps, dann geht es weiter'],
      disk: () => ['Der Abgleich steht: Die Festplatte dieses Computers ist voll', 'Mach Platz, dann geht es von selbst weiter'],
      files: () => ['Der Abgleich steht: Er kann seine Dateien auf diesem Computer nicht schreiben', 'Vielleicht ist die Festplatte schreibgeschützt. Geht es wieder, läuft er von selbst weiter.'],
      app: (name) => [`${name} gleicht hier nicht ab, seine Datei ist beschädigt`, 'Öffne die App und ändere eine Einstellung, dann wird sie neu geschrieben'],
    },
    justNow: 'gerade eben',
    minutes: (n) => `vor ${n} Min.`,
    hours: (n) => `vor ${n} Std.`,
    yesterday: 'gestern',
    days: (n) => `vor ${n} Tagen`,
    held: (n, by) => `${n === 1 ? '1 Pack wurde' : `${n} Packs wurden`} auf ${by || 'einem anderen Gerät'} entfernt. Hier auch entfernen?`,
    remove: 'Entfernen',
    keep: 'Behalten',
    codeWaits: (name) => `${name} hat Teile, die Code ausführen. Schalte unter Packs seine Module ein, um sie hier zu nutzen.`,
    needs: {
      runtime: 'Zum Verbinden braucht dieser Computer Node.js. Installier es, dann versuch es nochmal.',
      'tailscale-missing': 'Tailscale ist nicht auf diesem Computer. Installier es und melde dich an, dann versuch es nochmal.',
      'tailscale-off': 'Tailscale ist aus. Schalte es ein, dann versuch es nochmal.',
      'tailscale-operator': 'Tailscale lässt Still die Verbindung noch nicht teilen. Führ einmal tailscale set --operator=$USER aus, dann versuch es nochmal.',
      'tailscale-serve': 'Tailscale konnte die Verbindung nicht teilen. Versuch es nochmal.',
      busy: 'Das andere Gerät verbindet gerade. Versuch es gleich nochmal.',
      refused: 'Das andere Gerät hat abgelehnt.',
      disconnected: 'Dieses Gerät wurde auf einem anderen getrennt. Nochmal verbinden fügt es als neues Gerät hinzu.',
      'they-disconnected': 'Das andere Gerät wurde von deinen getrennt. Drück dort zuerst Nochmal verbinden, dann hier.',
      'not-open': 'Das andere Gerät zeigt Verbinden nicht. Drück dort zuerst Gerät verbinden.',
      time: 'Die Zeit ist um. Versuch es nochmal.',
      cancelled: 'Auf dem anderen Gerät abgebrochen.',
      unreachable: 'Das andere Gerät antwortet nicht.',
      install: 'Der Abgleich konnte auf diesem Computer nicht starten.',
      failed: 'Das hat nicht geklappt. Versuch es nochmal.',
    },
  },
};
const KIND_ICON = { home: 'home', phone: 'phone', watch: 'watch', tablet: 'tablet', laptop: 'laptop', computer: 'computer', desktop: 'desktop' };

/** The words for one language, with an app's own lines on top. */
function syncWords(lang = 'en', labels = {}) {
  const base = SYNC_WORDS[lang] || SYNC_WORDS.en;
  return { ...base, ...labels, needs: { ...base.needs, ...(labels.needs || {}) } };
}
/** How long since a moment, in words: "just now", "5 min ago", "3 h ago", "yesterday", "3 days ago" (DESIGN.md, Words).
    lang: 'en' or 'de' (the page's own when left out), or the words of syncWords. Never (0, null): null, so the app says that itself. */
function sinceWords(at, lang, now = Date.now()) {
  if (!at) return null;
  const L = typeof lang === 'object' && lang ? lang : syncWords(/^de/i.test(lang || pagePacks?.lang || doc?.documentElement.lang) ? 'de' : 'en');
  const min = Math.max(0, Math.round((now - at) / 60000));
  if (min < 1) return L.justNow;
  if (min < 60) return L.minutes(min);
  const hr = Math.round(min / 60);
  if (hr < 24) return L.hours(hr);
  const days = Math.round(hr / 24);
  return days === 1 ? L.yesterday : L.days(days);
}
const reasonWords = (L, why) => L.needs[why] || L.needs.failed;

function devices(host, { lang = 'en', labels = {}, sheetHost, every = 5000, now = () => Date.now(), home: withHome = true, packs = null } = {}) {
  const L = syncWords(lang, labels);
  const el = h('<div class="st-devices st-trusted"></div>');
  let status = null, timer = 0, stopped = false, sheet = null, asked = null, installFailed = false, startFailed = false, leaving = false, starts = false;
  const hidden = new Map(); // device id -> name: Disconnect pressed here, not in the service's answer yet
  const unsent = new Map(); // device id -> { name, until, tries, timer }: the call failed, tried again
  let homeShown = false; // once there it stays while the page is open, so a press never takes the row away
  let inWindow = 0; // Disconnects sent from this page whose Undo window may still be open
  const take = (st) => {
    status = st;
    // Once the service has it (pending or done) it leaves its devices by itself.
    if (running()) for (const id of [...hidden.keys()]) if (!unsent.has(id) && !status.devices.some((d) => d.id === id)) hidden.delete(id);
  };
  const ask = async (name, args) => {
    try { take(await host.call(name, args || {})); } catch { status = status || { running: false, installed: false, runtime: true }; }
    render();
    sheet?.render();
    return status;
  };
  const running = () => status && status.running !== false;
  const shown = () => (status?.devices || []).filter((d) => !hidden.has(d.id)); // also while the service is down

  let drawn = null; // what the rows say now: a poll with nothing new leaves them, the focus and a press alone
  function render() {
    if (stopped) return;
    const rows = [];
    const list = shown();
    const home = switchRow({
      title: L.home,
      // Only what this app really syncs: 'library' where there is one, or the app's own { en, de }.
      note: withHome === 'library' ? L.homeLibrary : typeof withHome === 'object' ? StillPacks.text(withHome, lang) : L.homeLine,
      checked: running() && status.home,
      onChange: (on) => { drawn = null; ask('home.set', { on }); }, // refused, the switch goes back
    });
    home.dataset.row = 'home';
    // Only with a home among the devices. Turned off it stays, or nothing here could turn sync on again.
    if (running()) homeShown = !!list.length && (homeShown || list.some((d) => d.kind === 'home') || !status.home);
    if (running() && withHome && homeShown) rows.push(home);
    // A line with one button at its end.
    const act = (key, [title, note], label, run) => {
      const r = h(`<div class="st-settings-row st-info st-devices-act">${copy(title, note)}<button class="st-pill st-sm" type="button"${run ? '' : ' disabled'}>${esc(label)}</button></div>`);
      r.dataset.row = r.dataset.say = key;
      r.querySelector('button').addEventListener('click', () => { haptic('tick'); run?.(); });
      rows.push(r);
    };
    // What keeps devices apart, or packs away, in one plain line each.
    const say = (key, title, note) => { const r = infoRow({ title, note }); r.dataset.say = key; rows.push(r); };
    if (status?.running === false && list.length) {
      if (status.runtime === false) say('stopped', L.stopped[0], L.needs.runtime);
      else act('stopped', [L.stopped[0], startFailed ? L.needs.install.replace(/\.$/, '') : L.stopped[1]], L.start, starts ? null : startService);
    }
    // The whole of sync stands still: first, so nobody reads "Last synced just now" as well.
    for (const t of running() ? status.trouble || [] : []) if (L.trouble[t.why]) say(`trouble-${t.why}`, ...L.trouble[t.why](t.app ? StillPacks.appTitle(t.app) : ''));
    if (running() && status.held?.ids?.length) {
      const held = h(`<div class="st-settings-row st-info st-devices-held" role="group"><span class="st-settings-copy"><strong>${esc(L.held(status.held.ids.length, status.held.by))}</strong><small>${esc(status.held.names.filter(Boolean).join(', '))}</small></span><span class="st-devices-ask"><button class="st-pill st-sm" type="button" data-keep>${esc(L.keep)}</button><button class="st-pill st-sm st-danger" type="button" data-remove>${esc(L.remove)}</button></span></div>`);
      held.dataset.row = 'held';
      held.querySelector('[data-keep]').addEventListener('click', () => { haptic('tick'); ask('held.answer', { remove: false }); });
      held.querySelector('[data-remove]').addEventListener('click', () => { haptic('confirm'); ask('held.answer', { remove: true }); });
      rows.push(held);
    }
    for (const d of list) {
      const when = sinceWords(d.lastSync, L, now());
      const note = d.error === 'clock-off' ? L.clockOff : d.error === 'not-paired' ? L.notKnown : d.error === 'cannot-save' ? L.cannotSave : d.error ? L.notReached(when) : when ? L.lastSynced(when) : L.notYet;
      const row = h(`<div class="st-settings-row st-device" data-device="${esc(d.id)}"><span class="st-device-icon">${icon(KIND_ICON[d.kind] || 'computer', { cls: 'st-ic' })}</span>${copy(d.name, note)}${running() ? `<button class="st-pill st-sm" type="button">${esc(L.disconnect)}</button>` : ''}</div>`);
      row.querySelector('button')?.addEventListener('click', () => disconnect(d));
      rows.push(row);
    }
    if (running()) {
      if (status.disconnected) say('out', L.outTitle, L.outLine);
      if (status.again?.length) say('again', L.againTitle(status.again.join(', ')), L.againLine);
      else if (status.lost) say('lost', L.lostTitle, L.lostLine);
      if (status.full) say('full', L.fullTitle, L.fullLine);
    }
    // A Disconnect past its Undo that is not done yet: one quiet line until it is.
    const late = new Map();
    for (const x of running() ? status.disconnecting || [] : []) if (x.failed || x.until <= now()) late.set(x.id, x.name);
    for (const [id, u] of unsent) if (u.until <= now()) late.set(id, u.name);
    for (const [id, name] of late) { const r = infoRow({ title: L.disconnecting(name) }); r.dataset.disconnecting = id; r.classList.add('st-muted'); rows.push(r); }
    // Packs with modules from another device: the app knows (approvals.json is this device's, sync never reads it).
    const names = new Map((packs?.list?.() || []).map((x) => [x.id, x.name]));
    for (const id of running() ? packs?.codeWaits?.() || [] : []) rows.push(infoRow({ title: names.get(id) || id, note: L.codeWaits(names.get(id) || id) }));
    const needs = status && status.running === false && status.runtime === false;
    const connect = actionRow({ title: L.connect, note: needs ? L.needs.runtime : L.connectLine, run: openConnect });
    connect.dataset.row = 'connect';
    if (needs) connect.setAttribute('aria-disabled', 'true');
    rows.push(connect);
    const next = rows.map((r) => r.outerHTML).join('');
    if (next === drawn) return;
    drawn = next;
    // The focus stays on the same button of the same row; where that row went (Disconnect), on the next one.
    const active = doc.activeElement, had = active !== el && el.contains(active) ? active.closest('.st-settings-row') : null;
    const keyOf = (r) => r.dataset.row || r.dataset.device || r.dataset.say || r.dataset.disconnecting || '';
    const buttonsOf = (r) => (r.matches('button') ? [r] : [...r.querySelectorAll('button')]);
    const was = had && { key: keyOf(had), row: [...el.children].indexOf(had), at: buttonsOf(had).indexOf(active) };
    el.replaceChildren(...rows);
    if (!was) return;
    const same = rows.find((r) => keyOf(r) === was.key), to = same ? buttonsOf(same)[was.at] || buttonsOf(same)[0] : null;
    (to || rows.slice(was.row).concat(rows).flatMap(buttonsOf)[0])?.focus({ preventScroll: true });
  }

  /** The service is down though devices are connected: set up again and started, what it kept stays. */
  async function startService() {
    starts = true;
    startFailed = false;
    render();
    await ask('install');
    starts = false;
    startFailed = !running();
    render();
  }

  /** Disconnect goes to the service now with its Undo window; the service does it when the window ends. */
  function disconnect(d) {
    haptic('arm');
    hidden.set(d.id, d.name);
    render();
    send(d.id, d.name, now() + D.toastWithAction);
    toast(L.disconnected(d.name), { bold: d.name, action: L.undo, onAction: () => undo(d.id), waits: false }); // the service's own window ends with it
  }
  async function send(id, name, until) {
    const u = unsent.get(id);
    clearTimeout(u?.timer);
    try {
      take(await host.call('disconnect', { id, undo: Math.max(0, until - now()) }));
      unsent.delete(id);
      inWindow++;
    } catch {
      // Not taken (the service restarting): kept here, tried again with a growing wait.
      if (stopped || !hidden.has(id)) return;
      const tries = (u?.tries || 0) + 1;
      unsent.set(id, { name, until, tries, timer: setTimeout(() => send(id, name, until), Math.min(30000, 1000 * 2 ** (tries - 1))) });
    }
    render();
  }
  function undo(id) {
    const u = unsent.get(id);
    hidden.delete(id);
    if (u) { clearTimeout(u.timer); unsent.delete(id); render(); return; }
    ask('disconnect.undo', { id });
  }
  /** The page hides or closes, or Settings close: no Undo can come, every Disconnect goes now. */
  function flush() {
    for (const [id, u] of unsent) { clearTimeout(u.timer); unsent.delete(id); host.call('disconnect', { id, undo: 0 }).catch(() => {}); inWindow++; }
    if (!inWindow) return;
    inWindow = 0;
    host.call('disconnect.flush', {}).catch(() => {});
  }
  const onHide = () => { if (doc?.visibilityState === 'hidden') flush(); };
  const win = typeof window !== 'undefined' ? window : null;
  win?.addEventListener('pagehide', flush);
  win?.addEventListener('beforeunload', flush);
  doc?.addEventListener('visibilitychange', onHide);
  // Settings closing hides the group (or takes it off the page): that ends the windows too.
  const shrink = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { if (!el.getClientRects().length) flush(); }) : null;
  shrink?.observe(el);

  /** The Connect sheet. With no device connected yet its first step says what will run here; until
      Continue nothing was started, asked or changed. With one connected the service runs already. */
  function openConnect() {
    if (status && status.running === false && status.runtime === false) return;
    haptic('tick');
    let shownDone = false, begun = !!(running() && status.devices.length), starting = false, drawn = '';
    const s = reviewSheet({
      host: sheetHost?.() || hostFor(el), label: L.connectTitle, trusted: true,
      onClose: () => {
        sheet = null;
        if (begun && running() && status.connect && status.connect.phase !== 'done') ask('connect.cancel');
        if (leaving) stop(); else poll();
      },
      build(body, foot, close) {
        sheet = {
          render() {
            const c = running() ? status.connect : null;
            const phase = !begun ? 'intro' : c?.phase || (starting ? 'starting' : installFailed || status?.runtime === false ? 'failed' : running() ? 'starting' : 'intro');
            const who = c?.name || '';
            // Only when something changed: the button in focus stays the one in focus.
            const key = JSON.stringify([phase, who, c?.code, c?.nearby, c?.reason, asked, status?.runtime]);
            if (key === drawn) return;
            const held = drawn && [body, foot].some((x) => x.contains(doc.activeElement));
            const heldNear = held ? doc.activeElement.dataset.url : null;
            drawn = key;
            body.dataset.phase = phase;
            if (phase === 'intro') {
              body.innerHTML = `<h2>${esc(L.connectTitle)}</h2><p class="st-review-what">${esc(L.startWhat)}</p><p class="st-review-what">${esc(L.startNet)}</p><p class="st-review-what st-muted">${esc(L.startOff)}</p>`;
              foot.innerHTML = `<button class="st-pill" type="button" data-cancel>${esc(L.cancel)}</button><button class="st-pill st-primary" type="button" data-go>${esc(L.goOn)}</button>`;
              foot.querySelector('[data-go]').addEventListener('click', () => { haptic('tick'); begun = true; start(); });
            } else if (phase === 'code' || phase === 'waiting') {
              body.innerHTML = `<h2>${esc(L.sameCode)}</h2><p class="st-review-by">${esc(L.on(who))}</p><p class="st-connect-code" aria-live="polite">${esc(c.code)}</p>${phase === 'waiting' ? `<p class="st-review-what st-muted">${esc(L.waitingFor(who))}</p>` : ''}`;
              foot.innerHTML = `<button class="st-pill" type="button" data-cancel>${esc(L.cancel)}</button><button class="st-pill st-primary" type="button" data-confirm${phase === 'waiting' ? ' disabled' : ''}>${esc(L.connectBtn)}</button>`;
              foot.querySelector('[data-confirm]').addEventListener('click', () => { haptic('confirm'); ask('connect.confirm'); });
            } else if (phase === 'done') {
              body.innerHTML = `<h2>${esc(L.connected(who))}</h2><p class="st-connect-code">${esc(c.code || '')}</p>`;
              foot.innerHTML = '';
              if (!shownDone) { shownDone = true; haptic('confirm'); setTimeout(close, 900); }
            } else if (phase === 'failed') {
              const why = c?.reason || (status?.runtime === false ? 'runtime' : 'install');
              const others = why === 'disconnected' ? c.others || [] : [];
              body.innerHTML = `<h2>${esc(L.connectTitle)}</h2><p class="st-review-what">${esc(reasonWords(L, why))}</p>${others.length ? `<p class="st-review-what">${esc(L.othersToo(others.join(', ')))}</p>` : ''}${why === 'disconnected' ? `<p class="st-review-what st-muted">${esc(L.comesOver)}</p>` : ''}`;
              foot.innerHTML = `<button class="st-pill" type="button" data-cancel>${esc(L.close)}</button>${why === 'runtime' ? '' : `<button class="st-pill st-primary" type="button" data-again>${esc(why === 'disconnected' ? L.connectAgain : L.tryAgain)}</button>`}`;
              foot.querySelector('[data-again]')?.addEventListener('click', () => { haptic('tick'); start({ fresh: why === 'disconnected' }); });
            } else {
              const near = c?.nearby || [];
              const askingNow = phase === 'asking';
              body.innerHTML = `<h2>${esc(L.connectTitle)}</h2><p class="st-review-what">${esc(L.connectWhat)}</p>
                ${near.length ? '<div class="st-settings-rows st-connect-near"></div>' : `<p class="st-review-what st-muted">${esc(phase === 'open' ? L.nobody : L.looking)}</p>`}
                ${askingNow ? `<p class="st-review-what st-muted" aria-live="polite">${esc(L.asking(who || near.find((n) => n.url === asked)?.name || ''))}</p>` : ''}`;
              const rows = body.querySelector('.st-connect-near');
              for (const n of near) {
                const r = h(`<button class="st-settings-row st-device" type="button"${askingNow ? ' aria-disabled="true"' : ''}><span class="st-device-icon">${icon(KIND_ICON[n.kind] || 'computer', { cls: 'st-ic' })}</span>${copy(n.name)}${ICON.chevron}</button>`);
                r.dataset.url = n.url;
                r.addEventListener('click', () => { if (askingNow) return; haptic('tick'); asked = n.url; ask('connect.ask', { url: n.url }); });
                rows.append(r);
              }
              foot.innerHTML = `<button class="st-pill" type="button" data-cancel>${esc(L.cancel)}</button>`;
            }
            foot.querySelector('[data-cancel]')?.addEventListener('click', close);
            // The step changed under the keyboard: Cancel, never the button that goes on.
            // Only the list of devices changed: the same device stays the one in focus.
            if (held && doc.activeElement === doc.body) ((heldNear && body.querySelector(`[data-url="${CSS.escape(heldNear)}"]`)) || foot.querySelector('button'))?.focus({ preventScroll: true });
          },
        };
        sheet.render();
      },
    });
    // fresh: the person read that this device was disconnected, and connects it as a new one.
    const start = async (args = {}) => {
      installFailed = false;
      starting = true;
      sheet?.render();
      // Twice: the service may just have switched itself off.
      for (let i = 0; i < 2 && sheet; i++) {
        if (!running()) await ask('install');
        if (!running()) { installFailed = true; break; }
        await ask('connect.start', args);
        if (running()) break;
      }
      starting = false;
      // Closed meanwhile: nobody is connecting.
      if (!sheet) { if (running() && status.connect) ask('connect.cancel'); return; }
      sheet.render();
    };
    if (begun) start();
    poll();
    return s;
  }

  // Quick while Connect is open, slow otherwise; stops when the row leaves the page.
  function poll() {
    clearTimeout(timer);
    if (stopped) return;
    // Hidden (Settings closed): no calls, only a look now and then. Taken off
    // the page after it was on (Settings drawn again): done for good.
    if (el.isConnected) el.dataset.seen = '1';
    else if (el.dataset.seen && !sheet) return stop();
    timer = setTimeout(async () => { if (sheet || (el.isConnected && el.getClientRects().length)) await ask('status'); poll(); }, sheet ? 700 : every);
  }
  function stop() {
    if (stopped) return;
    flush();
    stopped = true;
    clearTimeout(timer);
    shrink?.disconnect();
    win?.removeEventListener('pagehide', flush);
    win?.removeEventListener('beforeunload', flush);
    doc?.removeEventListener('visibilitychange', onHide);
  }
  render();
  ask('status').then(poll);
  el.refresh = () => ask('status');
  el.flush = flush;
  // Settings drawn again under the open Connect sheet: the sheet still needs its news, so the end waits for it.
  el.stop = () => { if (!sheet) return stop(); flush(); leaving = true; };
  el.words = L;
  return el;
}
/** A host for devices() over a Qt WebChannel object: the slot syncCall(id, name, argsJson)
    answers later through the signal syncAnswer(id, answerJson), { ok, result } or
    { ok: false, error } (sync/still_sync.py call_async, Still Player's SyncClient). */
/** The marketplace through a Qt host (still_market.py, still_market_qt.h): the
    fetch for packsPage({ fetch }). api: the QWebChannel object with
    marketGet(id, url, etag, max) and the signal marketAnswer(id, json). */
function qtMarketFetch(api) {
  let n = 0;
  const waiting = new Map();
  api.marketAnswer.connect((id, raw) => {
    const done = waiting.get(id);
    waiting.delete(id);
    try { done?.(JSON.parse(raw)); } catch { done?.({ error: 'unreachable' }); }
  });
  return StillPacks.marketFetch((url, { etag, max }) => new Promise((resolve) => { const id = ++n; waiting.set(id, resolve); api.marketGet(id, url, etag, max); }));
}
/** The computer's quiet through a Qt host (still_quiet.py, still_quiet_qt.h), for sounds.quietFrom.
    api: the QWebChannel object with quietWatch(on) and the signal quietChanged(quiet). */
function qtQuiet(api) {
  return (tell) => {
    api.quietChanged.connect(tell);
    api.quietWatch(true);
    return () => { api.quietWatch(false); api.quietChanged.disconnect(tell); };
  };
}
function qtSyncHost(api) {
  let n = 0;
  const waiting = new Map();
  api.syncAnswer.connect((id, raw) => {
    const w = waiting.get(id);
    if (!w) return;
    waiting.delete(id);
    let a;
    try { a = JSON.parse(raw); } catch { a = { ok: false, error: 'bad-answer' }; }
    if (a?.ok) w.resolve(a.result);
    else w.reject(Object.assign(new Error(a?.error || 'failed'), { code: a?.error || 'failed' }));
  });
  return { call: (name, args = {}) => new Promise((resolve, reject) => { const id = ++n; waiting.set(id, { resolve, reject }); api.syncCall(id, name, JSON.stringify(args)); }) };
}
/** The Devices group for StillUI.settings: { title, rows: [element] }. */
function devicesGroup(host, opts = {}) {
  const el = devices(host, opts);
  return { title: el.words.title, rows: [el], devices: el };
}

/* ------------------------------------------------------------------ slots
   StillUI.slot(el, id, { packs, state, actions, fallback }) puts a part an
   app lists in contracts/slots.json into el: the app's own part (fallback),
   or the module of the top pack that fills the slot, once this device has
   approved that pack (plans/PACK-FORMAT.md, Modules; still-modules.js).

   A module runs in <iframe sandbox="allow-scripts"> on the kit's
   slot-frame.html: an opaque origin of its own, so no cookies, no storage
   and no way into this page, under a content policy that allows only its
   own script and its declared hosts. It sees the slot's state, the resolved
   look and reduced motion, and may call only the slot's actions, over a
   MessageChannel where every message is checked (shape, size, rate). The
   app's own part stays in place, hidden, until the module says ready; if it
   does not within 2 s, throws, sends a bad message or tries to leave its
   frame, the frame goes, the part shows again and the Packs page says why.
   Never a broken screen.

   The keyboard is the app's. A module hears a key only after a press inside its frame, a Tab into it or
   handle.focus(): until then its frame is deaf, whatever put the focus there (slot-frame.html), and the focus goes
   back. Tab, Escape and a press on the app always get it back, also from a module that hangs. The one exception is
   focus a screen reader sets, and only while the host says that there is one (StillUI.slotReader).

   A content policy cannot stop a frame from navigating itself, so a module
   runs only where the host has declared its guard: StillUI.slotGuard({
   navigation: true, permissions: true, inner: true }) after it stopped slot
   frames from navigating, denied them every permission and ends a module that
   makes a frame inside its own (slot-guard.cjs in Electron,
   slot_guard_qt.py or slot_guard_qt.h in Qt, slot-guard-firefox.sys.mjs in
   the Still browser, which also brings the frame itself: frames, a page with
   a process of its own instead of an iframe). The guard reports what it stopped with StillUI.slotBlocked, and
   the module stops. Without a guard (a plain web page) every slot shows the
   app's own part, with a quiet note. */
// Where slot-frame.html is: beside this file (the classic build reads its own <script src>).
const KIT_BASE = import.meta.url;
let slotHost = null; // the declared host guard, or null
const liveSlots = new Set();
/** The host declares its guard (or takes it back with false); true when it counts.
    slotGuard() alone answers the declared guard, or null. */
function slotGuard(info) {
  if (info === undefined) return slotHost;
  // inner: the host sees a frame a module makes inside its own. A host with frames of its own (Firefox) has that in them.
  const own = typeof info?.frames?.open === 'function';
  const ok = !!info && info.navigation === true && info.permissions === true && (info.inner === true || own);
  slotHost = ok ? Object.freeze({ navigation: true, permissions: true, requests: info.requests === true, inner: true, host: String(info.host || 'host').slice(0, 40), ...(own ? { frames: info.frames } : {}) }) : null;
  for (const s of liveSlots) s.hostChanged();
  return ok;
}
// Focus nobody pressed or tabbed for goes back to the app. A screen reader sets it just so, and cannot be told
// from what a module gets the browser to do. So it may stay only while the computer says that one is there.
let readerThere = false;
/** The host: does the computer say that an assistive technology is running? Only true counts, and it may change
    at any time. Never told: no. The kit's guards tell it by themselves; a host with frames of its own has it as
    frames.reader. slotReader() alone answers. */
function slotReader(on) {
  if (on !== undefined) readerThere = on === true;
  return readerThere || slotHost?.frames?.reader === true;
}
/** The host guard stopped something a module's frame tried: { token, what }.
    The frame with that token stops; an unknown token stops every module. */
function slotBlocked(report = {}) {
  const token = typeof report.token === 'string' ? report.token : '';
  const what = String(report.what || 'blocked').slice(0, 200);
  const running = [...liveSlots].filter((s) => s.token());
  const hit = running.filter((s) => token && s.token() === token);
  for (const s of hit.length ? hit : running) s.blocked(what);
  return hit.length || running.length;
}
/** The host ended a process another module misused, and these modules' frames were in it
    ({ tokens }): each starts again in a new one. */
function slotLost({ tokens = [] } = {}) {
  const lost = [...liveSlots].filter((s) => tokens.includes(s.token()));
  for (const s of lost) s.again();
  return lost.length;
}
/** A module that never rests was taken out. Others may stand still with it: their frames are in its process, which
    ends once none is left in it, and until then a new module would land there too. Who does not answer now starts
    again, all together, in a new one. */
function freeOthers() {
  const silent = new Set([...liveSlots].filter((s) => s.token()));
  for (const s of silent) s.ask(() => silent.delete(s));
  setTimeout(() => {
    for (const s of silent) s.pause();
    setTimeout(() => { for (const s of silent) if (liveSlots.has(s)) s.again(); }, 500);
  }, 1000);
}
/** Several were not ready in time together: one of them may hold up the process they share, and nobody can say which.
    All are taken out, then started one after the other: who is late alone as well is the one that stops. */
async function oneByOne(late, trial = 0) {
  const rest = (ms) => new Promise((r) => setTimeout(r, ms));
  for (const s of late) s.pause(true);
  freeOthers(); // who was ready before stands still with them
  await rest(1600);
  for (const s of late) {
    if (!liveSlots.has(s)) continue;
    s.again(true);
    for (let i = 0; i < 40 && !s.token(); i++) await rest(50); // it takes a moment to be there
    for (let i = 0; i < 100 && s.starts(); i++) await rest(50);
    // On trial: as long as it takes to stand still again. Who does not waits for the others.
    for (const end = performance.now() + trial; s.token() && performance.now() < end;) { s.watch(); await rest(LOOK_MS); }
    if (!s.token()) { await rest(1600); if (trial) break; } // its process ends first, and freeOthers is done
    else if (trial) { s.pause(true); s.doubt = true; await rest(1600); }
  }
  if (trial) for (const s of late) if (liveSlots.has(s) && s.held()) s.again();
}
// Now and then every module is asked, also one that never has the keyboard: one that stands still would hold up a Tab
// on its way through the page and a whole core of the computer. Only while the page is in front.
const QUIET_MS = 5000;
let quietTimer = 0;
const askNowAndThen = () => { quietTimer ||= setInterval(() => { if (!liveSlots.size) { clearInterval(quietTimer); quietTimer = 0; } for (const s of liveSlots) s.watch(true); }, QUIET_MS); };
// What a guard or the frame reported, as the reason the module stopped.
const blockedWhy = (what) => (what === 'leave' || what === 'refresh' ? ['whyLeft']
  : what === 'frame' ? ['whyFrame']
  : what === 'password' ? ['whyPassword']
  : what === 'title' ? ['whyTitle']
  : what === 'process' ? ['whyHost']
  : what.startsWith('permission:') ? ['whyAsked', what.slice(11)]
  : /^(inline|eval|wasm-eval|trusted-types-sink)$/.test(what) ? ['whyCode'] : ['whyBlocked', what]);
// A frame's window posting to the app's window directly: the runtime never
// does, so it is a module going around the channel. Nobody else sees it.
const frameWindows = new WeakMap(); // contentWindow -> slot controller, kept after the frame goes
// Where the app's keyboard focus was, outside any module's frame, latest last,
// null where it was nowhere: a frame gives the keyboard back to there. Per document.
const focusTrails = new WeakMap();
// The last real Tab, in the app (from: null) or in a module's frame: focus may then walk into a frame, once.
// One Tab is one move, so it is spent as soon as focus has arrived somewhere.
const NEVER = -1e9;
let tab = { at: NEVER, from: null };
// How a module that has the keyboard is looked after: see look() in mount.
const LOOK_MS = 250, PRESS_LOOKS = 4, STUCK_LOOKS = 16;
const tabSpent = () => { tab = { at: NEVER, from: null }; };
// What showed a focus ring while it had the focus, or is written in: after a press in a module the keyboard goes back to such
// a part only. A button pressed with the mouse would be pressed again by the next Space.
const ringed = new WeakSet();
const noteRing = (t) => { if (t?.nodeType !== 1) return; if (t.matches(':focus-visible, input:not([type="button" i], [type="checkbox" i], [type="radio" i], [type="submit" i], [type="reset" i], [type="image" i], [type="file" i], [type="color" i], [type="range" i]), textarea, [contenteditable]:not([contenteditable="false" i])')) ringed.add(t); else ringed.delete(t); };
let giving = false; // the kit itself is giving focus back
const isSlotFrame = (t) => !!t?.classList?.contains('st-slot-frame');
// A slot may sit in another document than the kit (Still's window around its pages): each is watched once.
const focusSeen = new WeakSet();
function watchFocus(d) {
  if (!d || focusSeen.has(d)) return;
  focusSeen.add(d);
  const trail = [];
  focusTrails.set(d, trail);
  const seen = (t) => {
    if (t?.nodeType !== 1 || t === d.body || t === d.documentElement || isSlotFrame(t)) return;
    // Firefox's own marks between its toolbars hand a Tab on at once, maybe into the frame.
    if (t.localName === 'toolbartabstop') return;
    tabSpent();
    if (!giving) noteRing(t);
    for (const s of liveSlots) s.appFocused(d, trail, giving);
    if (trail.at(-1) === t) return;
    trail.push(t);
    while (trail.length > 8) trail.shift();
  };
  d.addEventListener('focusin', (e) => seen(e.target), true);
  // A window that is not in front gives no focus event when the app puts the caret in a
  // field; the caret itself still says so. Without it nobody knew where to give focus back.
  d.addEventListener('selectionchange', () => { if (d.activeElement !== trail.at(-1)) seen(d.activeElement); }, true);
  // Let go of, not gone: from here on the app has the keyboard with nothing in focus.
  // With a Tab into a frame of another process it is with nothing for a moment only: looked at again then.
  const letGo = (byTab) => { if (!inNothing(d) || !trail.length || !holdsFocus(trail.at(-1))) return; if (byTab && performance.now() - tab.at < 300) setTimeout(letGo, 150); else trail.push(null); };
  d.addEventListener('focusout', () => setTimeout(letGo, 0, true), true);
  d.addEventListener('keydown', (e) => {
    if (!e.isTrusted) return;
    if (d.activeElement === trail.at(-1)) setTimeout(() => { if (d.activeElement === trail.at(-1)) noteRing(d.activeElement); }, 0);
    if (e.key !== 'Tab') return;
    // el: where it started, in case it ends at a frame that stands still.
    const now = tab = { at: performance.now(), from: null, el: inNothing(d) ? tab.el : d.activeElement };
    for (const s of liveSlots) s.watch();
    setTimeout(() => { if (e.defaultPrevented && tab === now) tabSpent(); }, 0); // the app used it for something else
  }, true);
  seen(d.activeElement);
}
const inNothing = (d) => { const a = d.activeElement; return !a || a === d.body || a === d.documentElement; };
/** Can t have the focus now: still there, seen, not switched off. */
const holdsFocus = (t) => !!t?.isConnected && !t.matches(':disabled') && !t.closest('[inert]') && t.checkVisibility?.({ visibilityProperty: true }) !== false;
/** Where the app has the focus, or had it before a frame got it; null for nowhere. What went away since is dropped. */
function appFocus(d) {
  const trail = focusTrails.get(d), a = d.activeElement;
  while (trail.length && trail.at(-1) && !holdsFocus(trail.at(-1))) trail.pop();
  return trail.at(-1) || (!trail.length && !inNothing(d) && !isSlotFrame(a) ? a : null);
}
watchFocus(doc);
// Messages still on their way when the frame is gone arrive with no source
// and the opaque origin: those are swallowed too.
let slotsSeen = false;
if (doc) addEventListener('message', (e) => {
  const s = e.source && frameWindows.get(e.source);
  if (!s && !(slotsSeen && e.source === null && e.origin === 'null')) return;
  e.stopImmediatePropagation();
  s?.blocked('post');
}, true);
// Custom properties a module's frame gets, read live where the slot sits.
const KIT_VARS = ['--st-font', '--st-r', '--st-density', '--st-type', '--st-fill-hover', '--st-fill-press', '--st-tint', '--st-hairline', '--st-track', '--st-ring', '--st-field-ring', '--st-surface', '--st-lift', '--st-gap', '--st-control', '--st-edge-pad'];
let lookNames = null;
function slotLook(el) {
  if (!lookNames) {
    const still = StillPacks.validatePack(StillPacks.STILL_PACK, new Map(), { builtin: true }).pack;
    const vars = StillPacks.lookVars(StillPacks.resolveStack([{ pack: still, on: true }], { app: 'still' }).look);
    lookNames = [...new Set([...Object.values(vars).flatMap((b) => Object.keys(b)), ...KIT_VARS])];
  }
  const cs = el.ownerDocument.defaultView.getComputedStyle(el); // its own window's: this page may be in a frame that is not drawn
  const out = {};
  for (const n of lookNames) { const v = cs.getPropertyValue(n).trim(); if (v) out[n] = v; }
  const theme = el.closest('[data-still-theme]')?.dataset.stillTheme || doc.documentElement.dataset.stillTheme || 'oled';
  return { vars: out, theme };
}
// Still's font for a module's frame, which may load nothing by itself: read once, when the first module runs,
// from beside slot-frame.html (an app may name that file itself).
let inter = null;
const interFont = (frameUrl) => (inter ||= new Promise((resolve) => {
  const s = document.createElement('script');
  s.onload = s.onerror = async () => {
    s.remove();
    try {
      const zipped = Uint8Array.from(atob(globalThis.StillInterData), (c) => c.charCodeAt(0));
      const src = new Uint8Array(await new Response(new Blob([zipped]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
      resolve([{ family: 'Still Inter', faces: [{ weight: '100 900', src }] }]);
    } catch { resolve([]); } // no such file beside the kit: the system's font
  };
  s.src = new URL('fonts/inter-data.js', frameUrl).href;
  document.head.append(s);
}));
function slot(el, id, { packs, state = {}, actions = {}, fallback, frame, reducedMotion, onChange, unguarded } = {}) {
  const M = StillModules;
  const doc = el.ownerDocument, view = doc.defaultView; // the slot's own window
  const calm = view === window ? reduce : view.matchMedia('(prefers-reduced-motion: reduce)');
  watchFocus(doc);
  el.classList.add('st-slot');
  el.dataset.slot = id;
  el.dataset.mode ||= 'default';
  const own = el.querySelector(':scope > .st-slot-default') || h('<div class="st-slot-default"></div>');
  if (own.parentNode !== el) {
    if (fallback?.nodeType === 1) own.append(fallback);
    else if (typeof fallback === 'function') fallback(own);
    el.append(own);
  }
  const frameUrl = frame || new URL('slot-frame.html', KIT_BASE || doc.baseURI).href;
  let current = null; // { key, iframe, port, timer, packId, slot, ready, token, touchAt, steals }
  let lastState = state, gone = false, settle;
  let held = false, alone = false, starts = false; // see oneByOne
  const settled = new Promise((r) => { settle = r; });
  const motion = () => (reducedMotion != null ? !!reducedMotion : calm.matches);
  const show = (mode) => {
    el.dataset.mode = mode;
    own.inert = mode === 'module';
    settle?.(mode);
    onChange?.(mode);
  };

  function stop(why, { quiet = false } = {}) {
    const c = current;
    if (!c) return;
    current = null;
    starts = alone = false;
    clearTimeout(c.timer);
    try { c.port?.close(); } catch {}
    // A frame its host took away already leaves the focus with nothing.
    const hadFocus = doc.activeElement === c.iframe || (inNothing(doc) && (why?.[0] === 'whyFocus' || !!c.holds || !!c.check));
    c.shut?.();
    c.iframe.remove();
    if (hadFocus) appFocus(doc)?.focus({ preventScroll: true });
    show('default');
    if (!quiet) packs?.moduleStopped?.(c.packId, id, why);
    if (/^why(Stuck|Timeout)$/.test(why?.[0])) freeOthers();
  }
  async function mount(pick) {
    const key = `${pick.id}:${pick.fingerprint}`;
    // No host guard, no module: a frame could navigate away with what it shows.
    if (!slotHost && !unguarded?.(pick.id)) { show('default'); packs.moduleStopped(pick.id, id, ['whyHost']); return; }
    const files = packs.moduleFiles(pick.id, id);
    if (!files) { show('default'); return; }
    const fail = M.sourceProblem(pick.module.web, new TextEncoder().encode(files.source));
    if (fail) { show('default'); packs.moduleStopped(pick.id, id, ['whyLoad']); return; }
    const why = M.checkState(pick.slot, lastState);
    if (why) { console.error(`StillUI.slot ${id}: ${why}`); show('default'); return; }
    // Without the font in time (an app that does not ship it) the frame takes the system's.
    const [hash, still] = await Promise.all([M.policyHash(files.source), Promise.race([interFont(frameUrl), new Promise((r) => setTimeout(r, 1500, []))])]);
    if (gone || current) return;
    // A host with frames of its own (Firefox) makes it; elsewhere it is an iframe with
    // only scripts: no same origin, no forms, no popups, no top navigation, no downloads.
    const hostEvents = {}, tell = (name) => (...a) => hostEvents[name]?.(...a);
    const made = slotHost?.frames?.open({ doc, hosts: [...pick.module.hosts], on: { open: tell('open'), message: tell('message'), stop: tell('stop'), press: tell('press') } }) || null;
    const f = made ? made.el : doc.createElement('iframe');
    if (!made) {
      f.setAttribute('sandbox', M.FRAME_SANDBOX);
      f.setAttribute('allow', M.FRAME_ALLOW);
      f.setAttribute('referrerpolicy', 'no-referrer');
      f.setAttribute('credentialless', '');
    }
    f.classList.add('st-slot-frame');
    const label = `${pick.name}: ${M.slotTitle(new Map([[id, pick.slot]]), id, packs.words, packs.lang)}`;
    // On a browser element a title would be a tooltip.
    if (made) f.setAttribute('aria-label', label); else f.title = label;
    f.style.height = `${Math.max(pick.slot.area.minHeight, 0)}px`;
    // The token names this frame in the host guard's reports; the hosts let
    // the guard check requests itself. Both ride in the first address, which
    // the guard reads before any module code runs.
    const token = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');
    // holds: why the keyboard is in the frame ('press' while one lasts, 'text' after it in a field, 'tab',
    // 'app' for handle.focus()), '' when no reason counts. had: the same from before the app took it, with
    // where the app had it then (before).
    let reason = '';
    const c = { key, iframe: f, port: null, timer: 0, packId: pick.id, slot: pick.slot, ready: false, loads: 0, token, win: null,
      // pressed: the last press here is still the last thing the person did; outsideAt: focus set by the computer itself.
      // turn: which stay of the focus the frame spoke of last; unheard: looks in a row without an answer to a ping.
      get holds() { return reason; }, set holds(v) { if (v !== reason) c.heldAt = performance.now(); reason = v; grant(); },
      heldAt: NEVER, had: '', before: null, asks: null, leftAt: NEVER, down: false, pressed: false, touchAt: NEVER, textAt: NEVER, outsideAt: NEVER, soonAt: NEVER, focusOk: 0, askedAt: NEVER, notOutside: 0, takenAt: NEVER, broughtAt: NEVER, steals: 0, check: 0, turn: -1, unheard: 0, beat: 0, skipped: false, last: false, readyAt: 0, heardAt: 0 };
    current = c;
    starts = true;
    // The frame is deaf until it is told that the keyboard is its own, for this stay (a press inside it, it knows itself).
    const grant = () => { if (current === c && c.port && c.turn >= 0 && doc.activeElement === f && /^(text|tab|app)$/.test(c.holds)) c.port.postMessage({ v: M.MODULE_API, type: 'keys', turn: c.turn }); };
    // While it has the keyboard it has to answer: a module that never rests would leave Tab and Escape dead. Looks
    // are counted, not the clock, so a computer or an app that stood still itself is not held against it. After a
    // second without an answer a press on something that is no field is over; after four the module is.
    const look = () => {
      const has = doc.activeElement === f;
      if (current !== c || (!has && (!c.unheard || !inFront()))) { clearInterval(c.beat); c.beat = c.unheard = 0; return; }
      if (!c.unheard++) { ping(); return; }
      if (has) c.last = true;
      if (c.unheard > PRESS_LOOKS) {
        // Tab leads past it from here on, and one that ended at it goes back to where it started.
        if (!made && !c.skipped) { c.skipped = true; f.tabIndex = -1; }
        if (!has && inNothing(doc) && tab.el && holdsFocus(tab.el)) { const { el: from } = tab; tabSpent(); from.focus({ preventScroll: true, focusVisible: true }); }
        if (c.unheard === PRESS_LOOKS + 1) for (const s of liveSlots) s.watch();
      }
      if (c.unheard > STUCK_LOOKS) {
        // It may be another one that holds up the process they share: the one the person was in, else each is tried alone.
        const still = c.last || made ? [] : [...liveSlots].filter((s) => s.silent());
        if (still.some((s) => s.last())) return;
        if (still.length > 1 && !still.every((s) => s.doubt)) oneByOne(still, Math.min(12000, Math.max(...still.map((s) => s.ran())) + QUIET_MS + 1500));
        else stop(['whyStuck']);
        return;
      }
      if (c.unheard > PRESS_LOOKS && c.holds === 'press' && doc.activeElement === f) giveBack({ press: true });
    };
    // A window in the background is not asked. A Tab that ended at a frame that stands still may look like that.
    const inFront = () => !doc.hidden && (doc.hasFocus() || !!tab.el);
    const ping = () => c.port?.postMessage({ v: M.MODULE_API, type: 'ping' });
    c.watch = (quiet) => { if (c.ready && !(quiet && (made || !inFront()))) watch(); };
    const watch = () => { if (c.beat) return; c.beat = setInterval(look, LOOK_MS); c.unheard = 1; ping(); };
    // The frame may say so before the page itself knows: looked at again for a second, else nobody would ask what let it in.
    const arrives = (turn, more) => {
      if (current !== c || c.turn !== turn) return;
      if (doc.activeElement === f) { c.focusArrived(); grant(); } else if (more) setTimeout(arrives, 15, turn, more - 1);
    };
    const allowed = M.rateGate();
    // What a module says, whatever carried it here.
    const receive = (data) => {
      if (current !== c) return;
      if (!allowed()) { stop(['whyRate']); return; }
      // Text of 64 KB at most, checked before it is parsed.
      const r = M.checkFromModule(data, c.slot);
      if (!r.ok) { stop(r.why); return; }
      const m = r.msg;
      if (m.type === 'ready') { if (!c.ready) { c.ready = true; c.readyAt = c.heardAt = performance.now(); starts = alone = false; clearTimeout(c.timer); show('module'); } }
      else if (m.type === 'height') f.style.height = `${Math.max(m.px, c.slot.area.minHeight)}px`;
      else if (m.type === 'act') { try { actions[m.name]?.(m.args); } catch (err) { console.error(err); } }
      // The host's own word is there already, where it has one.
      else if (m.type === 'touch') { if (!made) touched(m.finger); }
      // From one module into the next no event reaches the app's page: this is how it hears of it.
      else if (m.type === 'here') {
        // The window was away and is back: a field from a press before that keeps the keyboard no longer.
        const back = m.turn !== c.turn && c.holds === 'text' && performance.now() - c.heldAt > 1000;
        c.turn = m.turn;
        // The keyboard went from one module's frame into another's: what let the other one have it counts no more.
        for (const s of liveSlots) s.elsewhere(c);
        if (back) { over(); giveBack({ press: true }); return; }
        grant(); watch(); setTimeout(arrives, 0, m.turn, 60);
      }
      else if (m.type === 'pong') { c.unheard = 0; c.last = false; c.heardAt = performance.now(); if (c.skipped) { c.skipped = false; f.removeAttribute('tabindex'); } c.answered?.(); }
      else if (m.type === 'rest') { c.turn = m.turn; rested(m.text); grant(); }
      else if (m.type === 'outside') fromOutside(m.soon);
      // Real keys, and none of them goes on to the app: Escape gives the keyboard back, the next one is the app's own.
      else if (m.type === 'key') { for (const s of liveSlots) s.notOutside(1000); if (m.key === 'Tab') tabbed(); else if (doc.activeElement === f) { over(); giveBack({ ring: true }); } }
      else if (m.type === 'error') stop(['whyThrew', m.message]);
      else if (m.type === 'blocked') stop(blockedWhy(m.message));
    };
    // A module has the keyboard only while a press lasts, when that ended in a field people write in, after a
    // Tab into it, after handle.focus(), and when a screen reader put it there. Else it goes back where the app had
    // it; after a press only to what is written in or showed a focus ring there, else to nothing.
    const giveBack = ({ taken = false, ring = false, press = false } = {}) => {
      c.holds = c.had = '';
      tabSpent();
      let back = appFocus(doc);
      if (back && press && !ringed.has(back)) { focusTrails.get(doc).push(null); back = null; }
      giving = true;
      try { back?.focus({ preventScroll: true, focusVisible: ring }); } finally { giving = false; }
      if (made) made.blur(); else if (doc.activeElement === f) f.blur();
      if (!taken) return;
      // Counted, unless a press turns out to be behind it: on a busy computer that is heard of later.
      c.steals++;
      c.takenAt = performance.now();
      if (c.steals >= 3) setTimeout(() => { if (current === c && c.steals >= 3) stop(['whyFocus']); }, 300);
    };
    const excuse = () => { if (performance.now() - c.takenAt < 1500) { c.steals--; c.takenAt = NEVER; } };
    c.excuse = excuse;
    // The person went on to something else: a press from before is no reason any more.
    const over = () => { c.pressed = false; c.touchAt = c.textAt = c.outsideAt = NEVER; };
    c.over = over;
    // Past the last or first thing of the page a Tab leaves the page with nothing, and where no other part of the window
    // takes the keyboard the keys still go to the frame it came from, which is deaf by then: the page takes it. Nobody
    // tells of it, so it is looked at. On the way into another frame it is with nothing for a moment too, so not at once.
    const pastTheEdge = (more, since = 0) => {
      if (current !== c || !more) return;
      const t = performance.now(), at = inNothing(doc) && !doc.hasFocus() ? since || t : 0;
      if (at && t - at > 100) { c.holds = ''; view.focus(); if (!doc.hasFocus()) away = true; return; }
      if (at || doc.activeElement === f) setTimeout(pastTheEdge, 15, more - 1, at);
    };
    // A Tab in here. Told after focus moved: then it is spent, and the frame it went into had a reason after all.
    const tabbed = () => {
      if (doc.activeElement === f) tab = { at: performance.now(), from: c };
      pastTheEdge(60);
      if (doc.activeElement === f) return;
      for (const s of liveSlots) s.byTab(c);
    };
    // Nothing in the frame asked for the focus it got, and nobody pressed: a screen reader or the like put it there.
    // Believed only while the computer says that there is one. soon: the browser itself moves it then, after a key or
    // when something opens or closes. That goes back as well, but is not held against a person's screen reader.
    const fromOutside = (soon) => {
      const t = performance.now();
      if (away || !slotReader()) return;
      if (soon || t < c.notOutside) { c.soonAt = t; return; }
      c.outsideAt = t;
      excuse();
    };
    // The frame's word for a press is not enough: the mouse has to be over the frame, as the app itself sees it, or to
    // have been a moment ago (a busy module tells of it late). A finger is never "over" anything and the app hears nothing
    // of one in there, so a touch or a pen is believed also without, on a computer that has a touch screen at all.
    const touched = (finger, more = 4) => {
      if (current !== c) return;
      if (f.matches(':hover') || performance.now() - c.leftAt < 5000 || (finger && view.navigator.maxTouchPoints > 0)) pressed();
      else if (more) setTimeout(touched, 15, finger, more - 1);
    };
    f.addEventListener('pointerleave', (e) => { if (e.isTrusted) c.leftAt = performance.now(); });
    const pressed = () => {
      c.touchAt = performance.now();
      c.down = c.pressed = true;
      excuse();
      watch();
      if (doc.activeElement === f) c.holds = 'press';
    };
    const rested = (text) => {
      c.down = false;
      if (!c.pressed && !c.had) return; // the person is in the app again: the field it shows now came too late
      c.textAt = text && c.pressed ? performance.now() : NEVER; // may be heard before the focus itself
      excuse();
      if (doc.activeElement === f) { if (!text) giveBack({ press: true }); else if (c.pressed) c.holds = 'text'; }
      // The press opened something of the app's, which has the keyboard now.
      else if (c.had) c.had = text ? 'text' : '';
    };
    const readyBy = () => { clearTimeout(c.timer); c.timer = setTimeout(() => {
      if (current !== c || c.ready) return;
      const late = made || alone ? [] : [...liveSlots].filter((s) => s.starts());
      if (late.length > 1) oneByOne(late); else stop(['whyTimeout']);
    }, M.MODULE_LIMITS.ready); };
    // The font of the pack in use goes along with the look, each time it is another.
    let sent = null;
    c.newFonts = () => { const now = packs.fontData?.(); if (!now || now === sent) return {}; sent = now; return { fonts: now }; };
    // The first message: the module, its policy and everything it may know.
    const firstMessage = () => {
      watchNear();
      const firstLook = slotLook(el);
      lastLook = JSON.stringify(firstLook);
      f.style.colorScheme = firstLook.theme === 'light' ? 'light' : 'dark';
      return {
        v: M.MODULE_API, type: 'init', lang: packs.lang || 'en',
        slot: { id, version: c.slot.version, area: c.slot.area },
        policy: M.modulePolicy({ hash, hosts: pick.module.hosts, wasm: pick.module.wasm.length > 0 }),
        source: files.source, css: files.css, assets: files.assets, wasm: files.wasm,
        state: lastState, look: firstLook, motion: { reduced: motion() },
        fonts: [...still, ...(c.newFonts().fonts || [])],
      };
    };
    if (made) {
      // The host's frame: a page with a process of its own. It answers once that is sealed and empty.
      c.shut = () => made.close();
      c.port = { postMessage: (m) => made.post(m), close: () => {} };
      hostEvents.open = () => { if (current !== c) return; readyBy(); made.post(firstMessage()); };
      hostEvents.message = receive;
      hostEvents.press = () => { if (current === c) pressed(); };
      hostEvents.stop = (why, what) => { if (current === c) stop(why || blockedWhy(what)); };
    } else {
      readyBy();
      f.addEventListener('error', () => { if (current === c) stop(['whyLoad']); });
      f.addEventListener('load', () => {
        if (current !== c) return;
        // A second load is the frame going somewhere else: it never comes back.
        if (++c.loads > 1) { stop(['whyLeft']); return; }
        const ch = new MessageChannel();
        c.port = ch.port1;
        c.win = f.contentWindow;
        slotsSeen = true;
        frameWindows.set(c.win, { blocked: (what) => { if (current === c) stop(['whyMessage', 'posted around the channel']); void what; } });
        ch.port1.onmessage = (e) => receive(e.data);
        const first = firstMessage();
        f.contentWindow.postMessage({ still: 'slot', v: M.MODULE_API }, '*', [ch.port2]);
        ch.port1.postMessage(first);
      });
    }
    // Keyboard focus comes in only after a real press inside the frame, a Tab
    // from the app, or handle.focus(). Taken any other way it goes back where
    // it was; the third time the module stops. What the app itself puts there
    // (a question that closes gives focus back to where it was) is no such
    // taking: it stays when the module had it for good, else it goes back too.
    c.giveBack = giveBack;
    const intoFrame = f.focus;
    f.focus = (...a) => { c.askedAt = performance.now(); return intoFrame.apply(f, a); };
    c.focusArrived = () => {
      const t = performance.now();
      if (current !== c) return;
      watch();
      if (c.check) return; // one arrival, told by two events
      if (t < c.focusOk) { c.holds = 'app'; return; }
      if (t - c.askedAt < 300) {
        c.askedAt = NEVER;
        c.notOutside = Math.max(c.notOutside, t + 1000);
        if (/^(text|tab|app)$/.test(c.had)) { c.holds = c.had; return; }
        // Back to before that question, not to its button, which may still be fading.
        const trail = focusTrails.get(doc);
        if (c.before) { trail.length = 0; trail.push(...c.before); }
        c.before = null;
        c.check = setTimeout(() => { c.check = 0; if (current === c && doc.activeElement === f && !c.down) giveBack({ press: true }); }, 0);
        return;
      }
      // A Tab in this very module is no reason to come back into it. It is not held against it when the app
      // had nothing else to go to: then the next Tab comes in again.
      const own = t - tab.at < 600 && tab.from === c;
      if (t - tab.at < 600 && !own) { c.holds = 'tab'; tabSpent(); return; }
      if (c.holds) return;
      // The app's own field went away under the focus, and the browser itself put it back here.
      const last = focusTrails.get(doc).at(-1), lost = !!last && !holdsFocus(last);
      if (lost) appFocus(doc);
      c.check = setTimeout(() => {
        c.check = 0;
        if (current !== c || c.holds) return;
        if (Math.abs(c.touchAt - t) < 800) {
          if (doc.activeElement !== f) return;
          c.holds = performance.now() - c.textAt < 800 ? 'text' : 'press';
          if (!c.down) setTimeout(() => { if (current === c && c.holds === 'press' && !c.down && doc.activeElement === f) giveBack({ press: true }); }, 300);
        } else if (c.outsideAt > t - 150 && performance.now() > c.notOutside && !lost) { if (doc.activeElement === f) c.holds = 'tab'; }
        else if (doc.activeElement === f || inNothing(doc)) giveBack({ taken: !lost && !own && c.soonAt <= t - 150 && Math.abs(t - c.broughtAt) > 300 });
        else if (!lost) { c.takenAt = t; if (++c.steals >= 3) stop(['whyFocus']); }
      }, 100);
    };
    f.addEventListener('focus', c.focusArrived);
    // Gone to nothing (a Tab past the end of the page): what let it in counts no more.
    f.addEventListener('blur', () => setTimeout(() => { if (current === c && doc.hasFocus() && inNothing(doc)) c.holds = ''; }, 0));
    if (made) { el.append(f); made.start(); return; }
    const hosts = pick.module.hosts.join(',');
    f.name = `still-slot-${token}`;
    f.src = `${frameUrl}#still=${token}${hosts ? `&hosts=${encodeURIComponent(hosts)}` : ''}`;
    el.append(f);
  }
  // Focus moving into a frame in another process shows here only as the
  // window's blur, with the frame as the active element.
  // away: the window is not in front. What a module took meanwhile looks, on the way back, as if the computer had set it.
  // stolen: it was the module itself that took the focus out of the page.
  let away = !doc.hasFocus(), stolen = false;
  const onBlur = (e) => { if (e.target === view) setTimeout(() => {
    if (!doc.hasFocus()) away = true;
    stolen = !!current && doc.activeElement === current.iframe;
    if (stolen) current.focusArrived?.();
  }, 0); };
  // A module can take focus while the app's window is in the background,
  // where no focus event reaches the app. When the window comes back with
  // the frame focused and no press inside it, focus goes back where it was.
  const onWinFocus = (e) => {
    if (e.target !== view) return;
    // A Tab from another part of the window can land in the frame at once: it goes back, but the module did not take it.
    if (away && current && doc.activeElement !== current.iframe && (!stolen || current.holds)) current.broughtAt = performance.now();
    setTimeout(() => {
      const c = current;
      if (c && away) { c.notOutside = Math.max(c.notOutside, performance.now() + 500); c.outsideAt = NEVER; }
      away = false;
      if (c && inNothing(doc)) c.holds = ''; // it let go
      if (!c || c.check || doc.activeElement !== c.iframe || c.holds || performance.now() - c.touchAt < 800) return;
      c.giveBack?.({ taken: true });
    }, 120);
  };
  // A press on the app that moves no focus (a film, a bar that keeps the caret): the keys are the app's again.
  const onPress = (e) => {
    if (!e.isTrusted || e.target === current?.iframe) return;
    const at = performance.now();
    if (current) current.over?.();
    setTimeout(() => { const c = current; if (!c) return; if (doc.activeElement !== c.iframe) c.holds = ''; else if (c.touchAt < at) c.giveBack?.({ press: true }); }, 0);
  };
  // The app asked something in a dialog while the module had the keyboard. The browser leaves the focus in what is gone.
  const onClose = (e) => {
    const c = current;
    if (!c?.asks || c.asks !== e.target) return;
    c.asks = null;
    if (/^(text|tab|app)$/.test(c.had) && (inNothing(doc) || e.target.contains(doc.activeElement))) c.iframe.focus({ preventScroll: true });
  };
  doc.addEventListener('close', onClose, true);
  doc.addEventListener('pointerdown', onPress, true);
  view.addEventListener('blur', onBlur, true);
  view.addEventListener('focus', onWinFocus, true);
  // What should fill the slot now; a change of pack or fingerprint remounts.
  function refresh() {
    if (gone || held) return;
    const pick = packs?.slotModule?.(id) || null;
    const key = pick ? `${pick.id}:${pick.fingerprint}` : null;
    if (current && current.key === key) return;
    if (current) stop(null, { quiet: true });
    if (pick) mount(pick); else show('default');
  }
  // Look, theme and reduced motion follow the app, once a frame.
  let lookTimer = 0, lastLook = '';
  const sendLook = () => {
    lookTimer = 0;
    if (!current?.port) return;
    const l = slotLook(el);
    const s = JSON.stringify(l);
    const more = current.newFonts();
    if (s !== lastLook || more.fonts) { lastLook = s; current.iframe.style.colorScheme = l.theme === 'light' ? 'light' : 'dark'; current.port.postMessage({ v: M.MODULE_API, type: 'look', look: l, ...more }); }
  };
  const lookSoon = () => { if (!lookTimer) lookTimer = view.requestAnimationFrame(sendLook); };
  const LOOKS = { attributes: true, attributeFilter: ['data-still-theme', 'class', 'style'] };
  const mo = new MutationObserver(lookSoon);
  mo.observe(doc.documentElement, LOOKS);
  // Colours may also come from what the slot sits in: quiet text on a pack's picture has one of its own,
  // worked out when the picture is there. Such a part may move as well, so this waits until it is still.
  let nearTimer = 0;
  const near = new MutationObserver(() => { clearTimeout(nearTimer); nearTimer = setTimeout(lookSoon, 80); });
  const watchNear = () => { near.disconnect(); for (let p = el; p && p !== doc.documentElement; p = p.parentElement || p.getRootNode().host) near.observe(p, LOOKS); };
  const onMotion = () => current?.port?.postMessage({ v: M.MODULE_API, type: 'motion', reduced: motion() });
  calm.addEventListener?.('change', onMotion);
  // Colours that follow the system's light or dark change without a change in the page.
  const dusk = view.matchMedia('(prefers-color-scheme: dark)');
  dusk.addEventListener?.('change', lookSoon);
  // A slot whose element left the page lets go of the engine by itself.
  let seen = false;
  const off = packs?.on?.((d) => {
    if (el.isConnected) seen = true;
    else if (seen) { handle.destroy(); return; }
    if (d.changed.includes('modules') || d.changed.includes('list')) refresh();
    if (d.changed.includes('look')) lookSoon();
  });
  // What the host guard talks to.
  const controller = {
    token: () => current?.token || '',
    blocked: (what) => { if (current) stop(blockedWhy(what)); },
    again: (by = false) => { held = false; stop(null, { quiet: true }); alone = by; refresh(); },
    pause: (on = false) => { held = on; stop(null, { quiet: true }); },
    starts: () => starts,
    held: () => held,
    // Asked whether it still answers; quiet: only while the page is in front. silent: it has not for a second. last: the
    // person was in it when it stood still. doubt: tried on its own before, and nothing was found. ran: how long it went before.
    watch: (quiet) => current?.watch?.(quiet),
    silent: () => !!current && current.unheard > PRESS_LOOKS,
    doubt: false,
    last: () => !!current?.last,
    ran: () => (current ? current.heardAt - current.readyAt : 0),
    ask: (then) => { const c = current; if (c?.port) { c.unheard = 0; c.answered = then; c.port.postMessage({ v: M.MODULE_API, type: 'ping' }); } },
    // The app's own element took focus: the next focus in the frame must come in a way the app allows again.
    // back: the kit put it there itself, so a press in the module goes on counting (it may open a field a moment later).
    appFocused: (d, trail, back) => { const c = current; if (!c || d !== doc) return; if (!back) c.over?.(); if (c.holds || c.down) { c.had = c.holds || 'press'; c.before = [...trail]; c.asks = d.activeElement?.closest?.('dialog:modal') || null; } c.holds = ''; },
    elsewhere: (into) => { const c = current; if (c && c !== into) { c.over?.(); c.holds = c.had = ''; c.asks = null; } },
    // For a moment focus that nobody asked for is no screen reader's: a key was pressed.
    notOutside: (ms) => { const c = current; if (c) c.notOutside = Math.max(c.notOutside, performance.now() + ms); },
    // A Tab in another module, told late: it is why focus came in here.
    byTab: (from) => { const c = current; if (!c || c === from) return; if (c.check && doc.activeElement === c.iframe) { clearTimeout(c.check); c.check = 0; c.holds = 'tab'; } else c.excuse?.(); },
    hostChanged: () => { packs?.moduleHostReady?.(); if (!slotHost && current && !unguarded?.(current.packId)) stop(null, { quiet: true }); refresh(); },
  };
  liveSlots.add(controller);
  askNowAndThen();
  refresh();
  const handle = {
    el,
    /** 'module' or 'default'. */
    get mode() { return el.dataset.mode; },
    /** Settles with the first mode shown: 'module' once ready, or 'default'. */
    ready: settled,
    /** New state for the slot: checked against its schema, then handed over. */
    update(next) {
      const slotDef = packs?.slots?.get(id);
      const why = slotDef && M.checkState(slotDef, next);
      if (why) { console.error(`StillUI.slot ${id}: ${why}`); return false; }
      lastState = next;
      current?.port?.postMessage({ v: M.MODULE_API, type: 'state', state: next });
      return true;
    },
    /** Keyboard focus into the slot: the module's first control, or the app's part. */
    focus() {
      if (current?.ready) { current.focusOk = performance.now() + 600; current.holds = 'app'; current.iframe.focus(); current.port.postMessage({ v: M.MODULE_API, type: 'focus', from: 'start' }); }
      else (own.querySelector('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])') || own).focus?.();
    },
    /** The app's motion setting, when it has its own. */
    setReducedMotion(on) { reducedMotion = on; onMotion(); },
    refresh,
    destroy() {
      gone = true;
      off?.();
      mo.disconnect();
      near.disconnect();
      clearTimeout(nearTimer);
      calm.removeEventListener?.('change', onMotion);
      dusk.removeEventListener?.('change', lookSoon);
      doc.removeEventListener('pointerdown', onPress, true); doc.removeEventListener('close', onClose, true);
      view.removeEventListener('blur', onBlur, true);
      view.removeEventListener('focus', onWinFocus, true);
      liveSlots.delete(controller);
      stop(null, { quiet: true });
    },
  };
  return handle;
}

/** Reads a token from the live CSS (after an app overrides it) or TOKENS. */
function cssVar(name, el = doc?.documentElement) {
  return el ? getComputedStyle(el).getPropertyValue(name.startsWith('--') ? name : `--${name}`).trim() : '';
}

export const StillUI = Object.freeze({
  TOKENS,
  theme,
  toast,
  toastInset,
  menu,
  menuGlide,
  contextMenu,
  fieldMenu,
  switchRow,
  chipsRow,
  sliderRow,
  colorRow,
  colorSheet,
  ask,
  listRow,
  pickRow,
  reorder,
  segments,
  views,
  grabSwitch,
  actionRow,
  infoRow,
  updateRow,
  updateState,
  themePicker,
  settings,
  settingsPage,
  settingsWords,
  num,
  sinceWords,
  seam,
  showScroll,
  quietScroll,
  searchClear,
  searchTyping,
  sheet,
  whatsNew,
  rowSwipe,
  windowControls,
  windowSize,
  topBand,
  icon,
  iconInner,
  playPause,
  setPlayPause,
  setIcons,
  trusted,
  ICONS,
  ICON_NAMES,
  autoPhone,
  haptic,
  setHaptics: (on) => { hapticsOn = !!on; },
  setHapticHandler: (fn) => { nativeHaptic = typeof fn === 'function' ? fn : null; },
  /** The six moments: play(moment) for an app's own place, quietWhen(fn) while the app itself plays, quietFrom(watch) for the computer's Do Not Disturb and media. */
  sounds: Object.freeze({ play: playSound, quietWhen: (fn) => { quietFn = typeof fn === 'function' ? fn : null; }, quietFrom }),
  spring,
  stretch,
  rubber,
  drag,
  cssVar,
  reducedMotion: () => reduce.matches,
  /** Live: a pack's look retunes them in place. Read them when you animate, never copy them at the start. */
  springs: SPRINGS,
  durations: D,
  easings: EASE,
  shape: SHAPE,
  /** Still packs: create(opts) is the engine with the kit kept in step;
      the rest is still-packs.js (validatePack, resolveStack, readZip, ...). */
  packs: Object.freeze({ ...StillPacks, create: createPacksUI }),
  packsRow,
  packsPage,
  /** What a pack brings besides values (packs on the page, above). */
  background,
  cover,
  logo,
  layoutGroup,
  gesturesGroup,
  gestures,
  keys,
  /** A part a pack's module may replace (contracts/slots.json): the module in its sealed frame, or the app's own part. */
  slot,
  /** The host declares its guard: slotGuard({ navigation: true, permissions: true, inner: true, host }). Modules run only after it. */
  slotGuard,
  /** The host guard stopped something a frame tried: slotBlocked({ token, what }). */
  slotBlocked,
  /** The host ended a process and these modules lost their frames with it: slotLost({ tokens }) starts them again. */
  slotLost,
  /** The host: does the computer say that an assistive technology (a screen reader) is running? Never told: no. See slotReader above. */
  slotReader,
  /** The review sheet before a pack's modules run on this device. */
  moduleReview,
  /** still-modules.js: the slot contract, module checks, the frame's policy and message schemas. */
  modules: StillModules,
  /** Devices: Home, Connect and the connected devices (plans/HOME-SYNC.md). */
  devices,
  devicesGroup,
  syncWords,
  qtSyncHost,
  qtMarketFetch,
  qtQuiet,
});
if (typeof window !== 'undefined') window.StillUI = StillUI;
export { TOKENS, icon, iconInner, playPause, setPlayPause, setIcons, ICONS, ICON_NAMES };
export default StillUI;

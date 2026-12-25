// Electron's main process: what every desktop Still app's window does the same way
// (DESIGN.md, The window). The Qt twin is still_shell_qt.py. Each function stands alone:
//
//   const Shell = require('./vendor/still/still-shell.cjs');   // an ESM main: createRequire(import.meta.url)(...)
//
//   if (process.env.STILL_PROFILE) app.setPath('userData', process.env.STILL_PROFILE);
//   const first = Shell.oneInstance({ onStart: ({ args }) => openFiles(args) });   // after setPath
//   Shell.windowMenu();
//   Shell.serveEdit();
//   if (first) app.whenReady().then(() => {
//     const kept = Shell.keepWindow({ width: 1120, height: 720, minWidth: 380, minHeight: 480 });
//     const win = new BrowserWindow({ ...kept.options, frame: false, show: false, backgroundColor: Shell.canvas(prefs().theme), ... });
//     kept.follow(win);
//     look = Shell.firstLook(win, () => prefs().theme);   // look.update() when the person picked another theme
//     Shell.keepZoom(win);
//     win.loadFile(...);                                  // after firstLook and keepZoom
//     win.once('ready-to-show', () => kept.show(win));
//   });
//
// The app's preload adds one line for the menu in text fields (StillUI.fieldMenu):
//   edit: (command) => ipcRenderer.send('still:edit', command),
//
// Kept are the size, maximized and the zoom in <userData>/still-window.json: this device's
// own, never synced. userData is also the key of "one instance", so a test with a profile
// of its own never meets the person's window.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const el = () => require('electron');

/* ------------------------------------------------- kept on this device */
const file = () => path.join(el().app.getPath('userData'), 'still-window.json');
function kept() {
  try { const k = JSON.parse(fs.readFileSync(file(), 'utf8')); return k && typeof k === 'object' ? k : {}; } catch { return {}; }
}
function keep(changed) {
  const was = kept(), next = { ...was, ...changed };
  if (JSON.stringify(was) === JSON.stringify(next)) return;
  try {
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    fs.writeFileSync(`${file()}.new`, JSON.stringify(next));
    fs.renameSync(`${file()}.new`, file()); // whole or not at all
  } catch (e) { console.warn('window: its size was not kept', e.message); }
}

/* ------------------------------------------------------- one instance */
/** What a start was given: files, --like, ... Without Electron's own path and the app's (electron . file). */
function startArgs(argv = process.argv, dev = process.defaultApp) {
  const app = dev ? argv.findIndex((a, i) => i > 0 && !a.startsWith('-')) : 0;
  return argv.slice(app + 1);
}
/** Brings a window forward. A launcher's activation token (Wayland) comes along by itself: Electron hands it over with the second start. */
function showWindow(win) {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}
/** One window: a second start shows the one that is there and ends. True: this start goes on.
    onStart({ args, cwd }): what the second start was given; false leaves the window where it is
    (a media key). Call it once, after setPath('userData'). off: every start goes on. */
function oneInstance({ onStart, off = false } = {}) {
  const { app, BrowserWindow } = el();
  if (off) return true;
  // Chromium sorts and adds to the arguments it hands over, so they go along as they are, unless
  // they are long: its message holds 32 KB.
  const args = startArgs(), mine = JSON.stringify(args).length < 8000 ? { args } : {};
  if (!app.requestSingleInstanceLock(mine)) { app.exit(0); return false; }
  app.on('second-instance', (_e, argv, cwd, given) => {
    const args = (Array.isArray(given?.args) ? given.args : startArgs(argv)).filter((a) => typeof a === 'string');
    if (onStart?.({ args, cwd }) !== false) showWindow(BrowserWindow.getAllWindows()[0]);
  });
  return true;
}

/* -------------------------------------------------- size and maximized */
// A screenshot or a test says its size or has a profile of its own: it gets the size the app names.
const fixed = (env = process.env) => !!(env.STILL_WIDTH || env.STILL_HEIGHT || env.STILL_PROFILE);
const AFTER_MS = 400;
/** The window's size and maximized, kept on this device. The size named here is the first start's.
    options: for new BrowserWindow. follow(win): keeps what the person changes, a moment after it
    and when the window closes. show(win): shows it, maximized when it was. off: nothing is read or kept. */
function keepWindow({ width, height, minWidth = 0, minHeight = 0, off = fixed() } = {}) {
  const was = off ? {} : kept();
  const size = (v, usual, min, room) => Math.round(Math.max(min, Math.min(Number.isFinite(v) && v > 0 ? v : usual, room)));
  // The biggest screen there is now: a size from one that was unplugged comes back to what fits.
  // Without a display Chromium names one of 1 by 1, which says nothing.
  const areas = off ? [] : el().screen.getAllDisplays().map((d) => d.workAreaSize).filter((a) => a.width > 1 && a.height > 1);
  const room = areas.sort((a, b) => b.width * b.height - a.width * a.height)[0] || { width: Infinity, height: Infinity };
  const options = { width: size(was.width, width, minWidth, room.width), height: size(was.height, height, minHeight, room.height), minWidth, minHeight };
  let maximize = !!was.maximized; // not done yet: a window that starts put away stays maximized until it is shown
  return {
    options,
    maximized: maximize,
    follow(win) {
      if (off) return;
      let timer = 0;
      // Looked at a moment later: while a window grows to the whole screen it does not say so yet.
      const note = () => {
        clearTimeout(timer);
        if (win.isDestroyed() || win.isFullScreen()) return;
        // On Wayland a window that was minimized once says so for good: the focus tells that it is back.
        const minimized = win.isMinimized(), maximized = win.isMaximized();
        if (minimized && !win.isFocused()) return;
        const { width: w, height: h } = win.getNormalBounds();
        keep({ ...(maximized ? {} : { width: w, height: h }), ...(minimized ? {} : { maximized: maximized || maximize }) });
      };
      for (const e of ['resize', 'maximize', 'unmaximize']) win.on(e, () => { clearTimeout(timer); timer = setTimeout(note, AFTER_MS); });
      win.on('close', note);
    },
    show(win) {
      if (win.isDestroyed()) return;
      if (maximize) win.maximize();
      maximize = false;
      win.show();
    },
  };
}

/* -------------------------------------------------- keys of the window */
/** The window's keys, as a menu nobody sees: the edit keys, F11, Ctrl+M, Ctrl+W and Ctrl+Q. Without it
    Electron brings a menu of its own, where Ctrl+R loads the app again and throws away what is open.
    devtools: reload and developer tools too, only for a start that asks (--devtools). Before the first window. */
function windowMenu({ devtools = process.argv.includes('--devtools') } = {}) {
  const { app, Menu } = el();
  const menu = Menu.buildFromTemplate([
    { label: 'Edit', submenu: ['undo', 'redo', 'cut', 'copy', 'paste', 'pasteAndMatchStyle', 'selectAll'].map((role) => ({ role })) },
    { label: 'Window', submenu: [
      { role: 'togglefullscreen' },
      { role: 'minimize' },
      { role: 'close' },
      { role: 'quit', accelerator: 'CommandOrControl+Q' },
      ...(devtools ? ['reload', 'forceReload', 'toggleDevTools'].map((role) => ({ role })) : []),
    ] },
  ]);
  Menu.setApplicationMenu(menu);
  // Only the keys: also a window with a frame shows no bar.
  app.on('browser-window-created', (_e, win) => win.setMenuBarVisibility(false));
  return menu;
}

/* ------------------------------------ the page before it is drawn, zoom */
const pages = new WeakMap(); // webContents -> { theme: () => choice, zoom: () => factor }
const prepared = new WeakSet();
let answering = false;
/** still-shell.preload.cjs asks at every load, before anything of the page is there. */
function prepare(win) {
  const wc = win.webContents;
  if (!answering) {
    answering = true;
    el().ipcMain.on('still-shell:start', (e) => { const p = pages.get(e.sender); e.returnValue = p ? { theme: p.theme?.(), zoom: p.zoom?.() } : null; });
  }
  if (!prepared.has(wc.session)) {
    prepared.add(wc.session);
    wc.session.registerPreloadScript({ type: 'frame', id: 'still-shell', filePath: path.join(__dirname, 'still-shell.preload.cjs') });
  }
  if (!pages.has(wc)) pages.set(wc, {});
  return pages.get(wc);
}

let colors = null;
/** The canvas colour of a choice (system, light, dark, oled), from the kit's tokens: the window's
    backgroundColor, so no theme flashes another one's. System follows the computer. */
function canvas(choice) {
  if (!colors) {
    const js = fs.readFileSync(path.join(__dirname, 'still-tokens.js'), 'utf8');
    colors = JSON.parse(js.slice(js.indexOf('Object.freeze(') + 14, js.lastIndexOf(');'))).colors;
  }
  const theme = choice === 'system' ? (el().nativeTheme.shouldUseDarkColors ? 'dark' : 'light') : choice;
  return (colors[theme] || colors.oled)['still-canvas'];
}
/** The first frame in the person's theme: the window's colour, and data-still-theme before the page
    is drawn. choice(): the app's stored choice, asked at every load; without it the page keeps its own
    (localStorage still-theme) and only the attribute comes early. update(): the person chose another one. */
function firstLook(win, choice) {
  prepare(win).theme = () => choice?.() ?? null;
  const paint = () => { if (choice && !win.isDestroyed()) win.setBackgroundColor(canvas(choice())); };
  const { nativeTheme } = el();
  nativeTheme.on('updated', paint);
  win.on('closed', () => nativeTheme.off('updated', paint));
  paint();
  return { update: paint };
}

// Still Music's steps, 67 to 200 %, and its keys: "=" is the plus key without Shift, "#" is where a German keyboard has it.
const STEPS = [.67, .75, .8, .9, 1, 1.1, 1.25, 1.5, 1.75, 2];
const ZOOM_KEYS = { '+': 1, '=': 1, '-': -1, _: -1, 0: 0, '#': 0 };
const stepOf = (size) => (STEPS.includes(size) ? size : 1);
/** Ctrl with plus and minus sizes the window, Ctrl+0 is 100 % again. Kept on this device and put back
    before every load. base: the app's own scale, always times it (Still Music: 13/14). The kit says the
    new size in a toast (StillUI.windowSize) unless onSize(percent) does it. Ctrl+wheel stays the page's.
    The page sets the zoom, not webContents.setZoomFactor: Chromium keeps that one per address, and a
    file's address has its #/route in it, so the window would change size from page to page. */
function keepZoom(win, { base = 1, onSize } = {}) {
  const wc = win.webContents;
  let size = stepOf(kept().zoom);
  prepare(win).zoom = () => base * size;
  const set = (to) => {
    size = stepOf(to);
    keep({ zoom: size });
    wc.send('still-shell:zoom', base * size);
    const percent = Math.round(size * 100);
    if (onSize) onSize(percent);
    else wc.executeJavaScript(`window.StillUI?.windowSize?.(${percent})`).catch(() => {});
  };
  const step = (by) => set(by ? STEPS[Math.max(0, Math.min(STEPS.length - 1, STEPS.indexOf(size) + by))] : 1);
  wc.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown' || !(input.control || input.meta) || input.alt || !Object.hasOwn(ZOOM_KEYS, input.key)) return;
    e.preventDefault();
    step(ZOOM_KEYS[input.key]);
  });
  return { set, step, get size() { return size; } };
}

/* ------------------------------------------------- edit commands */
const EDIT = ['cut', 'copy', 'paste', 'selectAll', 'undo', 'redo'];
/** One of the fixed edit commands, in the field that has the focus. What the clipboard holds never goes through here. */
function edit(wc, command) {
  if (!EDIT.includes(command)) return false;
  wc[command]();
  return true;
}
/** The channel 'still:edit' (StillUI.fieldMenu), from the app's own page only, never a frame in it. */
function serveEdit() {
  el().ipcMain.on('still:edit', (e, command) => { if (!e.senderFrame?.parent) edit(e.sender, command); });
}

module.exports = { oneInstance, showWindow, startArgs, keepWindow, windowMenu, canvas, firstLook, keepZoom, edit, serveEdit, STEPS };

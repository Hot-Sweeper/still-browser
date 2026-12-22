// Electron's main process: the host guard pack modules need (plans/PACK-FORMAT.md, Safety).
//
// A pack's module runs in slot-frame.html inside <iframe sandbox="allow-scripts">
// (StillUI.slot). The sandbox stops top navigation, popups and forms, and the
// content policy stops requests to undeclared hosts, but a web page cannot stop
// a frame from navigating itself (location.href, a meta refresh), which could
// carry what the slot shows to another address. So StillUI.slot runs no module
// until the host declares this guard, and the guard:
//
//   - stops every navigation of a slot frame after its first load,
//   - denies slot frames every permission (notifications, camera, microphone,
//     MIDI, devices, ...), and media device listing,
//   - checks the requests a slot frame makes against the hosts its module
//     declared (request(details), for the app's own onBeforeRequest),
//   - ends a module that makes a frame inside its own, however it was made: such
//     a frame has a window of its own, where WebRTC and the rest are back. Its
//     process is killed as soon as Chromium makes the frame, before anything can
//     load in it; other modules that shared the process start again
//     (StillUI.slotLost). A module therefore runs only in a process the app's
//     own page is not in, which is what Chromium does with sandboxed frames,
//   - keeps WebRTC in the whole window off UDP ('disable_non_proxied_udp'; it
//     could still open TCP connections and look names up, so that is a second
//     fence and not the first). No Still app uses WebRTC; one that does passes
//     { webrtc: true },
//   - tells the page what it stopped (StillUI.slotBlocked), so the module stops,
//   - declares itself to every page it guards (StillUI.slotGuard),
//   - tells every page whether Electron knows of a screen reader
//     (app.accessibilitySupportEnabled), at the start and when that changes
//     (StillUI.slotReader): only then may focus stay in a module that nobody
//     pressed or tabbed into.
//
// One call in the main process, before any window opens:
//
//   const { guardApp } = require('./vendor/still/slot-guard.cjs');
//   const guard = guardApp(app);
//   // If the app has its own webRequest.onBeforeRequest, ask the guard first:
//   //   session.webRequest.onBeforeRequest((d, cb) => cb({ cancel: guard.request(d) || mine(d) }));
//   // Otherwise guardApp(app, { requests: true }) installs one.
//
// guardApp covers every session and every web contents the app creates.
// Permission handlers replace the session's own; pass the app's as
// { permissionRequest, permissionCheck } and they answer for everything that
// is not a slot frame. Without them other frames keep Electron's default.
//
// Qt WebEngine: slot_guard_qt.py (PySide6) and slot_guard_qt.h (C++).
// Firefox (the Still browser): slot-guard-firefox.sys.mjs.
'use strict';

const FRAME = /\/slot-frame\.html$/;
const bare = (u) => String(u || '').split(/[?#]/)[0];
/** The token and hosts a slot frame's first address carries (#still=<token>&hosts=a,b). */
function frameInfo(url) {
  const hash = String(url || '').split('#')[1] || '';
  const p = new URLSearchParams(hash);
  const hosts = (p.get('hosts') || '').split(',').map((h) => h.trim().toLowerCase()).filter((h) => /^[a-z0-9.-]{1,253}$/.test(h));
  return { token: /^[0-9a-f]{8,64}$/.test(p.get('still') || '') ? p.get('still') : '', hosts };
}
// A sandboxed frame's origin. Only the string Chromium gives it: a missing value is not opaque.
const isOpaque = (o) => o === 'null';

function createGuard({ requests = false } = {}) {
  // frameTreeNodeId -> { token, hosts, parent }: recorded at the frame's first
  // navigation, before any module code exists, so a module cannot change it.
  const frames = new Map();
  let opts = {};
  const id = (frame) => { try { return frame?.frameTreeNodeId; } catch { return undefined; } };
  const known = (frame) => frames.get(id(frame));
  const call = (target, name, given) => {
    const js = `window.StillUI && window.StillUI.${name} && window.StillUI.${name}(${JSON.stringify(given)})`;
    try { target?.executeJavaScript(js).catch(() => {}); } catch { /* the page went away */ }
  };
  const say = (target, token, what) => call(target, 'slotBlocked', { token, what });
  const report = (frame, what, wc) => {
    const k = known(frame);
    let parent = k?.parent || null;
    try { parent = parent || frame?.parent || null; } catch { /* gone */ }
    say(parent || wc?.mainFrame || wc, k?.token || '', what);
  };
  const fromSlotDetails = (wc, origin, details = {}) => {
    if (details.isMainFrame) return false;
    const url = details.requestingUrl || details.requestingURL || '';
    return FRAME.test(bare(url)) || isOpaque(origin) || isOpaque(details.securityOrigin) || isOpaque(details.requestingOrigin) || String(url).startsWith('null');
  };

  /** The slot frame a frame sits in, or null. */
  const slotOver = (frame) => {
    try { for (let f = frame?.parent; f; f = f.parent) if (known(f) || FRAME.test(bare(f.url))) return f; } catch { /* gone */ }
    return null;
  };
  const processOf = (frame) => { try { return frame?.osProcessId || 0; } catch { return 0; } };
  /** A frame inside a module's: its process ends now, before the frame can load anything. */
  function endInner(slot, wc) {
    const { webContents } = require('electron');
    const pid = processOf(slot);
    // Never the process of a page of the app's own (a module does not run there: did-frame-navigate, below).
    if (pid && !webContents.getAllWebContents().some((one) => processOf(one.mainFrame) === pid)) {
      const lost = [];
      for (const one of webContents.getAllWebContents()) {
        let all = [];
        try { all = one.mainFrame.framesInSubtree; } catch { /* gone */ }
        for (const f of all) { const k = known(f); if (k && f !== slot && id(f) !== id(slot) && processOf(f) === pid) lost.push({ ...k, frame: f }); }
      }
      try { process.kill(pid, 'SIGKILL'); } catch { /* ended already */ }
      report(slot, 'frame', wc);
      // Once Chromium has seen it go: a frame made before that would be put into the dead process.
      const from = Date.now(), here = () => lost.some((k) => processOf(k.frame) === pid);
      (function again() {
        if (here() && Date.now() - from < 2000) { setTimeout(again, 20); return; }
        for (const k of lost) call(k.parent, 'slotLost', { tokens: [k.token] });
      })();
    } else report(slot, 'frame', wc);
  }

  const pages = new Set();
  let reader = null;
  let app = null;
  try { app = require('electron').app || null; } catch { /* a test without Electron */ }
  const isThere = () => app?.accessibilitySupportEnabled === true;
  /** Whether there is a screen reader, to one page or to all when it changed. */
  function tellReader(wc) { call(wc, 'slotReader', isThere()); }
  function followReader() {
    if (reader !== null) return;
    reader = isThere();
    if (!app) return;
    const look = () => { if (isThere() === reader) return; reader = !reader; for (const wc of pages) tellReader(wc); };
    app.on('accessibility-support-changed', look);
    app.on('browser-window-focus', look); // not every system tells
  }

  /** Navigation: a slot frame loads slot-frame.html once, then never moves. */
  function guardContents(wc) {
    if (!wc || wc.__stillSlotGuard) return;
    wc.__stillSlotGuard = true;
    pages.add(wc);
    followReader();
    if (opts.webrtc !== true) try { wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp'); } catch { /* not a page */ }
    wc.on('frame-created', (e, { frame } = {}) => { const slot = slotOver(frame); if (slot) endInner(slot, wc); });
    wc.on('did-frame-navigate', (e, url, code, text, isMain, processId, routingId) => {
      if (isMain || !FRAME.test(bare(url))) return;
      const f = require('electron').webFrameMain.fromId(processId, routingId);
      if (f && processOf(f) === processOf(wc.mainFrame)) report(f, 'process', wc);
    });
    wc.on('will-frame-navigate', (e) => {
      if (e.isMainFrame) return;
      const f = e.frame;
      const fid = id(f);
      if (frames.has(fid)) { e.preventDefault(); report(f, 'leave', wc); return; }
      if (FRAME.test(bare(e.url))) {
        const info = frameInfo(e.url);
        let parent = null;
        try { parent = f?.parent || null; } catch { /* gone */ }
        if (fid != null) frames.set(fid, { ...info, parent });
        return;
      }
      let url = '', origin = '';
      try { url = f?.url || ''; origin = f?.origin; } catch { /* gone */ }
      if (FRAME.test(bare(url)) || isOpaque(origin) && url && !/^about:blank/.test(url)) { e.preventDefault(); report(f, 'leave', wc); }
    });
    wc.on('destroyed', () => { pages.delete(wc); for (const [k, v] of frames) { try { if (v.parent?.isDestroyed?.()) frames.delete(k); } catch { frames.delete(k); } } });
    // Declare the guard to every page this contents shows, before its slots matter.
    const declare = () => {
      tellReader(wc);
      try { wc.executeJavaScript(`window.StillUI && window.StillUI.slotGuard && window.StillUI.slotGuard({ navigation: true, permissions: true, requests: true, inner: true, host: 'electron' })`).catch(() => {}); } catch { /* gone */ }
    };
    wc.on('dom-ready', declare);
    wc.on('did-finish-load', declare);
    if (!wc.isLoading?.()) declare();
    guardSession(wc.session);
  }

  const sessions = new WeakSet();
  /** Permissions: slot frames get none; everything else goes to the app's own handlers. */
  function guardSession(ses) {
    if (!ses || sessions.has(ses)) return;
    sessions.add(ses);
    ses.setPermissionRequestHandler((wc, permission, callback, details = {}) => {
      if (fromSlotDetails(wc, details.requestingOrigin, details)) {
        callback(false);
        say(wc?.mainFrame, frameInfo(details.requestingUrl).token, `permission:${permission}`);
        return;
      }
      if (opts.permissionRequest) return opts.permissionRequest(wc, permission, callback, details);
      return callback(true);
    });
    ses.setPermissionCheckHandler((wc, permission, origin, details = {}) => {
      if (fromSlotDetails(wc, origin, details)) return false;
      return opts.permissionCheck ? opts.permissionCheck(wc, permission, origin, details) : true;
    });
    ses.setDevicePermissionHandler?.((details = {}) => {
      if (isOpaque(details.origin)) return false;
      return opts.devicePermission ? opts.devicePermission(details) : true;
    });
    if (requests) ses.webRequest.onBeforeRequest((d, cb) => cb({ cancel: request(d) }));
  }

  /** True when a request from a slot frame goes somewhere its module did not declare
      (it is then reported, and the module stops). For the app's onBeforeRequest. */
  function request(details = {}) {
    const f = details.frame;
    const k = known(f);
    let origin = '';
    try { origin = f?.origin; } catch { /* gone */ }
    if (!k && !(f && isOpaque(origin) && f.parent)) return false;
    let u;
    try { u = new URL(details.url); } catch { return true; }
    if (/^(data|blob):$/.test(u.protocol)) return false;
    // The frame's own first document; any later one is a navigation, stopped above.
    if (u.protocol === 'file:' && FRAME.test(u.pathname) && details.resourceType === 'subFrame' && (!k || !k.loaded)) { if (k) k.loaded = true; return false; }
    const hosts = k?.hosts || [];
    if ((u.protocol === 'https:' || u.protocol === 'wss:') && !u.port && hosts.includes(u.hostname.toLowerCase())) return false;
    report(f, u.protocol === 'https:' || u.protocol === 'wss:' ? u.hostname : u.protocol.replace(':', ''), details.webContents);
    return true;
  }

  return {
    guardContents, guardSession, request, frames,
    setOptions(o = {}) { opts = o; },
  };
}

/** Guards every session and web contents of the app. Returns the guard ({ request }). */
function guardApp(app, options = {}) {
  const { session, webContents } = require('electron');
  const g = createGuard(options);
  g.setOptions(options);
  app.on('session-created', (s) => g.guardSession(s));
  app.on('web-contents-created', (e, wc) => g.guardContents(wc));
  const now = () => {
    g.guardSession(session.defaultSession);
    for (const wc of webContents.getAllWebContents()) g.guardContents(wc);
  };
  if (app.isReady()) now(); else app.whenReady().then(now);
  return g;
}

/** One window's web contents (and its session). Prefer guardApp. */
let shared = null;
function guardSlots(webContents, options = {}) {
  shared ||= createGuard(options);
  shared.setOptions(options);
  shared.guardContents(webContents);
  return shared;
}

module.exports = { guardApp, guardSlots, createGuard, frameInfo, FRAME };

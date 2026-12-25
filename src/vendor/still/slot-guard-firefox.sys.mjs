// Firefox (Still, the browser): the host pack modules need there
// (plans/PACK-FORMAT.md, Safety). Privileged code for the browser's process.
//
// In Electron and Qt a module lives in <iframe sandbox="allow-scripts"> and
// the engine gives that frame a process of its own. In Firefox such a frame
// shares the process of the page around it: the browser's own, or that of an
// extension which may read every site. So here a module gets no iframe but
// a page of its own:
//
//   <browser type="content" remote="true" usercontextid=N>
//
// N is new for every start and belongs to nothing else, and Firefox never
// puts two of these in one process. In it: a data: document with a null
// principal, every sandbox flag but scripts, no session, no storage, no
// opener, no history, no JavaScript compiler, and none of Firefox's or the
// app's own helpers (its message manager group is "still-slot").
//
// What holds it, from the outside in:
//   1. this process refuses every request that carries N unless the module is
//      running and the person approved the host (http observers, WebSockets
//      and redirects too), and hands early connections a dead proxy. Whose request
//      it is, it knows from the process that sent it, not from what that process says;
//   2. the process may only take so much memory (the kernel says no), and is
//      ended when it stops answering, never rests, or makes the browser itself
//      grow or stall (slot-guard-firefox-watch.js, a thread of its own);
//   3. in the module's process the child half (slot-guard-firefox-child.sys.mjs)
//      refuses loads before they become requests, and takes away what no
//      policy covers;
//   4. the frame's own content policy (still-modules.js modulePolicy), as in
//      Electron and Qt.
// Before any module code runs, start() checks the process, the principal and
// the flags it really got. Anything else than expected: no module.
//
//   const { slotFrames } = ChromeUtils.importESModule("resource://app/ui/slot-guard-firefox.sys.mjs");
//   StillUI.slotGuard({ navigation: true, permissions: true, requests: true, host: "firefox", frames: slotFrames });
//
// StillUI.slot then asks slotFrames.open() for a frame instead of making an iframe.
const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  setInterval: "resource://gre/modules/Timer.sys.mjs",
  clearInterval: "resource://gre/modules/Timer.sys.mjs"
});
import { linkIn } from "./slot-guard-firefox-link.sys.mjs";

const HERE = import.meta.url;
const GROUP = "still-slot";
const MB = 1024 * 1024;
export const SLOT_LIMITS = Object.freeze({
  data: 512 * MB, // memory the kernel lets the process have
  room: 768 * MB, // and what it may map on top of what it starts with, memory shared with the browser included
  resident: 400 * MB, // memory in use, pictures shared with the browser included
  start: 10000, // ms from start() to a sealed, empty frame
  answer: 4000, // ms without an answer: the module is stuck
  browser: 256 * MB, // what the browser's own process may grow by in five seconds while the module works
  stall: 750, // ms the browser's own thread may not answer while the module works
  busy: 15000, // ms in a row with a whole processor core in use
  look: 250 // ms between two looks
});
// Every sandbox flag but SANDBOXED_SCRIPTS (0x80).
const SANDBOX = 0xffffff & ~0x80;
const FIRST = 0x57100000; // context ids of modules: far from containers (1, 2, 3...) and Firefox's own (the last ones)
const SPAN = 0x00ffffff;
const isOurs = (id) => id >= FIRST && id <= FIRST + SPAN;
let next = Math.floor(Math.random() * SPAN);

const live = new Map(); // context id -> frame controller

/* ------------------------------------------------------------ the network */
// Whose request it is: first by the process that sent it, which this process knows by itself. The
// rest is what the sender says: its container, or that of who set it off (a tab opened from it).
const contextOf = ({ loadInfo }) => {
  const sent = Number(/^web=\^userContextId=(\d+)(&|$)/.exec(loadInfo?.triggeringRemoteType || "")?.[1] || 0);
  if (isOurs(sent)) return sent;
  const own = loadInfo?.originAttributes?.userContextId || 0;
  if (isOurs(own)) return own;
  const from = loadInfo?.triggeringPrincipal?.originAttributes?.userContextId || 0;
  return isOurs(from) ? from : own;
};
/** Whether a request of context id may go to uri: an approved host, https or wss, usual port. */
function mayReach(id, uri) {
  const frame = live.get(id);
  if (!frame?.open) return false;
  if (!/^(https|wss)$/.test(uri.scheme) || uri.port !== -1) return false;
  try { return frame.hosts.has(uri.asciiHost.toLowerCase()); } catch { return false; }
}
const nameOf = (uri) => { try { return uri.asciiHost || uri.scheme; } catch { return uri.scheme; } };
const F = Ci.nsIRequest;
const requests = {
  QueryInterface: ChromeUtils.generateQI(["nsIObserver"]),
  observe(subject, topic) {
    let channel;
    try { channel = subject.QueryInterface(Ci.nsIChannel); } catch { return; }
    const id = contextOf(channel);
    if (!isOurs(id)) return;
    if (topic === "http-on-examine-response") {
      // Looked at before it was sent, and once more now that there is a real address.
      try { if (!proxied(channel) && isLocal(channel.QueryInterface(Ci.nsIHttpChannelInternal).remoteAddress)) refuse(channel, id, nameOf(channel.URI)); } catch { /* from no address: nothing left the computer */ }
      return;
    }
    const top = channel.loadInfo.externalContentPolicyType === Ci.nsIContentPolicy.TYPE_DOCUMENT || channel.loadInfo.externalContentPolicyType === Ci.nsIContentPolicy.TYPE_SUBDOCUMENT;
    if (top || !mayReach(id, channel.URI)) {
      refuse(channel, id, top ? "leave" : nameOf(channel.URI));
      return;
    }
    // Nobody: no cookies, no sign-in, no certificate, nothing kept.
    channel.loadFlags |= F.LOAD_ANONYMOUS | F.INHIBIT_CACHING | F.INHIBIT_PERSISTENT_CACHING | F.LOAD_BYPASS_CACHE;
    try { channel.QueryInterface(Ci.nsIHttpChannel).setRequestHeader("Cookie", "", false); } catch { /* not http */ }
    if (topic === "http-on-modify-request" && !proxied(channel)) lookUp(channel, id);
  }
};
function refuse(channel, id, what) {
  channel.cancel(Cr.NS_ERROR_BLOCKED_BY_POLICY);
  live.get(id)?.blocked(what);
}
const proxied = (channel) => { try { const { proxyInfo } = channel.QueryInterface(Ci.nsIProxiedChannel); return !!proxyInfo && proxyInfo.type !== "direct"; } catch { return false; } };
/**
 * An approved name may still lead to this computer or the home network: such a request is never sent.
 * Asked with the connection's own key, so that it goes to the very address looked at here.
 */
function lookUp(channel, id) {
  const { asciiHost } = channel.URI;
  channel.suspend();
  const done = (bad) => { if (bad || !mayReach(id, channel.URI)) refuse(channel, id, asciiHost); channel.resume(); };
  try {
    Services.dns.asyncResolve(asciiHost, Ci.nsIDNSService.RESOLVE_TYPE_DEFAULT, 0, null, {
      onLookupComplete(request, record, status) {
        let bad = false;
        try {
          if (Components.isSuccessCode(status)) { record.QueryInterface(Ci.nsIDNSAddrRecord); while (record.hasMore()) if (isLocal(record.getNextAddrAsString())) bad = true; }
        } catch { bad = true; }
        done(bad);
      }
    }, Services.tm.currentThread, { ...channel.loadInfo.originAttributes, partitionKey: channel.loadInfo.cookieJarSettings?.partitionKey || "" });
  } catch { done(true); }
}
function isLocal(at) {
  const v4 = String(at || "").replace(/^::ffff:/i, "").match(/^(\d+)\.(\d+)\.\d+\.\d+$/);
  if (v4) { const [a, b] = [Number(v4[1]), Number(v4[2])]; return a === 0 || a === 10 || a === 127 || a === 169 && b === 254 || a === 172 && b >= 16 && b < 32 || a === 192 && b === 168 || a === 100 && b >= 64 && b < 128; }
  if (!at) return false;
  return at === "::1" || at === "::" || /^(fe[89ab]|f[cd])/i.test(at);
}
/** Early connections (preconnect) are never an http request. A proxy ends them: Firefox makes none through one. */
let deadProxy = null;
const proxies = {
  QueryInterface: ChromeUtils.generateQI(["nsIProtocolProxyChannelFilter"]),
  applyFilter(channel, proxy, callback) {
    let out = proxy;
    try {
      const id = contextOf(channel);
      if (isOurs(id) && (!mayReach(id, channel.URI) || channel.loadInfo.externalContentPolicyType === Ci.nsIContentPolicy.TYPE_SPECULATIVE)) {
        out = deadProxy ||= pps().newProxyInfo("socks", "127.0.0.1", 9, "", "", Ci.nsIProxyInfo.TRANSPARENT_PROXY_RESOLVES_HOST, 1, null);
      }
    } catch { /* another page's */ }
    callback.onProxyFilterResult(out);
  }
};
const TOPICS = ["http-on-opening-request", "http-on-modify-request", "document-on-modify-request", "http-on-examine-response"];
let guarding = false, letGo = 0;
const pps = () => Cc["@mozilla.org/network/protocol-proxy-service;1"].getService(Ci.nsIProtocolProxyService);
function guard(on) {
  lazy.clearTimeout(letGo);
  if (on === guarding) return;
  guarding = on;
  for (const topic of TOPICS) Services.obs[on ? "addObserver" : "removeObserver"](requests, topic);
  if (on) pps().registerChannelFilter(proxies, 1000); else pps().unregisterChannelFilter(proxies);
}

/* -------------------------------------------------------------- the actor */
let registered = false;
function register() {
  if (registered) return;
  registered = true;
  ChromeUtils.registerWindowActor("StillSlot", {
    parent: { esModuleURI: HERE },
    child: {
      esModuleURI: new URL("slot-guard-firefox-child.sys.mjs", HERE).href,
      events: {
        DOMWindowCreated: {}, DOMContentLoaded: {},
        click: { capture: true, wantUntrusted: true }, mouseover: { capture: true }, mozshowdropdown: { capture: true }, "mozshowdropdown-sourcetouch": { capture: true },
        contextmenu: { capture: true, mozSystemGroup: true }, dragstart: { capture: true }, auxclick: { capture: true, mozSystemGroup: true },
        DOMWindowClose: { capture: true }
      }
    },
    messageManagerGroups: [GROUP],
    allFrames: true,
    safeForUntrustedWebProcess: true
  });
  // Asked of other pages, only while a module is there: which link is under the pointer (linkNow).
  ChromeUtils.registerWindowActor("StillSlotLink", { child: { esModuleURI: new URL("slot-guard-firefox-link.sys.mjs", HERE).href }, allFrames: true, safeForUntrustedWebProcess: true });
}
export class StillSlotParent extends JSWindowActorParent {
  get frame() { const id = this.browsingContext?.originAttributes?.userContextId ?? 0; const frame = live.get(id); return frame?.browser.browsingContext === this.browsingContext.top ? frame : null; }
  receiveMessage({ name, data }) {
    const frame = this.frame;
    if (!frame) return null;
    if (this.browsingContext.parent) { frame.blocked("frame"); return null; }
    if (name === "start") return frame.sealed(this, data);
    if (name === "broken") { frame.fail(["whyHost"]); return null; }
    if (frame.actor !== this) return null;
    if (name === "message") frame.message(typeof data === "string" ? data : "");
    else if (name === "open") frame.opened();
    else if (name === "loud") frame.fail(["whyRate"]);
    else if (name === "blocked") frame.blocked(String(data).slice(0, 200));
    return null;
  }
  // Its page went: the process with it (Firefox says so next), or it got away.
  didDestroy() {
    const frame = [...live.values()].find((one) => one.actor === this);
    if (!frame) return;
    frame.open = false;
    lazy.setTimeout(() => frame.fail(["whyLeft"]), 400);
  }
}

/* ------------------------------------------------------------ the process */
// slot-guard-firefox-watch.js looks after them from a thread of its own.
let watcher = null, quiet = 0;
const waiting = new Map(); // context id -> what hears whether it is watched
function heard({ data }) {
  quiet = 0;
  if (data.ask) watcher?.postMessage({ here: true });
  else if ("watching" in data) { waiting.get(data.id)?.(data.watching); waiting.delete(data.id); }
  else live.get(data.id)?.fail([data.why]);
}
/** Bounds the process's memory and watches it from now on. False: it must not run. */
function watched(id, pid) {
  if (Services.appinfo.OS !== "Linux") return false;
  if (!watcher) {
    watcher = new ChromeWorker(new URL("slot-guard-firefox-watch.js", HERE).href);
    watcher.onmessage = heard;
    watcher.onerror = (event) => { event.preventDefault(); console.error("Still slot watch:", event.message); unwatched(); };
    watcher.postMessage({ limits: { ...SLOT_LIMITS } });
  }
  quiet = 0;
  return new Promise((resolve) => { waiting.set(id, resolve); watcher.postMessage({ watch: { id, pid } }); });
}
/** Nobody runs unwatched. */
function unwatched() {
  watcher?.terminate();
  watcher = null;
  for (const answer of waiting.values()) answer(false);
  waiting.clear();
  for (const frame of [...live.values()]) frame.fail(["whyHost"]);
}
const processOf = (id) => ChromeUtils.getAllDOMProcesses().find((one) => typeOf(id).test(one.remoteType));
const typeOf = (id) => new RegExp(`^web=\\^userContextId=${id}(&disableJit=1)?$`);
/** Ends the module's process. The name is checked first: never anyone else's. */
function end(id) {
  const process = processOf(id);
  if (process) try { Cc["@mozilla.org/processtools-service;1"].getService(Ci.nsIProcessToolsService).kill(process.osPid); } catch (error) { console.error(error); }
}

/* -------------------------------------------------------------- the frame */
let page = null, inside = null;
/**
 * slot-frame.html as a data: address: no file and no origin behind it. Only its
 * head is in the address, because Firefox repeats the address in every
 * complaint about a script, and a module can cause a hundred thousand of those a
 * second. The rest (inside) follows once the frame is sealed.
 */
async function framePage() {
  if (page) return page;
  const text = await (await fetch(new URL("slot-frame.html", HERE).href)).text();
  const [, head, style, body, script] = /<head>([\s\S]*?)<style>([\s\S]*?)<\/style>\s*<\/head>\s*<body>([\s\S]*?)<script>([\s\S]*?)<\/script>/.exec(text);
  const id = /^\s*<div id="([a-z-]+)"><\/div>\s*$/.exec(body)[1];
  inside = { style, script, id };
  return page = `data:text/html;charset=utf-8,${encodeURIComponent(`<!DOCTYPE html><html lang="en"><head>${head.replace(/<!--[\s\S]*?-->/g, "").replace(/\n/g, "")}</head><body></body></html>`)}`;
}
// The window may not carry still-ui.css: a slot looks there as it does anywhere (.st-slot in still-ui.css).
const SHEET = `data:text/css,${encodeURIComponent(`.st-slot { position: relative; }
.st-slot-frame { display: block; width: 100%; min-width: 0; border: 0; background: transparent; }
.st-slot[data-mode="default"] > .st-slot-frame { position: absolute; inset: 0 auto auto 0; visibility: hidden; pointer-events: none; }
.st-slot[data-mode="module"] > .st-slot-default { display: none; }`)}`;
const windows = new WeakSet();
const TIPS = ["showTooltip", "setOverLink"];
// What a page asks the window to draw over itself: a list, a picker, a menu. Each asks through a part of
// Firefox that knows its page, so a module's are turned off there and every other page keeps its own.
const LISTS = ["Select", "AutoComplete", "DateTimePicker", "ColorPicker", "ContextMenu"];
function noLists(page) {
  try { for (const name of LISTS) page.getActor(name).receiveMessage = () => null; return true; } catch { return false; }
}
/** The link under the pointer, or else the focused one, as the page there says it: { url, focus }. */
async function linkNow(win) {
  const ask = async (kind) => {
    let at = linkIn(win.document, kind);
    for (let deep = 0; at.inside && deep < 9; deep++) {
      const inside = BrowsingContext.get(at.inside), id = inside?.originAttributes?.userContextId;
      if (!inside?.currentWindowGlobal || isOurs(id)) return "";
      at = await inside.currentWindowGlobal.getActor("StillSlotLink").sendQuery("link", kind);
    }
    return typeof at.url === "string" ? at.url : "";
  };
  const safe = (kind) => ask(kind).catch(() => ""); // the page is on its way out
  const under = await safe("hover");
  return { url: under || await safe("focus"), focus: !under };
}
/**
 * What Firefox would draw over the window for the page under the pointer is not drawn for a module.
 * False: this window lacks something that is held on to here (another Firefox than the one this was
 * made for), so no module may run in it.
 */
function watchWindow(win) {
  if (windows.has(win)) return true;
  const bar = win.XULBrowserWindow;
  if (!bar || TIPS.some((name) => typeof bar[name] !== "function") || !win.document.getElementById("remoteBrowserTooltip")) return false;
  windows.add(win);
  win.windowUtils.loadSheetUsingURIString(SHEET, win.windowUtils.AUTHOR_SHEET);
  const here = () => [...live.values()].filter((frame) => frame.browser.ownerDocument === win.document);
  const inModule = () => here().some((frame) => frame.browser.matches(":hover") || win.document.activeElement === frame.browser);
  const { showTooltip, setOverLink } = bar;
  // A tooltip says which page wants it, also when it comes late. One that does not say is a module's while a module has the pointer.
  bar.showTooltip = function (x, y, text, direction, from) {
    if (from ? from.classList?.contains("st-slot-frame") || [...live.values()].some((frame) => frame.browser === from) : inModule()) return undefined;
    return showTooltip.call(this, x, y, text, direction, from);
  };
  // The address of the link under the pointer comes without a page, so with a module in the window it is
  // only a hint to look: what shows is what the page under the pointer says, never what was handed in.
  // A module can neither show an address of its own nor take a page's away, however late it speaks.
  let shown = "", named = null, looking = false, modules = -1e9;
  async function look() {
    looking = true;
    while (named) {
      const said = named;
      const { url, focus } = await linkNow(win);
      if (win.closed) return;
      if (!named) break; // the window itself has spoken since
      // A focused link counts when Firefox has just named it, or when it stands there already.
      const real = focus && !said.has(url) && url !== shown ? "" : url;
      if (named === said) named = null; else for (const one of said) named.add(one);
      if (real || shown) setOverLink.call(bar, shown = real);
    }
    looking = false;
  }
  bar.setOverLink = function (...given) {
    const now = ChromeUtils.now();
    if (here().length) modules = now;
    // The window's own (a bookmark, a page in the history list), or no module for a while.
    if (Components.stack.caller || now - modules > 5000) { named = null; shown = given[0] || ""; setOverLink.apply(this, given); return; }
    named = new Set([given[0]]);
    if (!looking) look();
  };
  return true;
}

/**
 * A sealed frame for one module: { el, start(), post(message), focus(), blur(), close() }.
 * on: { open(), message(text), stop(why), press() }. The caller puts el in its place, then calls start().
 */
function open({ doc, hosts = [], on }) {
  register();
  const held = watchWindow(doc.defaultView);
  const id = FIRST + (next = (next + 1) % SPAN);
  const browser = doc.createXULElement("browser");
  for (const [name, value] of Object.entries({ type: "content", remote: "true", remoteType: `web=^userContextId=${id}`, usercontextid: String(id), messagemanagergroup: GROUP, maychangeremoteness: "false",
    disableglobalhistory: "true", disablehistory: "true", disablefullscreen: "true", nodefaultsrc: "true", autoscroll: "false", transparent: "true", tabindex: "0" })) browser.setAttribute(name, value);
  const frame = {
    id, browser, hosts: new Set(hosts), open: false, actor: null, pid: 0, timers: [], over: false,
    fail(why) { if (!frame.over) { close(); on.stop(why); } },
    blocked(what) { if (!frame.over) { close(); on.stop(null, what); } },
    message(text) { if (frame.open) on.message(text); },
    /** The child sealed its process. Does the browser see the same? */
    async sealed(actor, { secret }) {
      const global = actor.manager, mine = global.domProcess;
      const good = !frame.actor && global === browser.browsingContext.currentWindowGlobal && secret === "undefined,undefined,undefined"
        && typeOf(id).test(mine?.remoteType || "") && global.osPid !== Services.appinfo.processID
        && global.documentPrincipal.isNullPrincipal && !global.documentPrincipal.precursorPrincipal && global.documentPrincipal.originAttributes.userContextId === id
        && global.documentURI.schemeIs("data") && (browser.browsingContext.sandboxFlags & SANDBOX) === SANDBOX
        && mine.getActor && ChromeUtils.getAllDOMProcesses().filter((one) => one.osPid === global.osPid).length === 1;
      if (!good || !noLists(global)) { frame.fail(["whyHost"]); return null; }
      frame.actor = actor;
      frame.pid = global.osPid;
      if (!await watched(id, frame.pid) || frame.over) { frame.fail(["whyHost"]); return null; }
      return { hosts: [...frame.hosts], inside };
    },
    opened() {
      if (frame.open || frame.over) return;
      frame.open = true;
      lazy.clearTimeout(frame.late);
      watch();
      on.open();
    }
  };
  /** Stuck: over. The rest is slot-guard-firefox-watch.js's to see. */
  function watch() {
    let asked = 0;
    frame.timers.push(lazy.setInterval(() => {
      if (frame.over) return;
      if (++quiet > 10 * live.size) { unwatched(); return; }
      if (!asked) {
        asked = ChromeUtils.now();
        frame.actor.sendQuery("ping").then(() => { asked = 0; }, () => {});
      } else if (ChromeUtils.now() - asked > SLOT_LIMITS.answer) frame.fail(["whyStuck"]);
    }, 500));
  }
  // The one load is the frame's own page. Anything after it is a way out.
  let loads = 0;
  const progress = {
    QueryInterface: ChromeUtils.generateQI(["nsIWebProgressListener", "nsISupportsWeakReference"]),
    onStateChange(web, request, flags) {
      const L = Ci.nsIWebProgressListener;
      if (!web.isTopLevel || !(flags & L.STATE_START) || !(flags & L.STATE_IS_DOCUMENT)) return;
      if (++loads > 1) frame.blocked("leave");
    },
    onLocationChange(web, request, uri) { if (web.isTopLevel && frame.actor && uri?.spec.split("#")[0] !== page) frame.blocked("leave"); }
  };
  const press = () => on.press?.();
  const crashed = (event) => { event.stopPropagation(); event.preventDefault(); frame.fail(["whyMemory"]); };
  async function start() {
    if (!held) { console.error("Still slot: this Firefox lacks a part the guard needs"); frame.fail(["whyHost"]); return; }
    const address = await framePage();
    if (frame.over || !browser.isConnected || !browser.browsingContext) { frame.fail(["whyLoad"]); return; }
    live.set(id, frame);
    guard(true);
    frame.late = lazy.setTimeout(() => frame.fail(["whyTimeout"]), SLOT_LIMITS.start);
    browser.browsingContext.sandboxFlags = SANDBOX;
    browser.browsingContext.defaultLoadFlags = F.LOAD_ANONYMOUS | F.INHIBIT_CACHING | F.LOAD_BYPASS_CACHE;
    if (!frame.hosts.size) browser.browsingContext.forceOffline = true;
    browser.addProgressListener(progress, Ci.nsIWebProgress.NOTIFY_STATE_DOCUMENT | Ci.nsIWebProgress.NOTIFY_LOCATION);
    browser.addEventListener("mousedown", press, true);
    browser.addEventListener("touchstart", press, true);
    browser.addEventListener("oop-browser-crashed", crashed);
    // Its title is what the computer's media controls would call the sound it plays.
    browser.addEventListener("pagetitlechanged", (event) => { event.stopPropagation(); if (browser.contentTitle) frame.blocked("title"); });
    browser.loadURI(Services.io.newURI(address), { triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({ userContextId: id }), loadFlags: Ci.nsIWebNavigation.LOAD_FLAGS_FORCE_ALLOW_DATA_URI });
  }
  function close() {
    if (frame.over) return;
    frame.over = true;
    frame.open = false;
    lazy.clearTimeout(frame.late);
    for (const timer of frame.timers) lazy.clearInterval(timer);
    try { browser.removeProgressListener(progress); } catch { /* never started */ }
    watcher?.postMessage({ forget: id });
    end(id);
    live.delete(id);
    browser.remove();
    // The process may have been on its way when it was ended: look again, and
    // keep refusing its context's requests until nothing of it is left.
    lazy.setTimeout(() => end(id), 500);
    if (!live.size) letGo = lazy.setTimeout(() => { if (!live.size) { guard(false); watcher?.terminate(); watcher = null; } }, 5000);
    try { Services.clearData.deleteDataFromOriginAttributesPattern({ userContextId: id }); } catch { /* nothing was kept */ }
  }
  return {
    el: browser, start, close,
    get id() { return id; },
    get pid() { return frame.pid; },
    post(message) { if (frame.open) frame.actor.sendAsyncMessage("message", message); },
    focus() { browser.focus(); },
    blur() { if (frame.open) frame.actor.sendAsyncMessage("blur"); browser.blur(); }
  };
}

export const slotFrames = Object.freeze({
  open,
  /** Whether something uses Firefox's accessibility service (a screen reader). StillUI.slot asks each time (StillUI.slotReader). */
  get reader() { return Services.appinfo.accessibilityEnabled === true; }
});

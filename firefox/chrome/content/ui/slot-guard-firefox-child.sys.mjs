// The module process's side of slot-guard-firefox.sys.mjs (read that first).
//
// This is the only privileged code in the content process of a pack's module.
// It runs before any script of the document, for every window the process ever
// makes, and it does three things:
//
//   - closes what a content policy does not cover: windows of its own, meta
//     refresh, DNS prefetch, WebRTC, WebTransport, pickers, media keys,
//     dragging, menus (the parent process refuses the network by itself too);
//   - refuses every load that is not a data: picture or one of the module's
//     approved https hosts, in this process, before a request exists;
//   - carries the module's messages: text of 64 KB at most, so many a second,
//     nothing else. The app checks each one again (checkFromModule).
const LIMIT = 64 * 1024, RATE = 240;
const T = Ci.nsIContentPolicy;
// Loads a sealed frame never makes, whatever the host.
const NEVER = new Set([T.TYPE_DOCUMENT, T.TYPE_SUBDOCUMENT, T.TYPE_OBJECT, T.TYPE_PING, T.TYPE_DTD, T.TYPE_XSLT, T.TYPE_WEB_MANIFEST,
  T.TYPE_WEB_TRANSPORT, T.TYPE_SPECULATIVE, T.TYPE_CSP_REPORT, T.TYPE_STYLESHEET, T.TYPE_SCRIPT]);

let hosts = new Set(), told = null;

/** An approved host over https or wss on the usual port, or a data: address. */
function allowed(uri) {
  if (uri.schemeIs("data")) return true;
  if (!uri.schemeIs("https") && !uri.schemeIs("wss")) return false;
  try { return uri.port === -1 && hosts.has(uri.asciiHost.toLowerCase()); } catch { return false; }
}
const nameOf = (uri) => { try { return uri.asciiHost || uri.scheme; } catch { return uri.scheme; } };

/** Every load of this process asks here first. */
const policy = {
  QueryInterface: ChromeUtils.generateQI(["nsIContentPolicy"]),
  shouldLoad(uri, info) {
    const own = info.loadingPrincipal || info.triggeringPrincipal;
    if (own?.isSystemPrincipal) return T.ACCEPT; // Firefox's own parts of a document (video controls)
    const type = info.externalContentPolicyType;
    // What Firefox draws a field or video controls with. The frame's own policy keeps the module from it.
    if (uri.schemeIs("chrome") && uri.host === "global" && (type === T.TYPE_STYLESHEET || type === T.TYPE_IMAGE)) return T.ACCEPT;
    if ((type === T.TYPE_STYLESHEET || type === T.TYPE_SCRIPT) && uri.schemeIs("data")) return T.REJECT_REQUEST;
    if (!NEVER.has(type) && allowed(uri)) return T.ACCEPT;
    told?.(nameOf(uri));
    return T.REJECT_REQUEST;
  },
  shouldProcess: () => T.ACCEPT
};
/** Pickers and the like draw windows of the system: here nobody can make one. */
const nothing = { createInstance() { throw Components.Exception("not in a Still module", Cr.NS_ERROR_NOT_AVAILABLE); }, QueryInterface: ChromeUtils.generateQI(["nsIFactory"]) };

let sealed = false;
function sealProcess() {
  if (sealed) return;
  const registrar = Components.manager.QueryInterface(Ci.nsIComponentRegistrar);
  const name = "@still.app/slot-policy;1";
  registrar.registerFactory(Services.uuid.generateUUID(), "Still slot policy", name, { createInstance: (iid) => policy.QueryInterface(iid), QueryInterface: ChromeUtils.generateQI(["nsIFactory"]) });
  Services.catMan.addCategoryEntry("content-policy", name, name, false, true);
  for (const contract of ["@mozilla.org/filepicker;1", "@mozilla.org/colorpicker;1"]) {
    registrar.registerFactory(Services.uuid.generateUUID(), "Still slot nothing", contract, nothing);
  }
  sealed = true;
}

// Ways out, or into other parts of the computer, that no content policy names.
const GONE = ["Notification", "BroadcastChannel", "speechSynthesis", "SpeechSynthesisUtterance", "Worker", "SharedWorker", "ServiceWorker", "WebSocketStream", "PresentationRequest",
  "documentPictureInPicture", "OffscreenCanvas", "MediaSession", "open", "print", "moveTo", "moveBy", "resizeTo", "resizeBy", "alert", "confirm", "prompt"];
const FAMILIES = /^(moz|webkit)?(RTC|WebTransport)/;
const NAVIGATOR = ["mediaDevices", "mozGetUserMedia", "mediaSession", "serviceWorker", "clipboard", "credentials", "geolocation", "locks", "storage", "getGamepads", "requestMIDIAccess", "registerProtocolHandler", "share", "vibrate", "wakeLock", "gpu", "xr"];
const ELEMENT = ["requestFullscreen", "mozRequestFullScreen", "requestPointerLock"];
function strip(win) {
  const page = Cu.waiveXrays(win);
  const none = () => Cu.cloneInto({ value: undefined, writable: false, configurable: false, enumerable: false }, win);
  const refuse = (object, name) => { if (object && name in object) page.Object.defineProperty(object, name, none()); };
  for (const name of [...GONE, ...Object.getOwnPropertyNames(page).filter((one) => FAMILIES.test(one))]) refuse(page, name);
  for (const name of NAVIGATOR) refuse(page.Navigator.prototype, name);
  for (const name of ELEMENT) refuse(page.Element.prototype, name);
  refuse(page.HTMLVideoElement?.prototype, "requestPictureInPicture");
  refuse(page.HTMLElement.prototype, "showPopover"); // the top layer is the frame's own, but no reason to have it
  // A drawing area is a plain 2d one, in this process's own memory. WebGL and drawing sped up by the
  // graphics card run, on Linux, inside the browser's process: its memory and its driver.
  const Canvas = page.HTMLCanvasElement.prototype, getContext = Canvas.getContext;
  const plain = Cu.exportFunction(function (kind, given) {
    if (String(kind) !== "2d") return null;
    const read = (name, otherwise) => { try { return given?.[name] === undefined ? otherwise : given[name]; } catch { return otherwise; } };
    return getContext.call(Cu.waiveXrays(this), "2d", Cu.cloneInto({ alpha: !!read("alpha", true), colorSpace: read("colorSpace") === "display-p3" ? "display-p3" : "srgb", willReadFrequently: true }, win));
  }, win);
  page.Object.defineProperty(Canvas, "getContext", Cu.cloneInto({ value: plain, writable: false, configurable: false, enumerable: true }, win, { cloneFunctions: true, wrapReflectors: true }));
  for (const name of ["transferControlToOffscreen", "mozGetIPCContext", "captureStream"]) refuse(Canvas, name);
  // One page and no way through others: these only tell the browser's process about addresses.
  for (const name of ["pushState", "replaceState", "back", "forward", "go"]) refuse(page.History.prototype, name);
  page.Object.defineProperty(page, "focus", Cu.cloneInto({ value() {}, writable: false, configurable: false, enumerable: true }, win, { cloneFunctions: true })); // the app decides about focus
  for (const name of ["execCommand", "queryCommandSupported"]) refuse(page.Document.prototype, name);
  for (const name of ["HTMLInputElement", "HTMLSelectElement"]) refuse(page[name]?.prototype, "showPicker");
}

/** What Firefox paints in the browser's process, not in this one, and what may cost it seconds a frame. */
const CALM = `data:text/css,${encodeURIComponent("*, *::before, *::after, *::backdrop, *::marker, *::first-letter, *::first-line, *::placeholder, *::file-selector-button { filter: none !important; backdrop-filter: none !important; mix-blend-mode: normal !important; background-blend-mode: normal !important; }")}`;

export class StillSlotChild extends JSWindowActorChild {
  actorCreated() {
    try {
      sealProcess();
      const shell = this.docShell;
      for (const name of ["allowSubframes", "allowMetaRedirects", "allowDNSPrefetch", "allowWindowControl", "allowAuth", "allowContentRetargeting", "allowContentRetargetingOnChildren", "windowDraggingAllowed"]) shell[name] = false;
      // Its own page is all there is: even a new #name is a way to leave, and each try is a message to the browser's process.
      this.moves = { QueryInterface: ChromeUtils.generateQI(["nsIWebProgressListener", "nsISupportsWeakReference"]), onLocationChange: (web, request, uri, flags) => { if (flags & Ci.nsIWebProgressListener.LOCATION_CHANGE_SAME_DOCUMENT) this.end("leave"); } };
      shell.QueryInterface(Ci.nsIInterfaceRequestor).getInterface(Ci.nsIWebProgress).addProgressListener(this.moves, Ci.nsIWebProgress.NOTIFY_LOCATION);
      this.sealedShell = !shell.allowSubframes && !shell.allowDNSPrefetch && !shell.allowMetaRedirects;
    } catch (error) { this.broken = String(error); }
  }
  /** The module is over: nothing of it runs on while the parent process ends this one. */
  end(what) {
    this.tell("blocked", what);
    for (const until = Date.now() + 5000; Date.now() < until;);
  }
  tell(name, data) { try { this.sendAsyncMessage(name, data); } catch { /* the page is going away */ } }
  handleEvent(event) {
    if (event.type === "DOMWindowCreated") {
      // A window inside the module's: it gets nothing and the module stops.
      if (this.browsingContext.parent) { strip(this.contentWindow); this.tell("blocked", "frame"); return; }
      try {
        strip(this.contentWindow);
        const utils = this.contentWindow.windowUtils;
        utils.loadSheetUsingURIString(CALM, utils.AGENT_SHEET); // above anything the module writes
        this.stripped = true;
      } catch (error) { this.broken = String(error); }
      return;
    }
    if (event.type === "DOMContentLoaded") { if (!this.browsingContext.parent) this.start(); return; }
    // A link does nothing by itself: not here, not in a new tab, and its address shows nowhere.
    if (event.type === "click" || event.type === "mouseover") {
      for (let node = event.composedTarget; node; node = node.flattenedTreeParentNode) if (/^(a|area)$/i.test(node.localName || "")) {
        // One the module clicks by itself is a try to leave and ends it, but not its own "#part": that leads nowhere either way.
        if (event.isTrusted || /^\s*#/.test(node.getAttribute("href") || "")) event.preventDefault();
        return;
      }
      return;
    }
    // Menus, lists drawn by the window, drags, links opened with the middle button or a modifier, a
    // window closing itself: nothing of that leaves the frame.
    event.preventDefault();
    if (event.type !== "contextmenu") event.stopImmediatePropagation();
  }
  /** The frame's document is there and its module is not: check the seal, then hand over a channel. */
  async start() {
    if (this.started || this.broken || !this.stripped || !this.sealedShell || !sealed) { this.tell("broken", this.broken || "not sealed"); return; }
    this.started = true;
    told = (what) => this.end(what);
    const win = this.contentWindow, page = Cu.waiveXrays(win);
    const given = await this.sendQuery("start", { secret: [typeof page.RTCPeerConnection, typeof page.WebTransport, typeof page.Worker].join() });
    if (!given) return;
    hosts = new Set(given.hosts);
    // Sealed: now the frame's own style and runtime (slot-frame.html).
    const doc = win.document, put = (parent, name, text) => { const node = doc.createElement(name); node.textContent = text; parent.append(node); return node; };
    put(doc.head, "style", given.inside.style);
    put(doc.body, "div", "").id = given.inside.id;
    put(doc.body, "script", given.inside.script);
    const channel = new win.MessageChannel();
    this.port = channel.port1;
    let from = 0, count = 0, loud = false;
    this.port.onmessage = ({ data }) => {
      const now = Date.now();
      if (now - from >= 1000) { from = now; count = 0; }
      if (loud) return;
      if (++count > RATE) { loud = true; this.tell("loud"); return; }
      this.tell("message", typeof data === "string" && data.length <= LIMIT ? data : "");
    };
    // The frame's runtime takes its end from "its parent", which here is itself.
    win.dispatchEvent(new win.MessageEvent("message", Cu.cloneInto({ data: { still: "slot", v: 1 }, source: win, ports: [channel.port2] }, win, { wrapReflectors: true })));
    this.tell("open");
  }
  receiveMessage({ name, data }) {
    if (name === "ping") return true;
    if (name === "message" && this.port) this.port.postMessage(Cu.cloneInto(data, this.contentWindow));
    if (name === "blur") Services.focus.clearFocus(this.contentWindow);
    return null;
  }
}

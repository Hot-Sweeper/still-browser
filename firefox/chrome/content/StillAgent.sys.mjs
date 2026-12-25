// Still agent bridge. AI agents (through `still mcp` or `still agent`) use
// this browser with the person's own tabs and sign-ins.
//
// Clients talk newline-delimited JSON over a socket only this user can open
// ($XDG_RUNTIME_DIR/still/browser/agent.sock; on Windows a loopback port plus a
// token in agent.json). The bridge drives pages through Firefox's own
// WebDriver BiDi engine, started in its "dynamic" mode that Firefox built for
// AI assistants: it does not set navigator.webdriver and does not change the
// profile's preferences. Page snapshots come from Playwright's injected
// script (still-agent-playwright.js), run in an isolated sandbox per frame.

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  Downloads: "resource://gre/modules/Downloads.sys.mjs",
  PlacesUtils: "resource://gre/modules/PlacesUtils.sys.mjs",
  NavigableManager: "chrome://remote/content/shared/NavigableManager.sys.mjs",
  LoginHelper: "resource://gre/modules/LoginHelper.sys.mjs",
  WebDriverBiDiConnection: "chrome://remote/content/webdriver-bidi/WebDriverBiDiConnection.sys.mjs",
  UserContextManager: "chrome://remote/content/shared/UserContextManager.sys.mjs",
  StillSync: "resource://still/StillSync.sys.mjs",
  localize: "resource://still/StillWords.sys.mjs"
});

const { setTimeout, clearTimeout, setInterval, clearInterval } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");

const PROTOCOL = 1;
// Agents are off until the person turns them on in Settings, after a plain
// warning of what an agent can do. Then each agent, by the name its client
// gives, asks once ("Claude Code wants to use Still as you"); the answer
// Allow is kept in PREF_ALLOWED and can be taken back in Settings. Debug
// profiles (tests, which already have full chrome access) skip the asking.
const PREF_ENABLED = "still.agent.enabled";
const PREF_ALLOWED = "still.agent.allowed";
const ASK_MS = 2 * 60 * 1000;
const OFF_NOTICE_MS = 60 * 1000;
const PREF_DIR = "still.agent.dir";
const PREF_DEBUG = "still.agent.debug";
const SANDBOX = "still-agent";
const IDLE_STOP_MS = 3 * 60 * 1000;
const CALL_TIMEOUT_MS = 30000;
// How long the agent waits for Still's pointer to reach an element on the
// page in front of you before acting, so you can follow what it does.
// A long move gets AIM_MS; a short hop right after another step (the next
// field of a form) gets less, down to AIM_MIN_MS, and the pointer moves
// faster to match.
const AIM_MS = 160;
const AIM_MIN_MS = 60;
// After an action Still waits for the page to finish reacting, by watching
// it rather than pausing a fixed time: done once the page has had no DOM
// change or scrolling for QUIET_MS and no recent request is still loading.
// SETTLE_MS caps that for a page that keeps moving; a page load gets LOAD_MS,
// content fetched after the action up to FETCH_MS.
const QUIET_MS = 80;
// ...or sooner: QUIET_IDLE_MS without changes once the page's event loop has
// had an idle moment after the last change (nothing left queued to run).
const QUIET_IDLE_MS = 30;
const SETTLE_MS = 800;
const LOAD_MS = 10000;
const FETCH_MS = 3000;
// A slow page counts as there once its content has been up and unchanged
// for EARLY_STILL_MS, checked from EARLY_AFTER_MS after the load began.
const EARLY_AFTER_MS = 700;
const EARLY_STILL_MS = 400;
// A click or key press after which nothing at all has changed yet: sites
// often answer after a short timer (a menu, a modal, a submit), so wait this
// long for a first change before saying nothing happened.
const PATIENCE_MS = 600;
// How long a dropdown gets to show its options after opening (or after
// typing into an autocomplete field).
const OPTION_WAIT_MS = 1500;
// Transitions and animations ending within this long are waited for.
const ENDING_MS = 700;
// Requests older than this are long polls or analytics, not the answer to
// the action.
const FETCH_FRESH_MS = 1500;
const FETCH_IGNORED = new Set(["image", "img", "imageset", "media", "video", "audio", "track", "font", "beacon", "ping", "websocket"]);
// Tabs the agent works in stay awake (see keepAwake) until it has left them
// alone this long.
const AWAKE_MS = 30000;
// What an agent reads in place of a password.
const HIDDEN = "••••••••";

// Page side of settling. A probe per document counts DOM changes and notes
// the last one; its token tells one document from the next. Style changes
// count once per element in 200 ms, so animation loops still go quiet.
// Open shadow roots (web components) are watched too, as they are found.
const PROBE = `const probe = globalThis.__stillProbe || (globalThis.__stillProbe = (() => {
  const p = { token: Math.random().toString(36).slice(2), count: 0, version: 0, last: performance.now(), shown: new Set() };
  const styled = new WeakMap();
  const SHOWS = new Set(["hidden", "open", "aria-hidden"]);
  const options = { subtree: true, childList: true, attributes: true, characterData: true, attributeOldValue: true };
  const roots = new WeakSet();
  const shadows = (node) => {
    if (!node || (node.nodeType !== 1 && node.nodeType !== 11)) return;
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_ELEMENT);
    for (let el = node.nodeType === 1 ? node : walker.nextNode(); el; el = walker.nextNode()) {
      const root = el.shadowRoot;
      if (root && !roots.has(root)) { roots.add(root); observer.observe(root, options); shadows(root); }
    }
  };
  const observer = new MutationObserver((records) => {
    const now = performance.now();
    let real = 0;
    for (const r of records) {
      if (r.type === "attributes") {
        if (r.oldValue === r.target.getAttribute(r.attributeName)) continue;
        if (r.attributeName === "style") {
          const seen = styled.get(r.target);
          styled.set(r.target, now);
          if (seen && now - seen < 200) continue;
        }
        if (SHOWS.has(r.attributeName) && p.shown.size < 300) p.shown.add(r.target);
      } else if (r.type === "childList") {
        for (const node of r.addedNodes) {
          if (p.shown.size < 300) p.shown.add(node.nodeType === 1 ? node : node.parentElement);
          shadows(node);
        }
      } else if (r.type === "characterData" && p.shown.size < 300) {
        p.shown.add(r.target.parentElement);
      }
      real++;
    }
    if (real) { p.count += real; p.version++; p.last = now; }
  });
  // What a snapshot shows can also change without a DOM change (a typed
  // value, focus, a CSS hover or transition): those bump the version, so a
  // kept snapshot is only reused while nothing at all happened.
  for (const type of ["input", "change", "focusin", "focusout", "mouseover", "mouseout", "transitionend", "animationend", "resize", "toggle", "load", "error"]) {
    addEventListener(type, () => { p.version++; }, { capture: true, passive: true });
  }
  observer.observe(document, options);
  shadows(document.documentElement);
  addEventListener("scroll", () => { p.last = performance.now(); }, { capture: true, passive: true });
  return p;
})());`;

const QUIET_FN = `(quiet, cap, base, patience, idleQuiet) => new Promise((resolve) => {
  ${PROBE}
  const ENDING_MS = ${ENDING_MS};
  const start = performance.now();
  // The last time the page's event loop had nothing to do.
  let idleAt = 0, asked = false;
  const askIdle = () => {
    if (asked || typeof requestIdleCallback !== "function") return;
    asked = true;
    requestIdleCallback((deadline) => { asked = false; if (!deadline.didTimeout) idleAt = performance.now(); }, { timeout: 250 });
  };
  askIdle();
  // Where things appeared since the action: elements that came or were
  // shown, grouped by their parent, the largest few, in the viewport.
  const shownBoxes = () => {
    const groups = new Map();
    for (const element of probe.shown) {
      if (!element?.isConnected || element === document.body || element === document.documentElement) continue;
      if (element.checkVisibility && !element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
      const rect = element.getBoundingClientRect();
      if (rect.width < 4 || rect.height < 4) continue;
      const key = element.parentElement || element;
      const box = groups.get(key);
      if (!box) groups.set(key, { l: rect.left, t: rect.top, r: rect.right, b: rect.bottom });
      else Object.assign(box, { l: Math.min(box.l, rect.left), t: Math.min(box.t, rect.top), r: Math.max(box.r, rect.right), b: Math.max(box.b, rect.bottom) });
    }
    probe.shown.clear();
    const W = innerWidth, H = innerHeight;
    const boxes = [...groups.values()]
      .map((b) => ({ x: Math.max(0, b.l), y: Math.max(0, b.t), width: Math.min(W, b.r) - Math.max(0, b.l), height: Math.min(H, b.b) - Math.max(0, b.t) }))
      .filter((b) => b.width > 8 && b.height > 8 && b.width * b.height < W * H * 0.85)
      .sort((a, b) => b.width * b.height - a.width * a.height);
    const out = [];
    for (const box of boxes) {
      if (out.some((o) => box.x >= o.x - 2 && box.y >= o.y - 2 && box.x + box.width <= o.x + o.width + 2 && box.y + box.height <= o.y + o.height + 2)) continue;
      out.push(box);
      if (out.length === 3) break;
    }
    return out;
  };
  // A menu fading out is still on the page until its CSS transition or
  // animation ends (no DOM change says so). One that ends in a moment is
  // waited for, so the answer does not show a closed menu as open.
  // Things fading in are already there and usable, so they are not.
  const ending = () => {
    if (performance.now() - start > ENDING_MS || !document.getAnimations) return false;
    for (const animation of document.getAnimations()) {
      if (animation.playState !== "running") continue;
      const timing = animation.effect?.getComputedTiming?.();
      if (!timing || !Number.isFinite(timing.endTime) || timing.localTime == null) continue;
      const left = (timing.endTime - timing.localTime) / Math.abs(animation.playbackRate || 1);
      if (!(left > 0 && left < ENDING_MS)) continue;
      const frames = animation.effect.getKeyframes?.() || [];
      const end = frames[frames.length - 1];
      if (end && end.opacity !== undefined && parseFloat(end.opacity) < 0.05) return true;
    }
    return false;
  };
  const check = () => {
    const now = performance.now();
    const busy = document.readyState === "loading" || !!document.querySelector('[aria-busy="true"]');
    const waiting = probe.count === base && now - start < patience;
    const last = Math.max(probe.last, start);
    const still = now - last;
    const settled = still >= quiet || (still >= idleQuiet && idleAt > last);
    if ((settled && !busy && !waiting && !ending()) || now - start >= cap) {
      resolve({ token: probe.token, count: probe.count, busy, url: location.href, boxes: shownBoxes() });
    } else {
      if (idleAt <= last) askIdle();
      setTimeout(check, 8);
    }
  };
  setTimeout(check, 8);
})`;
// A page in a hidden agent tab (or a window in the background) does not
// have focus, so Firefox moves focus there without any focus, blur,
// focusin or focusout events, and a search box that sets itself up on
// focus (suggestions, a date picker) never does. After the agent clicks or
// presses keys, the events focus would have fired are fired here.
const FOCUS_FN = `() => {
  ${PROBE}
  if (document.hasFocus()) { probe.focused = null; return false; }
  let active = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  if (active === document.body || active === document.documentElement) active = null;
  const before = probe.focused?.deref() || null;
  if (active === before) return false;
  const fire = (el, type, bubbles, related) => el.dispatchEvent(new FocusEvent(type, { bubbles, composed: true, relatedTarget: related }));
  if (before?.isConnected) { fire(before, "blur", false, active); fire(before, "focusout", true, active); }
  if (active) { fire(active, "focus", false, before); fire(active, "focusin", true, before); }
  probe.focused = active ? new WeakRef(active) : null;
  return true;
}`;
// Scrolling a page or the scroll area around an element. Modes: "where"
// (position, and a point to aim the wheel at), "scroll" (scroll by the
// deltas now), "ensure:top:left" (after a wheel from there: once it has
// stopped, go the rest of the way; Firefox moves at most a page per wheel).
const SCROLL_FN = `(el, dx, dy, mode) => new Promise((resolve) => {
  const page = document.scrollingElement || document.documentElement;
  let box = page;
  for (let n = el; n && n !== page && n !== document.body; n = n.parentElement) {
    const style = getComputedStyle(n);
    const vertical = dy !== 0;
    if (/auto|scroll|overlay/.test(vertical ? style.overflowY : style.overflowX)
      && (vertical ? n.scrollHeight > n.clientHeight + 1 : n.scrollWidth > n.clientWidth + 1)) { box = n; break; }
  }
  const where = () => {
    const rect = box === page ? { left: 0, top: 0, width: innerWidth, height: innerHeight } : box.getBoundingClientRect();
    const top = Math.round(box.scrollTop), max = Math.max(0, box.scrollHeight - box.clientHeight);
    return { page: box === page, top, left: Math.round(box.scrollLeft), max, end: top >= max - 2,
      x: rect.left + Math.min(rect.width, innerWidth) / 2, y: rect.top + Math.min(rect.height, innerHeight) / 2 };
  };
  if (mode === "where") { resolve(where()); return; }
  const scroll = () => { box.scrollBy({ left: dx, top: dy, behavior: "instant" }); resolve(where()); };
  if (mode === "scroll") { scroll(); return; }
  const [, top, left] = mode.split(":").map(Number);
  const wantTop = Math.min(Math.max(0, top + dy), box.scrollHeight - box.clientHeight);
  const wantLeft = Math.min(Math.max(0, left + dx), box.scrollWidth - box.clientWidth);
  const start = performance.now();
  let last = [top, left], still = start;
  const check = () => {
    const now = performance.now();
    const at = [Math.round(box.scrollTop), Math.round(box.scrollLeft)];
    if (at[0] !== last[0] || at[1] !== last[1]) { last = at; still = now; }
    const moved = at[0] !== top || at[1] !== left;
    if ((!moved && now - start > 150) || (moved && now - still > 50) || now - start > 600) {
      if (Math.abs(at[0] - wantTop) > 2 || Math.abs(at[1] - wantLeft) > 2) box.scrollTo({ top: wantTop, left: wantLeft, behavior: "instant" });
      resolve(where());
    } else setTimeout(check, 16);
  };
  setTimeout(check, 16);
})`;
const encoder = new TextEncoder();

const KEYS = {
  enter: "", return: "", tab: "", escape: "", esc: "", backspace: "",
  delete: "", insert: "", space: " ", home: "", end: "", pageup: "",
  pagedown: "", arrowleft: "", arrowup: "", arrowright: "", arrowdown: "",
  left: "", up: "", right: "", down: "", shift: "", control: "",
  ctrl: "", alt: "", meta: "", cmd: "", super: "",
  f1: "", f2: "", f3: "", f4: "", f5: "", f6: "",
  f7: "", f8: "", f9: "", f10: "", f11: "", f12: ""
};
const MODIFIERS = new Set(["", "", "", ""]);

// Sites whose sign-in cookie is known, for "where am I signed in".
const KNOWN_SESSIONS = [
  ["google.com", "Google", ["SID", "__Secure-1PSID", "__Secure-3PSID"]],
  ["github.com", "GitHub", ["user_session", "logged_in"]],
  ["gitlab.com", "GitLab", ["_gitlab_session"]],
  ["x.com", "X", ["auth_token"]],
  ["twitter.com", "Twitter", ["auth_token"]],
  ["facebook.com", "Facebook", ["c_user"]],
  ["instagram.com", "Instagram", ["sessionid"]],
  ["reddit.com", "Reddit", ["reddit_session", "token_v2"]],
  ["linkedin.com", "LinkedIn", ["li_at"]],
  ["amazon.com", "Amazon", ["at-main", "sess-at-main"]],
  ["amazon.de", "Amazon", ["at-acbde", "sess-at-acbde"]],
  ["microsoft.com", "Microsoft", ["MSPAuth", "ESTSAUTH", "ESTSAUTHPERSISTENT"]],
  ["live.com", "Microsoft", ["MSPAuth", "ESTSAUTH", "ESTSAUTHPERSISTENT", "__Host-MSAAUTH"]],
  ["slack.com", "Slack", ["d"]],
  ["notion.so", "Notion", ["token_v2"]],
  ["openai.com", "OpenAI", ["__Secure-next-auth.session-token"]],
  ["chatgpt.com", "ChatGPT", ["__Secure-next-auth.session-token"]],
  ["claude.ai", "Claude", ["sessionKey"]],
  ["anthropic.com", "Anthropic", ["sessionKey"]],
  ["netflix.com", "Netflix", ["NetflixId"]],
  ["spotify.com", "Spotify", ["sp_dc"]],
  ["twitch.tv", "Twitch", ["auth-token"]],
  ["apple.com", "Apple", ["myacinfo"]],
  ["proton.me", "Proton", ["AUTH-"]],
  ["discord.com", "Discord", ["__Secure-recent_mfa"]],
  ["youtube.com", "YouTube", ["__Secure-3PSID", "SID", "LOGIN_INFO"]],
  ["paypal.com", "PayPal", ["login_email", "id_token"]],
  ["ebay.de", "eBay", ["s", "nonsession"]],
  ["vercel.com", "Vercel", ["authorization"]],
  ["figma.com", "Figma", ["figma.st"]],
  ["stackoverflow.com", "Stack Overflow", ["acct"]],
  ["huggingface.co", "Hugging Face", ["token"]],
  ["npmjs.com", "npm", ["npm-session"]]
];
const SESSION_COOKIE = /(^|[_.-])(session|sess|sid|auth|token|logged_?in|login|jwt|access)([_.-]|$)/i;

let playwrightSource = null;
let started = false;

// ---------------------------------------------------------------- helpers

function agentDir() {
  const custom = Services.prefs.getStringPref(PREF_DIR, "");
  if (custom) return custom;
  if (Services.appinfo.OS === "WINNT") {
    return PathUtils.join(Services.dirsvc.get("LocalAppData", Ci.nsIFile).path, "Still");
  }
  const runtime = Services.env.get("XDG_RUNTIME_DIR");
  // Its own folder: the sandbox opens this one only, never still/ with the sync service's socket.
  return runtime ? PathUtils.join(runtime, "still", "browser") : PathUtils.join(PathUtils.tempDir, `still-${Services.env.get("USER") || "user"}`);
}

function fail(message, code = "error") {
  const error = new Error(message);
  error.code = code;
  return error;
}

function withTimeout(promise, ms, what) {
  let timer;
  return Promise.race([
    promise,
    new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(fail(`${what} timed out after ${Math.round(ms / 1000)} s`, "timeout")), ms);
    })
  ]).finally(() => clearTimeout(timer));
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Firefox's automation engine also opens a server on port 9222 and quits the
// whole browser when that port is taken (a Chrome debug session, an Electron
// app, a second Still). Still talks to the engine inside the browser and never
// uses that server, so while Still starts the engine it binds any free port.
async function anyFreePort(start) {
  const { HttpServer } = ChromeUtils.importESModule("chrome://remote/content/server/httpd.sys.mjs");
  const proto = HttpServer.prototype;
  const original = proto._start;
  proto._start = function (port, ...rest) { return original.call(this, -1, ...rest); };
  try {
    return await start();
  } finally {
    proto._start = original;
  }
}

function binaryString(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return out;
}

function allowedAgents() {
  try {
    const list = JSON.parse(Services.prefs.getStringPref(PREF_ALLOWED, "[]"));
    return Array.isArray(list) ? list.filter((name) => typeof name === "string") : [];
  } catch {
    return [];
  }
}

function setAllowedAgents(list) {
  Services.prefs.setStringPref(PREF_ALLOWED, JSON.stringify([...new Set(list)]));
}

// Still's side chat is the person asking an agent directly, so that agent
// may act even while agents are off, without the once-only question. Still
// knows it two ways: an agent Still starts itself (ACP) carries a pass made
// fresh each launch (STILL_AGENT_CHAT), and a T3 Code chat runs in T3's
// scratch folder named after its thread, where Still's MCP server starts too.
const chatPass = Services.uuid.generateUUID().toString().replace(/[{}-]/g, "");
const chatThreads = new Set();

function isSideChat(hello) {
  if (typeof hello?.chat === "string" && hello.chat === chatPass) return true;
  const cwd = typeof hello?.cwd === "string" ? hello.cwd : "";
  if (!cwd.startsWith("/")) return false;
  try {
    const scratch = PathUtils.join(Services.dirsvc.get("Home", Ci.nsIFile).path, ".t3", "scratch");
    if (PathUtils.parent(cwd) !== scratch) return false;
  } catch {
    return false;
  }
  const tail = PathUtils.filename(cwd).match(/-([0-9a-f]{8})$/)?.[1];
  return Boolean(tail && chatThreads.has(tail));
}

function stillWindow() {
  for (const win of Services.wm.getEnumerator("navigator:browser")) {
    if (!win.closed && win.document.documentElement.hasAttribute("still") && win.StillChrome) return win;
  }
  return null;
}

function allTabs() {
  const tabs = [];
  for (const win of Services.wm.getEnumerator("navigator:browser")) {
    if (win.closed || !win.gBrowser) continue;
    for (const tab of win.gBrowser.tabs) if (!tab.closing) tabs.push(tab);
  }
  return tabs;
}

function tabUrl(tab) {
  return tab.linkedBrowser?.currentURI?.spec || "";
}

function tabById(id) {
  const wanted = Number(id);
  const tab = allTabs().find((candidate) => candidate.linkedBrowser?.browserId === wanted);
  if (!tab) throw fail(`No tab with id ${id}. Call tabs to see the open tabs.`, "no_tab");
  return tab;
}

function contextIdForTab(tab) {
  return lazy.NavigableManager.getIdForBrowser(tab.linkedBrowser);
}

function tabForContext(contextId) {
  return allTabs().find((tab) => contextIdForTab(tab) === contextId) || null;
}

function describeTab(tab) {
  const win = tab.ownerDocument.defaultView;
  const still = win.StillChrome;
  const browser = tab.linkedBrowser;
  const info = {
    id: browser.browserId,
    title: tab.label || "",
    url: tabUrl(tab),
    active: win.gBrowser.selectedTab === tab && win === Services.wm.getMostRecentBrowserWindow(),
    loading: tab.hasAttribute("busy"),
    agent: Boolean(tab.stillAgent),
    place: "slot"
  };
  if (still) {
    const slot = still.slotIndex?.(tab);
    if (tab.stillAgent || tab.hidden) info.place = "agent";
    else if (slot >= 0) info.slot = slot + 1;
  } else {
    info.place = "popup";
    const opener = browser.browsingContext?.opener?.top?.embedderElement;
    const openerTab = opener && opener.ownerDocument.defaultView.gBrowser?.getTabForBrowser(opener);
    if (openerTab) info.opener = openerTab.linkedBrowser.browserId;
  }
  if (tab.soundPlaying) info.audible = true;
  return info;
}

function keyValue(name) {
  if (name.length === 1) return name;
  const key = KEYS[name.toLowerCase()];
  if (!key) throw fail(`Unknown key "${name}". Use names like Enter, Tab, Escape, ArrowDown, Control+a.`, "bad_key");
  return key;
}

function keyActions(combo) {
  // "Control+Shift+K" or "Enter"; a lone "+" is the plus key.
  const parts = combo === "+" ? ["+"] : combo.split(/\+(?!$)/).map((part) => part.trim()).filter(Boolean);
  const values = parts.map(keyValue);
  const actions = [];
  for (const value of values) actions.push({ type: "keyDown", value });
  for (const value of [...values].reverse()) actions.push({ type: "keyUp", value });
  return actions;
}

function textActions(text) {
  const actions = [];
  for (const char of text) {
    const value = char === "\n" ? "" : char;
    actions.push({ type: "keyDown", value }, { type: "keyUp", value });
  }
  return actions;
}

// ------------------------------------------------------------ BiDi client

// STILL_AGENT_PROFILE=1: each request prints its engine calls and waits
// with their times to the browser's output (for tools/bench-agent.js).
const PROFILE = Services.env.get("STILL_AGENT_PROFILE") === "1";
let trace = null;
function traced(label, promise) {
  if (!trace) return promise;
  const list = trace, start = ChromeUtils.now();
  const done = () => list.push(`${label} ${Math.round(ChromeUtils.now() - start)}`);
  promise.then(done, done);
  return promise;
}

class BidiClient {
  constructor(onEvent, onClose) {
    this.onEvent = onEvent;
    this.onClose = onClose;
    this.nextId = 0;
    this.pending = new Map();
    this.socket = null;
    this.open = false;
  }

  // Connect in-process: Firefox's BiDi connection only needs an object that
  // behaves like a WebSocket, so no socket, port or Origin check is involved
  // and no other program can reach this session.
  connect(webDriverBiDi) {
    const client = this;
    const listeners = { message: new Set(), close: new Set() };
    const fire = (type, event) => {
      for (const listener of [...listeners[type]]) {
        try { typeof listener === "function" ? listener(event) : listener.handleEvent({ type, ...event }); } catch (error) { console.error(error); }
      }
    };
    this.socket = {
      addEventListener(type, listener) { listeners[type]?.add(listener); },
      removeEventListener(type, listener) { listeners[type]?.delete(listener); },
      // Engine to client.
      send(text) { Promise.resolve().then(() => client.receive(text)); },
      close() {
        Promise.resolve().then(() => {
          fire("close", {});
          if (client.open) { client.open = false; client.rejectAll(); client.onClose?.(); }
        });
      }
    };
    this.deliver = (text) => Promise.resolve().then(() => fire("message", { data: text }));
    this.connection = new lazy.WebDriverBiDiConnection(this.socket, { close() {} });
    webDriverBiDi.addSessionlessConnection(this.connection);
    this.open = true;
  }

  rejectAll() {
    for (const { reject } of this.pending.values()) reject(fail("The browser engine connection closed", "closed"));
    this.pending.clear();
  }

  receive(text) {
    let message;
    try { message = JSON.parse(text); } catch { return; }
    if (message.id !== undefined && this.pending.has(message.id)) {
      const { resolve, reject } = this.pending.get(message.id);
      this.pending.delete(message.id);
      if (message.type === "error") reject(fail(message.message || message.error, message.error));
      else resolve(message.result);
    } else if (message.type === "event") {
      try { this.onEvent(message.method, message.params); } catch (error) { console.error(error); }
    }
  }

  send(method, params = {}, timeout = CALL_TIMEOUT_MS) {
    if (!this.open) return Promise.reject(fail("The browser engine is not connected", "closed"));
    const id = ++this.nextId;
    const promise = new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
    this.deliver(JSON.stringify({ id, method, params }));
    if (trace) traced(method === "script.callFunction" ? `call:${String(params.functionDeclaration).replace(/\s+/g, " ").slice(0, 28)}` : method, promise);
    return withTimeout(promise, timeout, method).catch((error) => {
      this.pending.delete(id);
      throw error;
    });
  }

  close() {
    if (!this.open) return;
    this.open = false;
    try { this.connection?.close(); } catch {}
    this.rejectAll();
  }
}

// ------------------------------------------------------- control clients

let connectionCount = 0;

class Connection {
  constructor(bridge, transport) {
    this.bridge = bridge;
    this.transport = transport;
    this.input = transport.openInputStream(0, 0, 0).QueryInterface(Ci.nsIAsyncInputStream);
    this.output = transport.openOutputStream(0, 0, 0).QueryInterface(Ci.nsIAsyncOutputStream);
    this.reader = Cc["@mozilla.org/binaryinputstream;1"].createInstance(Ci.nsIBinaryInputStream);
    this.reader.setInputStream(this.input);
    this.decoder = new TextDecoder();
    this.buffer = "";
    this.queue = [];
    this.closed = false;
    this.client = "agent";
    this.id = ++connectionCount;
    this.authorized = !bridge.token;
    this.events = [];
    this.QueryInterface = ChromeUtils.generateQI(["nsIInputStreamCallback", "nsIOutputStreamCallback"]);
    this.input.asyncWait(this, 0, 0, Services.tm.mainThread);
  }

  onInputStreamReady() {
    if (this.closed) return;
    let available = 0;
    try { available = this.input.available(); } catch { this.close(); return; }
    if (!available) { this.close(); return; }
    const bytes = this.reader.readByteArray(available);
    this.buffer += this.decoder.decode(new Uint8Array(bytes), { stream: true });
    let newline;
    while ((newline = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (line) this.bridge.handle(this, line);
    }
    if (this.buffer.length > 8 * 1024 * 1024) { this.close(); return; }
    this.input.asyncWait(this, 0, 0, Services.tm.mainThread);
  }

  send(message) {
    if (this.closed) return;
    this.queue.push(encoder.encode(JSON.stringify(message) + "\n"));
    this.flush();
  }

  flush() {
    while (this.queue.length && !this.closed) {
      const chunk = this.queue[0];
      const piece = chunk.subarray(0, 0x10000);
      let written;
      try {
        written = this.output.write(binaryString(piece), piece.length);
      } catch (error) {
        if (error.result === Cr.NS_BASE_STREAM_WOULD_BLOCK) { this.output.asyncWait(this, 0, 0, Services.tm.mainThread); return; }
        this.close();
        return;
      }
      if (written < chunk.length) this.queue[0] = chunk.subarray(written);
      else this.queue.shift();
    }
  }

  onOutputStreamReady() { this.flush(); }

  close() {
    if (this.closed) return;
    this.closed = true;
    try { this.input.close(); } catch {}
    try { this.output.close(); } catch {}
    try { this.transport.close(Cr.NS_OK); } catch {}
    this.bridge.dropConnection(this);
  }
}

// ------------------------------------------------------------- the bridge

class Bridge {
  constructor() {
    this.connections = new Set();
    this.server = null;
    this.token = "";
    this.bidi = null;
    this.engineStarting = null;
    this.idleTimer = null;
    this.frameSeq = new Map();
    this.snapshots = new Map(); // context -> the last snapshot and the page version it showed
    this.nextSeq = 1;
    this.prompts = new Map();
    this.promptWaiters = new Set();
    this.selfOpened = new Set();
    this.awake = new Map();
    this.awakeTimer = null;
    this.requests = new Map();
    this.netWatched = new Set();
    this.navigations = new Map();
    // Tabs opened by a page (a link with target=_blank, window.open): opener
    // top context -> [{ at, tab }], so an action can report them.
    this.openedBy = new Map();
    this.filled = new Map(); // tab id -> the passwords log_in typed there, and the site
  }

  // log_in's promise holds after the password is in the page too: until the
  // tab leaves that site, no answer about it contains the password, whichever
  // way the page or a script shows it (a "Show password" button, evaluate).
  keepFilled(tab, password) {
    if (!password) return;
    const id = tab.linkedBrowser.browserId;
    const kept = { site: siteOf(tabUrl(tab)), words: new Set(this.filledIn(id)) };
    // Also as a snapshot quotes it, and as an address carries it: from a script, and from a form.
    const inAddress = encodeURIComponent(password);
    for (const word of [password, JSON.stringify(password).slice(1, -1), password.replaceAll("'", "''"),
      inAddress, inAddress.replaceAll("'", "%27"), String(new URLSearchParams([["", password]])).slice(1)]) kept.words.add(word);
    this.filled.set(id, kept);
  }

  filledIn(id) {
    const kept = this.filled.get(Number(id));
    if (!kept) return [];
    const tab = allTabs().find((candidate) => candidate.linkedBrowser?.browserId === Number(id));
    if (tab && siteOf(tabUrl(tab)) === kept.site) return [...kept.words].sort((a, b) => b.length - a.length);
    this.filled.delete(Number(id));
    return [];
  }

  // The dialog (alert, confirm, prompt) open on a tab, read from Firefox's
  // dialog manager. The engine misses a dialog that opens while another
  // closes (an alert right after a confirm), so its events are not enough.
  dialogOf(top) {
    const known = this.prompts.get(top);
    const tab = tabForContext(top);
    let found = null;
    try {
      const args = contentDialog(tab)?.args;
      if (args) {
        const type = args.inPermitUnload ? "beforeunload" : /^alert/.test(args.promptType) ? "alert" : /^confirm/.test(args.promptType) ? "confirm" : /^prompt/.test(args.promptType) ? "prompt" : args.promptType;
        found = { context: top, type, message: args.text || "", defaultValue: args.value, found: true };
      }
    } catch {}
    if (!found) {
      // The engine's own entries go when it says the dialog closed.
      if (known?.found) { this.prompts.delete(top); return null; }
      return known || null;
    }
    if (known && known.message === found.message && known.type === found.type) return known;
    this.prompts.set(top, found);
    this.broadcast({ type: "dialog", tab: tab.linkedBrowser.browserId, dialog: found.type, message: found.message, defaultValue: found.defaultValue });
    return found;
  }

  // Resolves with "dialog" once a dialog opens on this page: on the engine's
  // event, or seen in the dialog manager.
  dialogWatch(context) {
    const top = topContextOf(context);
    let timer = 0, waiter = null;
    const promise = new Promise((resolve) => {
      waiter = (opened) => { if (opened === top || opened === context) resolve("dialog"); };
      this.promptWaiters.add(waiter);
      const check = () => { if (this.dialogOf(top)) resolve("dialog"); else timer = setTimeout(check, 30); };
      timer = setTimeout(check, 30);
    });
    return { promise, cancel: () => { clearTimeout(timer); this.promptWaiters.delete(waiter); } };
  }

  // Tabs this page opened since `since`, once they have finished loading
  // (bounded by `until`).
  async openedSince(top, since, until) {
    const list = (this.openedBy.get(top) || []).filter((entry) => entry.at >= since);
    if (!list.length) return [];
    const tabs = [];
    for (const entry of list) {
      while (!entry.tab && Date.now() < until) await sleep(20);
      if (entry.tab && !entry.tab.closing) tabs.push(entry.tab);
    }
    // A page that stays blank (a popup the opener writes into) waits less.
    const blankUntil = Math.min(until, Date.now() + 1500);
    while (tabs.some((tab) => tab.hasAttribute("busy") || (tabUrl(tab) === "about:blank" && Date.now() < blankUntil)) && Date.now() < until) await sleep(25);
    for (const tab of tabs) this.keepAwake(tab);
    return tabs;
  }

  // A page the agent works in runs like the page in front of you. Hidden
  // tabs are background tabs to Firefox: their timers slow to about one a
  // second and animation frames stop, so sites crawl and look hidden to
  // themselves. Still wakes the tabs the agent uses and lets them sleep again
  // once it has left them alone for AWAKE_MS.
  keepAwake(tab) {
    const browser = tab?.linkedBrowser;
    if (!browser || tab.closing) return;
    if (this.awake.has(tab)) this.awake.set(tab, Date.now());
    else if (!browser.docShellIsActive) {
      try { browser.docShellIsActive = true; } catch { return; }
      this.awake.set(tab, Date.now());
    }
    if (!this.awakeTimer && this.awake.size) this.awakeTimer = setInterval(() => this.sleepIdleTabs(), 5000);
  }

  sleepIdleTabs(all = false) {
    const now = Date.now();
    for (const [tab, used] of this.awake) {
      if (!all && now - used < AWAKE_MS) continue;
      this.awake.delete(tab);
      if (tab.closing || !tab.linkedBrowser) continue;
      const gBrowser = tab.ownerDocument?.defaultView?.gBrowser;
      const shown = tab.selected || (gBrowser?.selectedTab?.splitview && tab.splitview === gBrowser.selectedTab.splitview);
      if (!shown) { try { tab.linkedBrowser.docShellIsActive = false; } catch {} }
    }
    if (!this.awake.size) { clearInterval(this.awakeTimer); this.awakeTimer = null; }
  }

  // Requests of the pages the agent acts on, so settling can wait for
  // content fetched in answer to an action.
  async watchNetwork(context) {
    const top = topContextOf(context);
    if (this.netWatched.has(top)) return;
    this.netWatched.add(top);
    try {
      await (await this.engine()).send("session.subscribe", {
        events: ["network.beforeRequestSent", "network.responseCompleted", "network.fetchError"], contexts: [top]
      });
    } catch {
      this.netWatched.delete(top);
    }
  }

  pendingRequests(top) {
    const now = Date.now();
    let count = 0;
    for (const [id, request] of this.requests) {
      if (now - request.at > 60000) { this.requests.delete(id); continue; }
      if (request.top === top && now - request.at < FETCH_FRESH_MS && !FETCH_IGNORED.has(request.kind)) count++;
    }
    return count;
  }

  // Before an action: this document's token and change count.
  async mark(context) {
    await this.watchNetwork(context);
    const at = Date.now();
    try { return { ...unpack(await this.call(context, `() => { ${PROBE} probe.shown.clear(); return { token: probe.token, count: probe.count }; }`)), at }; } catch { return null; }
  }

  // `idle: false` after a page load: a new page keeps starting things for a
  // moment (banners, late scripts), so it gets the full quiet time.
  quiet(context, cap, { base = -1, patience = 0, idle = true } = {}) {
    return this.call(context, QUIET_FN, [QUIET_MS, cap, base, patience, idle ? QUIET_IDLE_MS : QUIET_MS].map((value) => ({ type: "number", value })), { timeout: cap + 5000 }).then(unpack);
  }

  // Resolves when a page load starts in this tab (or frame) after `since`:
  // a page script waiting in the old page would never answer.
  navigationAfter(tab, context, since) {
    const top = contextIdForTab(tab);
    const started = () => (this.navigations.get(top) || 0) >= since || (this.navigations.get(context) || 0) >= since || tab.hasAttribute("busy");
    let timer = 0;
    const promise = new Promise((resolve) => {
      const check = () => { if (started()) resolve("navigation"); else timer = setTimeout(check, 20); };
      check();
    });
    return { promise, cancel: () => clearTimeout(timer) };
  }

  // A page that is still loading but already shows its content: the body
  // has a real amount in it and has not grown for a moment, while something
  // slow (a script, an ad, a font) holds back the rest of the load. A person
  // would start reading here, so the agent can too.
  async contentUp(top) {
    try {
      const value = unpack(await this.call(top, `() => {
        ${PROBE}
        return { url: location.href, nodes: document.body ? document.body.getElementsByTagName("*").length : 0, still: performance.now() - probe.last };
      }`, [], { timeout: 1000 }));
      return value.url !== "about:blank" && value.nodes >= 30 && value.still >= EARLY_STILL_MS;
    } catch {
      return false;
    }
  }

  // Until the page has loaded or its content is up (see contentUp).
  async waitForLoad(tab, top, start) {
    while (tab.hasAttribute("busy") && Date.now() - start < LOAD_MS) {
      const waited = Date.now() - start;
      if (waited >= EARLY_AFTER_MS && await this.contentUp(top)) return "early";
      await sleep(waited >= EARLY_AFTER_MS ? 120 : 5);
    }
    return tab.hasAttribute("busy") ? "slow" : "loaded";
  }

  // After an action: wait until the page has finished reacting to it, then
  // say what happened (a new page, changes, nothing, or still loading).
  async settle(tab, context, before, { navigated = false, patient = false, since = before?.at } = {}) {
    const start = Date.now();
    since ??= start;
    const top = contextIdForTab(tab);
    let early = false;
    const dialogEffect = () => this.dialogEffect(tab, Date.now() - start);
    if (this.dialogOf(top)) return dialogEffect();
    let after = null;
    if (!navigated) {
      const load = this.navigationAfter(tab, context, since);
      // A page script waits in vain while a dialog is open (its timers stop).
      const dialog = this.dialogWatch(context);
      const opened = this.openWatch(top, since);
      const quiet = this.quiet(context, SETTLE_MS + (patient ? PATIENCE_MS : 0), { base: before?.count ?? -1, patience: patient ? PATIENCE_MS : 0 }).catch(() => null);
      after = await traced("settle.race", Promise.race([quiet, load.promise, dialog.promise, opened.promise]));
      load.cancel();
      dialog.cancel();
      opened.cancel();
      if (after === "dialog") return dialogEffect();
      if (after === "navigation") { navigated = true; after = null; }
      // A new tab is the answer; this page may not change at all.
      if (after === "opened") after = await this.quiet(context, 150).catch(() => null);
    }
    if (this.dialogOf(top)) return dialogEffect();
    // A different document, or a load that has just started (a link, a form).
    if (!navigated) navigated = !after || Boolean(before && after.token !== before.token) || tab.hasAttribute("busy");
    if (navigated) {
      const load = await traced("settle.busy", this.waitForLoad(tab, top, start));
      early = load !== "loaded";
      after = await traced("settle.loadquiet", this.quiet(top, early ? 300 : 1500, { idle: false }).catch(() => null));
    }
    let fetched = false, fetching = false;
    // A page shown early is still fetching plenty; that is what "loading" says.
    if (!early) await traced("settle.fetch", (async () => { while (this.pendingRequests(top) && Date.now() - start < FETCH_MS) { fetched = true; await sleep(20); } })());
    // Still waiting when the time ran out; a request that starts after the
    // answer came is a beacon or a poll, not more of the page.
    if (!early) fetching = this.pendingRequests(top) > 0;
    if (fetched) {
      const later = await this.quiet(navigated ? top : context, 600).catch(() => null);
      // What arrived with the fetch replaces placeholders seen before it.
      if (later) after = { ...later, boxes: later.boxes?.length ? later.boxes : after?.boxes || [] };
    }
    // Let the person see what changed, on the page in front of them.
    if (!navigated && after?.boxes?.length && (navigated ? top : context) === top) {
      try { stillWindow()?.StillChrome.agent?.changed?.(tab, after.boxes.slice(0, 3)); } catch (error) { console.error(error); }
    }
    const opened = await traced("settle.opened", this.openedSince(top, since, Date.now() + LOAD_MS));
    return {
      navigated,
      changed: navigated || !before || !after || after.count !== before.count,
      loading: early || fetching || tab.hasAttribute("busy") || Boolean(after?.busy),
      ...(opened.length ? { opened: opened.map((item) => item.linkedBrowser.browserId) } : {}),
      ms: Date.now() - start
    };
  }

  // What an action that ended in a dialog reports.
  dialogEffect(tab, ms = 0) {
    const prompt = this.dialogOf(contextIdForTab(tab));
    return prompt ? { dialog: { type: prompt.type, message: prompt.message }, ms } : null;
  }

  // Resolves with "opened" once this page opens a tab after `since`.
  openWatch(top, since) {
    let timer = 0;
    const promise = new Promise((resolve) => {
      const check = () => { if ((this.openedBy.get(top) || []).some((entry) => entry.at >= since)) resolve("opened"); else timer = setTimeout(check, 20); };
      check();
    });
    return { promise, cancel: () => clearTimeout(timer) };
  }

  // ------------------------------------------------------ socket server

  async listen() {
    const dir = agentDir();
    await IOUtils.makeDirectory(dir, { createAncestors: true, permissions: 0o700 });
    try { await IOUtils.setPermissions(dir, 0o700); } catch {}
    const server = Cc["@mozilla.org/network/server-socket;1"].createInstance(Ci.nsIServerSocket);
    const info = { protocol: PROTOCOL, pid: Services.appinfo.processID };
    if (Services.appinfo.OS === "WINNT") {
      this.token = Services.uuid.generateUUID().toString().replace(/[{}-]/g, "") + Services.uuid.generateUUID().toString().replace(/[{}-]/g, "");
      server.initSpecialConnection(-1, Ci.nsIServerSocket.LoopbackOnly, -1);
      Object.assign(info, { port: server.port, token: this.token });
    } else {
      const socketPath = PathUtils.join(dir, "agent.sock");
      await IOUtils.remove(socketPath, { ignoreAbsent: true });
      const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
      file.initWithPath(socketPath);
      server.initWithFilename(file, 0o600, -1);
      info.socket = socketPath;
    }
    server.asyncListen({
      QueryInterface: ChromeUtils.generateQI(["nsIServerSocketListener"]),
      onSocketAccepted: (socket, transport) => this.connections.add(new Connection(this, transport)),
      onStopListening: () => {}
    });
    this.server = server;
    this.infoPath = PathUtils.join(dir, "agent.json");
    await IOUtils.writeUTF8(this.infoPath, JSON.stringify(info), { mode: "overwrite" });
    try { await IOUtils.setPermissions(this.infoPath, 0o600); } catch {}
    Services.obs.addObserver(() => this.shutdown(), "quit-application-granted");
  }

  shutdown() {
    for (const connection of [...this.connections]) connection.close();
    try { this.server?.close(); } catch {}
    this.server = null;
    if (this.infoPath) IOUtils.remove(this.infoPath, { ignoreAbsent: true }).catch(() => {});
    this.stopEngine();
  }

  dropConnection(connection) {
    this.connections.delete(connection);
    // An agent that leaves while it is being asked about takes its question
    // with it, unless another connection of the same agent still waits.
    if (connection.asking && ![...this.connections].some((other) => other.asking && other.client === connection.client)) {
      try { stillWindow()?.StillChrome.agent?.unask?.(connection.client); } catch {}
    }
    this.updateUi();
    // Its hidden tabs are no longer needed once it is gone.
    try { stillWindow()?.StillChrome.agent?.ownerLeft(connection.id); } catch (error) { console.error(error); }
    if (!this.connections.size) {
      clearTimeout(this.idleTimer);
      this.idleTimer = setTimeout(() => { if (!this.connections.size) this.stopEngine(); }, IDLE_STOP_MS);
    }
  }

  clients() {
    // Only agents let in count as connected; one still asking does not.
    return [...this.connections].filter((connection) => connection.authorized && connection.allowed).map((connection) => connection.client);
  }

  updateUi(activity) {
    const win = stillWindow();
    try { win?.StillChrome.agent?.update({ clients: this.clients(), engine: Boolean(this.bidi?.open), activity }); } catch (error) { console.error(error); }
  }

  async handle(connection, line) {
    let message;
    try { message = JSON.parse(line); } catch { connection.send({ error: { message: "Invalid JSON", code: "bad_request" } }); return; }
    const { id, method, params = {} } = message;
    let filled = [];
    try {
      if (method === "hello") {
        if (this.token && params.token !== this.token) throw fail("Wrong token", "unauthorized");
        connection.authorized = true;
        connection.client = String(params.client || "agent").slice(0, 60);
        connection.hello = { chat: params.chat, cwd: params.cwd };
        if (isSideChat(connection.hello)) this.markSideChat(connection);
        else if (Services.prefs.getBoolPref(PREF_ENABLED, false)
          && (Services.prefs.getBoolPref(PREF_DEBUG, false) || allowedAgents().includes(connection.client))) connection.allowed = true;
        this.updateUi();
        connection.send({ id, result: { still: true, protocol: PROTOCOL, version: Services.appinfo.version } });
        return;
      }
      if (!connection.authorized) throw fail("Say hello with the token first", "unauthorized");
      // A T3 chat's thread may become known only after its agent said hello.
      if (!connection.chat && isSideChat(connection.hello)) this.markSideChat(connection);
      if (!connection.chat && !Services.prefs.getBoolPref(PREF_ENABLED, false)) {
        this.refusedWhileOff(connection);
        throw fail("Agent access is off in Still. Ask the person to turn on Settings > Agents > Let agents use Still, then try again.", "disabled");
      }
      if (!(await this.allowed(connection))) {
        throw fail(`The person did not allow ${connection.client} to use Still. Ask them before trying again.`, "not_allowed");
      }
      const handler = METHODS[method];
      if (!handler) throw fail(`Unknown method ${method}`, "unknown_method");
      clearTimeout(this.idleTimer);
      this.caller = connection;
      if (params.tab != null) { try { this.keepAwake(tabById(params.tab)); } catch {} }
      filled = this.filledIn(params.tab);
      const started = PROFILE ? ChromeUtils.now() : 0;
      if (PROFILE) trace = [];
      const result = await handler.call(this, params, connection);
      if (PROFILE) { dump(`PROF ${method} ${Math.round(ChromeUtils.now() - started)} | ${trace.join(" | ")}\n`); trace = null; }
      const events = this.takeEvents(connection);
      connection.send({ id, result: hideWords(result, [...filled, ...this.filledIn(params.tab)]), ...(events.length ? { events } : {}) });
    } catch (error) {
      if (!(error instanceof Error) || !error.code) console.error("Still agent:", error);
      const events = this.takeEvents(connection);
      connection.send({ id, error: { message: hideWords(error?.message || String(error), [...filled, ...this.filledIn(params.tab)]), code: error?.code || "error" }, ...(events.length ? { events } : {}) });
    }
  }

  // A page can say what is in its fields in a dialog too.
  takeEvents(connection) {
    return connection.events.splice(0).map((event) => hideWords(event, this.filledIn(event.tab?.opener ?? event.tab?.id ?? event.tab)));
  }

  // Whether this agent may act: allowed before by name, or asked now in
  // the window. Calls made while the question is open wait for it.
  async allowed(connection) {
    if (connection.allowed) return true;
    if (connection.denied) return false;
    if (Services.prefs.getBoolPref(PREF_DEBUG, false) || allowedAgents().includes(connection.client)) {
      connection.allowed = true;
      return true;
    }
    connection.asking ||= (async () => {
      const win = stillWindow();
      if (!win?.StillChrome.agent?.ask) return false;
      let timer = 0;
      const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(false), ASK_MS); });
      try {
        return Boolean(await Promise.race([win.StillChrome.agent.ask(connection.client), timeout]));
      } catch (error) {
        console.error(error);
        return false;
      } finally {
        clearTimeout(timer);
        try { win.StillChrome.agent.unask?.(connection.client); } catch {}
      }
    })().then((yes) => {
      if (connection.closed) return false;
      if (yes) {
        connection.allowed = true;
        setAllowedAgents([...allowedAgents(), connection.client]);
        this.updateUi();
      } else {
        connection.denied = true;
      }
      connection.asking = null;
      return yes;
    });
    return connection.asking;
  }

  markSideChat(connection) {
    connection.chat = true;
    connection.allowed = true;
    if (!connection.client.endsWith("(side chat)")) connection.client = `${connection.client} (side chat)`.slice(0, 60);
    this.updateUi();
  }

  // While agents are off, the person hears that one asked (at most once a
  // minute), with a way to Settings.
  refusedWhileOff(connection) {
    const now = Date.now();
    if (now - (this.offNoticeAt || 0) < OFF_NOTICE_MS) return;
    this.offNoticeAt = now;
    try { stillWindow()?.StillChrome.agent?.refused?.(connection.client); } catch (error) { console.error(error); }
  }

  // Tell every client about something it did not ask for (a popup, a dialog).
  broadcast(event) {
    for (const connection of this.connections) {
      if (connection.authorized && connection.allowed && connection.events.length < 50) connection.events.push(event);
    }
  }

  // ------------------------------------------------------------ engine

  async engine() {
    if (this.bidi?.open) return this.bidi;
    this.engineStarting ||= this.startEngine().finally(() => { this.engineStarting = null; });
    return this.engineStarting;
  }

  async startEngine() {
    const defaults = Services.prefs.getDefaultBranch("");
    defaults.setBoolPref("remote.experimental.dynamicstart.enabled", true);
    // Still shows its own indicator and Stop button instead of Firefox's
    // prompt and banners (which live in the toolbar Still hides).
    defaults.setBoolPref("remote.experimental.dynamicstart.prompt.enabled", false);
    defaults.setBoolPref("remote.experimental.dynamicstart.banner.enabled", false);
    defaults.setBoolPref("remote.experimental.dynamicstart.connectionbanner.enabled", false);
    // Firefox 156 puts dynamic sessions in a separate "remote control"
    // container, which would hide the person's sign-ins from their own
    // agent. Point that container at the default one instead.
    const manager = lazy.UserContextManager;
    if (!manager.__stillDefaultContext) {
      const original = manager.getUserContextIdsByName.bind(manager);
      manager.getUserContextIdsByName = (name) => name === "remote-control-container" ? ["default"] : original(name);
      manager.__stillDefaultContext = true;
    }
    const agent = Cc["@mozilla.org/remote/agent;1"].getService(Ci.nsIRemoteAgent).wrappedJSObject;
    let port = agent.running ? agent.port : await anyFreePort(() => agent.startAtRuntime({ isBrowserAutomation: false }));
    if (port === -1) throw fail("Firefox refused to start its automation engine", "engine");
    this.ownsEngine = !agent.isBrowserAutomationRunning;
    const bidi = new BidiClient((method, params) => this.onEngineEvent(method, params), () => {
      if (this.bidi === bidi) { this.bidi = null; this.updateUi(); }
    });
    if (!agent.webDriverBiDi) throw fail("Firefox's automation engine is not available", "engine");
    bidi.connect(agent.webDriverBiDi);
    await bidi.send("session.new", { capabilities: { alwaysMatch: { unhandledPromptBehavior: { default: "ignore" } } } });
    // Subscribing replays "created" events for tabs that already exist.
    this.replayed = new Set(allTabs().map(contextIdForTab));
    await bidi.send("session.subscribe", {
      events: ["browsingContext.contextCreated", "browsingContext.contextDestroyed", "browsingContext.userPromptOpened",
        "browsingContext.userPromptClosed", "browsingContext.downloadWillBegin", "browsingContext.navigationStarted"]
    });
    this.bidi = bidi;
    this.updateUi();
    return bidi;
  }

  async stopEngine() {
    const bidi = this.bidi;
    this.bidi = null;
    this.prompts.clear();
    this.requests.clear();
    this.netWatched.clear();
    this.snapshots.clear();
    this.sleepIdleTabs(true);
    if (bidi?.open) {
      try { await bidi.send("session.end", {}, 3000); } catch {}
      bidi.close();
    }
    if (this.ownsEngine) {
      try {
        const agent = Cc["@mozilla.org/remote/agent;1"].getService(Ci.nsIRemoteAgent).wrappedJSObject;
        if (agent.isDynamicStartRunning) await agent.stopAtRuntime();
      } catch (error) { console.error(error); }
    }
    this.updateUi();
  }

  onEngineEvent(method, params) {
    if (method === "browsingContext.userPromptOpened") {
      // Already seen in the dialog manager: told once.
      const known = this.prompts.get(params.context);
      this.prompts.set(params.context, params);
      for (const waiter of [...this.promptWaiters]) waiter(params.context);
      const tab = tabForContext(params.context);
      if (!(known?.found && known.message === params.message)) {
        this.broadcast({ type: "dialog", tab: tab?.linkedBrowser.browserId, dialog: params.type, message: params.message, defaultValue: params.defaultValue });
      }
    } else if (method === "browsingContext.userPromptClosed") {
      this.prompts.delete(params.context);
    } else if (method === "browsingContext.contextCreated" && !params.parent && !this.replayed?.delete(params.context)) {
      const opener = params.originalOpener ? topContextOf(params.originalOpener) : null;
      const entry = { at: Date.now(), tab: null };
      if (opener) {
        const list = (this.openedBy.get(opener) || []).filter((item) => Date.now() - item.at < 60000);
        list.push(entry);
        this.openedBy.set(opener, list);
      }
      // Let the tab finish attaching (and start its page) before describing it.
      let tries = 0;
      const describe = () => {
        const tab = tabForContext(params.context);
        if (!tab) { if (++tries < 40) setTimeout(describe, 25); else entry.at = 0; return; }
        if (!entry.tab && this.selfOpened.delete(tab.linkedBrowser.browserId)) { entry.at = 0; return; }
        entry.tab = tab;
        if (tabUrl(tab) === "about:blank" && ++tries < 40) { setTimeout(describe, 25); return; }
        const openerTab = opener ? tabForContext(opener) : null;
        // A page the agent works in opened it: it is the agent's tab too,
        // kept out of the slots and closed with the agent's other tabs.
        if (openerTab?.stillAgent && !tab.stillAgent && tab.hidden) {
          tab.stillAgent = true;
          tab.stillAgentOwner = openerTab.stillAgentOwner;
          tab.stillAgentUsed = Date.now();
          try { tab.ownerGlobal.SessionStore.setCustomTabValue(tab, "still-agent", "1"); } catch {}
          this.updateUi();
        }
        const info = describeTab(tab);
        if (openerTab) info.opener = openerTab.linkedBrowser.browserId;
        if (info.place === "popup" || info.agent || info.opener) this.broadcast({ type: "tab-opened", tab: info });
      };
      setTimeout(describe, 25);
    } else if (method === "browsingContext.contextDestroyed" && !params.parent) {
      this.frameSeq.delete(params.context);
      this.snapshots.delete(params.context);
      this.netWatched.delete(params.context);
      this.navigations.delete(params.context);
      this.openedBy.delete(params.context);
      this.broadcast({ type: "tab-closed", context: params.context });
    } else if (method === "browsingContext.navigationStarted") {
      this.navigations.set(params.context, Date.now());
    } else if (method === "network.beforeRequestSent") {
      const request = params.request || {};
      this.requests.set(request.request, { top: topContextOf(params.context), at: Date.now(), kind: String(request.destination || request.initiatorType || params.initiator?.type || "").toLowerCase() });
    } else if (method === "network.responseCompleted" || method === "network.fetchError") {
      this.requests.delete(params.request?.request);
    } else if (method === "browsingContext.downloadWillBegin") {
      this.broadcast({ type: "download", file: params.suggestedFilename, url: params.url });
    }
  }

  // ------------------------------------------------------ page scripts

  async call(context, fn, args = [], { awaitPromise = true, timeout } = {}) {
    const bidi = await this.engine();
    const prompt = this.dialogOf(topContextOf(context));
    if (prompt) throw fail(`A ${prompt.type} dialog is open on this tab: "${prompt.message}". Answer it with handle_dialog first.`, "dialog_open");
    const result = await bidi.send("script.callFunction", {
      functionDeclaration: fn,
      arguments: args,
      awaitPromise,
      target: { context, sandbox: SANDBOX },
      resultOwnership: "none",
      serializationOptions: { maxDomDepth: 0, maxObjectDepth: 6 }
    }, timeout);
    if (result.type === "exception") {
      const details = result.exceptionDetails;
      throw fail(details?.text || "The page script failed", "script");
    }
    return result.result;
  }

  // Top-level pages use frame number 0, so their refs read e12; frames get
  // their own number (refs like f3e12) so a ref always finds its frame.
  async inject(context, top = false, { known = false } = {}) {
    if (!this.frameSeq.has(context)) this.frameSeq.set(context, top ? 0 : this.nextSeq++);
    if (!known) {
      const ready = await this.call(context, "() => !!globalThis.__stillAgent");
      if (ready.value) return;
    }
    if (playwrightSource === null) {
      const resolved = Services.io.getProtocolHandler("resource").QueryInterface(Ci.nsIResProtocolHandler)
        .resolveURI(Services.io.newURI("resource://still/still-agent-playwright.js"));
      playwrightSource = patchPlaywright(await IOUtils.readUTF8(Services.io.newURI(resolved).QueryInterface(Ci.nsIFileURL).file.path));
    }
    const options = {
      isUnderTest: false, sdkLanguage: "javascript", frameSeq: this.frameSeq.get(context), testIdAttributeName: "data-testid",
      stableRafCount: 1, browserName: "firefox", shouldPrependErrorPrefix: false, isUtilityWorld: true, customEngines: []
    };
    const bidi = await this.engine();
    const result = await bidi.send("script.evaluate", {
      expression: `(() => { const module = {}; ${playwrightSource}\n; globalThis.__stillAgent = new (module.exports.InjectedScript())(globalThis, ${JSON.stringify(options)}); return true; })()`,
      awaitPromise: false,
      target: { context, sandbox: SANDBOX },
      resultOwnership: "none"
    });
    if (result.type === "exception") throw fail(`Could not prepare the page: ${result.exceptionDetails?.text}`, "script");
  }

  // Snapshot one frame, then each iframe inside it, stitched into one tree.
  async snapshotFrame(context, depth = 0) {
    if (!this.frameSeq.has(context)) this.frameSeq.set(context, depth === 0 ? 0 : this.nextSeq++);
    // A page that has not changed at all since its last snapshot (same
    // document, nothing mutated, typed, focused or hovered) gets that
    // snapshot again, with the same refs, without walking the page.
    const kept = this.snapshots.get(context);
    const read = () => this.call(context, `(token, version) => {
      ${PROBE}
      const agent = globalThis.__stillAgent;
      if (!agent) return { missing: true };
      if (token && probe.token === token && probe.version === version && agent._lastAriaSnapshotForQuery) return { same: true };
      const root = document.body || document.documentElement;
      if (!root) return { yaml: "", frames: [] };
      const yaml = agent.ariaSnapshot(root, { mode: "ai" });
      const tree = agent._lastAriaSnapshotForQuery;
      const frames = (tree?.iframeRefs || []).map((ref) => [ref, tree.info.get(ref)?.element?.contentWindow || null]);
      return { yaml, frames, token: probe.token, version: probe.version };
    }`, [{ type: "string", value: kept?.token || "" }, { type: "number", value: kept?.version ?? -1 }]);
    // One round trip when the page is ready; the script goes in only once
    // per document.
    let value = unpack(await read());
    if (value?.same) return kept.text;
    if (value?.missing) {
      await this.inject(context, depth === 0, { known: true });
      value = unpack(await read());
    }
    let lines = String(value.yaml || "").split("\n");
    if (depth < 3) {
      for (const [ref, frame] of value.frames || []) {
        const childContext = frame?.context;
        if (!childContext) continue;
        let child = "";
        try { child = await this.snapshotFrame(childContext, depth + 1); } catch (error) { child = `- note: frame could not be read (${error.message})`; }
        const at = lines.findIndex((line) => line.includes(`[ref=${ref}]`));
        if (at < 0 || !child) continue;
        const indent = lines[at].match(/^\s*/)[0] + "  ";
        if (!lines[at].trimEnd().endsWith(":")) lines[at] = lines[at].trimEnd() + ":";
        lines.splice(at + 1, 0, ...child.split("\n").filter(Boolean).map((line) => indent + line));
      }
    }
    const text = lines.join("\n");
    // Frames change on their own, so only frameless pages are kept.
    if (value.token && !(value.frames || []).length) this.snapshots.set(context, { token: value.token, version: value.version, text });
    else this.snapshots.delete(context);
    return text;
  }

  frameForRef(tab, ref) {
    const top = contextIdForTab(tab);
    const match = /^f(\d+)e\d+$/.exec(ref);
    if (!/^(f\d+)?e\d+$/.test(ref)) throw fail(`"${ref}" is not a ref. Refs look like e12; take a snapshot to get them.`, "bad_ref");
    if (!match) return top;
    const seq = Number(match[1]);
    for (const [context, value] of this.frameSeq) if (value === seq) return context;
    throw fail(`The frame for ${ref} is gone. Take a new snapshot.`, "stale_ref");
  }

  // Resolve a ref, scroll it into view and check what is at its centre.
  // scroll: true scrolls only when the element is not fully in view (so
  // the page moves as little as possible), "center" always centres it.
  async locate(tab, ref, { scroll = true } = {}) {
    const context = this.frameForRef(tab, ref);
    await this.watchNetwork(context);
    const at = Date.now();
    const result = await this.call(context, `(ref, scroll) => {
      ${PROBE}
      probe.shown.clear();
      const info = globalThis.__stillAgent?._lastAriaSnapshotForQuery?.info.get(ref);
      const element = info?.element;
      if (!element || !element.isConnected) return { missing: true };
      if (scroll) {
        const r = element.getBoundingClientRect();
        if (scroll === "center" || parent !== window || r.top < 0 || r.left < 0 || r.bottom > innerHeight || r.right > innerWidth) {
          element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
        }
      }
      const rect = element.getBoundingClientRect();
      const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
      const root = element.getRootNode();
      const hit = (root.elementFromPoint ? root : document).elementFromPoint(x, y);
      const inside = (node) => { for (let n = node; n; n = n.parentNode || n.host) if (n === element) return true; return false; };
      const clean = (text, max) => String(text || "").trim().replace(/\\s+/g, " ").slice(0, max);
      // What covers it: the dialog or fixed layer around the element hit
      // (a cookie wall, a modal), with its buttons, so the agent can close it.
      const cover = (hit) => {
        let layer = hit;
        for (let n = hit; n && n.nodeType === 1 && n !== document.body && n !== document.documentElement; n = n.parentElement || n.getRootNode().host) {
          if (/^(dialog|alertdialog)$/.test(n.getAttribute("role") || "") || n.getAttribute("aria-modal") === "true" || n.tagName === "DIALOG") { layer = n; break; }
          if (/fixed|sticky/.test(getComputedStyle(n).position)) layer = n;
        }
        const dialog = /^(dialog|alertdialog)$/.test(layer.getAttribute("role") || "") || layer.tagName === "DIALOG" ? layer
          : layer.querySelector?.("[role=dialog], [role=alertdialog], dialog[open], [aria-modal=true]") || null;
        const block = dialog || layer;
        const labelled = block.getAttribute("aria-labelledby")?.split(/\\s+/).map((id) => document.getElementById(id)?.textContent || "").join(" ");
        const name = clean(block.getAttribute("aria-label") || labelled || "", 60);
        const text = clean(block.innerText || block.textContent || hit.tagName, 90);
        const buttons = [...block.querySelectorAll("button, [role=button], input[type=button], input[type=submit], a[href]")]
          .filter((b) => b.getClientRects().length).slice(0, 5)
          .map((b) => '"' + clean(b.getAttribute("aria-label") || b.innerText || b.value || b.title, 40) + '"' + (b._ariaRef ? " [ref=" + b._ariaRef.ref + "]" : ""));
        return { kind: dialog ? "dialog" : "", name, text, buttons };
      };
      // A label drawn over its own field (a floating label) passes clicks on.
      const own = hit && hit.closest?.("label")?.control === element;
      const covered = rect.width && rect.height && hit && !inside(hit) && !hit.contains(element) && !own ? cover(hit) : null;
      const role = element.getAttribute("role") || "";
      const suggests = role === "combobox" || role === "searchbox" || element.type === "search" || element.hasAttribute("aria-autocomplete")
        || element.hasAttribute("aria-controls") || (element.tagName === "INPUT" && element.hasAttribute("list"));
      const labelled = element.getAttribute("aria-labelledby")?.split(/\\s+/).map((id) => document.getElementById(id)?.textContent || "").join(" ");
      const name = (element.getAttribute("aria-label") || labelled || element.labels?.[0]?.textContent
        || element.getAttribute("placeholder") || element.getAttribute("title") || element.getAttribute("alt")
        || (element.type === "password" ? "" : element.innerText || element.value) || "").trim().replace(/\\s+/g, " ").slice(0, 48);
      // Its corners, so Still's ring can follow the element's own shape.
      // A bare label or icon inside a rounded button takes the button's.
      const corners = (node) => {
        const style = getComputedStyle(node);
        const r = node.getBoundingClientRect();
        const half = Math.min(r.width, r.height) / 2;
        return ["borderTopLeftRadius", "borderTopRightRadius", "borderBottomRightRadius", "borderBottomLeftRadius"].map((key) => {
          const value = String(style[key]).split(" ")[0];
          const px = value.endsWith("%") ? parseFloat(value) / 100 * Math.min(r.width, r.height) : parseFloat(value) || 0;
          return Math.min(px, half);
        });
      };
      let radius = corners(element);
      for (let n = element.parentElement, i = 0; n && i < 3 && !radius.some(Boolean); n = n.parentElement, i++) {
        const r = n.getBoundingClientRect();
        if (Math.abs(r.width - rect.width) > 12 || Math.abs(r.height - rect.height) > 12) break;
        radius = corners(n);
      }
      return { element, x, y, width: rect.width, height: rect.height, radius, covered, name, suggests,
        tag: element.tagName.toLowerCase(), type: element.type || "", disabled: !!element.disabled,
        editable: (element.tagName === "INPUT" && !/^(button|submit|reset|checkbox|radio|file|image|range|color)$/.test(element.type)) || element.tagName === "TEXTAREA" || element.isContentEditable,
        dpr: devicePixelRatio,
        slider: element.type === "range" || role === "slider",
        draggable: !!element.closest?.("[draggable=true]"),
        popup: role === "combobox" || /^(listbox|menu|true)$/.test(element.getAttribute("aria-haspopup") || ""),
        probe: { token: probe.token, count: probe.count } };
    }`, [{ type: "string", value: ref }, scroll === "center" ? { type: "string", value: "center" } : { type: "boolean", value: scroll }]);
    const value = unpack(result, true);
    if (value.probe) value.probe.at = at;
    if (value.missing) throw fail(`Element ${ref} is no longer on the page. Take a new snapshot.`, "stale_ref");
    if (!value.width && !value.height) throw fail(`Element ${ref} is not visible.`, "not_visible");
    return { context, ...value };
  }

  // A dropdown that is not a <select> (a combobox, a menu button, an
  // autocomplete field), picked the way a person does, in one call: open it
  // (or type to filter), wait for its options, click the one that matches.
  async pickCustom(tab, id, ref, target, values, settle) {
    if (!values.length) throw fail("Give at least one value to choose", "bad_args");
    const picked = [];
    for (const value of values) {
      // Already open (a list that stays open for several choices)?
      let found = await this.findOption(target.context, target.element, value, 0);
      if (!found.match) {
        if (target.editable) await METHODS["input.type"].call(this, { tab: id, ref, text: value, settle: false });
        else if (!found.open) await METHODS["input.click"].call(this, { tab: id, ref, settle: false });
        found = await this.findOption(target.context, target.element, value, OPTION_WAIT_MS);
      }
      if (!found.match) {
        const list = found.names?.length ? ` The options are: ${found.names.map((n) => `"${n}"`).join(", ")}.` : " No options showed up after opening it.";
        throw fail(`No option matches "${value}".${list}`, "no_option");
      }
      const option = { context: target.context, ...found.match };
      await this.aim(tab, option, "Choosing");
      const done = await this.pointer(target.context, [
        { type: "pointerMove", x: Math.round(option.x), y: Math.round(option.y) },
        { type: "pointerDown", button: 0 }, { type: "pointerUp", button: 0 }
      ]);
      if (done === "dialog") return { tab: describeTab(tab), selected: [...picked, option.name], effect: this.dialogEffect(tab) || { dialog: {} } };
      picked.push(option.name);
    }
    const effect = settle ? await this.settle(tab, target.context, target.probe) : null;
    return { tab: describeTab(tab), selected: picked, effect };
  }

  // A slider set to a number: a range input directly (as if dragged, with
  // input and change events), an ARIA slider with its keys the way a
  // keyboard user does (Home, then one step to learn its size, then the rest).
  async setSlider(tab, located, value, ref) {
    if (!Number.isFinite(value)) throw fail(`Slider ${ref} takes a number`, "bad_args");
    this.touch(tab, "Setting", { target: located.name });
    const read = async (to) => unpack(await this.call(located.context, `(el, value) => {
      if (el.type === "range") {
        if (value !== null) {
          el.focus();
          el.value = String(value);
          el.dispatchEvent(new Event("input", { bubbles: true }));
          el.dispatchEvent(new Event("change", { bubbles: true }));
        }
        return { now: Number(el.value), native: true };
      }
      if (value !== null) el.focus();
      const now = Number(el.getAttribute("aria-valuenow"));
      return { now, min: Number(el.getAttribute("aria-valuemin") ?? 0), max: Number(el.getAttribute("aria-valuemax") ?? 100) };
    }`, [located.element, to === null ? { type: "null" } : { type: "number", value: to }]));
    const first = await read(value);
    if (first.native) return first.now;
    const press = (key, times = 1) => this.keys(located.context, Array.from({ length: times }, () => keyActions(key)).flat());
    if (!(value >= first.min && value <= first.max)) throw fail(`Slider ${ref} goes from ${first.min} to ${first.max}`, "bad_args");
    await press("Home");
    const low = (await read(null)).now;
    if (value === low) return low;
    await press("ArrowRight");
    const step = (await read(null)).now - low;
    if (!(step > 0)) throw fail(`Slider ${ref} did not move with the arrow keys; use mouse to drag it`, "no_slide");
    const rest = Math.round((value - low) / step) - 1;
    if (rest > 0) await press("ArrowRight", Math.min(rest, 1000));
    return (await read(null)).now;
  }

  // The visible option that best matches `wanted` (exact, then start, then
  // part of the text), waiting up to `wait` ms for the list to show up.
  // Looks in the list the field controls first, then anywhere open.
  async findOption(context, element, wanted, wait) {
    const result = await this.call(context, `async (field, wanted, wait) => {
      const ROLES = "[role=option], [role=menuitem], [role=menuitemradio], [role=menuitemcheckbox], [role=treeitem], [role=gridcell][aria-selected], datalist option";
      const norm = (text) => String(text || "").replace(/\\s+/g, " ").trim().toLowerCase();
      const want = norm(wanted);
      const shown = (el) => {
        if (!el.getClientRects().length) return false;
        const style = getComputedStyle(el);
        return style.visibility !== "hidden" && style.display !== "none" && !el.closest("[aria-hidden=true], [inert]");
      };
      const scopes = () => {
        const ids = [field.getAttribute("aria-controls"), field.getAttribute("aria-owns"), field.getAttribute("list"),
          field.querySelector?.("[aria-controls]")?.getAttribute("aria-controls")].filter(Boolean).join(" ").split(/\\s+/).filter(Boolean);
        const own = ids.map((id) => document.getElementById(id)).filter(Boolean);
        return own.length ? [...own, document] : [document];
      };
      const look = () => {
        for (const scope of scopes()) {
          const options = [...scope.querySelectorAll(ROLES)].filter(shown);
          if (!options.length) continue;
          const named = options.map((el) => ({ el, name: norm(el.getAttribute("aria-label") || el.innerText || el.textContent),
            value: norm(el.getAttribute("data-value") ?? el.getAttribute("value") ?? "") }));
          const match = named.find((o) => o.name === want || o.value === want) || named.find((o) => o.name.startsWith(want))
            || named.find((o) => o.name.includes(want));
          return { open: true, match, names: named.map((o) => o.name).filter(Boolean).slice(0, 20) };
        }
        return { open: false, names: [] };
      };
      const start = performance.now();
      let found = look();
      while (!found.match && performance.now() - start < wait) {
        await new Promise((resolve) => setTimeout(resolve, 25));
        found = look();
      }
      if (!found.match) return { open: found.open, names: found.names };
      const el = found.match.el;
      el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
      const rect = el.getBoundingClientRect();
      const name = String(el.getAttribute("aria-label") || el.innerText || el.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 48);
      return { open: true, match: { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, width: rect.width, height: rect.height, name } };
    }`, [element, { type: "string", value: String(wanted) }, { type: "number", value: wait }], { timeout: wait + 5000 });
    return unpack(result) || { open: false };
  }

  // "Element e5 is covered by the dialog "Cookie consent" ..."
  coveredError(ref, cover, clicked = true) {
    const what = cover.kind === "dialog" ? `a dialog${cover.name ? ` "${cover.name}"` : ""}` : cover.name ? `"${cover.name}"` : "another element";
    const text = cover.text && cover.text !== cover.name ? ` ("${cover.text}")` : "";
    const buttons = cover.buttons?.length ? ` Its buttons: ${cover.buttons.join(", ")}.` : "";
    return fail(`Element ${ref} is covered by ${what}${text}${clicked ? "; nothing was clicked" : ""}.${buttons} Close it first${clicked ? ", or pass force to click anyway" : ""}.`, "covered");
  }

  // An action that opens alert/confirm/prompt only finishes once the dialog
  // closes, so treat a dialog opening on that page as the action's end.
  async act(context, method, params) {
    const bidi = await this.engine();
    const dialog = this.dialogWatch(context);
    const sent = bidi.send(method, params);
    sent.catch(() => {});
    try {
      return await Promise.race([sent, dialog.promise]);
    } finally {
      dialog.cancel();
    }
  }

  async pointer(context, steps) {
    const result = await this.act(context, "input.performActions", {
      context,
      actions: [{ type: "pointer", id: "still-mouse", parameters: { pointerType: "mouse" }, actions: steps }]
    });
    if (result !== "dialog" && steps.some((step) => step.type === "pointerDown")) await this.syncFocus(context);
    return result;
  }

  async keys(context, actions) {
    const result = await this.act(context, "input.performActions", { context, actions: [{ type: "key", id: "still-keys", actions }] });
    if (result !== "dialog") {
      await (await this.engine()).send("input.releaseActions", { context });
      await this.syncFocus(context);
    }
    return result;
  }

  async syncFocus(context) {
    try { await traced("focus", this.call(context, FOCUS_FN)); } catch {}
  }

  // Tell the window what the agent is doing. `target` is what it acts on
  // (an element's name), `box` its place in the top page, so Still can show
  // the agent's pointer there when the page is the one in front of you.
  touch(tab, label, { target = "", box = null, aim = AIM_MS } = {}) {
    const win = stillWindow();
    this.updateUi({ tab: tab.linkedBrowser.browserId, label, target, box, aim, client: this.caller?.client || "" });
    try { return Boolean(win?.StillChrome.agent?.onScreen(tab)); } catch { return false; }
  }

  // Act on a located element: report it, and when the page is in front of
  // the person, give Still's agent pointer a moment to arrive first.
  async aim(tab, located, label) {
    const top = located.context === contextIdForTab(tab);
    const box = top ? { x: located.x - located.width / 2, y: located.y - located.height / 2, width: located.width, height: located.height, radius: located.radius } : null;
    const last = this.lastAim;
    let aim = AIM_MS;
    if (box && last?.tab === tab && Date.now() - last.at < 1500) {
      aim = Math.round(Math.min(AIM_MS, Math.max(AIM_MIN_MS, AIM_MIN_MS + Math.hypot(located.x - last.x, located.y - last.y) * 0.22)));
    }
    const shown = this.touch(tab, label, { target: located.name, box, aim });
    if (shown && box) {
      await traced("aim", sleep(aim));
      this.lastAim = { tab, x: located.x, y: located.y, at: Date.now() };
    }
    return shown;
  }
}

// The page dialog (alert, confirm, prompt) open on a tab: Firefox's
// commonDialog object, with args and ui (its buttons and text field).
function contentDialog(tab) {
  const dialog = tab?.linkedBrowser?.tabDialogBox?.getContentDialogManager().dialogs[0];
  return dialog?.frameContentWindow?.Dialog || null;
}

// Rich text editors are often a contenteditable div without a role, which
// Playwright leaves out (no role, so no ref), and it drops the text inside
// textboxes (an input shows its value instead). Still reads the outermost
// editable element as a textbox with its text.
//
// A line that a newer Playwright does not have any more stops every snapshot:
// two of these keep passwords out of what an agent is shown.
function patchPlaywright(source) {
  const file = {
    replace(line, next) {
      if (!source.includes(line)) throw fail(`still-agent-playwright.js has changed and Still cannot read pages with it: no "${line.trim().slice(0, 80)}"`, "engine");
      source = source.replaceAll(line, next);
      return this;
    }
  };
  file
    .replace('if (node.role === "img" && !node.name && !node.children.length && !isClickTargetRoot(node, ctx))',
      'if (node.role === "img" && !node.name && !node.children.length && !isClickTargetRoot(node, ctx) && ariaNodeElement(node)?.nodeName !== "CANVAS")')
    .replace("function getImplicitAriaRole(element) {",
      '$& if (element.isContentEditable && !element.parentElement?.isContentEditable && element.getAttribute("contenteditable") !== null) return "textbox";'
      // A canvas (a drawing, a game, a chart, a map) has no role, so it was
      // left out; it shows as an image with its size, for the mouse tool.
      + ' if (element.nodeName === "CANVAS" && element.offsetWidth >= 24 && element.offsetHeight >= 24) return "img";')
    .replace("    if (options.renderBoxes) {",
      '    if (ariaNode.role === "img" && ariaNodeElement(ariaNode)?.nodeName === "CANVAS") { const r = ariaNodeElement(ariaNode).getBoundingClientRect(); node.size = Math.round(r.width * devicePixelRatio) + "x" + Math.round(r.height * devicePixelRatio); }\n$&')
    .replace("    if (node.box)\n",
      '    if (node.size)\n      key += ` [canvas ${node.size}]`;\n$&')
    .replace('if (ariaNode.role !== "textbox" && text)',
      'if ((ariaNode.role !== "textbox" || ariaNodeElement(ariaNode)?.isContentEditable) && text)')
    // A ref belongs to its element for as long as the element keeps its
    // role. Playwright also renews it when the name changes, so a modal menu
    // that hides the page from screen readers (names go blank) renumbered
    // every element behind it, and again when it closed.
    .replace("if (!ariaRef || ariaRef.role !== ariaNode.role || ariaRef.name !== ariaNode.name) {",
      "if (!ariaRef || ariaRef.role !== ariaNode.role) {")
    // A password field says that it is filled, never with what or how long.
    .replace("result.children = [element.value];",
      `result.children = [element.type === "password" ? element.value && "${HIDDEN}" : element.value];`)
    // The same where a field is part of another element's name (it stands in
    // that one's label).
    .replace("return compositeString(element.value, element, options.collectElements);",
      `return compositeString(element.type === "password" ? element.value && "${HIDDEN}" : element.value, element, options.collectElements);`);
  return source;
}

// An answer without these words. A picture's data is left alone.
function hideWords(value, words) {
  if (!words.length) return value;
  if (typeof value === "string") return words.reduce((text, word) => text.replaceAll(word, HIDDEN), value);
  if (Array.isArray(value)) return value.map((item) => hideWords(item, words));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, key === "image" ? item : hideWords(item, words)]));
  }
  return value;
}

// Plain JSON to a BiDi argument.
function toLocalValue(value) {
  if (value === null) return { type: "null" };
  if (value === undefined) return { type: "undefined" };
  if (Array.isArray(value)) return { type: "array", value: value.map(toLocalValue) };
  switch (typeof value) {
    case "string": return { type: "string", value };
    case "boolean": return { type: "boolean", value };
    case "number": return { type: "number", value: Number.isFinite(value) ? value : String(value) };
    case "object": return { type: "object", value: Object.entries(value).map(([key, item]) => [key, toLocalValue(item)]) };
    default: return { type: "string", value: String(value) };
  }
}

// BiDi remote values to plain JSON.
function unpack(remote, keepNodes = false) {
  if (!remote || typeof remote !== "object") return remote;
  switch (remote.type) {
    case "undefined": return undefined;
    case "null": return null;
    case "string": case "number": case "boolean": return remote.value === "NaN" ? NaN : remote.value;
    case "bigint": return String(remote.value);
    case "array": case "set": return (remote.value || []).map((item) => unpack(item, keepNodes));
    case "object": case "map": {
      const out = {};
      for (const [key, value] of remote.value || []) out[typeof key === "string" ? key : unpack(key)] = unpack(value, keepNodes);
      return out;
    }
    case "window": return { context: remote.value?.context };
    case "node": return keepNodes ? { sharedId: remote.sharedId } : `<${remote.value?.localName || "node"}>`;
    case "date": return remote.value;
    case "regexp": return `/${remote.value?.pattern}/${remote.value?.flags || ""}`;
    default: return `[${remote.type}]`;
  }
}

// "mail.google.com" -> "google.com"; IP addresses and localhost stay as they are.
function siteOf(hostOrUrl) {
  let host = hostOrUrl;
  try { if (/^[a-z][a-z0-9+.-]*:\/\//i.test(hostOrUrl)) host = Services.io.newURI(hostOrUrl).host; } catch { return ""; }
  if (!host) return "";
  try { return Services.eTLD.getBaseDomainFromHost(host); } catch { return host; }
}

// The top-level page a frame belongs to.
function topContextOf(context) {
  try {
    const browsingContext = lazy.NavigableManager.getBrowsingContextById(context);
    const top = browsingContext?.top;
    return top?.embedderElement ? lazy.NavigableManager.getIdForBrowser(top.embedderElement) : context;
  } catch {
    return context;
  }
}

function header(tab) {
  const info = describeTab(tab);
  return `Tab ${info.id}${info.slot ? ` (slot ${info.slot})` : info.place === "agent" ? " (agent tab)" : info.place === "popup" ? " (popup window)" : ""}: ${info.title || "Untitled"}\nURL: ${info.url}`;
}

// Long pages keep their start and their end (a dialog's buttons and a
// page's footer actions are usually last).
function truncate(text, max) {
  if (!max || text.length <= max) return text;
  const head = text.lastIndexOf("\n", Math.floor(max * 0.8));
  const tail = text.indexOf("\n", text.length - Math.floor(max * 0.2));
  const cut = text.slice(head, tail < 0 ? text.length : tail).split("\n").length - 1;
  return `${text.slice(0, head)}\n… ${cut} lines left out (page is ${text.length} characters). Use find to search the page, or snapshot with a ref for one part.${tail < 0 ? "" : text.slice(tail)}`;
}

// ---------------------------------------------------------------- methods

const METHODS = {
  async status() {
    return { engine: Boolean(this.bidi?.open), clients: this.clients(), tabs: allTabs().length, version: Services.appinfo.version };
  },

  // ---- tabs

  async "tabs.list"() {
    return { tabs: allTabs().map(describeTab) };
  },

  async "tabs.open"({ url = "about:blank", visible = false, wait = true }, connection) {
    const win = stillWindow();
    if (!win) throw fail("Still has no open window", "no_window");
    // A blank tab first, then a real navigation through the engine, so the
    // page always loads (and we know when) even while Still is starting.
    const tab = win.StillChrome.agent.openTab("about:blank", { visible, owner: connection?.id || 0 });
    this.selfOpened.add(tab.linkedBrowser.browserId);
    this.keepAwake(tab);
    this.touch(tab, "Opened a tab");
    if (url && url !== "about:blank") {
      let navigated;
      try {
        navigated = await METHODS["tabs.navigate"].call(this, { tab: tab.linkedBrowser.browserId, url, wait });
      } catch (error) {
        // The engine may not know a tab added this instant yet.
        if (!/no such frame|context/i.test(error.message || "")) throw error;
        await sleep(50);
        navigated = await METHODS["tabs.navigate"].call(this, { tab: tab.linkedBrowser.browserId, url, wait });
      }
      const { effect } = navigated;
      return { tab: describeTab(tab), effect };
    }
    return { tab: describeTab(tab) };
  },

  async "tabs.select"({ tab: id }) {
    const tab = tabById(id);
    const win = tab.ownerDocument.defaultView;
    if (win.StillChrome?.agent) win.StillChrome.agent.showTab(tab);
    else win.gBrowser.selectedTab = tab;
    win.focus();
    return { tab: describeTab(tab) };
  },

  async "tabs.close"({ tab: id }) {
    const tab = tabById(id);
    const info = describeTab(tab);
    this.touch(tab, "Closed a tab", { target: info.title });
    tab.ownerDocument.defaultView.gBrowser.removeTab(tab, { animate: false });
    return { closed: info };
  },

  async "tabs.navigate"({ tab: id, url, action, wait = true }) {
    const tab = tabById(id);
    const bidi = await this.engine();
    const context = contextIdForTab(tab);
    await this.watchNetwork(context);
    let host = "";
    try { host = url ? new URL(/^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `https://${url}`).hostname.replace(/^www\./, "") : ""; } catch {}
    this.touch(tab, action === "back" ? "Going back" : action === "forward" ? "Going forward" : action === "reload" ? "Reloading" : "Opening", { target: action ? "" : host });
    if (action === "back" || action === "forward") {
      await bidi.send("browsingContext.traverseHistory", { context, delta: action === "back" ? -1 : 1 });
    } else if (action === "reload") {
      await bidi.send("browsingContext.reload", { context, wait: "complete" }, 45000).catch((error) => { if (error.code !== "timeout") throw error; });
    } else {
      if (!url) throw fail("Give a url or an action (back, forward, reload)", "bad_request");
      if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) url = /^[\w-]+(\.[\w-]+)+(:\d+)?(\/|$)/.test(url) ? `https://${url}` : `https://duckduckgo.com/?q=${encodeURIComponent(url)}`;
      // The engine would wait for the whole document (and any slow script in
      // it); Still waits for the load to start and then watches the page.
      const since = Date.now();
      await bidi.send("browsingContext.navigate", { context, url, wait: "none" }, 45000);
      if (wait) {
        const started = this.navigationAfter(tab, context, since);
        await Promise.race([started.promise, sleep(3000)]);
        started.cancel();
      }
    }
    const effect = wait ? await this.settle(tab, context, null, { navigated: true }) : null;
    return { tab: describeTab(tab), effect };
  },

  // ---- reading

  async "page.snapshot"({ tab: id, max_chars = 60000, silent = false }) {
    const tab = tabById(id);
    if (!silent) this.touch(tab, "Reading the page");
    const prompt = this.dialogOf(contextIdForTab(tab));
    const yaml = prompt ? "" : await this.snapshotFrame(contextIdForTab(tab));
    return {
      tab: describeTab(tab),
      text: `${header(tab)}${prompt ? `\nDialog open (${prompt.type}): ${prompt.message}` : ""}\n\n${truncate(yaml, max_chars)}`
    };
  },

  async "page.text"({ tab: id, max_chars = 40000, links = false }) {
    const tab = tabById(id);
    this.touch(tab, "Reading the page");
    const context = contextIdForTab(tab);
    const result = await this.call(context, `(withLinks) => {
      const main = document.querySelector("main, [role=main], article") || document.body || document.documentElement;
      let text = (main?.innerText || "").replace(/\\n{3,}/g, "\\n\\n").trim();
      if (main !== document.body && document.body && text.length < 200) text = document.body.innerText.trim();
      const out = { title: document.title, text };
      if (withLinks) out.links = [...document.querySelectorAll("a[href]")].filter((a) => a.offsetParent && a.innerText.trim())
        .slice(0, 300).map((a) => ({ text: a.innerText.trim().replace(/\\s+/g, " ").slice(0, 120), href: a.href }));
      return out;
    }`, [{ type: "boolean", value: Boolean(links) }]);
    const value = unpack(result);
    return { tab: describeTab(tab), text: `${header(tab)}\n\n${truncate(value.text || "", max_chars)}`, links: value.links };
  },

  async "page.screenshot"({ tab: id, ref, full_page = false }) {
    const tab = tabById(id);
    const bidi = await this.engine();
    const context = contextIdForTab(tab);
    this.touch(tab, "Looking at the page");
    const params = { context, origin: full_page ? "document" : "viewport", format: { type: "image/png" } };
    if (ref) {
      const located = await this.locate(tab, ref);
      params.context = located.context;
      params.clip = { type: "element", element: located.element };
    }
    const result = await bidi.send("browsingContext.captureScreenshot", params, 45000);
    return { tab: describeTab(tab), image: result.data, mimeType: "image/png" };
  },

  async "page.evaluate"({ tab: id, script, args = [] }) {
    const tab = tabById(id);
    this.touch(tab, "Running a script");
    const bidi = await this.engine();
    const context = contextIdForTab(tab);
    const prompt = this.dialogOf(context);
    if (prompt) throw fail(`A ${prompt.type} dialog is open: "${prompt.message}". Answer it with handle_dialog first.`, "dialog_open");
    const source = /^\s*(async\s+)?(\(|function\b|[\w$]+\s*=>)/.test(script) ? script : `() => (${script})`;
    const result = await bidi.send("script.callFunction", {
      functionDeclaration: source,
      arguments: args.map(toLocalValue),
      awaitPromise: true,
      target: { context },
      resultOwnership: "none",
      serializationOptions: { maxDomDepth: 0, maxObjectDepth: 8 }
    }, 60000);
    if (result.type === "exception") throw fail(result.exceptionDetails?.text || "Script failed", "script");
    return { tab: describeTab(tab), result: unpack(result.result) };
  },

  async "page.wait"({ tab: id, text, gone, time, timeout = 15000 }) {
    const tab = tabById(id);
    if (time) await sleep(Math.min(Number(time) * 1000, 60000));
    if (!text && !gone) return { tab: describeTab(tab) };
    this.touch(tab, text ? "Waiting for" : "Waiting until gone", { target: String(text || gone).slice(0, 48) });
    const context = contextIdForTab(tab);
    const end = Date.now() + Math.min(timeout, 120000);
    // Checked when the page changes, not on a timer; in rounds of a few
    // seconds so a page that loads anew is picked up again.
    while (Date.now() < end) {
      const round = Math.max(50, Math.min(5000, end - Date.now()));
      try {
        const result = await this.call(context, `(want, notWant, ms) => new Promise((resolve) => {
          const ok = () => { const body = document.body?.innerText || ""; return (!want || body.includes(want)) && (!notWant || !body.includes(notWant)); };
          if (ok()) { resolve(true); return; }
          let queued = false, timer = 0;
          const observer = new MutationObserver(() => {
            if (queued) return;
            queued = true;
            setTimeout(() => { queued = false; if (ok()) { observer.disconnect(); clearTimeout(timer); resolve(true); } }, 40);
          });
          observer.observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
          timer = setTimeout(() => { observer.disconnect(); resolve(ok()); }, ms);
        })`, [{ type: "string", value: text || "" }, { type: "string", value: gone || "" }, { type: "number", value: round }], { timeout: round + 5000 });
        if (result.value) return { tab: describeTab(tab), found: true, effect: { changed: true, ms: 0 } };
      } catch (error) {
        if (error.code === "dialog_open") throw error;
        await sleep(100);
      }
    }
    throw fail(text ? `"${text}" did not appear within ${Math.round(timeout / 1000)} s` : `"${gone}" did not go away`, "timeout");
  },

  // ---- acting

  async "input.click"({ tab: id, ref, button = "left", double = false, modifiers = [], force = false, settle = true }) {
    const tab = tabById(id);
    let target = await this.locate(tab, ref);
    // Something fading out or sliding away (or a sticky bar over it): give
    // it a moment, with the element in the middle of the page.
    for (const pause of [50, 150]) {
      if (!target.covered || force) break;
      await sleep(pause);
      target = await this.locate(tab, ref, { scroll: "center" });
    }
    if (target.covered && !force) throw this.coveredError(ref, target.covered);
    const shown = await this.aim(tab, target, double ? "Double-clicking" : button === "right" ? "Right-clicking" : "Clicking");
    const buttonId = { left: 0, middle: 1, right: 2 }[button] ?? 0;
    const mods = modifiers.map(keyValue);
    if (mods.length) await (await this.engine()).send("input.performActions", { context: target.context, actions: [{ type: "key", id: "still-keys", actions: mods.map((value) => ({ type: "keyDown", value })) }] });
    // The page sees the mouse travel in; with nobody watching it goes straight there.
    const steps = [{ type: "pointerMove", x: Math.round(target.x), y: Math.round(target.y), duration: shown ? 30 : 0 }];
    for (let i = 0; i < (double ? 2 : 1); i++) steps.push({ type: "pointerDown", button: buttonId }, { type: "pointerUp", button: buttonId });
    const done = await this.pointer(target.context, steps);
    if (mods.length) await (await this.engine()).send("input.releaseActions", { context: target.context });
    const effect = settle && done !== "dialog" ? await this.settle(tab, target.context, target.probe, { patient: true }) : null;
    return { tab: describeTab(tab), effect: done === "dialog" ? this.dialogEffect(tab) || { dialog: {} } : effect };
  },

  async "input.hover"({ tab: id, ref }) {
    const tab = tabById(id);
    const target = await this.locate(tab, ref);
    const shown = await this.aim(tab, target, "Pointing at");
    await this.pointer(target.context, [{ type: "pointerMove", x: Math.round(target.x), y: Math.round(target.y), duration: shown ? 80 : 0 }]);
    // Menus and tooltips usually open after a short delay.
    return { tab: describeTab(tab), effect: await this.settle(tab, target.context, target.probe, { patient: true }) };
  },

  async "input.type"({ tab: id, ref, text = "", clear = true, submit = false, slowly = false, settle = true }) {
    const tab = tabById(id);
    let context = contextIdForTab(tab);
    let before = null, suggests = false;
    if (ref) {
      const target = await this.locate(tab, ref);
      before = target.probe;
      suggests = target.suggests;
      if (target.covered) throw this.coveredError(ref, target.covered, false);
      context = target.context;
      await this.aim(tab, target, "Typing in");
      await this.pointer(context, [{ type: "pointerMove", x: Math.round(target.x), y: Math.round(target.y) }, { type: "pointerDown", button: 0 }, { type: "pointerUp", button: 0 }]);
      if (clear) {
        const isMac = Services.appinfo.OS === "Darwin";
        await this.keys(context, [...keyActions(isMac ? "Meta+a" : "Control+a"), { type: "keyDown", value: "" }, { type: "keyUp", value: "" }]);
      }
    }
    if (!ref) {
      this.touch(tab, "Typing");
      before = await this.mark(context);
    }
    const actions = textActions(String(text));
    if (slowly) for (const action of actions) if (action.type === "keyUp") action.pause = 40;
    for (let i = 0; i < actions.length; i += 400) await this.keys(context, actions.slice(i, i + 400));
    if (submit) await this.keys(context, keyActions("Enter"));
    // A search or autocomplete field answers after a pause (debounce, fetch).
    const effect = settle || submit ? await this.settle(tab, context, before, { patient: submit || suggests }) : null;
    return { tab: describeTab(tab), effect };
  },

  async "input.fill"({ tab: id, fields = [] }) {
    const tab = tabById(id);
    let before = null;
    let context = contextIdForTab(tab);
    for (const field of fields) {
      const located = await this.locate(tab, field.ref, { scroll: false });
      before ||= located.probe;
      context = located.context;
      if (typeof field.value === "boolean") {
        const checked = unpack(await this.call(located.context, "(el) => !!el.checked", [located.element]));
        if (checked !== field.value) await METHODS["input.click"].call(this, { tab: id, ref: field.ref, settle: false });
      } else if (located.tag === "select" || (located.popup && !located.editable)) {
        await METHODS["input.select"].call(this, { tab: id, ref: field.ref, values: [String(field.value)], settle: false });
      } else if (located.slider) {
        await this.setSlider(tab, located, Number(field.value), field.ref);
      } else {
        await METHODS["input.type"].call(this, { tab: id, ref: field.ref, text: String(field.value), clear: true, settle: false });
      }
    }
    return { tab: describeTab(tab), filled: fields.length, effect: await this.settle(tab, context, before) };
  },

  async "input.press"({ tab: id, keys }) {
    const tab = tabById(id);
    this.touch(tab, "Pressing", { target: String(keys).trim().slice(0, 40) });
    const context = contextIdForTab(tab);
    const before = await this.mark(context);
    let done;
    for (const combo of String(keys).split(/\s+/).filter(Boolean)) done = await this.keys(context, keyActions(combo));
    return { tab: describeTab(tab), effect: done === "dialog" ? this.dialogEffect(tab) || { dialog: {} } : await this.settle(tab, context, before, { patient: true }) };
  },

  async "input.select"({ tab: id, ref, values = [], settle = true }) {
    const tab = tabById(id);
    const target = await this.locate(tab, ref);
    if (target.tag !== "select") return this.pickCustom(tab, id, ref, target, values.map(String), settle);
    await this.aim(tab, target, "Choosing in");
    const result = await this.call(target.context, `(el, wanted) => {
      if (el.tagName !== "SELECT") throw new Error("Not a select element; click it and pick from the list instead");
      const picked = [];
      for (const option of el.options) {
        const hit = wanted.some((w) => option.value === w || option.label.trim() === w || option.text.trim() === w);
        if (hit && (el.multiple || !picked.length)) { option.selected = true; picked.push(option.label || option.value); }
        else if (el.multiple) option.selected = false;
      }
      if (!picked.length) throw new Error("No option matches " + wanted.join(", "));
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return picked;
    }`, [target.element, { type: "array", value: values.map((value) => ({ type: "string", value: String(value) })) }]);
    return { tab: describeTab(tab), selected: unpack(result), effect: settle ? await this.settle(tab, target.context, target.probe) : null };
  },

  async "input.scroll"({ tab: id, ref, direction = "down", amount = 600 }) {
    const tab = tabById(id);
    let context = contextIdForTab(tab);
    let element = null;
    if (ref) {
      const target = await this.locate(tab, ref, { scroll: false });
      context = target.context;
      element = target.element;
    }
    const delta = Number(amount) || 600;
    const deltaX = direction === "left" ? -delta : direction === "right" ? delta : 0;
    const deltaY = direction === "up" ? -delta : direction === "down" ? delta : 0;
    const args = (mode) => [element || { type: "null" }, ...[deltaX, deltaY].map((value) => ({ type: "number", value })), { type: "string", value: mode }];
    const shown = this.touch(tab, "Scrolling");
    const before = await this.mark(context);
    // The wheel, as a person scrolls, on the page in front of you. Hidden
    // tabs do not scroll on wheel input, so there (and when the wheel did
    // not move anything) the page is scrolled directly.
    let mode = "scroll";
    if (shown) {
      const start = unpack(await this.call(context, SCROLL_FN, args("where")));
      const bidi = await this.engine();
      await bidi.send("input.performActions", { context, actions: [{ type: "wheel", id: "still-wheel", actions: [{ type: "scroll", x: Math.round(start.x), y: Math.round(start.y), deltaX, deltaY, origin: "viewport" }] }] });
      mode = `ensure:${start.top}:${start.left}`;
    }
    await this.call(context, SCROLL_FN, args(mode));
    const effect = await this.settle(tab, context, before);
    try { effect.scroll = unpack(await this.call(context, SCROLL_FN, args("where"))); } catch {}
    return { tab: describeTab(tab), effect };
  },

  async "input.drag"({ tab: id, from, to }) {
    const tab = tabById(id);
    const start = await this.locate(tab, from);
    const end = await this.locate(tab, to, { scroll: false });
    await this.aim(tab, start, "Dragging");
    // HTML drag and drop (draggable elements) does not start from
    // automated mouse input, so there the drag's events go to the page
    // directly, with the same data a real drag carries.
    if (start.context === end.context && start.draggable) {
      await this.call(start.context, `(source, target, x, y) => {
        const data = new DataTransfer();
        const fire = (el, type, at) => el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, composed: true, dataTransfer: data, clientX: at.x, clientY: at.y }));
        const from = source.getBoundingClientRect(), to = target.getBoundingClientRect();
        const a = { x: from.left + from.width / 2, y: from.top + from.height / 2 }, b = { x, y };
        if (!fire(source, "dragstart", a)) return false;
        fire(source, "drag", a);
        fire(target, "dragenter", b);
        const accepted = !fire(target, "dragover", b);
        if (accepted) fire(target, "drop", b);
        else fire(target, "dragleave", b);
        fire(source, "dragend", b);
        return accepted;
      }`, [start.element, end.element, { type: "number", value: end.x }, { type: "number", value: end.y }]);
      return { tab: describeTab(tab), effect: await this.settle(tab, start.context, start.probe) };
    }
    // A frame's worth per step, so drag libraries that follow the pointer
    // once a frame see the way, not only the end.
    const steps = [{ type: "pointerMove", x: Math.round(start.x), y: Math.round(start.y) }, { type: "pointerDown", button: 0 }];
    for (let i = 1; i <= 8; i++) {
      steps.push({ type: "pointerMove", x: Math.round(start.x + (end.x - start.x) * i / 8), y: Math.round(start.y + (end.y - start.y) * i / 8), duration: 16 });
    }
    steps.push({ type: "pointerUp", button: 0 });
    await this.pointer(start.context, steps);
    return { tab: describeTab(tab), effect: await this.settle(tab, start.context, start.probe) };
  },

  // The mouse at coordinates, for what has no element to point at: a
  // canvas, a map, a slider's track, a drawing. Points are pixels of a
  // screenshot of the ref (or of the page without one), so what the agent
  // sees is where it lands. The "drag" gesture draws one stroke through the points,
  // `strokes` several.
  async "input.mouse"({ tab: id, ref, gesture: action = "click", points = [], strokes, button = "left", modifiers = [] }) {
    const tab = tabById(id);
    let context = contextIdForTab(tab), origin = { x: 0, y: 0 }, dpr = 1, before = null, located = null;
    if (ref) {
      located = await this.locate(tab, ref);
      context = located.context;
      origin = { x: located.x - located.width / 2, y: located.y - located.height / 2 };
      dpr = located.dpr || 1;
      before = located.probe;
    } else {
      dpr = unpack(await this.call(context, "() => devicePixelRatio")) || 1;
      before = await this.mark(context);
    }
    const lines = (strokes?.length ? strokes : [points]).map((line) => (line || []).map((point) => {
      const [x, y] = Array.isArray(point) ? point : [point?.x, point?.y];
      if (!Number.isFinite(Number(x)) || !Number.isFinite(Number(y))) throw fail("Points are [x, y] pairs of numbers", "bad_args");
      return { x: origin.x + Number(x) / dpr, y: origin.y + Number(y) / dpr };
    })).filter((line) => line.length);
    if (!lines.length) throw fail("Give at least one point", "bad_args");
    // A point on a panel over the canvas would press that panel instead.
    if (located) {
      const starts = (action === "drag" ? lines.map((line) => line[0]) : lines.flat()).map((p) => ({ type: "array", value: [{ type: "number", value: p.x }, { type: "number", value: p.y }] }));
      const blocked = unpack(await this.call(context, `(el, ...points) => {
        for (const [i, [x, y]] of points.entries()) {
          const hit = document.elementFromPoint(x, y);
          if (!hit) return { i, what: "outside the page" };
          let n = hit;
          while (n && n !== el) n = n.parentNode || n.host;
          if (n || hit.contains(el)) continue;
          const named = hit.closest("[aria-label], [role], button, a, label, h1, h2, h3, [title]") || hit;
          const name = (named.getAttribute("aria-label") || named.getAttribute("title") || named.innerText || named.tagName).trim().replace(/\\s+/g, " ").slice(0, 60);
          return { i, what: '"' + name + '"' + (named._ariaRef ? " [ref=" + named._ariaRef.ref + "]" : "") };
        }
        return null;
      }`, [located.element, ...starts]));
      if (blocked) {
        const raw = (strokes?.length ? (action === "drag" ? strokes.map((line) => line[0]) : strokes.flat()) : action === "drag" ? [points[0]] : points)[blocked.i];
        throw fail(`Point ${JSON.stringify(raw)} is on ${blocked.what}, which covers ${ref} there; nothing was done. Pick a point on a free part of ${ref}.`, "covered");
      }
    }
    const first = lines[0][0];
    const shown = await this.aim(tab, { context, x: first.x, y: first.y, width: 1, height: 1, name: located?.name || "" },
      { click: "Clicking", double: "Double-clicking", right: "Right-clicking", move: "Pointing", drag: "Drawing" }[action] || "Clicking");
    const buttonId = action === "right" ? 2 : ({ left: 0, middle: 1, right: 2 }[button] ?? 0);
    const at = (p, duration = 0) => ({ type: "pointerMove", x: Math.round(p.x), y: Math.round(p.y), duration });
    const steps = [];
    if (action === "drag") {
      // Every few pixels along the way, so a canvas draws the line and a
      // slider follows it. Drawing apps often take the pointer once a frame
      // (Excalidraw does), so each point given, the press and the release
      // get a frame of their own; the pixels in between go at once.
      const frame = { type: "pause", duration: 17 };
      for (const line of lines) {
        steps.push(at(line[0], shown ? 30 : 0), { type: "pointerDown", button: buttonId }, frame);
        for (let i = 1; i < line.length; i++) {
          const a = line[i - 1], b = line[i];
          const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 10));
          for (let k = 1; k <= n; k++) steps.push(at({ x: a.x + (b.x - a.x) * k / n, y: a.y + (b.y - a.y) * k / n }));
          steps.push(frame);
        }
        if (line.length === 1) steps.push(at({ x: line[0].x + 1, y: line[0].y }), frame);
        steps.push(frame, { type: "pointerUp", button: buttonId });
      }
    } else if (action === "move") {
      for (const [i, p] of lines[0].entries()) steps.push(at(p, shown && !i ? 30 : 0));
    } else {
      for (const p of lines.flat()) {
        steps.push(at(p, shown ? 30 : 0));
        for (let i = 0; i < (action === "double" ? 2 : 1); i++) steps.push({ type: "pointerDown", button: buttonId }, { type: "pointerUp", button: buttonId });
      }
    }
    const mods = modifiers.map(keyValue);
    const bidi = await this.engine();
    if (mods.length) await bidi.send("input.performActions", { context, actions: [{ type: "key", id: "still-keys", actions: mods.map((value) => ({ type: "keyDown", value })) }] });
    let done;
    for (let i = 0; i < steps.length; i += 500) done = await this.pointer(context, steps.slice(i, i + 500));
    if (mods.length) await bidi.send("input.releaseActions", { context });
    const effect = done === "dialog" ? this.dialogEffect(tab) || { dialog: {} } : await this.settle(tab, context, before, { patient: action !== "move" });
    return { tab: describeTab(tab), effect };
  },

  async "input.upload"({ tab: id, ref, paths = [] }) {
    const tab = tabById(id);
    for (const file of paths) if (!(await IOUtils.exists(file))) throw fail(`File not found: ${file}`, "no_file");
    const target = await this.locate(tab, ref, { scroll: false });
    this.touch(tab, "Uploading", { target: paths.length === 1 ? PathUtils.filename(paths[0]) : lazy.localize("{count} files", { count: paths.length }) });
    const bidi = await this.engine();
    // Firefox only lets a page's process build File objects from paths while
    // dom.file.createInChild is on (automation normally leaves it on). Turn
    // it on just for this call.
    const defaults = Services.prefs.getDefaultBranch("");
    const before = defaults.getBoolPref("dom.file.createInChild", false);
    defaults.setBoolPref("dom.file.createInChild", true);
    try {
      await bidi.send("input.setFiles", { context: target.context, element: target.element, files: paths });
    } finally {
      defaults.setBoolPref("dom.file.createInChild", before);
    }
    return { tab: describeTab(tab), files: paths.length, effect: await this.settle(tab, target.context, target.probe) };
  },

  async "dialog.handle"({ tab: id, accept = true, text }) {
    const tab = tabById(id);
    const context = contextIdForTab(tab);
    const prompt = this.dialogOf(context);
    if (!prompt) throw fail("No dialog is open on this tab", "no_dialog");
    const before = Date.now();
    // Through the dialog's own buttons, as Firefox's automation does: the
    // engine refuses dialogs with a "don't allow more" box (alertCheck),
    // which Firefox shows once a site has opened a few.
    const open = contentDialog(tab);
    const ui = open?.ui;
    if (ui?.button0) {
      if (text !== undefined && accept && ui.loginTextbox && prompt.type === "prompt") ui.loginTextbox.value = String(text);
      (accept ? ui.button0 : ui.button1 || ui.button0).click();
      for (let i = 0; i < 100 && contentDialog(tab) === open; i++) await sleep(20);
    } else {
      const bidi = await this.engine();
      await bidi.send("browsingContext.handleUserPrompt", { context, accept: Boolean(accept), ...(text !== undefined ? { userText: String(text) } : {}) });
    }
    // The page may open the next dialog at once (confirm, then alert).
    if (this.prompts.get(context) === prompt) this.prompts.delete(context);
    return { tab: describeTab(tab), handled: prompt.type, effect: await this.settle(tab, context, null, { since: before }) };
  },

  // ---- browser data

  async downloads({ limit = 15 }) {
    const list = await lazy.Downloads.getList(lazy.Downloads.ALL);
    const items = (await list.getAll()).slice(-limit).reverse();
    return {
      downloads: items.map((download) => ({
        file: download.target?.path,
        url: download.source?.url,
        state: download.succeeded ? "done" : download.error ? "failed" : download.canceled ? (download.hasPartialData ? "paused" : "canceled") : "running",
        progress: download.hasProgress ? download.progress : null,
        bytes: download.currentBytes,
        total: download.totalBytes || null,
        started: download.startTime ? new Date(download.startTime).toISOString() : null
      }))
    };
  },

  async "account.signedIn"() {
    const bySite = new Map();
    const add = (site, entry) => {
      const item = bySite.get(site) || { site, signedIn: false, evidence: [], savedLogins: [] };
      if (entry.cookie) { item.evidence.push(entry.cookie); if (entry.sure) item.signedIn = true; item.name ||= entry.name; }
      if (entry.login) item.savedLogins.push(entry.login);
      bySite.set(site, item);
    };
    // Firefox counts a cookie's end in milliseconds.
    const now = Date.now();
    for (const cookie of Services.cookies.cookies) {
      if (cookie.expiry && cookie.expiry < now) continue;
      if (cookie.originAttributes?.userContextId || cookie.originAttributes?.privateBrowsingId) continue;
      const site = siteOf(cookie.host.replace(/^\./, ""));
      if (!site) continue;
      const known = KNOWN_SESSIONS.find(([domain]) => site === domain);
      if (known) {
        if (known[2].some((name) => name.endsWith("-") ? cookie.name.startsWith(name) : cookie.name === name)) add(site, { cookie: cookie.name, sure: true, name: known[1] });
      } else if (SESSION_COOKIE.test(cookie.name) && cookie.isHttpOnly && !cookie.isSession) {
        add(site, { cookie: cookie.name, sure: false });
      }
    }
    let loginsNote;
    try {
      if (lazy.LoginHelper.isPrimaryPasswordSet() && !Services.logins.isLoggedIn) loginsNote = "Saved passwords are locked behind the Primary Password, so they are not listed.";
      else {
        for (const login of await Services.logins.getAllLogins()) {
          const site = siteOf(login.origin);
          if (!site) continue;
          add(site, { login: login.username || "(no username)" });
        }
      }
    } catch (error) { loginsNote = `Saved passwords could not be read (${error.message}).`; }
    const sites = [...bySite.values()]
      .map((item) => ({ ...item, evidence: [...new Set(item.evidence)].slice(0, 3), savedLogins: [...new Set(item.savedLogins)], likely: item.signedIn ? "signed in" : item.evidence.length ? "maybe" : "saved password only" }))
      .sort((a, b) => (b.signedIn - a.signedIn) || (b.evidence.length - a.evidence.length) || a.site.localeCompare(b.site));
    return { sites, note: loginsNote };
  },

  async "account.cookies"({ domain, values = false }) {
    if (!domain) throw fail("Give a domain, like github.com", "bad_request");
    const cookies = Services.cookies.getCookiesFromHost(domain.replace(/^https?:\/\//, "").split("/")[0], {});
    return {
      cookies: cookies.map((cookie) => ({
        name: cookie.name, domain: cookie.host, path: cookie.path, secure: cookie.isSecure, httpOnly: cookie.isHttpOnly,
        expires: cookie.isSession ? "session" : new Date(cookie.expiry).toISOString(),
        ...(values ? { value: cookie.value } : {})
      }))
    };
  },

  // Fill the page's sign-in form from Firefox's saved passwords. The
  // password is typed into the page and kept out of every answer to the agent
  // (keepFilled).
  async "account.fillLogin"({ tab: id, username, submit = false }) {
    const tab = tabById(id);
    const context = contextIdForTab(tab);
    await this.inject(context);
    const fieldsResult = await this.call(context, `() => {
      const visible = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 2 && r.height > 2 && s.visibility !== "hidden" && s.display !== "none"; };
      const inputs = [...document.querySelectorAll("input")].filter((el) => !el.disabled && !el.readOnly && visible(el));
      const password = inputs.find((el) => el.type === "password" && !/new|confirm|repeat/i.test(el.autocomplete + " " + el.name + " " + el.id));
      const textual = (el) => ["text", "email", "tel", ""].includes(el.type) && !/search|captcha|code|otp/i.test(el.name + " " + el.id + " " + el.autocomplete);
      let user = null;
      const pool = password ? inputs.slice(0, inputs.indexOf(password)).filter(textual) : inputs.filter(textual);
      user = pool.reverse().find((el) => /user|mail|login|account|identifier|phone/i.test(el.name + " " + el.id + " " + el.autocomplete + " " + el.type)) || pool[0] || null;
      const point = (el) => { el.scrollIntoView({ block: "center", behavior: "instant" }); const r = el.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; };
      return { origin: location.origin, user: user ? point(user) : null, password: password ? point(password) : null };
    }`);
    const fields = unpack(fieldsResult);
    if (!fields.user && !fields.password) throw fail("No sign-in field found on this page", "no_form");
    const logins = await Services.logins.searchLoginsAsync({ origin: fields.origin });
    const pool = username ? logins.filter((login) => login.username === username) : logins;
    if (!pool.length) throw fail(username ? `No saved password for ${username} on ${fields.origin}` : `No saved password for ${fields.origin}`, "no_login");
    if (pool.length > 1 && !username) throw fail(`Several saved accounts for ${fields.origin}: ${pool.map((login) => login.username).join(", ")}. Say which username.`, "choose_login");
    const login = pool[0];
    this.touch(tab, "Signing in");
    const fill = async ([x, y], value) => {
      await this.pointer(context, [{ type: "pointerMove", x: Math.round(x), y: Math.round(y) }, { type: "pointerDown", button: 0 }, { type: "pointerUp", button: 0 }]);
      await this.keys(context, [...keyActions(Services.appinfo.OS === "Darwin" ? "Meta+a" : "Control+a"), { type: "keyDown", value: "" }, { type: "keyUp", value: "" }]);
      await this.keys(context, textActions(value));
    };
    if (fields.user && login.username) await fill(fields.user, login.username);
    if (fields.password) {
      this.keepFilled(tab, login.password);
      await fill(fields.password, login.password);
    }
    if (submit) { await this.keys(context, keyActions("Enter")); await this.settle(tab, context, null); }
    return {
      tab: describeTab(tab),
      filled: [fields.user && login.username ? "username" : null, fields.password ? "password" : null].filter(Boolean),
      username: login.username,
      next: fields.password ? undefined : "Only the username step was on this page. After it moves on, call log_in again for the password."
    };
  },

  async "history.search"({ query = "", limit = 20 }) {
    const db = await lazy.PlacesUtils.promiseDBConnection();
    const rows = await db.executeCached(
      `SELECT url, title, last_visit_date FROM moz_places WHERE last_visit_date IS NOT NULL
         AND (instr(lower(url), lower(:q)) > 0 OR instr(lower(IFNULL(title, '')), lower(:q)) > 0)
       ORDER BY last_visit_date DESC LIMIT :limit`,
      { q: String(query), limit: Math.min(limit, 100) });
    return { results: rows.map((row) => ({ url: row.getResultByName("url"), title: row.getResultByName("title"), visited: new Date(row.getResultByName("last_visit_date") / 1000).toISOString() })) };
  },

  // Still's own settings, through the window so they take effect as in
  // Settings (still-window.js: agentSettings).
  async "settings.list"() {
    const win = stillWindow();
    if (!win?.StillChrome.settings) throw fail("Still has no window open", "no_window");
    return { settings: JSON.parse(JSON.stringify(win.StillChrome.settings.list())) };
  },

  async "settings.change"({ changes }) {
    const win = stillWindow();
    if (!win?.StillChrome.settings) throw fail("Still has no window open", "no_window");
    try {
      return { settings: JSON.parse(JSON.stringify(win.StillChrome.settings.change(changes))) };
    } catch (error) {
      throw fail(error.message, "bad_request");
    }
  },

  async "bookmarks.search"({ query = "", limit = 30 }) {
    const results = query ? await lazy.PlacesUtils.bookmarks.search(query) : await lazy.PlacesUtils.bookmarks.getRecent(limit);
    return { results: results.filter((item) => item.url).slice(0, limit).map((item) => ({ title: item.title, url: item.url.href })) };
  },

  // Starts pairing a phone and hands back the code to type on it. The phone
  // still has to come from the owner's tailnet login, as with the QR code.
  async "phone.pair"() {
    const pairing = await lazy.StillSync.beginPairing({ lifetime: 10 * 60 * 1000 });
    return { code: pairing.short, host: pairing.host, expires: new Date(pairing.expires).toISOString(), name: pairing.name };
  },

  async "engine.stop"() {
    await this.stopEngine();
    return { stopped: true };
  },

  async "debug.eval"({ script }) {
    if (!Services.prefs.getBoolPref(PREF_DEBUG, false)) throw fail("Debug access is off", "disabled");
    const win = stillWindow() || Services.wm.getMostRecentBrowserWindow();
    // Test profiles only (still.agent.debug): runs chrome script in the window.
    const sandbox = Cu.Sandbox(Services.scriptSecurityManager.getSystemPrincipal(), { sandboxPrototype: win, wantXrays: false });
    sandbox.bridge = this;
    const value = await Cu.evalInSandbox(`(async () => { ${script} })()`, sandbox);
    return { value: value === undefined ? null : JSON.parse(JSON.stringify(value)) };
  }
};

const bridge = new Bridge();

export const StillAgent = {
  async start() {
    if (started) return;
    started = true;
    try {
      await bridge.listen();
    } catch (error) {
      console.error("Still agent bridge could not start", error);
    }
  },
  stopEngine() { return bridge.stopEngine(); },
  disconnectAll() {
    for (const connection of [...bridge.connections]) connection.close();
    return bridge.stopEngine();
  },
  status() {
    return { clients: bridge.clients(), engine: Boolean(bridge.bidi?.open) };
  },
  allowedAgents,
  // For the side chat: the pass its own agents carry, and the T3 threads
  // it started.
  sideChat: {
    pass: () => chatPass,
    addThread(id) {
      const tail = String(id || "").match(/([0-9a-f]{8})$/)?.[1];
      if (tail) chatThreads.add(tail);
    }
  },
  // Takes an agent's permission back and ends its connections.
  restoreAllowed(name) {
    if (!allowedAgents().includes(name)) setAllowedAgents([...allowedAgents(), name]);
  },
  forget(name) {
    setAllowedAgents(allowedAgents().filter((each) => each !== name));
    for (const connection of [...bridge.connections]) if (connection.client === name) connection.close();
  }
};

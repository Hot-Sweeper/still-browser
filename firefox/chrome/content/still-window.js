// Still's window layer for Firefox. Loaded into each normal browser window by
// still.cfg. Firefox tabs are Still's slots: there are at most five, shown in
// an auto-hiding glass bar. Switching slides live pages instead of snapshots.
(function stillWindow() {
  "use strict";
  const locale = Services.prefs.getStringPref("still.language", "") || Services.locale.systemLocale || Services.locale.appLocaleAsBCP47;
  const localize = window.stillTranslator(locale);
  if (window.StillChrome) return;

  const HTML = "http://www.w3.org/1999/xhtml";
  const SVG = "http://www.w3.org/2000/svg";
  const SLOT_COUNT = 5;
  const VERTICAL_MS = 240;
  let EASE = "cubic-bezier(.16, 1, .3, 1)"; // a pack may bring its own (followMotion)
  const SEARCH_BASE = "http://127.0.0.1:48230/";
  const EXTENSION_ID = "still-prototype@tim.local";
  const NEW_SLOT_CONFIRM_MS = 1050;
  const ICON = "resource://still/still-mark.svg";
  const PREF_DOCK_SLIDE = "still.tabdock.slide";
  const PREF_UTILITY = "still.utility.mode";
  let packs;
  const PREF_THEME = "still.theme";
  const PREF_AGENT_VIEW = "still.agent.liveView";

  const lazy = {};
  ChromeUtils.defineESModuleGetters(lazy, {
    PlacesTransactions: "resource://gre/modules/PlacesTransactions.sys.mjs",
    StillAgent: "resource://still/StillAgent.sys.mjs",
    Downloads: "resource://gre/modules/Downloads.sys.mjs",
    DownloadUtils: "resource://gre/modules/DownloadUtils.sys.mjs",
    StillShared: "resource://still/StillShared.sys.mjs",
    StillImport: "resource://still/StillImport.sys.mjs",
    StillSync: "resource://still/StillSync.sys.mjs",
    StillQR: "resource://still/StillQR.sys.mjs",
    StillJit: "resource://still/StillJit.sys.mjs",
    ContentBlockingAllowList: "resource://gre/modules/ContentBlockingAllowList.sys.mjs",
    ExtensionParent: "resource://gre/modules/ExtensionParent.sys.mjs"
  });

  // Ctrl+wheel switches slots, so the zoom keys are the only way to zoom.
  // Pages must not be able to take them: some (bettermarks' formula editor)
  // read Ctrl+- as a plain "-" and cancel it. Reserved keys go to Firefox
  // before the page sees them, like Ctrl+W and Ctrl+T.
  for (const key of document.querySelectorAll('key[command^="cmd_fullZoom"]')) key.setAttribute("reserved", "true");

  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  let revealOpen = false;
  const state = {
    editingTab: null,
    draggedTab: null,
    hideTimer: 0,
    slide: null,
    nextDirection: null,
    vertical: null,
    edgeTimer: 0,
    edgeArmedAt: 0,
    wallTimer: 0,
    dock: { visible: false, selected: 0, hover: -1, direction: 0, timer: 0 },
    toastTimer: 0,
    overflow: null,
    utilityMode: Services.prefs.getStringPref(PREF_UTILITY, "bookmarks"),
    utilityToken: 0,
    lastUtilityWheel: 0,
    lastSlotWheel: 0,
    suggestionToken: 0,
    renderQueued: false,
    restored: false
  };

  // ---------------------------------------------------------------- helpers

  function h(tag, props = {}, ...children) {
    const element = document.createElementNS(HTML, tag);
    for (const [key, value] of Object.entries(props)) {
      if (value === undefined || value === null || value === false) continue;
      if (key === "class") element.className = value;
      else if (key === "text") element.textContent = value;
      else if (key.startsWith("on")) element.addEventListener(key.slice(2), value);
      else element.setAttribute(key, value === true ? "" : String(value));
    }
    element.append(...children.filter(Boolean));
    return element;
  }

  // Icons are the Still icon set (StillIcons.sys.mjs, synced from
  // still-ecosystem by tools/sync-icons.js), built as DOM so no markup is
  // parsed in chrome: a name, or strokes of several ("window-restore#2").
  // parts names each stroke, to style or move it on its own.
  const { iconNode } = ChromeUtils.importESModule("resource://still/StillIcons.sys.mjs");
  function icon(name, className = "", parts = []) {
    const node = iconNode(document, name, { className, parts });
    // Its name, so a pack's own drawing can take its place (still-packs.js).
    if (typeof name === "string") node.dataset.icon = name;
    return node;
  }

  // Every mode the utility button can have. Its wheel (the modes scrolling
  // goes through, in their order) is a list in still.utility.modes; by
  // default the first five. Settings itself always stays on it.
  const utilityModes = ["downloads", "agents", "history", "bookmarks", "settings", "chat", "permissions", "browser", "theme", "original", "tabdock"];
  const PREF_UTILITY_MODES = "still.utility.modes";
  const DEFAULT_UTILITY_MODES = "downloads,agents,history,bookmarks,settings";
  const utilityMeta = {
    chat: { label: localize("Side chat (Ctrl+E)"), icon: "chat" },
    agents: { label: localize("Agent tabs"), className: "agents-mode-icon", icon: "agent", parts: ["agent-star", "agent-orbit"] },
    settings: { label: localize("Settings"), icon: "settings" },
    bookmarks: { label: localize("Bookmarks"), icon: "star" },
    history: { label: localize("History"), icon: "history" },
    downloads: { label: "Downloads", icon: "download" },
    permissions: { label: localize("Site permissions"), icon: "shield-check" },
    browser: { label: localize("Browser setup"), icon: "globe" },
    theme: { label: localize("Theme"), className: "theme-mode-icon", icon: "theme", parts: ["theme-circle", "theme-fill"] },
    original: { label: localize("Original page"), icon: "eye" },
    tabdock: { label: localize("Dock slide"), className: "tab-dock-mode-icon", icon: "dock", parts: ["dock-pill"] }
  };
  // The wheel in its order: known modes once each, Settings always on it.
  function activeUtilityModes() {
    const list = [];
    for (const raw of Services.prefs.getStringPref(PREF_UTILITY_MODES, DEFAULT_UTILITY_MODES).split(",")) {
      const mode = raw.trim();
      if (utilityMeta[mode] && !list.includes(mode)) list.push(mode);
    }
    if (!list.includes("settings")) list.push("settings");
    return list;
  }
  function setUtilityModes(order) {
    const list = order.filter((mode, index) => utilityMeta[mode] && order.indexOf(mode) === index);
    if (!list.includes("settings")) list.push("settings");
    Services.prefs.setStringPref(PREF_UTILITY_MODES, list.join(","));
    if (!activeUtilityModes().includes(state.utilityMode)) {
      state.utilityMode = activeUtilityModes()[0];
      Services.prefs.setStringPref(PREF_UTILITY, state.utilityMode);
      renderUtilityButton({ animate: true });
    }
  }
  if (!activeUtilityModes().includes(state.utilityMode)) state.utilityMode = activeUtilityModes().includes("bookmarks") ? "bookmarks" : activeUtilityModes()[0];

  function slotTabs() {
    return gBrowser.tabs.filter((tab) => !tab.hidden && !tab.closing);
  }

  function slotIndex(tab) {
    return slotTabs().indexOf(tab);
  }

  // The slots as the bar shows them: the tabs of a split share one double
  // slot (a unit), every other tab is a unit of its own. Firefox keeps a
  // split's tabs side by side in its tab list.
  function slotUnits() {
    const units = [];
    const bySplit = new Map();
    for (const tab of slotTabs()) {
      const splitview = tab.splitview;
      if (splitview && bySplit.has(splitview)) { bySplit.get(splitview).tabs.push(tab); continue; }
      const unit = { tabs: [tab], splitview: splitview || null };
      if (splitview) bySplit.set(splitview, unit);
      units.push(unit);
    }
    for (const unit of units) if (unit.tabs.length < 2) unit.splitview = null;
    return units;
  }

  // Which place in the bar shows `tab`.
  function cellIndex(tab) {
    return slotUnits().findIndex((unit) => unit.tabs.includes(tab));
  }

  // Moves a whole unit next to another one (a split moves as one piece).
  function moveUnit(unit, target, after) {
    if (!unit.splitview && !target.splitview) {
      const anchor = after ? target.tabs[target.tabs.length - 1] : target.tabs[0];
      gBrowser.moveTabTo(unit.tabs[0], { tabIndex: tabPos(anchor), forceUngrouped: true });
      return;
    }
    const element = unit.splitview || unit.tabs[0];
    const anchor = target.splitview || target.tabs[0];
    if (after) gBrowser.moveTabsAfter([element], anchor);
    else gBrowser.moveTabsBefore([element], anchor);
  }

  // Five slots in all, however many windows they are spread over. A slot
  // detached into its own window takes its place with it: the window it
  // left has one fewer. Every Still window is this same window layer.
  function stillWindows() {
    return [...Services.wm.getEnumerator("navigator:browser")]
      .filter((win) => win !== window && !win.closed && win.StillChrome?.slotTabs);
  }

  function otherSlotCount() {
    let count = 0;
    for (const win of stillWindows()) {
      count += win.StillChrome.slotTabs().filter((tab) => !tab.stillLeaving && !tab.stillDragging).length;
    }
    return count;
  }

  // How many slots this window may hold right now.
  function slotCapacity() {
    return Math.max(0, SLOT_COUNT - otherSlotCount());
  }

  // A window opened for a detached slot, while the main window is open.
  function holdsDetached() {
    return Boolean(state.detached) && stillWindows().length > 0;
  }

  // The other windows redraw their rows when this one gains or loses a slot.
  function notifyPeers() {
    for (const win of stillWindows()) win.StillChrome.queueRender?.();
  }

  // A tab's place in Firefox's tab list. Firefox 156 renamed the old
  // `_tPos` to `index`; reading the missing one sent every move to the end.
  function tabPos(tab) {
    return Number.isInteger(tab?.index) ? tab.index : gBrowser.tabs.indexOf(tab);
  }

  function panelOf(tab) {
    return tab?.linkedPanel ? document.getElementById(tab.linkedPanel) : null;
  }

  function tabOfPanel(panel) {
    return panel ? gBrowser.tabs.find((tab) => tab.linkedPanel === panel.id) || null : null;
  }

  function tabUrl(tab) {
    try {
      const browser = tab.linkedBrowser;
      const url = browser.currentURI.spec;
      if (url !== "about:blank") return url;
      // Before the first response Firefox still reports about:blank. Keep
      // the requested site's identity instead of branding it as a start page.
      if (browser.userTypedValue) return browser.userTypedValue;
      // A sleeping or restored slot (tiled ones after a restart in
      // particular) also reports about:blank until it wakes, while
      // SessionStore still holds its real page.
      return savedTabUrl(tab) || url;
    } catch { return savedTabUrl(tab); }
  }

  // The page SessionStore will restore into a tab that has not loaded yet.
  function savedTabUrl(tab) {
    try {
      if (!tab.hasAttribute("pending") && !window.SessionStore?.isTabRestoring(tab)) return "";
      const lazy = window.SessionStore?.getLazyTabValue?.(tab, "url");
      if (lazy && lazy !== "about:blank") return lazy;
      const saved = JSON.parse(window.SessionStore.getTabState(tab));
      const entry = saved.entries?.[(saved.index || saved.entries.length) - 1];
      return entry?.url && entry.url !== "about:blank" ? entry.url : "";
    } catch { return ""; }
  }

  function utilityUrl(word) {
    if (!/^(editor|timer|stopwatch)$/i.test(word)) return "";
    const page = word.toLowerCase() === "editor" ? "editor.html" : "timer.html";
    const base = WebExtensionPolicy.getByID(EXTENSION_ID)?.getURL(page);
    return base ? base + (word.toLowerCase() === "stopwatch" ? "#stopwatch" : "") : "";
  }

  function managerUrl() {
    try { return WebExtensionPolicy.getByID(EXTENSION_ID)?.getURL("manage.html") || ""; } catch { return ""; }
  }

  function isHomeUrl(url) {
    if (!url || url === "about:blank" || url === "about:newtab" || url === "about:home") return true;
    try { if (url === BROWSER_NEW_TAB_URL) return true; } catch {}
    // Still's start page; with ?q= it is a Still Search results page instead.
    return /^moz-extension:\/\/[^/]+\/newtab\.html(?:#.*)?$/i.test(url);
  }

  // A slot Still may reuse for a new page: showing the start page, idle.
  // A tab that is still about:blank may be about to load something.
  function isHomeTab(tab) {
    const url = tabUrl(tab);
    return url !== "about:blank" && isHomeUrl(url) && !tab.hasAttribute("busy") && !tab.hasAttribute("pending");
  }

  function displayUrl(url) {
    if (!url || isHomeUrl(url)) return "";
    try {
      const parsed = new URL(url);
      if (`${parsed.origin}/` === SEARCH_BASE && parsed.pathname === "/search") return parsed.searchParams.get("q") || url;
      if (parsed.protocol === "moz-extension:" && /^\/(editor|timer)\.html$/.test(parsed.pathname)) {
        const name = parsed.hash === "#stopwatch" ? "stopwatch" : parsed.pathname.slice(1, -5);
        if (utilityUrl(name) === url) return name;
      }
      if (parsed.protocol === "moz-extension:" && parsed.pathname === "/newtab.html") return parsed.searchParams.get("q") || "";
    } catch {}
    return url;
  }

  function slotTitle(tab) {
    if (tab.stillDownloadTitle) return tab.stillDownloadTitle;
    if (isHomeUrl(tabUrl(tab)) && !tab.hasAttribute("busy")) return "Still";
    return tab.label || "Untitled";
  }

  function asAddress(value) {
    const text = value.trim();
    if (/^(https?|about|file|moz-extension):/i.test(text)) return text;
    if (!text || /\s/.test(text)) return "";
    // Let URL perform IDNA conversion before checking the host, including
    // international suffixes. Never interpret email or credentials as a host.
    const authority = text.split(/[/?#]/, 1)[0];
    if (!authority || /[@\\%]/.test(authority)) return "";
    let host;
    try { host = new URL("https://" + text).hostname; } catch { return ""; }
    if (host === "localhost" || host === "127.0.0.1") return "http://" + text;
    if (/^(?:[\w-]+\.)+(?:[a-z]{2,}|xn--[a-z0-9-]+)\.?$/i.test(host) ||
        /^(?:\d+\.){3}\d+(?::\d+)?$/.test(authority) || host.startsWith("[")) return "https://" + text;
    return "";
  }

  function normalizeInput(value) {
    const input = value.trim();
    if (!input) return BROWSER_NEW_TAB_URL;
    const lower = input.toLocaleLowerCase();
    const utility = utilityUrl(input);
    if (utility) return utility;
    if ((lower === "learn" || lower === "still learn") && managerUrl()) return managerUrl();
    const address = asAddress(input);
    if (address) return address;
    // Another engine chosen in Settings gets the query directly.
    const engineUrl = (() => { try { return lazy.StillShared.searchUrlFor(input); } catch { return ""; } })();
    if (engineUrl) return engineUrl;
    // Results open in Still's own search page when the extension is loaded.
    const startPage = (() => { try { return BROWSER_NEW_TAB_URL; } catch { return ""; } })();
    if (/^moz-extension:\/\/[^/]+\/newtab\.html$/i.test(startPage)) return `${startPage}?q=${encodeURIComponent(input)}`;
    const search = new URL("search", SEARCH_BASE);
    search.searchParams.set("q", input);
    return search.href;
  }

  const preconnectedOrigins = new Map();
  function speculativeConnectUrl(rawUrl, tab = gBrowser.selectedTab) {
    if (!rawUrl || !Services.prefs.getBoolPref("still.speed.preconnect", true)) return;
    let origin;
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return;
      origin = `${parsed.origin}/`;
    } catch { return; }
    const now = Date.now();
    if (now - (preconnectedOrigins.get(origin) || 0) < 5000) return;
    preconnectedOrigins.set(origin, now);
    if (preconnectedOrigins.size > 64) {
      for (const [key, at] of preconnectedOrigins) if (now - at >= 5000) preconnectedOrigins.delete(key);
    }
    try {
      const uri = Services.io.newURI(origin);
      const attrs = tab?.linkedBrowser?.contentPrincipal?.originAttributes || {};
      const principal = Services.scriptSecurityManager.createContentPrincipal(uri, {
        userContextId: attrs.userContextId || 0,
        privateBrowsingId: attrs.privateBrowsingId || 0
      });
      Services.io.speculativeConnect(uri, principal, null, false);
    } catch {}
  }

  function loadInTab(tab, url) {
    const browser = tab.linkedBrowser;
    browser.fixupAndLoadURIString(url, {
      triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
      loadFlags: Ci.nsIWebNavigation.LOAD_FLAGS_NONE
    });
  }

  function animationsAllowed() {
    return !reducedMotion.matches;
  }

  // -------------------------------------------------------------- DOM setup

  const layer = h("div", { id: "still-layer" });
  const reveal = h("div", { id: "still-reveal", "aria-hidden": "true" });
  const edgeLeft = h("div", { class: "still-edge-fade left", "aria-hidden": "true" });
  const edgeRight = h("div", { class: "still-edge-fade right", "aria-hidden": "true" });
  const navStage = h("div", { id: "still-nav-stage", "aria-hidden": "true", hidden: true });
  const newSlotEdge = h("button", { id: "still-new-slot-edge", type: "button", "aria-label": "Open a new slot", tabindex: "-1" },
    h("span", { "aria-hidden": "true", text: "+" }));
  const dock = h("div", { id: "still-tab-dock", "aria-label": "Slot dock", hidden: true });
  const dockIcons = h("div", { id: "still-tab-dock-icons" });
  dock.append(dockIcons);

  const slotRow = h("div", { class: "slot-row", role: "toolbar", "aria-label": "Five browsing slots" });
  const utilityStage = h("span", { class: "utility-icon-stage", "aria-hidden": "true" });
  const utilityButton = h("button", { class: "top-control utility-button", type: "button" }, utilityStage);
  const minimizeButton = h("button", { class: "top-control minimize-control", type: "button", title: "Minimize", "aria-label": "Minimize" },
    icon("window-minimize", "control-icon"));
  // One square while the window is normal; a second square slides in behind
  // it once the window fills the screen, so the button reads as "restore".
  const maximizeButton = h("button", { class: "top-control maximize-control", type: "button" },
    icon(["window-maximize", "window-restore#2"], "control-icon", ["maximize-front", "restore-back"]));
  const closeButton = h("button", { class: "top-control close-control danger", type: "button", title: localize("Close"), "aria-label": "Close window" },
    icon("window-close", "control-icon"));
  // Shown only while an AI agent is connected (see the agents section).
  const agentButton = h("button", { class: "top-control agent-control", type: "button", hidden: true, "aria-haspopup": "dialog", "aria-expanded": "false" },
    h("span", { class: "agent-mark", "aria-hidden": "true" },
      icon("agent", "control-icon agent-glyph", ["agent-star", "agent-orbit"])));
  const topControls = h("div", { class: "top-controls" }, agentButton, utilityButton, minimizeButton, maximizeButton, closeButton);
  const utilityPanel = h("div", { class: "utility-panel", hidden: true });
  // The current slot's soft light. It moves to whichever slot is selected.
  const chrome = h("div", { id: "still-chrome", role: "banner", "aria-label": "Still controls" }, slotRow, topControls, utilityPanel);

  const toastMessage = h("span");
  const toastAction = h("button", { type: "button", hidden: true });
  const toastBookmark = h("span", { class: "toast-bookmark", hidden: true, "aria-hidden": "true" },
    icon("star-filled"));
  const toast = h("div", { id: "still-toast", role: "status", "aria-live": "polite" }, toastBookmark, toastMessage, toastAction);

  const replacementList = h("div", { id: "still-replacement-list" });
  const replacementUrl = h("div", { id: "still-replacement-url" });
  const replacementCancel = h("button", { id: "still-replacement-cancel", type: "button", "aria-label": localize("Cancel"), title: localize("Cancel") },
    icon("close", "control-icon"));
  const replacementBackdrop = h("div", { id: "still-replacement-backdrop", hidden: true },
    h("section", { id: "still-replacement-modal", role: "dialog", "aria-modal": "true", "aria-labelledby": "still-replacement-title" },
      h("div", { class: "replacement-heading" },
        h("div", {},
          h("h2", { id: "still-replacement-title", text: localize("Choose a slot") }),
          h("p", { text: localize("This page needs one of your five slots.") })),
        replacementCancel),
      replacementUrl,
      replacementList));

  layer.append(navStage, edgeLeft, edgeRight, newSlotEdge, reveal, chrome, dock, replacementBackdrop, toast);
  document.body.append(layer);
  document.documentElement.setAttribute("still", "");

  // ---------------------------------------------------------- startup
  // Plays once per app start in the first window. The Still mark is rebuilt
  // from its five bars, each sliding into place; when the first page is
  // ready the mark lifts away and the page settles in. Never holds a ready
  // browser back: the exit starts as soon as both the page and the minimum
  // entrance have finished, and at the latest after a few seconds.

  const MARK_BARS = [
    // [path in the 1024px icon grid, entry side, stagger order]
    ["M382 212H641A49 49 0 0 1 641 310H382A49 49 0 0 1 382 212Z", -1, 2],
    ["M296.5 336H617A49.5 49.5 0 0 0 617 435H296.5A49.5 49.5 0 0 1 296.5 336Z", 1, 1],
    ["M257 461H766A49 49 0 0 1 766 559H257A49 49 0 0 1 257 461Z", -1, 0],
    ["M405.5 584H722.5A49.5 49.5 0 0 1 722.5 683H405.5A49.5 49.5 0 0 0 405.5 584Z", 1, 1],
    ["M395 709H641A49.5 49.5 0 0 1 641 808H395A49.5 49.5 0 0 1 395 709Z", -1, 2]
  ];

  function buildSplash() {
    const mark = h("div", { class: "still-mark", role: "img", "aria-label": "Still" });
    mark.append(h("div", { class: "still-mark-glow", "aria-hidden": "true" }));
    // Images, not inline SVG: their transform/opacity animations run on the
    // compositor, so the entrance stays smooth while Firefox is busy starting.
    for (const [d] of MARK_BARS) {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="200 200 624 624"><path fill="#f1f1ee" d="${d}"/></svg>`;
      mark.append(h("img", { class: "still-mark-bar", alt: "", src: `data:image/svg+xml,${encodeURIComponent(svg)}` }));
    }
    return h("div", { id: "still-splash", "aria-hidden": "true" }, mark);
  }

  function runSplash({ force = false } = {}) {
    let wanted = force;
    try { wanted = lazy.StillShared.claimSplash() || force; } catch {}
    if (!wanted) return;
    const splash = buildSplash();
    layer.append(splash);
    document.documentElement.setAttribute("still-starting", "");
    state.starting = true;
    const motion = animationsAllowed();
    const started = performance.now();
    const bars = [...splash.querySelectorAll(".still-mark-bar")];
    const mark = splash.querySelector(".still-mark");
    const glow = splash.querySelector(".still-mark-glow");

    if (motion) {
      bars.forEach((bar, index) => {
        const [, side, order] = MARK_BARS[index];
        bar.animate([
          { transform: `translate3d(${side * 72}px, 0, 0) scaleX(.55)`, opacity: 0 },
          { opacity: 1, offset: 0.45 },
          { transform: "translate3d(0, 0, 0) scaleX(1)", opacity: 1 }
        ], { duration: 340, delay: 20 + order * 35, easing: "cubic-bezier(.22, 1.18, .36, 1)", fill: "both" });
      });
      mark.animate([{ transform: "scale(.94)" }, { transform: "scale(1)" }], { duration: 420, easing: EASE, fill: "both" });
      glow.animate([{ opacity: 0, transform: "scale(.7)" }, { opacity: 1, transform: "scale(1)" }],
        { duration: 460, delay: 60, easing: EASE, fill: "both" });
      // While Firefox finishes starting, a gentle wave passes down the bars so
      // any slower wait reads as work in progress, not a frozen picture.
      state.splashBreathing = bars.map((bar, index) => bar.animate(
        [{ opacity: 1 }, { opacity: 0.55 }, { opacity: 1 }],
        { duration: 1200, delay: 480 + index * 90, iterations: Infinity, easing: "ease-in-out" }));
    } else {
      mark.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 120, fill: "both" });
    }

    const minimum = new Promise((resolve) => setTimeout(resolve, motion ? 320 : 120));
    const pageReady = new Promise((resolve) => { state.splashPageReady = resolve; });
    const ready = lazy.StillShared.extensionReady.then(() => Promise.race([
      pageReady,
      new Promise((resolve) => setTimeout(resolve, 350))
    ]));
    const latest = new Promise((resolve) => setTimeout(resolve, 2200));
    Promise.race([Promise.all([minimum, ready]), latest]).then(() => finishSplash(splash, motion, started));
  }

  function finishSplash(splash, motion) {
    if (!splash.isConnected) return;
    state.splashPageReady = null;
    state.splashBreathing?.forEach((animation) => animation.cancel());
    state.splashBreathing = null;
    const done = () => {
      splash.remove();
      state.starting = false;
      document.documentElement.removeAttribute("still-starting");
      // The slots drop in once, so it is clear where they live.
      showChrome(0.5);
      scheduleChromeHide(1200);
    };
    if (!motion) {
      splash.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 120, fill: "both" }).finished.then(done, done);
      return;
    }
    const mark = splash.querySelector(".still-mark");
    splash.querySelectorAll(".still-mark-bar").forEach((bar, index) => {
      const [, side, order] = MARK_BARS[index];
      bar.animate([
        { transform: "translate3d(0, 0, 0)" },
        { transform: `translate3d(${-side * 14}px, 0, 0)` }
      ], { duration: 220, delay: (2 - order) * 16, easing: "cubic-bezier(.4, 0, .2, 1)", fill: "both" });
    });
    mark.animate([
      { transform: "scale(1)", opacity: 1 },
      { transform: "scale(1.08)", opacity: 0 }
    ], { duration: 220, easing: "cubic-bezier(.4, 0, .2, 1)", fill: "both" });
    const fade = splash.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 240, easing: "ease-out", fill: "both" });
    const panel = panelOf(gBrowser.selectedTab);
    panel?.animate([{ transform: "scale(1.02)" }, { transform: "scale(1)" }], { duration: 300, easing: EASE });
    fade.finished.then(done, done);
  }

  // ------------------------------------------------------------ chrome bar

  // The slots stay on screen (a row or a column) instead of sliding in:
  // Base and packs may ask for it (still-packs.js, place).
  const slotsStay = () => document.documentElement.hasAttribute("still-tabs");
  const slotsStacked = () => /^(left|right)$/.test(document.documentElement.getAttribute("still-tabs"));
  const barShown = () => slotsStay() || chrome.classList.contains("open");

  // The bar's places and their centres as it last opened (for the lean toward the cursor).
  let nearItems = [];
  let leaning = false;
  function showChrome(cursorRatio = 0.5) {
    if (state.starting) return;
    clearTimeout(state.hideTimer);
    const ratio = Number.isFinite(cursorRatio) ? Math.max(0, Math.min(1, cursorRatio)) : 0.5;
    const cursorX = window.innerWidth * ratio;
    // Batch all layout reads before any style writes so opening the bar never
    // causes per-element forced synchronous reflows.
    const items = [...chrome.querySelectorAll(".slot, .top-control")].map((element) => {
      const bounds = element.getBoundingClientRect();
      return { element, center: bounds.left + bounds.width / 2 };
    });
    // Like a dock: the places nearest the cursor come down first and the
    // rest follow outward one after another, leaning in from the side.
    for (const { element, center } of items) {
      const distance = Math.abs(center - cursorX);
      element.style.setProperty("--enter-delay", `${Math.min(140, Math.round(distance / 6))}ms`);
      element.style.setProperty("--entry-x", `${Math.max(-18, Math.min(18, (cursorX - center) / 22))}px`);
    }
    nearItems = items;
    const opening = !chrome.classList.contains("open");
    if (opening) state.chromeShownAt = performance.now();
    chrome.classList.add("open");
    if (opening) warmNeighbors();
    if (opening && Services.prefs.getBoolPref("still.debug.frames", false)) reportFrames("Bar");
  }

  // still.debug.frames: how smoothly an animation was composited, from
  // Firefox's own frame recorder (what reaches the screen, not just the
  // main thread). Shown as a toast and in the browser console.
  function reportFrames(label, duration = 520) {
    const utils = window.windowUtils;
    let start;
    try { start = utils.startFrameTimeRecording(); } catch { return; }
    setTimeout(() => {
      let frames = [];
      try { frames = utils.stopFrameTimeRecording(start).slice(1); } catch {}
      if (!frames.length) return;
      const average = frames.reduce((sum, ms) => sum + ms, 0) / frames.length;
      const worst = Math.max(...frames);
      const text = `${label}: ${Math.round(1000 / average)} fps, worst frame ${worst.toFixed(1)} ms (${utils.layerManagerType})`;
      console.log(`[Still] ${text}`, frames.map((ms) => +ms.toFixed(1)));
      showToast(text);
    }, duration);
  }

  function chromeBusy() {
    return state.editingTab || state.draggedTab || chrome.matches(":hover") || !utilityPanel.hidden || !agentPanel.hidden || !settingsPage.hidden;
  }

  function scheduleChromeHide(delay = 300) {
    clearTimeout(state.hideTimer);
    state.hideTimer = setTimeout(() => {
      if (slotsStay()) return;
      if (state.editingTab || state.draggedTab || chrome.matches(":hover") || !agentPanel.hidden || !settingsPage.hidden) return;
      hideUtilityPanel();
      if (chrome.contains(document.activeElement)) document.activeElement.blur();
      chrome.classList.remove("open");
    }, delay);
  }

  // While the side chat is open its column (from the chat's left edge to
  // the window's right edge) does not reveal the bar: a pointer heading for
  // the chat's own close button would otherwise meet the window's. The bar
  // still opens from the page area, and once open it stays open under the
  // pointer all the way across to the window controls.
  function overChatColumn(x) {
    try {
      if (!window.StillChat?.isOpen?.()) return false;
      const panel = document.getElementById("still-chat");
      const left = panel?.getBoundingClientRect().left;
      return Number.isFinite(left) && left > 0 && left < window.innerWidth && x >= left;
    } catch { return false; }
  }

  reveal.addEventListener("mouseenter", (event) => {
    if (overChatColumn(event.clientX)) return;
    showChrome(event.clientX / window.innerWidth);
  });

  // Like the Electron build: watch the cursor itself. The top few pixels of
  // a window belong to Windows' resize border, so a hover zone alone misses.
  // Far from the top a single cheap system call every 40 ms is enough. Once
  // the cursor comes near, it is read every frame instead, so the bar
  // starts on the very frame the cursor arrives and the frame clock is
  // already running when it does.
  let nearFrame = 0;
  // While the bar is open, the places nearest the cursor lean a few pixels
  // toward it and the rest settle back, the way a dock follows the pointer.
  // Centres are read once as the bar opens, so following never reads layout.
  function leanToward(x, fromTop) {
    const open = chrome.classList.contains("open") && !state.draggedTab && !state.editingTab;
    const band = open && x !== null ? Math.max(0, Math.min(1, 1 - (fromTop - 70) / 90)) : 0;
    if (!band && !leaning) return;
    leaning = band > 0;
    for (const item of nearItems) {
      const near = band ? band * Math.exp(-(((item.center - x) / 120) ** 2)) : 0;
      const value = Math.round(near * 100) / 100;
      if (item.near !== value) { item.near = value; item.element.style.setProperty("--near", value); }
    }
  }
  function pollReveal() {
    if (document.hidden || state.starting) return false;
    const cursor = lazy.StillShared.cursorInWindow(window);
    if (!cursor) return false;
    // The side chat's right-edge check reads the same reading.
    try { window.StillChat?.onCursor?.(cursor); } catch (error) { console.error(error); }
    if (slotsStay()) return false;
    const scale = window.devicePixelRatio || 1;
    const fromTop = cursor.y / scale;
    const across = cursor.x >= 0 && cursor.x < cursor.width;
    const inside = across && fromTop >= -2 && fromTop <= (revealOpen ? 81 : 18) && (revealOpen || !overChatColumn(cursor.x / scale));
    if (inside && !revealOpen) {
      revealOpen = true;
      showChrome(cursor.x / cursor.width);
    } else if (!inside && revealOpen) {
      revealOpen = false;
      if (!chromeBusy()) scheduleChromeHide();
    }
    const near = across && fromTop >= -2 && fromTop <= 160;
    leanToward(near ? cursor.x / cursor.width * window.innerWidth : null, fromTop);
    return near;
  }
  function nearLoop() {
    nearFrame = pollReveal() ? window.requestAnimationFrame(nearLoop) : 0;
  }
  // On battery the far-from-the-bar check runs every 80 ms instead of 40:
  // the cursor still has to cross the 160 px near zone, where it is read
  // every frame, so the bar appears just as quickly.
  const powerSaving = () => { try { return lazy.StillShared.power().saving; } catch { return false; } };
  function startRevealTimer() {
    clearInterval(state.revealTimer);
    state.revealTimer = setInterval(() => {
      if (nearFrame) return;
      if (pollReveal()) nearFrame = window.requestAnimationFrame(nearLoop);
    }, powerSaving() ? 80 : 40);
  }
  startRevealTimer();
  const powerObserver = { observe: () => { startRevealTimer(); if (!settingsPage.hidden) renderSettings(); } };
  Services.obs.addObserver(powerObserver, "still-power");
  window.addEventListener("unload", () => { clearInterval(state.revealTimer); Services.obs.removeObserver(powerObserver, "still-power"); });
  chrome.addEventListener("mouseenter", () => clearTimeout(state.hideTimer));
  chrome.addEventListener("mouseleave", () => { if (!chromeBusy()) scheduleChromeHide(); });

  // Empty space on the open bar and the top band move the window the way a
  // title bar does, and double-click maximizes. On Windows Still asks the
  // system to move it (so snapping works); elsewhere the CSS drag region
  // (-moz-window-dragging) hands the press to the window manager.
  function isBarBackground(target) {
    return target === chrome || target === slotRow || target === topControls;
  }

  function toggleMaximized() {
    if (window.fullScreen) window.fullScreen = false;
    else if (window.windowState === window.STATE_MAXIMIZED) window.restore();
    else window.maximize();
  }

  chrome.addEventListener("mousedown", (event) => {
    if (event.button !== 0 || !isBarBackground(event.target) || event.detail > 1) return;
    if (lazy.StillShared.startWindowMove(window)) event.preventDefault();
  });

  // On Linux the window manager answers a double-click on a drag area itself
  // (following the system's title bar setting), so only Windows needs this.
  const ownDoubleClick = Services.appinfo.OS === "WINNT";
  chrome.addEventListener("dblclick", (event) => {
    if (ownDoubleClick && isBarBackground(event.target)) toggleMaximized();
  });

  reveal.addEventListener("mousedown", (event) => {
    if (event.button !== 0 || event.detail > 1) return;
    if (lazy.StillShared.startWindowMove(window)) event.preventDefault();
  });
  reveal.addEventListener("dblclick", () => { if (ownDoubleClick) toggleMaximized(); });

  function syncWindowControls() {
    const filled = window.fullScreen || window.windowState === window.STATE_MAXIMIZED;
    const label = window.fullScreen ? "Exit full screen" : filled ? "Restore" : "Maximize";
    maximizeButton.classList.toggle("restore", filled);
    maximizeButton.title = label;
    maximizeButton.setAttribute("aria-label", label);
  }
  window.addEventListener("sizemodechange", syncWindowControls);
  window.addEventListener("fullscreen", () => setTimeout(syncWindowControls));
  syncWindowControls();

  // A pointer that arrives as the bar slides in never fires a window
  // control: clicks within 400 ms of the bar showing itself are ignored.
  // Keyboard presses (detail 0) always count.
  const WINDOW_CONTROL_GRACE = 400;
  function deliberate(event) {
    if (event.detail === 0) return true;
    return performance.now() - (state.chromeShownAt || 0) >= WINDOW_CONTROL_GRACE;
  }
  minimizeButton.addEventListener("click", (event) => { if (deliberate(event)) window.minimize(); });
  maximizeButton.addEventListener("click", (event) => { if (deliberate(event)) toggleMaximized(); });
  closeButton.addEventListener("click", (event) => { if (deliberate(event)) BrowserCommands.tryToCloseWindow?.() ?? window.close(); });

  // ------------------------------------------------------------- slot pills

  const pills = new WeakMap();        // tab -> the pill showing it now
  const singlePills = new WeakMap();  // tab -> its own pill
  const groupPills = new WeakMap();   // split -> its double pill
  let openPlace = null;               // the one open place after the pages

  function slotIconKey(tab, title) {
    if (tab.stillDownload) return "download";
    const url = tabUrl(tab);
    if (isHomeUrl(url)) return "home";
    return tab.getAttribute("image") || `letter:${url}|${title.charAt(0)}`;
  }

  function faviconFor(tab, className = "slot-favicon") {
    const url = tabUrl(tab);
    if (isHomeUrl(url)) return h("img", { class: `${className} brand-favicon`, src: ICON, alt: "" });
    if (tab.stillDownload) return h("span", { class: `${className} download-favicon`, "aria-hidden": "true" }, icon("download"));
    const image = tab.getAttribute("image");
    const letter = () => h("span", { class: `${className} placeholder`, "aria-hidden": "true",
      text: slotTitle(tab).trim().charAt(0).toLocaleUpperCase() || "·" });
    if (!image) {
      const fallback = letter();
      loadStoredIcon(url, fallback, (img) => {
        img.className = className;
        fallback.replaceWith(img);
      });
      return fallback;
    }
    const img = h("img", { class: className, src: image, alt: "" });
    img.addEventListener("error", () => img.replaceWith(letter()), { once: true });
    return img;
  }

  function buildPill(tab) {
    const pill = h("div", { class: "slot", role: "button", tabindex: "0",
      "aria-keyshortcuts": "Control+Shift+ArrowLeft Control+Shift+ArrowRight" });
    pill.stillTab = tab;
    const icon = h("span", { class: "slot-icon" });
    const title = h("span", { class: "slot-title" });
    const close = h("button", { class: "slot-close", type: "button", title: localize("Close slot") }, closeGlyph());
    close.addEventListener("click", (event) => {
      event.stopPropagation();
      closeSlot(pill.stillTab);
    });
    // The surface carries the slot's fill and edge (and lifts when dragged).
    // The soul's light is drawn inside it, so whenever the surface scales or
    // leans the light goes with it: one slot, never a second outline beside
    // it. The icon and title sit on top.
    pill.stillSurface = h("span", { class: "slot-surface", "aria-hidden": "true" },
      h("span", { class: "slot-light", "aria-hidden": "true" }));
    pill.append(pill.stillSurface, icon, title, close, h("span", { class: "slot-drop-hint", "aria-hidden": "true" }));
    pill.addEventListener("click", (event) => {
      if (event.target.closest("button, input, form")) return;
      activate(pill.stillTab);
      scheduleChromeHide(900);
    });
    pill.addEventListener("dblclick", (event) => {
      if (event.target.closest("button, input, form")) return;
      event.preventDefault();
      // A tiled slot: double click breaks its split apart, every page back
      // in its own slot. Otherwise it edits the address as before.
      if (pill.stillTab?.splitview) unsplit(pill.stillTab);
      else barActions[packs.doubleClick()]?.(pill.stillTab);
    });
    pill.addEventListener("keydown", (event) => {
      if (event.target !== pill) return;
      if (event.ctrlKey && event.shiftKey && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
        event.preventDefault();
        event.stopPropagation();
        moveSlot(pill.stillTab, cellIndex(pill.stillTab) + (event.key === "ArrowLeft" ? -1 : 1));
        pill.focus({ preventScroll: true });
        return;
      }
      if (event.key === "Enter") beginEdit(pill.stillTab);
      else if (event.key === " ") { event.preventDefault(); activate(pill.stillTab); }
    });
    pill.addEventListener("mouseenter", () => warmTab(pill.stillTab));
    pill.addEventListener("pointerdown", () => warmTab(pill.stillTab));
    attachReorder(pill);
    return pill;
  }

  function closeGlyph() {
    // Not Firefox's .close-icon class: it brings a hover fill of its own,
    // which stacked a square inside the round hover.
    return icon("close", "still-close-glyph");
  }

  // The cross of the window's own close control, for the round close
  // buttons of full pages (Settings, agent tabs). Not Firefox's
  // .close-icon, which brings its own padding and hover fill.
  function pageCloseGlyph() {
    return icon("close", "page-close-icon");
  }

  // The row is elastic: pages sit side by side from the left and exactly
  // one open place follows them, never a row of empty slots. It is one
  // element, wherever it is in the row.
  function emptyPill() {
    if (openPlace) return openPlace;
    const pill = h("div", { class: "slot empty", role: "button", tabindex: "0" });
    const label = h("span", { class: "slot-empty-label" });
    pill.append(icon("plus", "slot-empty-plus"), label);
    const open = () => openNewSlot({ edit: true });
    pill.addEventListener("click", open);
    pill.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") { event.preventDefault(); open(); }
    });
    pill.append(h("span", { class: "slot-drop-hint", "aria-hidden": "true" }));
    openPlace = pill;
    return pill;
  }

  function updatePill(pill, tab, index) {
    const active = tab === gBrowser.selectedTab;
    pill.classList.toggle("active", active);
    pill.classList.toggle("loading", tab.hasAttribute("busy") || tab.stillDownload?.kind === "running");
    pill.classList.toggle("muted", tab.hasAttribute("muted"));
    pill.classList.toggle("playing", tab.hasAttribute("soundplaying"));
    pill.classList.toggle("sleeping", tab.hasAttribute("pending") && !active);
    const plan = tab.splitview && tab.splitview === gBrowser.selectedTab.splitview ? tilesOf(tab.splitview) : null;
    const tile = plan?.get(tab) || null;
    pill.classList.toggle("tiled", Boolean(tile));
    if (tile) {
      // The little map of where its page sits.
      const { rects, cols } = layoutOf(plan);
      const r = rects.get(tab);
      pill.dataset.tile = tile;
      pill.style.setProperty("--tile-pos", `${cols > r.w ? r.x / (cols - r.w) * 100 : 0}% ${r.h < 2 ? r.y * 100 : 0}%`);
      pill.style.setProperty("--tile-size", `${r.w / cols * 100}% ${r.h * 50}%`);
    } else {
      delete pill.dataset.tile;
      pill.style.removeProperty("--tile-pos");
      pill.style.removeProperty("--tile-size");
    }
    pill.setAttribute("aria-pressed", String(active));
    const title = slotTitle(tab);
    const label = `Slot ${index + 1}: ${title}`;
    pill.setAttribute("aria-label", label);
    pill.title = `${title}\nDouble-click to search or enter an address`;
    pill.querySelector(".slot-close").setAttribute("aria-label", localize("Close slot") + " " + (index + 1));
    const iconHost = pill.querySelector(".slot-icon");
    const iconKey = slotIconKey(tab, title);
    if (iconHost.dataset.key !== iconKey) {
      iconHost.dataset.key = iconKey;
      iconHost.replaceChildren(faviconFor(tab));
    }
    const titleNode = pill.querySelector(".slot-title");
    if (titleNode && titleNode.textContent !== title) titleNode.textContent = title;
  }

  // ---- double slots: the tabs of a split share one slot in the bar, one
  // part per page with its own icon and title, in the order the tiles sit
  // on screen. A click on a part shows that page; a double click splits
  // them apart again, each page back in a slot of its own.

  function buildGroupPill(splitview) {
    const pill = h("div", { class: "slot group", role: "group" });
    pill.stillSplit = splitview;
    pill.stillParts = new Map();
    pill.stillSurface = h("span", { class: "slot-surface", "aria-hidden": "true" },
      h("span", { class: "slot-light", "aria-hidden": "true" }));
    pill.stillPartsHost = h("span", { class: "slot-parts" });
    pill.append(pill.stillSurface, pill.stillPartsHost, h("span", { class: "slot-drop-hint", "aria-hidden": "true" }));
    pill.addEventListener("dblclick", (event) => {
      if (event.target.closest("button, input, form")) return;
      event.preventDefault();
      unsplit(pill.stillTab);
    });
    attachReorder(pill);
    return pill;
  }

  function groupPart(pill, tab) {
    let part = pill.stillParts.get(tab);
    if (part) return part;
    part = h("div", { class: "slot-part", role: "button", tabindex: "0",
      "aria-keyshortcuts": "Control+Shift+ArrowLeft Control+Shift+ArrowRight" });
    part.stillTab = tab;
    const close = h("button", { class: "slot-close", type: "button", title: localize("Close slot") }, closeGlyph());
    close.addEventListener("click", (event) => {
      event.stopPropagation();
      closeSlot(tab);
    });
    part.append(h("span", { class: "slot-icon" }), h("span", { class: "slot-title" }), close);
    part.addEventListener("click", (event) => {
      if (event.target.closest("button, input, form")) return;
      activate(tab);
      scheduleChromeHide(900);
    });
    part.addEventListener("keydown", (event) => {
      if (event.target !== part) return;
      if (event.ctrlKey && event.shiftKey && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
        event.preventDefault();
        event.stopPropagation();
        moveSlot(tab, cellIndex(tab) + (event.key === "ArrowLeft" ? -1 : 1));
        part.focus({ preventScroll: true });
        return;
      }
      if (event.key === "Enter") beginEdit(tab);
      else if (event.key === " ") { event.preventDefault(); activate(tab); }
      else if (event.key === "Backspace" || event.key === "Delete") { event.preventDefault(); unsplit(tab); }
    });
    part.addEventListener("mouseenter", () => warmTab(tab));
    pill.stillParts.set(tab, part);
    return part;
  }

  // A split's tabs in the order their tiles read: left before right, top
  // before bottom.
  function tileOrder(unit) {
    let plan = null;
    try { plan = layoutOf(tilesOf(unit.splitview)).rects; } catch {}
    const at = (tab) => { const r = plan?.get(tab); return r ? r.y * 10 + r.x : 99; };
    return [...unit.tabs].sort((a, b) => at(a) - at(b) || tabPos(a) - tabPos(b));
  }

  function updateGroupPill(pill, unit, index) {
    const selected = gBrowser.selectedTab;
    const members = tileOrder(unit);
    const lead = members.includes(selected) ? selected : members.includes(pill.stillTab) ? pill.stillTab : members[0];
    pill.stillTab = lead;
    pill.stillTabs = members;
    pill.dataset.count = String(members.length);
    pill.classList.toggle("active", members.includes(selected));
    pill.classList.toggle("showing", unit.splitview === selected.splitview);
    for (const [tab, part] of pill.stillParts) {
      if (!members.includes(tab)) { part.remove(); pill.stillParts.delete(tab); }
    }
    const titles = [];
    members.forEach((tab, at) => {
      const part = groupPart(pill, tab);
      if (pill.stillPartsHost.children[at] !== part) pill.stillPartsHost.insertBefore(part, pill.stillPartsHost.children[at] || null);
      const current = tab === selected;
      part.classList.toggle("current", current);
      part.classList.toggle("loading", tab.hasAttribute("busy") || tab.stillDownload?.kind === "running");
      part.classList.toggle("muted", tab.hasAttribute("muted"));
      part.classList.toggle("playing", tab.hasAttribute("soundplaying"));
      part.classList.toggle("sleeping", tab.hasAttribute("pending") && !current && unit.splitview !== selected.splitview);
      part.setAttribute("aria-pressed", String(current));
      const title = slotTitle(tab);
      titles.push(title);
      part.setAttribute("aria-label", `${title}, part ${at + 1} of ${members.length} in slot ${index + 1}`);
      part.title = `${title}\nDouble-click to split them apart`;
      part.querySelector(".slot-close").setAttribute("aria-label", `Close ${title}`);
      const iconHost = part.querySelector(".slot-icon");
      const iconKey = slotIconKey(tab, title);
      if (iconHost.dataset.key !== iconKey) {
        iconHost.dataset.key = iconKey;
        iconHost.replaceChildren(faviconFor(tab));
      }
      const titleNode = part.querySelector(".slot-title");
      if (titleNode && titleNode.textContent !== title) titleNode.textContent = title;
    });
    pill.setAttribute("aria-label", `Slot ${index + 1}: ${titles.join(" and ")}, side by side`);
  }

  // Where a tab sits in the row now: its slot, or its part of a double slot,
  // including any motion under way.
  function placeInRow(pill, tab) {
    const m = slotMotion.get(pill);
    let x = pill.offsetLeft + (m?.x || 0);
    let width = pill.offsetWidth;
    const part = pill.stillParts?.get(tab);
    if (part) { x += part.offsetLeft; width = part.offsetWidth; }
    return { x, y: m?.y || 0, width };
  }

  // A split formed or broke apart: the pages' slots move between the row
  // and the double slot. Parts fly in from where their slots were; slots
  // leaving a double slot grow out of their part.
  function playRegroup(before, previous, visual) {
    rebaseMotion(visual);
    for (const node of slotRow.children) {
      if (!node.stillTab || node.classList.contains("empty")) continue;
      if (node.stillParts) {
        let joined = false;
        for (const [tab, part] of node.stillParts) {
          const from = before.get(tab);
          if (!from || previous.get(tab) === node) continue;
          joined = true;
          const dx = from.x - (node.offsetLeft + part.offsetLeft);
          part.animate([{ translate: `${dx}px ${from.y}px`, opacity: 0.4 }, { translate: "0 0", opacity: 1 }],
            { duration: 460, easing: "cubic-bezier(.16, 1, .3, 1)" });
        }
        if (joined) {
          node.stillSurface.animate([{ scale: "0.95" }, { scale: "1.03", offset: 0.55 }, { scale: "1" }],
            { duration: 440, easing: "cubic-bezier(.2, .8, .2, 1)" });
        }
        continue;
      }
      const tab = node.stillTab;
      const from = before.get(tab);
      const was = previous.get(tab);
      if (!from || !was?.stillParts) continue;
      const m = motionOf(node);
      m.left = node.offsetLeft;
      m.x = from.x - node.offsetLeft;
      m.y = from.y;
      m.v = m.vy = 0;
      m.target = 0;
      m.ty = 0;
      m.spring = DROP_SPRING;
      const ratio = node.offsetWidth ? Math.max(0.2, from.width / node.offsetWidth) : 1;
      node.stillSurface.animate([{ scale: `${ratio} 1`, transformOrigin: "0 50%" }, { scale: "1 1", transformOrigin: "0 50%" }],
        { duration: 420, easing: "cubic-bezier(.16, 1, .3, 1)" });
    }
    kickMotion();
  }

  function renderSlots() {
    packs?.sync();
    state.renderQueued = false;
    const tabs = slotTabs();
    const units = slotUnits();
    const nodes = [];
    // A split formed or broke apart since the last drawing: remember where
    // every page sat, so the change can be animated.
    const regroup = units.some((unit) => unit.tabs.some((tab) => {
      const pill = pills.get(tab);
      return pill?.isConnected && (unit.splitview ? pill.stillSplit !== unit.splitview : Boolean(pill.stillSplit));
    }));
    let before = null;
    let previous = null;
    let visual = null;
    if (regroup && animationsAllowed() && barShown() && !slotsStacked()) {
      before = new Map();
      previous = new Map();
      for (const tab of tabs) {
        const pill = pills.get(tab);
        if (!pill?.isConnected) continue;
        before.set(tab, placeInRow(pill, tab));
        previous.set(tab, pill);
      }
      visual = visualLefts();
    }
    // The open place waits only in the main window. A window that holds a
    // detached slot shows just its own slots while the main one is open.
    // One open place, however many slots are free: when it gets a page the
    // next one grows in after it, until all five hold pages.
    const free = holdsDetached() ? 0 : Math.max(0, slotCapacity() - tabs.length);
    const cells = Math.max(1, units.length + Math.min(1, free));
    for (let index = 0; index < cells; index++) {
      const unit = units[index];
      if (unit?.splitview) {
        let pill = groupPills.get(unit.splitview);
        if (!pill) { pill = buildGroupPill(unit.splitview); groupPills.set(unit.splitview, pill); }
        for (const tab of unit.tabs) pills.set(tab, pill);
        updateGroupPill(pill, unit, index);
        pill.style.setProperty("--i", String(index));
        nodes.push(pill);
      } else if (unit) {
        const tab = unit.tabs[0];
        let pill = singlePills.get(tab);
        if (!pill) { pill = buildPill(tab); singlePills.set(tab, pill); }
        pills.set(tab, pill);
        updatePill(pill, tab, index);
        pill.style.setProperty("--i", String(index));
        nodes.push(pill);
      } else {
        const pill = emptyPill();
        // Counted in pages: a double slot holds two of the five.
        const number = tabs.length + 1;
        pill.querySelector(".slot-empty-label").textContent = `Slot ${number}`;
        pill.setAttribute("aria-label", `Open slot ${number}`);
        nodes.push(pill);
      }
    }
    const shown = [...slotRow.children];
    const changed = shown.length !== nodes.length || nodes.some((node, index) => shown[index] !== node);
    // Slots come and go elastically when the bar is in view (not while a
    // slot is carried or dropped, which move the row themselves).
    const elastic = changed && !before && !regroup && !reorder?.active && !dropPreview
      && animationsAllowed() && barShown() && !slotsStacked();
    const was = elastic ? elasticBefore(shown) : null;
    const tops = changed && slotsStacked() ? new Map(shown.map((node) => [node, node.offsetTop])) : null;
    slotRow.style.setProperty("--slot-cells", String(cells));
    nodes.forEach((node, index) => {
      if (slotRow.children[index] !== node) slotRow.insertBefore(node, slotRow.children[index] || null);
    });
    while (slotRow.children.length > cells) slotRow.lastElementChild.remove();
    if (before) playRegroup(before, previous, visual);
    if (was) playElastic(was, nodes);
    if (tops) glideColumn(tops);
    // Nothing is being dragged: every slot heads home. One that was moved
    // (the row closed up behind a slot that left) keeps its place on screen
    // and springs from there, so no slot stays shifted off its place.
    if (!reorder?.active && !dropPreview && slotMotion.size) {
      for (const [pill, m] of slotMotion) {
        if (!pill.isConnected) {
          // Gone from the row (into a double slot, say): it comes back at rest.
          slotMotion.delete(pill);
          pill.style.removeProperty("translate");
          surfaceOf(pill).style.removeProperty("rotate");
          continue;
        }
        if (pill.stillTab?.stillLeaving || m.ghost) continue;
        const left = pill.offsetLeft;
        if (left !== m.left) { m.x += m.left - left; m.left = left; }
        m.held = false;
        m.target = 0;
        m.ty = 0;
      }
      kickMotion();
    }
    if (!reorder?.active) for (const pill of slotRow.children) if (!slotMotion.get(pill)?.w) pill.style.removeProperty("width");
    placeShimmerAnchors();
    auraSync();
    renderUtilityButton();
    if (state.dock.visible) buildDock();
  }

  // ---- the elastic row: where every slot was on screen before the row
  // changed, so each one can go from there to its new place and width on
  // the room spring. A new page or the open place grows in from nothing; a
  // closed page narrows away where it was and the ones after it close up.
  // A page that takes the open place's spot simply becomes it.
  function elasticBefore(shown) {
    const rects = new Map();
    for (const node of shown) {
      rects.set(node, { left: node.offsetLeft + (slotMotion.get(node)?.x || 0), top: node.offsetTop, width: node.offsetWidth });
    }
    return { rects, shown, open: shown.indexOf(openPlace) };
  }

  function playElastic(was, nodes) {
    const { rects } = was;
    const openNow = nodes.indexOf(openPlace);
    // A new page where the open place was takes over its shape.
    const heir = was.open >= 0 && openNow !== was.open && !rects.has(nodes[was.open]) ? nodes[was.open] : null;
    for (const [node, from] of rects) {
      if (nodes.includes(node)) continue;
      // The open place became a page: nothing goes. A page carried to
      // another window leaves with the pointer, not in place.
      if (node === openPlace && heir) continue;
      if (node.stillTab?.stillLeaving) continue;
      // It rides just after the slot that was before it, between its
      // neighbours, as they close up.
      const at = was.shown.indexOf(node);
      const after = was.shown.slice(0, at).reverse().find((other) => nodes.includes(other)) || null;
      leaveInPlace(node, from, after);
    }
    // Read every new place first, then write (one layout).
    for (const node of nodes) node.style.removeProperty("width");
    const now = nodes.map((node) => ({ node, left: node.offsetLeft, width: node.offsetWidth }));
    for (const { node, left, width } of now) {
      let from = node === heir ? rects.get(openPlace) : rects.get(node);
      // The open place moved on because a page took its spot: it grows in anew.
      if (node === openPlace && heir) from = null;
      const m = motionOf(node);
      m.left = left;
      m.base = width;
      m.spring = ROOM_SPRING;
      m.target = 0;
      if (from) {
        m.x = from.left - left;
        m.w = from.width - width;
        m.fadeW = 0;
      } else {
        m.x = 0;
        m.w = -width;
        m.vw = 0;
        m.fadeW = width;
      }
      const title = node.querySelector(".slot-title");
      m.titleLeft = title ? title.offsetLeft : 0;
      if (m.w || m.fadeW) paintWidth(node, m);
      else restWidth(node, m);
      // From this very frame, not the next.
      node.style.translate = `${m.x}px ${m.y}px`;
    }
    kickMotion();
  }

  // A slot that left the row narrows away where it was, over the bar.
  function leaveInPlace(node, from, after) {
    const ghost = node.cloneNode(true);
    ghost.classList.remove("active", "lifted", "torn", "away", "drop-load", "drop-new", "drop-replace", "drop-consumed");
    ghost.classList.add("leaving");
    ghost.removeAttribute("tabindex");
    ghost.removeAttribute("draggable");
    ghost.setAttribute("aria-hidden", "true");
    ghost.inert = true;
    ghost.style.left = `${slotRow.offsetLeft + from.left}px`;
    ghost.style.top = `${slotRow.offsetTop + from.top}px`;
    ghost.style.removeProperty("translate");
    chrome.append(ghost);
    const m = motionOf(ghost);
    m.ghost = true;
    m.after = after;
    m.gap = gapOf();
    m.left = from.left;
    m.base = 0;
    m.w = from.width;
    m.fadeW = from.width;
    m.spring = ROOM_SPRING;
    paintWidth(ghost, m);
  }

  // A slot on its way to its width: narrower or wider than its place, and
  // faded while it is less than whole (growing in, or narrowing away). The
  // fade is a filter, so the bar's own entrance and exit (opacity) still
  // take it along.
  function paintWidth(pill, m) {
    const width = Math.max(0, m.base + m.w);
    pill.classList.add("elastic");
    pill.style.width = `${width}px`;
    if (m.fadeW) pill.style.filter = `opacity(${Math.min(1, width / m.fadeW).toFixed(3)})`;
  }

  function restWidth(pill, m) {
    pill.classList.remove("elastic");
    pill.style.removeProperty("width");
    pill.style.removeProperty("filter");
    m.w = m.vw = m.fadeW = 0;
    if (m.ghost) pill.remove();
  }

  function queueRender() {
    if (state.renderQueued) return;
    state.renderQueued = true;
    window.requestAnimationFrame(renderSlots);
  }

  // ------------------------------------------------------------- reordering
  // Slots are picked up with the pointer, through Firefox's own drag and
  // drop, the only kind of drag that can cross into another window. Still
  // hides the system's drag image and draws the slot itself: it follows the
  // pointer on a quick spring and leans into its motion, while the others
  // slide aside to open the place where it will land. Letting go drops it
  // there from wherever it is, keeping its speed. Escape puts it back.
  // Ctrl+Shift+Left and Right move the focused slot without dragging.
  //
  // Pulled down, a slot stretches away from the bar like rubber and springs
  // back when let go. Pulled hard enough it tears off: it catches up with
  // the pointer and sticks to it, the others close up, and letting go opens
  // it in a window of its own (the same Still window, with one slot).
  // Dragged onto another Still window it moves there instead.

  const SLOT_TYPE = "application/x-still-slot";
  const TEAR_PULL = 120;       // pointer travel below the grab point that tears a slot off
  const REDOCK_PULL = 56;      // a torn slot brought back this close rejoins the row
  const STRETCH_REACH = 44;    // how far a docked slot gives before it tears
  // Critically damped: slots glide into place and stop, without bouncing.
  const ROOM_SPRING = { omega: 30, zeta: 1 };      // slots making room
  const DROP_SPRING = { omega: 24, zeta: 1 };      // a slot settling after release
  const FOLLOW_SPRING = { omega: 62, zeta: 1 };    // the held slot trailing the pointer
  const TEAR_SPRING = { omega: 26, zeta: 0.74 };   // tearing off: catches up with a little give
  const REDOCK_SPRING = { omega: 34, zeta: 0.9 };
  const LEAN_SPRING = { omega: 22, zeta: 0.9 };
  const slotMotion = new Map();                    // pill -> spring state
  let reorder = null;
  let pendingDrag = null;
  let motionFrame = 0;
  let motionAt = 0;
  const slotLive = h("span", { class: "visually-hidden", role: "status", "aria-live": "polite" });
  layer.append(slotLive);
  // A clear sheet over the pages while a slot is dragged, so the drag is
  // seen by Still and not by the page under the pointer.
  const dragCatcher = h("div", { id: "still-drag-catcher", "aria-hidden": "true", hidden: true });
  layer.prepend(dragCatcher);
  // The slot as it follows the pointer through another window.
  const floatGhost = h("div", { class: "still-slot-float", "aria-hidden": "true" });
  layer.append(floatGhost);
  const blankImage = document.createElementNS(HTML, "canvas");
  blankImage.width = blankImage.height = 1;

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  // Past its limits a value gives less and less, like pulling on rubber.
  function rubber(value, min, max, reach = 36) {
    const past = value < min ? min - value : value > max ? value - max : 0;
    if (!past) return value;
    const give = reach * (1 - 1 / (past * 0.55 / reach + 1));
    return value < min ? min - give : max + give;
  }

  // Downward pull on a docked slot: generous at first, then stiffer.
  function stretch(pull) {
    return STRETCH_REACH * (1 - 1 / (pull / STRETCH_REACH + 1));
  }

  function motionOf(pill) {
    let m = slotMotion.get(pill);
    if (!m) {
      const title = pill.querySelector(".slot-title");
      m = { x: 0, v: 0, target: 0, y: 0, vy: 0, ty: 0, rot: 0, vr: 0, lean: 0, held: false, spring: ROOM_SPRING,
        w: 0, vw: 0, base: 0, fadeW: 0, ghost: false,
        left: pill.offsetLeft, titleLeft: title ? title.offsetLeft : 0 };
      slotMotion.set(pill, m);
    }
    return m;
  }

  function springStep(position, velocity, target, { omega, zeta }, dt) {
    const acceleration = -omega * omega * (position - target) - 2 * zeta * omega * velocity;
    velocity += acceleration * dt;
    return [position + velocity * dt, velocity];
  }

  function kickMotion() {
    if (motionFrame) return;
    motionAt = performance.now();
    motionFrame = window.requestAnimationFrame(stepMotion);
  }

  function stepMotion(now) {
    motionFrame = 0;
    const elapsed = Math.min(0.05, Math.max(0, (now - motionAt) / 1000));
    motionAt = now;
    const instant = !animationsAllowed();
    if (reorder?.active && now - reorder.lastAt > 40) {
      // The pointer rests: the lean fades as the speed does.
      reorder.velocity *= Math.exp(-elapsed * 10);
      motionOf(reorder.pill).lean = 0;
    }
    for (const [pill, m] of slotMotion) {
      if (instant) {
        m.x = m.target; m.y = m.ty;
        m.v = m.vy = m.vr = m.rot = 0;
        m.w = m.vw = 0;
      } else {
        // Small fixed steps keep the springs stable on slow frames.
        let left = elapsed;
        while (left > 0) {
          const dt = Math.min(left, 1 / 240);
          left -= dt;
          [m.x, m.v] = springStep(m.x, m.v, m.target, m.spring, dt);
          [m.y, m.vy] = springStep(m.y, m.vy, m.ty, m.spring, dt);
          [m.rot, m.vr] = springStep(m.rot, m.vr, m.held ? m.lean : 0, LEAN_SPRING, dt);
          if (m.w || m.vw) [m.w, m.vw] = springStep(m.w, m.vw, 0, m.spring, dt);
        }
      }
      const settled = !m.held && Math.abs(m.x - m.target) < 0.3 && Math.abs(m.v) < 8
        && Math.abs(m.y - m.ty) < 0.3 && Math.abs(m.vy) < 8 && Math.abs(m.rot) < 0.05 && Math.abs(m.vr) < 1
        && Math.abs(m.w) < 0.3 && Math.abs(m.vw) < 8;
      if (settled && (m.w || m.vw || m.fadeW || m.ghost)) restWidth(pill, m);
      if (settled && !m.target && !m.ty) {
        pill.style.removeProperty("translate");
        surfaceOf(pill).style.removeProperty("rotate");
        slotMotion.delete(pill);
        continue;
      }
      if (settled) { m.x = m.target; m.y = m.ty; m.v = m.vy = 0; }
      else if (m.w || m.vw || m.fadeW || m.ghost) paintWidth(pill, m);
      // Device-pixel steps keep the title on the pixel grid, so it stays
      // sharp while it moves. Only the surface leans; the text stays level.
      const px = 1 / (window.devicePixelRatio || 1);
      pill.style.translate = `${Math.round(m.x / px) * px}px ${Math.round(m.y / px) * px}px`;
      surfaceOf(pill).style.rotate = `${m.rot.toFixed(3)}deg`;
      // The light seen through each slot's glass follows the slot.
      pill.style.setProperty("--pill-x", `${m.left + m.x}px`);
      pill.querySelector(".slot-title")?.style.setProperty("--title-x", `${m.left + m.x + m.titleLeft}px`);
    }
    // A slot narrowing away keeps to the right edge of the one before it.
    for (const [pill, m] of slotMotion) {
      const after = m.ghost && m.after;
      if (!after?.isConnected) continue;
      const am = slotMotion.get(after);
      const right = (am ? am.left + am.x : after.offsetLeft) + (am?.w || am?.fadeW ? Math.max(0, am.base + am.w) : after.offsetWidth);
      pill.style.left = `${slotRow.offsetLeft + right + m.gap}px`;
    }
    auraFollowMotion();
    const busy = [...slotMotion.values()].some((m) => m.held || m.x !== m.target || m.v || m.y !== m.ty || m.vy || m.rot || m.w || m.vw);
    if (busy) motionFrame = window.requestAnimationFrame(stepMotion);
    else if (!reorder?.active && !dropPreview) settleMotion();
  }


  function settleMotion() {
    for (const [pill, m] of slotMotion) {
      pill.style.removeProperty("translate");
      surfaceOf(pill).style.removeProperty("rotate");
      if (m.w || m.vw || m.fadeW || m.ghost) restWidth(pill, m);
    }
    slotMotion.clear();
    slotRow.classList.remove("reordering");
    placeShimmerAnchors();
    auraMove(cellIndex(gBrowser.selectedTab));
  }

  // After the row's order changes, each slot keeps its place on screen and
  // springs from there to its new home.
  function rebaseMotion(visual) {
    for (const [pill, left] of visual) {
      if (!pill.isConnected) continue;
      const m = motionOf(pill);
      m.left = pill.offsetLeft;
      const title = pill.querySelector(".slot-title");
      m.titleLeft = title ? title.offsetLeft : 0;
      m.x = left - m.left;
      m.target = 0;
    }
  }

  function visualLefts() {
    return new Map([...slotRow.children].map((pill) => [pill, pill.offsetLeft + (slotMotion.get(pill)?.x || 0)]));
  }

  // A slot can be torn off when it has somewhere to go: a window of its own,
  // or, when it is alone in its window, back to another Still window.
  function canTearSlot() {
    return slotTabs().length >= 2 || stillWindows().length > 0;
  }

  // A slot can be picked up when there is somewhere for it to go.
  function canDragSlot() {
    return slotTabs().length >= 2 || stillWindows().length > 0;
  }

  // ---- slots in a column: they glide to their new places on the same
  // curve, and one is moved by carrying it up or down (it stays in this
  // window; tearing off belongs to the row).
  function glideColumn(tops) {
    if (!animationsAllowed()) return;
    for (const node of slotRow.children) {
      const from = tops.get(node), by = from === undefined ? 0 : from - node.offsetTop;
      if (by && !node.classList.contains("carried")) node.animate([{ translate: `0 ${by}px` }, { translate: "0 0" }], { duration: 240, easing: EASE });
    }
  }
  function carryInColumn(pill, down) {
    const grab = down.clientY - pill.offsetTop;
    let carried = false;
    const move = (event) => {
      if (event.pointerId !== down.pointerId) return;
      if (!carried && Math.abs(event.clientY - down.clientY) < 6) return;
      if (!carried) {
        carried = true;
        state.draggedTab = pill.stillTab;
        pill.classList.add("carried", "lifted");
        pill.setPointerCapture(down.pointerId);
      }
      const y = event.clientY - grab, index = cellIndex(pill.stillTab), step = pill.offsetHeight + (parseFloat(getComputedStyle(slotRow).rowGap) || 0);
      const by = Math.round((y - pill.offsetTop) / step);
      if (by) moveSlot(pill.stillTab, index + by);
      pill.style.translate = `0 ${y - pill.offsetTop}px`;
    };
    const end = (event) => {
      if (event.pointerId !== down.pointerId) return;
      for (const type of ["pointermove", "pointerup", "pointercancel"]) window.removeEventListener(type, type === "pointermove" ? move : end, true);
      if (!carried) return;
      state.draggedTab = null;
      const from = pill.style.translate;
      pill.classList.remove("carried", "lifted");
      pill.style.removeProperty("translate");
      if (animationsAllowed()) pill.animate([{ translate: from }, { translate: "0 0" }], { duration: 240, easing: EASE });
      // The click that ends a carry does not open the slot.
      window.addEventListener("click", (click) => { if (pill.contains(click.target)) { click.stopPropagation(); click.preventDefault(); } }, { capture: true, once: true });
    };
    for (const type of ["pointermove", "pointerup", "pointercancel"]) window.addEventListener(type, type === "pointermove" ? move : end, true);
  }

  function attachReorder(pill) {
    pill.setAttribute("draggable", "true");
    pill.addEventListener("pointerdown", (event) => {
      pendingDrag = null;
      if (slotsStacked()) {
        if (event.button === 0 && event.isPrimary && !event.target.closest("button, input, form") && slotUnits().length > 1) carryInColumn(pill, event);
        return;
      }
      if (event.button !== 0 || reorder || dropPreview || event.target.closest("button, input, form")
          || state.editingTab === pill.stillTab || (state.editingTab && pill.stillTabs?.includes(state.editingTab))) return;
      // A finger slides the pages along the bar instead (touch section).
      pendingDrag = { pill, tab: pill.stillTab, startX: event.clientX, startY: event.clientY, touch: event.pointerType === "touch" };
    });
    pill.addEventListener("dragstart", (event) => {
      const p = pendingDrag;
      pendingDrag = null;
      if (!p || p.touch || p.pill !== pill || reorder || dropPreview || state.editingTab === p.tab || !canDragSlot()) {
        event.preventDefault();
        return;
      }
      event.stopPropagation();
      const dt = event.dataTransfer;
      dt.setData(SLOT_TYPE, String(p.tab.linkedBrowser?.browserId || ""));
      dt.effectAllowed = "move";
      // Still draws the slot; the system's drag image stays out of the way.
      try { dt.setDragImage(blankImage, 0, 0); } catch {}
      reorder = { ...p, active: false };
      beginReorder(p);
      dragReorder(event);
    });
  }

  function beginReorder(start) {
    const r = reorder;
    r.active = true;
    // One entry per place in the row: a double slot moves as one.
    r.list = slotUnits().map((unit) => pills.get(unit.tabs[0])).filter(Boolean);
    r.from = r.to = Math.max(0, r.list.indexOf(r.pill));
    for (const pill of r.list) { const m = motionOf(pill); m.left = pill.offsetLeft; }
    r.lefts = r.list.map((pill) => pill.offsetLeft);
    r.step = r.lefts.length > 1 ? r.lefts[1] - r.lefts[0] : r.pill.offsetWidth;
    const m = motionOf(r.pill);
    m.held = true;
    m.spring = FOLLOW_SPRING;
    // A slot caught while it is still settling continues from where it is.
    r.baseX = m.x;
    r.baseY = m.y;
    r.lastX = start.startX;
    r.grabOffset = start.startX - r.pill.getBoundingClientRect().left;
    r.lastAt = performance.now();
    r.velocity = 0;
    r.torn = false;
    state.draggedTab = r.tab;
    // The other windows leave room for it while it is on the move.
    r.tab.stillDragging = true;
    notifyPeers();
    finishEdit({ animate: false });
    showChrome();
    clearTimeout(state.hideTimer);
    slotRow.classList.add("reordering");
    r.pill.classList.add("lifted");
    for (const win of [window, ...stillWindows()]) win.StillChrome?.slotDragActive?.(true);
    // If the system ends the drag without telling (it happens), finish it
    // here, so the sheet over the pages never stays.
    r.dragAt = performance.now();
    r.watch = setInterval(() => {
      if (reorder !== r) { clearInterval(r.watch); return; }
      if (!dragSessionAlive()) endLostDrag(r);
    }, 250);
  }

  // The drag ended without Still being told (the system dropped dragend, or
  // the session lingers): the pointer moving with no button held, or a new
  // press, settles it, so the row is never left half rearranged.
  function endLostDrag(r) {
    if (reorder !== r) return;
    if (r.torn && r.zone && !r.away) { r.droppedHere = true; finishReorder(); }
    else if (r.torn && r.away && canTearSlot()) finishReorder();
    else finishReorder({ cancel: !r.droppedHere });
  }
  for (const type of ["mousemove", "pointerdown"]) {
    window.addEventListener(type, (event) => {
      const r = reorder;
      if (!r?.active || (type === "mousemove" && event.buttons) || performance.now() - (r.dragAt || 0) < 300) return;
      endLostDrag(r);
    }, true);
  }

  function dragSessionAlive() {
    let service;
    try { service = Cc["@mozilla.org/widget/dragservice;1"].getService(Ci.nsIDragService); } catch { return false; }
    for (const win of [window, ...stillWindows()]) {
      try { if (service.getCurrentSession(win)) return true; } catch {}
    }
    return false;
  }

  function dragReorder(event) {
    const r = reorder;
    if (!r?.active) return;
    r.dragAt = performance.now();
    // Some drag events carry no position (outside the window, on Linux).
    if (!event.clientX && !event.clientY && !event.screenX && !event.screenY) return;
    const m = motionOf(r.pill);
    const now = performance.now();
    const dt = Math.max(4, now - r.lastAt);
    r.velocity = r.velocity * 0.55 + ((event.clientX - r.lastX) / dt * 1000) * 0.45;
    r.lastX = event.clientX;
    r.lastAt = now;
    const dx = event.clientX - r.startX;
    const pull = event.clientY - r.startY;
    // A double slot is reordered as one piece; double-click splits it.
    const canTear = canTearSlot() && !r.pill.stillSplit;
    if (!r.torn && canTear && pull > TEAR_PULL) setTorn(r, true);
    else if (r.torn && pull < REDOCK_PULL) setTorn(r, false);
    const since = now - (r.modeAt || 0);
    if (r.torn && !r.away) {
      r.zone = zoneAt(event.clientX, event.clientY, r.tab);
      showZones(r.zone, r.tab, { own: true });
    } else {
      r.zone = null;
      hideZones();
    }
    if (r.torn) {
      // Stuck to the pointer, leaning into a fling.
      m.target = r.baseX + dx;
      m.ty = r.baseY + pull;
      m.spring = since < 260 ? TEAR_SPRING : FOLLOW_SPRING;
      m.lean = clamp(r.velocity / 320, -5, 5);
    } else {
      const min = r.lefts[0] - r.lefts[r.from];
      const max = r.lefts[r.lefts.length - 1] - r.lefts[r.from];
      m.target = rubber(r.baseX + dx, min, max);
      // Up gives a little; down stretches away from the bar, stiffer the
      // further it goes, until it tears.
      m.ty = pull >= 0 ? stretch(pull) : rubber(pull * 0.35, -4, 0, 8);
      m.spring = r.modeAt && since < 220 ? REDOCK_SPRING : FOLLOW_SPRING;
      m.lean = 0;
    }
    const to = r.torn ? r.from : clamp(Math.round((r.lefts[r.from] + m.target - r.lefts[0]) / r.step), 0, r.list.length - 1);
    if (r.torn) {
      // The others close up, as the row will look once it has left.
      r.to = r.from;
      r.list.forEach((pill, index) => {
        if (pill === r.pill) return;
        const other = motionOf(pill);
        other.target = index > r.from ? -r.step : 0;
        other.spring = ROOM_SPRING;
      });
    } else if (to !== r.to || r.redocked) {
      r.redocked = false;
      r.to = to;
      r.list.forEach((pill, index) => {
        if (pill === r.pill) return;
        let shift = 0;
        if (r.from < to && index > r.from && index <= to) shift = -r.step;
        else if (to < r.from && index >= to && index < r.from) shift = r.step;
        const other = motionOf(pill);
        other.target = shift;
        other.spring = ROOM_SPRING;
      });
    }
    kickMotion();
  }

  function setTorn(r, on) {
    r.torn = on;
    r.modeAt = performance.now();
    // A slot alone in a wide row is wide; torn off it takes the size of an
    // ordinary slot, centred under the pointer.
    const normal = Math.min(r.pill.offsetWidth, 260);
    if (on && normal < r.pill.offsetWidth) {
      r.narrowed = r.grabOffset - normal / 2;
      r.pill.style.width = `${normal}px`;
      r.baseX += r.narrowed;
    } else if (!on && r.narrowed) {
      r.pill.style.removeProperty("width");
      r.baseX -= r.narrowed;
      r.narrowed = 0;
    }
    if (!on) r.redocked = true;
    r.pill.classList.toggle("torn", on);
    slotLive.textContent = !on ? "" : slotTabs().length >= 2 ? "Release to open this slot in its own window" : "Release to move this slot back";
  }

  // The pointer left this window during a drag (or came back).
  function setAway(on) {
    if (!reorder?.active || reorder.away === on) return;
    reorder.away = on;
    reorder.pill.classList.toggle("away", on);
    if (on) { reorder.zone = null; hideZones(); }
  }

  // ------------------------------------------------------------ detaching
  // Firefox moves the live page into the new window (nothing reloads).

  function detachSlot(tab) {
    if (!tab || tab.closing) return false;
    if (slotTabs().length >= 2) {
      tab.stillLeaving = true;
      // still.cfg lets this one new window be (it folds any other second
      // window into the first one).
      state.detachingUntil = Date.now() + 8000;
      let win = null;
      try { win = gBrowser.replaceTabWithWindow(tab); } catch (error) { console.error(error); }
      if (!win) { tab.stillLeaving = false; state.detachingUntil = 0; return false; }
      // If the new window never takes it, the slot stays here as before.
      setTimeout(() => {
        state.detachingUntil = 0;
        if (!tab.closing && gBrowser.tabs.includes(tab)) {
          tab.stillLeaving = false;
          const pill = pills.get(tab);
          pill?.stillTearAnimation?.cancel();
          queueRender();
          notifyPeers();
        }
      }, 8000);
      return true;
    }
    // Alone in its window: back to the window with the most slots.
    const target = stillWindows().sort((a, b) => b.StillChrome.slotTabs().length - a.StillChrome.slotTabs().length)[0];
    if (!target) return false;
    const theirs = target.StillChrome.slotTabs();
    const last = theirs[theirs.length - 1];
    const tabIndex = last ? (Number.isInteger(last.index) ? last.index : target.gBrowser.tabs.indexOf(last)) + 1 : 0;
    tab.stillLeaving = true;
    let adopted = null;
    target.StillChrome.state.nextDirection = 0;
    try { adopted = target.gBrowser.adoptTab(tab, { tabIndex, selectTab: true }); } catch (error) { console.error(error); }
    if (!adopted) { tab.stillLeaving = false; return false; }
    target.StillChrome.landSlot?.(adopted);
    target.focus();
    return true;
  }

  // Letting go of a torn slot: it swells and fades as its window opens.
  function playTearAway(pill) {
    if (!animationsAllowed()) return;
    pill.stillTearAnimation = pill.animate(
      [{ opacity: 1, scale: "1" }, { opacity: 0, scale: "1.28" }],
      { duration: 260, easing: "cubic-bezier(.2, .8, .2, 1)", fill: "forwards" });
  }

  // The click that ends a drag must not also switch to the slot.
  function swallowNextClick() {
    const swallow = (event) => { event.stopPropagation(); event.preventDefault(); };
    window.addEventListener("click", swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
  }

  function finishReorder(options = {}) {
    const r = reorder;
    try {
      finishReorderNow(options);
    } catch (error) {
      // Whatever went wrong, the row goes back to rest.
      console.error(error);
      for (const pill of r?.list || []) {
        const m = motionOf(pill);
        m.held = false; m.target = 0; m.ty = 0; m.spring = ROOM_SPRING;
        pill.classList.remove("lifted", "torn", "away");
        pill.style.removeProperty("width");
      }
      kickMotion();
    }
  }

  function finishReorderNow({ cancel = false, moved = false } = {}) {
    const r = reorder;
    reorder = null;
    pendingDrag = null;
    if (!r) return;
    clearInterval(r.watch);
    if (!r.active) return;
    swallowNextClick();
    state.draggedTab = null;
    r.tab.stillDragging = false;
    for (const win of [window, ...stillWindows()]) win.StillChrome?.slotDragActive?.(false);
    notifyPeers();
    r.pill.classList.remove("lifted", "torn", "away");
    if (r.narrowed) { r.pill.style.removeProperty("width"); r.baseX -= r.narrowed; r.narrowed = 0; }
    slotLive.textContent = "";
    const m = motionOf(r.pill);
    m.held = false;
    m.ty = 0;
    if (moved) {
      // It went to another window; this row closes up when it re-renders.
      for (const pill of r.list) { const other = motionOf(pill); other.target = 0; other.ty = 0; other.spring = ROOM_SPRING; }
      kickMotion();
      return;
    }
    hideZones();
    if (r.torn && !cancel && r.zone && r.zone !== "page" && r.droppedHere) {
      // Let go over a zone of this window: it becomes a tile here.
      for (const pill of r.list) { const other = motionOf(pill); other.target = 0; other.ty = 0; other.spring = ROOM_SPRING; }
      m.target = 0; m.spring = DROP_SPRING;
      kickMotion();
      splitDrop(r.zone, r.tab);
      return;
    }
    if (r.torn && !cancel && r.zone === "page" && r.droppedHere && r.tab.splitview) {
      for (const pill of r.list) { const other = motionOf(pill); other.target = 0; other.ty = 0; other.spring = ROOM_SPRING; }
      m.target = 0; m.spring = DROP_SPRING;
      kickMotion();
      splitDrop("page", r.tab);
      return;
    }
    if (r.torn && !cancel) {
      playTearAway(r.pill);
      if (detachSlot(r.tab)) {
        m.target = m.x; m.ty = m.y;            // it stays where it was let go, fading
        for (const pill of r.list) if (pill !== r.pill) motionOf(pill).spring = ROOM_SPRING;
        kickMotion();
        return;
      }
      r.pill.stillTearAnimation?.cancel();
    }
    m.spring = DROP_SPRING;
    m.v = cancel ? 0 : clamp(r.velocity, -2400, 2400);
    m.vy = 0;
    const units = slotUnits();
    const to = cancel || r.torn ? r.from : r.to;
    const from = units.findIndex((unit) => unit.tabs.includes(r.tab));
    const target = units[to];
    if (from >= 0 && to !== from && target && !target.tabs.includes(r.tab)) {
      const visual = visualLefts();
      moveUnit(units[from], target, to > from);
      renderSlots();
      rebaseMotion(visual);
      slotLive.textContent = `${slotTitle(r.tab)} moved to slot ${cellIndex(r.tab) + 1}`;
    } else {
      for (const pill of r.list) motionOf(pill).target = 0;
    }
    for (const pill of r.list) if (pill !== r.pill) motionOf(pill).spring = ROOM_SPRING;
    kickMotion();
    if (!revealOpen) scheduleChromeHide(900);
  }

  // ------------------------------------------------- slots across windows
  // While any Still window drags a slot, every Still window lays a clear
  // sheet over its pages (slotDragActive), so it sees the drag wherever the
  // pointer is. The window the slot came from steers its own row; any other
  // window shows its bar, the slot following the pointer, and the place in
  // the row where it would land.

  function draggedSlotTab() {
    for (const win of stillWindows()) {
      const tab = win.StillChrome?.state?.draggedTab;
      if (tab && !tab.closing) return tab;
    }
    return null;
  }

  function slotDragActive(on) {
    dragCatcher.hidden = !on;
    if (!on) {
      hideZones();
      state.slotZone = null;
      floatGhost.classList.remove("visible");
      if (dropPreview?.kind === "slot") clearDropPreview();
    }
  }

  function placeFloat(event, tab) {
    if (floatGhost.stillTab !== tab) {
      floatGhost.stillTab = tab;
      floatGhost.replaceChildren(faviconFor(tab), h("span", { class: "slot-title-plain", text: slotTitle(tab) }));
    }
    const width = slotRow.children[0]?.offsetWidth || 220;
    floatGhost.style.width = `${width}px`;
    floatGhost.style.translate = `${Math.round(event.clientX - width / 2)}px ${Math.round(event.clientY - 21)}px`;
    floatGhost.classList.add("visible");
  }

  let slotLeaveTimer = 0;
  function isSlotDrag(event) {
    return [...(event.dataTransfer?.types || [])].includes(SLOT_TYPE);
  }

  function onSlotDragOver(event) {
    if (!isSlotDrag(event)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "move";
    clearTimeout(slotLeaveTimer);
    if (reorder?.active) { setAway(false); dragReorder(event); return; }
    const tab = draggedSlotTab();
    if (!tab) return;
    clearTimeout(state.hideTimer);
    if (!chrome.classList.contains("open")) showChrome(event.clientX / window.innerWidth);
    placeFloat(event, tab);
    const zone = zoneAt(event.clientX, event.clientY, tab);
    state.slotZone = zone;
    if (zone) {
      clearDropPreview();
      showZones(zone, tab);
    } else {
      hideZones();
      setDropPreview(dropPlan("slot", dropIndexAt(event.clientX, event.clientY), event.clientX));
    }
  }

  window.addEventListener("dragenter", onSlotDragOver, true);
  window.addEventListener("dragover", onSlotDragOver, true);
  window.addEventListener("dragleave", (event) => {
    if (!isSlotDrag(event) || event.relatedTarget) return;
    clearTimeout(slotLeaveTimer);
    slotLeaveTimer = setTimeout(() => {
      if (reorder?.active) { setAway(true); return; }
      floatGhost.classList.remove("visible");
      hideZones();
      state.slotZone = null;
      clearDropPreview();
      if (!revealOpen) scheduleChromeHide(400);
    }, 80);
  }, true);
  window.addEventListener("drop", (event) => {
    if (!isSlotDrag(event)) return;
    event.preventDefault();
    event.stopPropagation();
    clearTimeout(slotLeaveTimer);
    if (reorder?.active) { reorder.droppedHere = true; return; }
    receiveSlot(event);
  }, true);

  // The drag ended: where it ended decides what happens.
  document.addEventListener("dragend", (event) => {
    const r = reorder;
    if (!r?.active || !isSlotDrag(event)) return;
    const dt = event.dataTransfer;
    if (dt.mozUserCancelled) finishReorder({ cancel: true });
    else if (r.droppedHere) finishReorder();
    // Over one of this window's zones the drop event does not always come
    // (Wayland ends some drags with dragend alone): the zone still counts.
    else if (r.torn && r.zone && !r.away) { r.droppedHere = true; finishReorder(); }
    else if (dt.dropEffect === "move" || r.tab.closing || !gBrowser.tabs.includes(r.tab)) finishReorder({ moved: true });
    else {
      // Let go outside every Still window: it becomes a window of its own
      // (or, alone in its window, goes back to the main one).
      if (canTearSlot() && !r.pill.stillSplit) r.torn = true;
      finishReorder();
    }
  }, true);

  // A slot dropped here from another Still window moves into this row.
  function receiveSlot(event) {
    const tab = draggedSlotTab();
    floatGhost.classList.remove("visible");
    if (!tab) { clearDropPreview(); return; }
    const plan = dropPreview?.kind === "slot" ? dropPreview : dropPlan("slot", dropIndexAt(event.clientX, event.clientY), event.clientX);
    const tabs = slotTabs();
    const before = cellFirstTab(plan.index);
    const tabIndex = before ? tabPos(before) : tabs.length ? tabPos(tabs[tabs.length - 1]) + 1 : 0;
    const visual = visualLefts();
    dropPreview = null;
    dropGhost.classList.remove("visible");
    for (const node of slotRow.querySelectorAll(".drop-consumed")) node.classList.remove("drop-consumed");
    tab.stillLeaving = true;
    let adopted = null;
    const zone = state.slotZone;
    const tiling = zone && zone !== "page";
    // What this window showed before, which the new tile shares the window with.
    const base = tiling ? currentTiles(null) : null;
    state.nextDirection = 0;
    try { adopted = gBrowser.adoptTab(tab, { tabIndex, selectTab: !tiling }); } catch (error) { console.error(error); }
    if (!adopted) { tab.stillLeaving = false; clearDropPreview(); kickMotion(); return; }
    // Never inside a split: before the double slot it was let go on.
    if (before?.splitview && adopted.splitview !== before.splitview) {
      try { gBrowser.moveTabsBefore([adopted], before.splitview); } catch (error) { console.error(error); }
    }
    renderSlots();
    rebaseMotion(visual);
    state.slotZone = null;
    hideZones();
    if (tiling) {
      splitDrop(zone, adopted, base);
      renderSlots();
      kickMotion();
    } else {
      landSlot(adopted, { x: event.clientX, y: event.clientY });
    }
    window.focus();
  }

  // A slot arriving from another window settles into its place in the row:
  // from where it was let go, or, coming back on its own, rising up into the
  // bar from the page. The others have already made room.
  function landSlot(tab, from = null) {
    renderSlots();
    showChrome();
    const pill = pills.get(tab);
    if (!pill) return;
    // Its page comes up from below, the way the slot was carried in; the
    // other slots' pages do not slide past.
    if (tab.selected) {
      gBrowser.tabpanels.animate(animationsAllowed()
        ? [{ opacity: 0, transform: "translateY(56px) scale(.985)" }, { opacity: 1, transform: "none" }]
        : [{ opacity: 0 }, { opacity: 1 }],
      { duration: animationsAllowed() ? 420 : 150, easing: "cubic-bezier(.16, 1, .3, 1)" });
    }
    if (animationsAllowed()) {
      const m = motionOf(pill);
      m.left = pill.offsetLeft;
      if (from) {
        const box = pill.getBoundingClientRect();
        m.x = from.x - (box.left + box.width / 2) + (slotMotion.get(pill)?.x || 0);
        m.y = from.y - (box.top + box.height / 2);
      } else {
        m.x = 0;
        m.y = pill.offsetHeight * 1.4;
        surfaceOf(pill).animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: "cubic-bezier(0, 0, .58, 1)" });
      }
      m.target = 0;
      m.ty = 0;
      m.v = m.vy = 0;
      m.spring = DROP_SPRING;
      kickMotion();
    }
    slotLive.textContent = `${slotTitle(tab)} moved here`;
    scheduleChromeHide(1400);
  }


  // ------------------------------------------------------------ tiles
  // Split view: slots share the window as tiles. Firefox's own split view
  // keeps every tiled page live and active; Still lays the tiles out on a
  // grid of up to three columns and two rows. A tile is a rectangle on that
  // grid: column x, w columns wide, row y, h rows high.
  //
  // Drag a slot off the bar and over a page: the window shows where it
  // would go. Near the left or right edge it becomes a new column on that
  // side (with three columns already, it takes the edge column over); on
  // the line between two columns it becomes a column between them; near a
  // corner it takes that quarter of the edge column. The pages already
  // there make room. In the middle it opens as a page of its own (in its own
  // window, when it came from this one; a tiled slot leaves its split
  // instead).
  //
  // Up to two columns a tile keeps its name (left, tr, ...), on a grid two
  // columns wide; with three columns it is written "x,w,y,h".

  const MAX_COLUMNS = 3;
  const TILE_RECTS = { all: [0, 2, 0, 2], left: [0, 1, 0, 2], right: [1, 1, 0, 2], top: [0, 2, 0, 1], bottom: [0, 2, 1, 1],
    tl: [0, 1, 0, 1], tr: [1, 1, 0, 1], bl: [0, 1, 1, 1], br: [1, 1, 1, 1] };
  const TILE_KEY = "still-tile";

  function rectOfTile(tile) {
    const parts = TILE_RECTS[tile] || String(tile || "").split(",").map(Number);
    if (parts.length !== 4 || !parts.every(Number.isInteger)) return null;
    const [x, w, y, h] = parts;
    if (x < 0 || w < 1 || x + w > MAX_COLUMNS || y < 0 || h < 1 || y + h > 2) return null;
    return { x, w, y, h };
  }

  function cellsOfRect(r) {
    const cells = [];
    for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) cells.push(`${x}:${y}`);
    return cells;
  }

  function usedCells(rects) {
    return new Set([...rects.values()].flatMap(cellsOfRect));
  }

  // A plan (tab -> tile) as rectangles, and how many columns its grid has.
  function layoutOf(plan) {
    const cols = [...plan.values()].some((tile) => !TILE_RECTS[tile]) ? MAX_COLUMNS : 2;
    const rects = new Map();
    for (const [tab, tile] of plan) {
      const rect = rectOfTile(tile);
      if (rect) rects.set(tab, rect);
    }
    return { rects, cols };
  }

  // Tiles grow into cells nobody uses: up or down first (a quarter takes its
  // column), then sideways.
  function growRects(rects, cols) {
    const steps = [{ y: -1, h: 1 }, { h: 1 }, { x: -1, w: 1 }, { w: 1 }];
    for (let changed = true; changed;) {
      changed = false;
      const used = usedCells(rects);
      grow: for (const step of steps) {
        for (const [tab, r] of rects) {
          const g = { x: r.x + (step.x || 0), w: r.w + (step.w || 0), y: r.y + (step.y || 0), h: r.h + (step.h || 0) };
          if (g.x < 0 || g.y < 0 || g.x + g.w > cols || g.y + g.h > 2) continue;
          const own = new Set(cellsOfRect(r));
          if (cellsOfRect(g).some((cell) => !own.has(cell) && used.has(cell))) continue;
          rects.set(tab, g);
          changed = true;
          break grow;
        }
      }
    }
  }

  // Drops column lines no tile starts or ends on; returns the columns left.
  function compactRects(rects) {
    const edges = [...new Set([...rects.values()].flatMap((r) => [r.x, r.x + r.w]))].sort((a, b) => a - b);
    for (const [tab, r] of rects) {
      const x = edges.indexOf(r.x);
      rects.set(tab, { ...r, x, w: edges.indexOf(r.x + r.w) - x });
    }
    return Math.max(1, edges.length - 1);
  }

  // Rectangles back to a plan: grown into free cells, empty columns gone.
  function planOfRects(rects) {
    growRects(rects, Math.max(1, ...[...rects.values()].map((r) => r.x + r.w)));
    const cols = compactRects(rects);
    const plan = new Map();
    for (const [tab, r] of rects) {
      if (cols <= 2) {
        const k = 2 / cols;
        const key = [r.x * k, r.w * k, r.y, r.h].join();
        plan.set(tab, Object.keys(TILE_RECTS).find((name) => TILE_RECTS[name].join() === key));
      } else {
        plan.set(tab, [r.x, r.w, r.y, r.h].join());
      }
    }
    return plan;
  }

  // The largest rectangle of `cells` inside `bound` (an L shape keeps a column).
  function rectWithin(cells, bound) {
    let best = null;
    for (let x = bound.x; x < bound.x + bound.w; x++) for (let w = 1; x + w <= bound.x + bound.w; w++) {
      for (let y = bound.y; y < bound.y + bound.h; y++) for (let h = 1; y + h <= bound.y + bound.h; h++) {
        const r = { x, w, y, h };
        if (!cellsOfRect(r).every((cell) => cells.has(cell))) continue;
        if (!best || w * h > best.w * best.h || (w * h === best.w * best.h && h > best.h)) best = r;
      }
    }
    return best;
  }

  // A new column at line `at`: tiles right of it move over, tiles across it widen.
  function insertColumn(rects, at) {
    for (const [tab, r] of rects) {
      if (r.x >= at) rects.set(tab, { ...r, x: r.x + 1 });
      else if (r.x + r.w > at) rects.set(tab, { ...r, w: r.w + 1 });
    }
  }

  // The tiles give up `covered`; a tile with nothing left leaves the split.
  function makeRoom(rects, covered) {
    for (const [tab, r] of [...rects]) {
      const own = cellsOfRect(r);
      const rest = new Set(own.filter((cell) => !covered.has(cell)));
      if (rest.size === own.length) continue;
      const shape = rest.size ? rectWithin(rest, r) : null;
      if (shape) rects.set(tab, shape);
      else rects.delete(tab);
    }
  }

  function tileOf(tab) {
    if (tab.stillTile) return tab.stillTile;
    try { return window.SessionStore?.getCustomTabValue(tab, TILE_KEY) || null; } catch { return null; }
  }

  function setTileOf(tab, tile) {
    tab.stillTile = tile || null;
    try {
      if (tile) window.SessionStore?.setCustomTabValue(tab, TILE_KEY, tile);
      else window.SessionStore?.deleteCustomTabValue(tab, TILE_KEY);
    } catch {}
  }

  // The tiles a split shows; tabs without a known tile get one by order.
  function tilesOf(splitview) {
    const tabs = splitview?.tabs || [];
    const saved = tabs.map(tileOf);
    if (!saved.some(rectOfTile) && tabs.length <= 4) {
      const fallback = [[], ["all"], ["left", "right"], ["left", "tr", "br"], ["tl", "tr", "bl", "br"]][tabs.length];
      return new Map(tabs.map((tab, index) => [tab, fallback[index]]));
    }
    let cols = saved.some((tile) => rectOfTile(tile) && !TILE_RECTS[tile]) ? MAX_COLUMNS : 2;
    const rects = new Map();
    const pending = [];
    tabs.forEach((tab, index) => {
      const rect = rectOfTile(saved[index]);
      const used = usedCells(rects);
      if (rect && rect.x + rect.w <= cols && !cellsOfRect(rect).some((cell) => used.has(cell))) rects.set(tab, rect);
      else pending.push(tab);
    });
    for (const tab of pending) {
      const freeCell = () => {
        const used = usedCells(rects);
        for (let x = 0; x < cols; x++) for (let y = 0; y < 2; y++) if (!used.has(`${x}:${y}`)) return { x, w: 1, y, h: 1 };
        return null;
      };
      let rect = freeCell();
      if (!rect && cols < MAX_COLUMNS) { cols = MAX_COLUMNS; rect = freeCell(); }
      if (rect) rects.set(tab, rect);
    }
    return planOfRects(rects);
  }

  // What the window shows now, as tiles, without `moving` (the dragged slot).
  function currentTiles(moving) {
    const selected = gBrowser.selectedTab;
    const plan = selected.splitview ? tilesOf(selected.splitview) : new Map();
    if (!plan.size) {
      let base = selected;
      if (base === moving) {
        const tabs = slotTabs();
        const index = tabs.indexOf(base);
        base = tabs[index - 1] || tabs[index + 1] || null;
      }
      if (base) plan.set(base, "all");
    }
    plan.delete(moving);
    return planOfRects(layoutOf(plan).rects);
  }

  // `tab` takes `zone`; the others make room.
  function planTiles(zone, tab, base = currentTiles(tab)) {
    const { rects, cols: space } = layoutOf(base);
    rects.delete(tab);
    growRects(rects, space);
    const cols = rects.size ? compactRects(rects) : 0;
    const corner = /^([tb])([lr])$/.exec(zone);
    const gap = /^gap:(\d+)$/.exec(zone);
    const row = corner ? (corner[1] === "t" ? 0 : 1) : 0;
    const height = corner ? 1 : 2;
    let rect;
    if (gap && cols < MAX_COLUMNS && +gap[1] > 0 && +gap[1] < cols) {
      // On the line between two columns: a column of its own between them.
      insertColumn(rects, +gap[1]);
      rect = { x: +gap[1], w: 1, y: 0, h: 2 };
    } else if (corner ? cols < 2 : cols < MAX_COLUMNS) {
      // At an edge: a new column on that side.
      const at = zone === "left" || corner?.[2] === "l" ? 0 : cols;
      insertColumn(rects, at);
      rect = { x: at, w: 1, y: row, h: height };
    } else {
      // The grid is full: it takes over the edge column (or its quarter).
      const x = zone === "left" || corner?.[2] === "l" ? 0 : cols - 1;
      rect = { x, w: 1, y: row, h: height };
      makeRoom(rects, new Set(cellsOfRect(rect)));
    }
    rects.set(tab, rect);
    return planOfRects(rects);
  }

  function tileLabel(r, cols) {
    const side = r.x === 0 ? "Left" : r.x + r.w === cols ? "Right" : "Middle";
    const width = cols === 2 ? "half" : r.w === 2 ? "two thirds" : "third";
    if (r.w === cols && r.h === 2) return "Whole window";
    if (r.h === 2) return `${side} ${width}`;
    const vertical = r.y === 0 ? "Top" : "Bottom";
    if (r.w === cols) return `${vertical} half`;
    return `${vertical} ${side.toLowerCase()}${cols === 3 && r.w === 2 ? " two thirds" : ""}`;
  }

  function slotOrder(tabs) {
    const all = gBrowser.tabs;
    return [...tabs].sort((a, b) => all.indexOf(a) - all.indexOf(b));
  }

  // Shows `plan` (tab -> tile) as this window's split, `focus` selected.
  function applyTiles(plan, focus) {
    const tabs = slotOrder([...plan.keys()].filter((tab) => !tab.closing && gBrowser.tabs.includes(tab)));
    const before = tabs[0];
    const shown = tileSize.plan ? { layout: layoutOf(tileSize.plan), size: readTileSize() } : null;
    for (const splitview of new Set(gBrowser.tabs.map((tab) => tab.splitview).filter(Boolean))) {
      if (splitview.tabs.some((tab) => plan.has(tab))) splitview.unsplitTabs();
    }
    for (const tab of gBrowser.tabs) if (!plan.has(tab) && tab.stillTile) setTileOf(tab, null);
    for (const tab of tabs) setTileOf(tab, tabs.length > 1 ? plan.get(tab) : null);
    if (tabs.length > 1) carryTileSize(shown, new Map(tabs.map((tab) => [tab, plan.get(tab)])));
    state.nextDirection = 0;
    if (tabs.length > 1) {
      try { gBrowser.addTabSplitView(tabs, { insertBefore: before }); } catch (error) { console.error(error); }
    }
    if (focus && gBrowser.selectedTab !== focus) gBrowser.selectedTab = focus;
    state.nextDirection = null;
    syncTiles({ animate: true });
    queueRender();
  }

  function splitDrop(zone, tab, base) {
    if (zone === "page") {
      // A tiled slot let go in the middle: it leaves its split and shows on
      // its own; the rest of the split stays together.
      // The rest is shown first, so that switching to `tab` afterwards lets
      // Firefox put the split's pages to rest as it does for any switch.
      const rest = currentTiles(tab);
      if (rest.size > 1) applyTiles(rest, [...rest.keys()][0]);
      else for (const splitview of new Set(gBrowser.tabs.map((t) => t.splitview).filter(Boolean))) {
        if (splitview.tabs.includes(tab)) splitview.unsplitTabs();
      }
      setTileOf(tab, null);
      state.nextDirection = 0;
      gBrowser.selectedTab = tab;
      syncTiles({ animate: true });
      queueRender();
      return;
    }
    applyTiles(planTiles(zone, tab, base), tab);
  }

  // Ends the split `tab` belongs to; its pages go back to their own slots
  // and `tab` stays in view.
  function unsplit(tab) {
    const splitview = tab?.splitview;
    if (!splitview) return;
    const tabs = [...splitview.tabs];
    splitview.unsplitTabs();
    for (const t of tabs) setTileOf(t, null);
    state.nextDirection = 0;
    if (gBrowser.selectedTab !== tab) gBrowser.selectedTab = tab;
    state.nextDirection = null;
    syncTiles({ animate: true });
    queueRender();
  }

  // Puts a panel on its tile of the grid, or takes it off.
  function setPanelTile(panel, tile, rect) {
    if (tile && rect) {
      panel.setAttribute("still-tile", tile);
      panel.style.gridArea = `${rect.y + 1} / ${rect.x + 1} / ${rect.y + rect.h + 1} / ${rect.x + rect.w + 1}`;
    } else {
      panel.removeAttribute("still-tile");
      panel.style.removeProperty("grid-area");
    }
  }

  // Lays the active split's panels out on the grid.
  function syncTiles({ animate = false } = {}) {
    const splitview = gBrowser.selectedTab.splitview;
    const plan = splitview ? tilesOf(splitview) : new Map();
    const layout = layoutOf(plan);
    const panels = gBrowser.tabpanels;
    for (const panel of panels.children) {
      const tab = tabOfPanel(panel);
      setPanelTile(panel, tab && plan.get(tab), tab && layout.rects.get(tab));
    }
    panels.toggleAttribute("still-tiles", plan.size > 1);
    tileSize.plan = plan.size > 1 ? plan : null;
    tileSize.layout = plan.size > 1 ? layout : null;
    tileSize.tabs = plan.size > 1 ? [...plan.keys()] : [];
    applyTileSize();
    applyStripTiles();
    if (animate && plan.size > 1 && animationsAllowed()) {
      for (const [tab] of plan) {
        panelOf(tab)?.animate([{ opacity: .4, transform: "scale(.985)" }, { opacity: 1, transform: "none" }],
          { duration: 320, easing: "cubic-bezier(.16, 1, .3, 1)" });
      }
    }
  }

  // ---- seams: drag the line between tiles to resize them

  const TILE_SIZE_KEY = "still-tile-size";
  const tileSize = { plan: null, layout: null, tabs: [], drag: null };
  const seams = [];

  // The split's proportions: each column's share of the width, and the top
  // row's share of the height. Two columns are saved as "left,row", more as
  // "a,b,c;row".
  function parseTileSize(saved) {
    const text = String(saved || "");
    let cols;
    let row;
    if (text.includes(";")) {
      const [colText, rowText] = text.split(";");
      cols = colText.split(",").map(Number);
      row = Number(rowText);
    } else {
      const [col, rowValue] = text.split(",").map(Number);
      cols = [col, 1 - col];
      row = rowValue;
    }
    if (!(row > 0 && row < 1) || !cols.every((share) => share > 0 && share < 1)) return null;
    const sum = cols.reduce((a, b) => a + b, 0);
    return { cols: cols.map((share) => share / sum), row };
  }

  function readTileSize(tabs = tileSize.tabs, count = tileSize.layout?.cols || 2) {
    for (const tab of tabs) {
      let saved = tab.stillTileSize;
      if (!saved) { try { saved = window.SessionStore?.getCustomTabValue(tab, TILE_SIZE_KEY); } catch {} }
      const size = parseTileSize(saved);
      if (size && size.cols.length === count) return size;
    }
    return { cols: Array(count).fill(1 / count), row: .5 };
  }

  function saveTileSize(size, tabs = tileSize.tabs) {
    const value = size.cols.length === 2
      ? `${size.cols[0].toFixed(4)},${size.row.toFixed(4)}`
      : `${size.cols.map((share) => share.toFixed(4)).join(",")};${size.row.toFixed(4)}`;
    for (const tab of tabs) {
      tab.stillTileSize = value;
      try { window.SessionStore?.setCustomTabValue(tab, TILE_SIZE_KEY, value); } catch {}
    }
  }

  // No column narrower than a usable page, as far as the window allows.
  function fitShares(shares) {
    const width = gBrowser.tabpanels.getBoundingClientRect().width || window.innerWidth;
    const min = Math.min(1 / shares.length, 240 / width);
    let fitted = shares.map((share) => share / shares.reduce((a, b) => a + b, 0));
    for (let round = 0; round < shares.length; round++) {
      const small = fitted.map((share) => share <= min);
      const free = 1 - small.filter(Boolean).length * min;
      const rest = fitted.reduce((sum, share, index) => sum + (small[index] ? 0 : share), 0);
      fitted = fitted.map((share, index) => small[index] ? min : share / rest * free);
      if (fitted.every((share) => share >= min - 1e-6)) break;
    }
    return fitted;
  }

  // A new layout keeps the widths of pages that keep a column of their own;
  // a new column gets an even share.
  function carryTileSize(shown, plan) {
    const { rects, cols } = layoutOf(plan);
    const kept = new Map();
    if (shown) {
      for (const [tab, r] of shown.layout.rects) if (r.w === 1) kept.set(tab, shown.size.cols[r.x]);
    }
    const shares = [];
    for (let x = 0; x < cols; x++) {
      const keeper = [...rects].find(([tab, r]) => r.x === x && r.w === 1 && kept.has(tab));
      shares.push(keeper ? kept.get(keeper[0]) : null);
    }
    // The kept columns share what the new ones leave, in their old proportions.
    const fresh = shares.filter((share) => share === null).length;
    const keptSum = shares.reduce((sum, share) => sum + (share ?? 0), 0);
    const room = fresh === cols ? 0 : 1 - fresh / cols;
    const fitted = shares.map((share) => share === null ? 1 / cols : share / keptSum * room);
    saveTileSize({ cols: fitShares(fitted), row: shown?.size.row ?? .5 }, [...plan.keys()]);
  }

  function setGridTemplate(size) {
    const panels = gBrowser.tabpanels;
    panels.style.gridTemplateColumns = size.cols.map((share) => `minmax(0, ${share}fr)`).join(" ");
    panels.style.gridTemplateRows = `minmax(0, ${size.row}fr) minmax(0, ${1 - size.row}fr)`;
  }

  function hideSeams() {
    for (const seam of seams) {
      seam.hidden = true;
      seam.classList.remove("col", "row");
    }
  }

  function applyTileSize(size = tileSize.plan ? readTileSize() : null) {
    const panels = gBrowser.tabpanels;
    if (!size) {
      panels.style.removeProperty("grid-template-columns");
      panels.style.removeProperty("grid-template-rows");
      hideSeams();
      return;
    }
    setGridTemplate(size);
    placeSeams(size);
  }

  function seamElement(index) {
    if (!seams[index]) {
      const seam = h("div", { class: "still-seam", "aria-hidden": "true", hidden: true }, h("span"));
      seam.addEventListener("pointerdown", (event) => startSeamDrag(event, seam));
      seam.addEventListener("pointermove", moveSeamDrag);
      seam.addEventListener("pointerup", endSeamDrag);
      seam.addEventListener("lostpointercapture", endSeamDrag);
      // Double-click: the two sides back to even, gliding there.
      seam.addEventListener("dblclick", () => evenSeam(seam.stillSeam));
      layer.insertBefore(seam, chrome);
      seams[index] = seam;
    }
    return seams[index];
  }

  function edgesOf(cols) {
    const edges = [0];
    for (const share of cols) edges.push(edges[edges.length - 1] + share);
    return edges;
  }

  // A seam runs wherever tiles meet: down each column line through the rows
  // no tile crosses it in, and across the columns that hold two tiles above
  // each other.
  function placeSeams(size) {
    const { rects, cols } = tileSize.layout;
    const all = [...rects.values()];
    const box = gBrowser.tabpanels.getBoundingClientRect();
    const edges = edgesOf(size.cols);
    const lines = [];
    for (let b = 1; b < cols; b++) {
      const rows = [0, 1].filter((y) => all.some((r) => r.y <= y && y < r.y + r.h && (r.x + r.w === b || r.x === b))
        && !all.some((r) => r.y <= y && y < r.y + r.h && r.x < b && b < r.x + r.w));
      if (!rows.length) continue;
      const from = rows[0] === 0 ? 0 : size.row;
      const to = rows[rows.length - 1] === 1 ? 1 : size.row;
      lines.push({ axis: "col", index: b, left: box.left + box.width * edges[b], top: box.top + box.height * from, height: box.height * (to - from) });
    }
    let start = -1;
    for (let x = 0; x <= cols; x++) {
      const split = x < cols && all.some((r) => r.x <= x && x < r.x + r.w)
        && !all.some((r) => r.x <= x && x < r.x + r.w && r.h === 2);
      if (split && start < 0) start = x;
      if (!split && start >= 0) {
        lines.push({ axis: "row", left: box.left + box.width * edges[start], top: box.top + box.height * size.row, width: box.width * (edges[x] - edges[start]) });
        start = -1;
      }
    }
    lines.forEach((line, index) => {
      const seam = seamElement(index);
      seam.stillSeam = line;
      seam.classList.toggle("col", line.axis === "col");
      seam.classList.toggle("row", line.axis === "row");
      seam.style.left = `${line.left}px`;
      seam.style.top = `${line.top}px`;
      if (line.axis === "col") { seam.style.height = `${line.height}px`; seam.style.removeProperty("width"); }
      else { seam.style.width = `${line.width}px`; seam.style.removeProperty("height"); }
      seam.hidden = false;
    });
    for (const seam of seams.slice(lines.length)) {
      seam.hidden = true;
      seam.classList.remove("col", "row");
    }
  }

  function startSeamDrag(event, seam) {
    if (event.button !== 0 || !tileSize.plan || !seam.stillSeam) return;
    event.preventDefault();
    try { seam.setPointerCapture(event.pointerId); } catch {}
    tileSize.drag = { axis: seam.stillSeam.axis, index: seam.stillSeam.index, size: readTileSize(), frame: 0, seam };
    // The window follows the pointer too, in case capture is not given.
    window.addEventListener("pointermove", moveSeamDrag, true);
    window.addEventListener("pointerup", endSeamDrag, true);
    document.documentElement.toggleAttribute("still-seam-drag", true);
    seam.classList.add("dragging");
  }

  function moveSeamDrag(event) {
    const drag = tileSize.drag;
    if (!drag) return;
    const box = gBrowser.tabpanels.getBoundingClientRect();
    if (drag.axis === "col") {
      // The line moves between its neighbours; the columns beyond stay put.
      const edges = edgesOf(drag.size.cols);
      const b = drag.index;
      const span = edges[b + 1] - edges[b - 1];
      const min = Math.min(span * .4, 240 / box.width);
      const at = clamp((event.clientX - box.left) / box.width, edges[b - 1] + min, edges[b + 1] - min);
      const cols = [...drag.size.cols];
      cols[b - 1] = at - edges[b - 1];
      cols[b] = edges[b + 1] - at;
      drag.size = { ...drag.size, cols };
    } else {
      // Neither row gets smaller than a usable page.
      const min = Math.min(.4, 240 / box.height);
      drag.size = { ...drag.size, row: clamp((event.clientY - box.top) / box.height, min, 1 - min) };
    }
    if (drag.frame) return;
    drag.frame = window.requestAnimationFrame(() => { drag.frame = 0; applyTileSize(drag.size); });
  }

  function endSeamDrag() {
    const drag = tileSize.drag;
    if (!drag) return;
    tileSize.drag = null;
    window.removeEventListener("pointermove", moveSeamDrag, true);
    window.removeEventListener("pointerup", endSeamDrag, true);
    window.cancelAnimationFrame(drag.frame);
    applyTileSize(drag.size);
    saveTileSize(drag.size);
    document.documentElement.removeAttribute("still-seam-drag");
    drag.seam.classList.remove("dragging");
  }

  function evenSeam(line) {
    if (!tileSize.plan || !line) return;
    const from = readTileSize();
    const to = { cols: [...from.cols], row: from.row };
    if (line.axis === "col") {
      const half = (from.cols[line.index - 1] + from.cols[line.index]) / 2;
      to.cols[line.index - 1] = to.cols[line.index] = half;
    } else {
      to.row = .5;
    }
    saveTileSize(to);
    if (!animationsAllowed()) { applyTileSize(to); return; }
    const start = performance.now();
    const step = (now) => {
      const t = Math.min(1, (now - start) / 260);
      const e = 1 - Math.pow(1 - t, 3);
      applyTileSize({ cols: from.cols.map((share, index) => share + (to.cols[index] - share) * e), row: from.row + (to.row - from.row) * e });
      if (t < 1) window.requestAnimationFrame(step);
    };
    window.requestAnimationFrame(step);
  }
  window.addEventListener("resize", () => { if (tileSize.plan && !tileSize.drag) applyTileSize(); });

  gBrowser.tabContainer.addEventListener("TabSelect", () => syncTiles());
  for (const type of ["SplitViewCreated", "SplitViewRemoved", "SplitViewTabChange"]) {
    gBrowser.tabContainer.addEventListener(type, () => window.requestAnimationFrame(() => { syncTiles(); queueRender(); }));
  }

  // ---- where a dragged slot would go

  const zoneLabel = h("span", { class: "zone-label" });
  const zonePreview = h("div", { class: "zone-preview" }, zoneLabel);
  const zones = h("div", { id: "still-zones", "aria-hidden": "true", hidden: true }, zonePreview);
  layer.insertBefore(zones, chrome);

  // Which zone the pointer is in, or null over the bar. `tab` is the slot
  // being dragged.
  function zoneAt(clientX, clientY, tab = null) {
    const box = gBrowser.tabpanels.getBoundingClientRect();
    if (clientY < box.top + 64 || !box.width) return null;
    const x = (clientX - box.left) / box.width;
    const y = (clientY - box.top) / box.height;
    if (y > .15 && y < .85) {
      const gap = gapAt(clientX - box.left, box.width, tab);
      if (gap) return gap;
    }
    if (x > .26 && x < .74) return "page";
    const side = x <= .26 ? "l" : "r";
    if (y < .3) return `t${side}`;
    if (y > .7) return `b${side}`;
    return side === "l" ? "left" : "right";
  }

  // On a line between two columns, while there is room for another column:
  // "gap:<line>".
  function gapAt(px, width, tab) {
    const { rects } = layoutOf(currentTiles(tab));
    const cols = rects.size ? compactRects(rects) : 0;
    if (cols < 2 || cols >= MAX_COLUMNS) return null;
    // Where the lines are: the window's own, while the dragged slot is not one of its tiles.
    const shown = tileSize.plan && !tileSize.plan.has(tab) ? readTileSize() : null;
    const edges = shown?.cols.length === cols ? edgesOf(shown.cols) : edgesOf(Array(cols).fill(1 / cols));
    for (let b = 1; b < cols; b++) if (Math.abs(px - edges[b] * width) < 56) return `gap:${b}`;
    return null;
  }

  function showZones(zone, tab, { own = false } = {}) {
    if (!zone) { hideZones(); return; }
    const box = gBrowser.tabpanels.getBoundingClientRect();
    let rect;
    let label;
    if (zone === "page") {
      rect = { left: box.width * .2, top: box.height * .2, width: box.width * .6, height: box.height * .6 };
      label = own ? (tab?.splitview ? "Show on its own" : "Own window") : "Open here";
    } else {
      // Preview the tile it will get once the others have made room.
      const { rects, cols } = layoutOf(planTiles(zone, tab));
      const tile = rects.get(tab) || { x: 0, w: cols, y: 0, h: 2 };
      rect = { left: tile.x * box.width / cols, top: tile.y * box.height / 2,
        width: tile.w * box.width / cols, height: tile.h * box.height / 2 };
      label = tileLabel(tile, cols);
    }
    const gap = 10;
    const first = zones.hidden;
    zones.hidden = false;
    zonePreview.style.left = `${box.left + rect.left + gap}px`;
    zonePreview.style.top = `${box.top + rect.top + gap}px`;
    zonePreview.style.width = `${rect.width - gap * 2}px`;
    zonePreview.style.height = `${rect.height - gap * 2}px`;
    zonePreview.classList.toggle("page", zone === "page");
    // The label stays below the open bar.
    zonePreview.style.paddingTop = `${Math.max(18, 78 - (box.top + rect.top + gap))}px`;
    if (zoneLabel.textContent !== label) zoneLabel.textContent = label;
    if (first) {
      zones.classList.remove("visible");
      void zones.offsetWidth;
    }
    zones.classList.add("visible");
  }

  function hideZones() {
    if (zones.hidden) return;
    zones.classList.remove("visible");
    setTimeout(() => { if (!zones.classList.contains("visible")) zones.hidden = true; }, 160);
  }

  // ----------------------------------------------------------------- drops
  // Links, text and files dragged from a page can be dropped on the slots:
  // on a page slot they open there, on an empty one in a new slot. The
  // agent's tabs can be dragged from its panel into the row: the slots make
  // room and a placeholder shows where it lands (or, with all five in use,
  // the slot it would replace says so). The bar opens when a drag reaches
  // the top edge.

  const AGENT_TAB_TYPE = "application/x-still-agent-tab";
  const LINK_TYPES = ["text/x-moz-url", "text/uri-list", "text/plain", "application/x-moz-file"];
  let dropPreview = null;
  let dropLeaveTimer = 0;
  state.draggingAgentTab = null;

  const dropGhost = h("div", { class: "still-slot-ghost", "aria-hidden": "true" });
  chrome.append(dropGhost);

  function dropKind(event) {
    const types = [...(event.dataTransfer?.types || [])];
    if (types.includes(SLOT_TYPE)) return null;          // handled by onSlotDragOver
    if (types.includes(AGENT_TAB_TYPE)) return "agent";
    return LINK_TYPES.some((type) => types.includes(type)) ? "link" : null;
  }

  // Which slot the pointer is over, by the row's layout (not by the slots'
  // current, possibly shifted, positions), so the preview never flickers.
  function dropIndexAt(clientX, clientY) {
    if (slotsStacked()) {
      const nodes = [...slotRow.children];
      const at = nodes.findIndex((node) => clientY < node.getBoundingClientRect().bottom + 3);
      return at < 0 ? nodes.length - 1 : at;
    }
    const row = slotRow.getBoundingClientRect();
    const x = clientX - row.left;
    const nodes = [...slotRow.children];
    const gap = nodes.length > 1 ? nodes[1].offsetLeft - nodes[0].offsetLeft - nodes[0].offsetWidth : 0;
    for (let index = 0; index < nodes.length; index++) {
      if (x < nodes[index].offsetLeft + nodes[index].offsetWidth + gap / 2) return index;
    }
    return nodes.length - 1;
  }

  // `index` is a place in the row; over a double slot the part under the
  // pointer is the tab a drop goes to.
  function dropPlan(kind, index, clientX) {
    const tabs = slotTabs();
    const units = slotUnits();
    const tab = units[index] ? tabAtCell(units[index], clientX) : null;
    if (kind === "link") return { kind, index, tab, mode: tab ? "load" : "new", hint: tab ? "Open here" : "Open in a new slot" };
    // A slot from another window: the five-slot total stays the same.
    if (kind === "slot") return { kind, index: Math.min(index, units.length), tab, mode: "insert", hint: "", agentTab: draggedSlotTab() };
    const agentTab = state.draggingAgentTab;
    if (tabs.length >= slotCapacity()) return { kind, index, tab, mode: "replace", hint: "Replace" };
    return { kind, index: Math.min(index, units.length), tab, mode: "insert", hint: "", agentTab };
  }

  function tabAtCell(unit, clientX) {
    const pill = pills.get(unit.tabs[0]);
    if (!unit.splitview || !pill?.stillParts) return unit.tabs[0];
    if (clientX === undefined) return pill.stillTab || unit.tabs[0];
    const parts = [...pill.stillPartsHost.children];
    const part = parts.find((node) => clientX < node.getBoundingClientRect().right) || parts[parts.length - 1];
    return part?.stillTab || unit.tabs[0];
  }

  // The first tab of the place at `index` in the row, which an insert goes before.
  function cellFirstTab(index) {
    return slotUnits()[index]?.tabs[0] || null;
  }

  function setDropPreview(plan) {
    const same = plan && dropPreview && plan.mode === dropPreview.mode && plan.index === dropPreview.index && plan.kind === dropPreview.kind && plan.tab === dropPreview.tab;
    if (same) return;
    for (const node of slotRow.querySelectorAll(".drop-load, .drop-new, .drop-replace, .drop-consumed")) {
      node.classList.remove("drop-load", "drop-new", "drop-replace", "drop-consumed");
    }
    dropPreview = plan;
    const occupied = slotUnits().map((unit) => pills.get(unit.tabs[0])).filter(Boolean);
    if (plan) slotRow.classList.add("reordering");
    occupied.forEach((pill, index) => {
      const m = motionOf(pill);
      m.left = pill.offsetLeft;
      m.target = plan?.mode === "insert" && index >= plan.index && !slotsStacked() ? pill.offsetWidth + gapOf() : 0;
      m.spring = ROOM_SPRING;
    });
    if (plan?.mode === "insert") {
      // The first empty slot is where the row's last slot moves to.
      slotRow.children[occupied.length]?.classList.add("drop-consumed");
      placeGhost(plan);
    } else {
      dropGhost.classList.remove("visible");
      const node = plan ? slotRow.children[plan.index] : null;
      if (node) {
        node.classList.add(`drop-${plan.mode}`);
        const hint = node.querySelector(".slot-drop-hint");
        if (hint) hint.textContent = plan.hint;
      }
    }
    kickMotion();
  }

  function gapOf() {
    return parseFloat(getComputedStyle(slotRow).columnGap) || 8;
  }

  function placeGhost(plan) {
    const node = slotRow.children[plan.index];
    if (!node) return;
    const tab = plan.agentTab;
    dropGhost.replaceChildren(
      tab ? faviconFor(tab) : h("span", { class: "slot-favicon placeholder", text: "+" }),
      h("span", { class: "slot-title-plain", text: tab ? slotTitle(tab) : "Agent tab" }));
    dropGhost.style.left = `${slotRow.offsetLeft + node.offsetLeft}px`;
    dropGhost.style.top = `${slotRow.offsetTop + node.offsetTop}px`;
    dropGhost.style.width = `${node.offsetWidth}px`;
    dropGhost.style.height = `${node.offsetHeight}px`;
    dropGhost.classList.add("visible");
  }

  function clearDropPreview() {
    clearTimeout(dropLeaveTimer);
    if (!dropPreview) return;
    setDropPreview(null);
  }

  function onDragOver(event) {
    const kind = dropKind(event);
    if (!kind || reorder?.active) return;
    event.preventDefault();
    event.stopPropagation();
    clearTimeout(dropLeaveTimer);
    clearTimeout(state.hideTimer);
    if (!chrome.classList.contains("open")) showChrome(event.clientX / window.innerWidth);
    event.dataTransfer.dropEffect = kind === "agent" ? "move" : "link";
    setDropPreview(dropPlan(kind, dropIndexAt(event.clientX, event.clientY), event.clientX));
  }

  slotRow.addEventListener("dragenter", onDragOver);
  slotRow.addEventListener("dragover", onDragOver);
  slotRow.addEventListener("dragleave", (event) => {
    if (event.relatedTarget && slotRow.contains(event.relatedTarget)) return;
    clearTimeout(dropLeaveTimer);
    dropLeaveTimer = setTimeout(clearDropPreview, 70);
  });
  slotRow.addEventListener("drop", (event) => {
    const kind = dropKind(event);
    if (!kind) return;
    event.preventDefault();
    event.stopPropagation();
    const plan = dropPlan(kind, dropIndexAt(event.clientX, event.clientY), event.clientX);
    if (kind === "agent") {
      const id = Number(event.dataTransfer.getData(AGENT_TAB_TYPE));
      const tab = gBrowser.tabs.find((candidate) => candidate.linkedBrowser?.browserId === id);
      placeAgentTab(tab, plan);
    } else {
      dropLink(event, plan);
      clearDropPreview();
    }
    scheduleChromeHide(1400);
  });

  // A drag from the page reaching the top edge opens the bar.
  reveal.addEventListener("dragenter", (event) => {
    if (dropKind(event)) showChrome(event.clientX / window.innerWidth);
  });
  chrome.addEventListener("dragover", (event) => {
    if (dropKind(event)) clearTimeout(state.hideTimer);
  });
  chrome.addEventListener("dragleave", (event) => {
    if (event.relatedTarget && chrome.contains(event.relatedTarget)) return;
    if (!state.draggingAgentTab && !revealOpen) scheduleChromeHide(500);
  });

  function dropLink(event, plan) {
    let links = [];
    // `true` refuses javascript: and data: links, as Firefox's tab bar does.
    try { links = Services.droppedLinkHandler.dropLinks(event, true); } catch {}
    const link = links?.find((item) => item.url);
    if (!link) return;
    const raw = link.url.trim();
    const address = /^[a-z][a-z0-9+.-]*:\S+$/i.test(raw) || asAddress(raw);
    let tab = plan.tab;
    if (plan.mode === "new" || !tab) tab = openNewSlot({ url: "about:blank" });
    if (!tab) return;
    activate(tab);
    if (!address) {
      // Plain text: search for it in Still Search.
      loadInTab(tab, normalizeInput(raw));
      return;
    }
    const activeEntry = tab.linkedBrowser.browsingContext?.activeSessionHistoryEntry;
    if (activeEntry) activeEntry.hasUserInteraction = true;
    tab.linkedBrowser.fixupAndLoadURIString(raw, {
      triggeringPrincipal: Services.droppedLinkHandler.getTriggeringPrincipal(event),
      policyContainer: Services.droppedLinkHandler.getPolicyContainer(event),
      loadFlags: Ci.nsIWebNavigation.LOAD_FLAGS_ALLOW_THIRD_PARTY_FIXUP
    });
    gBrowser.selectedBrowser.focus();
  }

  // An agent tab joins the slots at the place it was dropped. With all five
  // in use it replaces the slot under it, which Undo brings back.
  function placeAgentTab(tab, plan) {
    if (!tab || tab.closing || !tab.hidden) { clearDropPreview(); return; }
    const visual = visualLefts();
    tab.stillAgent = false;
    try { SessionStore.deleteCustomTabValue(tab, AGENT_KEY); } catch {}
    if (plan.mode === "replace" && plan.tab) {
      const replaced = plan.tab;
      const at = slotIndex(replaced);
      const title = slotTitle(replaced);
      gBrowser.showTab(tab);
      gBrowser.moveTabTo(tab, { tabIndex: tabPos(replaced), forceUngrouped: true });
      gBrowser.selectedTab = tab;
      gBrowser.removeTab(replaced, { animate: false });
      clearDropPreview();
      renderAgentChips();
      showToast(`${title} closed to make room`, { label: localize("Undo"), run: () => undoAgentReplace(tab, at) });
      return;
    }
    const tabs = slotTabs();
    gBrowser.showTab(tab);
    const before = cellFirstTab(plan.index);
    if (before?.splitview) {
      gBrowser.moveTabsBefore([tab], before.splitview);
    } else if (before) {
      gBrowser.moveTabTo(tab, { tabIndex: tabPos(tab) < tabPos(before) ? tabPos(before) - 1 : tabPos(before), forceUngrouped: true });
    } else if (tabs.length) {
      const last = tabs[tabs.length - 1];
      gBrowser.moveTabTo(tab, { tabIndex: tabPos(tab) < tabPos(last) ? tabPos(last) : tabPos(last) + 1, forceUngrouped: true });
    }
    dropPreview = null;
    dropGhost.classList.remove("visible");
    for (const node of slotRow.querySelectorAll(".drop-consumed")) node.classList.remove("drop-consumed");
    gBrowser.selectedTab = tab;
    renderSlots();
    rebaseMotion(visual);
    // It lands where its placeholder was, growing from the placeholder's size.
    const pill = pills.get(tab);
    if (pill && animationsAllowed()) {
      pill.animate([{ opacity: 0.55 }, { opacity: 1 }], { duration: 200, easing: "cubic-bezier(0, 0, .58, 1)" });
      surfaceOf(pill).animate([{ scale: ".94" }, { scale: "1" }], { duration: 280, easing: "cubic-bezier(.23, 1, .32, 1)", composite: "add" });
    }
    kickMotion();
    renderAgentChips();
    if (!agentPanel.hidden) renderAgentPanel();
  }

  // Undo a replace: the agent tab goes back to the agent, and the closed
  // slot reopens in its old place.
  function undoAgentReplace(tab, index) {
    if (tab && !tab.closing) {
      tab.stillAgent = true;
      try { SessionStore.setCustomTabValue(tab, AGENT_KEY, "1"); } catch {}
      gBrowser.hideTab(tab);
    }
    state.bypassLimit = true;
    let restored;
    try { restored = SessionStore.undoCloseTab(window, 0); } finally { state.bypassLimit = false; }
    if (!restored) return;
    const target = slotTabs()[index];
    if (target && target !== restored) gBrowser.moveTabTo(restored, { tabIndex: tabPos(target), forceUngrouped: true });
    gBrowser.selectedTab = restored;
    renderAgentChips();
    if (!agentPanel.hidden) renderAgentPanel();
  }

  // Move a slot without dragging (Ctrl+Shift+Left/Right): the slots glide
  // to their new places on the same springs as a drag.
  // `targetIndex` is a place in the row; a double slot moves as one.
  function moveSlot(tab, targetIndex) {
    const units = slotUnits();
    const from = units.findIndex((unit) => unit.tabs.includes(tab));
    const to = Math.max(0, Math.min(units.length - 1, targetIndex));
    const target = units[to];
    if (from < 0 || !target || to === from || reorder?.active) return;
    const visual = visualLefts();
    moveUnit(units[from], target, to > from);
    renderSlots();
    slotRow.classList.add("reordering");
    rebaseMotion(visual);
    kickMotion();
    showChrome();
    slotLive.textContent = `${slotTitle(tab)} moved to slot ${cellIndex(tab) + 1}`;
  }

  // ----------------------------------------------------------- slot editor

  // Editing an address opens a sheet that grows out of the slot: a roomy
  // field with the page's icon, history suggestions with real site icons,
  // and Still Search. The pill stays in place, marked as the one being edited.
  function focusStartPage(tab) {
    if (tab !== gBrowser.selectedTab) activate(tab, 0);
    finishEdit({ animate: false });
    scheduleChromeHide(250);
    gBrowser.selectedBrowser.focus();
  }

  // Double-click (or Ctrl+L) turns the slot itself into the address field,
  // like a browser's URL bar. Suggestions drop down from that slot as one
  // surface with it.
  // With an address bar that stays, that bar is the field instead.
  function beginEdit(tab) {
    if (!tab) return;
    const inBar = packs?.addressShown();
    // A start page already has a search box; use that instead.
    if (!inBar && isHomeUrl(tabUrl(tab))) { focusStartPage(tab); return; }
    if (tab !== gBrowser.selectedTab) activate(tab, 0);
    renderSlots();
    const pill = inBar ? address.site : pills.get(tab);
    if (!pill) return;
    finishEdit({ animate: false });
    state.editingTab = tab;
    state.editingHost = pill;
    if (!inBar) showChrome();
    pill.classList.add("editing");
    const { field, sheet } = buildEditor(tab, pill);
    const title = pill.stillText || (pill.stillParts?.get(tab) || pill).querySelector(".slot-title");
    if (title) title.replaceWith(field);
    (inBar ? address.element : chrome).append(sheet);
    placeSheet(sheet, pill);
    const input = field.querySelector("input");
    input.focus();
    input.select();
    if (animationsAllowed()) {
      field.animate([{ opacity: 0.4, transform: "translateX(-4px)" }, { opacity: 1, transform: "none" }], { duration: 180, easing: EASE });
    }
  }

  // The card lies over the edited slot (its field is the card's top row) and
  // reaches down with the suggestions: at least wide enough to read, kept in
  // the window. Layout coordinates, so it lines up even while the bar slides.
  // Returns the clip that shows only the slot, to grow from or fold back to.
  function placeSheet(sheet, pill) {
    if (pill.stillText) return placeBarSheet(sheet, pill);
    const box = { x: pill.offsetLeft + slotRow.offsetLeft - 1, y: pill.offsetTop + slotRow.offsetTop - 1, width: pill.offsetWidth + 2, height: pill.offsetHeight + 2 };
    const inset = parseFloat(getComputedStyle(chrome).getPropertyValue("--still-toolbar-edge")) || 16;
    const width = Math.min(Math.max(box.width, 520), chrome.clientWidth - 2 * inset);
    const left = Math.max(inset, Math.min(box.x, chrome.clientWidth - width - inset));
    sheet.style.width = `${width}px`;
    sheet.style.left = `${left}px`;
    sheet.style.top = `${box.y}px`;
    sheet.style.paddingTop = `${box.height - 2}px`;
    sheet.style.setProperty("--field-height", `${box.height - 2}px`);
    return () => {
      const right = Math.max(0, sheet.offsetWidth - (box.x - left) - box.width);
      const bottom = Math.max(0, sheet.offsetHeight - box.height);
      return `inset(0 ${right}px ${bottom}px ${Math.max(0, box.x - left)}px round ${box.height / 2}px)`;
    };
  }

  // The same card for the address bar: as wide as the field, and at the
  // bottom of the window it grows upward.
  function placeBarSheet(sheet, site) {
    const up = document.documentElement.getAttribute("still-address") === "bottom";
    const height = site.offsetHeight;
    sheet.classList.toggle("up", up);
    sheet.style.left = `${site.offsetLeft - 1}px`;
    sheet.style.width = `${site.offsetWidth + 2}px`;
    sheet.style[up ? "bottom" : "top"] = `${(up ? address.element.clientHeight - site.offsetTop - height : site.offsetTop) - 1}px`;
    sheet.style[up ? "paddingBottom" : "paddingTop"] = `${height}px`;
    sheet.style.setProperty("--field-height", `${height}px`);
    return () => {
      const rest = Math.max(0, sheet.offsetHeight - height - 2);
      return `inset(${up ? rest : 0}px 0 ${up ? 0 : rest}px 0 round ${height / 2 + 1}px)`;
    };
  }

  function finishEdit({ hide = false, animate = true } = {}) {
    const tab = state.editingTab;
    if (!tab) return;
    state.editingTab = null;
    const pill = state.editingHost;
    if (pill) {
      pill.classList.remove("editing", "open");
      const field = (pill.stillParts?.get(tab) || pill).querySelector(".slot-inline");
      if (field) field.replaceWith(pill.stillText || h("span", { class: "slot-title", text: slotTitle(tab) }));
    }
    const sheet = layer.querySelector(".address-sheet");
    if (sheet) {
      if (animate && animationsAllowed() && !sheet.hidden && sheet.stillSlotClip) {
        // Folds back into the slot it grew from.
        sheet.style.pointerEvents = "none";
        sheet.animate([{ clipPath: "inset(0 round 0px)", opacity: 1 }, { clipPath: sheet.stillSlotClip(), opacity: 0 }],
          { duration: 150, easing: EASE, fill: "forwards" }).finished.then(() => sheet.remove(), () => sheet.remove());
      } else {
        sheet.remove();
      }
    }
    queueRender();
    if (hide) scheduleChromeHide();
  }

  // Places already returns the image bytes. Reuse them across redraws instead
  // of asking page-icon: to read the same page again. Never fetch from a site.
  const storedIcons = new Map();
  function loadStoredIcon(url, target, show) {
    if (!/^https?:/i.test(url)) return;
    let entry = storedIcons.get(url);
    if (!entry || performance.now() >= entry.expires) {
      entry = { expires: performance.now() + 30000 };
      entry.source = lazy.StillShared.placesIcon(url).catch(() => null);
      storedIcons.set(url, entry);
      if (storedIcons.size > 256) storedIcons.delete(storedIcons.keys().next().value);
    }
    entry.source.then((src) => {
      if (!src) {
        if (storedIcons.get(url) === entry) storedIcons.delete(url);
        return;
      }
      if (!target.isConnected) return;
      const img = h("img", { alt: "" });
      img.addEventListener("load", () => {
        if (target.isConnected) show(img, entry);
      }, { once: true });
      img.src = src;
    });
  }

  // The site's letter, replaced by its real icon only when Firefox has one
  // stored (no network request; never Firefox's dark default globe).
  function siteIcon(url) {
    return historyIcon(url, URL.parse(url)?.hostname || "");
  }

  async function historyCandidates(query) {
    const pattern = `%${query.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;
    const db = await PlacesUtils.promiseDBConnection();
    const rows = await db.executeCached(
      `SELECT url, title, visit_count, typed FROM moz_places
       WHERE hidden = 0 AND visit_count > 0
         AND (url LIKE :pattern ESCAPE '\\' OR title LIKE :pattern ESCAPE '\\')
       ORDER BY frecency DESC LIMIT 240`, { pattern });
    return rows.map((row) => ({
      url: row.getResultByName("url"),
      title: row.getResultByName("title") || "",
      visitCount: row.getResultByName("visit_count") || 0,
      typedCount: row.getResultByName("typed") ? 4 : 0
    }));
  }

  function suggestionLabel(url) {
    try {
      const parsed = new URL(url);
      const host = Services.io.newURI(url).displayHost.replace(/^www\./, "");
      return `${host}${parsed.pathname === "/" ? "" : parsed.pathname}`;
    } catch { return url; }
  }

  // Ranking carried over from the Electron build so muscle memory still works.
  // How many history hits the address list offers (it scrolls past ~8).
  const ADDRESS_SUGGESTIONS = 40;

  function rankMatches(history, value, limit = 5) {
    const query = value.trim().toLocaleLowerCase();
    if (!query || /^[a-z]+:\/\//i.test(query)) return [];
    const tokens = query.split(/\s+/).filter(Boolean);
    const matches = [];
    const sites = new Map();
    const brands = { youtube: "YouTube", github: "GitHub", linkedin: "LinkedIn", tiktok: "TikTok" };
    history.forEach((entry, index) => {
      try {
        const parsed = new URL(entry.url);
        if (!/^https?:$/.test(parsed.protocol)) return;
        const host = parsed.hostname.replace(/^www\./, "").toLocaleLowerCase();
        const stem = host.split(".")[0];
        const title = entry.title.toLocaleLowerCase();
        const url = entry.url.toLocaleLowerCase();
        if (!tokens.every((token) => `${host} ${title} ${url}`.includes(token))) return;
        let score = 0;
        if (stem === query || host === query) score += 1100;
        else if (stem.startsWith(query) || host.startsWith(query)) score += 900;
        else if (host.includes(query)) score += 700;
        if (title.startsWith(query)) score += 620;
        else if (title.includes(query)) score += 470;
        if (url.includes(query)) score += 260;
        score += Math.min(180, entry.typedCount * 24);
        score += Math.min(140, Math.log2(entry.visitCount + 1) * 18);
        score += Math.max(0, 90 - index);
        if (tokens.length === 1 && stem.startsWith(query)) {
          const root = `${parsed.protocol}//${parsed.host}/`;
          const siteScore = score + 320;
          if (!sites.has(root) || sites.get(root).score < siteScore) {
            sites.set(root, { url: root, title: brands[stem] || stem.charAt(0).toUpperCase() + stem.slice(1), score: siteScore, label: suggestionLabel(root) });
          }
          if (parsed.pathname !== "/") score -= Math.min(360, 140 + parsed.pathname.length * 8);
          if (/\/(?:sign-?in|login|logout|auth|account)(?:\/|$)/i.test(parsed.pathname)) score -= 520;
        }
        matches.push({ ...entry, score, label: suggestionLabel(entry.url) });
      } catch {}
    });
    matches.push(...sites.values());
    const unique = new Map();
    for (const match of matches) {
      let key = match.url;
      try { const parsed = new URL(match.url); parsed.hostname = parsed.hostname.replace(/^www\./, ""); key = parsed.href; } catch {}
      if (!unique.has(key) || unique.get(key).score < match.score) unique.set(key, match);
    }
    return [...unique.values()].sort((a, b) => b.score - a.score).slice(0, limit);
  }

  function buildEditor(tab, pill) {
    const sheet = h("div", { class: "address-sheet", hidden: true });
    const form = h("form", { class: "slot-inline", autocomplete: "off" });
    const current = displayUrl(tabUrl(tab));
    const input = h("input", { type: "text", spellcheck: "false", placeholder: localize("Search or enter address"),
      "aria-label": `Search or enter address for slot ${slotIndex(tab) + 1}`, "aria-controls": "still-address-list", "aria-autocomplete": "list" });
    input.value = current;
    const list = h("div", { class: "address-list", id: "still-address-list", role: "listbox" });
    sheet.append(list);
    // The card's top row is the field too: a press there keeps typing.
    sheet.addEventListener("mousedown", (event) => {
      if (list.contains(event.target)) return;
      event.preventDefault();
      input.focus();
    });
    let suggestions = [];
    let suggestionsFor = "";
    let selected = -1;
    const showList = (visible) => {
      const opening = visible && sheet.hidden;
      sheet.hidden = !visible;
      pill.classList.toggle("open", visible);
      if (!visible) {
        form.querySelector(".history-icon")?.remove();
        return;
      }
      sheet.stillSlotClip = placeSheet(sheet, pill);
      // The box stays as tall as the first five hits and the search row;
      // the rest of your history scrolls up inside it.
      const anchor = list.querySelector(".address-row:not(.page)");
      const fit = anchor ? anchor.offsetTop - list.offsetTop + anchor.offsetHeight + 6 : Infinity;
      const room = Math.floor(sheet.classList.contains("up") ? pill.getBoundingClientRect().top - 24
        : window.innerHeight - list.getBoundingClientRect().top - 24);
      list.style.maxHeight = Number.isFinite(fit) ? `${Math.max(120, Math.min(fit, room))}px` : "";
      // Grows out of the slot: the slot's shape opens into the card.
      if (opening && animationsAllowed()) {
        sheet.animate([{ clipPath: sheet.stillSlotClip() }, { clipPath: "inset(0 round 0px)" }], { duration: 190, easing: EASE });
      }
    };

    const rows = () => [...list.querySelectorAll(".address-row")];
    const paintSelection = () => {
      rows().forEach((node, index) => {
        node.classList.toggle("selected", index === selected);
        node.setAttribute("aria-selected", String(index === selected));
      });
      if (selected === 0) list.scrollTop = 0;
      else rows()[selected]?.scrollIntoView({ block: "nearest" });
      const active = selected >= 0 ? suggestions[selected] : null;
      const preview = active && active.kind !== "search" && /^https?:/i.test(active.url) ? active.url : "";
      const previous = form.querySelector(".history-icon");
      if (previous?.dataset.url !== preview) {
        previous?.remove();
        if (preview) {
          const glyph = siteIcon(preview);
          glyph.dataset.url = preview;
          form.prepend(glyph);
        }
      }
      if (active?.url && active.kind !== "search") speculativeConnectUrl(active.url, tab);
    };

    const commit = (chosenUrl = "") => {
      const value = input.value;
      // Only trust suggestions made for exactly what is typed now.
      const fresh = suggestionsFor === value.trim();
      const pick = fresh && selected >= 0 ? suggestions[selected] : null;
      const url = chosenUrl || pick?.url || normalizeInput(value);
      finishEdit();
      if (url && url !== tabUrl(tab)) navigateWithSlide(tab, url);
      else gBrowser.selectedBrowser.focus();
      scheduleChromeHide();
    };

    const renderSuggestions = async () => {
      const query = input.value.trim();
      const token = ++state.suggestionToken;
      if (!query || query === current) {
        showList(false);
        list.replaceChildren();
        suggestions = [];
        suggestionsFor = query;
        selected = -1;
        return;
      }
      let ranked = [];
      try { ranked = rankMatches(await historyCandidates(query), query, ADDRESS_SUGGESTIONS); } catch {}
      if (token !== state.suggestionToken || state.editingTab !== tab) return;
      const lower = query.toLocaleLowerCase();
      const learn = (lower === "learn" || lower === "still learn") && managerUrl();
      const direct = !learn && asAddress(query);
      const utility = utilityUrl(query);
      const searchItem = utility
        ? { kind: "action", url: utility, title: lower === "editor" ? "Open blank editor" : lower === "timer" ? "Open timer" : "Open stopwatch", label: "In this tab" }
        : learn
        ? { kind: "action", url: managerUrl(), title: "Open Still Learn", label: "Your selected YouTube channels only" }
        : direct
          ? { kind: "action", url: direct, title: `Go to ${query}`, label: direct }
          : { kind: "search", url: normalizeInput(query), title: query, label: localize("Search") };
      // The first five hits and the search row stay where they always were;
      // more of your history follows below, scrolled to.
      const destination = direct && URL.parse(direct)?.href;
      const pages = ranked.filter(item => !destination || URL.parse(item.url)?.href !== destination)
        .map((item) => ({ kind: "page", ...item }));
      const searchAt = utility ? 0 : Math.min(5, pages.length);
      suggestions = [...pages.slice(0, searchAt), searchItem, ...pages.slice(searchAt)];
      suggestionsFor = query;
      // A strong history hit (typed the start of a site you use) goes first.
      selected = !direct && ranked[0]?.score >= 900 ? 0 : searchAt;
      const nodes = suggestions.map((item, index) => {
        const glyph = item.kind === "page" || (item.kind === "action" && /^https?:/i.test(item.url)) ? siteIcon(item.url)
          : h("span", { class: "address-icon glyph", "aria-hidden": "true" },
            icon(item.kind === "search" ? "search" : "arrow-right"));
        const row = h("button", { type: "button", role: "option", class: `address-row ${item.kind}` },
          glyph, h("span", { class: "address-title", text: item.title || item.label }), h("small", { text: item.label }));
        row.addEventListener("mousedown", (event) => event.preventDefault());
        row.addEventListener("mouseenter", () => { selected = index; paintSelection(); });
        row.addEventListener("click", () => commit(item.url));
        return row;
      });
      if (nodes.length > searchAt + 1) nodes.splice(searchAt + 1, 0, h("div", { class: "address-more", role: "presentation", text: "More from history" }));
      list.replaceChildren(...nodes);
      list.scrollTop = 0;
      showList(true);
      paintSelection();
    };

    form.append(input);
    sheet.addEventListener("mousedown", (event) => event.preventDefault());
    form.addEventListener("click", (event) => event.stopPropagation());
    form.addEventListener("dblclick", (event) => event.stopPropagation());
    form.addEventListener("submit", (event) => { event.preventDefault(); commit(); });
    input.addEventListener("input", renderSuggestions);
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        commit();
      } else if (event.key === "ArrowDown" && suggestions.length) {
        event.preventDefault();
        selected = (selected + 1) % suggestions.length;
        paintSelection();
      } else if (event.key === "ArrowUp" && suggestions.length) {
        event.preventDefault();
        selected = (selected - 1 + suggestions.length) % suggestions.length;
        paintSelection();
      } else if ((event.key === "PageDown" || event.key === "PageUp") && suggestions.length) {
        event.preventDefault();
        const step = event.key === "PageDown" ? 7 : -7;
        selected = Math.max(0, Math.min(suggestions.length - 1, Math.max(0, selected) + step));
        paintSelection();
      } else if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        finishEdit({ hide: true });
        gBrowser.selectedBrowser.focus();
      }
    });
    input.addEventListener("blur", () => {
      setTimeout(() => {
        if (state.editingTab === tab && !form.contains(document.activeElement)) finishEdit({ hide: true });
      }, 120);
    });
    return { field: form, sheet };
  }

  // ------------------------------------------------------- slot lifecycle

  function activate(tab, direction = null) {
    if (!tab || tab.closing) return;
    cancelEdgeEffects();
    // If AsyncTabSwitcher was left pointing at a closed/missing browser,
    // clear it so Firefox's updateCurrentBrowser cannot throw mid-switch.
    const switcher = gBrowser._switcher;
    if (switcher && (!switcher.requestedTab?.linkedBrowser || switcher.requestedTab?.closing)) {
      try { switcher.destroy(); } catch {}
      try { gBrowser._switcher = null; } catch {}
    }
    if (tab === gBrowser.selectedTab) {
      if (tab === gBrowser.tabContainer.selectedItem) {
        showSlotPanel(tab);
        wakeStuckSlot(tab);
      } else {
        gBrowser.updateCurrentBrowser(true);
      }
      return;
    }
    state.nextDirection = direction;
    if (tab.selected) {
      // tabContainer already marks this tab selected, so setting
      // gBrowser.selectedTab would be a no-op in MozTabs.selectedItem.
      gBrowser.updateCurrentBrowser(true);
      showSlotPanel(tab);
    } else {
      gBrowser.selectedTab = tab;
    }
  }

  function openNewSlot({ edit = false, direction = null, url = "" } = {}) {
    const tabs = slotTabs();
    if (tabs.length >= slotCapacity()) {
      const home = tabs.find(isHomeTab);
      if (home) {
        activate(home, direction);
        if (url) navigateWithSlide(home, url);
        else if (edit) focusStartPage(home);
        return home;
      }
      showChrome();
      showToast(tabs.length < SLOT_COUNT
        ? "All five slots are in use across your Still windows. Close one before opening another page."
        : "All five slots are in use. Close one before opening another page.");
      return null;
    }
    let created;
    state.bypassLimit = true;
    try {
      created = gBrowser.addTrustedTab(url || BROWSER_NEW_TAB_URL);
    } finally {
      state.bypassLimit = false;
    }
    state.nextDirection = direction ?? 1;
    gBrowser.selectedTab = created;
    if (edit && !url) focusStartPage(created);
    return created;
  }

  function closeSlot(tab) {
    if (!tab) return;
    if (state.editingTab === tab) finishEdit();
    gBrowser.removeTab(tab, { animate: false, closeWindowWithLastTab: false });
  }

  // Layout box of a slot inside the bar (ignores entrance transforms).
  function pillBox(tab) {
    const pill = pills.get(tab);
    if (!pill?.isConnected) return null;
    return { x: pill.offsetLeft + slotRow.offsetLeft, y: pill.offsetTop + slotRow.offsetTop, width: pill.offsetWidth, height: pill.offsetHeight };
  }

  // Each slot's place in the row, which the soul's drawing reads (below).
  // Read all offsets first, then write only changed values (zero reflow churn).
  function placeShimmerAnchors() {
    const measures = [];
    for (const pill of slotRow.children) {
      const pillX = pill.offsetLeft;
      const title = pill.querySelector(".slot-title");
      measures.push({ pill, pillX: `${pillX}px`, title, titleX: title ? `${pillX + title.offsetLeft}px` : "" });
    }
    for (const { pill, pillX, title, titleX } of measures) {
      if (pill.style.getPropertyValue("--pill-x") !== pillX) pill.style.setProperty("--pill-x", pillX);
      if (title && title.style.getPropertyValue("--title-x") !== titleX) title.style.setProperty("--title-x", titleX);
    }
  }

  // Centre of the band at strip position x (slot units, in row pixels).
  function shimmerCenterAt(x, centers) {
    const last = centers.length - 1;
    const clamped = Math.max(0, Math.min(last, x));
    const from = Math.floor(clamped);
    const to = Math.min(last, from + 1);
    return centers[from] + (centers[to] - centers[from]) * (clamped - from);
  }

  // ------------------------------------------------------------ the soul
  // The current slot is lit: a brighter fill, a brighter outline (dark
  // themes), its title at full strength and its close button showing. That
  // light, the soul, has a position in slot units (--soul-p on the row).
  // Each slot is lit by how close the soul is to it, as a whole (never cut
  // in half), with a soft S-curve. Switching moves the soul on the page
  // strip's own spring, so the light hands over from slot to slot in step
  // with the sliding pages; a jump across several slots briefly lights the
  // ones in between, and a fast Ctrl+wheel spin carries it with momentum.
  // At rest it is simply the current slot: nothing has to fade out.

  const soul = { index: -1, animation: null };
  const aura = soul;           // older code reads aura.index for the selected slot
  const auraReduced = window.matchMedia("(prefers-reduced-motion: reduce)");

  function surfaceOf(pill) {
    return pill.stillSurface || pill;
  }

  function soulStop() {
    soul.animation?.cancel();
    soul.animation = null;
  }

  // Rest the soul on slot `index` at once.
  function auraMove(index) {
    if (index < 0) return;
    soulStop();
    soul.index = index;
    slotRow.style.setProperty("--soul-p", String(index));
  }

  // Follow the strip's spring samples (slot units over `duration` s). The
  // samples start where the strip is now, so a retarget never jumps.
  // Samples are places in the bar, the same units as the page strip.
  function soulGlide(samples, duration) {
    const target = Math.round(samples[samples.length - 1]);
    if (!animationsAllowed() || duration <= 0) { auraMove(target); return; }
    soulStop();
    soul.index = target;
    const last = samples.length - 1;
    const frames = samples.map((value, k) => ({ "--soul-p": value.toFixed(4), offset: k / last }));
    const animation = slotRow.animate(frames, { duration: duration * 1000, easing: "linear", fill: "forwards" });
    soul.animation = animation;
    animation.onfinish = () => {
      if (soul.animation !== animation) return;
      slotRow.style.setProperty("--soul-p", samples[last].toFixed(4));
      soulStop();
    };
  }

  function glideShimmer(samples, duration) {
    soulGlide(samples, duration);
  }

  // Keep the soul on the selected slot when nothing is moving it.
  function auraSync() {
    const index = cellIndex(gBrowser.selectedTab);
    if (index < 0 || soul.animation) return;
    if (index !== soul.index) auraMove(index);
  }

  function auraSettle() {
    if (soul.index >= 0) auraMove(soul.index);
  }

  // A dragged slot keeps its light: the soul follows the selected slot's
  // place in the row as soon as the order changes.
  function auraFollowMotion() {
    const index = cellIndex(gBrowser.selectedTab);
    if (index >= 0 && index !== soul.index && !soul.animation) auraMove(index);
  }

  // A real change of the row's width re-places the slots' anchors.
  let auraRowWidth = 0;
  new ResizeObserver(() => {
    const width = slotRow.offsetWidth;
    if (!width || width === auraRowWidth) return;
    auraRowWidth = width;
    placeShimmerAnchors();
  }).observe(slotRow);
  auraReduced.addEventListener("change", auraSettle);

  // Ctrl+scroll shows the slots from the top while switching, with the
  // light flowing to each new slot, then slides them away again.
  function peekChrome() {
    clearTimeout(state.peekTimer);
    const pill = pills.get(gBrowser.selectedTab);
    const box = pill?.getBoundingClientRect();
    if (!chrome.classList.contains("open")) showChrome(box ? (box.left + box.width / 2) / window.innerWidth : 0.5);
    chrome.classList.add("peek");
    state.peekTimer = setTimeout(() => {
      chrome.classList.remove("peek");
      if (!chromeBusy() && !revealOpen) chrome.classList.remove("open");
    }, 1100);
  }

  // Steps through the places in the bar: a double slot is one step, so the
  // wheel never stops on the other half of a split that is already showing.
  function cycleSlot(direction) {
    const tabs = slotTabs();
    const units = slotUnits();
    if (!units.length) return;
    hideUtilityPanel();
    clearTimeout(state.hideTimer);
    peekChrome();
    const current = Math.max(0, units.findIndex((unit) => unit.tabs.includes(gBrowser.selectedTab)));
    if (direction > 0 && current === units.length - 1) {
      if (tabs.length < slotCapacity() && !holdsDetached()) armNewSlotEdge();
      else bumpWall("right");
      return;
    }
    if (direction < 0 && current === 0) {
      bumpWall("left");
      return;
    }
    cancelEdgeEffects();
    activate(unitTab(units[current + direction]), direction);
  }

  // The page a place in the bar opens: for a double slot, the part you
  // were last in.
  function unitTab(unit) {
    if (!unit.splitview) return unit.tabs[0];
    const lead = pills.get(unit.tabs[0])?.stillTab;
    return unit.tabs.includes(lead) ? lead : unit.tabs[0];
  }

  // ------------------------------------------------------- slot strip
  // All slots sit side by side on one strip, and a spring moves the strip.
  // Every input retargets the spring from its current position *and speed*,
  // so a fast Ctrl+wheel spin glides through slots with momentum instead of
  // restarting a fixed animation per notch. The edges use the same spring:
  // a notch there gives the strip a push and it rubber-bands back.
  //
  // The spring is sampled ahead of time into keyframes and handed to
  // Firefox's compositor, so it runs at the display's refresh rate (144 Hz
  // and up) and is not slowed by work on the browser's main thread. Firefox
  // keeps up to five tabs painted (browser.tabs.remote.tabCacheSize), so the
  // pages on the strip are live, not screenshots.

  // Critically damped: the strip keeps its momentum but lands crisp and
  // exact on the slot, never past it, so nothing beyond the last page shows.
  const STRIP_SPRING = { omega: 22 };      // ~0.21 s to 95%, no overshoot
  // Edges stretch the page instead of sliding it (no gap behind the page).
  const STRETCH_SPRING = { omega: 17 };
  const STRETCH = { kick: 0.9, max: 0.075, hold: 0.018 };

  // Critically damped spring toward `target` from position x0 with speed v0.
  function springAt(seg, t, omega = STRIP_SPRING.omega) {
    const a0 = seg.x0 - seg.target;
    const b0 = seg.v0 + omega * a0;
    const decay = Math.exp(-omega * t);
    return {
      x: seg.target + (a0 + b0 * t) * decay,
      v: (b0 - omega * (a0 + b0 * t)) * decay
    };
  }

  function springDuration(seg, omega = STRIP_SPRING.omega) {
    // Until the motion is within ~0.3 px of rest on a wide window.
    for (let t = 0.05; t < 1.2; t += 0.01) {
      const { x, v } = springAt(seg, t, omega);
      if (Math.abs(x - seg.target) < 0.00015 && Math.abs(v) < 0.01) return Math.max(0.12, t);
    }
    return 1.2;
  }

  // The same spring as a CSS easing curve (0 to 1), for motion that is not
  // on the strip, such as back/forward, so everything moves with one feel.
  let springEasingCache = "";
  function springEasing() {
    if (springEasingCache) return springEasingCache;
    const seg = { x0: 0, v0: 0, target: 1 };
    const duration = springDuration(seg);
    const points = [];
    for (let k = 0; k <= 40; k++) points.push(springAt(seg, (k / 40) * duration).x.toFixed(4));
    points[40] = "1";
    springEasingCache = { easing: `linear(${points.join(", ")})`, duration: Math.round(duration * 1000) };
    return springEasingCache;
  }

  function stripWidth() {
    return gBrowser.tabpanels.getBoundingClientRect().width || window.innerWidth;
  }

  function stripNow() {
    const strip = state.strip;
    if (!strip) return null;
    // The running animation's own time is exactly what is on screen; the
    // wall clock can be a frame ahead of the last painted frame.
    const animationTime = strip.animations?.[0]?.currentTime;
    const t = Math.max(0, (Number.isFinite(animationTime) ? animationTime : performance.now() - strip.start) / 1000);
    return t >= strip.duration ? { x: strip.target, v: 0 } : springAt(strip, t);
  }

  function finishSlide() {
    const strip = state.strip;
    if (!strip) return;
    state.strip = null;
    state.slide = null;
    clearTimeout(strip.timer);
    for (const panel of strip.panels) {
      panel.getAnimations().forEach((animation) => animation.cancel());
      panel.classList.remove("still-slide-out", "still-slide-in");
    }
    document.documentElement.removeAttribute("still-moving");
    if (strip.splits?.length) syncTiles();
  }

  // A split rides the strip as one page: while it slides its panels keep
  // their tiles (and its proportions), even once it is no longer selected.
  function applyStripTiles(splits = state.strip?.splits || []) {
    const panels = gBrowser.tabpanels;
    panels.toggleAttribute("still-strip-tiles", splits.length > 0);
    if (!splits.length) return;
    hideSeams();
    const selectedSplit = gBrowser.selectedTab.splitview;
    for (const splitview of splits) {
      const plan = tilesOf(splitview);
      const { rects, cols } = layoutOf(plan);
      for (const [tab, tile] of plan) {
        const panel = panelOf(tab);
        if (panel) setPanelTile(panel, tile, rects.get(tab));
      }
      if (splitview !== selectedSplit && !tileSize.plan) setGridTemplate(readTileSize([...plan.keys()], cols));
    }
  }

  // Moves the strip so that slot `target` (a slot index, fractions allowed)
  // is in view, starting from where it is now and how fast it is moving.
  function moveStrip(target, { from = null, kick = 0 } = {}) {
    if (!animationsAllowed() || document.documentElement.hasAttribute("inDOMFullscreen")) {
      finishSlide();
      return;
    }
    const now = stripNow();
    // At rest the strip sits on the selected slot.
    const x0 = now ? now.x : (from ?? selectedSlotIndex());
    let v0 = now ? now.v : 0;
    // From rest, start already moving so the slide answers the input at
    // once. Kept below omega x distance, the point where a critically damped
    // spring would overshoot, so it still lands exactly on the slot.
    if (!now && !kick && target !== x0) {
      const distance = target - x0;
      v0 = Math.sign(distance) * Math.min(7, STRIP_SPRING.omega * Math.abs(distance) * 0.45);
    }
    if (kick) {
      v0 = Math.sign(kick) === Math.sign(v0) || !v0 ? v0 + kick : kick;
    }
    if (Math.abs(x0 - target) < 0.0005 && Math.abs(v0) < 0.01) { finishSlide(); return; }

    const seg = { x0, v0, target, start: performance.now() };
    seg.duration = springDuration(seg);
    // Range the strip covers during this motion, to know which slots show.
    let low = Math.min(x0, target);
    let high = Math.max(x0, target);
    const steps = Math.max(24, Math.round(seg.duration * 90));
    const samples = [];
    for (let k = 0; k <= steps; k++) {
      const t = (k / steps) * seg.duration;
      const x = k === steps ? target : springAt(seg, t).x;
      samples.push(x);
      low = Math.min(low, x);
      high = Math.max(high, x);
    }

    // The strip counts places in the bar: a split's pages share one.
    const units = slotUnits();
    const width = stripWidth();
    const visible = [];
    const splits = [];
    // Only slots that actually pass through the window are animated.
    units.forEach((unit, index) => {
      if (!samples.some((x) => Math.abs(index - x) < 0.999)) return;
      if (unit.splitview) splits.push(unit.splitview);
      for (const tab of unit.tabs) {
        const panel = panelOf(tab);
        if (panel) visible.push({ panel, index });
      }
    });

    const previous = state.strip;
    if (previous) {
      clearTimeout(previous.timer);
      for (const panel of previous.panels) {
        if (!visible.some((item) => item.panel === panel)) panel.classList.remove("still-slide-out", "still-slide-in");
      }
    }

    // Created in the same task, these animations start on the same frame, so
    // the panels move as one strip (no shared start time is forced: the
    // timeline clock can be stale while the window is in the background).
    state.strip = { splits };
    applyStripTiles();
    const animations = [];
    for (const { panel, index } of visible) {
      panel.getAnimations().forEach((animation) => animation.cancel());
      panel.classList.add(panel.classList.contains("deck-selected") ? "still-slide-in" : "still-slide-out");
      const frames = samples.map((x, k) => ({
        transform: `translate3d(${((index - x) * width).toFixed(2)}px, 0, 0)`,
        offset: k / steps
      }));
      animations.push(panel.animate(frames, { duration: seg.duration * 1000, easing: "linear", fill: "both" }));
    }

    state.strip = { ...seg, panels: visible.map((item) => item.panel), animations, splits };
    glideShimmer(samples, seg.duration);
    // Keep the spring's clock on the frame the motion really started, so a
    // retarget reads the exact position and speed on screen.
    const live = state.strip;
    animations[0]?.ready.then(() => {
      if (state.strip === live) live.start = performance.now() - (animations[0].currentTime || 0);
    }, () => {});
    state.slide = state.strip;
    document.documentElement.setAttribute("still-moving", "");
    const strip = state.strip;
    strip.timer = setTimeout(() => {
      if (state.strip !== strip) return;
      // Leave the strip resting (e.g. leaning toward "+") until told otherwise.
      if (Math.abs(target - Math.round(target)) > 0.001) return;
      finishSlide();
      warmNeighbors();
    }, seg.duration * 1000 + 30);
  }

  // Where the strip currently rests, in slot units: the selected slot.
  function selectedSlotIndex() {
    return Math.max(0, cellIndex(gBrowser.selectedTab));
  }

  // Ask Firefox to paint likely next slots ahead of time so they are ready.
  function warmTab(tab) {
    if (!tab || tab === gBrowser.selectedTab || tab.closing) return;
    try { gBrowser.warmupTab(tab); } catch {}
  }

  function warmNeighbors() {
    const tabs = slotTabs();
    const index = tabs.indexOf(gBrowser.selectedTab);
    warmTab(tabs[index - 1]);
    warmTab(tabs[index + 1]);
  }

  const tabpanels = gBrowser.tabpanels;
  const originalUpdateSelectedIndex = tabpanels.updateSelectedIndex;
  tabpanels.updateSelectedIndex = function stillUpdateSelectedIndex(value, oldPanel) {
    const previous = oldPanel === undefined ? this.querySelector(":scope > .deck-selected") : oldPanel;
    const result = originalUpdateSelectedIndex.call(this, value, oldPanel);
    try { onDeckSwitched(previous, this.querySelector(":scope > .deck-selected")); } catch (error) { console.error(error); }
    return result;
  };

  function onDeckSwitched(previousPanel, nextPanel) {
    const requested = state.nextDirection;
    state.nextDirection = null;
    if (!previousPanel || !nextPanel || previousPanel === nextPanel) return;
    finishVertical(true);
    const previousTab = tabOfPanel(previousPanel);
    const nextTab = tabOfPanel(nextPanel);
    // A split slides on the strip as one page, its tiles together. Moving
    // between the pages of one split is no slide at all: both are showing.
    const sameSplit = Boolean(previousTab?.splitview) && previousTab.splitview === nextTab?.splitview;
    if (!previousTab || !nextTab || previousTab.closing || !previousPanel.isConnected || requested === 0 || sameSplit) {
      finishSlide();
      return;
    }
    cancelEdgeEffects({ keepStrip: true });
    clearStretch();
    // A gesture may already have launched exactly this spring. Restarting
    // it on deck selection costs a frame and can discard release velocity.
    const target = cellIndex(nextTab);
    if (state.strip?.target !== target) moveStrip(target, { from: cellIndex(previousTab) });
    // The new slot may have been sliding as a non-selected panel; it is now
    // the selected one, so it no longer needs the visibility override.
    nextPanel.classList.replace("still-slide-out", "still-slide-in");
  }

  // ------------------------------------------------------ edge feedback
  // At the first or last slot the page stretches toward the edge you push
  // against and springs back (like Android's stretch overscroll). It uses the
  // separate `scale` property, so it combines with a strip glide that is
  // still settling, and it never scales below 1, so no gap ever shows.

  function stretchNow() {
    const stretch = state.stretch;
    if (!stretch) return { x: 0, v: 0 };
    const time = stretch.animation?.currentTime;
    const t = Math.max(0, (Number.isFinite(time) ? time : performance.now() - stretch.start) / 1000);
    if (stretch.hold) return { x: stretch.target, v: 0 };
    return t >= stretch.duration ? { x: stretch.target, v: 0 } : springAt(stretch, t, STRETCH_SPRING.omega);
  }

  function clearStretch() {
    const stretch = state.stretch;
    if (!stretch) return;
    state.stretch = null;
    stretch.animation?.cancel();
    stretch.panel?.style.removeProperty("transform-origin");
  }

  // side: which edge is pushed. target: resting stretch (0, or a small hold).
  function stretchPanel(side, { kick = 0, target = 0 } = {}) {
    if (!animationsAllowed()) return;
    const panel = panelOf(gBrowser.selectedTab);
    if (!panel) return;
    const previous = state.stretch?.panel === panel && state.stretch.side === side ? stretchNow() : { x: 0, v: 0 };
    clearStretch();
    const seg = { x0: previous.x, v0: previous.v + kick, target };
    // Cap how far repeated notches can stretch.
    if (seg.v0 > 0) {
      const peak = seg.x0 + seg.v0 / (STRETCH_SPRING.omega * Math.E);
      if (peak > STRETCH.max) seg.v0 *= (STRETCH.max - seg.x0) / Math.max(0.0001, peak - seg.x0);
    }
    seg.duration = springDuration(seg, STRETCH_SPRING.omega);
    const steps = Math.max(24, Math.round(seg.duration * 90));
    const frames = [];
    for (let k = 0; k <= steps; k++) {
      const x = k === steps ? target : springAt(seg, (k / steps) * seg.duration, STRETCH_SPRING.omega).x;
      frames.push({ scale: `${(1 + Math.max(0, x)).toFixed(4)} 1`, offset: k / steps });
    }
    // Pushing past the right edge pulls the page toward the left, and back.
    panel.style.transformOrigin = side === "right" ? "100% 50%" : "0% 50%";
    const animation = panel.animate(frames, { duration: seg.duration * 1000, easing: "linear", fill: target ? "forwards" : "none" });
    state.stretch = { ...seg, side, panel, animation, start: performance.now(), hold: false };
    const stretch = state.stretch;
    animation.finished.then(() => {
      if (state.stretch !== stretch) return;
      if (target) stretch.hold = true;
      else clearStretch();
    }, () => {});
  }

  function cancelEdgeEffects({ keepStrip = false } = {}) {
    clearTimeout(state.edgeTimer);
    clearTimeout(state.wallTimer);
    const wasLeaning = state.edgeArmedAt;
    state.edgeArmedAt = 0;
    document.documentElement.removeAttribute("still-edge");
    newSlotEdge.tabIndex = -1;
    if (wasLeaning) {
      if (keepStrip) clearStretch();
      else stretchPanel("right");
    }
  }

  // Notches in quick succession stretch a little further each time.
  function bumpWall(side) {
    clearTimeout(state.wallTimer);
    clearTimeout(state.edgeTimer);
    state.edgeArmedAt = 0;
    document.documentElement.removeAttribute("still-edge");
    stretchPanel(side, { kick: STRETCH.kick });
  }

  // Past the last slot with room for another: the page holds a gentle stretch
  // while a "+" is offered; one more notch opens the new slot, which slides in.
  function armNewSlotEdge() {
    const now = performance.now();
    if (state.edgeArmedAt) {
      if (now - state.edgeArmedAt >= 120) confirmNewSlotEdge();
      return;
    }
    clearTimeout(state.wallTimer);
    state.edgeArmedAt = now;
    newSlotEdge.tabIndex = 0;
    document.documentElement.setAttribute("still-edge", "new-slot");
    stretchPanel("right", { kick: STRETCH.kick * 0.7, target: STRETCH.hold });
    state.edgeTimer = setTimeout(() => cancelEdgeEffects(), NEW_SLOT_CONFIRM_MS);
  }

  function confirmNewSlotEdge() {
    cancelEdgeEffects({ keepStrip: true });
    openNewSlot({ direction: 1 });
  }

  newSlotEdge.addEventListener("click", confirmNewSlotEdge);

  // -------------------------------------------- vertical history slide
  // Back/forward and typed navigations: the old page (a snapshot) leaves
  // vertically and the live new page arrives once it has content.

  function finishVertical(immediate = false) {
    const vertical = state.vertical;
    if (!vertical) return;
    state.vertical = null;
    clearTimeout(vertical.timer);
    vertical.animations?.forEach((animation) => animation.cancel());
    if (immediate || !vertical.animations) {
      navStage.hidden = true;
      navStage.replaceChildren();
    }
  }

  async function captureBrowser(browser) {
    const rect = browser.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return null;
    // Only seen while it moves away, so a lighter capture is enough; it keeps
    // heavy pages (video) fast enough to capture in time.
    const scale = 0.5;
    const bitmap = await browser.drawSnapshot(0, 0, rect.width, rect.height, scale, "rgb(0,0,0)");
    if (!bitmap) return null;
    const canvas = h("canvas", { class: "still-nav-shot" });
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext("2d").drawImage(bitmap, 0, 0);
    bitmap.close?.();
    return { canvas, rect };
  }

  async function prepareVertical(tab, direction) {
    if (!animationsAllowed() || tab !== gBrowser.selectedTab || state.slide) return false;
    finishVertical(true);
    const browser = tab.linkedBrowser;
    const navigationId = (state.verticalCounter = (state.verticalCounter || 0) + 1);
    const locationBefore = tabUrl(tab);
    let shot = null;
    try {
      shot = await Promise.race([
        captureBrowser(browser),
        new Promise((resolve) => setTimeout(() => resolve(null), 55))
      ]);
    } catch {}
    if (!shot || state.verticalCounter !== navigationId || tab !== gBrowser.selectedTab) return false;
    const { canvas, rect } = shot;
    Object.assign(navStage.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
    navStage.replaceChildren(canvas);
    navStage.hidden = false;
    const timer = setTimeout(() => {
      // No new page arrived (download, blocked load): just remove the cover.
      if (tabUrl(tab) === locationBefore) finishVertical(true);
      else runVertical(browser);
    }, 1600);
    state.vertical = { tab, browser, direction, canvas, locationBefore, timer };
    return true;
  }

  function runVertical(browser) {
    const vertical = state.vertical;
    if (!vertical || vertical.browser !== browser || vertical.animations) return;
    clearTimeout(vertical.timer);
    if (vertical.tab !== gBrowser.selectedTab) { finishVertical(true); return; }
    const travel = vertical.direction === "back" ? -1 : 1;
    const spring = springEasing();
    const timing = { duration: spring.duration, easing: spring.easing, fill: "both" };
    const panel = panelOf(vertical.tab);
    vertical.animations = [
      vertical.canvas.animate([{ transform: "translate3d(0, 0, 0)" }, { transform: `translate3d(0, ${travel * 100}%, 0)` }], timing),
      panel.animate([{ transform: `translate3d(0, ${-travel * 100}%, 0)` }, { transform: "translate3d(0, 0, 0)" }], timing)
    ];
    Promise.all(vertical.animations.map((animation) => animation.finished)).then(() => {
      if (state.vertical === vertical) finishVertical(true);
    }, () => {});
  }

  async function navigateWithSlide(tab, url) {
    speculativeConnectUrl(url, tab);
    if (tab === gBrowser.selectedTab && !isHomeUrl(url)) await prepareVertical(tab, "forward");
    loadInTab(tab, url);
    gBrowser.selectedBrowser.focus();
  }

  // The site a history entry belongs to (example.com for www.example.com).
  function siteOf(uri) {
    if (!uri) return "";
    try { return Services.eTLD.getBaseDomain(uri); } catch {}
    try { return uri.host || uri.scheme; } catch {}
    return uri.spec || "";
  }

  // Back/forward to another site slides vertically. Within one site (often
  // the same page, as on YouTube) it is instant: there is no new page load
  // to slide to.
  function historyChangesSite(browser, name) {
    try {
      const history = browser.browsingContext?.sessionHistory;
      const entry = history?.getEntryAtIndex(history.index + (name === "back" ? -1 : 1));
      return !entry || siteOf(entry.URI) !== siteOf(browser.currentURI);
    } catch {
      return true;
    }
  }

  for (const name of ["back", "forward"]) {
    const original = BrowserCommands[name].bind(BrowserCommands);
    BrowserCommands[name] = async function stillHistoryCommand(event) {
      const browser = gBrowser.selectedBrowser;
      const possible = name === "back" ? browser.canGoBack : browser.canGoForward;
      const where = event ? BrowserUtils.whereToOpenLink(event, false, true) : "current";
      if (possible && where === "current" && !state.historyPending && historyChangesSite(browser, name)) {
        try {
          const history = browser.browsingContext?.sessionHistory;
          const entry = history?.getEntryAtIndex(history.index + (name === "back" ? -1 : 1));
          if (entry?.URI?.spec) speculativeConnectUrl(entry.URI.spec, gBrowser.selectedTab);
        } catch {}
        state.historyPending = true;
        try { await prepareVertical(gBrowser.selectedTab, name); } finally { state.historyPending = false; }
      }
      return original(event);
    };
  }

  // ---------------------------------------------------------- tab dock

  // Like the row: the pages, then one open place while there is room.
  function dockCount() {
    const count = slotTabs().length;
    return Math.max(1, Math.min(SLOT_COUNT, count + (slotCapacity() > count ? 1 : 0)));
  }

  function buildDock() {
    const tabs = slotTabs();
    const active = Math.max(0, tabs.indexOf(gBrowser.selectedTab));
    dockIcons.replaceChildren();
    for (let index = 0, count = dockCount(); index < count; index++) {
      const tab = tabs[index];
      const item = h("button", { type: "button", class: `tab-dock-item${tab ? "" : " empty"}`,
        title: tab ? slotTitle(tab) : "Empty slot", "aria-label": tab ? `Slot ${index + 1}: ${slotTitle(tab)}` : `Open slot ${index + 1}` });
      const distance = Math.abs(index - active);
      item.style.setProperty("--tab-dock-delay", `${distance === 0 ? 0 : 28 + (distance - 1) * (28 + distance * 3)}ms`);
      item.style.setProperty("--tab-dock-scale-duration", `${128 + distance * 72}ms`);
      item.style.setProperty("--tab-dock-opacity-duration", `${58 + distance * 48}ms`);
      item.style.setProperty("--tab-dock-blur-duration", `${112 + distance * 66}ms`);
      const visual = h("span", { class: "tab-dock-visual" });
      visual.append(tab ? faviconFor(tab, "slot-favicon tab-dock-favicon") : h("span", { class: "tab-dock-empty-icon", text: "+" }));
      item.append(visual);
      item.addEventListener("click", () => {
        state.dock.direction = Math.sign(index - active);
        commitDock(index);
        hideDock();
      });
      dockIcons.append(item);
    }
    magnifyDock(state.dock.selected);
  }

  function magnifyDock(center, pointerX = null) {
    const items = [...dockIcons.children];
    // Read all positions before writing styles. Keyboard moves need no layout.
    const centers = pointerX === null ? null : items.map((item) => {
      const bounds = item.getBoundingClientRect();
      return bounds.left + bounds.width / 2;
    });
    let nearest = center;
    let nearestDistance = Infinity;
    items.forEach((item, index) => {
      const distance = centers ? Math.abs(pointerX - centers[index]) : Math.abs(index - center) * 82;
      if (distance < nearestDistance) { nearestDistance = distance; nearest = index; }
      const influence = Math.exp(-0.5 * Math.pow(distance / 58, 2.15));
      const visual = item.firstElementChild;
      visual.style.setProperty("--tab-dock-scale", String(1 + 0.68 * influence));
      visual.style.setProperty("--tab-dock-shadow-opacity", String(0.72 * influence));
      visual.style.setProperty("--tab-dock-shadow-y", `${3 + 8 * influence}px`);
      visual.style.setProperty("--tab-dock-shadow-blur", `${16 + 10 * influence}px`);
      item.style.zIndex = String(Math.round(influence * 1000));
    });
    if (pointerX !== null) {
      state.dock.selected = nearest;
      state.dock.hover = nearest;
      state.dock.direction = Math.sign(nearest - slotIndex(gBrowser.selectedTab));
    }
    items.forEach((item, index) => item.classList.toggle("selected", index === state.dock.selected));
  }

  function scheduleDockHide(delay) {
    clearTimeout(state.dock.timer);
    state.dock.timer = setTimeout(hideDock, delay);
  }

  function showDock() {
    slotTabs().forEach(warmTab);
    clearTimeout(state.dock.timer);
    if (state.dock.visible) { scheduleDockHide(4000); return; }
    state.dock.visible = true;
    state.dock.hover = -1;
    state.dock.direction = 0;
    state.dock.selected = Math.max(0, slotIndex(gBrowser.selectedTab));
    buildDock();
    dock.hidden = false;
    dock.classList.remove("closing");
    window.requestAnimationFrame(() => dock.classList.add("visible"));
    scheduleDockHide(4000);
  }

  let dockFrame = 0;
  let dockPointerX = 0;
  function cancelDockFrame() {
    if (dockFrame) window.cancelAnimationFrame(dockFrame);
    dockFrame = 0;
  }
  function hideDock(immediate = false) {
    cancelDockFrame();
    clearTimeout(state.dock.timer);
    if (!state.dock.visible && dock.hidden) return;
    state.dock.visible = false;
    state.dock.hover = -1;
    dock.classList.add("closing");
    dock.classList.remove("visible");
    if (immediate) { dock.classList.remove("closing"); dock.hidden = true; return; }
    setTimeout(() => { if (!state.dock.visible) dock.hidden = true; }, 120);
  }

  function dockSlideEnabled() {
    return Services.prefs.getBoolPref(PREF_DOCK_SLIDE, true);
  }

  function commitDock(index) {
    const tabs = slotTabs();
    const active = slotIndex(gBrowser.selectedTab);
    const slide = dockSlideEnabled();
    const direction = slide ? (state.dock.direction || Math.sign(index - active)) : 0;
    if (tabs[index]) {
      if (index !== active) activate(tabs[index], direction);
      return;
    }
    openNewSlot({ direction: slide ? (direction || 1) : 0 });
  }

  function releaseDock() {
    if (!state.dock.visible) return;
    if (dockFrame) magnifyDock(state.dock.selected, dockPointerX);
    commitDock(state.dock.hover >= 0 ? state.dock.hover : state.dock.selected);
    hideDock();
  }

  function moveDock(direction) {
    if (!direction) return;
    cancelDockFrame();
    if (!state.dock.visible) showDock();
    const step = Math.sign(direction);
    state.dock.hover = -1;
    state.dock.direction = step;
    const count = dockCount();
    state.dock.selected = (state.dock.selected + step + count) % count;
    magnifyDock(state.dock.selected);
    scheduleDockHide(4000);
  }

  dock.addEventListener("pointermove", (event) => {
    if (!state.dock.visible) return;
    clearTimeout(state.dock.timer);
    dockPointerX = event.clientX;
    if (!dockFrame) dockFrame = window.requestAnimationFrame(() => {
      dockFrame = 0;
      magnifyDock(state.dock.selected, dockPointerX);
    });
  });
  dock.addEventListener("pointerleave", () => scheduleDockHide(900));

  // ------------------------------------------------------- utility panel

  function currentBookmarkable() {
    return /^https?:/i.test(tabUrl(gBrowser.selectedTab));
  }

  let bookmarkStatus;
  function isBookmarked(url) {
    if (bookmarkStatus?.url === url) return bookmarkStatus.result;
    const result = /^https?:/i.test(url) ? PlacesUtils.bookmarks.fetch({ url }).then(Boolean) : Promise.resolve(false);
    bookmarkStatus = { url, result };
    result.catch(() => { if (bookmarkStatus?.result === result) bookmarkStatus = null; });
    return result;
  }

  const placeEvents = ["bookmark-added", "bookmark-removed", "bookmark-url-changed", "history-cleared", "page-removed"];
  function onPlacesChange(events) {
    if (events.some((event) => event.type === "history-cleared" || event.type === "page-removed")) storedIcons.clear();
    if (events.some((event) => event.type.startsWith("bookmark-"))) {
      bookmarkStatus = null;
      if (state.utilityMode === "bookmarks") renderUtilityButton();
    }
  }
  PlacesUtils.observers.addListener(placeEvents, onPlacesChange);
  window.addEventListener("unload", () => PlacesUtils.observers.removeListener(placeEvents, onPlacesChange));

  function renderUtilityButton({ animate = false, direction = 1 } = {}) {
    const meta = utilityMeta[state.utilityMode];
    const slide = dockSlideEnabled();
    const label = state.utilityMode === "tabdock" ? `${meta.label}: ${slide ? "on" : "off"}` : meta.label;
    utilityButton.title = `${label}\nScroll to change this button`;
    utilityButton.setAttribute("aria-label", `${label}. Scroll to change this button.`);
    utilityButton.classList.toggle("dock-slide-enabled", state.utilityMode === "tabdock" && slide);
    if (state.utilityMode === "bookmarks") {
      const url = tabUrl(gBrowser.selectedTab);
      const result = isBookmarked(url);
      result.then((marked) => {
        if (state.utilityMode === "bookmarks" && bookmarkStatus?.result === result && tabUrl(gBrowser.selectedTab) === url) {
          utilityButton.classList.toggle("bookmarked", marked);
        }
      }, () => {});
    } else {
      utilityButton.classList.remove("bookmarked");
    }
    const key = state.utilityMode;
    if (!animate && utilityStage.dataset.mode === key) return;
    utilityStage.dataset.mode = key;
    const incoming = h("span", { class: "utility-glyph" }, icon(meta.icon, meta.className || "", meta.parts));
    const outgoing = utilityStage.lastElementChild;
    if (!animate || !outgoing || !animationsAllowed()) {
      utilityStage.replaceChildren(incoming);
      return;
    }
    const token = ++state.utilityToken;
    utilityStage.append(incoming);
    const travel = direction > 0 ? -24 : 24;
    outgoing.animate([
      { transform: "translateY(0) scale(1)", filter: "blur(0)", opacity: 1 },
      { transform: `translateY(${travel}px) scale(.82)`, filter: "blur(5px)", opacity: 0 }
    ], { duration: 205, easing: "cubic-bezier(.4, 0, 1, 1)", fill: "forwards" });
    incoming.animate([
      { transform: `translateY(${-travel}px) scale(.82)`, filter: "blur(6px)", opacity: 0 },
      { transform: "translateY(0) scale(1)", filter: "blur(0)", opacity: 1 }
    ], { duration: 285, easing: EASE });
    setTimeout(() => { if (token === state.utilityToken) utilityStage.replaceChildren(incoming); }, 290);
  }

  function hideUtilityPanel() {
    if (utilityPanel.hidden) return;
    utilityPanel.hidden = true;
    utilityPanel.replaceChildren();
    utilityButton.classList.remove("panel-open");
    state.downloadView?.stop();
    state.downloadView = null;
  }

  function listItem(title, detail, { action = false, active = false, onClick } = {}) {
    const button = h("button", { type: "button", class: `utility-list-item${action ? " action" : ""}${active ? " active" : ""}` },
      h("span", { text: title }), detail ? h("small", { text: detail }) : null);
    if (onClick) button.addEventListener("click", onClick);
    return button;
  }

  function emptyNote(text) {
    return h("div", { class: "utility-panel-empty", text });
  }

  function openPanel(mode) {
    utilityPanel.dataset.mode = mode;
    delete utilityPanel.dataset.at;
    utilityPanel.replaceChildren(h("div", { class: "utility-panel-heading", text: utilityMeta[mode].label }));
    utilityPanel.hidden = false;
    utilityButton.classList.add("panel-open");
    showChrome();
  }

  function openUrlFromPanel(url) {
    hideUtilityPanel();
    navigateWithSlide(gBrowser.selectedTab, url);
    scheduleChromeHide();
  }

  async function renderBookmarks(initialQuery = "") {
    openPanel("bookmarks");
    const url = tabUrl(gBrowser.selectedTab);
    const heading = utilityPanel.firstChild;
    const view = pageList("bookmarks", initialQuery);
    const [marked, savedPages] = await Promise.all([isBookmarked(url), PlacesUtils.bookmarks.search({})]);
    if (!heading.isConnected) return;
    const action = listItem(marked ? localize("Remove bookmark") : localize("Bookmark this page"), "", {
      action: true, active: marked,
      onClick: async () => {
        if (action.disabled || url !== tabUrl(gBrowser.selectedTab)) return;
        action.disabled = true;
        try {
          if (marked) {
            const removal = lazy.PlacesTransactions.Remove({ guids: await bookmarkGuids(url) });
            await removal.transact();
            showToast(localize("Bookmark removed"), {
              label: localize("Undo"),
              run: async () => {
                // A later edit in another window must never be undone here.
                if (lazy.PlacesTransactions.topUndoEntry?.[0] !== removal) {
                  showToast("Another bookmark changed. Could not undo removal.");
                  return;
                }
                try {
                  await lazy.PlacesTransactions.undo();
                  refreshBookmarks();
                } catch { showToast("Could not restore the bookmark."); }
              }
            });
          } else {
            const saved = await PlacesUtils.bookmarks.insert({
              parentGuid: PlacesUtils.bookmarks.unfiledGuid, url, title: slotTitle(gBrowser.selectedTab)
            });
            showToast(localize("Bookmark saved"), {
              label: localize("Undo"), bookmark: url,
              run: async () => {
                try {
                  await PlacesUtils.bookmarks.remove(saved.guid);
                  refreshBookmarks();
                } catch { showToast("Could not undo the bookmark. Check Bookmarks."); }
              }
            });
          }
          refreshBookmarks();
        } catch {
          action.disabled = false;
          showToast(marked ? "Could not remove the bookmark." : "Could not save the bookmark.");
        }
      }
    });
    action.disabled = !currentBookmarkable();
    const pages = savedPages.filter((item) => item.url && item.url.protocol !== "place:")
      .sort((a, b) => b.dateAdded - a.dateAdded)
      .map(({ title, url }) => ({
        title, url: url.href, host: url.hostname.replace(/^www\./, ""),
        keywords: `${title} ${url.href}`.toLocaleLowerCase()
      }));
    const count = h("span", { class: "bookmark-count", "aria-live": "polite" });
    heading.append(count);
    view.list.before(action);
    view.connect((query) => {
      const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
      const hits = words.length ? pages.filter((page) => words.every((word) => page.keywords.includes(word))) : pages;
      count.textContent = words.length ? `${hits.length} of ${pages.length}` : String(pages.length);
      action.hidden = Boolean(words.length);
      const pattern = words.length ? new RegExp(words.map((word) => RegExp.escape(word)).join("|"), "giu") : null;
      view.show(hits, query, pattern);
    });
  }

  function refreshBookmarks() {
    renderUtilityButton();
    if (utilityPanel.dataset.mode === "bookmarks" && !utilityPanel.hidden) renderBookmarks(utilityPanel.querySelector(".history-search")?.value).catch(console.error);
  }

  async function bookmarkGuids(url) {
    const guids = [];
    await PlacesUtils.bookmarks.fetch({ url }, (bookmark) => guids.push(bookmark.guid));
    return guids;
  }

  // History, as on the phone: each page with its site's icon, its title and
  // a short address, newest first under its day. Typing searches all of it.
  // Runs of the same page (a sign-in hopping through redirects) show once.
  function readIconLook(img) {
    try {
      const canvas = document.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
      canvas.width = canvas.height = 16;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      context.drawImage(img, 0, 0, 16, 16);
      const data = context.getImageData(0, 0, 16, 16).data;
      let weight = 0, light = 0, chroma = 0;
      for (let i = 0; i < data.length; i += 4) {
        const alpha = data[i + 3] / 255;
        if (alpha < 0.2) continue;
        const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
        light += alpha * (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
        chroma += alpha * (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
        weight += alpha;
      }
      return weight ? { light: light / weight, mono: chroma / weight < 0.08 } : null;
    } catch {
      return null;
    }
  }
  // The site's icon, or its letter in a round tint. An icon made for a white
  // page that would sink into a dark one (or the other way round) takes the
  // text colour when it is one colour, or sits on a small plate.
  function historyIcon(url, host) {
    // The letter of the site's own name: W for en.wikipedia.org.
    let site = host;
    try { site = Services.eTLD.getBaseDomainFromHost(host) || host; } catch {}
    const box = h("span", { class: "history-icon", "aria-hidden": "true" },
      h("span", { class: "history-letter", text: (site.match(/[a-z0-9]/i)?.[0] || "\u00b7").toUpperCase() }));
    loadStoredIcon(url, box, (img, entry) => {
      if (!("look" in entry)) entry.look = readIconLook(img);
      const look = entry.look;
      const sinks = Boolean(look) && (systemDark.matches ? look.light < 0.24 : look.light > 0.86);
      box.classList.toggle("recolour", sinks && look.mono);
      box.classList.toggle("plate", sinks && !look.mono);
      box.replaceChildren(img);
    });
    return box;
  }
  function pageRow(url, title, host) {
    const address = shortAddress(url);
    const row = h("button", { type: "button", class: "history-row", title: url },
      historyIcon(url, host),
      h("span", { class: "history-copy" }, h("span", { text: title || address }), h("small", { text: address })));
    row.addEventListener("contextmenu", event => {
      event.preventDefault();
      event.stopPropagation();
      openMenu(event.clientX, event.clientY, [
        ["Open", () => openUrlFromPanel(url)],
        ["Copy link", () => Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString(url)]
      ]);
    });
    row.addEventListener("click", () => openUrlFromPanel(url));
    return row;
  }
  function shortAddress(url) {
    try {
      const parsed = new URL(url);
      const path = decodeURI(parsed.pathname).replace(/\/$/, "");
      return `${parsed.host.replace(/^www\./, "")}${path}${parsed.search.length > 1 && parsed.search.length < 40 ? parsed.search : ""}`;
    } catch {
      return url;
    }
  }
  function dayLabel(ms) {
    const day = new Date(ms);
    const start = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
    const ago = Math.round((start(new Date()) - start(day)) / 86400000);
    if (ago <= 0) return localize("Today");
    if (ago === 1) return localize("Yesterday");
    if (ago < 7) return day.toLocaleDateString(locale, { weekday: "long" });
    return day.toLocaleDateString(locale, { weekday: "long", day: "numeric", month: "long", ...(day.getFullYear() !== new Date().getFullYear() ? { year: "numeric" } : {}) });
  }
  async function historyRows(query) {
    const db = await PlacesUtils.promiseDBConnection();
    const words = query.trim();
    const rows = await db.executeCached(
      `SELECT url, title, last_visit_date FROM moz_places WHERE hidden = 0 AND last_visit_date NOT NULL
         AND substr(url, 1, 4) = 'http'
         AND (:words = '' OR url LIKE :pattern ESCAPE '\\' OR title LIKE :pattern ESCAPE '\\')
       ORDER BY last_visit_date DESC LIMIT 240`,
      { words, pattern: `%${words.replace(/[\\%_]/g, (match) => `\\${match}`)}%` });
    const pages = [];
    for (const row of rows) {
      const url = row.getResultByName("url");
      let host = "";
      try { host = new URL(url).hostname.replace(/^www\./, ""); } catch {}
      const page = { url, host, title: row.getResultByName("title") || "", date: row.getResultByName("last_visit_date") };
      const last = pages[pages.length - 1];
      if (last && last.host === host && (last.title || last.url) === (page.title || page.url)) continue;
      pages.push(page);
    }
    return pages;
  }
  function highlightMatches(row, pattern) {
    for (const node of row.querySelectorAll(".history-copy > *")) {
      const text = node.textContent;
      let start = 0;
      const pieces = [];
      for (const match of text.matchAll(pattern)) {
        pieces.push(text.slice(start, match.index), h("mark", { text: match[0] }));
        start = match.index + match[0].length;
      }
      if (pieces.length) node.replaceChildren(...pieces, text.slice(start));
    }
  }

  // Keep the search in place. Only rows near the viewport need DOM, icon
  // lookups or phone attribution. Keyboard navigation can advance a batch too.
  function pageList(mode, initialQuery = "") {
    const history = mode === "history";
    const label = history ? "Search history" : "Search bookmarks";
    const search = h("input", { class: "history-search", type: "search", placeholder: label, spellcheck: "false", "aria-label": label });
    const clear = h("button", { class: "page-search-clear", type: "button", "aria-label": "Clear search" }, icon("close"));
    const list = h("div", { class: "history-list" });
    utilityPanel.append(h("div", { class: "history-top" }, icon("search", "history-search-glyph"), search, clear), list);
    search.value = initialQuery;
    clear.hidden = !initialQuery;
    search.focus({ preventScroll: true });
    let more = null;
    function show(pages, query, pattern = null) {
      list.replaceChildren();
      list.scrollTop = 0;
      let offset = 0;
      let day = "";
      more = () => {
        const batch = pages.slice(offset, offset + 16);
        offset += batch.length;
        if (offset >= pages.length) more = null;
        const nodes = [];
        const rows = batch.map((page) => {
          if (history) {
            const label = dayLabel(page.date / 1000);
            if (label !== day) { day = label; nodes.push(h("div", { class: "history-day", text: day })); }
          }
          const row = pageRow(page.url, page.title, page.host);
          if (pattern) highlightMatches(row, pattern);
          nodes.push(row);
          return row;
        });
        list.append(...nodes);
        if (!history || !batch.length) return;
        lazy.StillSync.visitDevices(batch.map(({ url, date }) => ({ url, date }))).then((devices) => {
          rows.forEach((row, i) => {
            const page = batch[i];
            const device = devices.get(page.url);
            if (!device || !row.isConnected) return;
            row.append(h("span", { class: "history-device", title: `Opened on ${device.name}` }, icon(device.model === "Still Desktop" ? "computer" : "phone")));
            row.setAttribute("aria-label", `${page.title || shortAddress(page.url)}, opened on ${device.name}`);
          });
        }).catch(console.error);
      };
      more();
      if (!pages.length) list.append(emptyNote(query.trim()
        ? `Nothing in your ${mode} matches \u201c${query.trim()}\u201d.`
        : history ? "No history yet." : "No bookmarks yet."));
    }
    list.addEventListener("scroll", () => {
      if (more && list.scrollHeight - list.scrollTop - list.clientHeight < 132) more();
    });
    function connect(fill) {
      let timer = 0;
      const update = () => {
        clearTimeout(timer);
        clear.hidden = !search.value;
        const run = () => { if (list.isConnected) fill(search.value); };
        if (history && search.value) timer = setTimeout(run, 90);
        else run();
      };
      const reset = () => { search.value = ""; search.focus(); update(); };
      clear.addEventListener("click", reset);
      search.addEventListener("input", update);
      const keys = (event) => {
        if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
        const row = event.target.closest(".history-row");
        if (event.key === "Escape" && search.value) {
          event.preventDefault();
          event.stopPropagation();
          reset();
        } else if (event.key === "Enter" && event.target === search && !history) {
          event.preventDefault();
          list.querySelector(".history-row")?.click();
        } else if (event.key === "ArrowDown" || (event.key === "ArrowUp" && row)) {
          event.preventDefault();
          const rows = [...list.querySelectorAll(".history-row")];
          const at = rows.indexOf(row);
          if (event.key === "ArrowUp") (rows[at - 1] || search).focus();
          else {
            if (row && at === rows.length - 1 && more) {
              more();
              list.querySelectorAll(".history-row")[at + 1]?.focus();
            } else rows[at + 1]?.focus();
          }
        } else if (event.key.length === 1 && event.key !== " " && row) {
          search.focus();
        }
      };
      search.addEventListener("keydown", keys);
      list.addEventListener("keydown", keys);
      fill(search.value);
    }
    return { list, search, connect, show };
  }

  function renderHistory() {
    openPanel("history");
    const view = pageList("history");
    view.connect((query) => {
      historyRows(query).then((pages) => {
        if (view.list.isConnected && query === view.search.value) view.show(pages, query);
      }).catch((error) => {
        console.error(error);
        if (query === view.search.value) view.list.replaceChildren(emptyNote("Could not load history."));
      });
    });
  }

  function downloadRow(download) {
    const name = PathUtils.filename(download.target.path || "") || "Download";
    const row = h("div", { class: "download-item" });
    const meta = h("div", { class: "download-meta" });
    const bar = h("div", { class: "download-progress" }, h("div"));
    const actions = h("div", { class: "download-actions" });
    row.append(h("div", { class: "download-title", title: name, text: name }), meta, bar, actions);
    const update = () => {
      let text;
      if (download.succeeded) text = `Done · ${lazy.DownloadUtils.getTransferTotal(download.target.size || download.currentBytes)}`;
      else if (download.canceled) text = "Canceled";
      else if (download.error) text = "Failed. Retry or open the page again.";
      else if (download.hasProgress) text = `${download.progress}% · ${lazy.DownloadUtils.getTransferTotal(download.currentBytes, download.totalBytes)}`;
      else text = `${lazy.DownloadUtils.getTransferTotal(download.currentBytes)} downloaded`;
      meta.textContent = text;
      const running = !download.stopped;
      bar.hidden = !running;
      bar.classList.toggle("indeterminate", running && !download.hasProgress);
      bar.firstChild.style.width = download.hasProgress ? `${download.progress}%` : "";
      const buttons = [];
      if (download.succeeded) {
        buttons.push(h("button", { type: "button", text: localize("Open"), onclick: () => download.launch().catch(() => showToast("Could not open this file.")) }));
        buttons.push(h("button", { type: "button", text: localize("Show in folder"), onclick: () => download.showContainingDirectory().catch(() => {}) }));
      } else if (running) {
        buttons.push(h("button", { type: "button", text: localize("Cancel"), onclick: () => download.cancel() }));
      } else if (download.error || download.canceled) {
        buttons.push(h("button", { type: "button", text: localize("Retry"), onclick: () => download.start().catch(() => {}) }));
      }
      actions.replaceChildren(...buttons);
    };
    update();
    row.stillUpdate = update;
    return row;
  }

  async function renderDownloads() {
    openPanel("downloads");
    const list = await lazy.Downloads.getList(lazy.Downloads.ALL);
    if (utilityPanel.dataset.mode !== "downloads" || utilityPanel.hidden) return;
    const rows = new Map();
    const container = h("div", { class: "download-list" });
    const empty = emptyNote("No downloads yet.");
    const folder = listItem("Open downloads folder", "", {
      action: true,
      onClick: async () => {
        try {
          const dir = await lazy.Downloads.getPreferredDownloadsDirectory();
          new FileUtils.File(dir).reveal();
        } catch { showToast("Could not open the downloads folder."); }
      }
    });
    utilityPanel.append(folder, container);
    const refreshEmpty = () => { if (!rows.size) container.replaceChildren(empty); else empty.remove(); };
    const view = {
      onDownloadAdded(download) {
        const row = downloadRow(download);
        rows.set(download, row);
        empty.remove();
        container.prepend(row);
      },
      onDownloadChanged(download) { rows.get(download)?.stillUpdate(); },
      onDownloadRemoved(download) { rows.get(download)?.remove(); rows.delete(download); refreshEmpty(); }
    };
    await list.addView(view);
    refreshEmpty();
    state.downloadView = { stop: () => list.removeView(view) };
  }

  function permissionLabel(id) {
    const labels = { camera: "Camera", microphone: "Microphone", geo: "Location", "desktop-notification": "Notifications",
      screen: "Screen sharing", "persistent-storage": "Storage", popup: "Pop-ups", "autoplay-media": "Autoplay",
      xr: "Virtual reality", midi: "MIDI", "midi-sysex": "MIDI", "open-protocol-handler": "App links", install: "Add-ons" };
    return labels[id] || SitePermissions.getPermissionLabel?.(id) || id;
  }

  function permissionState(value) {
    if (value === SitePermissions.ALLOW) return "Allowed";
    if (value === SitePermissions.BLOCK || value === SitePermissions.AUTOPLAY_BLOCKED_ALL) return "Blocked";
    if (value === SitePermissions.PROMPT) return "Ask every time";
    return "Custom";
  }

  // Blocking on this site. Firefox's tracking protection switches right
  // here; the ad blocker (uBlock Origin) shows its own controls in the peek
  // card over the page, where its power button pauses it for the site.
  const UBLOCK_ID = "uBlock0@raymondhill.net";
  function protectionRows(browser) {
    const rows = [];
    const row = (title, note, button) => h("div", { class: "permission-setting" },
      h("div", { class: "permission-setting-copy" }, h("strong", { text: title }), h("small", { text: note })),
      button);
    try {
      const allowList = lazy.ContentBlockingAllowList;
      if (allowList.canHandle(browser)) {
        const off = allowList.includes(browser);
        const button = h("button", { type: "button", text: off ? "Turn on" : "Turn off",
          title: off ? "Block trackers on this site again" : "Let this site load its trackers (fixes a site that breaks)" });
        button.addEventListener("click", () => {
          if (off) allowList.remove(browser); else allowList.add(browser);
          browser.reload();
          renderPermissions();
        });
        rows.push(row("Tracking protection", off ? "Off for this site" : "Trackers, fingerprinters and cryptominers blocked", button));
      }
    } catch (error) { console.error(error); }
    // The JavaScript JIT compiler (StillJit.sys.mjs): on for sites you
    // know, off for new ones. Switching reloads the page into the right
    // kind of process.
    try {
      const jit = lazy.StillJit.stateFor(browser);
      if (jit) {
        const notes = {
          known: "On: a site you know",
          new: "Off: a new site, so scripts run without the JIT compiler. Safer, a little slower",
          on: "On for every site",
          off: "Off until you turn it on for this site"
        };
        const note = jit.reason === "yours" ? (jit.on ? "On: you turned it on for this site" : "Off: you turned it off for this site")
          : notes[jit.reason];
        const button = h("button", { type: "button", text: jit.on ? "Turn off" : "Turn on",
          title: jit.on ? "Run this site's scripts without the JIT compiler (safer, slower)" : "Give this site the full JavaScript engine (for games, editors and other heavy pages)" });
        button.addEventListener("click", () => {
          lazy.StillJit.toggle(browser);
          renderPermissions();
        });
        rows.push(row("Fast JavaScript", jit.on === jit.running ? note : `${note} (after the page reloads)`, button));
      }
    } catch (error) { console.error(error); }
    const blocker = WebExtensionPolicy.getByID(UBLOCK_ID);
    if (blocker?.active) {
      const button = h("button", { type: "button", text: "Controls", title: "uBlock Origin for this site: pause it or hide an element" });
      button.addEventListener("click", () => {
        let tabId = "";
        try { tabId = lazy.ExtensionParent.apiManager.global.tabTracker.getId(gBrowser.getTabForBrowser(browser)); } catch {}
        let site = "";
        try { site = browser.currentURI.host.replace(/^www\./, ""); } catch {}
        openPeek(blocker.getURL(`popup-fenix.html?portrait=1${tabId === "" ? "" : `&tabId=${tabId}`}`), {
          triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
          compact: true, label: site, iconUrl: browser.currentURI.spec
        });
      });
      rows.push(row("Ad blocker", "Ads, trackers and harmful sites blocked by uBlock Origin", button));
    }
    return rows;
  }

  // at "site": opened from the lock in the address bar, so it hangs there.
  function renderPermissions({ at = utilityPanel.dataset.at } = {}) {
    openPanel("permissions");
    if (at === "site") utilityPanel.dataset.at = at;
    const browser = gBrowser.selectedBrowser;
    const principal = browser.contentPrincipal;
    if (!principal || !/^https?:/i.test(principal.URI?.spec || "")) {
      utilityPanel.append(emptyNote("Open a website to see its permissions."));
      return;
    }
    utilityPanel.append(h("div", { class: "permission-site-origin", title: principal.origin, text: principal.host || principal.origin }));
    utilityPanel.append(...protectionRows(browser));
    const entries = SitePermissions.getAllForBrowser(browser).filter((entry) => entry.id && entry.state !== SitePermissions.UNKNOWN);
    if (!entries.length) {
      utilityPanel.append(emptyNote("This site has no saved permissions. Firefox asks when a site wants something."));
      return;
    }
    for (const entry of entries) {
      const reset = h("button", { type: "button", text: localize("Reset"), title: `Reset ${permissionLabel(entry.id)}` });
      reset.addEventListener("click", () => {
        SitePermissions.removeFromPrincipal(principal, entry.id, browser);
        renderPermissions();
      });
      utilityPanel.append(h("div", { class: "permission-setting" },
        h("div", { class: "permission-setting-copy" },
          h("strong", { text: permissionLabel(entry.id) }),
          h("small", { text: permissionState(entry.state) })),
        reset));
    }
  }

  // ------------------------------------------------------ sign-in import

  function reloadSignedInPages() {
    for (const tab of slotTabs()) if (/^https?:/i.test(tabUrl(tab))) tab.linkedBrowser.reload();
  }

  async function runImport(source, { quiet = false } = {}) {
    const label = source === "opera" ? "Opera GX" : "Still (Electron)";
    try {
      const report = await lazy.StillImport.importCookies(window, source);
      if (report.imported) {
        showToast(`Brought over ${report.imported} sign-in cookies from ${label}.`,
          { label: "Reload pages", run: reloadSignedInPages });
      } else if (!quiet) {
        showToast(report.failed
          ? `${label}'s sign-ins could not be read (${report.failed} are locked to ${label} itself).`
          : `Nothing new to bring over from ${label}.`);
      }
      return report;
    } catch (error) {
      console.error("Still sign-in import failed", error);
      if (!quiet) showToast(error.message);
      return null;
    }
  }

  async function runHistoryImport({ quiet = false } = {}) {
    try {
      const report = await lazy.StillImport.importHistory(window, "opera");
      if (report.pages) showToast(`Brought over ${report.pages.toLocaleString()} pages of history and ${report.icons.toLocaleString()} site icons from Opera GX.`);
      else if (!quiet) showToast("Nothing new to bring over from Opera GX.");
    } catch (error) {
      console.error("Still history import failed", error);
      if (!quiet) showToast(error.message);
    }
  }

  // First start: quietly bring over sign-ins (Electron build) and history
  // (Opera GX) once each, so suggestions know your sites from day one.
  async function firstRunImport() {
    if (!Services.prefs.getBoolPref("still.import.electron.done", false)) {
      Services.prefs.setBoolPref("still.import.electron.done", true);
      await runImport("electron", { quiet: true });
    }
    if (!Services.prefs.getBoolPref("still.import.history.done", false)) {
      Services.prefs.setBoolPref("still.import.history.done", true);
      await runHistoryImport({ quiet: true });
    }
  }

  // The button's import mode opens the browser picker in Settings.
  function renderBrowserSetup() {
    hideUtilityPanel();
    settingsState.openImport = true;
    showSettings();
  }

  // OLED is dark mode with pure black surfaces (bar, panels, start page).
  const themes = ["system", "light", "dark", "oled"];
  const themeNames = { system: localize("follow system"), light: "light", dark: "dark", oled: localize("OLED (pure black)") };
  const OLED_SHEET = Services.io.newURI("data:text/css;charset=utf-8," + encodeURIComponent(`
    @-moz-document regexp("moz-extension://[^/]+/(newtab|manage|editor|timer)\\.html.*") {
      :root {
        --background: #000 !important;
        --field: #0b0b0b !important;
        --hover: rgba(255, 255, 255, .07) !important;
        --border: rgba(255, 255, 255, .12) !important;
        --edge-light: inset 0 1px 0 rgba(255, 255, 255, .06) !important;
      }
      html, body { background-color: #000 !important; }
    }
    @-moz-document url-prefix("about:neterror"), url-prefix("about:certerror") {
      :root { --still-bg: #000 !important; --still-field: #0b0b0b !important; --still-border: rgba(255, 255, 255, .14) !important; }
    }`));
  function applyTheme(theme) {
    if (!themes.includes(theme)) theme = "system";
    if (theme === "system") {
      Services.prefs.clearUserPref("ui.systemUsesDarkTheme");
      Services.prefs.setIntPref("layout.css.prefers-color-scheme.content-override", 2);
    } else {
      const dark = theme === "dark" || theme === "oled";
      Services.prefs.setIntPref("ui.systemUsesDarkTheme", dark ? 1 : 0);
      Services.prefs.setIntPref("layout.css.prefers-color-scheme.content-override", dark ? 0 : 1);
    }
    document.documentElement.setAttribute("still-theme", theme);
    packs?.update();
    const sheets = Cc["@mozilla.org/content/style-sheet-service;1"].getService(Ci.nsIStyleSheetService);
    const registered = sheets.sheetRegistered(OLED_SHEET, sheets.USER_SHEET);
    if (theme === "oled" && !registered) sheets.loadAndRegisterSheet(OLED_SHEET, sheets.USER_SHEET);
    else if (theme !== "oled" && registered) sheets.unregisterSheet(OLED_SHEET, sheets.USER_SHEET);
    // The app icon follows (StillShared.applyAppIcon). "system" is read after
    // the pref change has reached the window's media queries.
    window.setTimeout(applyAppIconLook, 0);
    // Dark and OLED darken pages in different colours.
    window.setTimeout(() => tellDarkPages(), 0);
  }
  const systemDark = window.matchMedia("(prefers-color-scheme: dark)");
  function applyAppIconLook() {
    const theme = Services.prefs.getStringPref(PREF_THEME, "oled");
    const look = theme === "system" ? (systemDark.matches ? "dark" : "light") : theme;
    try { lazy.StillShared.applyAppIcon(look); } catch (error) { console.error(error); }
  }
  systemDark.addEventListener("change", () => {
    if (Services.prefs.getStringPref(PREF_THEME, "oled") === "system") applyAppIconLook();
  });

  function runUtility(event, mode = state.utilityMode) {
    if (!utilityPanel.hidden && utilityPanel.dataset.mode === mode) { hideUtilityPanel(); return; }
    hideUtilityPanel();
    const failed = (what) => (error) => {
      console.error(error);
      if (!utilityPanel.hidden) utilityPanel.append(emptyNote(`Could not load ${what}. Close this panel and try again.`));
    };
    if (mode === "chat") { window.StillChat?.toggle(); scheduleChromeHide(400); }
    else if (mode === "settings") { if (settingsPage.hidden) showSettings({ keyboard: event?.detail === 0 }); else hideSettings(); }
    else if (mode === "agents") { if (agentPanel.hidden) showAgentPanel({ keyboard: event?.detail === 0 }); else hideAgentPanel(); }
    else if (mode === "bookmarks") renderBookmarks().catch(failed("bookmarks"));
    else if (mode === "history") renderHistory();
    else if (mode === "downloads") renderDownloads().catch(failed("downloads"));
    else if (mode === "permissions") renderPermissions();
    else if (mode === "browser") renderBrowserSetup();
    else if (mode === "theme") {
      const current = Services.prefs.getStringPref(PREF_THEME, "oled");
      const next = themes[(themes.indexOf(current) + 1) % themes.length];
      Services.prefs.setStringPref(PREF_THEME, next);
      applyTheme(next);
      showToast(localize("Theme") + ": " + localize(themeNames[next]));
    } else if (mode === "tabdock") {
      const next = !dockSlideEnabled();
      Services.prefs.setBoolPref(PREF_DOCK_SLIDE, next);
      renderUtilityButton();
      showToast(`Dock slide ${next ? "on" : "off"}`);
    } else if (mode === "original") toggleOriginal(gBrowser.selectedTab);
  }

  utilityButton.addEventListener("click", (event) => runUtility(event));

  // What clicks, keys and the wheel on the bar can do (contracts/gestures.json).
  const barActions = {
    editAddress: beginEdit,
    newTab: () => openNewSlot({ edit: true }),
    closeTab: closeSlot,
    reload: (tab) => tab?.linkedBrowser.reload(),
    back: () => gBrowser.canGoBack && gBrowser.goBack(),
    forward: () => gBrowser.canGoForward && gBrowser.goForward(),
    nextTab: () => handleWheelGesture("slots", 1),
    previousTab: () => handleWheelGesture("slots", -1),
    ...Object.fromEntries(["bookmarks", "history", "downloads", "chat", "settings"].map((mode) => [mode, (tab, event) => runUtility(event, mode)]))
  };
  utilityButton.addEventListener("wheel", (event) => {
    event.preventDefault();
    event.stopPropagation();
    const now = Date.now();
    if (now - state.lastUtilityWheel < 95 || !event.deltaY) return;
    state.lastUtilityWheel = now;
    hideUtilityPanel();
    hideAgentPanel();
    hideSettings();
    const direction = event.deltaY > 0 ? 1 : -1;
    const modes = activeUtilityModes();
    const current = Math.max(0, modes.indexOf(state.utilityMode));
    state.utilityMode = modes[(current + direction + modes.length) % modes.length];
    Services.prefs.setStringPref(PREF_UTILITY, state.utilityMode);
    renderUtilityButton({ animate: true, direction });
  }, { passive: false });

  // ------------------------------------------------------------- toasts

  function hideToast() {
    clearTimeout(state.toastTimer);
    state.toastBookmarkUrl = null;
    toast.classList.remove("show");
    toastAction.disabled = true;
    toastAction.onclick = null;
  }

  // A toast stays 3.2 s, 6 s when it carries an action (Undo) so there is
  // time to reach it. `hold` is only for progress notes that wait on work.
  const TOAST_MS = 3200;
  const TOAST_ACTION_MS = 6000;
  function showToast(message, action = null, hold = 0, moment = "toast") {
    packs?.sound(moment);
    clearTimeout(state.toastTimer);
    toastMessage.textContent = localize(message);
    toastBookmark.hidden = !action?.bookmark;
    state.toastBookmarkUrl = action?.bookmark;
    toastAction.hidden = !action;
    toastAction.disabled = !action;
    if (action) {
      toastAction.textContent = localize(action.label);
      toastAction.onclick = () => { hideToast(); action.run(); };
    }
    toast.classList.add("show");
    state.toastTimer = setTimeout(hideToast, hold || (action ? TOAST_ACTION_MS : TOAST_MS));
  }

  // --------------------------------------------------------------- agents
  // AI agents connect through `still mcp` or `still agent` (StillAgent.sys.mjs).
  // Tabs they open are hidden agent tabs: outside the five slots, shown as
  // live pictures in the agent gallery (the agent button), and moved
  // into a slot when you (or the agent) show one, or when you drag one
  // into the row.
  //
  // What the agent does is visible where it happens:
  // - On the page in front of you, the agent has its own pointer. It glides
  //   to the element it is about to use, rings it, says what it is doing
  //   ("Clicking “Sign in”"), and ripples on a click. Steps without an
  //   element (reading, opening a page) are narrated in a small line at the
  //   bottom center. A thin light runs along the top edge meanwhile.
  // - In a slot behind the current one, that slot is outlined and its icon
  //   carries a small pulsing light.
  // - In a hidden agent tab, a small live view shows it, and the gallery
  //   shows the agent's pointer on that tab's picture.

  const AGENT_KEY = "still-agent";
  const AGENT_WORKING_MS = 2500;   // a step counts as current this long
  const AGENT_POINTER_REST_MS = 2600;
  const AGENT_LOG_MAX = 40;
  state.agentOpening = 0;
  const agentState = { clients: [], engine: false, activity: null, idleTimer: 0, log: [], nextStep: 1, pointerTimer: 0, narrateTimer: 0, connectionTimer: 0, clockTimer: 0, busyTab: null, busyTimer: 0 };
  // A tab stays marked as the agent's workplace this long after its last
  // step, so its title keeps shimmering while the agent thinks between steps.
  const AGENT_BUSY_LINGER_MS = 8000;
  const agentPanel = h("section", { id: "still-agent-gallery", hidden: true, role: "dialog", "aria-label": localize("Agent tabs"), tabindex: "-1" });
  const agentLive = h("span", { class: "visually-hidden", role: "status", "aria-live": "polite" });
  const agentEdge = h("div", { id: "still-agent-edge", "aria-hidden": "true" });
  // The four-point star, centred in its 24 px box.

  // The agent's pointer: an arrow in the agent's light, distinct from yours,
  // with the step it is taking beside it.
  const agentPointerVerb = h("span", { class: "agent-pointer-verb" });
  const agentPointerTarget = h("span", { class: "agent-pointer-target" });
  const agentPointer = h("div", { id: "still-agent-pointer", "aria-hidden": "true" },
    icon("pointer", "agent-pointer-icon", ["agent-pointer-arrow"]),
    h("span", { class: "agent-pointer-label" }, agentPointerVerb, agentPointerTarget));
  const agentFocus = h("div", { id: "still-agent-focus", "aria-hidden": "true" });
  const agentNarrationName = h("strong", { class: "agent-narration-name" });
  const agentNarrationText = h("span", { class: "agent-narration-text" });
  const agentStop = h("button", { type: "button", text: localize("Stop"), hidden: true, "aria-label": localize("Stop agent access") });
  const agentNarrationMark = h("span", { class: "agent-narration-mark", "aria-hidden": "true" },
    icon("agent#1", "agent-narration-star", ["agent-star"]));
  const agentSummary = h("div", { class: "agent-narration-summary" },
    agentNarrationMark, agentNarrationName, agentNarrationText);
  const agentNarration = h("div", { id: "still-agent-narration" }, agentSummary, agentStop);
  agentStop.addEventListener("click", () => lazy.StillAgent.disconnectAll().catch(console.error));
  agentStop.addEventListener("focus", syncAgentStop);
  agentStop.addEventListener("blur", syncAgentStop);
  // The notice lets clicks through to the site, so it cannot use :hover.
  let overAgentNotice = false;
  window.addEventListener("mousemove", (event) => {
    if (agentStop.hidden || agentNarration.inert) return;
    const rect = agentNarration.getBoundingClientRect();
    const inside = event.clientX >= rect.left && event.clientX <= rect.right &&
      event.clientY >= rect.top && event.clientY <= rect.bottom;
    if (inside === overAgentNotice) return;
    overAgentNotice = inside;
    syncAgentStop();
  }, true);
  function leaveAgentNotice() {
    if (!overAgentNotice) return;
    overAgentNotice = false;
    syncAgentStop();
  }
  window.addEventListener("mouseleave", leaveAgentNotice);
  window.addEventListener("deactivate", leaveAgentNotice);
  chrome.before(agentPanel);
  layer.append(agentFocus, agentPointer, agentNarration, agentEdge, agentLive);

  // The agent's own tabs (hidden, outside the slots) in the bar: a round
  // control like the others, holding the icon of the site it works in (or
  // used last). While it works there a soft sheen passes over the circle,
  // the loading shimmer's language; a click opens the agent gallery.
  const agentDockSites = h("span", { class: "agent-dock-sites" });
  const agentDock = h("button", { class: "top-control agent-dock", type: "button", hidden: true, "aria-haspopup": "dialog" },
    agentDockSites);
  topControls.insertBefore(agentDock, utilityButton);
  agentDock.addEventListener("click", () => {
    if (agentPanel.hidden) showAgentPanel();
    else hideAgentPanel();
  });
  let agentDockKey = "";

  function renderAgentDock() {
    const tabs = agentTabs();
    if (!tabs.length) {
      agentDock.hidden = true;
      agentDockKey = "";
      return;
    }
    const busy = agentState.busyTab && tabs.includes(agentState.busyTab) ? agentState.busyTab : null;
    const recent = [...tabs].sort((a, b) => (b === busy) - (a === busy) || (b.stillAgentUsed || 0) - (a.stillAgentUsed || 0)).slice(0, 1);
    const key = recent.map((tab) => `${tab.linkedBrowser.browserId}:${tab.getAttribute("image") || ""}:${tab === busy}`).join("|") + `#${tabs.length}`;
    const appearing = agentDock.hidden;
    agentDock.hidden = false;
    agentDock.classList.toggle("working", Boolean(busy));
    if (key !== agentDockKey) {
      agentDockKey = key;
      agentDockSites.replaceChildren(...recent.map((tab) =>
        h("span", { class: "agent-dock-site" }, faviconFor(tab, "agent-dock-favicon"))));
      const names = tabs.map((tab) => slotTitle(tab)).filter(Boolean);
      const label = `${agentNames()}: ${tabs.length === 1 ? "1 agent tab" : `${tabs.length} agent tabs`}${busy ? `, working in ${slotTitle(busy)}` : ""}`;
      agentDock.title = names.length ? `${label}\n${names.slice(0, 6).join("\n")}` : label;
      agentDock.setAttribute("aria-label", label);
    }
    if (appearing && animationsAllowed()) {
      agentDock.animate([{ scale: ".6" }, { scale: "1" }], { duration: 320, easing: "cubic-bezier(.23, 1, .32, 1)" });
    }
  }

  // Mark where the agent works: its slot's title shimmers, or the dock's
  // sheen for its own tabs. Lingers a little after the last step.
  function markAgentBusy(tab) {
    clearTimeout(agentState.busyTimer);
    agentState.busyTab = tab || null;
    const pill = tab && !tab.hidden ? pills.get(tab) : null;
    for (const element of slotRow.querySelectorAll(".agent-busy")) if (element !== pill) element.classList.remove("agent-busy");
    pill?.classList.add("agent-busy");
    renderAgentDock();
    agentState.busyTimer = setTimeout(clearAgentBusy, AGENT_BUSY_LINGER_MS);
  }

  function clearAgentBusy() {
    clearTimeout(agentState.busyTimer);
    agentState.busyTab = null;
    for (const element of slotRow.querySelectorAll(".agent-busy")) element.classList.remove("agent-busy");
    renderAgentDock();
  }

  function agentNames() {
    const names = [...new Set(agentState.clients)];
    return names.length ? new Intl.ListFormat("en", { type: "conjunction" }).format(names) : "An agent";
  }

  function agentTabs() {
    return gBrowser.tabs.filter((tab) => tab.stillAgent && tab.hidden && !tab.closing);
  }

  function tabByBrowserId(id) {
    return gBrowser.tabs.find((candidate) => candidate.linkedBrowser?.browserId === id) || null;
  }

  // The person can see this tab's page right now.
  function agentOnScreen(tab) {
    return Boolean(tab && tab.ownerDocument === document && tab === gBrowser.selectedTab && !tab.hidden
      && !document.hidden && window.windowState !== window.STATE_MINIMIZED);
  }

  function agentWorkingTab() {
    const activity = agentState.activity;
    return activity && Date.now() - activity.at < AGENT_WORKING_MS ? tabByBrowserId(activity.tab) : null;
  }

  function adoptAgentTab(tab) {
    tab.stillAgent = true;
    tab.stillAgentUsed = Date.now();
    try { SessionStore.setCustomTabValue(tab, AGENT_KEY, "1"); } catch {}
    // Hidden once Firefox has finished adding it.
    Promise.resolve().then(() => {
      if (!tab.closing && !tab.selected) gBrowser.hideTab(tab);
      renderAgentChips();
      if (!agentPanel.hidden) renderAgentPanel();
    });
  }

  function openAgentTab(url, { visible = false, owner = 0 } = {}) {
    state.agentOpening++;
    let tab;
    try {
      tab = gBrowser.addTrustedTab(url || "about:blank", { inBackground: true });
    } finally {
      state.agentOpening--;
    }
    if (tab) tab.stillAgentOwner = owner;
    if (visible) Promise.resolve().then(() => showAgentTab(tab));
    return tab;
  }

  // Bring a tab forward: an agent tab joins the slots (the slot picker asks
  // which slot it replaces when all five are taken).
  function showAgentTab(tab) {
    if (!tab || tab.closing) return;
    const owner = tab.ownerDocument.defaultView;
    if (owner !== window) { owner.gBrowser.selectedTab = tab; owner.focus(); return; }
    if (!tab.hidden) { activate(tab); return; }
    tab.stillAgent = false;
    try { SessionStore.deleteCustomTabValue(tab, AGENT_KEY); } catch {}
    gBrowser.showTab(tab);
    renderAgentChips();
    const tabs = slotTabs();
    if (tabs.length <= Math.max(1, slotCapacity())) { activate(tab); return; }
    const home = tabs.find((candidate) => candidate !== tab && isHomeTab(candidate));
    if (home) {
      gBrowser.moveTabTo(tab, { tabIndex: tabPos(home), forceUngrouped: true });
      gBrowser.selectedTab = tab;
      gBrowser.removeTab(home, { animate: false });
      return;
    }
    showOverflow(tab);
  }

  // "Clicking", "Sign in" -> Clicking “Sign in”
  function stepText(step) {
    return step.target ? `${step.label} “${step.target}”` : step.label;
  }

  // Where a step happened, for the panel.
  function stepPlace(step) {
    const tab = tabByBrowserId(step.tab);
    if (!tab) return step.title ? `Closed tab · ${step.title}` : "Closed tab";
    const title = slotTitle(tab);
    if (tab.hidden && tab.stillAgent) return `Agent tab · ${title}`;
    const index = slotIndex(tab);
    return index >= 0 ? `Slot ${index + 1} · ${title}` : title;
  }

  function agentStatusText() {
    const activity = agentState.activity;
    if (activity && Date.now() - activity.at < AGENT_WORKING_MS) {
      const tab = tabByBrowserId(activity.tab);
      return tab ? `${stepText(activity)} in ${slotTitle(tab)}` : stepText(activity);
    }
    return "Waiting for its next step";
  }

  function ago(at) {
    const seconds = Math.round((Date.now() - at) / 1000);
    if (seconds < 5) return "now";
    if (seconds < 60) return `${seconds} s`;
    const minutes = Math.round(seconds / 60);
    return minutes < 60 ? `${minutes} min` : `${Math.round(minutes / 60)} h`;
  }

  // Repeats of the same step on the same page (reading it again, typing
  // into the same field) update one entry instead of adding more.
  function logStep(activity) {
    const last = agentState.log[0];
    const tab = tabByBrowserId(activity.tab);
    if (last && last.tab === activity.tab && last.label === activity.label && last.target === activity.target
        && activity.at - last.at < 6000) {
      last.at = activity.at;
      last.repeat = (last.repeat || 1) + 1;
      return last;
    }
    const step = { id: agentState.nextStep++, tab: activity.tab, label: activity.label, target: activity.target || "",
      title: tab ? slotTitle(tab) : "", at: activity.at };
    agentState.log.unshift(step);
    agentState.log.length = Math.min(agentState.log.length, AGENT_LOG_MAX);
    return step;
  }

  // ------------------------------------------------------- agent gallery
  // The agent button opens a page of its own over the current one: every
  // hidden agent tab as a live picture in a grid, each with the agent's
  // pointer where it last acted and the step it is taking. Click a picture
  // to bring that tab into your slots, or drag it onto the bar.
  //
  // Agent tabs do not pile up: a tab no agent has used for 15 minutes
  // closes, and so do the tabs of an agent that disconnects (after a
  // minute, in case it was only reconnecting).

  const GALLERY_STILL_MS = 2400;          // how often a quiet tab's picture refreshes
  const GALLERY_POINTER_MS = 8000;        // an agent's pointer stays this long after its step
  const AGENT_TAB_IDLE_MS = 15 * 60 * 1000;
  const OWNER_GRACE_MS = 60 * 1000;
  const tiles = new Map();                // tab -> tile
  const gallery = { timer: 0, clock: 0, cursor: 0, opener: null };
  const galleryTitle = h("h2", { class: "agent-gallery-title" });
  const galleryStatus = h("p", { class: "agent-gallery-status" },
    h("span", { class: "agent-gallery-status-text" }));
  const galleryGrid = h("div", { class: "agent-gallery-grid", role: "list", "aria-label": localize("Agent tabs") });
  const galleryEmpty = h("p", { class: "agent-gallery-empty", text: "No agent tabs right now. Pages an agent opens show up here, outside your five slots." });
  const galleryCloseAll = h("button", { type: "button", class: "agent-gallery-action", text: "Close all tabs" });
  const galleryStop = h("button", { type: "button", class: "agent-gallery-action danger", text: localize("Stop agent access") });
  const galleryClose = h("button", { type: "button", class: "agent-gallery-close", title: "Close (Esc)", "aria-label": "Close agent tabs" }, pageCloseGlyph());
  const galleryLiveSwitch = h("button", { type: "button", class: "agent-gallery-switch", role: "switch", title: "Show a small live picture when the agent works in a tab you are not looking at" },
    h("span", { class: "st-switch", "aria-hidden": "true" }, h("span", { class: "st-switch-knob" })),
    h("span", { text: localize("Live view") }));
  agentPanel.append(h("div", { class: "agent-gallery-scroll" },
    h("header", { class: "agent-gallery-head" },
      h("div", { class: "agent-gallery-heading" }, galleryTitle, galleryStatus),
      h("div", { class: "agent-gallery-actions" }, galleryLiveSwitch, galleryCloseAll, galleryStop, galleryClose)),
    galleryGrid, galleryEmpty));

  // Tabs the agent touched get a fresh "last used" time, and remember who.
  function markAgentUse(activity) {
    const tab = tabByBrowserId(activity.tab);
    if (!tab) return;
    tab.stillAgentUsed = Date.now();
    tab.stillAgentStep = { label: activity.label, target: activity.target || "", box: activity.box || null, client: activity.client || "", at: Date.now() };
  }

  function closeAgentTabs(tabs) {
    for (const tab of tabs) if (!tab.closing) gBrowser.removeTab(tab, { animate: false });
  }

  // Every minute: hidden agent tabs nobody has used for a while close.
  // Sleeping slots: a slot you have not looked at for a while (30 minutes
  // by default) gives its memory back and reloads when you open it again,
  // like Firefox's own tab unloading but on a timer. Never a slot playing
  // sound, with unsaved input on its page, sharing camera, microphone or
  // screen, or one an agent is working in.
  const PREF_SLEEP = "still.slots.sleep";
  const PREF_SLEEP_MINUTES = "still.slots.sleepAfterMinutes";
  const seenAt = new WeakMap();
  const markSeen = (tab) => { if (tab) seenAt.set(tab, Date.now()); };
  markSeen(gBrowser.selectedTab);
  let lastSelected = gBrowser.selectedTab;
  gBrowser.tabContainer.addEventListener("TabSelect", () => {
    markSeen(lastSelected);
    lastSelected = gBrowser.selectedTab;
    markSeen(lastSelected);
  });
  gBrowser.tabContainer.addEventListener("TabAttrModified", (event) => {
    if (event.detail?.changed?.includes("pending")) queueRender();
  });
  // Many sites keep a "leave this page?" handler around even with nothing
  // to lose (GitHub, Reddit). The page is asked, without any prompt,
  // whether it would warn right now; only then does its slot stay awake.
  async function wouldWarn(tab) {
    const browser = tab.linkedBrowser;
    if (!browser?.hasBeforeUnload) return false;
    try {
      const global = browser.browsingContext?.currentWindowGlobal;
      return global ? !(await global.permitUnload("dontUnload", 1500)) : true;
    } catch { return true; }
  }

  let sleepingSlots = false;
  async function sleepSlots() {
    if (sleepingSlots || !state.restored || !Services.prefs.getBoolPref(PREF_SLEEP, false)) return;
    const minutes = Services.prefs.prefHasUserValue(PREF_SLEEP_MINUTES) ? Services.prefs.getIntPref(PREF_SLEEP_MINUTES, 30)
      : powerSaving() ? 10 : 30;
    const after = Math.max(1, minutes) * 60 * 1000;
    const eligible = (tab) => !tab.closing && tab.isConnected && !tab.selected
      && !(tab.splitview && tab.splitview === gBrowser.selectedTab.splitview)
      && !tab.hasAttribute("pending") && !tab.hasAttribute("busy")
      && !tab.hasAttribute("soundplaying") && !tab.stillDownload && tab !== agentWorkingTab()
      && !tab._sharingState?.webRTC && !tab._sharingState?.sharing
      && !window.SessionStore?.isTabRestoring(tab)
      && Date.now() - seenAt.get(tab) >= after;
    sleepingSlots = true;
    let slept = false;
    try {
      for (const tab of slotTabs()) {
        if (!seenAt.has(tab)) { markSeen(tab); continue; }
        if (!eligible(tab)) continue;
        const browser = tab.linkedBrowser;
        const url = tabUrl(tab);
        try {
          if (await wouldWarn(tab)) continue;
          // discardBrowser uses SessionStore's cached state. Flush the page
          // first, just as Firefox's native unload command does.
          await gBrowser.prepareDiscardBrowser(tab);
          // Input, navigation or a switch can happen during either await.
          if (!eligible(tab) || tab.linkedBrowser !== browser || tabUrl(tab) !== url) continue;
          if (await wouldWarn(tab)) continue;
          if (!eligible(tab) || tab.linkedBrowser !== browser || tabUrl(tab) !== url) continue;
          if (gBrowser.discardBrowser(tab, true)) slept = true;
        } catch (error) { console.error(error); }
      }
    } finally {
      sleepingSlots = false;
      if (slept) queueRender();
    }
  }
  state.sleepTimer = setInterval(sleepSlots, 60 * 1000);
  window.addEventListener("unload", () => clearInterval(state.sleepTimer));

  state.agentSweep = setInterval(() => {
    const now = Date.now();
    closeAgentTabs(agentTabs().filter((tab) => now - (tab.stillAgentUsed || now) > AGENT_TAB_IDLE_MS));
  }, 60 * 1000);
  window.addEventListener("unload", () => clearInterval(state.agentSweep));

  // An agent disconnected: once the grace minute passes, the hidden tabs it
  // opened and has not used since close.
  function agentOwnerLeft(owner) {
    if (!owner) return;
    const left = Date.now();
    setTimeout(() => {
      closeAgentTabs(agentTabs().filter((tab) => tab.stillAgentOwner === owner && (tab.stillAgentUsed || 0) <= left));
    }, OWNER_GRACE_MS);
  }

  function tileFor(tab) {
    let tile = tiles.get(tab);
    if (tile) return tile;
    const canvas = h("canvas", { class: "agent-tile-canvas" });
    const ring = h("div", { class: "agent-tile-ring" });
    const who = h("span", { class: "agent-tile-who" });
    const pointer = h("div", { class: "agent-tile-pointer" },
      icon("pointer", "agent-view-arrow", ["agent-pointer-arrow"]), who);
    const close = h("button", { type: "button", class: "agent-tile-close", title: "Close tab" }, closeGlyph());
    const frame = h("div", { class: "agent-tile-frame" }, canvas, ring, pointer);
    const icon_ = h("span", { class: "agent-tile-icon" });
    const title = h("span", { class: "agent-tile-title" });
    const meta = h("span", { class: "agent-tile-meta" });
    const open = h("button", { type: "button", class: "agent-tile-open" }, frame,
      h("span", { class: "agent-tile-info" }, icon_, h("span", { class: "agent-tile-copy" }, title, meta)));
    tile = h("div", { class: "agent-tile", role: "listitem", draggable: "true" }, open, close);
    Object.assign(tile, { stillTab: tab, stillCanvas: canvas, stillRing: ring, stillPointer: pointer, stillWho: who,
      stillIcon: icon_, stillTitle: title, stillMeta: meta, stillOpen: open, stillClose: close, stillSize: null, stillShotAt: 0 });
    open.addEventListener("click", () => { hideAgentPanel(); showAgentTab(tab); });
    close.addEventListener("click", (event) => {
      event.stopPropagation();
      const next = tile.nextElementSibling || tile.previousElementSibling;
      gBrowser.removeTab(tab, { animate: false });
      (next?.querySelector(".agent-tile-open") || galleryClose).focus({ preventScroll: true });
    });
    tile.addEventListener("dragstart", (event) => {
      if (event.target.closest?.(".agent-tile-close")) { event.preventDefault(); return; }
      event.dataTransfer.setData(AGENT_TAB_TYPE, String(tab.linkedBrowser.browserId));
      event.dataTransfer.effectAllowed = "move";
      try { event.dataTransfer.setDragImage(frame, frame.clientWidth / 2, frame.clientHeight / 2); } catch {}
      state.draggingAgentTab = tab;
      tile.classList.add("dragging");
      agentPanel.classList.add("dragging");
      showChrome();
    });
    tile.addEventListener("dragend", () => {
      state.draggingAgentTab = null;
      tile.classList.remove("dragging");
      agentPanel.classList.remove("dragging");
      clearDropPreview();
      if (!agentPanel.hidden) renderAgentPanel();
    });
    tiles.set(tab, tile);
    return tile;
  }

  function updateTile(tile) {
    const tab = tile.stillTab;
    const step = tab.stillAgentStep;
    const fresh = step && Date.now() - step.at < GALLERY_POINTER_MS;
    const working = tab === agentWorkingTab();
    const key = tab.getAttribute("image") || "";
    if (tile.stillIcon.dataset.key !== key || !tile.stillIcon.firstChild) {
      tile.stillIcon.dataset.key = key;
      tile.stillIcon.replaceChildren(faviconFor(tab, "slot-favicon agent-tile-favicon"));
    }
    const title = slotTitle(tab);
    if (tile.stillTitle.textContent !== title) tile.stillTitle.textContent = title;
    const where = displayUrl(tabUrl(tab)) || "New tab";
    const meta = fresh ? `${step.client ? `${step.client} · ` : ""}${stepText(step)}`
      : step ? `${where} · ${ago(step.at)} ago` : where;
    if (tile.stillMeta.textContent !== meta) tile.stillMeta.textContent = meta;
    tile.stillOpen.setAttribute("aria-label", `${title}, ${meta}. Show in a slot`);
    tile.stillClose.setAttribute("aria-label", `Close ${title}`);
    tile.classList.toggle("working", working);
    tile.classList.toggle("fresh", Boolean(fresh));
    placeTilePointer(tile);
  }

  // The agent's pointer and ring sit where it last acted, scaled to the
  // picture; without a place it is not shown.
  function placeTilePointer(tile) {
    const step = tile.stillTab.stillAgentStep;
    const size = tile.stillSize;
    const box = step && Date.now() - step.at < GALLERY_POINTER_MS ? step.box : null;
    const show = Boolean(box && size);
    tile.classList.toggle("aiming", show);
    if (!show) return;
    const k = tile.stillCanvas.parentNode.clientWidth / size.width;
    tile.stillRing.style.translate = `${(box.x * k - 2).toFixed(1)}px ${(box.y * k - 2).toFixed(1)}px`;
    tile.stillRing.style.width = `${Math.max(8, box.width * k + 4).toFixed(1)}px`;
    tile.stillRing.style.height = `${Math.max(8, box.height * k + 4).toFixed(1)}px`;
    tile.stillPointer.style.translate = `${((box.x + Math.min(box.width / 2, 28)) * k).toFixed(1)}px ${((box.y + box.height / 2) * k).toFixed(1)}px`;
    if (tile.stillWho.textContent !== (step.client || "")) tile.stillWho.textContent = step.client || "";
  }

  async function captureTile(tile) {
    const tab = tile.stillTab;
    const global = tab && !tab.closing ? tab.linkedBrowser.browsingContext?.currentWindowGlobal : null;
    if (!global) return;
    tile.stillShotAt = performance.now();
    const reference = gBrowser.selectedBrowser;
    const width = tab.linkedBrowser.clientWidth || reference.clientWidth || 1280;
    const height = tab.linkedBrowser.clientHeight || reference.clientHeight || 800;
    const frameWidth = tile.stillCanvas.parentNode.clientWidth || 320;
    const scale = Math.min(1, frameWidth * (window.devicePixelRatio || 1) / width);
    let bitmap;
    try {
      bitmap = await global.drawSnapshot(new DOMRect(0, 0, width, Math.min(height, width * 0.625)), scale, "white");
    } catch {
      return;
    }
    if (!tile.isConnected) { bitmap.close?.(); return; }
    tile.stillCanvas.width = bitmap.width;
    tile.stillCanvas.height = bitmap.height;
    tile.stillCanvas.getContext("2d").drawImage(bitmap, 0, 0);
    bitmap.close?.();
    tile.stillSize = { width, height };
    tile.classList.add("has-frame");
    placeTilePointer(tile);
  }

  // One picture at a time: the tab the agent works in first, then the one
  // whose picture is oldest. Nothing runs while the gallery is closed.
  function galleryTick() {
    gallery.timer = 0;
    if (agentPanel.hidden) return;
    const all = [...tiles.values()].filter((tile) => tile.isConnected);
    const now = performance.now();
    const due = all.filter((tile) => now - tile.stillShotAt > (tile.classList.contains("working") ? VIEW_FRAME_MS : GALLERY_STILL_MS))
      .sort((a, b) => (b.classList.contains("working") - a.classList.contains("working")) || a.stillShotAt - b.stillShotAt);
    const next = due[0];
    (next ? captureTile(next) : Promise.resolve()).finally(() => {
      if (!agentPanel.hidden && !gallery.timer) gallery.timer = setTimeout(galleryTick, next ? 60 : 250);
    });
  }

  function renderAgentPanel() {
    const names = agentNames();
    const many = new Set(agentState.clients).size > 1;
    galleryTitle.textContent = agentState.clients.length ? `${names} ${many ? "are" : "is"} using Still` : localize("Agent tabs");
    galleryLiveSwitch.setAttribute("aria-checked", String(agentViewEnabled()));
    galleryStop.hidden = !agentState.clients.length;
    const tabs = agentTabs();
    galleryCloseAll.hidden = tabs.length < 2;
    for (const [tab, tile] of tiles) if (!tabs.includes(tab)) { tile.remove(); tiles.delete(tab); }
    const fresh = [];
    tabs.slice().reverse().forEach((tab, index) => {
      const known = tiles.has(tab);
      const tile = tileFor(tab);
      if (!known) fresh.push(tile);
      if (galleryGrid.children[index] !== tile) galleryGrid.insertBefore(tile, galleryGrid.children[index] || null);
      updateTile(tile);
    });
    galleryEmpty.hidden = tabs.length > 0;
    if (animationsAllowed() && !agentPanel.classList.contains("opening")) {
      for (const tile of fresh) {
        tile.animate([{ opacity: 0, scale: ".96" }, { opacity: 1, scale: "1" }], { duration: 240, easing: "cubic-bezier(0, 0, .58, 1)" });
      }
    }
    refreshAgentPanel();
    if (!gallery.timer && !agentPanel.hidden) gallery.timer = setTimeout(galleryTick, 0);
  }

  // Only what changes between steps: the status line and each tile's text.
  function refreshAgentPanel() {
    if (agentPanel.hidden) return;
    const working = Boolean(agentWorkingTab());
    galleryStatus.classList.toggle("working", working);
    galleryStatus.querySelector(".agent-gallery-status-text").textContent = agentState.clients.length ? agentStatusText() : "No agent connected";
    for (const tile of tiles.values()) updateTile(tile);
  }

  function showAgentPanel({ keyboard = false } = {}) {
    hideUtilityPanel();
    hideSettings();
    gallery.opener = document.activeElement;
    agentPanel.hidden = false;
    agentPanel.classList.add("opening");
    renderAgentPanel();
    agentPanel.classList.remove("opening");
    if (animationsAllowed()) {
      agentPanel.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220, easing: "cubic-bezier(0, 0, .58, 1)" });
      [...galleryGrid.children].slice(0, 12).forEach((tile, index) => {
        tile.animate([{ opacity: 0, transform: "translateY(14px) scale(.97)" }, { opacity: 1, transform: "none" }],
          { duration: 360, delay: 30 + index * 22, easing: "cubic-bezier(.16, 1, .3, 1)", fill: "backwards" });
      });
    }
    utilityButton.classList.add("panel-open");
    clearInterval(gallery.clock);
    gallery.clock = setInterval(refreshAgentPanel, 1000);
    hideAgentView({ keepRun: true });
    // From the keyboard, focus goes to the first picture; with the mouse the
    // page itself takes it, so Escape works without drawing a focus ring.
    if (keyboard) (galleryGrid.querySelector(".agent-tile-open") || galleryClose).focus({ preventScroll: true });
    else agentPanel.focus({ preventScroll: true });
  }

  function hideAgentPanel() {
    if (agentPanel.hidden) return;
    clearInterval(gallery.clock);
    clearTimeout(gallery.timer);
    gallery.timer = 0;
    utilityButton.classList.remove("panel-open");
    const done = () => { agentPanel.hidden = true; };
    if (animationsAllowed()) {
      agentPanel.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, easing: "cubic-bezier(.42, 0, 1, 1)" }).finished.then(done, done);
    } else done();
    if (agentPanel.contains(document.activeElement)) (gallery.opener?.isConnected ? gallery.opener : utilityButton).focus({ preventScroll: true });
  }

  galleryClose.addEventListener("click", hideAgentPanel);
  galleryLiveSwitch.addEventListener("click", () => {
    const next = !agentViewEnabled();
    Services.prefs.setBoolPref(PREF_AGENT_VIEW, next);
    galleryLiveSwitch.setAttribute("aria-checked", String(next));
    if (!next) hideAgentView();
  });
  galleryCloseAll.addEventListener("click", () => {
    const tabs = agentTabs();
    closeAgentTabs(tabs);
    showToast(`${tabs.length} agent tabs closed`, { label: localize("Undo"), run: () => {
      state.bypassLimit = true;
      try { for (let i = 0; i < tabs.length; i++) { const tab = SessionStore.undoCloseTab(window, 0); if (tab) adoptAgentTab(tab); } } finally { state.bypassLimit = false; }
    } });
  });
  galleryStop.addEventListener("click", () => {
    hideAgentPanel();
    lazy.StillAgent.disconnectAll().catch(console.error);
    showToast("Agent access stopped. Agents can connect again when you start one.");
  });
  agentPanel.addEventListener("keydown", (event) => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); hideAgentPanel(); }
  });

  // Kept for the places that update the agent's tabs: the gallery, when open.
  function renderAgentChips() {
    renderAgentDock();
    if (!agentPanel.hidden) renderAgentPanel();
  }

  // While the agent works the mark turns; when it stops, the turn eases on
  // to the next resting angle instead of snapping back.
  // ------------------------------------------------------------ settings
  // A page of its own under the bar, like the agent gallery: what the
  // utility button switches between, appearance, search, agents, slots and
  // imports. Every change applies at once; there is nothing to save.

  const settingsPage = h("section", { id: "still-settings", class: "still-page", hidden: true, role: "dialog", "aria-label": localize("Settings"), tabindex: "-1" });
  const settingsBody = h("div", { class: "settings-body" });
  const settingsClose = h("button", { type: "button", class: "agent-gallery-close", title: "Close (Esc)", "aria-label": localize("Close settings") }, pageCloseGlyph());
  settingsPage.append(h("div", { class: "agent-gallery-scroll" }, h("div", { class: "settings-column" },
    h("header", { class: "agent-gallery-head" },
      h("div", { class: "agent-gallery-heading" }, h("h2", { class: "agent-gallery-title", text: localize("Settings") }),
        null),
      h("div", { class: "agent-gallery-actions" }, settingsClose)),
    settingsBody)));
  chrome.before(settingsPage);

  // What a press of the tool button does in each mode, in one line.
  const MODE_NOTES = {
    downloads: localize("Files you downloaded"),
    agents: localize("Tabs agents work in, live"),
    history: localize("Pages you visited"),
    bookmarks: localize("Bookmark this page, open saved ones"),
    settings: localize("This page. It stays on the button, so it is always in reach"),
    chat: localize("Ask an agent beside the page. Ctrl+E opens it anyway"),
    permissions: localize("Camera, microphone and more for this site"),
    browser: localize("Import sign-ins, history and bookmarks"),
    theme: localize("Each press switches to the next theme"),
    original: localize("Shows this site as it normally looks, or in your theme again"),
    tabdock: localize("Each press turns sliding pages from the dock on or off")
  };

  function settingSwitch(label, note, on, onChange) {
    const knob = h("span", { class: "st-switch", "aria-hidden": "true" }, h("span", { class: "st-switch-knob" }));
    const row = h("button", { type: "button", class: "settings-row", role: "switch", "aria-checked": String(Boolean(on)) },
      h("span", { class: "settings-copy" }, h("strong", { text: label }), note ? h("small", { text: note }) : null), knob);
    row.addEventListener("click", () => {
      const next = row.getAttribute("aria-checked") !== "true";
      row.setAttribute("aria-checked", String(next));
      onChange(next, row);
    });
    return row;
  }


  // The warning before agents are let in, opened under the switch: what an
  // agent you allow can do as you, then Not now and Allow. Nothing changes
  // until Allow; Esc and Not now close it.
  function agentConsent() {
    const allow = h("button", { type: "button", class: "settings-pill primary", text: localize("Allow agents") });
    const cancel = h("button", { type: "button", class: "settings-pill", text: localize("Not now") });
    const node = h("div", { class: "settings-row agent-consent", hidden: true, role: "group", "aria-label": localize("Before agents can use Still") },
      h("p", { class: "agent-consent-lead", text: localize("An agent you allow acts as you in Still. It can:") }),
      h("ul", { class: "agent-consent-list" },
        h("li", { text: localize("Use the sites you are signed in to, like your mail and accounts") }),
        h("li", { text: localize("Click, type and send forms, also purchases and messages") }),
        h("li", { text: localize("Read every page it opens, and see the slots you have open") }),
        h("li", { text: localize("Sign in with your saved passwords, without seeing them") })),
      h("p", { class: "agent-consent-foot", text: localize("Each agent asks you once before it starts. Turn this off to stop them all at once.") }),
      h("div", { class: "agent-consent-actions" }, cancel, allow));
    const consent = {
      node,
      onAllow: null,
      onCancel: null,
      open(row) {
        row?.setAttribute("aria-expanded", "true");
        consent.row = row;
        if (!node.hidden) return;
        node.hidden = false;
        if (animationsAllowed()) node.animate([{ opacity: 0, translate: "0 -6px" }, { opacity: 1, translate: "0 0" }], { duration: 220, easing: "cubic-bezier(0, 0, .58, 1)" });
        allow.focus({ preventScroll: true });
        requestAnimationFrame(() => node.scrollIntoView({ block: "nearest", behavior: animationsAllowed() ? "smooth" : "instant" }));
      },
      close() {
        consent.row?.setAttribute("aria-expanded", "false");
        node.hidden = true;
      }
    };
    allow.addEventListener("click", () => { consent.close(); consent.onAllow?.(); });
    cancel.addEventListener("click", () => { consent.close(); consent.onCancel?.(); });
    node.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      consent.close();
      consent.onCancel?.();
    });
    return consent;
  }

  // Ad blocking is uBlock Origin, the signed release from addons.mozilla.org,
  // installed the first time it is switched on and kept up to date there.
  const AD_BLOCK_ID = "uBlock0@raymondhill.net";
  const AD_BLOCK_URL = "https://addons.mozilla.org/firefox/downloads/latest/ublock-origin/latest.xpi";
  async function adBlockAddon() {
    try {
      const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
      return await AddonManager.getAddonByID(AD_BLOCK_ID);
    } catch { return null; }
  }
  async function setAdBlock(on, row) {
    try {
      const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
      let addon = await AddonManager.getAddonByID(AD_BLOCK_ID);
      if (on && !addon) {
        showToast("Adding uBlock Origin…", null, 20000);
        const install = await AddonManager.getInstallForURL(AD_BLOCK_URL, { telemetryInfo: { source: "still-settings" } });
        addon = await install.install();
      }
      if (!addon) return;
      if (on) await addon.enable(); else await addon.disable();
      showToast(on ? "Ads are blocked from now on" : "Ads are no longer blocked");
    } catch (error) {
      console.error(error);
      row?.setAttribute("aria-checked", String(!on));
      showToast(on ? "Could not add uBlock Origin. Check the connection and try again." : "Could not turn off ad blocking.");
    }
  }

  function settingAction(label, note, onClick) {
    const row = h("button", { type: "button", class: "settings-row action" },
      h("span", { class: "settings-copy" }, h("strong", { text: label }), note ? h("small", { text: note }) : null),
      icon("chevron-right", "settings-chevron"));
    row.addEventListener("click", onClick);
    return row;
  }


  // A fact about how a feature works: a label and its value, often a
  // command or address in monospace, with an optional copy button.
  function settingInfo(label, value, { mono = false, copy = false, note = "" } = {}) {
    const valueNode = h("span", { class: `settings-value${mono ? " mono" : ""}`, text: value });
    const row = h("div", { class: "settings-row info" },
      h("span", { class: "settings-copy" }, h("strong", { text: label }), note ? h("small", { text: note }) : null),
      h("span", { class: "settings-value-wrap" }, valueNode));
    if (copy) {
      const button = h("button", { type: "button", class: "settings-mini", text: localize("Copy") });
      button.addEventListener("click", () => {
        try { Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString(value); } catch {}
        button.textContent = localize("Copied");
        setTimeout(() => { button.textContent = localize("Copy"); }, 1400);
      });
      row.querySelector(".settings-value-wrap").append(button);
    }
    row.stillValue = valueNode;
    return row;
  }

  function hostOfUrl(url) {
    try { return new URL(url).host; } catch { return url; }
  }

  // Ask the summary endpoint for one token: proves it answers and names the
  // model behind it, with how long the answer took.
  async function checkSummaryModel(endpoint) {
    const started = performance.now();
    const response = await fetch(new URL("v1/chat/completions", endpoint), {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-GridAPI-Project": "Still", "X-GridAPI-Title": "Settings check" },
      body: JSON.stringify({ messages: [{ role: "user", content: "Reply with OK." }], max_tokens: 1 }),
      signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) throw new Error(`error ${response.status}`);
    const data = await response.json();
    return { model: data.model || "unknown model", seconds: (performance.now() - started) / 1000 };
  }

  // ------------------------------------------------ the tool button's wheel
  // The tool button in the bar does one thing at a time, and scrolling it
  // turns to the next thing on its wheel. Settings shows that wheel as it
  // is: the modes on it as round buttons, left to right in scroll order,
  // and the rest resting on a shelf below. Drag one to reorder it or to
  // move it between the two; click a shelf one to add it, a wheel one to
  // put it on the button now, its minus to take it off. Keyboard: arrows
  // move along, Alt+arrows move the mode, Delete takes it off, Enter picks
  // or adds. The tiles glide on the slot springs, so nothing jumps.
  const WHEEL_HINT = localize("Scroll the tool button to go through these, left to right. Drag to reorder.");

  function buttonWheel() {
    const track = h("div", { class: "wheel-track", role: "group", "aria-label": localize("On the tool button, in scroll order") });
    const shelf = h("div", { class: "wheel-track shelf", role: "group", "aria-label": localize("Not on the tool button") });
    const shelfEmpty = h("div", { class: "wheel-empty", text: localize("Everything is on the button") });
    const caption = h("p", { class: "wheel-caption" });
    const shelfArea = h("div", { class: "wheel-shelf" }, h("div", { class: "wheel-label", text: localize("Not on the button. Click one to add it") }), shelf, shelfEmpty);
    const editor = h("div", { class: "wheel-editor" }, track, caption, shelfArea);
    const tiles = new Map();
    const motion = new Map();
    let frame = 0;
    let at = 0;
    let pending = null;
    let drag = null;
    let suppressClick = false;

    const nameOf = (mode) => utilityMeta[mode].label.replace(/ \(.*\)$/, "");
    const onWheel = (tile) => tile.parentNode === track;
    const wheelOrder = () => [...track.children].map((tile) => tile.dataset.mode);
    const position = (mode) => {
      const order = activeUtilityModes();
      return `${order.indexOf(mode) + 1} of ${order.length}`;
    };

    // What was just done stays readable a moment, even as tiles glide
    // under a resting pointer.
    let heldUntil = 0;
    function say(text, { announce = false } = {}) {
      if (announce) { slotLive.textContent = text; heldUntil = performance.now() + 1600; }
      else if (performance.now() < heldUntil) return;
      if (caption.textContent === text) return;
      caption.textContent = text;
      if (animationsAllowed()) caption.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 130, easing: "cubic-bezier(0, 0, .58, 1)" });
    }
    const describe = (mode) => say(mode ? `${nameOf(mode)}: ${MODE_NOTES[mode]}` : WHEEL_HINT);
    const hovered = (mode) => { if (!drag) describe(mode); };

    function paint() {
      const order = activeUtilityModes();
      for (const [mode, tile] of tiles) {
        const on = onWheel(tile);
        const current = on && mode === state.utilityMode;
        tile.classList.toggle("on", on);
        tile.classList.toggle("current", current);
        if (current) tile.setAttribute("aria-current", "true"); else tile.removeAttribute("aria-current");
        tile.setAttribute("aria-label", on
          ? `${nameOf(mode)}, ${order.indexOf(mode) + 1} of ${order.length} on the button${current ? ", showing now" : ""}`
          : `Add ${nameOf(mode)} to the button`);
      }
    }

    // Layout positions, free of the glide's translate and the lean.
    const spot = (tile) => ({ x: tile.offsetLeft, y: tile.offsetTop });

    // Puts the tiles in the given wheel order (the rest on the shelf, in
    // their usual order). Each keeps its place on screen and glides from
    // there to its new spot.
    function arrange(order) {
      const before = new Map([...tiles].map(([mode, tile]) => [mode, spot(tile)]));
      const focused = document.activeElement;
      track.replaceChildren(...order.map((mode) => tiles.get(mode)));
      const off = utilityModes.filter((mode) => !order.includes(mode)).map((mode) => tiles.get(mode));
      shelf.replaceChildren(...off);
      shelfEmpty.hidden = off.length > 0;
      if (focused?.classList?.contains("wheel-tile") && document.activeElement !== focused) focused.focus({ preventScroll: true });
      for (const [mode, tile] of tiles) {
        const was = before.get(mode);
        const now = spot(tile);
        const m = motionFor(mode);
        m.x += was.x - now.x;
        m.y += was.y - now.y;
        if (drag?.mode !== mode) m.spring = ROOM_SPRING;
      }
      paint();
      kick();
    }

    function commit(order) {
      setUtilityModes(order);
      arrange(activeUtilityModes());
    }

    function pick(mode) {
      if (state.utilityMode !== mode) {
        state.utilityMode = mode;
        Services.prefs.setStringPref(PREF_UTILITY, mode);
        renderUtilityButton({ animate: true });
        paint();
      }
      say(`The button shows ${nameOf(mode)} now. Scroll it to switch.`, { announce: true });
    }

    function add(mode, index = Infinity) {
      const order = activeUtilityModes().filter((each) => each !== mode);
      order.splice(Math.min(index, order.length), 0, mode);
      commit(order);
      say(`${nameOf(mode)} is on the button, ${position(mode)}`, { announce: true });
    }

    function remove(mode) {
      if (mode === "settings") { say(MODE_NOTES.settings, { announce: true }); return; }
      const tile = tiles.get(mode);
      const hadFocus = document.activeElement === tile;
      const index = wheelOrder().indexOf(mode);
      commit(activeUtilityModes().filter((each) => each !== mode));
      // Focus stays on the wheel, on the one that took its place.
      if (hadFocus) track.children[Math.min(index, track.children.length - 1)]?.focus({ preventScroll: true });
      showToast(localize("Removed") + ": " + nameOf(mode), { label: localize("Undo"), run: () => {
        if (!activeUtilityModes().includes(mode)) add(mode, index);
      } });
    }

    function shift(mode, by) {
      const order = wheelOrder();
      const from = order.indexOf(mode);
      const to = clamp(from + by, 0, order.length - 1);
      if (from === to) return;
      order.splice(from, 1);
      order.splice(to, 0, mode);
      commit(order);
      say(`${nameOf(mode)} moved to ${position(mode)}`, { announce: true });
    }

    // ---- glide: the slot springs, stepped in small fixed steps
    function motionFor(mode) {
      let m = motion.get(mode);
      if (!m) motion.set(mode, m = { x: 0, y: 0, vx: 0, vy: 0, tx: 0, ty: 0, rot: 0, vr: 0, lean: 0, spring: ROOM_SPRING });
      return m;
    }
    function kick() {
      if (frame) return;
      at = performance.now();
      frame = window.requestAnimationFrame(step);
    }
    function step(now) {
      frame = 0;
      if (!editor.isConnected) { motion.clear(); return; }
      const elapsed = Math.min(0.05, Math.max(0, (now - at) / 1000));
      at = now;
      const instant = !animationsAllowed();
      let busy = false;
      for (const [mode, m] of motion) {
        const held = drag?.mode === mode;
        const spring = held ? FOLLOW_SPRING : m.spring;
        if (instant) {
          m.x = m.tx; m.y = m.ty; m.vx = m.vy = m.rot = m.vr = 0;
        } else {
          let left = elapsed;
          while (left > 0) {
            const dt = Math.min(left, 1 / 240);
            left -= dt;
            [m.x, m.vx] = springStep(m.x, m.vx, m.tx, spring, dt);
            [m.y, m.vy] = springStep(m.y, m.vy, m.ty, spring, dt);
            [m.rot, m.vr] = springStep(m.rot, m.vr, held ? m.lean : 0, LEAN_SPRING, dt);
          }
        }
        const resting = !held && Math.abs(m.x - m.tx) < 0.3 && Math.abs(m.y - m.ty) < 0.3
          && Math.abs(m.vx) + Math.abs(m.vy) < 8 && Math.abs(m.rot) < 0.05;
        if (resting) { m.x = m.tx; m.y = m.ty; m.vx = m.vy = m.rot = m.vr = 0; } else busy = true;
        const tile = tiles.get(mode);
        tile.style.translate = m.x || m.y ? `${m.x.toFixed(2)}px ${m.y.toFixed(2)}px` : "";
        tile.style.rotate = m.rot ? `${m.rot.toFixed(2)}deg` : "";
      }
      if (busy) frame = window.requestAnimationFrame(step);
    }

    // ---- drag: lift past 5 px, follow the pointer, the others make room
    // The pointer is followed through the window, and captured by the
    // editor (which stays put while tiles move between rows) once lifted.
    const ended = (event) => release(event);
    const cancelled = (event) => release(event, true);
    function listen(on) {
      const method = on ? "addEventListener" : "removeEventListener";
      window[method]("pointermove", follow, true);
      window[method]("pointerup", ended, true);
      window[method]("pointercancel", cancelled, true);
    }
    function press(event, mode, tile) {
      if (event.button !== 0 || pending) return;
      pending = { mode, tile, id: event.pointerId, x0: event.clientX, y0: event.clientY };
      listen(true);
    }

    function follow(event) {
      if (!pending || event.pointerId !== pending.id) return;
      if (!drag) {
        if (Math.hypot(event.clientX - pending.x0, event.clientY - pending.y0) < 5) return;
        const box = editor.getBoundingClientRect();
        const here = spot(pending.tile);
        const m = motionFor(pending.mode);
        drag = { ...pending, grabX: pending.x0 - box.left - here.x - m.x, grabY: pending.y0 - box.top - here.y - m.y,
          lastX: event.clientX, lastAt: event.timeStamp };
        pending.tile.classList.add("lifted");
        editor.classList.add("dragging");
        try { editor.setPointerCapture(pending.id); } catch {}
        describe(drag.mode);
      }
      const dt = Math.max(8, event.timeStamp - drag.lastAt);
      const speed = (event.clientX - drag.lastX) / dt;          // px per ms
      drag.lastX = event.clientX;
      drag.lastAt = event.timeStamp;
      drag.px = event.clientX;
      drag.py = event.clientY;
      motionFor(drag.mode).lean = clamp(speed * 4, -6, 6);
      relocate();
      aim();
      kick();
    }

    // Where the held tile would land: on the wheel among the others (by
    // its centre, row by row), or on the shelf below the caption.
    function relocate() {
      const box = editor.getBoundingClientRect();
      const tile = drag.tile;
      const cx = drag.px - box.left - drag.grabX + tile.offsetWidth / 2;
      const cy = drag.py - box.top - drag.grabY + tile.offsetHeight / 2;
      const split = shelfArea.offsetTop;
      const toShelf = drag.mode !== "settings" && cy > split;
      const order = wheelOrder().filter((mode) => mode !== drag.mode);
      if (!toShelf) {
        const others = [...track.children].filter((each) => each !== tile);
        let index = others.findIndex((each) => {
          const half = each.offsetHeight / 2;
          const ey = each.offsetTop + half;
          return cy < ey - half || (Math.abs(cy - ey) <= half && cx < each.offsetLeft + each.offsetWidth / 2);
        });
        if (index < 0) index = others.length;
        order.splice(index, 0, drag.mode);
      }
      if (order.join() !== wheelOrder().join()) arrange(order);
    }

    function aim() {
      const box = editor.getBoundingClientRect();
      const here = spot(drag.tile);
      const m = motionFor(drag.mode);
      m.tx = drag.px - box.left - drag.grabX - here.x;
      m.ty = drag.py - box.top - drag.grabY - here.y;
    }

    function release(event, cancelled = false) {
      if (!pending || (event && event.pointerId !== pending.id)) return;
      const held = drag;
      pending = null;
      drag = null;
      listen(false);
      if (!held) return;
      suppressClick = true;
      setTimeout(() => { suppressClick = false; }, 0);
      held.tile.classList.remove("lifted");
      editor.classList.remove("dragging");
      try { editor.releasePointerCapture(held.id); } catch {}
      const m = motionFor(held.mode);
      m.tx = 0; m.ty = 0; m.lean = 0; m.spring = DROP_SPRING;
      const before = activeUtilityModes();
      const order = wheelOrder();
      if (cancelled || order.join() === before.join()) { arrange(before); return; }
      setUtilityModes(order);
      arrange(activeUtilityModes());
      const name = nameOf(held.mode);
      const nowOn = order.includes(held.mode);
      say(!nowOn ? `${name} is off the button`
        : before.includes(held.mode) ? `${name} moved to ${position(held.mode)}` : `${name} is on the button, ${position(held.mode)}`, { announce: true });
    }

    function keys(event, mode, tile) {
      if (event.key === "Escape" && drag) { event.preventDefault(); event.stopPropagation(); release(null, true); return; }
      const along = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
      if (along && event.altKey) {
        if (!onWheel(tile)) return;
        event.preventDefault();
        shift(mode, along);
        return;
      }
      if (along) {
        event.preventDefault();
        const list = [...tile.parentNode.children];
        list[clamp(list.indexOf(tile) + along, 0, list.length - 1)]?.focus();
        return;
      }
      if ((event.key === "Delete" || event.key === "Backspace") && onWheel(tile)) { event.preventDefault(); remove(mode); }
    }

    function makeTile(mode) {
      const meta = utilityMeta[mode];
      const badge = mode === "settings" ? null : h("span", { class: "wheel-badge", "aria-hidden": "true" },
        icon("plus", "", ["wheel-badge-v"]));
      const tile = h("button", { type: "button", class: "wheel-tile", "data-mode": mode },
        h("span", { class: "wheel-disc" }, icon(meta.icon, meta.className || "", meta.parts), badge),
        h("span", { class: "wheel-name", text: nameOf(mode) }));
      tile.addEventListener("pointerenter", () => hovered(mode));
      tile.addEventListener("focus", () => hovered(mode));
      tile.addEventListener("click", (event) => {
        if (suppressClick) { suppressClick = false; return; }
        if (!onWheel(tile)) add(mode);
        else if (event.detail > 0 && event.target.closest?.(".wheel-badge")) remove(mode);
        else pick(mode);
      });
      tile.addEventListener("keydown", (event) => keys(event, mode, tile));
      tile.addEventListener("pointerdown", (event) => press(event, mode, tile));
      tiles.set(mode, tile);
    }

    for (const mode of utilityModes) makeTile(mode);
    editor.addEventListener("pointerleave", () => hovered(null));
    editor.addEventListener("lostpointercapture", (event) => { if (drag?.id === event.pointerId) release(event); });
    describe(null);
    arrange(activeUtilityModes());
    return editor;
  }

  // Bare logos in a row. The others rest grey and faint; the chosen one is
  // in full color, its name beneath. "+" adds your own; a custom one can be
  // removed from under its name.
  function logoRow(label, items, value, { onPick, onAdd, onRemove, small = false } = {}) {
    const wrap = h("div", { class: `logo-picker${small ? " small" : ""}` });
    const row = h("div", { class: "logo-row", role: "radiogroup", "aria-label": label });
    const caption = h("div", { class: "logo-caption" });
    let chosen = value;
    let adding = false;
    let add = null;
    const paint = (id) => {
      const item = items.find((candidate) => candidate.id === id);
      const label = h("span", { class: "logo-caption-inner" }, h("span", { text: id === "__add" ? localize("Add your own") : item?.name || "" }));
      caption.replaceChildren(label);
      // The name glides to sit centred under the chosen logo.
      const place = () => {
        const marked = row.querySelector('.logo-pick[aria-checked="true"], .logo-add.active');
        if (!marked || !label.isConnected) return;
        const box = marked.getBoundingClientRect();
        const center = box.left + box.width / 2 - caption.getBoundingClientRect().left;
        const x = Math.max(0, Math.min(center - label.offsetWidth / 2, caption.clientWidth - label.offsetWidth));
        caption.style.setProperty("--caption-x", `${Math.round(x)}px`);
      };
      requestAnimationFrame(place);
      if (item?.custom && onRemove) {
        const remove = h("button", { type: "button", class: "logo-remove", text: localize("Remove") });
        remove.addEventListener("click", () => onRemove(item.id));
        label.append(remove);
      }
    };
    for (const item of items) {
      const logo = item.node || (item.logo ? h("img", { src: item.logo, alt: "" }) : null);
      const button = h("button", { type: "button", class: "logo-pick", role: "radio", "aria-checked": String(item.id === value), title: item.name, "aria-label": item.name, "data-id": item.id },
        logo || h("span", { class: "logo-letter", text: (item.name || "?")[0].toUpperCase() }));
      logo?.addEventListener?.("error", () => logo.replaceWith(h("span", { class: "logo-letter", text: (item.name || "?")[0].toUpperCase() })), { once: true });
      button.addEventListener("click", () => {
        // While adding, any logo (even the one chosen before) leaves the
        // form and shows that choice again.
        if (button.getAttribute("aria-checked") === "true" && !adding) return;
        const wasAdding = adding;
        stopAdding();
        for (const other of row.querySelectorAll(".logo-pick")) other.setAttribute("aria-checked", String(other === button));
        paint(item.id);
        if (item.id !== chosen || wasAdding) { chosen = item.id; onPick?.(item.id); }
      });
      row.append(button);
    }
    function stopAdding() {
      adding = false;
      add?.classList.remove("active");
      add?.setAttribute("aria-pressed", "false");
    }
    // "+" becomes the marked one while its form is open; Cancel (restore)
    // puts the earlier choice back.
    const restore = () => {
      stopAdding();
      for (const other of row.querySelectorAll(".logo-pick")) other.setAttribute("aria-checked", String(other.dataset.id === chosen));
      paint(chosen);
    };
    if (onAdd) {
      add = h("button", { type: "button", class: "logo-add", title: localize("Add your own"), "aria-pressed": "false", "aria-label": `Add your own ${label.toLowerCase()}` },
        icon("plus"));
      add.addEventListener("click", () => {
        if (adding) { restore(); onPick?.(chosen); return; }
        adding = true;
        add.classList.add("active");
        add.setAttribute("aria-pressed", "true");
        for (const other of row.querySelectorAll(".logo-pick")) other.setAttribute("aria-checked", "false");
        paint("__add");
        onAdd(add, restore);
      });
      row.append(add);
    }
    paint(value);
    wrap.append(row, caption);
    return wrap;
  }

  // A small inline form for adding a custom engine or provider.
  function addForm(fields, onSave, onCancel) {
    const inputs = fields.map((field) => h("input", { class: "settings-field", type: field.type || "text", placeholder: field.placeholder || "",
      value: field.value || "", spellcheck: "false", "aria-label": field.label }));
    const save = h("button", { type: "button", class: "settings-mini strong", text: localize("Add") });
    const cancel = h("button", { type: "button", class: "settings-mini", text: localize("Cancel") });
    const form = h("div", { class: "logo-form" }, ...inputs, h("span", { class: "logo-form-actions" }, cancel, save));
    save.addEventListener("click", () => {
      const values = inputs.map((input) => input.value.trim());
      const problem = onSave(values);
      if (problem) { inputs[problem.index ?? 0].setAttribute("aria-invalid", "true"); inputs[problem.index ?? 0].focus(); }
    });
    cancel.addEventListener("click", onCancel);
    for (const input of inputs) input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") { event.preventDefault(); save.click(); }
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onCancel(); }
      input.removeAttribute("aria-invalid");
    });
    setTimeout(() => inputs[0]?.focus(), 0);
    if (animationsAllowed()) form.animate([{ opacity: 0, transform: "translateY(-4px)" }, { opacity: 1, transform: "none" }], { duration: 200, easing: "cubic-bezier(0, 0, .58, 1)" });
    return form;
  }

  function choiceSelect(label, choice, saved, onChange) {
    const select = h("select", { class: "settings-select", "aria-label": label });
    for (const item of choice.values) select.append(h("option", { value: item.value, text: item.name }));
    select.value = choice.values.some((item) => item.value === saved) ? saved : choice.value;
    select.addEventListener("change", () => onChange(select.value));
    return h("label", { class: "settings-row info" }, h("span", { class: "settings-copy" }, h("strong", { text: label })), select);
  }

  const LOGO = (file) => `resource://still/logos/${file}`;
  const AGENT_LOGOS = { codex: LOGO("openai.svg"), claude: LOGO("claude.svg"), t3: LOGO("t3.png"), gemini: LOGO("gemini.svg"),
    antigravity: LOGO("antigravity.svg"), opencode: LOGO("opencode.svg"), qwen: LOGO("qwen.svg") };
  // T3 Code's providers. T3 numbers further instances of one provider
  // (codex_2, claudeAgent_2), so the logo goes by the provider itself.
  // Grok, Kiro and Pi have no free mark yet and show their initial.
  const HARNESS_LOGOS = { codex: AGENT_LOGOS.codex, claudeAgent: AGENT_LOGOS.claude, antigravity: AGENT_LOGOS.antigravity, gemini: AGENT_LOGOS.gemini,
    opencode: AGENT_LOGOS.opencode, cursor: LOGO("cursor.svg"), qwen: AGENT_LOGOS.qwen };
  const harnessLogo = (id) => HARNESS_LOGOS[String(id).replace(/_\d+$/, "")] || "";

  // A choice of two where one is the plain default (off/on, Standard/Fast)
  // reads better as a switch, named after what turning it on does.
  function switchPair(choice) {
    if (choice.values.length !== 2) return null;
    const [a, b] = choice.values;
    const offWord = /^(off|false|default|standard)$/i;
    const off = offWord.test(a.value) || a.isDefault ? a : offWord.test(b.value) || b.isDefault ? b : null;
    if (!off) return null;
    const on = off === a ? b : a;
    const plain = /^(on|true)$/i.test(on.value);
    const label = plain ? choice.name : /fast|priority/i.test(`${on.value} ${on.name}`) ? "Fast mode" : on.name;
    return { on: on.value, off: off.value, label, note: on.description || choice.description || "" };
  }

  // A level's short name for its segment ("Extra high" is "XHigh"), the
  // same words as the side chat's.
  function effortShort(name) {
    return name.replace(/^extra[\s-]*high$/i, "XHigh").replace(/^ultra\s*think$/i, "Ultra").replace(/^minimal$/i, "Min")
      .replace(/^maximum$/i, "Max").replace(/^(\w+)\s+(\w+)$/, (whole, a) => whole.length > 7 ? a : whole);
  }

  // Reasoning as a meter of rising steps that is also the slider: one step
  // per level, taller as effort grows, the level names under their steps.
  // Press, drag or click anywhere on it; Left/Right, Home and End. Hovering
  // shows where a click would take it. Steps fill from the foot one after
  // another and empty from the top down, so a choice reads as effort
  // rising or settling (still-window.css, "Reasoning"). The side chat uses
  // the same meter (window.StillChrome.effortMeter).
  // "Ultrathink" is Max asked for in the prompt, so it stays off the scale
  // unless it is the level in use.
  function effortLevels(values, current) {
    return values.filter((item) => !/ultra\s*think/i.test(`${item.value} ${item.name}`) || item.value === current);
  }
  function effortMeter({ label, values, value, onChange, onShow }) {
    const count = values.length;
    const full = (item) => item.name.replace(/^Default.*$/i, "Auto");
    let index = Math.max(0, values.findIndex((item) => item.value === value));
    let committed = index;
    let dragging = false;
    const steps = values.map((item, i) => h("span", { class: "effort-step", style: `--i: ${i}` }, h("i")));
    const words = values.map((item) => h("span", { class: "effort-word", title: full(item), text: effortShort(full(item)) }));
    const meter = h("div", {
      class: "effort-meter", role: "slider", tabindex: "0", "aria-label": label,
      "aria-valuemin": "0", "aria-valuemax": String(count - 1), style: `--n: ${count}; --last: ${Math.max(1, count - 1)}`
    }, h("div", { class: "effort-steps", "aria-hidden": "true" }, ...steps), h("div", { class: "effort-words", "aria-hidden": "true" }, ...words));
    const paint = (to, from) => {
      steps.forEach((step, i) => {
        const lit = i <= to;
        if (step.classList.contains("lit") !== lit) step.style.setProperty("--delay", `${Math.max(0, lit ? i - from - 1 : from - i) * 34}ms`);
        step.classList.toggle("lit", lit);
      });
      words.forEach((word, i) => word.classList.toggle("on", i === to));
      meter.setAttribute("aria-valuenow", String(to));
      meter.setAttribute("aria-valuetext", full(values[to]));
      onShow?.(values[to], full(values[to]), effortShort(full(values[to])));
    };
    const select = (i) => { if (i === index) return; const from = index; index = i; paint(i, from); };
    const commit = () => { if (index !== committed) { committed = index; onChange(values[index].value); } };
    const levelAt = (event) => {
      const box = meter.getBoundingClientRect();
      return Math.max(0, Math.min(count - 1, Math.floor(((event.clientX - box.left) / Math.max(1, box.width)) * count)));
    };
    const preview = (to) => {
      steps.forEach((step, i) => step.classList.toggle("ghost", to !== null && i > index && i <= to));
      words.forEach((word, i) => word.classList.toggle("ghost", to !== null && i === to && i !== index));
    };
    meter.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      meter.focus({ focusVisible: false });
      meter.setPointerCapture(event.pointerId);
      dragging = true;
      preview(null);
      select(levelAt(event));
    });
    meter.addEventListener("pointermove", (event) => { if (dragging) select(levelAt(event)); else preview(levelAt(event)); });
    const release = () => { if (!dragging) return; dragging = false; commit(); };
    meter.addEventListener("pointerup", release);
    meter.addEventListener("pointercancel", release);
    meter.addEventListener("lostpointercapture", release);
    meter.addEventListener("pointerleave", () => { if (!dragging) preview(null); });
    meter.addEventListener("keydown", (event) => {
      const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
      const jump = event.key === "Home" ? 0 : event.key === "End" ? count - 1 : null;
      if (step === undefined && jump === null) return;
      event.preventDefault();
      event.stopPropagation();
      select(jump ?? Math.max(0, Math.min(count - 1, index + step)));
      commit();
    });
    // The steps rise in turn when the meter first shows.
    paint(index, -1);
    return {
      node: meter,
      set(next) {
        const i = values.findIndex((item) => item.value === next);
        if (i >= 0 && !dragging) { select(i); committed = i; }
      }
    };
  }
  // What a level does, for harnesses that do not say (T3's don't).
  const EFFORT_NOTES = {
    minimal: "Answers at once, barely thinks.",
    low: "Quick answers for simple asks.",
    medium: "Thinks when it helps. A good default.",
    high: "Thinks things through before acting.",
    xhigh: "Thinks longer on hard problems.",
    max: "Thinks as long as it needs. The slowest."
  };
  const effortNote = (item) => item.description
    || EFFORT_NOTES[String(item.value).toLowerCase().replace(/[\s_-]+/g, "").replace(/^extrahigh$/, "xhigh").replace(/^maximum$/, "max")] || "";
  // Settings' row: the label and what the level does on the left, the
  // meter on the right.
  function effortRow(label, choice, value, onChange) {
    const note = h("small", { class: "effort-note" });
    const meter = effortMeter({
      label, values: effortLevels(choice.values, value), value, onChange,
      onShow: (item) => { note.textContent = effortNote(item); note.hidden = !note.textContent; }
    });
    return h("div", { class: "settings-row effort-row" },
      h("span", { class: "settings-copy" }, h("strong", { text: label }), note), meter.node);
  }

  // Models by class: the newest of each family (Opus, Sonnet, Sol, Luna...)
  // up front, in the harness's own order; older versions folded away.
  // Names without a version ("Default", "Opus") are the harness's own
  // pointers to the newest and stay up front.
  function versionOf(name) {
    const match = name.match(/(\d+(?:[.-]\d{1,2}(?!\d))*)/);
    if (!match || match[1].replace(/\D/g, "").length >= 6) return null;
    return match[1].split(/[.-]/).map(Number);
  }
  function sortModels(items, currentId) {
    const newer = (a, b) => { for (let i = 0; i < Math.max(a.length, b.length); i++) { const d = (a[i] || 0) - (b[i] || 0); if (d) return d > 0; } return false; };
    const families = new Map();
    const plain = [];
    for (const item of items) {
      const version = versionOf(item.name);
      if (!version) { plain.push(item); continue; }
      const family = item.name.replace(/\d{6,}/g, " ").replace(/(\d+(?:[.-]\d{1,2}(?!\d))*)/, " ").replace(/[-_\s]+/g, " ").trim().toLowerCase();
      const entry = families.get(family) || { members: [] };
      entry.members.push({ item, version });
      families.set(family, entry);
    }
    const main = [...plain];
    const older = [];
    const aliases = plain.map((item) => item.name.toLowerCase());
    for (const [family, { members }] of families) {
      const best = members.reduce((top, member) => (newer(member.version, top.version) ? member : top));
      const covered = aliases.some((alias) => alias.length > 2 && family.includes(alias.replace(/\s*\(.*\)$/, "")));
      for (const member of members) {
        if (member === best && !covered) main.push(member.item);
        else older.push(member.item);
      }
    }
    // What is chosen now always shows.
    const chosen = older.findIndex((item) => item.id === currentId);
    if (chosen >= 0) main.push(...older.splice(chosen, 1));
    older.sort((a, b) => (newer(versionOf(a.name) || [], versionOf(b.name) || []) ? -1 : 1));
    return { main, older };
  }

  // A popup menu in the manner of the system's own: it opens over its
  // button with the chosen item lined up where you clicked (long lists open
  // beneath and scroll to it), a soft highlight glides between items, the
  // chosen one carries a check. Items may have an icon and a second line.
  function iconSelect(label, items, value, onPick, { byClass = false } = {}) {
    let current = items.find((item) => item.id === value) || items[0];
    let showOlder = false;
    const face = h("span", { class: "icon-select-face" });
    const button = h("button", { type: "button", class: "icon-select", "aria-haspopup": "listbox", "aria-expanded": "false", "aria-label": label },
      face, icon("chevrons-up-down", "icon-select-chevron"));
    // The highlight lives inside the scrolling list, so it scrolls with the
    // items and never shows outside them.
    const highlight = h("span", { class: "icon-select-highlight", "aria-hidden": "true" });
    const list = h("div", { class: "icon-select-list", role: "listbox", "aria-label": label });
    const menu = h("div", { class: "icon-select-menu", hidden: true }, list);
    const optionsOf = () => [...list.querySelectorAll(".icon-select-option, .icon-select-more")];
    let pointer = null;
    const glyph = (item) => item.logo ? h("img", { src: item.logo, alt: "" })
      : item.logo === undefined ? null : h("span", { class: "logo-letter", text: item.name[0] });
    const paintFace = () => face.replaceChildren(...[glyph(current), h("span", { class: "icon-select-name", text: current.name })].filter(Boolean));
    const glide = (option) => {
      if (!option) { highlight.style.opacity = "0"; return; }
      highlight.style.opacity = "1";
      highlight.style.transform = `translateY(${option.offsetTop}px)`;
      highlight.style.height = `${option.offsetHeight}px`;
    };
    const close = () => {
      if (menu.hidden) return;
      button.setAttribute("aria-expanded", "false");
      document.removeEventListener("pointerdown", outside, true);
      const done = () => { menu.hidden = true; };
      if (animationsAllowed()) menu.animate([{ opacity: 1 }, { opacity: 0, transform: "scale(.98)" }], { duration: 110, easing: "cubic-bezier(.42, 0, 1, 1)" }).finished.then(done, done);
      else done();
    };
    const outside = (event) => { if (!menu.contains(event.target) && !button.contains(event.target)) close(); };
    const choose = (item) => {
      close();
      button.focus();
      if (item.id === current.id) return;
      current = item;
      paintFace();
      onPick(item.id);
    };
    const optionFor = (item) => {
      const option = h("button", { type: "button", class: "icon-select-option", role: "option", "aria-selected": String(item.id === current.id) },
        ...[glyph(item), h("span", { class: "icon-select-text" }, h("span", { class: "icon-select-name", text: item.name }),
          item.description ? h("small", { text: item.description }) : null),
        icon("check", "icon-select-check")].filter(Boolean));
      option.addEventListener("click", () => choose(item));
      option.addEventListener("pointerenter", () => glide(option));
      option.addEventListener("focus", () => glide(option));
      return option;
    };
    const fillList = () => {
      const { main, older } = byClass ? sortModels(items, current.id) : { main: items, older: [] };
      const nodes = [highlight, ...main.map(optionFor)];
      if (older.length) {
        const more = h("button", { type: "button", class: "icon-select-more", "aria-expanded": String(showOlder) },
          h("span", { text: `Older models (${older.length})` }), icon("chevron-down", "icon-select-more-chevron"));
        more.addEventListener("click", () => {
          showOlder = !showOlder;
          const top = list.scrollTop;
          fillList();
          list.scrollTop = top;
          list.querySelector(".icon-select-more")?.focus({ preventScroll: true });
        });
        more.addEventListener("pointerenter", () => glide(more));
        more.addEventListener("focus", () => glide(more));
        nodes.push(more);
        if (showOlder) nodes.push(...older.map((item) => { const option = optionFor(item); option.classList.add("older"); return option; }));
      }
      list.replaceChildren(...nodes);
    };
    const open = () => {
      fillList();
      menu.hidden = false;
      button.setAttribute("aria-expanded", "true");
      const chosen = list.querySelector('[aria-selected="true"]') || list.firstElementChild;
      // Short lists sit over the button, the chosen item where the button
      // is; long ones open beneath it, scrolled to the chosen item.
      const long = optionsOf().length > 7;
      menu.classList.toggle("below", long);
      if (long) {
        menu.style.top = `calc(100% + 6px)`;
        list.scrollTop = Math.max(0, chosen.offsetTop - list.clientHeight / 2 + chosen.offsetHeight / 2);
      } else {
        menu.style.top = `${button.offsetHeight / 2 - (chosen.offsetTop + chosen.offsetHeight / 2) - 5}px`;
      }
      menu.style.transformOrigin = `right ${chosen.offsetTop - list.scrollTop + chosen.offsetHeight / 2}px`;
      glide(chosen);
      if (animationsAllowed()) menu.animate([{ opacity: 0, transform: "scale(.96)" }, { opacity: 1, transform: "none" }], { duration: 170, easing: "cubic-bezier(.23, 1, .32, 1)" });
      chosen.focus({ preventScroll: true });
      document.addEventListener("pointerdown", outside, true);
    };
    button.addEventListener("click", () => (menu.hidden ? open() : close()));
    button.addEventListener("keydown", (event) => { if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); open(); } });
    // Scrolling under a still pointer: the highlight follows whatever item
    // is now beneath it.
    list.addEventListener("pointermove", (event) => { pointer = { x: event.clientX, y: event.clientY }; });
    list.addEventListener("scroll", () => {
      if (!pointer) return;
      const under = document.elementFromPoint(pointer.x, pointer.y)?.closest?.(".icon-select-option, .icon-select-more");
      glide(under && list.contains(under) ? under : null);
    });
    list.addEventListener("pointerleave", () => { pointer = null; glide(list.querySelector(".icon-select-option:focus, .icon-select-more:focus")); });
    menu.addEventListener("keydown", (event) => {
      const options = optionsOf();
      const at = options.indexOf(document.activeElement);
      if (event.key === "ArrowDown") { event.preventDefault(); options[Math.min(options.length - 1, at + 1)]?.focus(); }
      else if (event.key === "ArrowUp") { event.preventDefault(); options[Math.max(0, at - 1)]?.focus(); }
      else if (event.key === "Home") { event.preventDefault(); options[0]?.focus(); }
      else if (event.key === "End") { event.preventDefault(); options.at(-1)?.focus(); }
      else if (event.key === "Escape" || event.key === "Tab") { event.preventDefault(); event.stopPropagation(); close(); button.focus(); }
      else if (event.key.length === 1 && /\S/.test(event.key)) {
        const next = options.find((option, n) => n > at && option.textContent.toLowerCase().startsWith(event.key.toLowerCase()))
          || options.find((option) => option.textContent.toLowerCase().startsWith(event.key.toLowerCase()));
        next?.focus();
      }
    });
    paintFace();
    return h("div", { class: "settings-row info icon-select-row" },
      h("span", { class: "settings-copy" }, h("strong", { text: label })),
      h("span", { class: "icon-select-wrap" }, button, menu));
  }


  // Updates, the last group as in every Still app (StillUpdates.sys.mjs,
  // firefox/update.js): the version row (a tap checks now; a new build
  // shows what is new and Restart to update), Update by itself, and going
  // back to the previous version in a fold.
  function updatesGroup() {
    const { StillUpdates } = ChromeUtils.importESModule("resource://still/StillUpdates.sys.mjs");
    const updates = ChromeUtils.importESModule("resource://still/StillUpdateRow.sys.mjs");
    const versionRow = updates.versionRow(document);
    versionRow.classList.add("update-row");
    // What this version brought, from its release (what's new section).
    const whatsNewRow = settingAction(localize("What's new"), localize("What this version brought"), () => readWhatsNew().then(showWhatsNew));
    whatsNewRow.hidden = true;
    readWhatsNew().then((notes) => {
      if (!notes) return;
      whatsNewRow.querySelector(".settings-copy strong").textContent = localize("What's new in") + " " + notes.version;
      whatsNewRow.hidden = false;
    });
    const autoRow = settingSwitch(localize("Update by itself"), localize("Installs while you are away, never mid use"), true, (on) => {
      StillUpdates.setAuto(on).then(render, failed);
    });
    const back = settingAction(localize("Go back to the previous version"), "", () => {
      StillUpdates.rollback().then((status) => {
        render(status);
        showToast(status.ready ? `Still ${status.ready.version} comes back when you close Still` : "The previous version comes back when you close Still");
      }, failed);
    });
    const foldRows = h("div", { class: "settings-rows", hidden: true }, back);
    const fold = h("button", { type: "button", class: "settings-more", "aria-expanded": "false", hidden: true },
      h("span", { text: localize("Previous version") }), icon("chevron-down", "settings-more-chevron"));
    fold.addEventListener("click", () => { foldRows.hidden = !foldRows.hidden; fold.setAttribute("aria-expanded", String(!foldRows.hidden)); });
    let status = StillUpdates.last;
    let restarting = false;
    let checking = false;
    let poll = 0;

    function failed(error) {
      console.error(error);
      render(status, `Could not reach the updater: ${error.message || error}`);
    }
    function when(ms) {
      const date = new Date(ms);
      const today = new Date().toDateString() === date.toDateString();
      return today ? date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })
        : date.toLocaleDateString(locale, { day: "numeric", month: "long" });
    }
    function render(next = status, problem = "") {
      status = next;
      if (!versionRow.isConnected && versionRow.dataset.drawn) { clearInterval(poll); return; }
      versionRow.dataset.drawn = "1";
      const s = status || {};
      const goingBack = s.ready && s.ready.build < (s.current?.build || 0);
      const view = updates.desktopUpdate(status, { checking, restarting, problem, check: checkNow, restart, when });
      view.title = view.title.replace(/^(Going back to Still|Update ready)|(?:from source|up to date)$/g, localize);
      if (view.label) view.label = localize(view.label);
      if (view.note) view.note = view.note.split("\n").map(line =>
        localize(line).replace(/^(Checked|Downloading)\b/, localize)).join("\n");
      versionRow.setUpdate(view);
      autoRow.hidden = !s.installed;
      autoRow.setAttribute("aria-checked", String(s.auto !== false));
      const previous = s.installed && s.previous && !goingBack;
      fold.hidden = !previous;
      if (!previous) foldRows.hidden = true;
      if (previous) {
        back.querySelector(".settings-copy small")?.remove();
        back.querySelector(".settings-copy").append(h("small", { text: `Still ${s.previous.version}, the one before this` }));
      }
      // A download in progress shows how far it is.
      clearInterval(poll);
      if (!problem && (s.downloading != null || restarting)) {
        // peek announces the status to the listener below.
        poll = setInterval(() => {
          if (!versionRow.isConnected) clearInterval(poll);
          else StillUpdates.peek().catch(() => {});
        }, 800);
      }
    }
    async function checkNow() {
      if (checking || status?.current?.source) return;
      checking = true;
      render();
      const started = Date.now();
      let next = status;
      let problem = "";
      try { next = await StillUpdates.check(); } catch (error) { problem = `Could not check: ${error.message || error}`; }
      // "Checking" stays long enough to be read.
      await new Promise((resolve) => setTimeout(resolve, Math.max(0, 600 - (Date.now() - started))));
      checking = false;
      render(next, problem);
    }
    async function restart() {
      if (restarting) return;
      restarting = true;
      render();
      try { await StillUpdates.restart(); }
      catch (error) {
        restarting = false;
        failed(error);
      }
    }
    const unlisten = StillUpdates.listen((next) => { if (!versionRow.isConnected) { unlisten(); return; } if (!checking) render(next); });
    render(status);
    StillUpdates.peek().catch(failed);
    return h("div", { class: "settings-update" }, h("div", { class: "settings-rows" }, versionRow, whatsNewRow, autoRow), fold, foldRows);
  }

  function settingsGroup(title, ...children) {
    return h("section", { class: "settings-section" }, h("h3", { text: title }), ...children.filter(Boolean));
  }

  function readJsonPref(name) {
    try { const value = JSON.parse(Services.prefs.getStringPref(name, "[]")); return Array.isArray(value) ? value : []; } catch { return []; }
  }

  // Import from browser: the browsers on this computer that have something
  // to bring over, as bare logos like the other pickers (the one used last
  // first). Choosing one shows what it offers as checkable pills, all on,
  // and Import. Results are said in words where the button was.
  // A browser's own logo, full colour: the first of its candidates that
  // loads, its transparent margin trimmed (Windows tile art is mostly
  // margin), else its initial.
  async function trimmedLogo(url) {
    const img = new Image();
    img.src = url;
    await img.decode();
    const natural = Math.max(img.naturalWidth, img.naturalHeight) || 256;
    const scale = Math.min(1, 512 / natural);
    const width = Math.round((img.naturalWidth || 256) * scale);
    const height = Math.round((img.naturalHeight || 256) * scale);
    const canvas = h("canvas", { width, height });
    const context = canvas.getContext("2d");
    context.drawImage(img, 0, 0, width, height);
    const { data } = context.getImageData(0, 0, width, height);
    let top = height, left = width, bottom = -1, right = -1;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (data[(y * width + x) * 4 + 3] < 16) continue;
        if (x < left) left = x;
        if (x > right) right = x;
        if (y < top) top = y;
        if (y > bottom) bottom = y;
      }
    }
    if (bottom < 0) throw new Error("empty logo");
    const side = Math.max(right - left, bottom - top) + 1;
    const cx = (left + right + 1) / 2;
    const cy = (top + bottom + 1) / 2;
    const out = h("canvas", { width: 128, height: 128 });
    out.getContext("2d").drawImage(canvas, cx - side / 2, cy - side / 2, side, side, 0, 0, 128, 128);
    return out.toDataURL("image/png");
  }
  function browserLogo(browser) {
    const holder = h("span", { class: "browser-logo" });
    const tryAt = (i) => {
      const url = browser.logos?.[i];
      if (!url) { holder.replaceChildren(h("span", { class: "logo-letter", text: (browser.name || "?")[0].toUpperCase() })); return; }
      trimmedLogo(url).then((src) => holder.replaceChildren(h("img", { src, alt: "" })), () => tryAt(i + 1));
    };
    tryAt(0);
    return holder;
  }

  function importRows() {
    const chevron = icon("chevron-right", "settings-chevron");
    const toggle = h("button", { type: "button", class: "settings-row action import-toggle", "aria-expanded": "false", "aria-controls": "still-import-picker" },
      h("span", { class: "settings-copy" }, h("strong", { text: localize("Import from browser") })), chevron);
    const panel = h("div", { id: "still-import-picker", class: "import-picker", role: "group", "aria-label": localize("Import from browser"), hidden: true });
    const details = h("div", { class: "import-details" });
    const other = h("button", { type: "button", class: "import-other", text: localize("Another browser or a file…") });
    other.addEventListener("click", () => {
      try { lazy.StillImport.showImportWindow(window); } catch (error) { console.error(error); showToast("Could not open the import window."); }
    });
    let browsers = null;
    let busy = false;

    const describe = (browser, { counts, done, problems }) => {
      const n = (value, one, many) => `${Number(value).toLocaleString()} ${value === 1 ? one : many}`;
      const parts = [];
      if (counts.signins) parts.push(n(counts.signins, "sign-in cookie", "sign-in cookies"));
      if (counts.bookmarks) parts.push(n(counts.bookmarks, "bookmark", "bookmarks"));
      if (counts.pages) parts.push(n(counts.pages, "page of history", "pages of history"));
      if (counts.passwords) parts.push(n(counts.passwords, "password", "passwords"));
      if (counts.cards) parts.push(n(counts.cards, "payment card", "payment cards"));
      if (done.includes("forms")) parts.push("form entries");
      const list = new Intl.ListFormat("en", { type: "conjunction" }).format(parts);
      const said = parts.length ? `Brought over ${list} from ${browser.label}.`
        : problems.length ? "" : `Nothing new to bring over from ${browser.label}.`;
      return [said, ...new Set(problems)].filter(Boolean).join(" ");
    };

    const showDetails = (browser) => {
      if (!browser) { details.replaceChildren(); return; }
      // What is locked (Chromium's encrypted sign-ins, read elsewhere) shows
      // as an unavailable pill with the reason said beneath, never faked.
      const locked = browser.locked || {};
      const lockedKinds = Object.keys(locked);
      const noteId = `still-import-locked-${browser.id}`;
      const order = Object.keys(lazy.StillImport.KINDS);
      const shownKinds = [...new Set([...browser.kinds, ...lockedKinds])].sort((a, b) => order.indexOf(a) - order.indexOf(b));
      const pills = shownKinds.map((kind) => {
        const isLocked = Boolean(locked[kind]);
        const pill = h("button", { type: "button", class: `import-kind${isLocked ? " locked" : ""}`, role: "checkbox", "data-kind": kind,
          "aria-checked": String(!isLocked), "aria-disabled": isLocked ? "true" : null, "aria-describedby": isLocked ? noteId : null },
          isLocked ? icon("lock", "import-kind-check")
            : icon("check", "import-kind-check"),
          h("span", { text: lazy.StillImport.KINDS[kind] || kind }));
        pill.addEventListener("click", () => {
          if (busy || isLocked) return;
          pill.setAttribute("aria-checked", String(pill.getAttribute("aria-checked") !== "true"));
          run.disabled = !pills.some((other) => !other.classList.contains("locked") && other.getAttribute("aria-checked") === "true");
        });
        return pill;
      });
      const lockedNote = lockedKinds.length ? h("small", { id: noteId, class: "import-where import-locked",
        text: `${new Intl.ListFormat("en", { type: "conjunction" }).format(lockedKinds.map((kind) => lazy.StillImport.KINDS[kind]))} cannot come over: ${[...new Set(Object.values(locked))].join(" ")}` }) : null;
      const run = h("button", { type: "button", class: "settings-mini strong import-run" }, h("span", { text: localize("Import") }));
      const result = h("p", { class: "import-result", role: "status" });
      const where = h("small", { class: "import-where", text: [browser.profileName ? `Profile ${browser.profileName}` : "",
        browser.kinds.includes("signins") && browser.via === "still" ? `Close ${browser.name} first` : ""].filter(Boolean).join(" · ") });
      run.addEventListener("click", async () => {
        if (busy) return;
        const kinds = pills.filter((pill) => !pill.classList.contains("locked") && pill.getAttribute("aria-checked") === "true").map((pill) => pill.dataset.kind);
        if (!kinds.length) return;
        busy = true;
        panel.setAttribute("aria-busy", "true");
        run.disabled = true;
        run.classList.add("pending");
        run.firstChild.textContent = "Importing…";
        result.textContent = "";
        result.classList.remove("shown");
        let report;
        try {
          report = await lazy.StillImport.importFrom(window, browser, kinds);
        } catch (error) {
          console.error("Still import failed", error);
          report = { counts: {}, done: [], problems: [error.message || `Could not import from ${browser.label}.`] };
        }
        busy = false;
        panel.removeAttribute("aria-busy");
        run.disabled = false;
        run.classList.remove("pending");
        run.firstChild.textContent = localize("Import");
        if (!panel.isConnected) return;
        result.replaceChildren(h("span", { text: describe(browser, report) }));
        // New sign-ins only reach pages that load again.
        if (report.counts.signins) {
          const reload = h("button", { type: "button", class: "settings-mini", text: "Reload pages" });
          reload.addEventListener("click", () => { reloadSignedInPages(); reload.disabled = true; });
          result.append(reload);
        }
        result.classList.add("shown");
      });
      details.replaceChildren(...[
        h("div", { class: "import-actions" },
          h("div", { class: "import-kinds", role: "group", "aria-label": `What to bring over from ${browser.label}` }, ...pills), run),
        where.textContent ? where : null,
        lockedNote,
        result].filter(Boolean));
      if (animationsAllowed()) details.animate([{ opacity: 0, transform: "translateY(-4px)" }, { opacity: 1, transform: "none" }], { duration: 200, easing: "cubic-bezier(0, 0, .58, 1)" });
    };

    const fill = async () => {
      panel.replaceChildren(h("p", { class: "import-empty", text: "Looking for browsers…" }));
      try { browsers = await lazy.StillImport.findBrowsers(); } catch (error) { console.error(error); browsers = []; }
      if (!panel.isConnected && panel.hidden) return;
      if (!browsers.length) {
        panel.replaceChildren(h("p", { class: "import-empty", text: "No other browser with bookmarks, history or sign-ins was found on this computer." }), other);
        return;
      }
      const first = browsers.length === 1 ? browsers[0].id : null;
      const picker = logoRow("Browser", browsers.map((browser) => ({ id: browser.id, name: browser.label, node: browserLogo(browser) })), first, {
        onPick: (id) => { if (!busy) showDetails(browsers.find((browser) => browser.id === id)); }, small: true
      });
      panel.replaceChildren(picker, details, other);
      showDetails(browsers.find((browser) => browser.id === first));
    };

    toggle.addEventListener("click", () => {
      const open = panel.hidden;
      panel.hidden = !open;
      toggle.setAttribute("aria-expanded", String(open));
      if (open && !browsers) fill();
      if (open && animationsAllowed()) panel.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: "cubic-bezier(0, 0, .58, 1)" });
    });
    return [toggle, panel];
  }

  // ---- phone: Still for Android pairs by scanning a code here, then
  // syncs over the tailnet (StillSync.sys.mjs). Paired phones say when they
  // last synced and can be removed.
  const phoneState = { code: null, expires: 0, timer: null, refresh: null, closeTimer: null };

  function syncedText(device) {
    const synced = syncedWhen(device);
    // Which Still the phone runs, from its last sync ("0.3.0 (14)" shows as "Still 0.3.0").
    const version = typeof device.app === "string" ? device.app.split(" ")[0] : "";
    return version ? `${synced} · Still ${version}` : synced;
  }

  function syncedWhen(device) {
    if (!device.lastSeen || device.lastSeen <= device.created) return localize("Connected, waiting for first sync");
    const seconds = Math.round((Date.now() - device.lastSeen) / 1000);
    if (seconds < 45) return localize("Synced just now");
    const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
    if (seconds < 3600) return `${localize("Synced")} ${rtf.format(-Math.round(seconds / 60), "minute")}`;
    if (seconds < 86400) return `${localize("Synced")} ${rtf.format(-Math.round(seconds / 3600), "hour")}`;
    return `${localize("Synced")} ${rtf.format(-Math.round(seconds / 86400), "day")}`;
  }

  // The connection code as round dots, with the three corner marks as rounded
  // rings around rounded squares (radii concentric), dark on white so every
  // camera reads it in every theme.
  function qrGraphic(text) {
    const { size, modules } = lazy.StillQR.encodeQR(text);
    const svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", `0 0 ${size} ${size}`);
    svg.setAttribute("class", "pair-qr-code");
    svg.setAttribute("aria-hidden", "true");
    const corner = (x, y) => (x < 7 && y < 7) || (x >= size - 7 && y < 7) || (x < 7 && y >= size - 7);
    let d = "";
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (modules[y][x] && !corner(x, y)) d += `M${x + 0.5} ${y + 0.07}a.43.43 0 1 0 0 .86a.43.43 0 1 0 0-.86`;
      }
    }
    const dots = document.createElementNS(SVG, "path");
    dots.setAttribute("d", d);
    svg.append(dots);
    for (const [x, y] of [[0, 0], [size - 7, 0], [0, size - 7]]) {
      const ring = document.createElementNS(SVG, "rect");
      for (const [k, v] of Object.entries({ x: x + 0.5, y: y + 0.5, width: 6, height: 6, rx: 2.5, class: "ring" })) ring.setAttribute(k, v);
      const core = document.createElementNS(SVG, "rect");
      for (const [k, v] of Object.entries({ x: x + 2, y: y + 2, width: 3, height: 3, rx: 1 })) core.setAttribute(k, v);
      svg.append(ring, core);
    }
    return svg;
  }

  function phoneSection() {
    const rows = h("div", { class: "settings-rows phone-rows" });
    const pairRow = settingAction(localize("Connect a device"),
      localize("Share bookmarks, passwords and history over Tailscale. Phones also share site sign-ins."),
      () => (phoneState.code || !card.hidden ? closePairing() : openPairing()));
    pairRow.classList.add("pair-toggle", "mode");
    pairRow.prepend(h("span", { class: "settings-mode-icon" }, icon("plus")));
    pairRow.setAttribute("aria-expanded", "false");
    pairRow.setAttribute("aria-controls", "still-pair-card");
    const join = settingAction(localize("Connect to Home"), localize("Sync and one library through your own home"), () => {
      if (rows.querySelector(".logo-form")) return;
      closePairing();
      const form = addForm([
        { label: localize("Home address"), placeholder: localize("Home address") },
        { label: localize("Connection code"), placeholder: localize("Connection code"), type: "password" }
      ], ([host, code]) => {
        if (!host || !code) return { index: host ? 1 : 0 };
        save.disabled = true;
        save.textContent = localize("Connecting");
        lazy.StillSync.joinHome(host, code).then(render, (error) => {
          save.disabled = false;
          save.textContent = localize("Connect");
          showToast(error.status === 410 ? localize("Show a new code and try again.") :
            error.message?.includes("Update Still") ? localize(error.message) : localize("Check the address, connection code and Tailscale connection."));
        });
      }, () => form.remove());
      const save = form.querySelector(".strong");
      save.textContent = localize("Connect");
      form.querySelector("input[type=password]").autocomplete = "off";
      rows.append(form);
    });
    const card = h("div", { id: "still-pair-card", class: "pair-card", hidden: true });

    async function render() {
      if (!rows.isConnected && rows.childElementCount) return;
      let status = { devices: [] };
      try { status = await lazy.StillSync.status(); } catch (error) { console.error(error); }
      if (status.home) {
        const home = status.home;
        const note = home.syncing ? localize("Syncing") : home.problem || (home.lastSeen ? syncedWhen(home) : localize("Waiting for first sync"));
        const sync = h("button", { type: "button", class: "settings-mini strong", text: localize("Sync now") });
        const leave = h("button", { type: "button", class: "settings-mini", text: localize("Disconnect") });
        sync.disabled = leave.disabled = home.syncing;
        sync.addEventListener("click", () => lazy.StillSync.syncHome());
        leave.addEventListener("click", async () => {
          leave.disabled = true;
          if (!await lazy.StillSync.leaveHome()) showToast(localize("Disconnected here. Disconnect this device at Home too."));
        });
        rows.replaceChildren(h("div", { class: "settings-row info device-row" }, icon("computer", "settings-device-icon"),
          h("span", { class: "settings-copy" }, h("strong", { text: localize("Home") + ": " + home.name }), h("small", { text: note })),
          h("span", { class: "logo-form-actions" }, sync, leave)));
        return;
      }
      const deviceRows = status.devices.map((device) => {
        const remove = h("button", { type: "button", class: "settings-mini", text: localize("Disconnect"), "aria-label": localize("Disconnect") + " " + device.name });
        remove.addEventListener("click", () => {
          remove.disabled = true;
          lazy.StillSync.revoke(device.id).then(() => showToast(`${device.name} no longer syncs with Still here.`),
            () => { remove.disabled = false; showToast(localize("Could not disconnect the device.")); });
        });
        return h("div", { class: "settings-row info device-row" },
          icon(device.model === "Still Desktop" ? "computer" : "phone", "settings-device-icon"),
          h("span", { class: "settings-copy" }, h("strong", { text: device.name }), h("small", { text: [device.model !== device.name ? device.model : "", syncedText(device)].filter(Boolean).join(" · ") })),
          h("span", { class: "settings-value-wrap" }, remove));
      });
      pairRow.querySelector("strong").textContent = status.devices.length ? localize("Connect another device") : localize("Connect a device");
      rows.replaceChildren(...deviceRows, pairRow, card, ...(status.devices.length ? [] : [join]));
    }

    function countdown(left) {
      const seconds = Math.max(0, Math.ceil(left / 1000));
      return `${localize("Runs out in")} ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
    }

    async function openPairing() {
      clearTimeout(phoneState.closeTimer);
      rows.querySelector(".logo-form")?.remove();
      pairRow.setAttribute("aria-expanded", "true");
      card.hidden = false;
      card.classList.remove("paired", "expired");
      card.replaceChildren(h("div", { class: "pair-qr pending" }), h("div", { class: "pair-copy" }, h("strong", { text: localize("Getting a code ready") })));
      if (animationsAllowed()) card.animate([{ opacity: 0, translate: "0 -6px" }, { opacity: 1, translate: "0 0" }], { duration: 240, easing: "cubic-bezier(.16, 1, .3, 1)" });
      let pairing;
      try {
        pairing = await lazy.StillSync.beginPairing();
      } catch (error) {
        card.replaceChildren(h("div", { class: "pair-copy" }, h("strong", { text: localize("Connecting needs Tailscale") }),
          h("small", { text: error?.message?.includes("Tailscale") ? error.message : localize("Check that Tailscale is running and try again.") })));
        return;
      }
      if (card.hidden) { lazy.StillSync.endPairing(pairing.code).catch(() => {}); return; }
      phoneState.code = pairing.code;
      phoneState.expires = pairing.expires;
      let graphic;
      try { graphic = qrGraphic(pairing.uri); } catch (error) {
        console.error(error);
        card.replaceChildren(h("div", { class: "pair-copy" }, h("strong", { text: localize("Could not draw the code") }), h("small", { text: localize("Close this and try again.") })));
        return;
      }
      const qr = h("div", { class: "pair-qr", role: "img", "aria-label": "Connection code for Still on your phone" }, graphic);
      const time = h("small", { class: "pair-time", text: countdown(pairing.expires - Date.now()) });
      const again = h("button", { type: "button", class: "settings-mini", text: localize("New code"), hidden: true });
      again.addEventListener("click", () => { lazy.StillSync.endPairing(phoneState.code).catch(() => {}); openPairing(); });
      card.replaceChildren(qr, h("div", { class: "pair-copy" },
        h("strong", { text: localize("Scan or enter the code") }),
        h("small", { text: localize("Choose Connect to Home and enter this address and code.") + " " + pairing.host + ":" + pairing.port }),
        h("span", { class: "pair-typed" }, h("small", { text: "Code" }), h("strong", { class: "pair-short", text: pairing.short, "aria-label": `Code ${pairing.short.split("").join(" ")}` })),
        h("span", { class: "pair-foot" }, time, again)));
      if (animationsAllowed()) qr.animate([{ opacity: 0, scale: 0.96 }, { opacity: 1, scale: 1 }], { duration: 320, easing: "cubic-bezier(.23, 1, .32, 1)" });
      clearInterval(phoneState.timer);
      phoneState.timer = setInterval(() => {
        const left = phoneState.expires - Date.now();
        time.textContent = left > 0 ? countdown(left) : localize("This code ran out");
        if (left <= 0) {
          clearInterval(phoneState.timer);
          card.classList.add("expired");
          again.hidden = false;
          lazy.StillSync.endPairing(phoneState.code).catch(() => {});
          phoneState.code = null;
        }
      }, 1000);
    }

    function closePairing() {
      clearInterval(phoneState.timer);
      clearTimeout(phoneState.closeTimer);
      if (phoneState.code) lazy.StillSync.endPairing(phoneState.code).catch(() => {});
      phoneState.code = null;
      pairRow.setAttribute("aria-expanded", "false");
      card.hidden = true;
      card.replaceChildren();
    }

    function paired(device) {
      if (card.hidden) return render();
      clearInterval(phoneState.timer);
      phoneState.code = null;
      card.classList.add("paired");
      const check = icon("check", "pair-check");
      check.firstChild.setAttribute("pathLength", "1");
      card.replaceChildren(h("div", { class: "pair-done" }, check),
        h("div", { class: "pair-copy" }, h("strong", { text: localize("Connected to") + " " + device.name }), h("small", { text: localize("It syncs whenever both are on your tailnet.") })));
      phoneState.closeTimer = setTimeout(() => { closePairing(); render(); }, 2600);
    }

    phoneState.refresh = (event) => {
      if (!rows.isConnected) return;
      if (event?.type === "paired") paired(event.device);
      else render();
    };
    phoneState.close = closePairing;
    render();
    return rows;
  }

  try {
    const stopListening = lazy.StillSync.addListener((event) => phoneState.refresh?.(event));
    window.addEventListener("unload", () => { stopListening(); phoneState.close?.(); }, { once: true });
  } catch (error) { console.error(error); }

  function removeChoice(pref, id, redraw, restoreSelection) {
    const list = readJsonPref(pref);
    const index = list.findIndex(item => item.id === id);
    if (index < 0) return;
    const [removed] = list.splice(index, 1);
    Services.prefs.setStringPref(pref, JSON.stringify(list));
    showToast(localize("Removed"), { label: localize("Undo"), run() {
      const current = readJsonPref(pref);
      if (current.some(item => item.id === id)) return;
      current.splice(index, 0, removed);
      Services.prefs.setStringPref(pref, JSON.stringify(current));
      restoreSelection();
      redraw();
    } });
  }

  async function renderSettings() {
    let detected = "";
    try { detected = await lazy.StillShared.gridApiServer(); } catch {}

    // ---- search
    const searchBox = h("div", { class: "settings-block" });
    const searchExtra = h("div");
    const aiChoice = () => Services.prefs.getStringPref("still.search.ai", "").trim();
    const summaryRows = () => {
      const custom = /^https?:\/\//.test(aiChoice()) ? aiChoice() : "";
      const endpoint = custom || detected;
      const on = aiChoice() !== "off" && Boolean(endpoint);
      const model = h("span", { class: "settings-value mono", text: localize("Checking…") });
      const runCheck = (url) => {
        if (!url) { model.textContent = localize("No endpoint"); return; }
        model.textContent = localize("Checking…");
        checkSummaryModel(url).then(({ model: name, seconds }) => { model.textContent = `${name} · ${seconds.toFixed(1)} s`; model.title = name; },
          (error) => { model.textContent = `Not answering (${error.message || error})`; });
      };
      const field = h("input", { class: "settings-field", type: "url", spellcheck: "false", value: custom, placeholder: detected || "https://your-server/", "aria-label": "Summary endpoint" });
      field.addEventListener("change", () => {
        const value = field.value.trim();
        if (value && !/^https?:\/\//.test(value)) { field.setAttribute("aria-invalid", "true"); return; }
        field.removeAttribute("aria-invalid");
        Services.prefs.setStringPref("still.search.ai", value);
        lazy.StillShared.refreshSearchConfig?.().catch(console.error);
        runCheck(value || detected);
      });
      field.addEventListener("keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); field.blur(); } });
      const details = [
        h("div", { class: "settings-row info" }, h("span", { class: "settings-copy" }, h("strong", { text: localize("Model") })), h("span", { class: "settings-value-wrap" }, model)),
        h("label", { class: "settings-row field-row" }, h("span", { class: "settings-copy" }, h("strong", { text: localize("Endpoint") })), field)
      ];
      for (const node of details) node.hidden = !on;
      const toggle = settingSwitch(localize("AI summaries"), "", on, (next) => {
        Services.prefs.setStringPref("still.search.ai", next ? custom : "off");
        lazy.StillShared.refreshSearchConfig?.().catch(console.error);
        for (const node of details) node.hidden = !next;
        if (next) runCheck(endpoint);
      });
      if (!endpoint) toggle.disabled = true;
      if (on) runCheck(endpoint);
      return h("div", { class: "settings-rows" }, toggle, ...details);
    };
    const renderSearch = () => {
      const engines = lazy.StillShared.searchEngines || [];
      const chosen = lazy.StillShared.searchEngine?.().id || "still";
      // Summaries exist for Still Search and for SearXNG's own pages.
      const extra = () => searchExtra.replaceChildren(...(["still", "searxng"].includes(lazy.StillShared.searchEngine?.().id || "still") ? [summaryRows()] : []));
      const applyEngine = (id) => {
        Services.prefs.setStringPref("still.search.engine", id);
        lazy.StillShared.refreshSearchConfig?.().catch(console.error);
        lazy.StillShared.setSearchEngine?.();
      };
      const picker = logoRow(localize("Search engine"), engines, chosen, {
        onPick: (id) => { applyEngine(id); extra(); },
        onRemove: (id) => {
          const selected = lazy.StillShared.searchEngine?.().id === id;
          removeChoice("still.search.custom", id, renderSearch, () => {
            if (selected && lazy.StillShared.searchEngine?.().id === "still") applyEngine(id);
          });
          if (selected) applyEngine("still");
          renderSearch();
        },
        onAdd: (button, restore) => {
          searchExtra.replaceChildren(addForm([
            { label: localize("Search address"), type: "url", placeholder: "https://example.com/search?q={q}" },
            { label: "Name", placeholder: localize("Name (optional)") }
          ], ([url, name]) => {
            if (!/^https?:\/\/.+/.test(url)) return { index: 0 };
            const template = url.includes("{q}") ? url : url.includes("%s") ? url.replace("%s", "{q}") : `${url}${/[?&=]$/.test(url) ? "" : (url.includes("?") ? "&q=" : "?q=")}{q}`;
            const id = `custom-${Date.now().toString(36)}`;
            Services.prefs.setStringPref("still.search.custom", JSON.stringify([...readJsonPref("still.search.custom"), { id, name, url: template }]));
            applyEngine(id);
            renderSearch();
            return null;
          }, () => { restore(); extra(); }));
        }
      });
      searchBox.replaceChildren(picker, searchExtra);
      extra();
    };
    renderSearch();

    // ---- side chat
    const chat = window.StillChat;
    const chatBox = h("div", { class: "settings-block" });
    const chatExtra = h("div");
    const renderChat = () => {
      const agents = chat?.agents?.() || [];
      const chosen = Services.prefs.getStringPref("still.chat.agent", "codex");
      const showChoices = (id) => {
        const agent = agents.find((candidate) => candidate.id === id);
        if (!agent || !chat) { chatExtra.replaceChildren(); return; }
        const rows = h("div", { class: "settings-rows" });
        // The agent's own options, in a steady order: which harness (T3),
        // model, reasoning as a slider, speed and other switches, then mode.
        const ORDER = { harness: -1, model: 0, thought_level: 1, model_config: 2, mode: 3 };
        const reload = () => chat.loadChoices(agent.id).then((options) => { if (rows.isConnected) fill(options); }, () => {});
        const fill = (options) => {
          const sorted = [...options].filter((choice) => choice.values.length > 1).sort((a, b) => (ORDER[a.category] ?? 4) - (ORDER[b.category] ?? 4));
          const harness = sorted.find((choice) => choice.category === "harness");
          const harnessRow = harness ? iconSelect("Harness", harness.values.map((item) => ({ id: item.value, name: item.name, description: item.description || "", logo: harnessLogo(item.value) })),
            harness.values.some((item) => item.value === chat.savedChoice(agent.id, harness.id)) ? chat.savedChoice(agent.id, harness.id) : harness.value,
            (id) => { chat.applyChoice(agent.id, harness.id, id); reload(); }) : null;
          rows.replaceChildren(...(harnessRow ? [harnessRow] : []), ...sorted.filter((choice) => choice !== harness).map((choice) => {
            const saved = chat.savedChoice(agent.id, choice.id);
            const current = choice.values.some((item) => item.value === saved) ? saved : choice.value;
            const apply = (value) => {
              chat.applyChoice(agent.id, choice.id, value);
              // T3's options belong to the model: show the new model's own.
              if (agent.kind === "t3" && choice.category === "model") reload();
            };
            if (choice.category === "thought_level") return effortRow(localize("Reasoning"), choice, current, apply);
            const pair = switchPair(choice);
            if (pair) {
              // Ultracode is not a reasoning level: it lets the agent hand a
              // big task to many agents at once.
              const ultracode = /ultracode/i.test(`${choice.id} ${choice.name}`);
              const note = pair.note || (ultracode ? "Hands big tasks to many agents at once. Uses more of your limits." : "");
              const row = settingSwitch(localize(pair.label), localize(note), current === pair.on, (on) => apply(on ? pair.on : pair.off));
              if (ultracode) row.classList.add("ultracode");
              return row;
            }
            return iconSelect(choice.category === "model" ? localize("Model") : localize(choice.name),
              choice.values.map((item) => ({ id: item.value, name: item.name, description: item.description || "", logo: undefined })), current, apply,
              { byClass: choice.category === "model" });
          }));
        };
        const known = chat.knownChoices(agent.id);
        if (known.length) fill(known);
        else rows.replaceChildren(h("div", { class: "settings-row info" }, h("span", { class: "settings-copy" }, h("small", { text: `Asking ${agent.name} what it offers…` }))));
        // Ask again when what we know is old, so new models show up.
        if (!known.length || chat.choicesAge(agent.id) > 10 * 60 * 1000) {
          chat.loadChoices(agent.id).then((options) => { if (rows.isConnected) fill(options); },
            (error) => { if (rows.isConnected && !known.length) rows.replaceChildren(h("div", { class: "settings-row info" }, h("span", { class: "settings-copy" }, h("small", { text: error.message || `${agent.name} did not answer.` })))); });
        }
        chatExtra.replaceChildren(rows);
      };
      const items = agents.map((agent) => {
        let logo = AGENT_LOGOS[agent.id] || "";
        if (!logo && agent.endpoint) { try { logo = `${new URL(agent.endpoint).origin}/favicon.ico`; } catch {} }
        return { id: agent.id, name: agent.name, logo, custom: !AGENT_LOGOS[agent.id] };
      });
      const picker = logoRow(localize("Side chat"), items, chosen, {
        onPick: (id) => { chat?.selectAgent(id); showChoices(id); },
        onRemove: (id) => {
          const selected = Services.prefs.getStringPref("still.chat.agent", "codex") === id;
          removeChoice("still.chat.agents", id, renderChat, () => {
            if (selected && Services.prefs.getStringPref("still.chat.agent", "codex") === "codex") chat?.selectAgent(id);
          });
          if (selected) chat?.selectAgent("codex");
          renderChat();
        },
        onAdd: (button, restore) => {
          chatExtra.replaceChildren(addForm([
            { label: localize("Endpoint"), type: "url", placeholder: localize("OpenAI-style server"), value: detected },
            { label: "Name", placeholder: "Name", value: detected ? "GridAPI" : "" },
            { label: localize("API key"), type: "password", placeholder: localize("API key (if it needs one)") }
          ], ([endpoint, name, key]) => {
            if (!/^https?:\/\/.+/.test(endpoint)) return { index: 0 };
            const id = `custom-${Date.now().toString(36)}`;
            Services.prefs.setStringPref("still.chat.agents", JSON.stringify([...readJsonPref("still.chat.agents"),
              { id, name: name || new URL(endpoint).host, kind: "openai", endpoint, ...(key ? { key } : {}) }]));
            chat?.selectAgent(id);
            renderChat();
            return null;
          }, () => { restore(); showChoices(Services.prefs.getStringPref("still.chat.agent", "codex")); }));
        }
      });
      chatBox.replaceChildren(picker, chatExtra);
      showChoices(chosen);
    };
    renderChat();

    // ---- theme, as swatches in the same bare row
    const theme = Services.prefs.getStringPref(PREF_THEME, "oled");
    const swatch = (a, b) => h("span", { class: "theme-swatch", style: `--a: ${a}; --b: ${b}` });
    const themePicker = logoRow(localize("Theme"), [
      { id: "system", name: "System", node: swatch("#f3f3f0", "#161716") },
      { id: "light", name: localize("Light"), node: swatch("#f3f3f0", "#f3f3f0") },
      { id: "dark", name: localize("Dark"), node: swatch("#2a2c2b", "#2a2c2b") },
      { id: "oled", name: "OLED", node: swatch("#000", "#000") }
    ], theme, { onPick: (name) => { Services.prefs.setStringPref(PREF_THEME, name); applyTheme(name); } });

    // ---- agents
    // Off until turned on. Turning on first shows, in plain words, what an
    // agent can do as you, with Not now and Allow; the switch moves only on
    // Allow. Then each agent asks once by name, and the ones allowed are
    // listed here to take back.
    const connected = [...new Set(agentState.clients)];
    const agentsOn = Services.prefs.getBoolPref("still.agent.enabled", false);
    let allowedNodes = [];
    const paintAllowed = () => {
      const names = lazy.StillAgent.allowedAgents();
      const nodes = names.length ? names.map((name) => {
        const row = settingInfo(name, "", { note: localize("Allowed to use Still") });
        const remove = h("button", { type: "button", class: "settings-mini", text: localize("Remove"), "aria-label": localize("Remove") + " " + name });
        remove.addEventListener("click", () => {
          lazy.StillAgent.forget(name);
          paintAllowed();
          showToast(localize("Removed") + ": " + name, { label: localize("Undo"), run: () => { lazy.StillAgent.restoreAllowed(name); paintAllowed(); } });
        });
        row.querySelector(".settings-value-wrap").replaceChildren(remove);
        return row;
      }) : [settingInfo(localize("Allowed"), localize("Nobody yet. Each agent asks the first time"))];
      const on = Services.prefs.getBoolPref("still.agent.enabled", false);
      for (const node of nodes) node.hidden = !on;
      if (allowedNodes[0]?.parentNode) allowedNodes[0].before(...nodes);
      for (const node of allowedNodes) node.remove();
      allowedNodes = nodes;
    };
    paintAllowed();
    const connectRows = [
      settingInfo(localize("Connect with"), "still mcp", { mono: true, copy: true }),
      settingInfo(localize("Connected"), connected.length ? new Intl.ListFormat(locale).format(connected) : localize("Nobody right now"))
    ];
    const liveRow = settingSwitch(localize("Live view"), "", agentViewEnabled(), (on) => { Services.prefs.setBoolPref(PREF_AGENT_VIEW, on); if (!on) hideAgentView(); });
    const agentRows = () => [...connectRows, ...allowedNodes, liveRow];
    for (const row of agentRows()) row.hidden = !agentsOn;
    const agentsNote = localize("Let AI agents use this app as you, after a warning");
    const consent = agentConsent();
    const agentsSwitch = settingSwitch(localize("Agents"), agentsNote, agentsOn, (on, row) => {
      if (on) {
        // Not yet: the warning first.
        row.setAttribute("aria-checked", "false");
        consent.open(row);
        return;
      }
      consent.close();
      setAgents(false);
    });
    function setAgents(on) {
      Services.prefs.setBoolPref("still.agent.enabled", on);
      agentsSwitch.setAttribute("aria-checked", String(on));
      for (const row of agentRows()) row.hidden = !on;
      if (!on) lazy.StillAgent.disconnectAll().catch(console.error);
    }
    consent.onAllow = () => { setAgents(true); agentsSwitch.focus({ preventScroll: true }); };
    consent.onCancel = () => agentsSwitch.focus({ preventScroll: true });

    // ---- browsing
    const adBlocker = await adBlockAddon();
    const boolPref = (name, fallback) => Services.prefs.getBoolPref(name, fallback);
    const browsing = h("div", { class: "settings-rows" },
      settingSwitch(localize("Peek at links"), localize("Shift+click a link to look at it without using a slot"),
        peekEnabled(), (on) => Services.prefs.setBoolPref(PREF_PEEK, on)),
      settingSwitch(localize("Block ads"), localize("Uses uBlock Origin, added from Mozilla's add-on site the first time"),
        Boolean(adBlocker?.isActive), (on, row) => setAdBlock(on, row)),
      settingSwitch(localize("Sites can ask to send notifications"), localize("Sites you already allowed keep sending them"),
        Services.prefs.getIntPref("permissions.default.desktop-notification", 0) !== 2,
        (on) => Services.prefs.setIntPref("permissions.default.desktop-notification", on ? 0 : 2)));

    // ---- more
    const tab = gBrowser.selectedTab;
    const siteHost = (() => { try { return new URL(tabUrl(tab)).host; } catch { return ""; } })();
    const more = h("div", { class: "settings-rows", hidden: true },
      (() => {
        const power = (() => { try { return lazy.StillShared.power(); } catch { return { present: false }; } })();
        if (!power.present) return null;
        return settingSwitch(localize("Save battery when unplugged"),
          power.battery ? (power.saving ? localize("On battery now: saving") : localize("On battery now")) : localize("Plugged in now"),
          Services.prefs.getBoolPref("still.power.saver", true), (on) => Services.prefs.setBoolPref("still.power.saver", on));
      })(),
      iconSelect(localize("Language"), [
        { id: "", name: "System" }, { id: "en", name: "English" }, { id: "de", name: "Deutsch" }
      ], Services.prefs.getStringPref("still.language", ""), language => {
        Services.prefs.setStringPref("still.language", language);
        lazy.StillShared.refreshSearchConfig().catch(console.error);
        showToast(window.stillTranslator(language || Services.locale.systemLocale)("Restart Still to change the language"));
      }),
      settingSwitch(localize("Sleep unused slots"), localize("Slots you have not opened for 30 minutes (10 on battery) free their memory and reload when you open them"),
        Services.prefs.getBoolPref("still.slots.sleep", false), (on) => Services.prefs.setBoolPref("still.slots.sleep", on)),
      settingSwitch(localize("Connect to links ahead"), localize("Pages you open from a link start loading sooner"),
        boolPref("still.speed.preconnect", true), (on) => Services.prefs.setBoolPref("still.speed.preconnect", on)),
      settingSwitch(localize("Remove trackers from links"), "",
        boolPref("privacy.query_stripping.enabled", true), (on) => Services.prefs.setBoolPref("privacy.query_stripping.enabled", on)),
      settingSwitch(localize("Ask sites not to sell or share your data"), "",
        boolPref("privacy.globalprivacycontrol.enabled", true), (on) => Services.prefs.setBoolPref("privacy.globalprivacycontrol.enabled", on)),
      settingSwitch(localize("Dock slide"), "", dockSlideEnabled(), (on) => { Services.prefs.setBoolPref(PREF_DOCK_SLIDE, on); renderUtilityButton(); }),
      siteHost ? settingAction(localize("Permissions for") + " " + siteHost, "", () => { hideSettings(); renderPermissions(); }) : null,
      ...importRows());
    const moreButton = h("button", { type: "button", class: "settings-more", "aria-expanded": "false" },
      h("span", { text: localize("More") }), icon("chevron-down", "settings-more-chevron"));
    moreButton.addEventListener("click", () => { more.hidden = !more.hidden; moreButton.setAttribute("aria-expanded", String(!more.hidden)); });

    const packRow = settingAction("Packs", packs.description(), openPacks);
    packRow.classList.add("still-packs-row");
    settingsBody.replaceChildren(
      settingsGroup(localize("Search"), searchBox),
      settingsGroup(localize("Side chat"), chatBox),
      settingsGroup(localize("Theme"), themePicker, h("div", { class: "settings-rows" }, settingSwitch(localize("Pages follow your theme"), localize("Bright sites turn dark while Still is dark"),
        boolPref("still.darkPages", true), (on) => { Services.prefs.setBoolPref("still.darkPages", on); tellDarkPages(); }))),
      settingsGroup(localize("Reading"), h("div", { class: "settings-rows" }, settingSwitch(localize("Reading progress"), localize("A thin line shows how far you are"),
        boolPref("still.slots.progress", true), (on) => {
          Services.prefs.setBoolPref("still.slots.progress", on);
          if (!on) for (const each of slotTabs()) pills.get(each)?.style.removeProperty("--read");
        }))),
      settingsGroup(localize("Browsing"), browsing),
      settingsGroup(localize("Home"), phoneSection()),
      settingsGroup(localize("Tool button"), buttonWheel()),
      ((section) => { section.dataset.section = "agents"; return section; })(
        settingsGroup(localize("Agents"), h("div", { class: "settings-rows" }, agentsSwitch, consent.node, ...agentRows()))),
      h("section", { class: "settings-section" }, moreButton, more),
      h("section", { class: "settings-section settings-rows" }, packRow),
      ((section) => { section.dataset.section = "updates"; return section; })(settingsGroup("Updates", updatesGroup())));
    if (settingsState.openImport) {
      settingsState.openImport = false;
      more.hidden = false;
      moreButton.setAttribute("aria-expanded", "true");
      const toggle = more.querySelector(".import-toggle");
      toggle?.click();
      requestAnimationFrame(() => toggle?.scrollIntoView({ block: "start", behavior: animationsAllowed() ? "smooth" : "instant" }));
    }
  }

  const settingsState = { opener: null };
  function showSettings({ keyboard = false, section = "" } = {}) {
    hideUtilityPanel();
    hideAgentPanel();
    settingsState.opener = document.activeElement;
    settingsPage.hidden = false;
    utilityButton.classList.add("panel-open");
    renderSettings().then(() => {
      const target = section && settingsBody.querySelector(`[data-section="${section}"]`);
      if (target) {
        target.scrollIntoView({ block: "start", behavior: "instant" });
        target.querySelector("button")?.focus({ preventScroll: true });
      } else if (keyboard) settingsBody.querySelector("button")?.focus({ preventScroll: true });
    });
    if (!keyboard) settingsPage.focus({ preventScroll: true });
    if (animationsAllowed()) {
      settingsPage.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: "cubic-bezier(0, 0, .58, 1)" });
      settingsBody.animate([{ opacity: 0, transform: "translateY(10px)" }, { opacity: 1, transform: "none" }],
        { duration: 320, easing: "cubic-bezier(.16, 1, .3, 1)" });
    }
  }

  function hideSettings() {
    if (settingsPage.hidden) return;
    phoneState.close?.();
    utilityButton.classList.remove("panel-open");
    const done = () => { settingsPage.hidden = true; };
    if (animationsAllowed()) {
      settingsPage.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 150, easing: "cubic-bezier(.42, 0, 1, 1)" }).finished.then(done, done);
    } else done();
    if (settingsPage.contains(document.activeElement)) (settingsState.opener?.isConnected ? settingsState.opener : utilityButton).focus({ preventScroll: true });
  }

  settingsClose.addEventListener("click", hideSettings);
  settingsPage.addEventListener("keydown", (event) => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); hideSettings(); }
  });

  // The mark is the utility button's "Agent tabs" icon, when that is the
  // button's current mode.
  const TURN_MS = 1500;
  let agentTurn = null;
  let agentGlyph = null;
  function startAgentTurn() {
    utilityButton.classList.add("agent-working");
    if (agentTurn || !animationsAllowed()) return;
    agentGlyph = utilityStage.querySelector(".agents-mode-icon");
    if (!agentGlyph) return;
    agentTurn = agentGlyph.animate([{ rotate: "0deg" }, { rotate: "360deg" }], { duration: TURN_MS, iterations: Infinity });
  }
  function settleAgentTurn() {
    utilityButton.classList.remove("agent-working");
    const turn = agentTurn;
    agentTurn = null;
    if (!turn || !agentGlyph?.isConnected) { turn?.cancel(); return; }
    const angle = ((turn.currentTime || 0) % TURN_MS) / TURN_MS * 360;
    turn.cancel();
    const rest = Math.ceil((angle + 1) / 90) * 90;
    agentGlyph.animate([{ rotate: `${angle}deg` }, { rotate: `${rest}deg` }],
      { duration: Math.max(180, (rest - angle) / 360 * TURN_MS * 1.8), easing: "cubic-bezier(.23, 1, .32, 1)" });
  }

  // --- the agent's pointer on the page in front of you
  // Positions come from the page (CSS pixels in its viewport) and are mapped
  // onto the window through the browser's place and zoom. The pointer glides
  // on a spring, so a new target retargets it from wherever it is.
  const POINTER_SPRING = { omega: 21, zeta: 0.9 };
  // The ring around the target rides the same kind of spring, a touch
  // softer and without overshoot, so pointer and ring travel as one and the
  // ring reshapes on the way.
  const RING_SPRING = { omega: 19, zeta: 1 };
  const pointer = { shown: false, x: 0, y: 0, vx: 0, vy: 0, tx: 0, ty: 0, frame: 0, at: 0, spring: POINTER_SPRING };
  const ring = { shown: false, x: 0, y: 0, w: 0, h: 0, vx: 0, vy: 0, vw: 0, vh: 0, tx: 0, ty: 0, tw: 0, th: 0, spring: RING_SPRING };

  function pageToWindow(tab, box) {
    const browser = tab.linkedBrowser;
    const area = browser.getBoundingClientRect();
    const zoom = browser.fullZoom || 1;
    return { x: area.left + box.x * zoom, y: area.top + box.y * zoom, width: box.width * zoom, height: box.height * zoom, area };
  }

  function placePointer() {
    agentPointer.style.translate = `${pointer.x.toFixed(1)}px ${pointer.y.toFixed(1)}px`;
    agentFocus.style.translate = `${ring.x.toFixed(1)}px ${ring.y.toFixed(1)}px`;
    agentFocus.style.width = `${Math.max(0, ring.w).toFixed(1)}px`;
    agentFocus.style.height = `${Math.max(0, ring.h).toFixed(1)}px`;
  }

  function stepPointer(now) {
    pointer.frame = 0;
    const elapsed = Math.min(0.05, Math.max(0, (now - pointer.at) / 1000));
    pointer.at = now;
    let left = elapsed;
    while (left > 0) {
      const dt = Math.min(left, 1 / 240);
      left -= dt;
      [pointer.x, pointer.vx] = springStep(pointer.x, pointer.vx, pointer.tx, pointer.spring, dt);
      [pointer.y, pointer.vy] = springStep(pointer.y, pointer.vy, pointer.ty, pointer.spring, dt);
      [ring.x, ring.vx] = springStep(ring.x, ring.vx, ring.tx, ring.spring, dt);
      [ring.y, ring.vy] = springStep(ring.y, ring.vy, ring.ty, ring.spring, dt);
      [ring.w, ring.vw] = springStep(ring.w, ring.vw, ring.tw, ring.spring, dt);
      [ring.h, ring.vh] = springStep(ring.h, ring.vh, ring.th, ring.spring, dt);
    }
    const near = (a, b, v) => Math.abs(a - b) < 0.3 && Math.abs(v) < 6;
    const done = near(pointer.x, pointer.tx, pointer.vx) && near(pointer.y, pointer.ty, pointer.vy)
      && near(ring.x, ring.tx, ring.vx) && near(ring.y, ring.ty, ring.vy) && near(ring.w, ring.tw, ring.vw) && near(ring.h, ring.th, ring.vh);
    if (done) {
      pointer.x = pointer.tx; pointer.y = pointer.ty; pointer.vx = pointer.vy = 0;
      Object.assign(ring, { x: ring.tx, y: ring.ty, w: ring.tw, h: ring.th, vx: 0, vy: 0, vw: 0, vh: 0 });
    }
    placePointer();
    if (!done) pointer.frame = window.requestAnimationFrame(stepPointer);
  }

  function aimPointer(tab, activity) {
    const box = pageToWindow(tab, activity.box);
    const { area } = box;
    // Off the visible page (it may have scrolled): only narrate.
    if (box.x + box.width < area.left || box.x > area.right || box.y + box.height < area.top || box.y > area.bottom) {
      narrateAgent(activity);
      return;
    }
    hideNarration();
    const x = box.x + Math.min(box.width / 2, 28);
    const y = box.y + box.height / 2;
    pointer.tx = x;
    pointer.ty = y;
    // The agent waits `aim` ms before it acts; the springs arrive in that
    // time (a quick hop to the next field, a longer glide across the page).
    const aim = Math.max(60, Math.min(400, Number(activity.aim) || 220));
    const speed = 220 / aim;
    pointer.spring = { omega: POINTER_SPRING.omega * speed, zeta: POINTER_SPRING.zeta };
    ring.spring = { omega: RING_SPRING.omega * speed, zeta: RING_SPRING.zeta };
    if (!pointer.shown || !animationsAllowed()) {
      // Arrive from a little up and to the left, like a hand reaching in.
      pointer.x = animationsAllowed() ? x - 46 : x;
      pointer.y = animationsAllowed() ? y - 34 : y;
      pointer.vx = pointer.vy = 0;
      pointer.shown = true;
      placePointer();
    }
    agentPointerVerb.textContent = activity.label;
    agentPointerTarget.textContent = activity.target ? `“${activity.target}”` : "";
    agentPointer.classList.toggle("flip", x > area.right - 280);
    agentPointer.classList.add("visible");
    Object.assign(ring, { tx: box.x - 4, ty: box.y - 4, tw: box.width + 8, th: box.height + 8 });
    // The ring is the element's own shape, 4px out: each corner is the
    // element's corner plus the gap, so the two stay concentric (a round
    // button gets a round ring, a square field a gently rounded one).
    const zoom = tab.linkedBrowser.fullZoom || 1;
    const corners = Array.isArray(activity.box.radius) ? activity.box.radius : [5, 5, 5, 5];
    agentFocus.style.borderRadius = corners.map((r) => `${((Number(r) || 0) * zoom + 4).toFixed(1)}px`).join(" ");
    if (!ring.shown || !animationsAllowed()) {
      Object.assign(ring, { x: ring.tx, y: ring.ty, w: ring.tw, h: ring.th, vx: 0, vy: 0, vw: 0, vh: 0, shown: true });
      placePointer();
    }
    agentFocus.classList.add("visible");
    // Typing: the agent's light runs around the field.
    agentFocus.classList.toggle("typing", /^typing/i.test(activity.label));
    if (animationsAllowed()) {
      if (!pointer.frame) { pointer.at = performance.now(); pointer.frame = window.requestAnimationFrame(stepPointer); }
    } else {
      pointer.x = x; pointer.y = y;
      Object.assign(ring, { x: ring.tx, y: ring.ty, w: ring.tw, h: ring.th });
      placePointer();
    }
    if (/click/i.test(activity.label)) {
      const count = /double/i.test(activity.label) ? 2 : 1;
      agentRipple(x, y, count, aim - 20);
      // The ring gives a little as the click lands.
      if (animationsAllowed()) {
        agentFocus.animate([{ transform: "scale(1)" }, { transform: "scale(.96)", offset: 0.35 }, { transform: "scale(1)" }],
          { duration: 300, delay: aim - 30, easing: "cubic-bezier(.3, .7, .4, 1)", iterations: count });
      }
    }
    clearTimeout(agentState.pointerTimer);
    agentState.pointerTimer = setTimeout(hideAgentPointer, AGENT_POINTER_REST_MS);
  }

  // A click lands as a ring spreading from the pointer's tip, timed to the
  // moment the agent clicks (it waits for the pointer to arrive).
  function agentRipple(x, y, count, delay = 200) {
    for (let i = 0; i < count; i++) {
      const ring = h("div", { class: "agent-ripple", "aria-hidden": "true" });
      ring.style.left = `${x}px`;
      ring.style.top = `${y}px`;
      layer.append(ring);
      const frames = animationsAllowed()
        ? [{ opacity: 0.75, transform: "translate(-50%, -50%) scale(.25)" }, { opacity: 0, transform: "translate(-50%, -50%) scale(1.5)" }]
        : [{ opacity: 0.6 }, { opacity: 0 }];
      ring.animate(frames, { duration: 520, delay: delay + i * 140, easing: "cubic-bezier(0, 0, .58, 1)", fill: "both" })
        .finished.then(() => ring.remove(), () => ring.remove());
    }
  }

  function hideAgentPointer() {
    clearTimeout(agentState.pointerTimer);
    agentPointer.classList.remove("visible");
    agentFocus.classList.remove("visible", "typing");
    pointer.shown = false;
    ring.shown = false;
    window.cancelAnimationFrame(pointer.frame);
    pointer.frame = 0;
  }

  // What changed on the page after the agent acted (a dialog opening, a
  // list loading) glows for a moment, so you see what the agent noticed.
  function agentChanged(tab, boxes) {
    if (!agentOnScreen(tab) || !Array.isArray(boxes)) return;
    const area = tab.linkedBrowser.getBoundingClientRect();
    for (const [index, raw] of boxes.slice(0, 3).entries()) {
      const box = pageToWindow(tab, raw);
      const left = Math.max(area.left, box.x - 3), top = Math.max(area.top, box.y - 3);
      const right = Math.min(area.right, box.x + box.width + 3), bottom = Math.min(area.bottom, box.y + box.height + 3);
      if (right - left < 8 || bottom - top < 8) continue;
      const glow = h("div", { class: "agent-change", "aria-hidden": "true" });
      Object.assign(glow.style, { translate: `${left}px ${top}px`, width: `${right - left}px`, height: `${bottom - top}px` });
      layer.append(glow);
      const frames = animationsAllowed()
        ? [{ opacity: 0, transform: "scale(.985)" }, { opacity: 1, transform: "scale(1)", offset: 0.22 }, { opacity: 1, offset: 0.55 }, { opacity: 0, transform: "scale(1)" }]
        : [{ opacity: 0 }, { opacity: 1, offset: 0.2 }, { opacity: 0 }];
      glow.animate(frames, { duration: 1100, delay: index * 60, easing: "cubic-bezier(.2, .7, .3, 1)", fill: "both" })
        .finished.then(() => glow.remove(), () => glow.remove());
    }
  }

  // The agent reading the page in front of you: a soft band of its light
  // passes down the page once.
  function agentScan(tab) {
    if (!animationsAllowed() || !agentOnScreen(tab)) return;
    const area = tab.linkedBrowser.getBoundingClientRect();
    if (area.width < 40 || area.height < 40) return;
    layer.querySelector(".agent-scan")?.remove();
    const scan = h("div", { class: "agent-scan", "aria-hidden": "true" }, h("div", { class: "agent-scan-band" }));
    Object.assign(scan.style, { translate: `${area.left}px ${area.top}px`, width: `${area.width}px`, height: `${area.height}px` });
    layer.append(scan);
    scan.firstChild.animate([{ transform: "translateY(-100%)", opacity: 0 }, { opacity: 1, offset: 0.15 }, { opacity: 1, offset: 0.8 }, { transform: `translateY(${area.height}px)`, opacity: 0 }],
      { duration: 760, easing: "cubic-bezier(.45, 0, .25, 1)", fill: "both" })
      .finished.then(() => scan.remove(), () => scan.remove());
  }

  // Use only bundled marks. The client can report a name, never an image
  // URL. Multiple clients share the neutral mark until one takes a step.
  function showAgentMark(mark, client) {
    const name = client || (new Set(agentState.clients).size === 1 ? agentState.clients[0] : "");
    const key = /^(codex|openai|claude(?:agent)?|gemini|antigravity|opencode|qwen|t3)(?:\b|_)/i.exec(name)?.[1].toLowerCase();
    const logo = key === "openai" ? AGENT_LOGOS.codex : key === "claudeagent" ? AGENT_LOGOS.claude
      : key === "antigravity" ? AGENT_LOGOS.antigravity : AGENT_LOGOS[key];
    const previous = mark.querySelector(".agent-client-logo");
    if (previous?.getAttribute("src") === logo) return;
    previous?.remove();
    if (!logo) return;
    const img = h("img", { class: "agent-client-logo", src: logo, alt: "" });
    img.addEventListener("error", () => img.remove(), { once: true });
    mark.prepend(img);
  }

  function setAgentNotice(client, text) {
    showAgentMark(agentNarrationMark, client);
    agentNarrationName.textContent = client || agentNames();
    agentNarrationText.textContent = text;
  }

  // Pin the text area until the pointer leaves so a new step or a timeout
  // cannot move Stop out from under the pointer.
  function syncAgentStop() {
    const expanded = !agentStop.hidden && (overAgentNotice || agentStop.matches(":focus"));
    if (expanded !== agentNarration.classList.contains("expanded")) {
      agentSummary.style.width = expanded ? `${agentSummary.getBoundingClientRect().width}px` : "";
      agentNarration.classList.toggle("expanded", expanded);
    }
    agentNarration.inert = !expanded && !agentNarration.matches(".connecting, .visible");
  }

  function showConnectionNotice() {
    agentStop.hidden = false;
    agentNarration.inert = false;
    agentNarration.classList.add("connecting");
    if (!agentNarration.classList.contains("visible")) setAgentNotice(null, "Connected");
    clearTimeout(agentState.connectionTimer);
    agentState.connectionTimer = setTimeout(finishConnectionNotice, 4200);
  }

  function finishConnectionNotice() {
    clearTimeout(agentState.connectionTimer);
    agentState.connectionTimer = 0;
    agentNarration.classList.remove("connecting");
    if (!agentState.clients.length) {
      agentStop.hidden = true;
      overAgentNotice = false;
    }
    syncAgentStop();
  }

  function narrateAgent(activity) {
    hideAgentPointer();
    setAgentNotice(activity.client, stepText(activity));
    agentNarration.inert = false;
    agentNarration.classList.add("visible");
    clearTimeout(agentState.narrateTimer);
    agentState.narrateTimer = setTimeout(hideNarration, AGENT_POINTER_REST_MS);
  }

  function hideNarration() {
    clearTimeout(agentState.narrateTimer);
    agentNarration.classList.remove("visible");
    if (agentNarration.matches(".connecting, .expanded")) setAgentNotice(null, "Connected");
    syncAgentStop();
  }

  function hideAgentOverlays() {
    hideAgentPointer();
    hideNarration();
    layer.classList.remove("agent-acting");
  }

  // --- the live view: what the agent sees in a tab you are not looking at
  // Agents mostly work in hidden agent tabs (or in a slot behind the current
  // one). When enabled outside YouTube, a pill at the bottom centre says
  // where it works and what it does, for the whole run, from the agent's
  // first step until it is done, never closing and reopening between steps.
  // Hover or click the pill and it opens upward into the page itself: about
  // five frames a second while the agent acts, one a second while it
  // thinks, each new frame fading in over the last, with its pointer and
  // ring where it acts. Frames are only taken while it is open. When the
  // run ends (the side chat's reply is finished, the agent leaves or closes
  // its tab) the pill says Done and goes; after a minute without a step it
  // just goes. The picture brings the tab into a slot; the close button
  // hides the pill until the agent's next run.
  const VIEW_FRAME_MS = 350; // the agent gallery's pictures
  const VIEW_FAST_MS = 200;
  const VIEW_SLOW_MS = 900;
  const VIEW_ACTING_MS = 2400;
  const VIEW_IDLE_MS = 60000;
  const VIEW_DONE_MS = 2600;
  const view = {
    tab: null, run: null, dismissed: false, lastStep: 0, loop: 0, idle: 0, done: 0, clock: 0,
    capturing: false, token: 0, box: null, size: null, front: 0, pinned: false, hover: 0, resize: null
  };
  const agentViewCanvases = [h("canvas", { class: "agent-view-canvas" }), h("canvas", { class: "agent-view-canvas" })];
  const agentViewRing = h("div", { class: "agent-view-ring" });
  const agentViewPointer = h("div", { class: "agent-view-pointer" },
    icon("pointer", "agent-view-arrow", ["agent-pointer-arrow"]));
  const agentViewIcon = h("span", { class: "agent-view-icon", "aria-hidden": "true" });
  const agentViewTitle = h("span", { class: "agent-view-title" });
  const agentViewPlace = h("span", { class: "agent-view-place visually-hidden" });
  const agentViewStep = h("span", { class: "agent-view-step" });
  const agentViewClock = h("span", { class: "agent-view-clock", "aria-hidden": "true" });
  // Opened, the picture is the way in: a click brings the tab into a slot.
  // The only other control is a round close on its corner.
  const agentViewStage = h("button", { type: "button", class: "agent-view-stage", title: "Show this tab" },
    ...agentViewCanvases, agentViewRing, agentViewPointer);
  const agentViewClose = h("button", { type: "button", class: "agent-view-close", title: "Hide until the agent's next task", "aria-label": "Hide the live view" }, closeGlyph());
  const agentViewReveal = h("div", { class: "agent-view-reveal" },
    h("div", { class: "agent-view-picture" }, agentViewStage, agentViewClose));
  agentViewReveal.inert = true;
  const agentViewCaption = h("button", { type: "button", class: "agent-view-caption", "aria-expanded": "false" },
    agentViewIcon, agentViewTitle, agentViewStep, agentViewClock, agentViewPlace);
  // It stands in for the agent notice while it shows (one pill, never two),
  // so it carries the notice's Stop, shown once it is open.
  const agentViewStop = h("button", { type: "button", class: "agent-view-stop", text: localize("Stop"), "aria-label": localize("Stop agent access") });
  agentViewStop.addEventListener("click", () => lazy.StillAgent.disconnectAll().catch(console.error));
  const agentView = h("section", { id: "still-agent-view", "aria-label": "What the agent is doing" },
    agentViewReveal, h("div", { class: "agent-view-row" }, agentViewCaption, agentViewStop));
  agentView.inert = true;
  layer.append(agentView);

  // Open or close the pill. Its width glides between the pill's own and the
  // card's (measured, so it works from anywhere mid-way); the picture
  // unrolls above the caption in CSS.
  function setViewOpen(open) {
    if (open === agentView.classList.contains("open")) return;
    const from = agentView.offsetWidth;
    view.resize?.cancel();
    agentView.classList.toggle("open", open);
    agentViewCaption.setAttribute("aria-expanded", String(open));
    agentViewReveal.inert = !open;
    const to = agentView.offsetWidth;
    if (animationsAllowed() && Math.abs(from - to) > 1) {
      view.resize = agentView.animate([{ width: `${from}px` }, { width: `${to}px` }],
        { duration: open ? 380 : 240, easing: open ? "cubic-bezier(.16, 1, .3, 1)" : "cubic-bezier(.23, 1, .32, 1)" });
    }
    if (open) {
      placeViewPointer();
      if (!view.loop && view.tab && !agentView.classList.contains("done")) view.loop = setTimeout(viewTick, 0);
      else if (view.tab) captureAgentView();
    }
  }

  function wantViewOpen() {
    return view.pinned || agentView.matches(":hover") || agentView.contains(document.activeElement) && agentView.matches(":focus-within:has(:focus-visible)");
  }

  agentView.addEventListener("mouseenter", () => {
    clearTimeout(view.hover);
    if (agentView.classList.contains("visible")) view.hover = setTimeout(() => setViewOpen(true), 90);
  });
  agentView.addEventListener("mouseleave", () => {
    clearTimeout(view.hover);
    view.hover = setTimeout(() => setViewOpen(wantViewOpen()), 260);
  });
  agentView.addEventListener("focusout", () => {
    clearTimeout(view.hover);
    view.hover = setTimeout(() => setViewOpen(wantViewOpen()), 0);
  });
  agentViewCaption.addEventListener("click", () => {
    clearTimeout(view.hover);
    const open = agentView.classList.contains("open");
    // A click on a pill hover already opened keeps it open; a second click
    // closes it.
    view.pinned = !(open && view.pinned);
    setViewOpen(view.pinned || agentView.matches(":hover") && !open);
  });

  function agentViewEnabled() {
    return Services.prefs.getBoolPref(PREF_AGENT_VIEW, false);
  }

  // Keep the foreground player's controls clear even when Live view is on.
  function isYouTubePage(uri) {
    return /^https?$/.test(uri?.scheme) && /(^|\.)youtube(?:-nocookie)?\.com$/i.test(uri.asciiHost);
  }

  function viewClockText() {
    const seconds = view.run ? Math.max(0, Math.round((Date.now() - view.run.started) / 1000)) : 0;
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  }

  function showAgentView(tab, activity) {
    if (!agentViewEnabled() || isYouTubePage(gBrowser.selectedBrowser.currentURI) || !tab || tab.closing) return;
    if (!view.run) view.run = { started: Date.now(), steps: 0 };
    view.run.steps++;
    clearTimeout(view.idle);
    view.idle = setTimeout(() => endAgentView(false), VIEW_IDLE_MS);
    if (view.dismissed || !agentPanel.hidden) return;
    clearTimeout(view.done);
    agentView.classList.remove("done");
    const changed = view.tab !== tab;
    view.tab = tab;
    view.box = activity.box || null;
    view.lastStep = performance.now();
    const key = `${tab.linkedBrowser.browserId}|${tab.getAttribute("image") || ""}`;
    if (agentViewIcon.dataset.key !== key) {
      agentViewIcon.dataset.key = key;
      agentViewIcon.replaceChildren(faviconFor(tab, "slot-favicon agent-view-favicon"));
    }
    agentViewTitle.textContent = slotTitle(tab);
    if (changed) {
      const browser = tab.linkedBrowser.clientWidth ? tab.linkedBrowser : gBrowser.selectedBrowser;
      if (browser.clientWidth && browser.clientHeight) agentView.style.setProperty("--agent-view-ratio", `${browser.clientWidth} / ${browser.clientHeight}`);
    }
    agentViewPlace.textContent = tab.hidden ? "Agent tab" : `Slot ${slotIndex(tab) + 1}`;
    agentViewStage.setAttribute("aria-label", `Show ${slotTitle(tab) || "this tab"} (${agentViewPlace.textContent})`);
    agentViewStep.textContent = stepText(activity);
    if (changed && agentView.classList.contains("visible") && animationsAllowed()) {
      agentView.querySelector(".agent-view-caption").animate([{ opacity: 0, translate: "0 3px" }, { opacity: 1, translate: "0 0" }],
        { duration: 220, easing: "cubic-bezier(.16, 1, .3, 1)" });
    }
    agentView.inert = false;
    agentView.classList.add("visible", "working");
    agentView.classList.remove("thinking");
    placeViewPointer();
    // A frame right away for the new step; the stream carries on from there.
    clearTimeout(view.loop);
    view.loop = setTimeout(viewTick, 0);
    if (!view.clock) {
      agentViewClock.textContent = viewClockText();
      view.clock = setInterval(() => { agentViewClock.textContent = viewClockText(); }, 1000);
    }
  }

  // The stream: frames while the card is up, faster while the agent acts.
  function viewTick() {
    view.loop = 0;
    if (!view.tab || view.tab.closing || !agentView.classList.contains("visible") || agentView.classList.contains("done")) return;
    const acting = performance.now() - view.lastStep < VIEW_ACTING_MS;
    agentView.classList.toggle("working", acting);
    agentView.classList.toggle("thinking", !acting);
    if (agentView.classList.contains("open") && !document.hidden && window.windowState !== window.STATE_MINIMIZED) captureAgentView();
    view.loop = setTimeout(viewTick, acting ? VIEW_FAST_MS : VIEW_SLOW_MS);
  }

  // The run is over: with `done`, the card says so for a moment first.
  function endAgentView(done) {
    clearTimeout(view.idle);
    const run = view.run;
    if (!done || !run || !agentView.classList.contains("visible")) { hideAgentView(); return; }
    clearTimeout(view.loop);
    view.loop = 0;
    clearInterval(view.clock);
    view.clock = 0;
    agentView.classList.remove("working", "thinking", "aiming");
    agentView.classList.add("done");
    agentViewStep.textContent = `Done · ${run.steps} ${run.steps === 1 ? "step" : "steps"}`;
    view.run = null;
    view.dismissed = false;
    clearTimeout(view.done);
    view.done = setTimeout(restAgentView, VIEW_DONE_MS);
  }

  // The card stays while you point at it, else it leaves.
  function restAgentView() {
    if (agentView.matches(":hover, :focus-within")) { view.done = setTimeout(restAgentView, 1200); return; }
    hideAgentView();
  }

  // Off the screen. `keepRun` when the run goes on where you can see it
  // (you switched to its tab, or opened the agent gallery).
  function hideAgentView({ keepRun = false } = {}) {
    clearTimeout(view.loop);
    clearTimeout(view.done);
    clearInterval(view.clock);
    view.loop = 0;
    view.clock = 0;
    view.tab = null;
    view.token++;
    if (!keepRun) {
      clearTimeout(view.idle);
      view.run = null;
      view.dismissed = false;
    }
    agentView.inert = true;
    clearTimeout(view.hover);
    view.pinned = false;
    setViewOpen(false);
    agentView.classList.remove("visible", "working", "thinking", "done");
  }

  async function captureAgentView() {
    const tab = view.tab;
    const global = tab && !tab.closing ? tab.linkedBrowser.browsingContext?.currentWindowGlobal : null;
    if (!global || view.capturing) return;
    const reference = gBrowser.selectedBrowser;
    const width = tab.linkedBrowser.clientWidth || reference.clientWidth || 1280;
    const height = tab.linkedBrowser.clientHeight || reference.clientHeight || 800;
    const stageWidth = agentViewStage.clientWidth || 320;
    const scale = Math.min(1, stageWidth * (window.devicePixelRatio || 1) / width);
    const token = ++view.token;
    view.capturing = true;
    let bitmap;
    try {
      bitmap = await global.drawSnapshot(new DOMRect(0, 0, width, height), scale, "white");
    } catch {
      return;
    } finally {
      view.capturing = false;
    }
    if (token !== view.token || view.tab !== tab) { bitmap.close?.(); return; }
    // Into the canvas behind, then over the one in front: frames fade into
    // each other instead of blinking.
    const next = agentViewCanvases[1 - view.front];
    const last = agentViewCanvases[view.front];
    next.width = bitmap.width;
    next.height = bitmap.height;
    next.getContext("2d").drawImage(bitmap, 0, 0);
    bitmap.close?.();
    next.classList.add("front");
    last.classList.remove("front");
    view.front = 1 - view.front;
    if (agentView.classList.contains("has-frame") && animationsAllowed()) {
      next.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: "linear" });
    }
    view.size = { width, height };
    agentView.style.setProperty("--agent-view-ratio", `${width} / ${height}`);
    agentView.classList.add("has-frame");
    placeViewPointer();
  }

  function placeViewPointer() {
    const box = view.box;
    const size = view.size;
    const show = Boolean(box && size) && !agentView.classList.contains("done");
    agentView.classList.toggle("aiming", show);
    if (!show) return;
    const k = agentViewStage.clientWidth / size.width;
    agentViewRing.style.translate = `${(box.x * k - 2).toFixed(1)}px ${(box.y * k - 2).toFixed(1)}px`;
    agentViewRing.style.width = `${Math.max(8, box.width * k + 4).toFixed(1)}px`;
    agentViewRing.style.height = `${Math.max(8, box.height * k + 4).toFixed(1)}px`;
    agentViewPointer.style.translate = `${((box.x + Math.min(box.width / 2, 28)) * k).toFixed(1)}px ${((box.y + box.height / 2) * k).toFixed(1)}px`;
  }

  agentViewStage.addEventListener("click", () => {
    const tab = view.tab;
    hideAgentView({ keepRun: true });
    if (tab?.hidden) showAgentTab(tab);
    else if (tab) activate(tab);
  });
  agentViewClose.addEventListener("click", () => {
    view.dismissed = Boolean(view.run);
    hideAgentView({ keepRun: true });
  });

  // The side chat's agent finished its reply.
  function agentFinished() {
    if (view.run) endAgentView(true);
  }

  // An agent Still has not met asks once, in a pill like the toast at the
  // bottom centre: "Claude Code wants to use Still as you", Not now, Allow.
  // It stays until answered (the bridge gives up after two minutes) and
  // never takes focus from the page; Esc on it is Not now. Several asking
  // wait their turn.
  const askName = h("strong");
  const askNo = h("button", { type: "button", text: localize("Not now") });
  const askYes = h("button", { type: "button", class: "primary", text: localize("Allow") });
  const agentAsk = h("div", { id: "still-agent-ask", role: "group", "aria-label": "An agent asks to use Still" },
    h("span", { class: "ask-glyph", "aria-hidden": "true" }, icon("agent", "agents-mode-icon", ["agent-star", "agent-orbit"])),
    h("span", { class: "ask-text" }, askName, " wants to use Still as you"), askNo, askYes);
  agentAsk.title = "It could use the sites you are signed in to, click, type and read pages";
  layer.append(agentAsk);
  const asking = new Map();
  let askingNow = null;
  function askAgent(client) {
    let entry = asking.get(client);
    if (!entry) {
      entry = {};
      entry.promise = new Promise((resolve) => { entry.resolve = resolve; });
      asking.set(client, entry);
      if (!askingNow) nextAsk();
    }
    return entry.promise;
  }
  function nextAsk() {
    const next = asking.keys().next();
    askingNow = next.done ? null : next.value;
    if (!askingNow) { agentAsk.classList.remove("show"); return; }
    askName.textContent = askingNow;
    agentAsk.classList.add("show");
    agentLive.textContent = `${askingNow} wants to use Still as you. Allow or Not now, at the bottom of the window.`;
  }
  function answerAsk(client, yes, { quiet = false } = {}) {
    const entry = asking.get(client);
    if (!entry) return;
    asking.delete(client);
    entry.resolve(yes);
    if (!quiet) showToast(yes ? `${client} can use Still now. Settings takes it back` : `${client} was turned away this time`);
    if (askingNow === client) nextAsk();
  }
  askYes.addEventListener("click", () => answerAsk(askingNow, true));
  askNo.addEventListener("click", () => answerAsk(askingNow, false));
  agentAsk.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && askingNow) { event.preventDefault(); event.stopPropagation(); answerAsk(askingNow, false); }
  });
  const unaskAgent = (client) => answerAsk(client, false, { quiet: true });

  // An agent asked while agents are off: say so, with the way to Settings.
  function agentRefused(client) {
    showToast(`${client} asked to use Still. Agents are off`, { label: localize("Settings"), run: () => showSettings({ section: "agents" }) });
  }

  function updateAgent({ clients = [], engine = false, activity } = {}) {
    const before = new Set(agentState.clients);
    agentState.clients = clients;
    agentState.engine = engine;
    const connected = clients.length > 0;
    const arrived = clients.filter((name) => !before.has(name));
    // The agent gallery lives on the utility button ("Agent tabs").
    agentButton.hidden = true;
    const label = connected ? `${agentNames()} ${new Set(clients).size > 1 ? "are" : "is"} using Still` : "No agent connected";
    agentButton.title = label;
    agentButton.setAttribute("aria-label", label);
    if (arrived.length) {
      agentLive.textContent = `${new Intl.ListFormat("en").format(arrived)} connected. Focus Stop to end agent access.`;
      showConnectionNotice();
    } else if (connected && agentNarration.matches(".connecting, .expanded") && !agentNarration.classList.contains("visible")) {
      setAgentNotice(null, "Connected");
    }
    if (!connected) {
      finishConnectionNotice();
      clearAgentBusy();
      hideAgentPanel();
      settleAgentTurn();
      hideAgentOverlays();
      endAgentView(true);
      if (before.size) agentLive.textContent = "Agent disconnected";
    }
    if (activity?.label) {
      agentState.activity = { ...activity, at: Date.now() };
      logStep(agentState.activity);
      markAgentUse(agentState.activity);
      startAgentTurn();
      const tab = tabByBrowserId(activity.tab);
      const onScreen = agentOnScreen(tab);
      layer.classList.toggle("agent-acting", onScreen);
      if (onScreen && activity.box) aimPointer(tab, activity);
      else if (onScreen) narrateAgent(activity);
      if (onScreen && /^(reading|looking at) the page/i.test(activity.label)) agentScan(tab);
      if (onScreen && !/^typing/i.test(activity.label)) agentFocus.classList.remove("typing");
      if (onScreen && view.tab === tab) hideAgentView({ keepRun: true });
      else if (!onScreen && tab) showAgentView(tab, activity);
      markAgentBusy(tab);
      clearTimeout(agentState.idleTimer);
      agentState.idleTimer = setTimeout(() => {
        settleAgentTurn();
        layer.classList.remove("agent-acting");
        renderAgentChips();
        refreshAgentPanel();
      }, 1400);
    }
    renderAgentChips();
    if (activity?.label) refreshAgentPanel();
    else if (!agentPanel.hidden) renderAgentPanel();
  }

  // Your switching away takes the agent's pointer off the page it was on.
  gBrowser.tabContainer.addEventListener("TabSelect", () => {
    hideAgentOverlays();
    if (isYouTubePage(gBrowser.selectedBrowser.currentURI)) hideAgentView();
    else if (view.tab === gBrowser.selectedTab) hideAgentView({ keepRun: true });
  });
  gBrowser.tabContainer.addEventListener("TabClose", (event) => {
    // The agent closed the tab it worked in: done, unless it carries on in
    // another tab right away.
    if (view.tab === event.target) {
      view.tab = null;
      clearTimeout(view.loop);
      clearTimeout(view.idle);
      view.idle = setTimeout(() => endAgentView(true), 1200);
    }
    if (event.target.stillAgent) Promise.resolve().then(renderAgentChips);
  });

  // Agent tabs come back hidden after a restart.
  function restoreAgentTabs() {
    for (const tab of gBrowser.tabs) {
      let marked = "";
      try { marked = SessionStore.getCustomTabValue(tab, AGENT_KEY); } catch {}
      if (marked !== "1") continue;
      tab.stillAgent = true;
      tab.stillAgentUsed = Date.now();
      if (!tab.selected) gBrowser.hideTab(tab);
    }
    renderAgentChips();
  }

  // ------------------------------------------------------ download pages
  // A link that turns out to be a file leaves its new slot empty. That slot
  // shows the download instead: the file, live progress, and what to do
  // with it. The page is chrome drawn over the slot's blank browser, so it
  // slides with the slot and reads the download directly.

  const DOWNLOAD_KEY = "still-download";
  const downloadPages = new Map();     // tab -> page

  function downloadName(download) {
    try { return PathUtils.filename(download.target.path); } catch { return "Download"; }
  }

  function downloadHost(download) {
    try { return new URL(download.source.url).host || download.source.url; } catch { return download.source?.url || ""; }
  }

  function bytes(value) {
    const [amount, unit] = lazy.DownloadUtils.convertByteUnits(Math.max(0, value || 0));
    return `${amount} ${unit}`;
  }

  // A blank slot opened just for this file (not a page that started one).
  function freshTabFor(download) {
    const id = download.source?.browsingContextId;
    if (!id) return null;
    const tab = gBrowser.tabs.find((candidate) => candidate.linkedBrowser?.browsingContext?.id === id);
    if (!tab || tab.closing || downloadPages.has(tab)) return null;
    const browser = tab.linkedBrowser;
    const blank = !browser.currentURI || browser.currentURI.spec === "about:blank";
    return blank && !browser.canGoBack ? tab : null;
  }

  function downloadState(download) {
    if (download.succeeded) return "done";
    if (download.error) return download.error.becauseBlocked ? "blocked" : "failed";
    if (download.canceled) return download.hasPartialData ? "paused" : "canceled";
    return "running";
  }

  function buildDownloadPage(tab) {
    const fileIcon = h("img", { class: "dl-file", alt: "" });
    const badge = h("span", { class: "dl-badge", "aria-hidden": "true" });
    const name = h("h1", { class: "dl-name" });
    const meta = h("p", { class: "dl-meta" });
    const fill = h("span", { class: "dl-fill" });
    const bar = h("div", { class: "dl-bar", role: "progressbar", "aria-label": "Download progress" }, fill);
    const status = h("p", { class: "dl-status" });
    const actions = h("div", { class: "dl-actions" });
    const live = h("p", { class: "dl-live", role: "status", "aria-live": "polite" });
    const root = h("section", { class: "still-download-page", "aria-label": "Download" },
      h("div", { class: "dl-body" },
        h("div", { class: "dl-icon" }, fileIcon, badge),
        name, meta, bar, status, actions, live));
    fileIcon.addEventListener("error", () => fileIcon.replaceWith(icon("file", "dl-file dl-file-generic")), { once: true });
    return { tab, root, fileIcon, badge, name, meta, bar, fill, status, actions, live, download: null, kind: "", timeLeft: -1, buttons: "" };
  }

  function downloadButton(label, run, primary = false) {
    return h("button", { type: "button", class: primary ? "dl-button primary" : "dl-button", text: label,
      onclick: () => Promise.resolve().then(run).catch(() => showToast("That did not work. Try again from Downloads.")) });
  }

  function renderDownloadPage(page) {
    const download = page.download;
    if (!download) {
      page.root.dataset.state = "missing";
      page.name.textContent = page.missingName || "Download";
      page.meta.textContent = "This download is no longer in your list.";
      page.status.textContent = "";
      page.actions.replaceChildren();
      return;
    }
    const kind = downloadState(download);
    const fileName = downloadName(download);
    if (page.name.textContent !== fileName) { page.name.textContent = fileName; page.name.title = download.target.path; }
    const iconSrc = `moz-icon://${encodeURIComponent(fileName)}?size=64`;
    if (page.fileIcon.isConnected && page.fileIcon.getAttribute("src") !== iconSrc) page.fileIcon.src = iconSrc;
    const total = download.hasProgress ? download.totalBytes : 0;
    page.meta.textContent = [downloadHost(download), total ? bytes(total) : ""].filter(Boolean).join(" · ");
    page.root.dataset.state = kind;
    const known = download.hasProgress && download.totalBytes > 0;
    page.bar.classList.toggle("indeterminate", kind === "running" && !known);
    const progress = kind === "done" ? 1 : known ? download.currentBytes / download.totalBytes : 0;
    page.fill.style.transform = `scaleX(${Math.max(0, Math.min(1, progress))})`;
    if (known) page.bar.setAttribute("aria-valuenow", String(Math.round(progress * 100)));
    else page.bar.removeAttribute("aria-valuenow");

    let text = "";
    if (kind === "running") {
      if (!download.currentBytes) text = "Starting download";
      else {
        const parts = [known ? `${Math.floor(progress * 100)}%` : "", known ? lazy.DownloadUtils.getTransferTotal(download.currentBytes, download.totalBytes) : `${bytes(download.currentBytes)} so far`];
        if (download.speed > 0) parts.push(`${bytes(download.speed)}/s`);
        if (known && download.speed > 0) {
          const [left, last] = lazy.DownloadUtils.getTimeLeft((download.totalBytes - download.currentBytes) / download.speed, page.timeLeft);
          page.timeLeft = last;
          parts.push(left);
        }
        text = parts.filter(Boolean).join(" · ");
      }
    } else if (kind === "done") {
      let folder = "";
      try { folder = PathUtils.filename(PathUtils.parent(download.target.path)); } catch {}
      text = folder ? `Saved in ${folder}` : "Saved";
    } else if (kind === "paused") {
      text = known ? `Paused at ${lazy.DownloadUtils.getTransferTotal(download.currentBytes, download.totalBytes)}` : `Paused at ${bytes(download.currentBytes)}`;
    } else if (kind === "canceled") {
      text = "Canceled";
    } else if (kind === "blocked") {
      text = "Firefox blocked this file because it may be harmful.";
    } else {
      text = "Couldn't finish the download. Check your connection, then try again.";
    }
    if (page.status.textContent !== text) page.status.textContent = text;

    // Rebuild the buttons only when the set changes, so a click never lands
    // on a button that was swapped out under the pointer.
    const set = `${kind}|${download.hasPartialData}`;
    if (page.buttons !== set) {
      page.buttons = set;
      const buttons = [];
      if (kind === "done") {
        buttons.push(downloadButton("Open", () => download.launch(), true));
        buttons.push(downloadButton("Show in folder", () => download.showContainingDirectory()));
      } else if (kind === "running") {
        if (download.hasPartialData) buttons.push(downloadButton("Pause", () => download.cancel()));
        buttons.push(downloadButton("Cancel", async () => { await download.cancel(); await download.removePartialData(); }));
      } else if (kind === "paused") {
        buttons.push(downloadButton("Resume", () => download.start(), true));
        buttons.push(downloadButton("Cancel", () => download.removePartialData()));
      } else if (kind === "canceled" || kind === "failed") {
        buttons.push(downloadButton(kind === "failed" ? localize("Try again") : localize("Download again"), () => download.start(), true));
      }
      page.actions.replaceChildren(...buttons);
    }
    if (page.kind !== kind) {
      if (page.kind) page.live.textContent = { done: `${fileName} downloaded`, failed: `${fileName} failed`, blocked: `${fileName} blocked`, paused: "Paused", canceled: "Canceled", running: "Downloading" }[kind];
      page.kind = kind;
      page.badge.replaceChildren(kind === "running" ? icon("download") : kind === "done" ? icon("check") : kind === "paused" ? icon("pause") : icon("alert"));
    }
    if (syncDownloadTitle(page)) queueRender();
  }

  // The slot's title follows the file name.
  function syncDownloadTitle(page) {
    const title = page.download ? downloadName(page.download) : page.missingName || "Download";
    if (page.tab.stillDownloadTitle === title) return false;
    page.tab.stillDownloadTitle = title;
    return true;
  }

  function mountDownloadPage(page) {
    const stack = page.tab.linkedBrowser?.closest(".browserStack");
    if (!stack || page.root.parentNode === stack) return;
    stack.append(page.root);
  }

  function showDownloadPage(tab, download, missingName = "") {
    let page = downloadPages.get(tab);
    if (!page) {
      page = buildDownloadPage(tab);
      downloadPages.set(tab, page);
    }
    page.download = download;
    page.missingName = missingName;
    tab.stillDownload = page;
    renderDownloadPage(page);
    mountDownloadPage(page);
    if (download) {
      try {
        window.SessionStore?.setCustomTabValue(tab, DOWNLOAD_KEY, JSON.stringify({ url: download.source.url, path: download.target.path }));
      } catch {}
    }
    if (state.overflow?.tab === tab) state.overflow.update();
    queueRender();
  }

  function removeDownloadPage(tab) {
    const page = downloadPages.get(tab);
    if (!page) return;
    downloadPages.delete(tab);
    page.root.remove();
    delete tab.stillDownload;
    delete tab.stillDownloadTitle;
    try { window.SessionStore?.deleteCustomTabValue(tab, DOWNLOAD_KEY); } catch {}
    queueRender();
  }

  async function watchDownloads() {
    const list = await lazy.Downloads.getList(lazy.Downloads.ALL);
    let replaying = true;
    const known = [];
    await list.addView({
      onDownloadAdded(download) {
        if (replaying) { known.push(download); return; }
        const tab = freshTabFor(download);
        if (tab) showDownloadPage(tab, download);
      },
      onDownloadChanged(download) {
        for (const page of downloadPages.values()) if (page.download === download) renderDownloadPage(page);
      },
      onDownloadRemoved(download) {
        for (const page of downloadPages.values()) {
          if (page.download === download) { page.missingName = downloadName(download); page.download = null; renderDownloadPage(page); }
        }
      }
    });
    replaying = false;
    // A link that started Still may have begun its download before this.
    for (const download of known) {
      if (download.stopped || Date.now() - download.startTime > 30000) continue;
      const tab = freshTabFor(download);
      if (tab) showDownloadPage(tab, download);
    }
    // Slots that showed a download before a restart show it again.
    for (const tab of gBrowser.tabs) {
      let saved = null;
      try { saved = JSON.parse(window.SessionStore?.getCustomTabValue(tab, DOWNLOAD_KEY) || "null"); } catch {}
      if (!saved?.path || downloadPages.has(tab)) continue;
      const download = known.find((item) => item.target.path === saved.path && item.source.url === saved.url) || null;
      let name = "";
      try { name = PathUtils.filename(saved.path); } catch {}
      showDownloadPage(tab, download, name);
    }
  }

  // ---------------------------------------------------------------- peek
  // Shift+click a link: its page opens in a card over the current slot and
  // takes none of the five. Esc, a click beside the card or its close button
  // puts it away. "Open in slot" gives the page a slot (see promotePeek).
  const PREF_PEEK = "still.peek.enabled";
  // A compact peek holds a small tool for the page behind it (the ad
  // blocker's controls): narrow, labelled with that page, no "Open in slot".
  const peek = { browser: null, url: "", handoff: null, handoffTimer: 0, label: "", iconUrl: "" };
  const peekIcon = h("span", { class: "peek-icon", "aria-hidden": "true" });
  const peekTitle = h("strong", { class: "peek-title" });
  const peekHost = h("span", { class: "peek-host" });
  const peekOpen = h("button", { type: "button", class: "peek-open", title: "Open in a slot" },
    icon("open-external", "control-icon"),
    h("span", { text: "Open in slot" }));
  const peekClose = h("button", { type: "button", class: "peek-close", title: "Close (Esc)", "aria-label": "Close peek" },
    icon("close", "control-icon"));
  const peekFrame = h("div", { class: "peek-frame" });
  const peekCard = h("section", { id: "still-peek-card", role: "dialog", "aria-label": "Peek at a link" },
    h("header", { class: "peek-bar" }, peekIcon, h("span", { class: "peek-copy" }, peekTitle, peekHost), peekOpen, peekClose),
    peekFrame);
  const peekBackdrop = h("div", { id: "still-peek", hidden: true }, peekCard);
  layer.insertBefore(peekBackdrop, replacementBackdrop);

  function peekEnabled() {
    return Services.prefs.getBoolPref(PREF_PEEK, true);
  }

  function peekUrl() {
    try { return peek.browser.currentURI.spec; } catch { return peek.url; }
  }

  function updatePeekBar() {
    if (!peek.browser) return;
    let url = peekUrl() === "about:blank" ? peek.url : peekUrl();
    let host = "";
    try { host = new URL(url).host.replace(/^www\./, ""); } catch {}
    if (peek.label) { host = peek.label; url = peek.iconUrl || url; }
    const title = peek.browser.contentTitle || host || url;
    if (peekTitle.textContent !== title) peekTitle.textContent = title;
    peekHost.textContent = host;
    peekCard.setAttribute("aria-label", `Peek: ${title}`);
    const key = host;
    if (peekIcon.dataset.key === key) return;
    peekIcon.dataset.key = key;
    const letter = () => h("span", { class: "slot-favicon placeholder", text: (host || "·").charAt(0).toLocaleUpperCase() });
    if (!/^https?:/i.test(url)) { peekIcon.replaceChildren(letter()); return; }
    const img = h("img", { class: "slot-favicon", alt: "", src: `page-icon:${url}` });
    img.addEventListener("error", () => img.replaceWith(letter()), { once: true });
    peekIcon.replaceChildren(img);
  }

  function loadPeek(url, params = {}) {
    peek.url = url;
    peek.browser.loadURI(Services.io.newURI(url), {
      triggeringPrincipal: params.triggeringPrincipal || Services.scriptSecurityManager.createNullPrincipal({}),
      referrerInfo: params.referrerInfo,
      policyContainer: params.policyContainer,
      hasValidUserGestureActivation: true
    });
    updatePeekBar();
  }

  function openPeek(url, params = {}) {
    peek.label = params.label || "";
    peek.iconUrl = params.iconUrl || "";
    peekCard.toggleAttribute("compact", Boolean(params.compact));
    if (peek.browser) { peekIcon.dataset.key = ""; loadPeek(url, params); return; }
    hideUtilityPanel();
    const browser = document.createXULElement("browser");
    const attributes = {
      type: "content", remote: "true", maychangeremoteness: "true", messagemanagergroup: "browsers",
      remoteType: window.E10SUtils?.WEB_REMOTE_TYPE || "web", class: "peek-browser",
      autocompletepopup: "PopupAutoComplete", selectmenulist: "ContentSelectDropdown"
    };
    if (params.userContextId) attributes.usercontextid = String(params.userContextId);
    for (const [name, value] of Object.entries(attributes)) browser.setAttribute(name, value);
    browser.addEventListener("pagetitlechanged", updatePeekBar);
    peekFrame.replaceChildren(browser);
    peek.browser = browser;
    peekIcon.dataset.key = "";
    peekTitle.textContent = "";
    peekBackdrop.hidden = false;
    loadPeek(url, params);
    browser.focus();
    if (animationsAllowed()) {
      peekBackdrop.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: "cubic-bezier(0, 0, .58, 1)" });
      peekCard.animate([{ opacity: 0, transform: "translateY(18px) scale(.965)" }, { opacity: 1, transform: "none" }],
        { duration: 320, easing: "cubic-bezier(.16, 1, .3, 1)" });
    } else {
      peekBackdrop.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 150 });
    }
  }

  // `grow` is the hand-off to a slot: the card swells slightly as it fades,
  // as if it became the page behind it.
  function closePeek({ grow = false, focus = true } = {}) {
    const browser = peek.browser;
    if (!browser) return;
    if (peek.handoff && !grow) { finishHandoff(); return; }
    peek.browser = null;
    peek.url = "";
    const done = () => {
      if (peek.browser) return;
      peekBackdrop.hidden = true;
      browser.remove();
    };
    if (focus) gBrowser.selectedBrowser.focus();
    const duration = animationsAllowed() ? (grow ? 220 : 160) : 120;
    peekBackdrop.animate([{ opacity: 1 }, { opacity: 0 }], { duration, easing: "cubic-bezier(.42, 0, 1, 1)", fill: "forwards" })
      .finished.then(done, done);
    if (animationsAllowed()) {
      peekCard.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: grow ? "scale(1.035)" : "translateY(8px) scale(.98)" }],
        { duration, easing: grow ? "cubic-bezier(.23, 1, .32, 1)" : "cubic-bezier(.42, 0, 1, 1)", fill: "forwards" });
    }
    window.setTimeout(() => {
      for (const node of [peekBackdrop, peekCard]) for (const animation of node.getAnimations()) animation.cancel();
    }, duration + 40);
  }

  // The page moves into a slot: a free one, else the start page's slot.
  // Firefox keeps a tab's page and its listeners together, so the slot loads
  // it again (mostly from cache) while the card stays in front, and the card
  // only lets go once the slot has the page. With every slot in use, the
  // slot chooser decides.
  function promotePeek() {
    if (!peek.browser || peek.handoff || peekCard.hasAttribute("compact")) return;
    const url = peekUrl();
    const tabs = slotTabs();
    const home = tabs.find(isHomeTab);
    if (tabs.length >= slotCapacity() && !home) {
      closePeek({ focus: false });
      gBrowser.addTrustedTab(url);
      return;
    }
    let tab;
    state.bypassLimit = true;
    try {
      tab = gBrowser.addTrustedTab(url, { skipAnimation: true });
    } finally {
      state.bypassLimit = false;
    }
    if (tabs.length >= slotCapacity() && home) {
      gBrowser.moveTabTo(tab, { tabIndex: tabPos(home), forceUngrouped: true });
      gBrowser.removeTab(home, { animate: false });
    }
    peek.handoff = tab.linkedBrowser;
    peek.handoffTimer = window.setTimeout(finishHandoff, 1600);
    state.nextDirection = 0;
    gBrowser.selectedTab = tab;
  }

  function finishHandoff() {
    const browser = peek.handoff;
    if (!browser) return;
    window.clearTimeout(peek.handoffTimer);
    peek.handoff = null;
    closePeek({ grow: true, focus: false });
    if (browser === gBrowser.selectedBrowser) browser.focus();
  }

  peekOpen.addEventListener("click", promotePeek);
  peekClose.addEventListener("click", () => closePeek());
  peekBackdrop.addEventListener("pointerdown", (event) => {
    if (event.target === peekBackdrop) closePeek();
  });
  peekCard.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.target.closest?.("button")) {
      event.preventDefault();
      promotePeek();
    }
  });
  gBrowser.tabContainer.addEventListener("TabSelect", () => {
    if (peek.handoff && gBrowser.selectedBrowser !== peek.handoff) finishHandoff();
    else if (peek.browser && !peek.handoff) closePeek({ focus: false });
  });

  // Firefox opens Shift+clicked links in a new window. With peek on, a
  // link clicked in a slot (or in the peek itself) opens in the card instead.
  const originalOpenLinkIn = window.openLinkIn;
  window.openLinkIn = function stillOpenLinkIn(url, where, params = {}) {
    const opener = params?.openerBrowser;
    if (where === "window" && peekEnabled() && opener && /^https?:/i.test(String(url))
        && !params.isContentWindowPrivate && (opener === peek.browser || gBrowser.browsers.includes(opener))) {
      openPeek(String(url), params);
      return null;
    }
    return originalOpenLinkIn.call(this, url, where, params);
  };

  // --------------------------------------------------- five-slot limit
  // Firefox may open a sixth tab (links, window.open, other apps). The tab is
  // kept so opener relationships survive; Still then reuses an empty home
  // slot or asks which slot the page should replace.

  function replacementRow(tab) {
    const row = h("button", { type: "button", class: "replacement-slot" },
      faviconFor(tab, "slot-favicon replacement-favicon"),
      h("span", { class: "replacement-copy" },
        h("strong", { text: slotTitle(tab) }),
        h("span", { text: displayUrl(tabUrl(tab)) || "Start page" })),
      h("span", { class: "replacement-action", text: "Replace" }));
    row.addEventListener("click", () => resolveOverflow(tab));
    return row;
  }

  function showOverflow(newTab) {
    if (state.overflow) {
      // Only one decision at a time; an extra page waits as the newest choice.
      closeOverflowTab(state.overflow.tab);
    }
    state.overflow = { tab: newTab };
    const update = () => {
      const url = newTab.stillDownloadTitle ? `Download: ${newTab.stillDownloadTitle}` : displayUrl(tabUrl(newTab)) || newTab.label || "New page";
      replacementUrl.textContent = url;
      replacementUrl.title = url;
    };
    update();
    state.overflow.update = update;
    replacementList.replaceChildren(...slotTabs().filter((tab) => tab !== newTab).map(replacementRow));
    replacementBackdrop.hidden = false;
    window.requestAnimationFrame(() => replacementBackdrop.classList.add("visible"));
    replacementList.firstElementChild?.focus();
  }

  function hideOverflowDialog() {
    replacementBackdrop.classList.remove("visible");
    setTimeout(() => { if (!replacementBackdrop.classList.contains("visible")) replacementBackdrop.hidden = true; }, 160);
  }

  function closeOverflowTab(tab) {
    if (tab && !tab.closing) gBrowser.removeTab(tab, { animate: false });
  }

  function resolveOverflow(replacedTab) {
    const overflow = state.overflow;
    if (!overflow) return;
    state.overflow = null;
    hideOverflowDialog();
    const { tab } = overflow;
    if (tab.closing) return;
    if (replacedTab.closing || !gBrowser.tabs.includes(replacedTab)) { showOverflow(tab); return; }
    const direction = Math.sign(slotIndex(replacedTab) - slotIndex(gBrowser.selectedTab));
    // The new page takes the chosen slot's place, then that slot closes.
    gBrowser.moveTabTo(tab, { tabIndex: tabPos(replacedTab), forceUngrouped: true });
    state.nextDirection = direction;
    gBrowser.selectedTab = tab;
    closeSlot(replacedTab);
  }

  function cancelOverflow() {
    const overflow = state.overflow;
    if (!overflow) return;
    state.overflow = null;
    hideOverflowDialog();
    const download = overflow.tab.stillDownload?.download;
    closeOverflowTab(overflow.tab);
    if (download && !download.stopped) showToast(`${downloadName(download)} keeps downloading. It is in Downloads.`);
  }

  replacementCancel.addEventListener("click", cancelOverflow);
  replacementBackdrop.addEventListener("pointerdown", (event) => {
    if (event.target === replacementBackdrop) cancelOverflow();
  });

  function handleTabOpen(event) {
    const tab = event.target;
    queueRender();
    notifyPeers();
    if (state.agentOpening) { adoptAgentTab(tab); return; }
    if (!state.restored || state.bypassLimit || tab.hidden) return;
    const tabs = slotTabs();
    if (tabs.length <= Math.max(1, slotCapacity())) return;
    const home = tabs.find((candidate) => candidate !== tab && isHomeTab(candidate));
    if (home) {
      gBrowser.moveTabTo(tab, { tabIndex: tabPos(home), forceUngrouped: true });
      const wasSelected = gBrowser.selectedTab === home;
      if (wasSelected) gBrowser.selectedTab = tab;
      gBrowser.removeTab(home, { animate: false });
      return;
    }
    showOverflow(tab);
  }

  // With every slot taken, a new page (a link from another app, a link that
  // opens a new tab) loads in the background, so the page you are on stays
  // put until you pick the slot it replaces. Free slots behave as before.
  const originalAddTab = gBrowser.addTab;
  gBrowser.addTab = function stillAddTab(uri, options = {}) {
    const opener = options?.openerBrowser && gBrowser.getTabForBrowser(options.openerBrowser);
    if (opener?.stillAgent && opener.hidden) {
      state.agentOpening++;
      try { return originalAddTab.call(this, uri, { ...options, inBackground: true }); } finally { state.agentOpening--; }
    }
    if (state.restored && !state.bypassLimit && !options?.inBackground && !options?.createLazyBrowser) {
      const tabs = slotTabs();
      if (tabs.length >= slotCapacity() && !tabs.some(isHomeTab)) options = { ...options, inBackground: true };
    }
    return originalAddTab.call(this, uri, options);
  };

  // Ctrl+T and the new-tab command respect the slot limit up front.
  const originalOpenTab = BrowserCommands.openTab.bind(BrowserCommands);
  BrowserCommands.openTab = function stillOpenTab(options = {}) {
    if (!options.url && slotTabs().length >= slotCapacity()) {
      openNewSlot({});
      return;
    }
    state.nextDirection = slotTabs().length ? 1 : 0;
    originalOpenTab(options);
  };

  // Window title: the page, then Still (no Firefox branding in the taskbar).
  gBrowser.getWindowTitleForBrowser = function stillWindowTitle(browser) {
    const tab = gBrowser.getTabForBrowser(browser);
    const title = tab && !isHomeUrl(tabUrl(tab)) ? slotTitle(tab) : "";
    return title ? `${title} · Still` : "Still";
  };
  gBrowser.updateTitlebar();

  window.openLocation = function stillOpenLocation() {
    beginEdit(gBrowser.selectedTab);
  };

  // Firefox focuses its address bar (hidden here) for new tabs and some
  // shortcuts. Send that focus to Still's start page or slot editor instead
  // so typing never disappears into an invisible field.
  gURLBar.inputField?.addEventListener("focus", () => {
    window.setTimeout(() => {
      if (!gURLBar.focused) return;
      const tab = gBrowser.selectedTab;
      if (isHomeUrl(tabUrl(tab))) gBrowser.selectedBrowser.focus();
      else beginEdit(tab);
    }, 0);
  });

  // ------------------------------------------------------------- events

  const tabEvents = ["TabAttrModified", "TabMove", "TabShow", "TabHide", "TabPinned", "TabUnpinned", "SSTabRestoring", "SSTabRestored", "TabBrowserInserted", "TabBrowserDiscarded"];
  for (const type of tabEvents) gBrowser.tabContainer.addEventListener(type, queueRender);
  // Agent tabs shown or hidden change how many slots the other windows have.
  for (const type of ["TabShow", "TabHide"]) gBrowser.tabContainer.addEventListener(type, notifyPeers);
  // A closing window gives its slots back to the others.
  window.addEventListener("unload", () => {
    const peers = stillWindows();
    Services.tm.dispatchToMainThread(() => { for (const win of peers) if (!win.closed) win.StillChrome?.queueRender?.(); });
  });
  gBrowser.tabContainer.addEventListener("TabOpen", handleTabOpen);

  // A slot on screen that never woke up (still pending, or blank while
  // SessionStore holds its page) is grey and ignores Reload. Load its saved
  // page directly instead of leaving it stuck.
  function stuckSlot(tab) {
    if (!tab || tab.closing || tab.hasAttribute("busy") || tab.stillDownload) return false;
    let blank = false;
    try { blank = tab.linkedBrowser.currentURI.spec === "about:blank"; } catch { blank = true; }
    return tab.hasAttribute("pending") || (blank && !!savedTabUrl(tab));
  }

  // Brings the user-selected slot's panel to the front of Firefox's deck.
  // Only acts when gBrowser.selectedTab and tabContainer.selectedItem agree,
  // so it can never fight a tab switch or teleport the user to a stale tab.
  function showSlotPanel(tab) {
    if (!tab || tab.closing || !shownTabs().includes(tab)) return false;
    if (tab === gBrowser.selectedTab && gBrowser.tabContainer.selectedItem !== tab) return false;
    if (!tab.linkedPanel && tab === gBrowser.selectedTab) {
      try { gBrowser.insertBrowser(tab); } catch (error) { console.error("Still could not attach a slot panel", error); }
    }
    const panel = panelOf(tab);
    if (!panel) return false;
    if (!tab.splitview) {
      const panels = gBrowser.tabpanels;
      const index = Array.prototype.indexOf.call(panels.children, panel);
      const selectedPanels = panels.querySelectorAll(":scope > .deck-selected");
      const wrongDeck = !panel.classList.contains("deck-selected")
        || selectedPanels.length !== 1
        || panels._selectedPanel !== panel;
      if (index !== -1 && wrongDeck) {
        finishSlide();
        for (const other of selectedPanels) if (other !== panel) other.classList.remove("deck-selected");
        state.nextDirection = 0;
        panels._selectedPanel = panel;
        panels.updateSelectedIndex(index);
      }
      if (!state.strip && panel.matches(".still-slide-in, .still-slide-out")) {
        panel.getAnimations().forEach((animation) => animation.cancel());
        panel.classList.remove("still-slide-in", "still-slide-out");
      }
    }
    const browser = tab.linkedBrowser;
    if (browser?.isRemoteBrowser && browser.frameLoader?.remoteTab) {
      try {
        browser.preserveLayers(false);
        if (!browser.renderLayers) browser.renderLayers = true;
        if (!browser.docShellIsActive) browser.docShellIsActive = true;
      } catch (error) { console.error("Still could not activate a slot", error); }
    }
    return true;
  }

  function wakeStuckSlot(tab) {
    if (!stuckSlot(tab)) return false;
    const url = savedTabUrl(tab);
    try {
      if (url) loadInTab(tab, url);
      else gBrowser.reloadTab(tab);
      showSlotPanel(tab);
      return true;
    } catch (error) { console.error("Still could not wake a slot", error); return false; }
  }

  function shownTabs() {
    const selected = gBrowser.selectedTab;
    return selected.splitview ? gBrowser.tabs.filter((tab) => tab.splitview === selected.splitview) : [selected];
  }

  let wakeCheck = 0;
  gBrowser.tabContainer.addEventListener("TabSelect", () => {
    clearTimeout(wakeCheck);
    const selected = gBrowser.selectedTab;
    // Only wake genuinely pending/sleeping slots (e.g. if the user opted into
    // sleep in Settings). Never touch healthy live tabs or force deck changes.
    const check = (attempt) => {
      if (gBrowser.selectedTab !== selected) return;
      const waking = shownTabs().filter((tab) => attempt === 0
        ? tab.hasAttribute("pending") && !window.SessionStore?.isTabRestoring(tab)
        : tab.hasAttribute("pending") || !tab.hasAttribute("busy"));
      for (const tab of waking) wakeStuckSlot(tab);
      if (attempt < 2) wakeCheck = setTimeout(() => check(attempt + 1), attempt === 0 ? 1200 : 3000);
    };
    wakeCheck = setTimeout(() => check(0), 500);
  });

  // Reopen: the slot keeps its place, tiles and back history, but its page
  // gets a brand new frame and process and loads its address fresh, past the
  // cache. What closing the tab and pasting the URL into a new one did.
  function reopenSlot(tab) {
    if (!tab || tab.closing) return;
    const url = tabUrl(tab);
    const target = !url || isHomeUrl(url) ? BROWSER_NEW_TAB_URL : url;
    if (!tab.linkedPanel) {
      // A sleeping slot has no page yet; opening it wakes it fresh anyway.
      if (tab !== gBrowser.selectedTab) activate(tab, 0);
      else wakeStuckSlot(tab);
      return;
    }
    const browser = tab.linkedBrowser;
    try { browser.stop(); } catch {}
    try {
      gBrowser.updateBrowserRemoteness(browser, { remoteType: browser.remoteType || E10SUtils.DEFAULT_REMOTE_TYPE, newFrameloader: true });
    } catch (error) { console.error("Still could not give the slot a fresh page", error); }
    browser.fixupAndLoadURIString(target, {
      triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
      loadFlags: Ci.nsIWebNavigation.LOAD_FLAGS_BYPASS_CACHE | Ci.nsIWebNavigation.LOAD_FLAGS_REPLACE_HISTORY
    });
    if (shownTabs().includes(tab)) showSlotPanel(tab);
    queueRender();
  }

  // Reload (F5, Ctrl+R, the reload button) on a stuck slot loads its page.
  // Ctrl+Shift+R (hard reload) reopens the slot fresh.
  for (const name of ["reload", "reloadSkipCache"]) {
    const original = BrowserCommands[name]?.bind(BrowserCommands);
    if (!original) continue;
    BrowserCommands[name] = function stillReload(...args) {
      if (name === "reloadSkipCache") { reopenSlot(gBrowser.selectedTab); return; }
      if (wakeStuckSlot(gBrowser.selectedTab)) return;
      return original(...args);
    };
  }

  // Slide cleanup only: if a strip animation ever gets left behind, clear its
  // classes so no panel stays parked off screen. Never switch tabs, touch
  // .deck-selected, toggle renderLayers, or reopen tabs from a timer.
  window.setInterval(() => {
    const strip = state.strip;
    if (strip?.duration && performance.now() - strip.start > strip.duration * 1000 + 1500
        && Math.abs(strip.target - Math.round(strip.target)) < 0.001) {
      finishSlide();
      return;
    }
    if (strip || pageFollow || touchBar.press?.follow) return;
    for (const panel of gBrowser.tabpanels.querySelectorAll(":scope > :is(.still-slide-in, .still-slide-out)")) {
      panel.getAnimations().forEach((animation) => animation.cancel());
      panel.classList.remove("still-slide-in", "still-slide-out");
    }
    document.documentElement.removeAttribute("still-moving");
  }, 1500);

  // Keep the native image target and commands (including the file picker
  // and image clipboard format). Only Still Search gets these three rows.
  const contentMenu = document.getElementById("contentAreaContextMenu");
  if (contentMenu) {
    const imageActions = [
      ["Open image in new tab", "open-external", "context-viewimage"],
      ["Copy image", "copy", "context-copyimage-contents"],
      ["Save image…", "download", "context-saveimage"]
    ].map(([label, glyph, id]) => {
      const row = document.createXULElement("menuitem");
      row.className = "still-image-action";
      row.setAttribute("label", localize(label));
      const svg = icon(glyph);
      svg.setAttribute("fill", "none");
      svg.setAttribute("stroke", "currentColor");
      svg.setAttribute("stroke-width", "1.8");
      svg.setAttribute("stroke-linecap", "round");
      svg.setAttribute("stroke-linejoin", "round");
      const data = encodeURIComponent(new XMLSerializer().serializeToString(svg));
      row.style.setProperty("--still-action-icon", `url("data:image/svg+xml,${data}")`);
      const command = document.getElementById(id);
      row.addEventListener("command", () => command.doCommand());
      contentMenu.append(row);
      return { row, command };
    });
    contentMenu.addEventListener("popupshowing", (event) => {
      if (event.target !== contentMenu || !window.gContextMenu?.onImage) return;
      const base = WebExtensionPolicy.getByID(EXTENSION_ID)?.getURL("newtab.html");
      const url = new URL(gContextMenu.browser.currentURI.spec);
      if (!base || url.href.split("?")[0] !== base || url.searchParams.get("c") !== "images") return;
      for (const { row, command } of imageActions) {
        row.disabled = !command || command.hidden || command.disabled;
      }
      contentMenu.classList.add("still-image-menu");
    });
    contentMenu.addEventListener("popuphidden", (event) => {
      if (event.target === contentMenu && contentMenu.classList.contains("still-image-menu")) {
        contentMenu.classList.remove("still-image-menu");
      }
    });
  }

  // Chrome uses the shared menu styles with real DOM nodes, never HTML strings.
  let dismissMenu;
  function openMenu(x, y, items) {
    dismissMenu?.();
    const previous = document.activeElement;
    const menu = h("div", { class: "st-menu st-show", role: "menu" });
    const events = new AbortController();
    const options = { capture: true, signal: events.signal };
    const close = (restore = false) => {
      events.abort();
      menu.remove();
      dismissMenu = null;
      if (restore) previous?.focus({ preventScroll: true });
    };
    dismissMenu = close;
    for (const [label, run] of items) {
      const button = h("button", { class: "st-menu-item", type: "button", role: "menuitem", text: localize(label) });
      button.addEventListener("click", () => { close(true); run(); });
      menu.append(button);
    }
    layer.append(menu);
    menu.style.left = Math.max(8, Math.min(x, innerWidth - menu.offsetWidth - 8)) + "px";
    menu.style.top = Math.max(8, Math.min(y, innerHeight - menu.offsetHeight - 8)) + "px";
    window.addEventListener("pointerdown", event => { if (!menu.contains(event.target)) close(); }, options);
    window.addEventListener("blur", event => { if (event.target === window) close(); }, options);
    window.addEventListener("resize", () => close(), options);
    window.addEventListener("keydown", event => {
      const buttons = [...menu.children];
      const index = buttons.indexOf(document.activeElement);
      if (event.key === "Escape" || event.key === "Tab") close(true);
      else if (event.key === "Home") buttons[0].focus();
      else if (event.key === "End") buttons.at(-1).focus();
      else if (["ArrowDown", "ArrowUp"].includes(event.key)) {
        buttons[(index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length].focus();
      } else return;
      event.preventDefault();
      event.stopImmediatePropagation();
    }, options);
    menu.firstElementChild.focus({ preventScroll: true });
    return menu;
  }
  // Use Firefox's editor commands so the target owns its selection and undo stack.
  window.addEventListener("contextmenu", event => {
    const field = event.target;
    if (!field.closest?.("#still-layer, #still-chat") || !field.matches("input, textarea") ||
        field.disabled || field.type === "password") return;
    const commands = [["Undo", "cmd_undo"], ["Cut", "cmd_cut"], ["Copy", "cmd_copy"],
      ["Paste", "cmd_paste"], ["Select all", "cmd_selectAll"]];
    const items = commands.filter(([, id]) => field.controllers?.getControllerForCommand(id)?.isCommandEnabled(id))
      .map(([label, id]) => [label, () => {
        if (!field.isConnected) return;
        field.focus({ preventScroll: true });
        field.controllers.getControllerForCommand(id)?.doCommand(id);
      }]);
    if (!items.length) return;
    event.preventDefault();
    event.stopPropagation();
    openMenu(event.clientX, event.clientY, items);
  }, true);

  function openSlotMenu(tab, x, y) {
    const host = darkHost(tab);
    const items = [];
    if (systemDark.matches && host && /^https?$/.test(tab.linkedBrowser.currentURI.scheme)) {
      items.push([keptBright().includes(host) ? localize("Follow your theme again") : localize("Show original page"), () => toggleOriginal(tab)]);
    }
    items.push(
      ["Site protection and permissions", () => { gBrowser.selectedTab = tab; renderPermissions(); }],
      ["Reopen slot (Ctrl+Shift+R)", () => reopenSlot(tab)],
      ["Close slot", () => closeSlot(tab)]);
    const menu = openMenu(x, y, items.map(([label, run]) => [label, () => { if (!tab.closing) run(); }]));
    menu.dataset.slot = String(slotTabs().indexOf(tab));
  }
  // Original page: one site shown as it normally looks while pages follow a
  // dark theme (or in your theme again). From the tool button, the slot menu
  // and agents (the original_sites setting).
  function toggleOriginal(tab) {
    const host = tab ? darkHost(tab) : "";
    if (!host || !/^https?$/.test(tab.linkedBrowser.currentURI.scheme)) { showToast("Only websites take your theme"); return; }
    if (!window.matchMedia("(prefers-color-scheme: dark)").matches) { showToast("Pages already look as they normally would while Still is light"); return; }
    const kept = keptBright();
    const original = !kept.includes(host);
    setOriginalSites(original ? [...kept, host] : kept.filter((item) => item !== host));
    showToast(original ? `${host} looks as it normally would` : `${host} follows your theme again`);
  }

  // An original site sees no dark preference either, so it looks as in any
  // browser: its own light look, not its dark mode, and no darkening. Set per
  // tab, on its top browsing context, as the tab goes from site to site.
  function isOriginal(tab) {
    const host = darkHost(tab);
    try { if (!/^https?$/.test(tab.linkedBrowser.currentURI.scheme)) return false; } catch { return false; }
    return Boolean(host) && keptBright().some((item) => host === item || host.endsWith(`.${item}`));
  }
  function applyOriginal(tab) {
    const context = tab?.linkedBrowser?.browsingContext;
    if (!context || tab.closing) return;
    const want = isOriginal(tab) ? "light" : "none";
    try { if (context.prefersColorSchemeOverride !== want) context.prefersColorSchemeOverride = want; } catch (error) { console.error(error); }
  }

  // Every open page (and its frames) decides again (extension/dark-pages.js).
  // Website processes cannot read Still's prefs, so the setting, OLED and
  // the sites kept bright go to them as shared data first.
  function darkHost(tab) {
    try { return tab.linkedBrowser.currentURI.host.replace(/^www\./, "").toLowerCase(); } catch { return ""; }
  }
  function keptBright() {
    return Services.prefs.getStringPref("still.darkPages.off", "").split(",").map((item) => item.trim()).filter(Boolean);
  }
  function setOriginalSites(list) {
    const hosts = list.map((item) => String(item).trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/[/:].*$/, "").replace(/^www\./, ""))
      .filter((host) => /^[a-z0-9.-]+$/.test(host));
    Services.prefs.setStringPref("still.darkPages.off", [...new Set(hosts)].join(","));
    tellDarkPages();
  }

  function tellDarkPages() {
    try {
      Services.ppmm.sharedData.set("still:dark-pages", {
        on: Services.prefs.getBoolPref("still.darkPages", true),
        oled: Services.prefs.getStringPref(PREF_THEME, "oled") === "oled",
        off: keptBright()
      });
      Services.ppmm.sharedData.flush();
    } catch (error) { console.error(error); }
    for (const tab of gBrowser.tabs) {
      const top = tab.linkedBrowser?.browsingContext;
      if (!top || tab.closing) continue;
      applyOriginal(tab);
      for (const context of top.getAllBrowsingContextsInSubtree()) {
        try { context.currentWindowGlobal?.getActor("StillPage").sendAsyncMessage("Still:DarkChanged"); } catch {}
      }
    }
  }
  slotRow.addEventListener("contextmenu", (event) => {
    let node = event.target;
    while (node && node !== slotRow && !node.stillTab) node = node.parentNode;
    const tab = node?.stillTab;
    if (!tab) return;
    event.preventDefault();
    event.stopPropagation();
    openSlotMenu(tab, event.clientX, event.clientY);
  });

  gBrowser.tabContainer.addEventListener("TabSelect", (event) => {
    if (state.editingTab && state.editingTab !== gBrowser.selectedTab) finishEdit();
    if (gBrowser.selectedTab.stillDownload) mountDownloadPage(gBrowser.selectedTab.stillDownload);
    hideUtilityPanel();
    queueRender();
    window.requestAnimationFrame(placeShimmerAnchors);
  });
  gBrowser.tabContainer.addEventListener("TabClose", (event) => {
    const tab = event.target;
    if (reorder?.active) finishReorder({ cancel: true });
    if (state.overflow?.tab === tab) { state.overflow = null; hideOverflowDialog(); }
    removeDownloadPage(tab);
    if (state.editingTab === tab) state.editingTab = null;
    if (state.vertical?.tab === tab) finishVertical(true);
    if (state.strip?.panels.includes(panelOf(tab))) finishSlide();
    window.setTimeout(() => { queueRender(); notifyPeers(); }, 0);
  });

  gBrowser.addTabsProgressListener({
    onLocationChange(browser, webProgress, request, location, flags) {
      if (!webProgress.isTopLevel) return;
      if (browser === gBrowser.selectedBrowser && isYouTubePage(location)) hideAgentView();
      if (state.overflow && browser === state.overflow.tab.linkedBrowser) state.overflow.update();
      const tab = gBrowser.getTabForBrowser(browser);
      if (tab) applyOriginal(tab);
      if (tab?.stillDownload && location?.spec !== "about:blank") removeDownloadPage(tab);
      if (!(flags & Ci.nsIWebProgressListener.LOCATION_CHANGE_SAME_DOCUMENT)) pills.get(tab)?.style.removeProperty("--read");
      if (browser === gBrowser.selectedBrowser && !(flags & Ci.nsIWebProgressListener.LOCATION_CHANGE_SAME_DOCUMENT)) {
        queueRender();
      }
    }
  });

  // Paint each page's own background behind it (and behind the slot row
  // when it moves), so resizing or edge bumps never show Firefox's grey.
  function applyPageColor(browser, color) {
    if (!browser || !/^(rgb|#)/.test(color || "")) return;
    browser.stillColor = color;
    browser.closest(".browserContainer")?.style.setProperty("--tabpanel-background-color", color);
    browser.style.backgroundColor = color;
    if (browser === gBrowser.selectedBrowser) gBrowser.tabpanels.style.backgroundColor = color;
  }

  gBrowser.tabContainer.addEventListener("TabSelect", () => {
    const color = gBrowser.selectedBrowser.stillColor;
    gBrowser.tabpanels.style.backgroundColor = color || "";
  });

  function onPageMessage(browser, name, data) {
    if (name === "Still:PageColor") { applyPageColor(browser, data?.color); return; }
    if (name === "Still:PageReady" && browser === gBrowser.selectedBrowser && tabUrl(gBrowser.selectedTab) !== "about:blank") {
      state.splashPageReady?.();
    }
    if (name === "Still:PageReady" && browser === peek.handoff && browser.currentURI?.spec !== "about:blank") {
      window.requestAnimationFrame(() => window.requestAnimationFrame(finishHandoff));
    }
    if (name === "Still:PageReady") {
      if (state.vertical?.browser === browser && tabUrl(state.vertical.tab) !== state.vertical.locationBefore) {
        window.requestAnimationFrame(() => window.requestAnimationFrame(() => runVertical(browser)));
      }
    } else if (name === "Still:Pad" || (name === "Still:Swipe" && data.phase === "pad")) {
      if (browser !== gBrowser.selectedBrowser) {
        // Firefox can keep the wheel transaction on the outgoing page.
        // Count its tail as momentum, never as a new navigation request.
        if (padStroke?.direction && performance.now() - padStroke.at < 140) padStroke.at = performance.now();
        return;
      }
      if (name === "Still:Pad") controlPad(data.x, data.y);
      else padStep(data.x);
    } else if (name === "Still:HistorySwipe" && browser === gBrowser.selectedBrowser) {
      swipeHistory(data.direction);
    } else if (name === "Still:Swipe" && browser === gBrowser.selectedBrowser) {
      pageSwipe(browser, data);
    } else if (name === "Still:Wheel" && gBrowser.browsers.includes(browser)) {
      // Any slot of this window: during a slide Firefox keeps delivering the
      // spin to the page it started on, which is no longer the selected one.
      handleWheelGesture(data.kind, data.direction);
    } else if (name === "Still:Key" && data?.action === "escape") {
      if (browser === peek.browser) closePeek();
    } else if (name === "Still:Progress") {
      const tab = gBrowser.getTabForBrowser(browser);
      const pill = tab && pills.get(tab);
      if (pill) pill.style.setProperty("--read", String(data.value));
    } else if (name === "Still:Key" && browser === gBrowser.selectedBrowser) {
      if (data.action === "previous" || data.action === "next") stepOpenSlot(data.action === "next" ? 1 : -1);
      else if (data.action === "dock-show") showDock();
      else if (data?.action === "dock-release") releaseDock();
    }
  }

  window.addEventListener("keydown", (event) => {
    // The page actor handles remote content so editors retain word jumps.
    if (event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey && !event.isComposing &&
        (event.key === "ArrowLeft" || event.key === "ArrowRight") &&
        !event.target.isContentEditable && !event.target.closest?.("browser, input, textarea, select, [role=textbox], [role=slider]") &&
        !chromeBusyByTouch()) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) stepOpenSlot(event.key === "ArrowLeft" ? -1 : 1);
      return;
    }
    if (!event.metaKey && !event.shiftKey
        && ((event.key === "Alt" && event.ctrlKey) || (event.key === "Control" && event.altKey))) {
      showDock();
      return;
    }
    if (event.key !== "Escape") return;
    if (reorder?.active) { event.preventDefault(); event.stopPropagation(); finishReorder({ cancel: true }); return; }
    if (state.overflow) { event.preventDefault(); cancelOverflow(); return; }
    // Inside the peeked page the page helper decides (the page may use Esc).
    if (peek.browser && event.target !== peek.browser) { event.preventDefault(); closePeek(); return; }
    if (state.dock.visible) { hideDock(true); return; }
    // Let the list clear its query before closing the panel.
    if (!utilityPanel.hidden && event.target?.matches?.(".history-search, .history-row") && utilityPanel.querySelector(".history-search")?.value) return;
    if (!utilityPanel.hidden) {
      const restore = utilityPanel.contains(document.activeElement);
      hideUtilityPanel();
      if (restore) utilityButton.focus({ preventScroll: true });
      return;
    }
    if (document.documentElement.hasAttribute("still-edge")) cancelEdgeEffects();
  }, true);
  window.addEventListener("keyup", (event) => {
    if (event.key === "Alt" || event.key === "Control") releaseDock();
  }, true);

  // Ctrl+wheel over Still's own controls. Over pages the page helper
  // (StillPageChild) delivers the same gesture.
  // Anywhere in the window except over a page itself, which the page helper
  // handles. Mid-slide the pointer is often over the panel container rather
  // than a page, and those notches count too.
  window.addEventListener("wheel", (event) => {
    if (!event.ctrlKey || event.metaKey || event.target.closest?.(".utility-button")) return;
    if (event.target.localName === "browser" && event.target.isRemoteBrowser) return;
    if (!event.altKey && !event.shiftKey && event.deltaMode === 0) {
      event.preventDefault();
      controlPad(event.deltaX, event.deltaY);
      return;
    }
    if (!event.deltaY) return;
    event.preventDefault();
    const now = event.timeStamp;
    if (now - (state.wheelAt || 0) > 220 || Math.sign(state.wheelSum || 0) !== Math.sign(event.deltaY)) state.wheelSum = 0;
    state.wheelAt = now;
    state.wheelSum = (state.wheelSum || 0) + (event.deltaMode === 0 ? event.deltaY / 100 : Math.sign(event.deltaY));
    while (Math.abs(state.wheelSum) >= 0.999) {
      const direction = Math.sign(state.wheelSum);
      state.wheelSum -= direction;
      handleWheelGesture(event.altKey ? "dock" : "slots", direction);
    }
  }, { passive: false, capture: true });

  // ------------------------------------------------------- what's new
  // The first start after an update shows what changed, once, in the shared
  // StillUI.whatsNew window (still-ecosystem DESIGN.md, What's new): a page
  // of its own (whatsnew.html, with the shared library in ui/, synced by
  // tools/sync-ui.js) over the window. The notes are the release's
  // (firefox/whatsnew/<version>/, installed as resource://still/whatsnew/).
  // Settings, Updates opens it again.
  const WHATS_NEW_NOTES = "resource://still/whatsnew/whatsnew.json";
  const PREF_WHATS_NEW_SEEN = "still.whatsnew.seen";
  let whatsNewNotes;
  let whatsNewFrame = null;

  async function readWhatsNew() {
    if (whatsNewNotes !== undefined) return whatsNewNotes;
    try {
      const response = await fetch(WHATS_NEW_NOTES);
      const notes = response.ok ? await response.json() : null;
      whatsNewNotes = notes?.version ? { app: "Still", ...notes, version: String(notes.version) } : null;
    } catch {
      whatsNewNotes = null;
    }
    return whatsNewNotes;
  }

  function resolvedTheme() {
    const theme = document.documentElement.getAttribute("still-theme") || Services.prefs.getStringPref(PREF_THEME, "oled");
    if (theme !== "system") return theme;
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }

  // The window's own rules let frames show chrome: pages only, so Still's
  // files are also chrome://still/content/ (registered once, kept while
  // Still runs).
  let stillChromePackage = null;
  function stillChromeUrl(name) {
    if (!stillChromePackage) {
      const files = Services.io.getProtocolHandler("resource").QueryInterface(Ci.nsIResProtocolHandler)
        .resolveURI(Services.io.newURI("resource://still/"));
      const startup = Cc["@mozilla.org/addons/addon-manager-startup;1"].getService(Ci.amIAddonManagerStartup);
      stillChromePackage = startup.registerChrome(Services.io.newURI(`${files}still.manifest`), [["content", "still", "./"]]);
    }
    return `chrome://still/content/${name}`;
  }

  function showWhatsNew(notes) {
    if (!notes || whatsNewFrame) return;
    whatsNewFrame = h("iframe", { id: "still-whatsnew", src: stillChromeUrl("whatsnew.html"), "aria-label": localize("What's new") });
    whatsNewFrame.stillNotes = notes;
    layer.append(whatsNewFrame);
  }

  // The page (whatsnew-page.js) calls this once it has loaded; it draws the
  // notes in Still's theme and says when it has closed (after fading out).
  function whatsNewReady(page) {
    const frame = whatsNewFrame;
    if (!frame || frame.contentWindow !== page) return;
    // It is modal: while it is open, focus that lands anywhere else in the
    // window (a page finishing its start, say) goes back to Continue.
    const continueButton = () => page.document.querySelector(".st-review-foot .st-primary");
    const keepFocus = (event) => {
      const target = event.target;
      if (whatsNewFrame !== frame || target === frame || target === page || target === page.document || target?.ownerDocument === page.document) return;
      setTimeout(() => { if (whatsNewFrame === frame) { frame.focus(); continueButton()?.focus({ preventScroll: true }); } });
    };
    window.addEventListener("focus", keepFocus, true);
    frame.focus();
    page.showWhatsNew(frame.stillNotes, resolvedTheme(), () => {
      window.removeEventListener("focus", keepFocus, true);
      setTimeout(() => {
        frame.remove();
        if (whatsNewFrame === frame) whatsNewFrame = null;
        gBrowser.selectedBrowser?.focus();
      }, 420);
    });
  }

  // Once per version. A profile made in the last day starts quietly: a new
  // install has nothing that changed to tell about.
  async function whatsNewAfterUpdate() {
    const notes = await readWhatsNew();
    if (!notes) return;
    const seen = Services.prefs.getStringPref(PREF_WHATS_NEW_SEEN, "");
    if (seen === notes.version) return;
    Services.prefs.setStringPref(PREF_WHATS_NEW_SEEN, notes.version);
    let fresh = false;
    if (!seen) {
      try {
        const { ProfileAge } = ChromeUtils.importESModule("resource://gre/modules/ProfileAge.sys.mjs");
        fresh = Date.now() - await (await ProfileAge()).created < 24 * 60 * 60 * 1000;
      } catch {}
    }
    if (fresh) return;
    // After the splash and the first paint, never over a page still loading in.
    setTimeout(() => showWhatsNew(notes), 1200);
  }

  // ------------------------------------------------------------ touch
  // A touch screen has no pointer to reach the top edge with, so the finger
  // does it: pull down from the top edge and the bar comes with it, slide
  // along the bar and the pages follow under the finger (as on the phone),
  // a tap on the page puts the bar away, a long press on a slot opens its
  // menu. A touchpad slides the pages with two fingers over the bar.
  // Shared rules (DESIGN.md, touch gestures): 1:1, the axis locks after the
  // slop, commit at 28 % or a .75 widths/s flick, release hands the speed to
  // the strip's spring, edges stretch .075·d/(d+.35).
  const TOUCH = { slop: 8, pull: 96, commit: 0.28, flick: 0.75, hold: 500, newSlot: 0.3 };
  const touchBar = { opened: false, pull: null, press: null, swallowClickUntil: 0 };
  const edgeStretch = (d) => 0.075 * d / (d + 0.35);
  const clampNumber = (value, low, high) => Math.max(low, Math.min(high, value));

  // Speed of the last 90 ms of samples ([time ms, value]), per second. A
  // finger that rested before lifting (`at`, the lift's time) has none.
  function sampleSpeed(samples, at = null) {
    const last = samples[samples.length - 1];
    if (!last || (at !== null && at - last[0] > 60)) return 0;
    const first = samples.find(([time]) => last[0] - time <= 90) || last;
    const seconds = (last[0] - first[0]) / 1000;
    return seconds > 0.008 ? (last[1] - first[1]) / seconds : 0;
  }
  function addSample(samples, time, value) {
    samples.push([time, value]);
    while (samples.length > 2 && time - samples[0][0] > 160) samples.shift();
  }

  function hideBarByTouch() {
    touchBar.opened = false;
    clearTimeout(state.hideTimer);
    if (state.editingTab || state.draggedTab || !agentPanel.hidden || !settingsPage.hidden) return;
    hideUtilityPanel();
    if (chrome.contains(document.activeElement)) document.activeElement.blur();
    chrome.classList.remove("open");
  }

  function openBarByTouch(x) {
    showChrome(x / window.innerWidth);
    touchBar.opened = true;
  }

  // ---- the strip under the finger
  // While a finger (or two on a touchpad) holds it, the strip sits exactly
  // where the finger puts it; letting go hands position and speed to
  // moveStrip's spring, which lands on a slot.
  function beginFollow() {
    if (document.documentElement.hasAttribute("inDOMFullscreen") || state.draggedTab) return null;
    const units = slotUnits();
    if (!units.length) return null;
    const now = stripNow();
    finishSlide();
    finishVertical(true);
    cancelEdgeEffects({ keepStrip: true });
    clearStretch();
    const start = now ? clampNumber(now.x, 0, units.length - 1) : selectedSlotIndex();
    const follow = { start, x: start, units, width: stripWidth(), panels: new Set(), samples: [], stretched: null, stretch: 0, offer: false };
    renderFollow(follow, start);
    return follow;
  }

  function releasePanel(panel) {
    panel.style.removeProperty("transform");
    panel.classList.remove("still-slide-out", "still-slide-in");
  }

  function clearFollowStretch(follow) {
    if (!follow.stretched) return;
    follow.stretched.style.removeProperty("scale");
    follow.stretched.style.removeProperty("transform-origin");
    follow.stretched = null;
    follow.stretch = 0;
  }

  function renderFollow(follow, x) {
    const last = follow.units.length - 1;
    const at = clampNumber(x, 0, last);
    const over = x - at;
    follow.x = x;
    if (!animationsAllowed()) return;
    const visible = new Map();
    const splits = [];
    follow.units.forEach((unit, index) => {
      if (Math.abs(index - at) >= 0.999) return;
      if (unit.splitview) splits.push(unit.splitview);
      for (const tab of unit.tabs) {
        const panel = panelOf(tab);
        if (panel) visible.set(panel, index);
      }
    });
    for (const panel of follow.panels) if (!visible.has(panel)) { releasePanel(panel); follow.panels.delete(panel); }
    applyStripTiles(splits);
    for (const [panel, index] of visible) {
      if (!follow.panels.has(panel)) {
        panel.getAnimations().forEach((animation) => animation.cancel());
        panel.classList.add(panel.classList.contains("deck-selected") ? "still-slide-in" : "still-slide-out");
        follow.panels.add(panel);
      }
      panel.style.transform = `translate3d(${((index - at) * follow.width).toFixed(2)}px, 0, 0)`;
    }
    // Past the first or last slot the page stretches toward the finger.
    const edge = over ? panelOf(unitTab(follow.units[over > 0 ? last : 0])) : null;
    if (follow.stretched && follow.stretched !== edge) clearFollowStretch(follow);
    if (edge) {
      follow.stretch = edgeStretch(Math.abs(over));
      follow.side = over > 0 ? "right" : "left";
      edge.style.transformOrigin = over > 0 ? "100% 50%" : "0% 50%";
      edge.style.scale = `${(1 + follow.stretch).toFixed(4)} 1`;
      follow.stretched = edge;
    }
    // Far enough past the last slot, a "+" offers another one.
    const offer = !follow.page && over > TOUCH.newSlot && slotTabs().length < slotCapacity() && !holdsDetached();
    if (offer !== follow.offer) {
      follow.offer = offer;
      if (offer) document.documentElement.setAttribute("still-edge", "new-slot");
      else document.documentElement.removeAttribute("still-edge");
    }
    document.documentElement.setAttribute("still-moving", "");
  }

  // speed: slots per second toward higher slots.
  function endFollow(follow, speed) {
    const last = follow.units.length - 1;
    const at = clampNumber(follow.x, 0, last);
    const stretched = follow.stretched === panelOf(gBrowser.selectedTab) ? follow.stretch : 0;
    const side = follow.side;
    clearFollowStretch(follow);
    for (const panel of follow.panels) panel.style.removeProperty("transform");
    if (follow.offer) {
      document.documentElement.removeAttribute("still-edge");
      for (const panel of follow.panels) releasePanel(panel);
      document.documentElement.removeAttribute("still-moving");
      applyStripTiles([]);
      syncTiles();
      confirmNewSlotEdge();
      return;
    }
    const toward = Math.abs(speed) > 0.05 ? Math.sign(speed) : Math.sign(at - follow.start);
    const low = Math.floor(at);
    const high = Math.ceil(at);
    let target = Math.round(at);
    if (toward > 0) target = at - low >= TOUCH.commit || speed >= TOUCH.flick ? high : low;
    else if (toward < 0) target = high - at >= TOUCH.commit || speed <= -TOUCH.flick ? low : high;
    target = clampNumber(target, 0, last);
    // Preserve the measured velocity without flinging past the landing.
    const maxKick = Math.min(12, Math.abs(target - at) * STRIP_SPRING.omega);
    moveStrip(target, { from: at, kick: clampNumber(speed, -maxKick, maxKick) || 0.0001 });
    const moving = new Set(state.strip?.panels || []);
    for (const panel of follow.panels) if (!moving.has(panel)) releasePanel(panel);
    if (!state.strip) {
      document.documentElement.removeAttribute("still-moving");
      applyStripTiles([]);
      syncTiles();
    }
    // A stretch past the end springs back from where the finger left it.
    if (stretched && target === (side === "right" ? last : 0)) {
      state.stretch = { panel: panelOf(gBrowser.selectedTab), side, hold: true, target: stretched, x0: stretched, v0: 0, animation: null };
      stretchPanel(side, { target: 0 });
    }
    const tab = unitTab(follow.units[target]);
    if (tab && !tab.closing && !follow.units[target].tabs.includes(gBrowser.selectedTab)) {
      activate(tab, Math.sign(target - follow.start) || 1);
    }
  }

  // Keys and trackpads move to an existing neighbour only. Use the same
  // compositor animation from start to finish, including when reversing.
  function stepOpenSlot(direction) {
    if (state.starting || touchBar.press || pageFollow || chromeBusyByTouch() ||
        document.documentElement.hasAttribute("inDOMFullscreen")) return;
    const next = slotUnits()[selectedSlotIndex() + direction];
    if (next) activate(unitTab(next), direction);
  }

  // Touchpads have no reliable lift event. Accumulate small packets without
  // moving the page, then launch one slide. Same-direction inertia cannot
  // advance again, but a deliberate reversal can turn the slide around.
  let padStroke = null;
  function padStep(dx) {
    if (!dx) return;
    const now = performance.now();
    if (!padStroke || now - padStroke.at >= 140) padStroke = { x: 0, direction: 0 };
    const stroke = padStroke;
    stroke.at = now;
    if (Math.sign(dx) === stroke.direction) {
      stroke.x = 0;
      return;
    }
    stroke.x += dx;
    if (Math.abs(stroke.x) < 48) return;
    stroke.direction = Math.sign(stroke.x);
    stroke.x = 0;
    stepOpenSlot(stroke.direction);
  }

  function swipeHistory(direction) {
    const browser = gBrowser.selectedBrowser;
    if (state.starting || state.historyPending || state.draggedTab || chromeBusyByTouch() ||
        document.documentElement.hasAttribute("inDOMFullscreen")) return;
    if (direction < 0 ? browser.canGoBack : browser.canGoForward) {
      BrowserCommands[direction < 0 ? "back" : "forward"]();
    }
  }

  // Keep the stroke in the window. It can cross frames, the moving deck
  // and the tab bar. Only vertical history waits for the scroll to end.
  let controlStroke = null;
  function cancelControlStroke() {
    clearTimeout(controlStroke?.timer);
    controlStroke = null;
  }
  function controlPad(dx, dy) {
    if (!controlStroke) {
      if (pageFollow) finishPageSwipe(true);
      controlStroke = { x: 0, y: 0, axis: null, browser: gBrowser.selectedBrowser };
    }
    const stroke = controlStroke;
    stroke.x += dx;
    stroke.y += dy;
    const ax = Math.abs(stroke.x), ay = Math.abs(stroke.y);
    if (!stroke.axis && Math.max(ax, ay) >= 10) {
      if (ax > ay * 1.25) stroke.axis = "x";
      else if (ay > ax * 1.25) stroke.axis = "y";
    }
    if (stroke.axis === "x") {
      clearTimeout(stroke.timer);
      padStep(stroke.x);
      stroke.x = 0;
      if (controlStroke !== stroke) return;
    }
    clearTimeout(stroke.timer);
    stroke.timer = setTimeout(() => {
      controlStroke = null;
      if (stroke.browser !== gBrowser.selectedBrowser) return;
      if (stroke.axis === "y" && Math.abs(stroke.y) >= 85) swipeHistory(Math.sign(stroke.y));
    }, 140);
  }

  let pageFollow = null;
  function finishPageSwipe(cancel = false) {
    const f = pageFollow;
    if (!f) return;
    pageFollow = null;
    clearTimeout(f.idle);
    if (cancel || f.browser !== gBrowser.selectedBrowser) {
      clearFollowStretch(f);
      for (const panel of f.panels) releasePanel(panel);
      document.documentElement.removeAttribute("still-moving");
      applyStripTiles([]);
      syncTiles();
      return;
    }
    const distance = f.x - f.start;
    const speed = sampleSpeed(f.samples, performance.now());
    // A small diagonal wobble or the last pixels of inertia aren't a flick.
    const flick = Math.abs(distance) >= .055 && distance * speed > 0;
    endFollow(f, flick ? speed : 0);
  }

  function pageSwipe(browser, { phase, x }) {
    if (phase === "cancel" || phase === "end") {
      if (pageFollow) finishPageSwipe(phase === "cancel");
      return;
    }
    if (controlStroke) return;
    if (!pageFollow) {
      if (state.starting || touchBar.press || chromeBusyByTouch() || slotUnits().length < 2) return;
      const follow = beginFollow();
      if (!follow) return;
      pageFollow = Object.assign(follow, { page: true, browser, slot: selectedSlotIndex() });
      addSample(follow.samples, performance.now() - 16, follow.start);
    }
    const f = pageFollow;
    const position = clampNumber(f.start + x / f.width, f.slot - 1, f.slot + 1);
    addSample(f.samples, performance.now(), position);
    renderFollow(f, position);
    clearTimeout(f.idle);
    // A finger can stay still. Only cancel a lost touchend.
    f.idle = setTimeout(() => finishPageSwipe(true), 4000);
  }
  for (const type of ["TabSelect", "TabClose", "TabMove", "TabOpen"]) {
    gBrowser.tabContainer.addEventListener(type, cancelSwipes);
  }
  function cancelSwipes() { cancelControlStroke(); finishPageSwipe(true); }
  for (const type of ["deactivate", "resize"]) window.addEventListener(type, cancelSwipes);

  // ---- pull down from the top edge
  reveal.addEventListener("pointerdown", (event) => {
    if (event.pointerType !== "touch" || state.starting || touchBar.pull) return;
    event.preventDefault();
    touchBar.pull = { id: event.pointerId, x: event.clientX, y: event.clientY, amount: 0, started: false, samples: [] };
    addSample(touchBar.pull.samples, event.timeStamp, event.clientY);
    try { reveal.setPointerCapture(event.pointerId); } catch {}
  });
  reveal.addEventListener("pointermove", (event) => {
    const pull = touchBar.pull;
    if (!pull || event.pointerId !== pull.id) return;
    addSample(pull.samples, event.timeStamp, event.clientY);
    const down = event.clientY - pull.y;
    if (!pull.started) {
      if (down < TOUCH.slop) return;
      pull.started = true;
      clearTimeout(state.hideTimer);
      if (chrome.classList.contains("open")) return;
      chrome.setAttribute("still-pull", "");
    }
    if (!chrome.hasAttribute("still-pull")) return;
    // 1:1 up to the bar's full height, then a little more under resistance.
    const raw = (down - TOUCH.slop) / TOUCH.pull;
    pull.amount = raw <= 1 ? Math.max(0, raw) : 1 + edgeStretch(raw - 1);
    chrome.style.setProperty("--pull", pull.amount.toFixed(4));
  });
  function endPull(event) {
    const pull = touchBar.pull;
    if (!pull || event.pointerId !== pull.id) return;
    touchBar.pull = null;
    const pulling = chrome.hasAttribute("still-pull");
    const speed = sampleSpeed(pull.samples, event.timeStamp) / TOUCH.pull; // bar heights per second
    const open = event.type === "pointerup" && (!pull.started || !pulling || pull.amount >= TOUCH.commit || speed >= 3);
    if (open) {
      openBarByTouch(pull.x);
      // Pulled out by hand: every place arrives together from where it is.
      if (pulling) for (const item of chrome.querySelectorAll(".slot, .top-control")) item.style.setProperty("--enter-delay", "0ms");
    }
    chrome.removeAttribute("still-pull");
    chrome.style.removeProperty("--pull");
    if (!open && !chromeBusy()) chrome.classList.remove("open");
  }
  reveal.addEventListener("pointerup", endPull);
  reveal.addEventListener("pointercancel", endPull);

  // ---- the bar under a finger: slide along it, press and hold a slot
  window.addEventListener("pointerdown", (event) => {
    if (event.pointerType !== "touch") return;
    // A tap or scroll on the page puts a bar opened by touch away.
    if (event.target.localName === "browser" || event.target.closest?.("#tabbrowser-tabpanels")) {
      if (touchBar.opened && chrome.classList.contains("open")) hideBarByTouch();
      return;
    }
    if (!barShown() || slotsStacked() || touchBar.press || reorder) return;
    const target = event.target;
    if (!chrome.contains(target) || target.closest?.("input, textarea, form, .utility-panel, .slot.editing")) return;
    let node = target;
    while (node && node !== slotRow && !node.stillTab) node = node.parentNode;
    const press = { id: event.pointerId, x: event.clientX, y: event.clientY, screenX: event.screenX, screenY: event.screenY,
      tab: node?.stillTab || null, axis: null, follow: null, samples: [] };
    touchBar.press = press;
    touchBar.opened = true;
    clearTimeout(state.hideTimer);
    if (press.tab) {
      press.holdTimer = setTimeout(() => {
        if (touchBar.press !== press || press.axis) return;
        press.axis = "held";
        touchBar.swallowClickUntil = performance.now() + 700;
        openSlotMenu(press.tab, press.screenX - window.mozInnerScreenX, press.screenY - window.mozInnerScreenY);
      }, TOUCH.hold);
    }
  }, true);

  window.addEventListener("pointermove", (event) => {
    const press = touchBar.press;
    if (!press || event.pointerId !== press.id) return;
    const dx = event.clientX - press.x;
    const dy = event.clientY - press.y;
    if (!press.axis) {
      if (Math.hypot(dx, dy) < TOUCH.slop) return;
      clearTimeout(press.holdTimer);
      press.axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
      if (press.axis === "x") {
        press.follow = beginFollow();
        // Measured from where the slop ends, so the page starts moving
        // without a jump.
        press.originX = press.x + Math.sign(dx) * TOUCH.slop;
        try { chrome.setPointerCapture(event.pointerId); } catch {}
      }
    }
    if (press.axis === "x" && press.follow) {
      // The pages move with the finger: sliding right brings the slot before.
      const x = press.follow.start - (event.clientX - press.originX) / press.follow.width;
      addSample(press.samples, event.timeStamp, x);
      renderFollow(press.follow, x);
    }
  }, true);

  function endPress(event) {
    const press = touchBar.press;
    if (!press || event.pointerId !== press.id) return;
    touchBar.press = null;
    clearTimeout(press.holdTimer);
    if (press.axis === "x" && press.follow) {
      touchBar.swallowClickUntil = performance.now() + 500;
      endFollow(press.follow, event.type === "pointerup" ? sampleSpeed(press.samples, event.timeStamp) : 0);
      return;
    }
    // Swiping up on the bar puts it away.
    if (press.axis === "y" && event.type === "pointerup" && event.clientY - press.y < -24) {
      touchBar.swallowClickUntil = performance.now() + 500;
      hideBarByTouch();
      return;
    }
    // A tap on a slot shows it; the bar then steps aside unless something
    // in it is still in use (an address being typed, a panel).
    if (!press.axis && press.tab && event.type === "pointerup") {
      setTimeout(() => { if (touchBar.opened && !touchBar.press && !chromeBusyByTouch()) hideBarByTouch(); }, 900);
    }
  }
  window.addEventListener("pointerup", endPress, true);
  window.addEventListener("pointercancel", endPress, true);

  // A finger leaves :hover behind wherever it last touched, so touch asks
  // only whether something in the bar is in use.
  function chromeBusyByTouch() {
    return state.editingTab || state.draggedTab || !utilityPanel.hidden || !agentPanel.hidden || !settingsPage.hidden;
  }

  // The click a slide or a long press would leave behind does nothing.
  window.addEventListener("click", (event) => {
    if (performance.now() < touchBar.swallowClickUntil && chrome.contains(event.target)) {
      touchBar.swallowClickUntil = 0;
      event.preventDefault();
      event.stopPropagation();
    }
  }, true);

  // ---- two fingers on a touchpad over the open bar
  window.addEventListener("wheel", (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.deltaMode !== 0 || !barShown() || slotsStacked()) return;
    if (!chrome.contains(event.target) || event.target.closest?.(".utility-panel, input, textarea")) return;
    if (Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return;
    event.preventDefault();
    padStep(event.deltaX);
  }, { passive: false, capture: true });

  function handleWheelGesture(kind, direction) {
    const now = performance.now();
    // Each step retargets the strip's spring, so a fast spin only needs a
    // short guard against one notch arriving twice.
    if (now - state.lastSlotWheel < (kind === "dock" ? 85 : 24)) return;
    state.lastSlotWheel = now;
    if (kind === "dock") moveDock(direction);
    else cycleSlot(direction);
  }

  document.addEventListener("pointerdown", (event) => {
    if (!event.target.closest?.(".utility-button, .mode-control, .site-lock, .utility-panel:not(.agent-panel)")) hideUtilityPanel();
    // The agent gallery is a page, not a popup: clicks inside it never close
    // it. Picking a slot on the bar does, to show that slot.
    if (event.target.closest?.("#still-chrome .slot")) { hideAgentPanel(); hideSettings(); }
  }, true);

  // Coming back to the window briefly shows the slots, as in the Electron build.
  window.addEventListener("activate", () => {
    if (!state.editingTab) { showChrome(); scheduleChromeHide(900); }
  });

  window.addEventListener("resize", () => { finishSlide(); clearStretch(); finishVertical(true); placeShimmerAnchors(); });

  reducedMotion.addEventListener("change", () => { finishSlide(); finishVertical(true); });

  // ------------------------------------------------------ Firefox prompts
  // Only shorten Firefox's own resubmission warning. A site's confirm()
  // can contain arbitrary text, including the same words.
  function prepareConfirmation(frame) {
    const doc = frame.contentDocument;
    const args = frame.contentWindow.arguments[0].QueryInterface(Ci.nsIPropertyBag2);
    const type = args.getProperty("promptType");
    const body = doc.getElementById("infoBody");
    if (!body || !doc.getElementById("titleContainer") || doc.getElementById("commonDialog").hasAttribute("insecureauth")) return;
    if (type === "confirmEx") {
      const strings = Services.strings.createBundle("chrome://global/locale/appstrings.properties");
      const brand = Services.strings.createBundle("chrome://branding/locale/brand.properties").GetStringFromName("brandShortName");
      if (args.getProperty("button0Label") !== strings.GetStringFromName("resendButton.label")
          || body.textContent !== strings.formatStringFromName("confirmRepostPrompt", [brand])) return;
      const language = Services.locale.appLocaleAsBCP47.split("-")[0];
      const warning = { en: "Resending this form can repeat your last action.", de: "Erneutes Senden kann die letzte Aktion wiederholen." }[language];
      if (!warning) return;
      body.textContent = warning;
      doc.documentElement.setAttribute("still-repost", "");
    } else if (type !== "confirm" || body.textContent.length > 100 || /[\r\n]/.test(body.textContent)) {
      return;
    }
    doc.documentElement.style.setProperty("--still-line-limit", `${Math.max(240, window.innerWidth - 48)}px`);
    doc.documentElement.setAttribute("still-line", "");
    frame.parentElement.setAttribute("still-line", "");
    const style = getComputedStyle(frame.parentElement);
    for (const token of ["--still-line-control", "--still-line-inset"]) {
      doc.documentElement.style.setProperty(token, style.getPropertyValue(token));
    }
  }

  // Reloading a POST uses Firefox's own document inside a tab dialog. Share
  // the prompt palette before Firefox measures it. Keep native actions,
  // localization, focus and origin information intact.
  window.addEventListener("DOMFrameContentLoaded", (event) => {
    const frame = event.target;
    if (!frame.matches?.(".dialogBox > .dialogFrame")) return;
    const doc = frame.contentDocument;
    const box = frame.parentElement;
    const common = doc?.documentURI === "chrome://global/content/commonDialog.xhtml"
      && !window.matchMedia("(forced-colors: active)").matches;
    box.toggleAttribute("still-prompt", common);
    box.removeAttribute("still-line");
    if (!common) return;
    const palette = getComputedStyle(box);
    for (const token of ["--still-text", "--still-muted", "--still-prompt-bg", "--still-prompt-button",
      "--still-prompt-button-hover", "--still-prompt-secondary", "--still-accent"]) {
      doc.documentElement.style.setProperty(token, palette.getPropertyValue(token));
    }
    const utils = frame.contentWindow.windowUtils;
    utils.loadSheetUsingURIString("resource://still/still-dialog.css", utils.USER_SHEET);
    // Older Firefox builds can expose different prompt arguments. Leave
    // the standard layout and wording intact in that case.
    try { prepareConfirmation(frame); } catch {}
  }, true);

  // Permission, security key and save-password prompts anchor to icons in
  // Firefox's address bar, which Still hides, so they hung in the window's
  // top left corner. They open centred at the top of the page instead (the
  // look is in still-window.css). Fullscreen pages keep Firefox's placement.
  const promptAnchor = h("div", { id: "still-prompt-anchor", "aria-hidden": "true" });
  layer.append(promptAnchor);
  const PROMPT_POSITION = "bottomcenter topcenter";
  function promptTarget(anchor) {
    return promptAnchor.getClientRects().length ? promptAnchor : anchor;
  }
  try {
    const panel = window.PopupNotifications?.panel;
    if (panel) {
      const openPopup = panel.openPopup;
      panel.openPopup = function stillOpenPrompt(anchor, options, ...rest) {
        const target = promptTarget(anchor);
        if (target === anchor) return openPopup.call(this, anchor, options, ...rest);
        const triggerEvent = typeof options === "object" ? options?.triggerEvent : undefined;
        return openPopup.call(this, target, { position: PROMPT_POSITION, triggerEvent });
      };
      const moveToAnchor = panel.moveToAnchor;
      panel.moveToAnchor = function stillMovePrompt(anchor, position, ...rest) {
        const target = promptTarget(anchor);
        if (target === anchor) return moveToAnchor.call(this, anchor, position, ...rest);
        return moveToAnchor.call(this, target, PROMPT_POSITION, 0, 0);
      };
    }
  } catch (error) { console.error("Still could not place Firefox's prompts", error); }

  // A plain question (no form inside) becomes one line: "site wants to use
  // your camera", Not now, Allow. Allow is remembered; Not now and Esc are
  // only for this time, so there is no checkbox to think about and no
  // "Learn more". Prompts with their own fields (save password, add-ons)
  // keep their layout.
  // What the prompt is about, as a small icon at the start of the line.
  const PROMPT_ICONS = [
    [/location/i, "location"],
    [/notification/i, "bell"],
    [/screen|window/i, "computer"],
    [/camera|video/i, "camera"],
    [/microphone|audio|speaker/i, "mic"],
    [/storage|data|cookie/i, "storage"],
    [/key|passkey|security|sign in|log in|password/i, "key"],
    [/download|file/i, "download"],
    [/./, "shield"]
  ];
  function promptIcon(element) {
    const text = `${element.getAttribute("popupid") || ""} ${element.getAttribute("endlabel") || ""}`;
    const name = PROMPT_ICONS.find(([test]) => test.test(text))[1];
    let holder = element.querySelector(":scope > .still-prompt-icon");
    if (!holder) {
      holder = document.createElementNS("http://www.w3.org/1999/xhtml", "span");
      holder.className = "still-prompt-icon";
      holder.setAttribute("aria-hidden", "true");
      element.prepend(holder);
    }
    holder.replaceChildren(iconNode(document, name));
  }

  // Keep the actual checkbox as Firefox's only source of permission state.
  function mediaPrompt(element) {
    const end = element.getAttribute("endlabel") || "";
    const origin = element.getAttribute("name");
    const plain = origin && !element.hasAttribute("secondname") &&
      element.getAttribute("label")?.trim() === "Allow" && /^ to use your (microphone|camera|camera and microphone|microphone and camera)\?$/.test(end);
    if (plain) {
      element.setAttribute("label", "");
      element.setAttribute("endlabel", " wants" + end.replace(/\?$/, ""));
      element.setAttribute("still-device", "true");
    } else if (!end.startsWith(" wants to use your ")) {
      element.removeAttribute("still-device");
    }
    const description = element.querySelector(".popup-notification-description");
    if (description && !element.querySelector(".still-device-mark")) {
      description.before(h("span", { class: "still-device-mark", "aria-hidden": "true" }, icon("shield")));
    }
    const box = element.checkbox;
    if (!box || box.hasAttribute("still-switch")) return;
    box.setAttribute("still-switch", "");
    let drag, suppressClick = false;
    box.addEventListener("pointerdown", e => {
      if (!e.isPrimary || e.button !== 0 || box.disabled) return;
      suppressClick = false;
      const rect = box.querySelector(".checkbox-check").getBoundingClientRect();
      if (e.clientX < rect.left - 4 || e.clientX > rect.right + 4) return;
      box.setPointerCapture(e.pointerId);
      drag = { id: e.pointerId, x: e.clientX, start: Number(box.checked), time: e.timeStamp };
      box.setAttribute("still-held", "");
    });
    box.addEventListener("pointermove", e => {
      if (drag?.id !== e.pointerId) return;
      const dx = e.clientX - drag.x;
      if (!drag.moved && Math.abs(dx) < 6) return;
      drag.moved = true;
      box.style.setProperty("--switch-k", clampNumber(drag.start + dx / 14, 0, 1));
    });
    const finish = e => {
      if (drag?.id !== e.pointerId) return;
      const stroke = drag;
      drag = null;
      box.removeAttribute("still-held");
      box.style.removeProperty("--switch-k");
      if (e.type !== "pointerup" || !stroke.moved) return;
      const dx = e.clientX - stroke.x;
      const fast = Math.abs(dx) > .3 * (e.timeStamp - stroke.time);
      const next = fast ? dx > 0 : stroke.start + dx / 14 > .5;
      if (next !== box.checked && !box.disabled) box.click();
      suppressClick = true;
    };
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) box.addEventListener(type, finish);
    // Consume only the pointer click following this drag. Space still works.
    box.addEventListener("click", e => {
      if (!suppressClick || !e.detail) return;
      suppressClick = false;
      e.preventDefault();
      e.stopImmediatePropagation();
    }, true);
  }

  function shortenPrompt(element) {
    const simple = !element.querySelector("popupnotificationcontent:not([hidden]), popupnotificationheader");
    element.toggleAttribute("still-line", simple);
    element.removeAttribute("buttonaccesskey");
    element.removeAttribute("secondarybuttonaccesskey");
    for (const button of [element.button, element.secondaryButton]) {
      if (!button) continue;
      button.removeAttribute("accesskey");
      if ("accessKey" in button) button.accessKey = "";
    }
    if (element.id === "webRTC-shareDevices-notification") mediaPrompt(element);
    if (!simple) return;
    const start = element.getAttribute("label") || "";
    const end = element.getAttribute("endlabel") || "";
    const name = (element.getAttribute("name") || "").replace(/^www\./, "");
    if (/^\s*Allow\s*$/.test(start) && /^ to /.test(end) && !element.hasAttribute("secondname")) {
      element.setAttribute("label", "");
      element.setAttribute("name", name);
      element.setAttribute("endlabel", ` wants to ${end.slice(4).replace(/\?\s*$/, "")}`
        .replace("access your location", "know your location"));
    }
    if (element.checkboxState) element.setAttribute("secondarybuttonlabel", "Not now");
    promptIcon(element);
  }
  try {
    const prompts = window.PopupNotifications;
    if (prompts?._refreshPanel && prompts.panel) {
      const refreshPanel = prompts._refreshPanel;
      prompts._refreshPanel = function stillRefreshPrompts(...args) {
        const result = refreshPanel.apply(this, args);
        for (const element of this.panel.children) {
          if (element.localName === "popupnotification" && !element.hidden) {
            try { shortenPrompt(element); } catch (error) { console.error(error); }
          }
        }
        return result;
      };
      // Firefox reads the hidden checkbox when a button runs its action.
      const remember = (value) => (event) => {
        const box = event.target?.checkbox;
        if (event.target?.hasAttribute?.("still-line") && box && !box.hidden) box.checked = value;
      };
      prompts.panel.addEventListener("buttoncommand", remember(true));
      prompts.panel.addEventListener("secondarybuttoncommand", remember(false));
    }
  } catch (error) { console.error("Still could not shorten Firefox's prompts", error); }

  // ------------------------------------------------------------- startup

  // ------------------------------------------------------------- settings for agents

  // What an agent may read and change for you ("switch to OLED", "show this
  // site as it normally looks"), with the same effects as Settings. Agent
  // access, sign-ins and the phone are left out on purpose: an agent never
  // widens what agents may do.
  const agentToggle = (id, label, pref, fallback, after) => ({ id, label, kind: "switch",
    get: () => Services.prefs.getBoolPref(pref, fallback),
    set: (on) => { Services.prefs.setBoolPref(pref, on); after?.(on); } });
  const agentSettings = [
    { id: "theme", label: "Theme of Still (system follows the computer; oled is pure black)", kind: "choice", values: () => themes,
      get: () => Services.prefs.getStringPref(PREF_THEME, "oled"),
      set: (theme) => { Services.prefs.setStringPref(PREF_THEME, theme); applyTheme(theme); } },
    agentToggle("pages_follow_theme", "Pages follow your theme: in dark and OLED, bright sites turn dark too", "still.darkPages", true, () => tellDarkPages()),
    { id: "original_sites", label: "Sites shown as they normally look (light, no darkening) instead of in your theme (host names)", kind: "list",
      get: keptBright, set: setOriginalSites },
    { id: "search_engine", label: "Search engine", kind: "choice", values: () => (lazy.StillShared.searchEngines || []).map((engine) => engine.id),
      get: () => lazy.StillShared.searchEngine?.().id || "still",
      set: (id) => {
        Services.prefs.setStringPref("still.search.engine", id);
        lazy.StillShared.refreshSearchConfig?.().catch(console.error);
        lazy.StillShared.setSearchEngine?.();
      } },
    agentToggle("peek_links", "Shift+click a link to look at it without using a slot", PREF_PEEK, true),
    { id: "notifications_ask", label: "Sites can ask to send notifications", kind: "switch",
      get: () => Services.prefs.getIntPref("permissions.default.desktop-notification", 0) !== 2,
      set: (on) => Services.prefs.setIntPref("permissions.default.desktop-notification", on ? 0 : 2) },
    agentToggle("battery_saver", "Save battery when unplugged", "still.power.saver", true),
    agentToggle("sleep_slots", "Slots not opened for 30 minutes free their memory", "still.slots.sleep", false),
    agentToggle("reading_progress", "A thin line shows how far you are", "still.slots.progress", true, (on) => {
      if (!on) for (const each of slotTabs()) pills.get(each)?.style.removeProperty("--read");
    }),
    agentToggle("connect_ahead", "Pages opened from a link start loading sooner", "still.speed.preconnect", true),
    agentToggle("remove_trackers", "Remove trackers from links", "privacy.query_stripping.enabled", true),
    agentToggle("ask_not_to_sell", "Ask sites not to sell or share your data", "privacy.globalprivacycontrol.enabled", true),
    agentToggle("dock_slide", "Pages slide in from the dock", PREF_DOCK_SLIDE, true, () => renderUtilityButton()),
    { id: "tool_button_modes", label: "The tool button's wheel, in order (settings always stays on it)", kind: "list", values: () => utilityModes,
      get: activeUtilityModes, set: setUtilityModes },
    // Checked against the wheel as it will be when both change at once.
    { id: "tool_button_mode", label: "What the tool button does now", kind: "choice",
      values: (changes) => Array.isArray(changes?.tool_button_modes)
        ? [...new Set([...changes.tool_button_modes, "settings"])].filter((mode) => utilityMeta[mode]) : activeUtilityModes(),
      get: () => state.utilityMode,
      set: (mode) => { state.utilityMode = mode; Services.prefs.setStringPref(PREF_UTILITY, mode); renderUtilityButton({ animate: true }); } }
  ];
  const describeSetting = (setting) => ({ id: setting.id, label: setting.label, kind: setting.kind, value: setting.get(),
    ...(setting.values ? { values: setting.values() } : {}) });
  function listSettings() {
    return agentSettings.map(describeSetting);
  }
  // All changes are checked before any is made, so a bad one changes nothing.
  function changeSettings(changes) {
    if (!changes || typeof changes !== "object" || Array.isArray(changes)) throw new Error("Give the changes as { id: value }");
    const plan = [];
    for (const [id, value] of Object.entries(changes)) {
      const setting = agentSettings.find((each) => each.id === id);
      if (!setting) throw new Error(`There is no setting ${id}. Call settings to see them`);
      const values = setting.values?.(changes) || null;
      if (setting.kind === "switch" && typeof value !== "boolean") throw new Error(`${id} takes true or false`);
      if (setting.kind === "choice" && !values.includes(value)) throw new Error(`${id} takes one of ${values.join(", ")}`);
      if (setting.kind === "list") {
        if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) throw new Error(`${id} takes a list of names`);
        const unknown = values ? value.filter((item) => !values.includes(item)) : [];
        if (unknown.length) throw new Error(`${id} does not know ${unknown.join(", ")}; it takes ${values.join(", ")}`);
      }
      plan.push([setting, value]);
    }
    // The wheel first, then what the button does on it.
    plan.sort(([a], [b]) => (a.id === "tool_button_mode") - (b.id === "tool_button_mode"));
    for (const [setting, value] of plan) setting.set(value);
    if (!settingsPage.hidden) renderSettings().catch(console.error);
    return plan.map(([setting]) => describeSetting(setting));
  }

  window.StillChrome = {
    onPageMessage,
    onWheelGesture: handleWheelGesture,
    showToast,
    activate,
    cycleSlot,
    openNewSlot,
    beginEdit,
    slotTabs,
    sleepSlots,
    queueRender,
    slotCapacity,
    detachSlot,
    slotDragActive,
    showDock,
    moveDock,
    releaseDock,
    state,
    captureBrowser,
    applyTheme,
    tellDarkPages,
    effortMeter,
    effortLevels,
    replaySplash: () => runSplash({ force: true }),
    runImport,
    slotIndex,
    showSettings,
    settings: { list: listSettings, change: changeSettings },
    showSitePanel: renderPermissions,
    landSlot,
    tiles: { drop: splitDrop, sync: syncTiles, zoneAt, showZones, hideZones, plan: planTiles, size: () => { if (!tileSize.plan) return null; const size = readTileSize(); return { ...size, col: size.cols[0] }; } },
    peek: { open: openPeek, close: closePeek, promote: promotePeek },
    touch: touchBar,
    whatsNew: { show: () => readWhatsNew().then(showWhatsNew), afterUpdate: whatsNewAfterUpdate, ready: whatsNewReady },
    agent: { ask: askAgent, unask: unaskAgent, refused: agentRefused, update: updateAgent, finished: agentFinished, openTab: openAgentTab, showTab: showAgentTab, tabs: agentTabs, onScreen: agentOnScreen, ownerLeft: agentOwnerLeft, changed: agentChanged }
  };

  const address = window.installStillAddress({ h, icon, localize, tabUrl, savedTabUrl, displayUrl, isHomeUrl, edit: beginEdit,
    permissions(from) {
      if (!utilityPanel.hidden && utilityPanel.dataset.at) hideUtilityPanel();
      else renderPermissions(from);
    } });
  layer.append(address.element);
  // A pack's motion: the springs and curves this file animates with.
  function followMotion({ springs, easings }) {
    for (const [name, spring] of Object.entries({ ROOM: ROOM_SPRING, DROP: DROP_SPRING, FOLLOW: FOLLOW_SPRING, TEAR: TEAR_SPRING,
      STRIP: STRIP_SPRING, STRETCH: STRETCH_SPRING, POINTER: POINTER_SPRING, RING: RING_SPRING })) {
      // The strip's two springs are worked out for no overshoot: speed only.
      if (springs[name]) Object.assign(spring, "zeta" in spring ? springs[name] : { omega: springs[name].omega });
    }
    const ease = easings["still-ease"];
    if (ease) EASE = Array.isArray(ease) ? `cubic-bezier(${ease.join(", ")})` : ease;
  }
  packs = window.installStillPacks({
    h, chrome, layer, slotRow, topControls, icon, localize, address, motion: followMotion, actions: barActions, openMode: runUtility, toast: showToast,
    buttons: { agent: agentButton, tool: utilityButton, minimize: minimizeButton, maximize: maximizeButton, close: closeButton },
    pagesUrl: stillChromeUrl("pages.html"),
    pages: { language: /^de/i.test(locale) ? "de" : "en", theme: resolvedTheme, close: hidePacks, fetch: (url, init) => window.fetch(url, { ...init, credentials: "omit" }) },
    // The slots moved to another place: they are drawn there at once.
    placed() {
      finishEdit({ animate: false });
      hideUtilityPanel();
      finishSlide();
      slotMotion.clear();
      for (const gone of chrome.querySelectorAll(".slot.leaving")) gone.remove();
      for (const pill of slotRow.children) for (const name of ["translate", "width", "filter"]) pill.style.removeProperty(name);
      if (slotsStay()) showChrome(); else scheduleChromeHide(900);
      queueRender();
    },
    refresh(changed) {
      if (changed) {
        tellDarkPages();
        if (!activeUtilityModes().includes(state.utilityMode)) state.utilityMode = activeUtilityModes()[0];
        renderUtilityButton();
        if (!settingsPage.hidden) renderSettings();
      }
      queueRender();
    }
  });
  layer.append(packs.frame);
  packs.frame.hidden = true;
  function openPacks() {
    packs.ready(() => {
      if (packs.frame.dataset.error) { showToast("Could not load packs", null, 0, "error"); return; }
      packs.frame.hidden = false;
      packs.frame.contentWindow.openPacks();
    });
  }
  function hidePacks() {
    packs.frame.hidden = true;
    document.querySelector(".still-packs-row")?.focus({ preventScroll: true });
  }
  systemDark.addEventListener("change", packs.update);
  lazy.StillShared.extensionReady.then(packs.update);
  renderSlots();
  runSplash();
  // A window opened for a detached slot arrives: its page settles in and
  // the bar shows its one slot for a moment.
  if (stillWindows().some((win) => win.StillChrome?.state?.detachingUntil > Date.now())) {
    state.detached = true;
    queueRender();
    window.requestAnimationFrame(() => {
      if (animationsAllowed()) {
        gBrowser.tabpanels.animate([{ opacity: 0, transform: "scale(.965)" }, { opacity: 1, transform: "none" }],
          { duration: 380, easing: EASE });
      }
      showChrome();
      scheduleChromeHide(1500);
    });
  }
  applyTheme(Services.prefs.getStringPref(PREF_THEME, "oled"));
  (window.SessionStore?.promiseAllWindowsRestored || Promise.resolve()).then(() => {
    state.restored = true;
    restoreAgentTabs();
    queueRender();
    watchDownloads().catch(console.error);
    lazy.StillAgent.start().then(() => updateAgent(lazy.StillAgent.status())).catch(console.error);
    // Quiet updates (StillUpdates.sys.mjs); once per Still.
    try { ChromeUtils.importESModule("resource://still/StillUpdates.sys.mjs").StillUpdates.start(); } catch (error) { console.error(error); }
    whatsNewAfterUpdate().catch(console.error);
    // Paired phones reach the sync hub only while it listens; it starts
    // listening by itself when a phone is paired.
    setTimeout(() => lazy.StillSync.start().catch(console.error), 3000);
    // Once, when Still has settled and you are not busy with it.
    setTimeout(() => window.requestIdleCallback(() => firstRunImport().catch(console.error), { timeout: 10000 }), 6000);
  });
  lazy.StillShared.attachWindow(window, {
    onPageMessage: (...args) => window.StillChrome.onPageMessage(...args),
    onWheelGesture: (...args) => window.StillChrome.onWheelGesture(...args)
  });
})();

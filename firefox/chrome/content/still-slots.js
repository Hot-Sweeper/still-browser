"use strict";

// The two places in the window a pack's own code may draw (contracts/slots.json):
//
//   still.strip    a small strip in the bar, between your slots and the buttons,
//                  with Still's own mark beside it that says which pack it is from
//   still.newtab   a section under the search field of the new tab page
//
// The code never runs here. The kit gives each module a sealed page in a
// process of its own (ui/slot-guard-firefox.sys.mjs, firefox/SECURITY.md) and
// this file only says where that page lies, when it shows, and what it is told:
// numbers for the strip, nothing for the section. Still draws nothing itself in
// either place, so without a module, or when one fails, everything is as before.
//
// The section lies in the tab's panel, over the new tab page and no part of it,
// because the page belongs to Still's extension and a module must not share its
// process. The page keeps the room free, writes the pack's name over it and
// says where it is (StillStartChild.sys.mjs).
window.installStillSlots = function ({ h, chrome, slotRow, topControls, actions, icon, localize, menu, toast }) {
  const EXTENSION = "still-prototype@tim.local";
  const STRIP = "still.strip", SECTION = "still.newtab";
  const PRESS_MS = 1000; // an action counts only right after a real press on the module
  const REST_MS = 20000; // a section nobody looks at ends after this
  const { startPages } = ChromeUtils.importESModule("resource://still/StillPacks.sys.mjs");
  const root = document.documentElement;
  let engine = null, kit = null, pages = null, theme = "oled";
  /** The kit takes plain objects of its own page only (pages.html). */
  const plain = (value) => pages.JSON.parse(JSON.stringify(value));

  /** Whose it is, in Still's own words: over the section and on the strip's mark. */
  const fromPack = (name) => `${localize("From the pack")} ${name}`;

  const strip = h("div", { id: "still-strip" });
  topControls.before(strip);
  // Still's own word beside the strip, outside the module's place: a module can draw what it likes
  // in there, also a lock and an address, but never without this. In Still's look under any pack
  // (OWN in still-packs.js).
  const mark = h("button", { id: "still-strip-mark", type: "button", "aria-haspopup": "menu" }, icon("palette", "control-icon"));
  strip.before(mark);
  mark.addEventListener("click", () => {
    const one = engine?.slotModule(STRIP);
    if (!one) return;
    const at = mark.getBoundingClientRect();
    menu(at.left, at.bottom + 8, [["Turn off", () => { engine.setPart(one.id, "modules", false); toast("Turned off. Packs in Settings turns it on again"); }]], { title: fromPack(one.name), className: "from-pack" });
  });
  function drawMark() {
    const name = engine?.slotModule(STRIP)?.name || "", says = name && fromPack(name);
    if (mark.title !== says) { mark.title = says; mark.setAttribute("aria-label", says); }
  }

  // The window has no use for the kit's own values; a module has: Still's font, a pack's corners,
  // text size and room (KIT_VARS in ui/still-ui.js). They stand on its place, where the kit reads
  // the look it hands in.
  const KIT = ["font", "r", "density", "type", "fill-hover", "fill-press", "tint", "hairline", "track", "ring", "field-ring", "surface", "lift", "gap", "control", "edge-pad"].map((name) => `--st-${name}`);
  let values = [];
  const wear = (el) => { for (const [name, value] of values) el.style.setProperty(name, value); };

  /** A slot asleep costs nothing: its page is not drawn and its timers are slowed. */
  const awake = (el, on) => { const page = el.querySelector("browser"); if (page && page.docShellIsActive !== on) page.docShellIsActive = on; };

  /* ----------------------------------------------------------- the strip */
  let pressed = -Infinity, held = null;
  for (const kind of ["mousedown", "touchstart", "keydown"]) strip.addEventListener(kind, (event) => { if (event.isTrusted) pressed = performance.now(); }, true);
  // One press, one action: a module cannot go through your slots by itself.
  const afterPress = (run) => (given) => {
    if (performance.now() - pressed > PRESS_MS) return;
    pressed = -Infinity;
    run(given);
  };
  const tabs = () => [...slotRow.children].filter((pill) => pill.stillTab && !pill.classList.contains("leaving")).map((pill) => pill.stillTab);
  function counts() {
    const list = tabs().slice(0, 12), open = list.indexOf(gBrowser.selectedTab);
    return { slots: list.length, open: open + 1, loading: open >= 0 && list[open].hasAttribute("busy") };
  }
  let told = "", soon = 0;
  function tell() {
    soon = 0;
    awake(strip, chrome.matches(".open, :focus-within") || root.hasAttribute("still-tabs"));
    if (!held || held.mode !== "module") return;
    const now = counts(), text = JSON.stringify(now);
    if (text !== told) { told = text; held.update(plain(now)); }
  }
  const later = () => { soon ||= setTimeout(tell, 60); };
  for (const name of ["TabSelect", "TabOpen", "TabClose", "TabMove", "TabAttrModified"]) gBrowser.tabContainer.addEventListener(name, later);
  new MutationObserver(later).observe(chrome, { attributes: true, attributeFilter: ["class"] });
  function drawStrip() {
    drawMark();
    if (held || !engine.slotModule(STRIP)) return;
    told = "";
    held = kit.slot(strip, STRIP, { packs: engine, state: plain(counts()), onChange: later, actions: {
      next: afterPress(() => actions.nextTab()), previous: afterPress(() => actions.previousTab()),
      show: afterPress(({ slot }) => { const tab = tabs()[slot - 1]; if (tab) gBrowser.selectedTab = tab; })
    } });
  }

  /* --------------------------------------------------- the new tab page */
  // The section is a part of that tab's own panel, so it moves, tiles, hides and
  // goes with it. In the panel the page can still change under it: what is drawn
  // belongs to one page (its window global), and every change below asks again
  // whether that very page is there and Still's own. Not provably so: not drawn.
  const places = new WeakMap(); // a page (WindowGlobalParent) -> where it keeps room, as it last said
  const asked = new WeakSet(); // pages asked again for their place
  const sections = new Map(); // browser -> { start, section, handle, rest }
  let height = 0;
  const wanted = () => engine?.slotModule(SECTION) || null;
  const room = () => { const one = wanted(); return one ? { title: fromPack(one.name), height: height || one.slot.area.minHeight } : null; };
  const ownPages = () => [...startPages].filter((page) => { try { return page.browsingContext.topChromeWindow === window; } catch { return false; } });
  function askRoom() { for (const page of ownPages()) page.room(room()); }
  /** The page in browser when it is Still's own new tab page and nothing else, or null. */
  function startPage(browser) {
    const page = browser.browsingContext?.currentWindowGlobal;
    return page && page.isCurrentGlobal && page.documentPrincipal?.addonId === EXTENSION && page.documentURI?.filePath === "/newtab.html" ? page : null;
  }
  /** Whether you see browser's panel: the open slot, or another tile of it. */
  function showing(browser) {
    const tab = gBrowser.getTabForBrowser(browser);
    return browser === gBrowser.selectedBrowser || Boolean(tab?.splitview && tab.splitview === gBrowser.selectedTab.splitview);
  }
  function endSection(browser) {
    const one = sections.get(browser);
    if (!one) return;
    sections.delete(browser);
    clearTimeout(one.rest);
    one.size.disconnect();
    one.handle.destroy();
    one.start.remove();
  }
  /** Zoomed with the page: its place and the module's own page, which does not follow by itself. */
  function zoomed(browser, section) {
    const zoom = browser.fullZoom || 1, inner = section.querySelector("browser")?.browsingContext;
    section.style.zoom = zoom;
    if (inner && inner.fullZoom !== zoom) inner.fullZoom = zoom;
  }
  function startSection(browser) {
    const section = h("div", { class: "still-start-section" }), start = h("div", { class: "still-start" }, section);
    const one = { start, section, rest: 0, size: new ResizeObserver(() => {
      const now = section.offsetHeight; // in the page's own pixels, whatever its zoom
      if (start.hidden || section.dataset.mode !== "module" || Math.abs(now - height) < 2) return;
      height = now;
      askRoom();
    }) };
    sections.set(browser, one);
    wear(section);
    browser.parentNode.append(start);
    one.handle = kit.slot(section, SECTION, { packs: engine, state: plain({}), actions: {}, onChange: () => { zoomed(browser, section); if (!wanted()) { askRoom(); drawSections(); } } });
    one.size.observe(section);
    return one;
  }
  /** covered: the page is about to change, whatever it still says. */
  function drawSection(browser, covered = false) {
    const page = covered ? null : startPage(browser), place = page && places.get(page), seen = showing(browser);
    if (page && !place && !asked.has(page) && wanted()) { asked.add(page); try { page.getExistingActor("StillStart")?.room(room()); } catch { /* not ready: it asks by itself */ } }
    const free = Boolean(place?.free && wanted() && kit) && !root.hasAttribute("inDOMFullscreen") && !gBrowser.getTabForBrowser(browser)?.stillDownload;
    let one = sections.get(browser);
    if (!one && !(free && seen)) return;
    one ||= startSection(browser);
    one.start.hidden = !free;
    awake(one.section, free && seen);
    if (free && seen) {
      clearTimeout(one.rest);
      one.rest = 0;
      zoomed(browser, one.section); // so everything here counts in the page's own pixels
      Object.assign(one.section.style, { left: `${place.x}px`, top: `${place.y}px`, width: `${place.width}px` });
    } else one.rest ||= setTimeout(endSection, REST_MS, browser);
  }
  function drawSections() {
    const tiles = gBrowser.selectedTab.splitview?.tabs || [gBrowser.selectedTab];
    for (const browser of new Set([...sections.keys(), ...tiles.map((tab) => tab.linkedBrowser)])) drawSection(browser);
  }
  const { tabContainer, tabpanels } = gBrowser;
  for (const name of ["TabSelect", "TabOpen", "TabSplitViewActivate", "TabSplitViewDeactivate"]) tabContainer.addEventListener(name, drawSections);
  for (const name of ["TabClose", "TabBrowserDiscarded"]) tabContainer.addEventListener(name, (event) => endSection(event.target.linkedBrowser), true);
  // Another process for the page, a crash, a page handed over by another window: covered first, then looked at.
  for (const name of ["WillChangeBrowserRemoteness", "DidChangeBrowserRemoteness", "XULFrameLoaderCreated", "oop-browser-crashed", "EndSwapDocShells"]) {
    tabpanels.addEventListener(name, (event) => { if (!event.target.classList?.contains("st-slot-frame") && event.target.localName === "browser") drawSection(event.target, true); }, true);
  }
  new MutationObserver(drawSections).observe(root, { attributes: true, attributeFilter: ["inDOMFullscreen"] });
  const pagesMove = { onLocationChange: (browser, web) => { if (web.isTopLevel) drawSection(browser); } };
  gBrowser.addTabsProgressListener(pagesMove);
  window.addEventListener("unload", () => { gBrowser.removeTabsProgressListener(pagesMove); for (const browser of [...sections.keys()]) endSection(browser); held?.destroy(); }, { once: true });

  window.StillSlots = {
    /** A new tab page opened (StillStartParent.sys.mjs): does it keep room? */
    room,
    /** Where a page (its window global) keeps it now, or null: it shows something else there, or is going. */
    place(browser, page, place) {
      if (place) places.set(page, place); else places.delete(page);
      if (browser) drawSection(browser);
    }
  };
  let last = "";
  return {
    /** The packs or the look changed (still-packs.js, apply). */
    sync(from, page, now) {
      engine = from;
      pages = page;
      kit = page.StillUI;
      if (theme !== now || !root.dataset.stillTheme) root.dataset.stillTheme = theme = now;
      const set = page.getComputedStyle(page.document.documentElement);
      values = KIT.map((name) => [name, set.getPropertyValue(name).trim()]);
      for (const el of [strip, ...[...sections.values()].map((one) => one.section)]) wear(el);
      drawStrip();
      if (held && !engine.slotModule(STRIP)) { held.destroy(); held = null; }
      const key = JSON.stringify([wanted()?.id, wanted()?.fingerprint]);
      if (key !== last) { last = key; height = 0; askRoom(); if (!wanted()) for (const browser of [...sections.keys()]) endSection(browser); }
      drawSections();
    }
  };
};

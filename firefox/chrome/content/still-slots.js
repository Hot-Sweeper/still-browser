"use strict";

// The two places in the window a pack's own code may draw (contracts/slots.json):
//
//   still.strip    a small strip in the bar, between your slots and the buttons
//   still.newtab   a section under the search field of the new tab page
//
// The code never runs here. The kit gives each module a sealed page in a
// process of its own (ui/slot-guard-firefox.sys.mjs, firefox/SECURITY.md) and
// this file only says where that page lies, when it shows, and what it is told:
// numbers for the strip, nothing for the section. Still draws nothing itself in
// either place, so without a module, or when one fails, everything is as before.
//
// The section lies in the window, over the new tab page, because the page
// belongs to Still's extension and a module must not share its process. The
// page keeps the room free and says where it is (StillStartChild.sys.mjs).
window.installStillSlots = function ({ h, chrome, layer, slotRow, topControls, actions }) {
  const STRIP = "still.strip", SECTION = "still.newtab";
  const PRESS_MS = 1000; // an action counts only right after a real press on the module
  const REST_MS = 20000; // a section nobody looks at ends after this
  const { startPages } = ChromeUtils.importESModule("resource://still/StillPacks.sys.mjs");
  const root = document.documentElement;
  let engine = null, kit = null, pages = null, theme = "oled";
  /** The kit takes plain objects of its own page only (pages.html). */
  const plain = (value) => pages.JSON.parse(JSON.stringify(value));

  const strip = h("div", { id: "still-strip" });
  const section = h("div", { id: "still-start-section" }), start = h("div", { id: "still-start", hidden: true }, section);
  topControls.before(strip);
  layer.prepend(start);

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
    if (held || !engine.slotModule(STRIP)) return;
    told = "";
    held = kit.slot(strip, STRIP, { packs: engine, state: plain(counts()), onChange: later, actions: {
      next: afterPress(() => actions.nextTab()), previous: afterPress(() => actions.previousTab()),
      show: afterPress(({ slot }) => { const tab = tabs()[slot - 1]; if (tab) gBrowser.selectedTab = tab; })
    } });
  }

  /* --------------------------------------------------- the new tab page */
  const places = new WeakMap(); // a new tab page's browser -> where it keeps room, as it last said
  let shown = null, rest = 0, height = 0;
  const wanted = () => engine?.slotModule(SECTION) || null;
  const room = () => { const one = wanted(); return one ? { name: one.name, height: height || one.slot.area.minHeight } : null; };
  const ownPages = () => [...startPages].filter((page) => { try { return page.browsingContext.topChromeWindow === window; } catch { return false; } });
  function askRoom() { for (const page of ownPages()) page.room(room()); }
  function endSection() {
    clearTimeout(rest);
    rest = 0;
    shown?.destroy();
    shown = null;
  }
  function placeSection() {
    const browser = gBrowser.selectedBrowser, place = places.get(browser);
    const box = place?.free && wanted() && !root.hasAttribute("inDOMFullscreen") ? browser.getBoundingClientRect() : null;
    start.hidden = !box;
    awake(section, Boolean(box));
    if (!box) { if (shown && !rest) rest = setTimeout(endSection, REST_MS); return; }
    clearTimeout(rest);
    rest = 0;
    // Cut off at the page's edges: a module can lie over the new tab page and nothing else.
    Object.assign(start.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
    const zoom = browser.fullZoom || 1;
    Object.assign(section.style, { left: `${place.x * zoom}px`, top: `${place.y * zoom}px`, width: `${place.width * zoom}px` });
    shown ||= kit.slot(section, SECTION, { packs: engine, state: plain({}), actions: {}, onChange: () => { if (!wanted()) { askRoom(); placeSection(); } } });
  }
  new ResizeObserver(() => {
    const now = Math.round(section.getBoundingClientRect().height);
    if (start.hidden || section.dataset.mode !== "module" || Math.abs(now - height) < 2) return;
    height = now;
    askRoom();
  }).observe(section);
  gBrowser.tabContainer.addEventListener("TabSelect", placeSection);
  window.addEventListener("resize", placeSection);
  const moved = new ResizeObserver(placeSection);
  moved.observe(gBrowser.tabpanels);
  gBrowser.addProgressListener(section.listener = { onLocationChange: (web) => { if (web.isTopLevel) placeSection(); }, QueryInterface: ChromeUtils.generateQI(["nsIWebProgressListener", "nsISupportsWeakReference"]) });
  window.addEventListener("unload", () => { gBrowser.removeProgressListener(section.listener); endSection(); held?.destroy(); }, { once: true });

  window.StillSlots = {
    /** A new tab page opened (StillStartParent.sys.mjs): does it keep room? */
    room,
    /** Where the page keeps it now, or null: it shows something else there. */
    place(browser, place) {
      if (place) places.set(browser, place); else places.delete(browser);
      if (browser === gBrowser.selectedBrowser) placeSection();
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
      drawStrip();
      if (held && !engine.slotModule(STRIP)) { held.destroy(); held = null; }
      const key = JSON.stringify([wanted()?.id, wanted()?.fingerprint]);
      if (key !== last) { last = key; height = 0; askRoom(); if (!wanted()) endSection(); }
      placeSection();
    }
  };
};

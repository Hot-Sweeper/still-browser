"use strict";

window.installStillPacks = function ({ h, layer, chrome, language, theme, localize, addressOf, navigate, refresh }) {
  const root = document.documentElement;
  const frame = h("iframe", { id: "still-packs-page", hidden: true, "aria-label": "Packs" });
  const field = h("input", { id: "still-base-address", type: "text", spellcheck: "false",
    placeholder: localize("Search or enter an address"), "aria-label": localize("Search or enter an address") });
  const mark = h("span", { class: "base-mark", "aria-hidden": "true" });
  const address = h("div", { id: "still-base" }, mark, h("strong", { text: "Still" }), field);
  chrome.append(address);
  let current, applied = [], pending = false;
  const sync = () => {
    if (!root.hasAttribute("still-base")) return;
    const tab = gBrowser.selectedTab;
    if (current !== tab || document.activeElement !== field) {
      const value = addressOf(tab);
      if (field.value !== value) field.value = value;
    }
    current = tab;
  };
  field.addEventListener("focus", () => field.select());
  field.addEventListener("blur", sync);
  field.addEventListener("keydown", event => {
    if (event.key === "Escape") { field.blur(); sync(); gBrowser.selectedBrowser.focus(); }
    if (event.key === "Enter" && !event.isComposing && field.value.trim()) navigate(gBrowser.selectedTab, field.value);
  });
  const prefKeys = { pages_follow_theme: "still.darkPages", reading_progress: "still.slots.progress", peek_links: "still.peek.enabled" };
  const defaults = Services.prefs.getDefaultBranch("");
  const { stylePages } = ChromeUtils.importESModule("resource://still/StillPacks.sys.mjs");
  function apply(engine, vars, svg) {
    for (const key of applied) {
      root.style.removeProperty(key);
      frame.contentDocument.documentElement.style.removeProperty(key);
    }
    applied = Object.keys(vars);
    for (const [key, value] of Object.entries(vars)) {
      root.style.setProperty(key, value, "important");
      frame.contentDocument.documentElement.style.setProperty(key, value, "important");
    }
    const logo = svg ? "data:image/svg+xml," + encodeURIComponent(svg) : "";
    if (logo) mark.style.maskImage = 'url("' + logo + '")';
    else mark.style.removeProperty("mask-image");
    const origin = WebExtensionPolicy.getByID("still-prototype@tim.local")?.getURL("/");
    if (origin) stylePages(origin, vars, logo);
    let changed = false;
    for (const [key, pref] of Object.entries(prefKeys)) {
      const value = engine.setting(key);
      if (typeof value !== "boolean" || defaults.getBoolPref(pref, true) === value) continue;
      defaults.setBoolPref(pref, value);
      changed = true;
    }
    root.toggleAttribute("still-base", engine.layout().name === "base");
    sync();
    const note = document.querySelector(".still-packs-row small");
    if (note) note.textContent = engine.describe();
    refresh(changed);
  }
  function close() {
    frame.hidden = true;
    document.querySelector(".still-packs-row")?.focus({ preventScroll: true });
  }
  function open() {
    if (frame.dataset.error) { window.StillChrome.showToast("Could not load packs"); return; }
    if (!frame.contentWindow?.openPacks) { pending = true; return; }
    frame.hidden = false;
    frame.contentWindow.openPacks();
  }
  const update = () => frame.contentWindow?.updateTheme?.();
  frame.ready = async () => {
    try {
      await frame.contentWindow.startPacks({ apply, language, theme, close });
      if (pending) open();
    } catch (error) {
      console.error(error);
      frame.dataset.error = String(error);
      if (pending) window.StillChrome.showToast("Could not load packs");
    }
  };
  frame.src = window.StillChrome.packURL;
  layer.append(frame);
  return { open, sync, update, description: () => frame.contentWindow?.engine?.describe() || "Still",
    edit(tab) {
      if (!root.hasAttribute("still-base")) return false;
      gBrowser.selectedTab = tab;
      sync();
      field.focus();
      field.select();
      return true;
    } };
};

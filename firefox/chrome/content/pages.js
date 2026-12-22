"use strict";

// Settings and Packs, built by the shared kit (still-ecosystem ui/) in a page
// of their own over the window. The page also holds the packs engine, so the
// window hears here what the packs say (still-packs.js, installStillPacks).
const P = StillUI.packs;
const main = document.querySelector("main");

window.startPages = async function (bridge) {
  const { packsHost, approvalsHost } = ChromeUtils.importESModule("resource://still/StillPacks.sys.mjs");
  const { slotFrames } = ChromeUtils.importESModule("resource://still/ui/slot-guard-firefox.sys.mjs");
  const lang = bridge.language;
  const settings = window.installStillSettings(window.parent, bridge.settings);
  document.documentElement.lang = lang;

  // A pack's own code runs in sealed pages (firefox/SECURITY.md, Modules), and
  // only what was approved on this computer: one file for every Still app here.
  StillUI.slotGuard({ navigation: true, permissions: true, requests: true, host: "firefox", frames: slotFrames });
  const asked = approvalsHost(P);
  const approvals = P.hostApprovals(asked, await asked.read(), { tell(error) { console.error(error); bridge.failed(); } });
  const options = { app: "still", appName: "Still", form: "desktop", contract: bridge.contract, autoApply: false, approvals, lang };
  const original = P.lookVars(P.createPacks({ ...options, approvals: P.memoryStore() }).look());

  const host = packsHost(P, window);
  const store = P.sharedStore(host, await host.read(), { tell(error) { console.error(error); bridge.failed(); } });
  const engine = P.create({ ...options, store });
  window.engine = engine;
  window.flushed = () => store.idle();

  /** The tokens a pack changes in this theme, and what they are without one. */
  function changes(theme) {
    const vars = P.lookVars(engine.look()), out = {}, before = { ...original.root, ...original[theme] };
    const now = { ...vars.root, ...vars[theme] };
    for (const [name, value] of Object.entries(now)) if (before[name] !== value) out[name] = value;
    // A token that points at a changed one changes with it.
    for (const [name, value] of Object.entries(now)) {
      const ref = /^var\((--[a-z-]+)\)$/.exec(value)?.[1];
      if (ref && ref in out) out[name] ??= value;
    }
    return out;
  }
  let worn = [];
  function apply() {
    const theme = bridge.theme(), root = document.documentElement, vars = changes(theme);
    root.dataset.stillTheme = theme;
    root.style.colorScheme = theme === "light" ? "light" : "dark";
    for (const name of worn) root.style.removeProperty(name);
    worn = Object.keys(vars);
    for (const name of worn) root.style.setProperty(name, vars[name]);
    bridge.apply(engine, vars, theme);
    // Where the window's bars stand now, and its theme on the picker.
    for (const [side, size] of Object.entries(bridge.insets())) root.style.setProperty(`--page-${side}`, size);
    if (StillUI.theme.get() !== bridge.choice()) StillUI.theme.set(bridge.choice());
  }
  engine.on(apply);
  // The theme picker is the kit's; the theme is Still's own setting.
  document.addEventListener("still-theme", ({ detail }) => {
    document.documentElement.dataset.stillTheme = bridge.theme();
    if (detail.choice !== bridge.choice()) bridge.choose(detail.choice);
  });

  /* ----- the Packs page */
  const market = P.createMarket({ fetch: bridge.fetch, lang });
  // A picture from the internet is drawn again in a sandboxed process first.
  const preview = market.preview;
  market.preview = async (entry, index) => {
    const got = await preview(entry, index);
    if (!got.ok) return got;
    try {
      const { safePicture } = ChromeUtils.importESModule("resource://still/StillPacks.sys.mjs");
      const blob = await (await safePicture(got.bytes, got.type)).canvas.convertToBlob({ type: "image/png" });
      return { ok: true, bytes: new Uint8Array(await blob.arrayBuffer()), type: "image/png" };
    } catch { return { ok: false }; }
  };
  const labels = lang === "de" ? { fontLetters: "Schriften aus Packs nutzt Still nicht" } : { fontLetters: "Still does not use fonts from packs" };
  // What stood there goes: a Disconnect that could still be undone is done now.
  const clear = () => main.querySelector(".st-devices")?.stop?.();
  // Drawn again under the open Connect sheet: the group goes on asking for it, and ends by itself after it.
  const place = (page) => { if (!document.querySelector(".st-review")) clear(); main.replaceChildren(page); return page; };

  /* ----- what is on screen: nothing, Settings, or Packs opened from it */
  let view = "", turn = 0, page = null;
  async function openSettings({ keyboard = false, section = "", importing = false } = {}) {
    view = "settings";
    const mine = ++turn, first = !page;
    const next = await settings.build({ packs: engine, onPacks: openPacks });
    if (mine !== turn) return;
    page = place(next);
    page.shown();
    if (importing) page.openImport();
    const target = section && page.querySelector(`[data-group="${section}"]`);
    if (target) {
      target.scrollIntoView({ block: "start", behavior: "instant" });
      target.querySelector("button")?.focus({ preventScroll: true });
    } else if (keyboard) page.querySelector(".st-settings-body button")?.focus({ preventScroll: true });
    if (first && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      page.querySelector(".st-settings-body").animate([{ opacity: 0, transform: "translateY(10px)" }, { opacity: 1, transform: "none" }],
        { duration: 320, easing: "cubic-bezier(.16, 1, .3, 1)" });
    }
  }
  function openPacks() {
    view = "packs";
    turn++;
    clear();
    settings.close();
    page = place(StillUI.packsPage(engine, { market, labels, sync: settings.devices, onClose: () => openSettings() }));
    main.scrollTop = 0;
    page.querySelector(".st-settings-close")?.focus({ preventScroll: true });
  }
  function closeSettings() {
    view = "";
    turn++;
    page = null;
    clear();
    settings.close();
    main.replaceChildren();
  }

  // The kit's own moments (a switch, a drag) play the pack's sounds.
  const MOMENT = { tick: "tick", arm: "tick", confirm: "confirm", toggleOn: "toggle-on", toggleOff: "toggle-off" };
  // Never in a part no pack may touch (Agents, Devices, Updates, a question).
  const trusted = () => document.querySelector(".st-trusted-sheet") || window.event?.target?.closest?.(".st-trusted, .st-trusted-sheet");
  StillUI.setHapticHandler((kind) => { if (!trusted()) bridge.sound(MOMENT[kind]); });

  Object.assign(window, { openSettings, closeSettings, openPacks,
    /** Something Settings shows changed elsewhere: drawn again, in its place. */
    redrawSettings: () => { if (view === "settings" && page && !settings.choosing()) openSettings().catch(console.error); } });
  window.updateTheme = apply;
  apply();
  // Another Still app changed the shared folder.
  setInterval(async () => { if (await host.changed()) store.changed(); if (await asked.changed()) approvals.refresh(); }, 1250);
};

window.frameElement.ready();

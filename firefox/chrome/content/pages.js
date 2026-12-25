"use strict";

// Settings and Packs, built by the shared kit (still-ecosystem ui/) in a page
// of their own over the window. The page also holds the packs engine, so the
// window hears here what the packs say (still-packs.js, installStillPacks).
const P = StillUI.packs;
const main = document.querySelector("main");

window.startPages = async function (bridge) {
  const { packsHost, approvalsHost } = ChromeUtils.importESModule("resource://still/StillPacks.sys.mjs");
  const { plainFaces, wearFaces, fontVars } = ChromeUtils.importESModule("resource://still/StillFont.sys.mjs");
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
  // Whoever asks for a pack's font (here, the window, the new tab page, a module's sealed page) gets
  // the one Still wrote new, never the pack's file (StillFont.sys.mjs).
  const { fonts } = engine;
  engine.fonts = () => plainFaces(fonts());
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
  /** The address on a pack's ground (SITE in still-packs.js): the pack's corners, and its colours moved towards
      black or white only as far as each needs to be read there. The red of "Not secure" stays Still's own red. */
  const solid = (colour, share, under) => P.over([...colour.slice(0, 3), share], under);
  const css = (colour) => `rgb(${colour.slice(0, 3).map(Math.round).join(", ")})`;
  function siteLook(vars, theme) {
    const out = Object.fromEntries(["--still-radius", "--st-r"].filter((name) => name in vars).map((name) => [name, vars[name]]));
    const before = original[theme], now = { ...before, ...vars };
    if (!Object.keys(vars).some((name) => name in before)) return out;
    const read = (name, from) => {
      let value = from[`--still-${name}`];
      for (let n = 0, ref; n < 8 && (ref = /^var\((--[\w-]+)\)$/.exec(value || "")); n++) value = from[ref[1]];
      return P.parseColor(value) || P.parseColor(before[`--still-${name}`]);
    };
    const WHITE = [255, 255, 255, 1], BLACK = [0, 0, 0, 1], TEXT = 4.5;
    const worst = (colour, grounds) => Math.min(...grounds.map((ground) => P.contrast(colour, ground)));
    const either = (grounds) => Math.max(worst(WHITE, grounds), worst(BLACK, grounds)) >= TEXT;
    const readable = (colour, grounds, least = TEXT) => {
      const end = worst(WHITE, grounds) >= worst(BLACK, grounds) ? WHITE : BLACK;
      for (let n = 0; n < 20; n++) {
        const next = solid(end, n / 20, colour).map(Math.round);
        if (worst(next, grounds) >= least) return next;
      }
      return end;
    };
    const canvas = P.over(read("canvas", now), BLACK);
    const pack = Object.fromEntries(["text", "muted", "accent", "pill-strong"].map((name) => [name, P.over(read(name, now), canvas)]));
    // The field is the canvas with a little of the text in it. The open list
    // lies on the pack's pill. Where neither black nor white could be read on
    // all of them, there is one ground less.
    let field = solid(readable(pack.text, [canvas]), 0.07, canvas), list = pack["pill-strong"];
    if (!either([canvas, field])) field = canvas;
    const grounds = () => [canvas, field, list, solid(pack.accent, 0.15, list)];
    if (!either(grounds())) list = field;
    if (!either(grounds())) pack.accent = pack.text;
    const all = grounds(), text = readable(pack.text, all), colours = { text, muted: readable(pack.muted, all), accent: readable(pack.accent, all) };
    // What Still itself shows with less contrast needs no more here.
    const home = read("canvas", before), homeField = solid(read("text", before), 0.07, home);
    for (const name of ["danger", "danger-press", "switch-on", "changed"]) {
      const own = read(name, before);
      colours[name] = readable(own, all, Math.min(TEXT, P.contrast(own, homeField)));
    }
    const faint = (share) => `rgba(${text.slice(0, 3).join(", ")}, ${share})`;
    Object.assign(colours, { canvas, "site-field": field, pill: list, "pill-strong": list, "slot-fill": list, "soul-fill": list,
      "pill-hover": solid(text, 0.06, list), "slot-fill-hover": solid(text, 0.06, list), "title-rest": text, "title-lit": text });
    for (const [name, colour] of Object.entries(colours)) out[`--still-${name}`] = css(colour);
    return Object.assign(out, { "--still-line": faint(0.16), "--still-soul-edge": faint(0.2), "--still-slot-edge": faint(0.16), "--still-slot-active-edge": faint(0.2) });
  }
  let worn = [];
  // What a pack never changes in these pages: the sheet that reviews its code, Connect, warnings
  // (.st-trusted in ui/still-packs.js). Their rules come with the engine's own stylesheet.
  const trustedLook = new CSSStyleSheet();
  document.adoptedStyleSheets.push(trustedLook);
  function apply() {
    const theme = bridge.theme(), root = document.documentElement, vars = changes(theme), faces = engine.fonts(), font = fontVars(faces);
    wearFaces(window, faces);
    root.dataset.stillTheme = theme;
    root.style.colorScheme = theme === "light" ? "light" : "dark";
    for (const name of worn) root.style.removeProperty(name);
    const wears = { ...vars, ...font };
    worn = Object.keys(wears);
    for (const name of worn) root.style.setProperty(name, wears[name]);
    trustedLook.replaceSync(worn.length ? engine.css() : "");
    bridge.apply(engine, vars, theme, siteLook(vars, theme));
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
  // A toast of these pages (its Undo too) stands clear above an address bar at the bottom.
  StillUI.toastInset(() => parseFloat(bridge.insets().bottom) || 0);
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
  // Under the keys a person can change: the ones that always do the same (check-keys.js tries them).
  const { localize } = bridge.settings;
  const FIXED = [
    { title: localize("Slots"), note: localize("Ctrl+T opens the next free slot, Ctrl+1 to Ctrl+5 go to one. Ctrl+W closes it, Ctrl+Shift+T brings it back.") },
    { title: localize("Page"), note: localize("Ctrl+L to search or type an address. Alt+Left goes back, Alt+Right forward. Ctrl+Plus and Ctrl+Minus zoom, Ctrl+0 brings the usual size back. Shift+click a link to peek at it.") },
    { title: localize("Window"), note: localize("Ctrl+E opens the side chat, Ctrl+Comma opens Settings. F11 turns full screen on and off. Ctrl+Q quits.") }
  ];
  function openPacks() {
    view = "packs";
    turn++;
    clear();
    settings.close();
    page = place(StillUI.packsPage(engine, { market, sync: settings.devices, fixed: FIXED, onClose: () => openSettings() }));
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

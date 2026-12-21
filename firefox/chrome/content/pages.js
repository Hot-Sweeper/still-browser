"use strict";

// Settings and Packs, built by the shared kit (still-ecosystem ui/) in a page
// of their own over the window. The page also holds the packs engine, so the
// window hears here what the packs say (still-packs.js, installStillPacks).
const P = StillUI.packs;
const main = document.querySelector("main");

window.startPages = async function (bridge) {
  const { packsHost } = ChromeUtils.importESModule("resource://still/StillPacks.sys.mjs");
  const lang = bridge.language;
  document.documentElement.lang = lang;

  // No slot takes a pack's code here (contracts/slots.json), so there is
  // nothing to approve and no approvals file is read.
  const options = { app: "still", appName: "Still", form: "desktop", contract: bridge.contract, autoApply: false, approvals: P.memoryStore(), lang };
  const original = P.lookVars(P.createPacks(options).look());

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
  }
  engine.on(apply);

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
  let page = null;
  function openPacks() {
    page = StillUI.packsPage(engine, { market, labels, onClose: closePacks });
    main.replaceChildren(page);
    page.querySelector(".st-settings-close")?.focus({ preventScroll: true });
  }
  function closePacks() {
    page = null;
    main.replaceChildren();
    bridge.close();
  }

  // The kit's own moments (a switch, a drag) play the pack's sounds.
  const MOMENT = { tick: "tick", arm: "tick", confirm: "confirm", toggleOn: "toggle-on", toggleOff: "toggle-off" };
  StillUI.setHapticHandler((kind) => bridge.sound(MOMENT[kind]));

  window.openPacks = openPacks;
  window.updateTheme = apply;
  apply();
  // Another Still app changed the shared folder.
  setInterval(async () => { if (await host.changed()) store.changed(); }, 1250);
};

window.frameElement.ready();

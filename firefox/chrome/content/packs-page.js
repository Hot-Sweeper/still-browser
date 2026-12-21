"use strict";

// The format calls the browser "still". The chrome page hosts the kit in an
// HTML document, keeping its event handlers and theme separate from Firefox.
const P = StillUI.packs;
const contract = {
  version: 1,
  layouts: ["still", "base"].map(name => ({ name, forms: ["desktop"] })),
  settings: ["pages_follow_theme", "reading_progress", "peek_links"].map(key => ({ key, type: "switch", default: true })),
  images: ["logo"]
};
// Pack modules stay off in the browser, and a chrome page has no
// localStorage for the kit's default approvals store.
const options = { app: "still", appName: "Still", form: "desktop", contract, autoApply: false, approvals: P.memoryStore() };
const original = P.lookVars(P.createPacks(options).look());
const labels = {
  note: "Oben hat Vorrang. Was fehlt, kommt aus dem nächsten Pack.",
  follow: "Gemeinsame Packs verwenden", followLine: "Nutzt die Packs aller Still-Apps",
  list: "Oben hat Vorrang", unused: "Hier nicht verwendet", add: "Pack hinzufügen",
  addFile: "Aus Datei hinzufügen", addLine: "Eine .stillpack-Datei hier ablegen oder auswählen",
  parts: "Bestandteile", more: "Mehr", remove: "Entfernen", undo: "Rückgängig",
  why: "Warum", continue: "Weiter", close: "Schließen",
  part: { look: "Design", layouts: "Layouts", settings: "Einstellungen", images: "Bilder", sounds: "Töne", modules: "Module" }
};

window.startPacks = async function (bridge) {
  const { folder } = ChromeUtils.importESModule("resource://still/StillPacks.sys.mjs");
  const lang = bridge.language;
  document.documentElement.lang = lang;
  let store, engine, page, loading = false;
  function apply() {
    const theme = bridge.theme();
    document.documentElement.dataset.stillTheme = theme;
    const vars = P.lookVars(engine.look());
    const changes = {};
    for (const context of ["root", theme]) {
      for (const [name, value] of Object.entries(vars[context])) {
        if (original[context][name] !== value) changes[name] = value;
      }
    }
    const svg = engine.resolved.images.logo?.svg;
    bridge.apply(engine, changes, svg);
  }
  function show() {
    if (!page) {
      const active = engine, disk = store;
      const model = Object.create(active);
      model.add = (input, options) => disk.add(active, input, options);
      page = StillUI.packsPage(model, { labels: lang === "de" ? labels : {}, onClose: bridge.close });
      document.body.append(page);
    }
    page.querySelector(".st-settings-close")?.focus({ preventScroll: true });
  }
  async function reload() {
    loading = true;
    try {
      store = await folder(P, window);
      engine = P.create({ ...options, store, lang });
      engine.on(apply);
      window.engine = engine;
      window.flushed = store.flushed;
      apply();
      if (page) { page.remove(); page = null; show(); }
    } finally { loading = false; }
  }
  await reload();
  window.openPacks = show;
  window.updateTheme = apply;
  addEventListener("keydown", event => {
    if (event.key === "Escape" && !event.defaultPrevented && !document.querySelector(".st-sheet, .st-menu")) bridge.close();
  });
  setInterval(async () => {
    if (!loading && await store.changed()) await reload();
  }, 1250);
};

window.frameElement.ready();

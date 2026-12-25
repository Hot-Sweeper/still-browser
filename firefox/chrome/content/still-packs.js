"use strict";

// What packs change in the window (contracts/, still-ecosystem
// plans/PACK-FORMAT.md). The engine and the pages (Settings, Packs) live in a
// frame of their own (pages.html); here its answers become the bar, its look,
// its icons, sounds and gestures.
//
// The rule for all of it: a pack changes Still's own parts, listed in PARTS,
// and nothing else in this document. What asks you for something (OWN, and
// every prompt, which is not in PARTS at all) keeps Still's own colours and
// size. What says which site this is (SITE) stands on the pack's ground with
// its corners, in colours pages.js made readable there; its size, words, font,
// icon and the red of "Not secure" are Still's.
window.installStillPacks = function (still) {
  const { h, layer, chrome, slotRow, topControls, buttons, icon, localize, address } = still;
  const { safePicture, pictureUrl, safeSound, setStartLook, firstLook, groundOf, joinSettings, mirrorSettings } = ChromeUtils.importESModule("resource://still/StillPacks.sys.mjs");
  const { wearFaces, fontVars } = ChromeUtils.importESModule("resource://still/StillFont.sys.mjs");
  const { hearQuiet } = ChromeUtils.importESModule("resource://still/StillQuiet.sys.mjs");
  const root = document.documentElement;
  const PARTS = ["#still-chrome", "#still-address", "#still-tab-dock", "#still-chat", "#still-toast", "#still-replacement-backdrop",
    "#still-agent-gallery", "#still-settings", "#still-new-slot-edge", ".still-start", ".still-slot-float", "#still-layer > .st-menu"];
  const SITE = ["#still-address .site", "#still-layer .address-sheet", "#still-chrome .slot.editing"];
  const OWN = ['#still-layer .utility-panel[data-mode="permissions"]',
    "#still-strip-mark", "#still-layer > .st-menu.from-pack", "#still-toast.failed"];
  let engine = null;

  /* ------------------------------------------------------------ the look */
  const lookSheet = new CSSStyleSheet(), iconSheet = new CSSStyleSheet();
  document.adoptedStyleSheets.push(lookSheet, iconSheet);
  // Tokens Still's window works out from others at the root, where a pack's
  // colours never are: worked out again on the parts.
  const text = (share) => `color-mix(in srgb, var(--still-text) ${share}%, transparent)`;
  const DERIVED = {
    "--still-prompt-bg": "rgb(from var(--still-pill-strong) r g b / 1)", "--still-prompt-button": text(8), "--still-prompt-button-hover": text(14),
    "--still-prompt-secondary": "color-mix(in srgb, var(--still-text) 34%, var(--still-muted))", "--st-track": text(20)
  };
  const COLOR = /^--still-(canvas|text|muted|accent|pill|pill-strong)$/;
  function paint(changes, site, faces) {
    wearFaces(window, faces);
    const font = fontVars(faces), names = Object.keys({ ...changes, ...font });
    const vars = { ...changes, ...font };
    if (names.some((name) => COLOR.test(name))) {
      Object.assign(vars, DERIVED);
      if ("--still-text" in changes) {
        vars["--still-title-rest"] ??= text(62);
        vars["--still-title-lit"] ??= "var(--still-text)";
      }
    }
    lookSheet.replaceSync(names.length ? `:is(${PARTS.join(", ")}) { color: var(--still-text); }\n:is(${OWN.join(", ")}) { color: var(--still-text); }\n:is(${SITE.join(", ")}) { color: var(--still-text); }` : "");
    if (!names.length) return;
    const [parts, own, address] = [...lookSheet.cssRules].map((rule) => rule.style);
    const still = getComputedStyle(root);
    for (const [name, value] of Object.entries(vars)) {
      const before = still.getPropertyValue(name).trim() || "initial";
      parts.setProperty(name, value);
      own.setProperty(name, name === "--st-track" ? value : before);
      address.setProperty(name, name in DERIVED ? value : before);
    }
    for (const [name, value] of Object.entries(site)) address.setProperty(name, value);
    if (faces.length) {
      parts.setProperty("font-family", "var(--st-font)");
      for (const kept of [own, address]) kept.setProperty("font-family", getComputedStyle(layer).fontFamily);
    }
  }

  /* ----------------------------------------------- pictures: icons, logo */
  // Every picture is drawn in a sandboxed process first (safePicture) and
  // comes back as plain pixels. Drawn once per file.
  const drawn = new Map();
  const drawSvg = (svg, size) => {
    const key = `${size} ${svg}`;
    if (!drawn.has(key)) {
      drawn.set(key, safePicture(new TextEncoder().encode(svg), "image/svg+xml", size).then(pictureUrl));
      if (drawn.size > 160) drawn.delete(drawn.keys().next().value);
    }
    return drawn.get(key);
  };
  const asUrl = async (image, size) => !image ? "" : image.svg ? drawSvg(image.svg, size)
    : pictureUrl(await safePicture(new Uint8Array(await image.blob.arrayBuffer()), image.blob.type, size));
  const inParts = (rest) => PARTS.map((part) => `${part} ${rest}`).join(", ");
  let iconRun = 0;
  async function drawIcons() {
    const run = ++iconRun, rules = [];
    for (const name of window.StillContract.iconNames) {
      let url = "";
      try { url = await asUrl(await engine.image(`icons/${name}`), 96); } catch (error) { console.error(error); }
      if (run !== iconRun) return;
      if (!url) continue;
      // The square of the window button turns into two when the window is full.
      const at = name === "window-maximize" ? ['.maximize-control:not(.restore) svg']
        : name === "window-restore" ? ['.maximize-control.restore svg'] : [`svg[data-icon="${name}"]`];
      const selector = at.map(inParts).join(", ");
      rules.push(`:is(${selector}):not(.site-lock svg, #still-strip-mark svg) { background: currentColor; mask: url("${url}") center / contain no-repeat; }`,
        `:is(${selector}):not(.site-lock svg, #still-strip-mark svg) > * { display: none; }`);
    }
    let logo = "";
    try { logo = await asUrl(await engine.image("logo"), 128); } catch (error) { console.error(error); }
    if (run !== iconRun) return;
    if (logo) rules.push(`#still-address .base-mark { mask-image: url("${logo}"); }`);
    iconSheet.replaceSync(rules.join("\n"));
  }

  /* ---------------------------------------------------------- the new tab */
  // The picture behind it, drawn once: a start asks for it several times in its first second.
  let behind = null;
  async function behindStart(blob) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const key = `${blob.type} ${new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)).join(" ")}`;
    if (behind?.key !== key) {
      const mine = behind = { key, drawn: (async () => {
        const image = await safePicture(bytes, blob.type);
        const small = new OffscreenCanvas(48, 48), pen = small.getContext("2d");
        pen.drawImage(image.canvas, 0, 0, 48, 48);
        const { data } = pen.getImageData(0, 0, 48, 48), pixels = [];
        for (let i = 0; i < data.length; i += 4) pixels.push([data[i], data[i + 1], data[i + 2]]);
        return { pixels, url: await pictureUrl(image, true) };
      })() };
      mine.drawn.catch(() => { if (behind === mine) behind = null; });
    }
    return behind.drawn;
  }
  let startRun = 0;
  async function drawStart(changes, theme, font) {
    const run = ++startRun, vars = { ...changes }, sections = engine.layout().options["newtab.sections"];
    let logo = "", picture = "", veil = 0;
    try { logo = await asUrl(await engine.image("logo"), 256); } catch (error) { console.error(error); }
    try {
      const file = await engine.background("newtab", theme);
      if (file) {
        const { url, pixels } = await behindStart(file.blob);
        veil = engine.scrim(theme, pixels);
        picture = url;
        vars["--still-picture-muted"] = engine.mutedOnPicture(theme);
      }
    } catch (error) { console.error(error); }
    if (run === startRun) setStartLook({ vars, sections, logo, picture, veil, theme, font });
  }

  /* ----------------------------------------------------------- the places */
  const narrow = window.matchMedia("(max-width: 720px)");
  const NAV = ["back", "forward", "reload"];
  const PANELS = { bookmarks: "star", history: "history", downloads: "download", chat: "chat", settings: "settings" };
  const TITLES = { back: localize("Back"), forward: localize("Forward"), reload: localize("Reload"), bookmarks: localize("Bookmarks"), history: localize("History"),
    downloads: localize("Downloads"), chat: localize("Side chat"), settings: localize("Settings") };
  const made = {};
  function button(name) {
    if (buttons[name]) return buttons[name];
    if (made[name]) return made[name];
    const title = TITLES[name];
    const node = h("button", { class: `top-control ${PANELS[name] ? "mode-control" : "nav-control"}`, type: "button", title, "aria-label": title, "data-button": name },
      icon(PANELS[name] || name, "control-icon"));
    node.addEventListener("click", (event) => { if (PANELS[name]) still.openMode(event, name); else still.actions[name](gBrowser.selectedTab); });
    return made[name] = node;
  }
  const slideNav = h("div", { class: "slide-nav" });
  const fill = (parent, nodes) => {
    if (parent.children.length !== nodes.length || nodes.some((node, index) => parent.children[index] !== node)) parent.replaceChildren(...nodes);
  };
  function place() {
    const { name, options } = engine.layout();
    let tabs = options["tabs.position"];
    const at = options["address.position"];
    // A column has no room beside a page this narrow: the row takes over.
    if (narrow.matches && (tabs === "left" || tabs === "right")) tabs = "top";
    const was = `${root.getAttribute("still-tabs")} ${root.hasAttribute("still-base")}`;
    const set = (key, value) => { if (value === "slides") root.removeAttribute(key); else root.setAttribute(key, value); };
    set("still-tabs", tabs);
    set("still-address", at);
    root.toggleAttribute("still-base", name === "base");
    const shape = engine.script().shape;
    const density = Number(shape["density-scale"] ?? shape.density) || 1;
    if (density === 1) root.style.removeProperty("--still-bar-density");
    else root.style.setProperty("--still-bar-density", String(Math.max(0.8, Math.min(1.3, density))));

    const list = options["bar.buttons"].filter((one) => TITLES[one] || buttons[one]);
    for (const one of ["tool", "close"]) if (!list.includes(one)) list.push(one);
    const nav = list.filter((one) => NAV.includes(one)).map(button);
    fill(topControls, [buttons.agent, buttons.agentTabs, ...list.filter((one) => !NAV.includes(one)).map(button)]);
    fill(address.nav, at === "slides" ? [] : nav);
    fill(slideNav, at === "slides" ? nav : []);
    if (slideNav.childElementCount) { if (slideNav.parentNode !== chrome) chrome.prepend(slideNav); } else slideNav.remove();
    if (was !== `${root.getAttribute("still-tabs")} ${root.hasAttribute("still-base")}`) still.placed();
    sync();
  }
  function sync() {
    if (root.hasAttribute("still-address")) address.sync();
    if (made.back) made.back.disabled = !gBrowser.canGoBack;
    if (made.forward) made.forward.disabled = !gBrowser.canGoForward;
  }
  gBrowser.addProgressListener(sync.listener = { onLocationChange: sync, QueryInterface: ChromeUtils.generateQI(["nsIWebProgressListener", "nsISupportsWeakReference"]) });
  window.addEventListener("unload", () => gBrowser.removeProgressListener(sync.listener), { once: true });
  narrow.addEventListener("change", () => { if (engine) place(); });

  /* -------------------------------------------------------------- sounds */
  // One at a time: of a press and the toast it brings, the one that says more.
  const RANK = { tick: 0, toast: 1, "toggle-on": 2, "toggle-off": 2, confirm: 2, error: 3 };
  let audio = null, last = null;
  const samples = new Map(); // moment -> { from, sound }
  // Do Not Disturb and other apps' media: asked only while sounds are on.
  let hushed = false, unhear = null;
  function hearComputer() {
    const wanted = Boolean(engine && Object.keys(engine.resolved.sounds).length);
    if (wanted === Boolean(unhear)) return;
    if (wanted) unhear = hearQuiet((quiet) => { hushed = quiet; });
    else { unhear(); unhear = null; }
  }
  async function play(moment) {
    if (!moment || !engine || document.hidden || hushed) return;
    try {
      const file = await engine.sound(moment);
      if (!file) return;
      if (gBrowser.tabs.some((tab) => tab.hasAttribute("soundplaying"))) return;
      const now = performance.now();
      if (last && now - last.at < 60 && RANK[moment] <= RANK[last.moment]) return;
      try { last?.voice?.stop(); } catch { /* it had ended */ }
      const mine = last = { moment, at: now, voice: null };
      const bytes = new Uint8Array(await file.blob.arrayBuffer());
      const known = samples.get(moment);
      const same = known?.from === file.from && known.edition === engine.edition;
      const sound = same ? known.sound : await safeSound(bytes);
      if (!same) samples.set(moment, { from: file.from, edition: engine.edition, sound });
      if (last !== mine) return;
      audio ||= new AudioContext();
      const buffer = audio.createBuffer(sound.channels.length, sound.channels[0].length, sound.rate);
      sound.channels.forEach((channel, index) => buffer.copyToChannel(channel, index));
      const voice = audio.createBufferSource(), level = audio.createGain();
      level.gain.value = 0.5;
      voice.buffer = buffer;
      voice.connect(level).connect(audio.destination);
      voice.start();
      mine.voice = voice;
    } catch (error) { console.error(error); }
  }

  /* ------------------------------------------------------ clicks and keys */
  const run = (trigger, tab) => {
    const name = engine?.gesture(trigger);
    if (!name || !still.actions[name]) return false;
    still.actions[name](tab || gBrowser.selectedTab);
    return true;
  };
  const tabOf = (event) => event.target.closest?.(".slot-part, .slot")?.stillTab;
  chrome.addEventListener("auxclick", (event) => {
    const tab = tabOf(event);
    if (event.button !== 1 || !tab || event.target.closest("input, form")) return;
    if (run("tab.middleClick", tab)) event.preventDefault();
  });
  chrome.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.repeat || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.isComposing) return;
    // Only from a slot or a button of the bar: never while something is typed.
    if (!event.target.matches?.(".slot, .slot-part, .top-control, .slot-close")) return;
    if (run(`key.${event.key.toLowerCase()}`, tabOf(event))) { event.preventDefault(); event.stopPropagation(); }
  });
  let turn = 0;
  chrome.addEventListener("wheel", (event) => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || !event.deltaY) return;
    if (event.target.closest?.(".utility-panel, .utility-button, .address-sheet, input, textarea") || engine?.gesture("bar.wheel") !== "switchTabs") return;
    event.preventDefault();
    if (event.timeStamp - turn < 90) return;
    turn = event.timeStamp;
    still.actions[event.deltaY > 0 ? "nextTab" : "previousTab"]();
  }, { passive: false });

  /* ------------------------------------------------------------ the frame */
  const slots = window.installStillSlots(still);
  let given = "", leave = null;
  function apply(from, changes, theme, site) {
    engine = from;
    const font = engine.fonts();
    ground(theme === "oled" ? "" : changes["--still-canvas"]);
    paint(changes, site, font);
    place();
    still.motion(engine.script());
    drawIcons();
    drawStart(changes, theme, font);
    slots.sync(engine, pages(), theme);
    hearComputer();
    leave ??= joinSettings(engine);
    const now = JSON.stringify(engine.settings());
    if (now !== given) mirrorSettings(engine);
    still.refresh(now !== given);
    given = now;
  }
  // What lies behind the pages and the start's mark (--still-ground in still-window.css): from the first
  // picture on in the pack's canvas, as it was last time, before the packs are read. Only there: a
  // prompt never gets it.
  const groundSheet = new CSSStyleSheet();
  document.adoptedStyleSheets.push(groundSheet);
  function ground(canvas) {
    groundSheet.replaceSync(canvas ? ":root[still] :is(#tabbrowser-tabpanels, #still-splash) {}" : "");
    groundSheet.cssRules[0]?.style.setProperty("--still-ground", canvas);
  }
  ground(groundOf(still.pages.theme()));
  const frame = h("iframe", { id: "still-pages", title: localize("Settings") });
  const insets = () => {
    const now = getComputedStyle(root);
    return Object.fromEntries(["top", "right", "bottom", "left"].map((side) => [side, now.getPropertyValue(`--still-inset-${side}`).trim() || "0px"]));
  };
  const later = [];
  const pages = () => frame.contentWindow;
  frame.ready = async () => {
    try {
      await pages().startPages({ ...still.pages, contract: window.StillContract, apply, insets, sound: play,
        failed: () => still.failed("Could not save your packs") });
      frame.dataset.ready = "true";
      for (const one of later.splice(0)) one();
    } catch (error) {
      console.error(error);
      frame.dataset.error = String(error);
      for (const one of later.splice(0)) one();
    }
  };
  frame.src = still.pagesUrl;
  window.addEventListener("unload", () => { leave?.(); unhear?.(); }, { once: true });

  const api = { frame, sync, firstLook, sound: play, get pages() { return frame.dataset.ready ? pages() : null; }, update: () => pages()?.updateTheme?.(),
    /** Runs when the pages are ready (at once when they are). */
    ready: (then) => { if (frame.dataset.ready || frame.dataset.error) then(); else later.push(then); },
    addressShown: () => root.hasAttribute("still-address"),
    /** What a double click on a slot does: null for nothing. */
    doubleClick: () => engine ? engine.gesture("tab.doubleClick") : "editAddress",
    get engine() { return engine; } };
  return api;
};

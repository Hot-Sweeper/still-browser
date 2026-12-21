// Dark pages: while Still is dark (or OLED), bright sites turn dark too.
// Sites that bring their own dark look keep it (Still already asks every
// site for dark), and sites that draw on a canvas or are dark by design are
// left alone. The rest get Dark Reader's dynamic theme (darkreader.js, MIT),
// in Still's own colours, loaded only into pages that need it.
//
// Runs at document_start in every frame. Still's page helper answers the
// question below synchronously (StillPageChild.answerDark): the mode, and
// whether you asked for this site to stay bright (the slot's menu).
(() => {
  "use strict";
  if (!/^https?:$/.test(location.protocol)) return;

  // Sites that break when recoloured or are already dark by design.
  const LEAVE = [
    "youtube.com", "youtu.be", "youtube-nocookie.com", "docs.google.com", "earth.google.com", "meet.google.com",
    "figma.com", "canva.com", "photopea.com", "excalidraw.com", "tldraw.com", "miro.com", "desmos.com",
    "geogebra.org", "bettermarks.com", "bettermarks.de", "netflix.com", "twitch.tv", "open.spotify.com",
    "discord.com", "localhost", "127.0.0.1"
  ];
  const host = location.hostname.toLowerCase();
  if (LEAVE.some((site) => host === site || host.endsWith(`.${site}`))) return;
  if (/^(www\.)?google\.[a-z.]+$/.test(host) && location.pathname.startsWith("/maps")) return;

  // Sites with a dark theme of their own, switched on by a class on <html>:
  // theirs is drawn for their pages (logos, maps, formulas), so they get it
  // instead of Dark Reader. Wikipedia and its sister sites: Minerva on the
  // phone, Vector on the computer, both with "night".
  const WIKIS = ["wikipedia.org", "wiktionary.org", "wikimedia.org", "mediawiki.org", "wikidata.org", "wikivoyage.org",
    "wikiquote.org", "wikibooks.org", "wikinews.org", "wikisource.org", "wikiversity.org", "wikifunctions.org"];
  const OWN_DARK = WIKIS.some((site) => host === site || host.endsWith(`.${site}`))
    ? { theirs: /\bskin-theme-clientpref-(?:day|os)\b/, night: "skin-theme-clientpref-night" }
    : null;
  let ownDarkWatch = null;
  let ownDarkBefore = null;
  function ownDark(onNow) {
    const root = document.documentElement;
    if (!root) return;
    const set = () => {
      const now = root.className;
      if (onNow) {
        const match = OWN_DARK.theirs.exec(now);
        if (match) { ownDarkBefore = match[0]; root.className = now.replace(OWN_DARK.theirs, OWN_DARK.night); }
        else if (!now.includes(OWN_DARK.night)) root.classList.add(OWN_DARK.night);
      } else if (ownDarkBefore && now.includes(OWN_DARK.night)) {
        root.className = now.replace(OWN_DARK.night, ownDarkBefore);
      }
    };
    set();
    ownDarkWatch?.disconnect();
    ownDarkWatch = null;
    // The site sets its own classes while it loads; night stays.
    if (onNow) {
      ownDarkWatch = new MutationObserver(set);
      ownDarkWatch.observe(root, { attributes: true, attributeFilter: ["class"] });
    }
  }

  const COLORS = {
    dark: { bg: "#151716", text: "#e8eae8" },
    oled: { bg: "#000000", text: "#e4e5e3" }
  };

  // Still's answer: { mode: "dark" | "oled" | null, off: kept bright }.
  function ask() {
    let answer = null;
    // Still for Android answers from its own content script (dark-phone.js),
    // since it cannot send trusted events.
    if (typeof globalThis.stillDarkAnswer === "function") {
      answer = globalThis.stillDarkAnswer();
      return answer?.mode && !answer.off ? COLORS[answer.mode] || COLORS.dark : null;
    }
    const take = (event) => { if (event.isTrusted) try { answer = JSON.parse(String(event.detail)); } catch {} };
    window.addEventListener("still-dark-answer", take);
    window.dispatchEvent(new CustomEvent("still-dark-request"));
    window.removeEventListener("still-dark-answer", take);
    return answer?.mode && !answer.off ? COLORS[answer.mode] || COLORS.dark : null;
  }

  const luminance = (color) => {
    const m = /rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?/.exec(color || "");
    if (!m || (m[4] !== undefined && Number(m[4]) < 0.5)) return null; // see-through: look further
    const [r, g, b] = [m[1], m[2], m[3]].map((v) => {
      const c = Number(v) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };

  // No white flash while the page arrives: its canvas is dark until it is
  // known whether the page needs darkening.
  const guard = document.createElement("style");
  function placeGuard(colors) {
    guard.textContent = `html { background-color: ${colors.bg} !important; }`;
    const place = () => (document.head || document.documentElement)?.append(guard);
    if (document.documentElement) place();
    else document.addEventListener("readystatechange", place, { once: true });
  }

  // Is the page dark by itself? Its own background (html, then body, then
  // the canvas its colour scheme gives), measured without the guard or
  // Dark Reader's styles.
  function darkAlready() {
    const ours = [guard, ...document.querySelectorAll("style.darkreader")].filter((node) => !node.disabled);
    for (const node of ours) node.disabled = true;
    try {
      const root = document.documentElement;
      for (const node of [root, document.body]) {
        if (!node) continue;
        const l = luminance(getComputedStyle(node).backgroundColor);
        if (l !== null) return l < 0.18;
      }
      return /\bdark\b/.test(getComputedStyle(root).colorScheme || "") && matchMedia("(prefers-color-scheme: dark)").matches;
    } finally {
      for (const node of ours) node.disabled = false;
    }
  }

  // A darkened page must stay readable. Text is sampled where you can see
  // it (and a screen below): its colour against the first solid background
  // behind it. Text over pictures or gradients is left out, as is text a
  // page hides for screen readers. Gives the share of sampled characters too
  // faint to read, or null when there is too little text to judge.
  function rgba(color) {
    const m = /rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?/.exec(color || "");
    return m ? { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : +m[4] } : null;
  }
  const light = ({ r, g, b }) => {
    const [R, G, B] = [r, g, b].map((v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * R + 0.7152 * G + 0.0722 * B;
  };
  function behind(element) {
    for (let node = element; node && node.nodeType === 1; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.backgroundImage !== "none" || /^(IMG|VIDEO|CANVAS|PICTURE|SVG)$/i.test(node.tagName)) return null;
      const color = rgba(style.backgroundColor);
      if (color && color.a >= 0.9) return color;
    }
    // Nothing solid behind it: the page's canvas, white unless darkened.
    const canvas = rgba(getComputedStyle(document.documentElement).backgroundColor);
    if (canvas && canvas.a >= 0.9) return canvas;
    if (!on) return { r: 255, g: 255, b: 255, a: 1 };
    const hex = (at) => parseInt(on.bg.slice(at, at + 2), 16);
    return { r: hex(1), g: hex(3), b: hex(5), a: 1 };
  }
  function unreadableShare() {
    if (!document.body) return null;
    const seen = new Set();
    let chars = 0;
    let faint = 0;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(), count = 0; node && count < 400; node = walker.nextNode()) {
      const text = node.data.trim();
      const element = node.parentElement;
      if (text.length < 3 || !element || seen.has(element) || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(element.tagName)) continue;
      seen.add(element);
      const box = element.getBoundingClientRect();
      if (box.width < 4 || box.height < 4 || box.bottom < 0 || box.top > innerHeight * 2) continue;
      const style = getComputedStyle(element);
      if (style.visibility !== "visible" || Number(style.opacity) < 0.3) continue;
      // Text painted with -webkit-text-fill-color shows that colour.
      const fg = rgba(style.webkitTextFillColor) || rgba(style.color);
      if (!fg || fg.a < 0.4) continue;
      const bg = behind(element);
      if (!bg) continue;
      count++;
      const [a, b] = [light(fg), light(bg)];
      const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      chars += text.length;
      if (ratio < 1.8) faint += text.length;
    }
    return chars >= 120 ? faint / chars : null;
  }

  // Sites whose darkening came out unreadable (or failed) show as they
  // normally do for the rest of the session (background.js keeps the list).
  const tell = (message) => Promise.race([browser.runtime.sendMessage(message), new Promise((resolve) => setTimeout(resolve, 400))]).catch(() => null);
  const brokenHere = () => typeof browser === "undefined" ? Promise.resolve(false) : tell({ type: "dark-pages-broken", host }).then(Boolean);
  function giveUp(why) {
    try { if (on) DarkReader.disable(); } catch {}
    on = null;
    gaveUp = true;
    guard.remove();
    console.warn(`Still shows ${host} as it normally looks: ${why}`);
    if (typeof browser !== "undefined") tell({ type: "dark-pages-broken", host, broken: true });
  }

  let on = null; // the colours the page is darkened in, while it is
  let gaveUp = false;
  const themeFor = (colors) => ({
    brightness: 100, contrast: 100, sepia: 0,
    darkSchemeBackgroundColor: colors.bg, darkSchemeTextColor: colors.text
  });
  async function darken(colors) {
    // How readable the page is by itself, without the dark canvas.
    guard.disabled = true;
    const before = unreadableShare() ?? 0;
    guard.disabled = false;
    try {
      if (typeof DarkReader === "undefined") await browser.runtime.sendMessage({ type: "dark-pages-load" });
      // Stylesheets and images from other sites come through the
      // background script, which may read them (the page could not).
      DarkReader.setFetchMethod(async (url) => {
        const got = await browser.runtime.sendMessage({ type: "dark-pages-fetch", url: String(url) });
        if (!got) throw new Error(`Could not load ${url}`);
        return new Response(new Blob([got.data], { type: got.type || "" }));
      });
      DarkReader.enable(themeFor(colors));
      on = colors;
    } catch (error) {
      giveUp(`darkening failed (${error?.message || error})`);
      return;
    }
    // Checked once Dark Reader has gone through the styles, and again when
    // the page has fully loaded (late styles, pictures, menus).
    const check = () => {
      if (on !== colors) return;
      const after = unreadableShare();
      if (after !== null && after > Math.max(0.12, before + 0.08)) giveUp(`${Math.round(after * 100)}% of its text came out too faint`);
    };
    setTimeout(check, 700);
    const late = () => setTimeout(check, 1500);
    if (document.readyState === "complete") late();
    else window.addEventListener("load", late, { once: true });
  }

  // Decide now (the page has its styles), and again whenever Still's theme
  // or the setting changes.
  async function apply() {
    const colors = ask();
    if (OWN_DARK) {
      ownDark(!!colors);
      guard.remove();
      return;
    }
    if (!colors) {
      if (on) { DarkReader.disable(); on = null; }
      guard.remove();
      return;
    }
    if (on) {
      // Dark to OLED (or back): new colours only show after a fresh start.
      if (on !== colors) { DarkReader.disable(); DarkReader.enable(themeFor(colors)); on = colors; }
      return;
    }
    if (gaveUp || darkAlready()) { guard.remove(); return; }
    if (await brokenHere()) { gaveUp = true; guard.remove(); return; }
    // The answer can change while this waited: the page's colour scheme flips
    // first and Still's word comes a moment later (a theme change). Decide again.
    if (ask() !== colors) return apply();
    // Dark Reader that does not come within 3 seconds is not waited for: the
    // page shows as it normally looks.
    let late = false;
    const timer = setTimeout(() => { late = true; giveUp("darkening took too long"); }, 3000);
    await darken(colors);
    clearTimeout(timer);
    if (ask() !== colors) return apply();
    if (late && on) giveUp("darkening took too long");
    // Dark Reader paints its own fallback first; the guard can go.
    requestAnimationFrame(() => guard.remove());
  }

  const first = ask();
  if (first) placeGuard(first);
  // A site's own dark theme from the very start, before it paints.
  if (first && OWN_DARK) ownDark(true);
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => { if (first) apply(); }, { once: true });
  else if (first) apply();
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => apply());
  // Still for Android says its theme or the setting changed (dark-phone.js).
  globalThis.stillDarkApply = () => apply();
  // Still says the setting changed (StillPageChild, on its message).
  window.addEventListener("still-dark-changed", (event) => { if (event.isTrusted) apply(); });
})();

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

  let on = null; // the colours the page is darkened in, while it is
  const themeFor = (colors) => ({
    brightness: 100, contrast: 100, sepia: 0,
    darkSchemeBackgroundColor: colors.bg, darkSchemeTextColor: colors.text
  });
  async function darken(colors) {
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
      console.error("Still could not darken this page", error);
    }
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
    if (darkAlready()) { guard.remove(); return; }
    await darken(colors);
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

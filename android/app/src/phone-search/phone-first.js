// Runs in the page's head, before anything is drawn (phone.js comes last): the
// theme and the clock's height as of last time, and no start page on the way to
// a search, so opening or refreshing one never flashes another page.
"use strict";
(() => {
  const root = document.documentElement;
  const kept = (key) => { try { return JSON.parse(localStorage.getItem(key) || "null"); } catch { return null; } };
  root.dataset.phone = "true";
  root.dataset.theme = root.dataset.stillTheme = kept("still-theme-name") || "oled";
  root.style.setProperty("--clock", `${kept("still-clock") ?? 40}px`);
  if (!new URLSearchParams(location.search).get("q")) return;
  root.setAttribute("data-coming", "");
  // Until the page turns to its results; back on the start page later, that shows as ever.
  const come = () => { root.removeAttribute("data-coming"); turned.disconnect(); };
  const turned = new MutationObserver(come);
  turned.observe(root, { attributeFilter: ["data-view"] });
  setTimeout(come, 4000);
})();

// Dark pages on the phone. The page darkening itself is desktop Still's
// (dark-pages.js with Dark Reader, copied in at build time); this answers
// its question the phone's way. The app tells the background script its
// theme (background.js), which hands it to every page before anything else
// runs (globalThis.stillDarkState), and here a change reaches open pages.
"use strict";
(() => {
  const own = () => globalThis.stillDarkState
    || { mode: matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : null, off: false };
  globalThis.stillDarkAnswer = own;
  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes.dark) return;
    globalThis.stillDarkState = changes.dark.newValue || null;
    globalThis.stillDarkApply?.();
  });
})();

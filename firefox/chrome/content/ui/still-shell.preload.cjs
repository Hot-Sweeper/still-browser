// Runs before the page of a window that still-shell.cjs follows (firstLook, keepZoom), beside the
// app's own preload: it puts the person's zoom and theme there before anything is drawn. The page
// gets nothing from here. A window nobody follows (a sign-in) is left alone.
'use strict';
const { ipcRenderer, webFrame } = require('electron');

const now = window === window.top ? ipcRenderer.sendSync('still-shell:start') : null;
if (now?.zoom) webFrame.setZoomFactor(now.zoom);
ipcRenderer.on('still-shell:zoom', (_e, factor) => webFrame.setZoomFactor(factor));
if (now) {
  const KEY = 'still-theme', known = ['system', 'light', 'dark', 'oled'];
  let choice = now.theme;
  try {
    // Where the kit reads it (StillUI.theme), so both say the same from the start.
    if (known.includes(choice)) { if (localStorage.getItem(KEY) !== choice) localStorage.setItem(KEY, choice); } else choice = localStorage.getItem(KEY);
  } catch { /* a page without a storage */ }
  if (known.includes(choice)) {
    const theme = choice !== 'system' ? choice : matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    const paint = () => { if (document.documentElement) document.documentElement.dataset.stillTheme = theme; return !!document.documentElement; };
    // As the parser makes <html>, before a frame can be drawn; the kit takes over from there.
    if (!paint()) { const seen = new MutationObserver(() => { if (paint()) seen.disconnect(); }); seen.observe(document, { childList: true }); }
  }
}

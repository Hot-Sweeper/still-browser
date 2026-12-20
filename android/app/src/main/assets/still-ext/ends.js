// The page's ends, for Still's stretch (ui/Browser.kt): as a finger touches
// down, can anything under it still scroll up, or down? At an end, pulling on
// further stretches the page the way every Android app does, and it springs
// back. Runs on web pages (manifest content script) and on Still Search.
"use strict";
(() => {
  if (window.top !== window) return;
  const scrolls = (node) => {
    const style = getComputedStyle(node);
    return /(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 1;
  };
  document.addEventListener("touchstart", (event) => {
    if (event.touches.length !== 1) return;
    if ((window.visualViewport?.scale || 1) > 1.02) {
      browser.runtime.sendNativeMessage("still", { type: "ends", top: false, bottom: false }).catch(() => {});
      return;
    }
    // Still Search results own the pull down at the top (pull-to-search).
    let top = !(document.documentElement.dataset.phone && document.documentElement.dataset.view === "results");
    let bottom = true;
    for (let node = event.target; node && node.nodeType === 1; node = node.parentElement) {
      if (node === document.body || node === document.documentElement || !scrolls(node)) continue;
      if (node.scrollTop > 0) top = false;
      if (node.scrollTop + node.clientHeight < node.scrollHeight - 1) bottom = false;
    }
    const doc = document.scrollingElement || document.documentElement;
    if (doc) {
      if (doc.scrollTop > 0) top = false;
      if (doc.scrollTop + window.innerHeight < doc.scrollHeight - 1) bottom = false;
    }
    browser.runtime.sendNativeMessage("still", { type: "ends", top, bottom }).catch(() => {});
  }, { passive: true, capture: true });
})();

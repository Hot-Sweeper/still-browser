// Reading progress for the slot: how far down a long page you are (0 to 1).
// Only pages with at least one and a half screens to read count, as on desktop.
"use strict";
let last = -1;
let queued = false;

function measure() {
  queued = false;
  const doc = document.scrollingElement || document.documentElement;
  if (!doc) return;
  const height = doc.scrollHeight;
  const view = window.innerHeight;
  const p = height >= view * 1.5 ? Math.min(1, Math.max(0, window.scrollY / (height - view))) : 0;
  if (Math.abs(p - last) < 0.01 && (p === 0) === (last === 0)) return;
  last = p;
  browser.runtime.sendNativeMessage("still", { type: "read", p }).catch(() => {});
}

function soon() {
  if (queued) return;
  queued = true;
  setTimeout(measure, 150);
}

window.addEventListener("scroll", soon, { passive: true });
window.addEventListener("resize", soon, { passive: true });
window.addEventListener("load", soon);
measure();

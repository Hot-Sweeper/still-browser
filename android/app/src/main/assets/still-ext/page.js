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

// Does the page keep its own tab bar along the bottom (YouTube's Home,
// Shorts, Subscriptions...)? Then Still's bar tucks into its small pill on
// this page, so two bars never stack. A bar here is a fixed or sticky box
// across (nearly) the whole width, 36 to 110 px tall, at the bottom of the
// view. Single-page sites draw theirs late and keep it across pages, so it
// is looked for again after load and whenever the address changes.
let footer = null;
function bottomBar() {
  const w = window.innerWidth, h = window.innerHeight;
  for (const x of [w * 0.25, w * 0.5, w * 0.75]) {
    for (const y of [h - 6, h - 24, h - 48]) {
      for (let node = document.elementFromPoint(x, y); node && node !== document.body && node !== document.documentElement; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.position !== "fixed" && style.position !== "sticky") continue;
        const box = node.getBoundingClientRect();
        if (box.width >= w * 0.9 && box.height >= 36 && box.height <= 110 && box.bottom >= h - 4) return true;
        break;
      }
    }
  }
  return false;
}
function checkFooter() {
  const on = bottomBar();
  if (on === footer) return;
  footer = on;
  browser.runtime.sendNativeMessage("still", { type: "footer", on }).catch(() => {});
}
let address = location.href;
for (const ms of [0, 1200, 3500]) setTimeout(checkFooter, ms);
setInterval(() => {
  if (location.href === address) return;
  address = location.href;
  for (const ms of [300, 1500]) setTimeout(checkFooter, ms);
}, 1000);
window.addEventListener("resize", () => setTimeout(checkFooter, 300), { passive: true });

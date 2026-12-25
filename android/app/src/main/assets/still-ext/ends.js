// The page's ends, for Still's stretch (ui/Browser.kt): as a finger touches
// down, can anything under it still scroll up, or down? At an end, pulling on
// further stretches the page the way every Android app does, and it springs
// back. Runs on web pages (manifest content script) and on Still Search.
//
// And the page's top, for the clock (ui/PageView.kt): a page that scrolls goes up
// behind it, unless something of the page stays up there (a header, a dialog),
// which the clock would cover.
"use strict";
(() => {
  if (window.top !== window) return;
  const scrolls = (node) => {
    const style = getComputedStyle(node);
    return /(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 1;
  };

  // The clock's share of the screen, in the page's own pixels, and a little more.
  const CLOCK = 56;
  const standing = () => {
    const w = window.innerWidth;
    for (const y of [4, CLOCK / 2, CLOCK - 6]) for (const x of [0.06, 0.28, 0.5, 0.72, 0.94]) {
      for (let node = document.elementFromPoint(w * x, y); node && node.nodeType === 1; node = node.parentElement) {
        const { position, top } = getComputedStyle(node);
        if (position !== "fixed" && position !== "sticky") continue;
        const box = node.getBoundingClientRect();
        // A thin line along the edge (how far you have read) may lie under the clock.
        if (box.height < 8) continue;
        if (position === "sticky") {
          // One that sticks to the bottom, or has not come to its place yet, is on its way past.
          if (top === "auto" || (scroller().scrollTop > 1 && box.top > (parseFloat(top) || 0) + 1)) continue;
        }
        return true;
      }
    }
    return false;
  };
  const scroller = () => document.scrollingElement || document.documentElement;
  let said = "";
  let fresh = true;
  let stood = false;
  // A header that steps away while you read (Still Search's field, many sites): such a
  // page goes up behind the clock too, and comes down again whenever the header is back.
  let leaves = false;
  let went = false;
  let runs = false;
  // Still Search keeps clear of the clock by itself (phone.css).
  const own = location.protocol === "moz-extension:";
  const tell = () => {
    if (own) return;
    const doc = scroller();
    if (!doc || document.fullscreenElement) return;
    const head = standing();
    const y = doc.scrollTop;
    // A page held still for a moment (a picture opened over it) has not become a short one.
    if (!leaves || getComputedStyle(doc).overflowY !== "hidden") {
      runs = doc.scrollHeight > doc.clientHeight + 1 && getComputedStyle(doc).overflowY !== "hidden";
    }
    if (head) stood = true;
    else if (stood && runs && y > CLOCK) leaves = true;
    const under = runs && (!head || leaves);
    // Whether it goes up at all is settled at its top, or by its header leaving; else only a header coming or going counts.
    const settled = y <= 1 || leaves;
    // While something holds such a page down (a picture opened over it), look again now and then: closing it may say nothing.
    if (y <= 1) went = under;
    if (head && (leaves || went) && y > 1) soon(350);
    const word = `${head} ${leaves} ${settled ? under : ""}`;
    if (!fresh && word === said) return;
    said = word;
    browser.runtime.sendNativeMessage("still", { type: "top", under, head, y, settled, fresh, leaves }).catch(() => { said = ""; fresh = true; });
    fresh = false;
  };
  let waiting = 0;
  const soon = (ms) => { if (!waiting) waiting = setTimeout(() => { waiting = 0; tell(); }, ms); };
  tell();
  for (const ms of [500, 1500, 4000]) setTimeout(tell, ms);
  addEventListener("load", () => soon(60));
  addEventListener("pageshow", (event) => { if (event.persisted) { fresh = true; tell(); } });
  addEventListener("scroll", () => soon(90), { passive: true, capture: true });
  addEventListener("resize", () => soon(120), { passive: true });
  // A header that slides away is only gone once it has arrived.
  document.addEventListener("transitionend", (event) => { if (event.propertyName === "transform" || event.propertyName === "top" || event.propertyName === "opacity") soon(30); }, { passive: true, capture: true });
  document.addEventListener("click", () => { for (const ms of [120, 500]) setTimeout(tell, ms); }, { passive: true, capture: true });

  document.addEventListener("touchstart", (event) => {
    if (scroller()?.scrollTop <= 1) tell();
    if (event.touches.length !== 1) return;
    if ((window.visualViewport?.scale || 1) > 1.02) {
      browser.runtime.sendNativeMessage("still", { type: "ends", top: false, bottom: false }).catch(() => {});
      return;
    }
    let top = true;
    let bottom = true;
    taken = false;
    for (let node = event.target; node && node.nodeType === 1; node = node.parentElement) {
      // A map or a drawing that keeps every finger for itself is never pulled.
      if (/^(none|pan-x|pinch-zoom|pan-up)$/.test(getComputedStyle(node).touchAction)) { top = bottom = false; break; }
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

  // Nor is a page that takes the finger once it moves (a game, a carousel, its own pull).
  let taken = false;
  addEventListener("touchmove", (event) => {
    if (taken || !event.defaultPrevented) return;
    taken = true;
    browser.runtime.sendNativeMessage("still", { type: "ends", top: false, bottom: false }).catch(() => {});
  }, { passive: true });
})();

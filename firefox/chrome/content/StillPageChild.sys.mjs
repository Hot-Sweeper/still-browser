// Runs in each tab's top-level page. Reports when a new page is ready to be
// shown (for the back/forward slide) and when the Ctrl+Alt dock chord is held,
// how far the page is scrolled, and which other sites hovered links lead to.
// It reads no page text or form content.
import { localize } from "resource://still/StillWords.sys.mjs";

export class StillPageChild extends JSWindowActorChild {
  // The page's own background colour, so Still can paint it behind the page
  // (window resizing, edge bumps) instead of Firefox's grey.
  reportColor() {
    try {
      const win = this.contentWindow;
      const doc = this.document;
      if (!win || !doc?.documentElement) return;
      const transparent = (color) => !color || color === "transparent" || /rgba\([^)]*,\s*0\)$/.test(color);
      let color = win.getComputedStyle(doc.documentElement).backgroundColor;
      if (transparent(color) && doc.body) color = win.getComputedStyle(doc.body).backgroundColor;
      if (transparent(color)) {
        const scheme = win.getComputedStyle(doc.documentElement).colorScheme || "";
        const dark = scheme.includes("dark") && win.matchMedia("(prefers-color-scheme: dark)").matches;
        color = dark ? "rgb(28, 27, 34)" : "rgb(255, 255, 255)";
      }
      if (color !== this.lastColor) {
        this.lastColor = color;
        this.sendAsyncMessage("Still:PageColor", { color });
      }
    } catch {}
  }

  // Still's start page asks for site icons for its results. Requests from any
  // other page are ignored (they could otherwise probe your history).
  async answerFavicons(event) {
    const principal = this.document?.nodePrincipal;
    if (principal?.addonId !== "still-prototype@tim.local") return;
    let list;
    try { list = JSON.parse(String(event.detail)); } catch { return; }
    if (!Array.isArray(list)) return;
    const urls = list.filter(url => typeof url === "string").slice(0, 80);
    let icons = {};
    try { icons = await this.sendQuery("Still:Favicons", { urls }); } catch { return; }
    const win = this.contentWindow;
    if (!win) return;
    win.dispatchEvent(new win.CustomEvent("still-favicons", { detail: Cu.cloneInto(JSON.stringify(icons || {}), win) }));
  }

  // Dark pages (extension/dark-pages.js) asks, as a page starts, whether to
  // darken it: "dark" or "oled" while Still is dark and the feature is on,
  // and whether you keep this site bright. Answered at once, in the same
  // turn, so the page never shows white first. Says nothing a page could
  // not already tell from prefers-color-scheme, except dark against OLED.
  answerDark() {
    const win = this.contentWindow;
    if (!win) return;
    let mode = null;
    let off = false;
    try {
      // Website processes do not see Still's own prefs; the window shares
      // them instead (still-window.js: tellDarkPages).
      const shared = Services.cpmm.sharedData.get("still:dark-pages") || { on: true, oled: false, off: [] };
      // Still's own pages always follow the browser. The dark pages
      // preference only controls whether we recolour external sites.
      const own = this.document?.nodePrincipal?.addonId === "still-prototype@tim.local";
      if ((own || shared.on) && win.matchMedia("(prefers-color-scheme: dark)").matches) mode = shared.oled ? "oled" : "dark";
      const host = (this.document?.documentURIObject?.host || "").replace(/^www\./, "").toLowerCase();
      off = Boolean(host) && (shared.off || []).some((item) => host === item || host.endsWith(`.${item}`));
    } catch {}
    win.dispatchEvent(new win.CustomEvent("still-dark-answer", { detail: Cu.cloneInto(JSON.stringify({ mode, off }), win) }));
  }

  // How far down the page you have read, for the slot's fill. Only pages
  // with at least one and a half screens to read through count.
  queueProgress() {
    if (this.progressTimer) return;
    const win = this.contentWindow;
    if (!win) return;
    this.progressTimer = win.setTimeout(() => {
      this.progressTimer = 0;
      this.reportProgress();
    }, 150);
  }

  reportProgress() {
    try {
      if (!Services.prefs.getBoolPref("still.slots.progress", true)) return;
      const win = this.contentWindow;
      const root = this.document?.scrollingElement;
      if (!win || !root) return;
      const range = root.scrollHeight - win.innerHeight;
      const value = range > win.innerHeight * 1.5 ? Math.round(Math.min(1, Math.max(0, win.scrollY / range)) * 100) / 100 : 0;
      if (value === (this.lastProgress ?? 0)) return;
      this.lastProgress = value;
      this.sendAsyncMessage("Still:Progress", { value });
    } catch {}
  }

  // Hovering or pressing a link to another site opens a connection to it
  // (DNS, TCP and TLS) before the click completes, so the page starts loading
  // immediately. Nothing is requested; each site is connected once per page.
  preconnect(event, urgent = false) {
    if (urgent && event.button !== 0 && event.button !== 1) return;
    const link = event.target?.closest?.("a[href]");
    if (!link || (!urgent && link === this.lastLink)) return;
    this.lastLink = link;
    if (typeof link.href !== "string") return;
    let url;
    try { url = new URL(link.href); } catch { return; }
    if ((url.protocol !== "https:" && url.protocol !== "http:") || url.origin === this.contentWindow?.location.origin) return;
    this.connected ||= new Set();
    if (!urgent && (this.connected.has(url.origin) || this.connected.size >= 40)) return;
    this.connected.add(url.origin);
    this.sendAsyncMessage("Still:Preconnect", { url: `${url.origin}/`, urgent });
  }

  receiveMessage(message) {
    // The dark pages setting, a site kept bright or the theme changed.
    if (message.name === "Still:DarkChanged") {
      const win = this.contentWindow;
      win?.dispatchEvent(new win.Event("still-dark-changed"));
      return null;
    }
    if (message.name === "Still:Color") {
      this.lastColor = null;
      this.reportColor();
      return { color: this.lastColor, events: this.events || 0 };
    }
    return null;
  }

  // Check once when a stroke first turns horizontal. Keep the whole stroke
  // with its original owner, even at the end of a carousel or a code block.
  pageOwnsSwipe(target) {
    const win = this.contentWindow;
    if (this.document.fullscreenElement || win.visualViewport?.scale > 1) return true;
    for (let node = target; node?.nodeType === 1; node = node.parentElement || node.getRootNode().host) {
      if (node.isContentEditable || node.matches("input, textarea, select, video, audio, canvas, [role=slider], [role=scrollbar], [draggable=true], [aria-roledescription=carousel], #lightbox")) return true;
      const style = win.getComputedStyle(node);
      if (style.touchAction === "none" || style.touchAction.startsWith("pan-y") || style.overscrollBehaviorX !== "auto") return true;
      if (node.scrollWidth > node.clientWidth + 2 && (node === this.document.scrollingElement || /auto|scroll/.test(style.overflowX))) return true;
    }
    return false;
  }

  updateSwipe(g, event) {
    if (g.blocked) return;
    if (event.defaultPrevented) {
      if (g.active) this.sendAsyncMessage("Still:Swipe", { phase: "cancel", x: 0 });
      g.blocked = true;
      return;
    }
    if (!g.active) {
      if (Math.hypot(g.x, g.y) < 12) return;
      if (Math.abs(g.x) < Math.abs(g.y) * 1.6 || this.pageOwnsSwipe(g.target)) {
        g.blocked = true;
        return;
      }
      g.active = true;
      g.origin = Math.sign(g.x) * 12;
    }
    this.sendAsyncMessage("Still:Swipe", { phase: g.pad ? "pad" : "touch", x: g.x - g.origin });
    // Touch is an absolute drag. Pad deltas accumulate in the window,
    // where a single stroke can cross the boundary between two pages.
    if (g.pad) g.origin = g.x;
  }

  // Two fingers must travel together. A pinch, a third finger, or a
  // second finger added after a pan leaves the whole gesture to the page.
  historyTouch(event) {
    const points = event.touches;
    if (event.type === "touchstart" && points.length === 2) {
      const first = this.finger;
      if (first?.active) this.sendAsyncMessage("Still:Swipe", { phase: "cancel", x: 0 });
      this.finger = null;
      const target = event.composedTarget || event.target;
      const blocked = !first || first.blocked || first.active || event.timeStamp - first.at > 220 ||
        this.pageOwnsSwipe(target) || this.pageOwnsSwipe(first.target);
      this.historyPair = { blocked, start: Array.from(points, t => ({ id: t.identifier, x: t.screenX, y: t.screenY })) };
      return;
    }
    const pair = this.historyPair;
    if (!pair) return;
    if (event.type === "touchcancel" || event.defaultPrevented || points.length > 2) pair.blocked = true;
    if (!pair.blocked && points.length === 2) {
      const [a, b] = pair.start.map(p => {
        const t = Array.from(points).find(touch => touch.identifier === p.id);
        return t && { x: t.screenX - p.x, y: t.screenY - p.y };
      });
      if (!a || !b || Math.hypot(a.x - b.x, a.y - b.y) > 60) pair.blocked = true;
      else {
        const y = (a.y + b.y) / 2;
        if (Math.abs(a.x + b.x) > Math.max(50, Math.abs(y) * 1.5)) pair.blocked = true;
        pair.direction = Math.min(Math.abs(a.y), Math.abs(b.y)) >= 60 && a.y * b.y > 0 ? Math.sign(y) : 0;
      }
    }
    if (!points.length) {
      this.historyPair = null;
      if (!pair.blocked && pair.direction) this.sendAsyncMessage("Still:HistorySwipe", { direction: pair.direction });
    }
  }

  pageTouch(event) {
    if (event.touches.length > 1 || this.historyPair) { this.historyTouch(event); return; }
    const g = this.finger;
    if (event.touches.length !== 1 || event.type === "touchcancel") {
      if (g?.active && !g.blocked) {
        this.sendAsyncMessage("Still:Swipe", { phase: event.type === "touchend" ? "end" : "cancel", x: 0 });
      }
      this.finger = null;
    } else if (event.type === "touchstart") {
      const t = event.touches[0];
      this.finger = { startX: t.screenX, startY: t.screenY, target: event.composedTarget || event.target,
        blocked: event.defaultPrevented, at: event.timeStamp };
    } else if (g && event.type === "touchmove") {
      if (!g.active && event.timeStamp - g.at > 450) g.blocked = true;
      g.x = g.startX - event.touches[0].screenX;
      g.y = event.touches[0].screenY - g.startY;
      this.updateSwipe(g, event);
    }
  }

  pageWheel(event) {
    if (this.browsingContext.parent || event.deltaMode !== 0 || event.ctrlKey || event.shiftKey || event.altKey || event.metaKey) return;
    if (!this.pad || event.timeStamp - this.pad.at > 140) {
      this.pad = { pad: true, x: 0, y: 0, target: event.composedTarget || event.target };
    }
    const g = this.pad;
    g.at = event.timeStamp;
    g.x += event.deltaX;
    g.y += event.deltaY;
    this.updateSwipe(g, event);
  }

  // Keep the host in Firefox's own strong element. Only shorten the
  // generic English certificate warning, never clock or portal instructions.
  certificateCopy(root) {
    const intro = root.querySelector('#error-intro[data-l10n-id="fp-certerror-intro"]');
    const host = intro?.querySelector("strong");
    if (!host) return;
    const set = (node, text) => {
      if (node?.nodeType === 3 && node.data !== text) node.data = text;
    };
    set(root.querySelector('#error-title[data-l10n-id="fp-certerror-body-title"]')?.firstChild, localize("Connection blocked"));
    const around = (node, sentence) => {
      const [before, after] = sentence.split("{site}");
      set(node.previousSibling, before);
      set(node.nextSibling, after);
    };
    around(host, localize("Still couldn’t verify {site}. Someone could be impersonating this site. Don’t enter passwords or payment details."));
    const sts = root.querySelector("#badStsCertExplanation :is(b, strong)");
    if (sts) around(sts, localize("{site} requires a secure connection (HSTS). You can’t add an exception."));
    const labels = {
      "fp-certerror-return-to-previous-page-recommended-button-2": localize("Go back"),
      "fp-certerror-advanced-button": localize("Show details"),
      "fp-certerror-hide-advanced-button": localize("Hide details"),
      // Firefox alone decides whether to render and enable this control.
      "fp-certerror-override-exception-button-2": localize("Connect anyway (risky)"),
      "fp-certerror-advanced-title": localize("Certificate details"),
    };
    for (const el of root.querySelectorAll("moz-button[data-l10n-id], h2[data-l10n-id]")) {
      const label = labels[el.dataset.l10nId];
      if (label) set(el.firstChild, label);
    }
  }

  // Fluent fills the card asynchronously and may translate it again. Change
  // only localized prose, leaving nested hostnames, links and controls intact.
  brandErrorPage() {
    const doc = this.document;
    if (!/^about:(neterror|certerror)(?:[?#]|$)/.test(doc.documentURI)) return;
    const roots = new Set([doc]);
    const brand = () => {
      for (const root of roots) {
        for (const card of root.querySelectorAll("net-error-card")) {
          if (card.shadowRoot) roots.add(card.shadowRoot);
        }
        for (const el of root.querySelectorAll("[data-l10n-id]")) {
          for (const node of el.childNodes) {
            if (node.nodeType === 3 && /\bFirefox\b/.test(node.data)) {
              node.data = node.data.replace(/\b(?:Mozilla )?Firefox\b/g, "Still");
            }
          }
        }
        if (doc.documentURI.startsWith("about:certerror") && /^en(-|$)/i.test(doc.documentElement.lang)) {
          this.certificateCopy(root);
        }
        observer.observe(root, { subtree: true, childList: true, characterData: true });
      }
    };
    const observer = new this.contentWindow.MutationObserver(brand);
    brand();
    doc.l10n?.ready.then(brand);
  }

  handleEvent(event) {
    if (event.type === "DOMContentLoaded" && event.target === this.document) this.brandErrorPage();
    // In a frame inside the page only the gestures count; colour, progress,
    // readiness and link hovers belong to the page itself.
    if (this.browsingContext?.parent && !["wheel", "keydown", "keyup", "still-dark-request"].includes(event.type)) return;
    this.events = (this.events || 0) + 1;
    switch (event.type) {
      case "DOMContentLoaded":
        if (event.target === this.document) {
          this.sendAsyncMessage("Still:PageReady", { kind: "dom" });
          this.reportColor();
        }
        break;
      case "load":
        // Many sites (YouTube) switch theme from script; check again later.
        this.reportColor();
        this.contentWindow?.setTimeout(() => this.reportColor(), 1500);
        break;
      case "pageshow":
        if (event.target === this.document) {
          this.sendAsyncMessage("Still:PageReady", { kind: "show", persisted: event.persisted });
          this.reportColor();
        }
        break;
      case "still-favicons-request":
        this.answerFavicons(event);
        break;
      case "still-dark-request":
        this.answerDark();
        break;
      case "keydown":
        if (event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey &&
            (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
          const field = event.composedTarget || event.target;
          if (event.isComposing || field?.isContentEditable ||
              field?.closest?.("input, textarea, select, [role=textbox], [role=slider], [role=spinbutton]")) break;
          event.preventDefault();
          if (!event.repeat) this.sendAsyncMessage("Still:Key", { action: event.key === "ArrowLeft" ? "previous" : "next" });
          break;
        }
        // Undo of a notice (still-window.js): after the page, and after a text with something to take back.
        if (event.ctrlKey && !event.altKey && !event.shiftKey && !event.repeat && event.key.toLowerCase() === "z") {
          const field = event.composedTarget || event.target;
          if (field?.isContentEditable || field?.editor?.canUndo) break;
          this.contentWindow?.setTimeout(() => {
            if (!event.defaultPrevented) this.sendAsyncMessage("Still:Key", { action: "undo" });
          }, 0);
          break;
        }
        if (event.key === "Escape" && !event.repeat) {
          // Checked after the page's own handlers: a page that uses Esc
          // (closing its own dialog) keeps it.
          this.contentWindow?.setTimeout(() => {
            if (!event.defaultPrevented) this.sendAsyncMessage("Still:Key", { action: "escape" });
          }, 0);
          break;
        }
        if (!event.metaKey && !event.shiftKey
            && ((event.key === "Alt" && event.ctrlKey) || (event.key === "Control" && event.altKey))) {
          this.sendAsyncMessage("Still:Key", { action: "dock-show" });
        }
        break;
      case "keyup":
        if (event.key === "Alt" || event.key === "Control") this.sendAsyncMessage("Still:Key", { action: "dock-release" });
        break;
      case "scroll":
        if (event.target === this.document) this.queueProgress();
        break;
      case "mouseover":
        this.preconnect(event, false);
        break;
      case "pointerdown":
        this.preconnect(event, true);
        break;
      case "touchstart":
      case "touchmove":
      case "touchend":
      case "touchcancel":
        this.pageTouch(event);
        break;
      case "wheel": {
        // Ctrl explicitly requests browser navigation, including over a
        // horizontal scroller or a frame. Send both axes before choosing.
        if (event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey && event.deltaMode === 0) {
          this.pad = null;
          this.sendAsyncMessage("Still:Pad", { x: event.deltaX, y: event.deltaY });
          break;
        }
        this.pageWheel(event);
        if (!event.ctrlKey || event.metaKey || !event.deltaY) break;
        // Native Ctrl+wheel is disabled in still.cfg. Keep this passive so
        // normal wheel scrolling stays on the compositor.
        // Lines and pages count as whole notches; pixel deltas (touchpads,
        // smooth wheels) add up until they make one.
        const now = event.timeStamp;
        if (now - (this.wheelAt || 0) > 220 || Math.sign(this.wheelSum || 0) !== Math.sign(event.deltaY)) this.wheelSum = 0;
        this.wheelAt = now;
        const notch = event.deltaMode === 0 ? event.deltaY / 100 : Math.sign(event.deltaY);
        this.wheelSum = (this.wheelSum || 0) + notch;
        while (Math.abs(this.wheelSum) >= 0.999) {
          const direction = Math.sign(this.wheelSum);
          this.wheelSum -= direction;
          this.sendAsyncMessage("Still:Wheel", { kind: event.altKey ? "dock" : "slots", direction });
        }
        break;
      }
    }
  }
}

// Runs in each tab's top-level page. Reports when a new page is ready to be
// shown (for the back/forward slide) and when the Ctrl+Alt dock chord is held,
// how far the page is scrolled, and which other sites hovered links lead to.
// It reads no page text or form content.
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
    let urls = [];
    try { urls = JSON.parse(String(event.detail || "[]")).filter((url) => typeof url === "string").slice(0, 80); } catch { return; }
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

  handleEvent(event) {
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
      case "wheel": {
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

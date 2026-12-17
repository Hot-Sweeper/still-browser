// Forwards page messages to the Still layer of the window that owns the tab.
const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, { StillShared: "resource://still/StillShared.sys.mjs" });

export class StillPageParent extends JSWindowActorParent {
  // Messages come from website processes, so only known shapes pass.
  receiveMessage(message) {
    const { name, data } = message;
    if (name === "Still:Favicons") {
      // Only Still's own extension page may ask; checked here in the parent.
      if (this.manager?.documentPrincipal?.addonId !== "still-prototype@tim.local") return {};
      const urls = Array.isArray(data?.urls) ? data.urls.filter((url) => /^https?:\/\//i.test(url)).slice(0, 80) : [];
      return lazy.StillShared.faviconsFor(urls, data.local === true);
    }
    if (name === "Still:Preconnect") { this.preconnect(data?.url, Boolean(data?.urgent)); return; }
    const valid = (name === "Still:PageReady")
      || (name === "Still:Key" && ["dock-show", "dock-release", "escape", "previous", "next"].includes(data?.action))
      || (name === "Still:Progress" && typeof data?.value === "number" && data.value >= 0 && data.value <= 1)
      || (name === "Still:HistorySwipe" && [1, -1].includes(data?.direction))
      || (name === "Still:Pad" && Number.isFinite(data?.x) && Number.isFinite(data?.y)
        && Math.abs(data.x) <= 10000 && Math.abs(data.y) <= 10000)
      || (name === "Still:Swipe" && ["pad", "touch", "end", "cancel"].includes(data?.phase)
        && Number.isFinite(data.x) && Math.abs(data.x) <= 100000)
      || (name === "Still:Wheel" && ["slots", "dock"].includes(data?.kind) && [1, -1].includes(data?.direction))
      || (name === "Still:PageColor" && /^rgba?\([\d.,\s]+\)$/.test(data?.color || ""));
    if (!valid) return;
    // Frames inside a page only send the gestures.
    if (this.browsingContext?.parent && name !== "Still:Wheel" && name !== "Still:Pad" && name !== "Still:Key") return;
    lazy.StillShared.pageMessage(this.browsingContext.top?.embedderElement, name, data);
  }

  // A hovered/pressed link's site: connect ahead (see StillPageChild.preconnect).
  // Same container and private state as the page, no request is sent.
  preconnect(spec, urgent = false) {
    if (typeof spec !== "string" || !/^https?:\/\/[^/?#\s]+\/$/i.test(spec)) return;
    if (!Services.prefs.getBoolPref("still.speed.preconnect", true)) return;
    const now = Date.now();
    if (!urgent && now - (this.lastPreconnect || 0) < 100) return;
    this.lastPreconnect = now;
    try {
      const uri = Services.io.newURI(spec);
      const { userContextId = 0, privateBrowsingId = 0 } = this.browsingContext?.originAttributes || {};
      const principal = Services.scriptSecurityManager.createContentPrincipal(uri, { userContextId, privateBrowsingId });
      Services.io.speculativeConnect(uri, principal, null, false);
    } catch {}
  }
}

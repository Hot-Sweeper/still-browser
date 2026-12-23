// Still's own pages (new tab, timer, editor) and what a pack changes on them.
// The actor exists only in the extension process (still.cfg), and this side
// answers only Still's own pages: no website and no other extension gets
// anything.
import { firstLook, startLook, startPages } from "resource://still/StillPacks.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  PlacesUtils: "resource://gre/modules/PlacesUtils.sys.mjs",
  StillShared: "resource://still/StillShared.sys.mjs"
});
const PAGES = 8;

async function sites() {
  const db = await lazy.PlacesUtils.promiseDBConnection();
  const rows = await db.executeCached(`SELECT url, title FROM moz_places WHERE hidden = 0 AND visit_count > 0
    AND (substr(url, 1, 8) = 'https://' OR substr(url, 1, 7) = 'http://') ORDER BY frecency DESC LIMIT 80`);
  const seen = new Set(), list = [];
  for (const row of rows) {
    const url = row.getResultByName("url");
    let parsed;
    try { parsed = new URL(url); } catch { continue; }
    const host = parsed.host.replace(/^www\./, "");
    if (seen.has(host)) continue;
    seen.add(host);
    list.push({ url: `${parsed.origin}/`, title: host });
    if (list.length === PAGES) break;
  }
  return list;
}
async function bookmarks() {
  const list = [];
  for (const mark of await lazy.PlacesUtils.bookmarks.getRecent(PAGES)) {
    if (/^https?:$/.test(mark.url.protocol)) list.push({ url: mark.url.href, title: mark.title || mark.url.host });
  }
  return list;
}

export class StillStartParent extends JSWindowActorParent {
  get own() {
    return this.manager?.documentPrincipal?.addonId === "still-prototype@tim.local";
  }
  async receiveMessage({ name, data }) {
    if (!this.own) return null;
    if (name === "Still:StartLook") { startPages.add(this); return firstLook(); }
    if (name === "Still:StartDrawn") { if (!this.browsingContext.parent) lazy.StillShared.pageMessage(this.browsingContext.embedderElement, name, null); return null; }
    // Room for a pack's module (still-slots.js), which lies over the page and is no part of it.
    if (name === "Still:StartRoom") return this.start ? this.slots?.room() ?? null : null;
    if (name === "Still:StartPlace") {
      const good = this.start && data && ["x", "y", "width"].every((key) => Number.isFinite(data[key]));
      this.told = this.slots; // the window it lies in, also when the page has gone
      this.told?.place(this.browsingContext.top.embedderElement, this.manager, good ? { x: data.x, y: data.y, width: data.width, free: data.free === true } : null);
      return null;
    }
    if (name === "Still:StartPages" && this.manager.documentURI?.filePath === "/newtab.html") {
      const { sections } = startLook();
      const [often, marked] = await Promise.all([sections.includes("sites") ? sites() : [], sections.includes("bookmarks") ? bookmarks() : []]);
      return { sites: often, bookmarks: marked, language: Services.prefs.getStringPref("still.language", "") || Services.locale.systemLocale };
    }
    return null;
  }
  get start() { return !this.browsingContext.parent && this.manager.documentURI?.filePath === "/newtab.html"; }
  get slots() { return this.browsingContext.topChromeWindow?.StillSlots; }
  room(room) {
    try { if (this.own && this.start) this.sendAsyncMessage("Still:StartRoom", room); } catch { startPages.delete(this); }
  }
  look() {
    try { if (this.own) this.sendAsyncMessage("Still:StartLook", startLook()); } catch { startPages.delete(this); }
  }
  didDestroy() {
    startPages.delete(this);
    try { this.told?.place(this.browsingContext?.top.embedderElement, this.manager, null); } catch { /* the window went first */ }
  }
}

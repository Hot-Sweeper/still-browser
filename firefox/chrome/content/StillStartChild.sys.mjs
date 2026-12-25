// Runs in the extension process, on Still's own pages only: puts a pack's
// colours, logo and font there, and the new tab page's picture and sections. Values are checked in the
// parent (StillPacks.sys.mjs, setStartLook); the page gets a stylesheet, a font Still wrote itself
// (StillFont.sys.mjs) and the names of its sections, nothing of the pack itself.
import { fontVars, wearFaces } from "resource://still/StillFont.sys.mjs";

const quoted = (url) => `url("${url}")`;
function css({ vars, logo, picture, veil, font }) {
  const rules = [];
  const names = Object.entries({ ...vars, ...fontVars(font) });
  if (names.length) rules.push(`:root { ${names.map(([name, value]) => `${name}: ${value} !important;`).join(" ")} }`);
  if (logo) {
    rules.push(`.st-search-mark { mask: ${quoted(logo)} center / contain no-repeat !important; background: currentColor !important; }`,
      ".st-search-mark > * { display: none !important; }",
      `.still-glyph { mask: ${quoted(logo)} center / contain no-repeat !important; }`);
  }
  if (picture) {
    const canvas = `color-mix(in srgb, var(--still-canvas) ${Math.round(veil * 100)}%, transparent)`;
    rules.push(`html[data-view="home"] { background: linear-gradient(${canvas}, ${canvas}), ${quoted(picture)} center / cover no-repeat fixed !important; }`,
      'html[data-view="home"] body { background: transparent !important; --still-muted: var(--still-picture-muted) !important; --muted: var(--still-picture-muted) !important; }');
  }
  return rules.join("\n");
}

export class StillStartChild extends JSWindowActorChild {
  get own() {
    return this.document?.nodePrincipal.addonId === "still-prototype@tim.local";
  }
  handleEvent({ type }) {
    if (!this.own) return;
    // Going, or kept for Back: nothing may lie over what comes next. Back again: the same room.
    if (type === "pagehide") { if (this.kept) this.sendAsyncMessage("Still:StartPlace", null); return; }
    if (type === "pageshow") { if (this.kept) { this.kept.again(); this.kept.say(); } return; }
    if (type === "DOMDocElementInserted") {
      // The first picture of the page is already the right one: its theme is there before its
      // stylesheets (newtab.js sets it too, but only at the end of the page: until then the kit's
      // colours are the light ones), and the page is read on only once the pack's look is here.
      const { document } = this;
      if (document.documentURIObject.filePath === "/newtab.html") {
        document.documentElement.dataset.stillTheme = this.contentWindow.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
      }
      // Tells the window once the page stands on the screen (still-window.js, beginEarly).
      const outside = this.docShell.chromeEventHandler, win = this.contentWindow;
      const drawn = ({ target }) => {
        if (target !== win && target !== document) return;
        outside.removeEventListener("MozAfterPaint", drawn, true);
        if (this.contentWindow === win) this.sendAsyncMessage("Still:StartDrawn");
      };
      if (!this.browsingContext.parent) outside.addEventListener("MozAfterPaint", drawn, true);
      document.blockParsing(this.sendQuery("Still:StartLook").then((look) => this.take(look)).catch(() => {}));
    } else if (type === "DOMContentLoaded") {
      if (this.look) this.sections(this.look);
      if (this.document.documentURIObject.filePath === "/newtab.html" && !this.browsingContext.parent) this.sendQuery("Still:StartRoom").then((room) => this.room(room)).catch(() => {});
    }
  }
  receiveMessage({ name, data }) {
    if (name === "Still:StartLook" && this.own) this.take(data);
    if (name === "Still:StartRoom" && this.own) this.room(data);
  }
  take(look) {
    if (!look || !this.contentWindow) return;
    this.look = look;
    wearFaces(this.contentWindow, look.font);
    this.draw(look);
    if (this.document.readyState !== "loading") this.sections(look);
  }
  draw(look) {
    const text = css(look);
    if (text === (this.sheet || "")) return;
    const utils = this.contentWindow.windowUtils;
    const uri = (part) => `data:text/css;charset=utf-8,${encodeURIComponent(part)}`;
    // Above Still's own black for these pages (OLED_SHEET in still-window.js).
    if (text) utils.loadSheetUsingURIString(uri(text), utils.USER_SHEET);
    if (this.sheet) utils.removeSheetUsingURIString(uri(this.sheet), utils.USER_SHEET);
    this.sheet = text;
  }
  /**
   * Keeps room under the search field for a pack's module, with "From the pack"
   * and its name over it, and tells the window where that is. The module itself is never in
   * this page. While you search or look at results there is no room.
   */
  room(room) {
    const doc = this.document, win = this.contentWindow, main = doc?.getElementById("page");
    if (!main || (!room && !this.kept)) return;
    if (!room) {
      this.kept.box.remove();
      for (const watch of this.kept.watches) watch.disconnect();
      this.kept = null;
      this.sendAsyncMessage("Still:StartPlace", null);
      return;
    }
    if (!this.kept) {
      const box = doc.createElement("section"), name = doc.createElement("h2"), space = doc.createElement("div");
      box.className = "start-module";
      box.append(name, space);
      main.append(box);
      let asked = false, said = "";
      const say = () => {
        asked = false;
        if (!this.kept) return;
        const { x, y, width } = space.getBoundingClientRect(), list = doc.getElementById("suggestions");
        const place = { x, y, width, free: doc.documentElement.dataset.view === "home" && (!list || list.hidden) };
        if (JSON.stringify(place) === said) return;
        said = JSON.stringify(place);
        this.sendAsyncMessage("Still:StartPlace", place);
      };
      const soon = () => { if (!asked) { asked = true; win.requestAnimationFrame(say); } };
      const seen = new win.MutationObserver(say), size = new win.ResizeObserver(soon);
      seen.observe(doc.documentElement, { attributes: true, attributeFilter: ["data-view"] });
      if (doc.getElementById("suggestions")) seen.observe(doc.getElementById("suggestions"), { attributes: true, attributeFilter: ["hidden"] });
      for (const node of [main, space, doc.documentElement]) size.observe(node);
      win.addEventListener("scroll", soon, { capture: true, passive: true });
      this.kept = { box, name, space, watches: [seen, size], say, soon, again: () => { said = ""; } };
    }
    this.kept.name.textContent = room.title;
    this.kept.space.style.height = `${Math.max(0, Math.min(260, Number(room.height) || 0))}px`;
    this.kept.again(); // asked, so it answers, also when nothing moved (its tab may lie in another window now)
    this.kept.soon();
  }
  async sections({ sections }) {
    if (this.document.documentURIObject.filePath !== "/newtab.html") return;
    const names = sections.join(" ");
    // As the page comes: nothing to say.
    if (!this.told && names === "brand search") return;
    this.told = true;
    const pages = sections.some((name) => name === "sites" || name === "bookmarks") ? await this.sendQuery("Still:StartPages").catch(() => null) : null;
    const win = this.contentWindow;
    if (!win) return;
    win.dispatchEvent(new win.CustomEvent("still-sections", { detail: JSON.stringify({ sections, ...pages }) }));
  }
}

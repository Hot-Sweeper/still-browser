// Runs in the extension process, on Still's own pages only: puts a pack's
// colours and logo there, and the new tab page's picture and sections. Values are checked in the
// parent (StillPacks.sys.mjs, setStartLook); the page gets a stylesheet and
// the names of its sections, nothing of the pack itself.
let known = null; // the look as last heard, so a new tab never flashes

const quoted = (url) => `url("${url}")`;
function css({ vars, logo, picture, veil }) {
  const rules = [];
  const names = Object.entries(vars);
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
    if (type === "DOMDocElementInserted") {
      if (known) this.draw(known);
      this.sendQuery("Still:StartLook").then((look) => this.take(look)).catch(() => {});
    } else if (type === "DOMContentLoaded" && known) this.sections(known);
  }
  receiveMessage({ name, data }) {
    if (name === "Still:StartLook" && this.own) this.take(data);
  }
  take(look) {
    if (!look || !this.contentWindow) return;
    known = look;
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

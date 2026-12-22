// Which link a page has under the pointer, or in focus (slot-guard-firefox.sys.mjs).
//
// Firefox tells the window the address of a link without the page it came from. While a pack's
// module is in the window that is not enough: the module could name an address of its own over
// somebody else's page. So the window asks the page itself, and this answers. It reads one
// address, changes nothing, and runs only when asked.

/** { url }: that link's address as Firefox shows it, "" for none; { inside }: it lies in that frame. */
export function linkIn(doc, kind) {
  let at = null;
  for (let root = doc; root;) {
    const next = kind === "hover" ? [...root.querySelectorAll(":hover")].at(-1) : root.activeElement;
    if (!next || next === at) break;
    at = next;
    root = at.openOrClosedShadowRoot;
  }
  if (at?.browsingContext) return { inside: at.browsingContext.id };
  for (let node = at; node; node = node.flattenedTreeParentNode) {
    if (node.nodeType !== 1 || !node.matches(":any-link")) continue;
    try {
      const href = node.getAttribute("href") ?? node.getAttributeNS("http://www.w3.org/1999/xlink", "href");
      return { url: Services.io.createExposableURI(Services.io.newURI(href, doc.characterSet, node.baseURIObject)).displaySpec };
    } catch { return { url: "" }; }
  }
  return { url: "" };
}

export class StillSlotLinkChild extends JSWindowActorChild {
  receiveMessage({ name, data }) { return name === "link" && this.document ? linkIn(this.document, data) : { url: "" }; }
}

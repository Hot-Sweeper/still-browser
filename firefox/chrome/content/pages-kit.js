"use strict";

// What the shared kit needs before it loads in a page of the browser itself.
// This page (pages.html: Settings and Packs) has the browser's own rights, so
// three things a normal page may do are closed off here.
(() => {
  // 1. Markup. Firefox cleans innerHTML in its own pages and drops form
  // controls. The kit's markup still goes through that cleaning; only then do
  // the three controls it uses become real, with the attributes that survived.
  const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, "innerHTML");
  const CONTROLS = ["button", "input", "output"];
  const NEVER = /^(on|form|src|href|popover|command|data-control$)/i;
  function set(markup) {
    const target = this instanceof HTMLTemplateElement ? this.content : this;
    const inert = String(markup).replace(/<button\b/g, '<span data-control="button"')
      .replace(/<output\b/g, '<span data-control="output"')
      .replace(/<\/(button|output)>/g, "</span>")
      // The cleaning also drops a slider's step: it would only know whole numbers.
      .replace(/<input\b([^>]*)>/g, (all, rest) => `<span data-control="input" ${rest.replace(/ step="([\d.]+)"/, ' data-step="$1"')}></span>`);
    descriptor.set.call(this, inert);
    for (const node of target.querySelectorAll("span[data-control]")) {
      const tag = node.dataset.control;
      if (!CONTROLS.includes(tag)) continue;
      const control = document.createElement(tag);
      for (const { name, value } of node.attributes) if (!NEVER.test(name)) control.setAttribute(tag === "input" && name === "data-step" ? "step" : name, value);
      control.append(...node.childNodes);
      node.replaceWith(control);
    }
  }
  for (const type of [Element, HTMLTemplateElement]) {
    Object.defineProperty(type.prototype, "innerHTML", { ...descriptor, set });
  }

  // 2. A pack's files. Pictures are decoded in a sandboxed process, and a
  // pack's font is never opened: a font would be read here, in the browser.
  const { safePicture } = ChromeUtils.importESModule("resource://still/StillPacks.sys.mjs");
  window.createImageBitmap = async (blob) =>
    (await safePicture(new Uint8Array(await blob.arrayBuffer()), blob.type)).canvas.transferToImageBitmap();
  delete window.FontFace;
  window.FontFace = undefined;

  // 3. A page of the browser has no localStorage. What the kit keeps there
  // (the theme, the marketplace list) stays in memory; the theme is Still's
  // own setting (pages.js).
  const kept = new Map();
  Object.defineProperty(window, "localStorage", { value: {
    getItem: (key) => kept.get(key) ?? null,
    setItem: (key, value) => { kept.set(key, String(value)); },
    removeItem: (key) => { kept.delete(key); }
  } });
})();

"use strict";

// Firefox strips form controls from privileged innerHTML. Keep its sanitizer
// for the kit's markup, then create the two permitted controls as DOM nodes.
// This document contains only the shared Packs page.
(() => {
  const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, "innerHTML");
  function set(markup) {
    const target = this instanceof HTMLTemplateElement ? this.content : this;
    const inert = markup.replace(/<button\b/g, '<span data-control="button"')
      .replaceAll("</button>", "</span>")
      .replace(/<input\b([^>]*)>/g, '<span data-control="input" $1></span>');
    descriptor.set.call(this, inert);
    for (const node of target.querySelectorAll("span[data-control]")) {
      const tag = node.dataset.control;
      if (tag !== "button" && tag !== "input") continue;
      const control = document.createElement(tag);
      for (const { name, value } of node.attributes) {
        if (/^(class|title|role|type|accept|multiple|hidden|disabled|min|max|step|value|tabindex|spellcheck|autocomplete|maxlength|aria-.*|data-(act|part|value))$/.test(name))
          control.setAttribute(name, value);
      }
      control.append(...node.childNodes);
      node.replaceWith(control);
    }
  }
  for (const type of [Element, HTMLTemplateElement]) {
    Object.defineProperty(type.prototype, "innerHTML", { ...descriptor, set });
  }
})();

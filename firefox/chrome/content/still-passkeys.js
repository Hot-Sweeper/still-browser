// Still's passkey sheet: asks before a site saves a passkey or signs in with
// one, and checks your Linux password when the site wants to know it is you.
// Opens centred at the top of the page, where Firefox's prompts open too.
// Loaded after still-window.js into each window. The browser side is
// StillPasskeyParent; the keys live in StillPasskeys.
(function stillPasskeys() {
  "use strict";
  if (window.StillPasskeyUI || !window.StillChrome) return;

  const { StillPasskeys } = ChromeUtils.importESModule("resource://still/StillPasskeys.sys.mjs");
  const HTML = "http://www.w3.org/1999/xhtml";
  const SVG = "http://www.w3.org/2000/svg";

  function h(tag, props = {}, ...children) {
    const element = document.createElementNS(HTML, tag);
    for (const [key, value] of Object.entries(props)) {
      if (value === undefined || value === null || value === false) continue;
      if (key === "class") element.className = value;
      else if (key === "text") element.textContent = value;
      else if (key.startsWith("on")) element.addEventListener(key.slice(2), value);
      else element.setAttribute(key, value === true ? "" : String(value));
    }
    element.append(...children.filter(Boolean));
    return element;
  }

  function keyIcon() {
    const svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    for (const d of ["M8 11.5a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z", "M10.9 12.6 19.5 4", "M16.5 7l2.2 2.2", "M14.3 9.2l1.7 1.7"]) {
      const path = document.createElementNS(SVG, "path");
      path.setAttribute("d", d);
      svg.append(path);
    }
    return svg;
  }

  let current = null; // { browser, request, resolve, sheet }
  const queue = [];

  function finish(answer) {
    const open = current;
    if (!open) return;
    current = null;
    open.sheet.classList.remove("visible");
    const sheet = open.sheet;
    setTimeout(() => sheet.remove(), 160);
    try { open.focusBack?.focus?.(); } catch {}
    open.resolve(answer);
    const next = queue.shift();
    if (next) show(next);
  }

  function show(item) {
    const { browser, req, resolve } = item;
    const layer = document.getElementById("still-layer");
    if (!layer || !browser.isConnected) { resolve({ action: "cancel" }); return; }

    const site = req.rpId;
    const one = req.passkeys?.length === 1 ? req.passkeys[0] : null;
    const accountName = (p) => p.userName || p.displayName || "Account";
    const title = {
      create: `Save passkey for ${site}?`,
      get: `Sign in to ${site}`,
      none: `No passkey for ${site}`,
      exists: "Passkey already saved"
    }[req.kind];
    // One short line at most: the account.
    const line = { create: req.userName, get: one && accountName(one), none: "", exists: req.userName }[req.kind] || "";
    const lines = line ? [line] : [];

    const error = h("p", { class: "passkey-error", role: "alert" });
    let choice = req.passkeys?.[0]?.id || null;
    const list = req.kind === "get" && req.passkeys.length > 1 ? h("div", { class: "passkey-accounts", role: "radiogroup", "aria-label": "Passkeys" },
      ...req.passkeys.map((passkey, index) => {
        const row = h("button", { type: "button", class: "passkey-account", role: "radio", "aria-checked": index === 0 ? "true" : "false" },
          h("span", { class: "passkey-account-name", text: accountName(passkey) }));
        row.addEventListener("click", () => {
          choice = passkey.id;
          for (const other of row.parentNode.children) other.setAttribute("aria-checked", other === row ? "true" : "false");
          password?.focus();
        });
        return row;
      })) : null;

    const needsPassword = req.verify && (req.kind === "create" || req.kind === "get");
    const password = needsPassword ? h("input", { type: "password", class: "passkey-password", autocomplete: "off", spellcheck: "false",
      placeholder: "Computer password", "aria-label": "Computer password" }) : null;

    const primaryLabel = { create: "Save", get: "Sign in", none: "Use security key", exists: "OK" }[req.kind];
    const primary = h("button", { type: "button", class: "passkey-button primary", text: primaryLabel });
    const cancel = req.kind === "exists" ? null : h("button", { type: "button", class: "passkey-button", text: "Cancel" });
    const securityKey = req.kind === "create" || req.kind === "get"
      ? h("button", { type: "button", class: "passkey-link", text: "Security key" }) : null;

    const sheet = h("div", { id: "still-passkey-sheet", role: "dialog", "aria-modal": "true", "aria-labelledby": "still-passkey-title" },
      h("div", { class: "passkey-head" },
        h("span", { class: "passkey-icon" }, keyIcon()),
        h("div", { class: "passkey-copy" },
          h("h2", { id: "still-passkey-title", text: title }),
          ...lines.map((line) => h("p", { text: line })))),
      list,
      password,
      error,
      h("div", { class: "passkey-actions" }, securityKey, h("span", { class: "passkey-spacer" }), cancel, primary));

    let busy = false;
    async function confirm() {
      if (busy) return;
      if (req.kind === "none") { finish({ action: "fallback" }); return; }
      if (req.kind === "exists") { finish({ action: "cancel" }); return; }
      let verified = false;
      if (password) {
        if (!password.value) { error.textContent = "Enter your password"; password.focus(); return; }
        busy = true;
        sheet.classList.add("busy");
        primary.disabled = true;
        verified = await StillPasskeys.verifyPassword(password.value);
        busy = false;
        sheet.classList.remove("busy");
        primary.disabled = false;
        if (current?.sheet !== sheet) return;
        if (!verified) {
          error.textContent = "Wrong password";
          password.select();
          password.focus();
          return;
        }
      }
      finish({ action: "confirm", id: choice, verified });
    }

    primary.addEventListener("click", confirm);
    cancel?.addEventListener("click", () => finish({ action: "cancel" }));
    securityKey?.addEventListener("click", () => finish({ action: "fallback" }));
    password?.addEventListener("input", () => { error.textContent = ""; });
    sheet.addEventListener("keydown", (event) => {
      if (event.key === "Escape") { event.preventDefault(); finish({ action: "cancel" }); }
      else if (event.key === "Enter" && !event.target.closest?.(".passkey-link, .passkey-button:not(.primary)")) { event.preventDefault(); confirm(); }
    });

    current = { browser, request: req.request, resolve, sheet, focusBack: document.activeElement };
    layer.append(sheet);
    window.requestAnimationFrame(() => sheet.classList.add("visible"));
    (password || primary).focus();
  }

  const api = {
    ask(browser, req) {
      return new Promise((resolve) => {
        const item = { browser, req, resolve };
        if (current) queue.push(item);
        else show(item);
      });
    },
    cancel(browser, request) {
      if (current?.browser === browser && current.request === request) finish({ action: "cancel" });
      for (let i = queue.length - 1; i >= 0; i--) {
        if (queue[i].browser === browser && queue[i].req.request === request) queue.splice(i, 1)[0].resolve({ action: "cancel" });
      }
    }
  };

  window.StillPasskeyUI = api;
  ChromeUtils.importESModule("resource://still/StillShared.sys.mjs").StillShared.setPasskeySheet(window, api);

  // Switching slots or leaving the page ends the request, as Firefox's own
  // prompts do.
  gBrowser.tabContainer.addEventListener("TabSelect", () => {
    if (current && current.browser !== gBrowser.selectedBrowser) finish({ action: "cancel" });
  });
  gBrowser.addTabsProgressListener({
    onLocationChange(browser, webProgress, request, location, flags) {
      if (!webProgress.isTopLevel || flags & Ci.nsIWebProgressListener.LOCATION_CHANGE_SAME_DOCUMENT) return;
      if (current?.browser === browser) finish({ action: "cancel" });
    }
  });
})();

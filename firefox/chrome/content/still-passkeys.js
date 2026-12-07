// Still's passkey line: one line at the top of the page ("Sign in to
// site", the account, Sign in) before a site saves a passkey or signs in
// with one. When the site wants to know it is you, a password field opens
// in the line and checks your Linux password.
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

  function icon(paths, extra = {}) {
    const svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", extra.viewBox || "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    for (const d of paths) {
      const path = document.createElementNS(SVG, "path");
      path.setAttribute("d", d);
      svg.append(path);
    }
    return svg;
  }
  const keyIcon = () => icon(["M8 11.5a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z", "M10.9 12.6 19.5 4", "M16.5 7l2.2 2.2", "M14.3 9.2l1.7 1.7"]);
  // A USB security key.
  const usbIcon = () => icon(["M9 3h6v6H9z", "M7 9h10v8a4 4 0 0 1-4 4h-2a4 4 0 0 1-4-4z", "M11 5.5v1", "M13 5.5v1"]);
  const chevron = () => icon(["M2.5 4 5 6.5 7.5 4"], { viewBox: "0 0 10 10" });

  // After the right password, Still trusts it is you for a few minutes,
  // the way sudo does, so signing in again does not ask again.
  const TRUST_MS = 5 * 60 * 1000;
  let trustedUntil = 0;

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

    const site = String(req.rpId || "").replace(/^www\./, "");
    const accountName = (p) => p.userName || p.displayName || "Account";
    // The title, with the site in bold.
    const [before, after] = {
      create: ["Save a passkey for ", ""],
      get: ["Sign in to ", ""],
      none: ["No passkey for ", ""],
      exists: ["Passkey already saved for ", ""]
    }[req.kind];
    const title = h("span", { class: "passkey-title", id: "still-passkey-title" }, before, h("b", { text: site }), after);

    // The account, as a quiet chip; a menu when there are several.
    let choice = req.passkeys?.[0]?.id || null;
    let account = null, menu = null;
    const several = req.kind === "get" && req.passkeys.length > 1;
    const single = { create: req.userName, get: req.passkeys?.length === 1 && accountName(req.passkeys[0]), exists: req.userName }[req.kind];
    if (several) {
      const label = h("span", { text: accountName(req.passkeys[0]) });
      account = h("button", { type: "button", class: "passkey-account", "aria-haspopup": "true", "aria-expanded": "false", title: "Choose account" }, label, chevron());
      menu = h("div", { class: "passkey-menu", role: "radiogroup", "aria-label": "Accounts", hidden: true },
        ...req.passkeys.map((passkey, index) => {
          const row = h("button", { type: "button", role: "radio", "aria-checked": index === 0 ? "true" : "false", text: accountName(passkey) });
          row.addEventListener("click", () => {
            choice = passkey.id;
            label.textContent = accountName(passkey);
            for (const other of menu.children) other.setAttribute("aria-checked", other === row ? "true" : "false");
            toggleMenu(false);
            (password || primary).focus();
          });
          return row;
        }));
      account.addEventListener("click", () => toggleMenu(menu.hidden));
    } else if (single) {
      account = h("span", { class: "passkey-account", title: single }, h("span", { text: single }));
    }
    function toggleMenu(open) {
      if (!menu) return;
      menu.hidden = !open;
      account.setAttribute("aria-expanded", String(open));
      if (open) menu.querySelector('[aria-checked="true"]')?.focus();
    }

    // The password only when the site wants to know it is you, and not
    // again for a few minutes after it was right.
    const wantsVerify = req.verify && (req.kind === "create" || req.kind === "get");
    const trusted = wantsVerify && Date.now() < trustedUntil;
    const password = wantsVerify && !trusted ? h("input", { type: "password", class: "passkey-password", autocomplete: "off", spellcheck: "false",
      placeholder: "Your password", "aria-label": "Your computer password" }) : null;
    // Read out by screen readers; the field itself shows the error.
    const error = h("span", { class: "passkey-error visually-hidden", role: "alert" });

    const primaryLabel = { create: "Save", get: "Sign in", none: "Security key", exists: "OK" }[req.kind];
    const primary = h("button", { type: "button", class: "passkey-button primary", text: primaryLabel });
    const cancel = req.kind === "exists" ? null : h("button", { type: "button", class: "passkey-button passkey-cancel", text: "Not now" });
    const securityKey = req.kind === "create" || req.kind === "get"
      ? h("button", { type: "button", class: "passkey-button passkey-key", title: "Use a security key", "aria-label": "Use a security key" }, usbIcon()) : null;

    const sheet = h("div", { id: "still-passkey-sheet", role: "dialog", "aria-modal": "true", "aria-labelledby": "still-passkey-title" },
      h("span", { class: "passkey-icon" }, keyIcon()),
      title, account, menu, password, error, securityKey, cancel, primary);

    let busy = false;
    function wrong(message) {
      error.textContent = message;
      password.value = "";
      password.placeholder = message;
      password.classList.remove("wrong");
      void password.offsetWidth;
      password.classList.add("wrong");
      password.focus();
    }
    async function confirm() {
      if (busy) return;
      if (req.kind === "none") { finish({ action: "fallback" }); return; }
      if (req.kind === "exists") { finish({ action: "cancel" }); return; }
      let verified = trusted;
      if (password) {
        if (!password.value) { wrong("Your password"); return; }
        busy = true;
        primary.disabled = true;
        verified = await StillPasskeys.verifyPassword(password.value);
        busy = false;
        primary.disabled = false;
        if (current?.sheet !== sheet) return;
        if (!verified) { wrong("Wrong password"); return; }
        trustedUntil = Date.now() + TRUST_MS;
      }
      finish({ action: "confirm", id: choice, verified });
    }

    primary.addEventListener("click", confirm);
    cancel?.addEventListener("click", () => finish({ action: "cancel" }));
    securityKey?.addEventListener("click", () => finish({ action: "fallback" }));
    password?.addEventListener("input", () => { error.textContent = ""; password.classList.remove("wrong"); });
    sheet.toggleAttribute("data-fresh", !password);
    sheet.addEventListener("keydown", (event) => {
      if (event.key === "Tab") sheet.removeAttribute("data-fresh");
      if (event.key === "Escape") {
        event.preventDefault();
        if (menu && !menu.hidden) { toggleMenu(false); account.focus(); }
        else finish({ action: "cancel" });
      } else if (event.key === "Enter" && !event.target.closest?.(".passkey-account, .passkey-menu, .passkey-button:not(.primary)")) {
        event.preventDefault();
        confirm();
      }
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

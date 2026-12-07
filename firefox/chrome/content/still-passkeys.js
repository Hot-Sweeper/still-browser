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

  // `success` keeps the line a moment longer with a check ("Signed in"),
  // without making the site wait for it.
  function finish(answer, success) {
    const open = current;
    if (!open) return;
    current = null;
    const sheet = open.sheet;
    if (success) {
      sheet.classList.add("success");
      setTimeout(() => sheet.classList.remove("visible"), 650);
      setTimeout(() => sheet.remove(), 900);
    } else {
      sheet.classList.remove("visible");
      setTimeout(() => sheet.remove(), 180);
    }
    try { open.focusBack?.focus?.(); } catch {}
    open.resolve(answer);
    const next = queue.shift();
    if (next) show(next);
  }

  const checkIcon = () => icon(["M5 12.5 10 17l9-10"]);
  const arrowIcon = () => icon(["M5 12h13", "M13 7l5 5-5 5"]);
  const closeIcon = () => icon(["M7 7l10 10", "M17 7 7 17"]);

  function show(item) {
    const { browser, req, resolve } = item;
    const layer = document.getElementById("still-layer");
    if (!layer || !browser.isConnected) { resolve({ action: "cancel" }); return; }

    const site = String(req.rpId || "").replace(/^www\./, "");
    const accountName = (p) => p.userName || p.displayName || "Account";
    const choosing = req.kind === "create" || req.kind === "get";

    // One sentence: "Sign in to github.com as you@example.com".
    const lead = {
      create: "Save a passkey for ",
      get: "Sign in to ",
      none: "No passkey for ",
      exists: "Passkey already saved for "
    }[req.kind];
    const done = { create: "Saved for ", get: "Signed in to " }[req.kind] || lead;
    const leadText = document.createTextNode(lead);
    const title = h("span", { class: "passkey-title", id: "still-passkey-title" }, leadText, h("b", { text: site }));

    // The account, part of the sentence. A small menu holds the other
    // accounts and the security key.
    let choice = req.passkeys?.[0]?.id || null;
    const accounts = req.kind === "get" ? req.passkeys : [];
    const named = { create: req.userName, get: accounts[0] && accountName(accounts[0]), exists: req.userName }[req.kind] || "";
    const accountLabel = h("span", { class: "passkey-account-name", text: named });
    let account = null, menu = null;
    if (choosing) {
      account = h("button", { type: "button", class: "passkey-account", "aria-haspopup": "menu", "aria-expanded": "false",
        title: accounts.length > 1 ? "Choose account" : "More options" },
        named ? h("span", { class: "passkey-as", text: "as" }) : null, named ? accountLabel : null, chevron());
      const rows = accounts.length > 1 ? accounts.map((passkey, index) => {
        const row = h("button", { type: "button", role: "menuitemradio", "aria-checked": index === 0 ? "true" : "false" },
          h("span", { class: "passkey-menu-check" }, checkIcon()), h("span", { text: accountName(passkey) }));
        row.addEventListener("click", () => {
          choice = passkey.id;
          accountLabel.textContent = accountName(passkey);
          for (const other of menu.querySelectorAll("[role=menuitemradio]")) other.setAttribute("aria-checked", other === row ? "true" : "false");
          toggleMenu(false);
          (password || primary).focus();
        });
        return row;
      }) : [];
      const keyRow = h("button", { type: "button", role: "menuitem", class: "passkey-menu-key" },
        h("span", { class: "passkey-menu-check" }, usbIcon()), h("span", { text: "Use a security key" }));
      keyRow.addEventListener("click", () => { if (current?.sheet === sheet) finish({ action: "fallback" }); });
      menu = h("div", { class: "passkey-menu", role: "menu", "aria-label": "Options", hidden: true },
        ...rows, rows.length ? h("hr") : null, keyRow);
      account.addEventListener("click", () => toggleMenu(menu.hidden));
    } else if (named) {
      account = h("span", { class: "passkey-account static" }, h("span", { class: "passkey-as", text: "as" }), accountLabel);
    }
    function toggleMenu(open) {
      if (!menu) return;
      menu.hidden = !open;
      account.setAttribute("aria-expanded", String(open));
      if (open) (menu.querySelector('[aria-checked="true"]') || menu.querySelector("button"))?.focus();
    }

    // The password only when the site wants to know it is you, and not
    // again for a few minutes after it was right. Its arrow signs in.
    const wantsVerify = req.verify && choosing;
    const trusted = wantsVerify && Date.now() < trustedUntil;
    const password = wantsVerify && !trusted ? h("input", { type: "password", class: "passkey-password", autocomplete: "off", spellcheck: "false",
      placeholder: "Password", "aria-label": "Your computer password" }) : null;
    // Read out by screen readers; the field itself shows the error.
    const error = h("span", { class: "passkey-error visually-hidden", role: "alert" });

    const primaryLabel = { create: "Save", get: "Sign in", none: "Use a security key", exists: "OK" }[req.kind];
    const primary = password
      ? h("button", { type: "button", class: "passkey-button primary passkey-go", title: primaryLabel, "aria-label": primaryLabel }, arrowIcon())
      : h("button", { type: "button", class: "passkey-button primary", text: primaryLabel });
    const field = password ? h("span", { class: "passkey-field" }, password, primary) : null;
    const cancel = req.kind === "exists" ? null
      : h("button", { type: "button", class: "passkey-button passkey-cancel", title: "Not now (Esc)", "aria-label": "Not now" }, closeIcon());

    const badge = h("span", { class: "passkey-icon" }, keyIcon(), checkIcon());
    const sheet = h("div", { id: "still-passkey-sheet", role: "dialog", "aria-modal": "true", "aria-labelledby": "still-passkey-title" },
      badge, h("span", { class: "passkey-sentence" }, title, account), menu, field || primary, error, cancel);

    let busy = false;
    function wrong(message) {
      error.textContent = message;
      password.value = "";
      password.placeholder = message;
      field.classList.remove("wrong");
      void field.offsetWidth;
      field.classList.add("wrong");
      password.focus();
    }
    function succeed(verified) {
      leadText.textContent = done;
      finish({ action: "confirm", id: choice, verified }, true);
    }
    async function confirm() {
      if (busy || current?.sheet !== sheet) return;
      if (req.kind === "none") { finish({ action: "fallback" }); return; }
      if (req.kind === "exists") { finish({ action: "cancel" }); return; }
      if (!password) { succeed(trusted); return; }
      if (!password.value) { wrong("Password"); return; }
      busy = true;
      sheet.classList.add("busy");
      primary.disabled = true;
      const verified = await StillPasskeys.verifyPassword(password.value);
      busy = false;
      sheet.classList.remove("busy");
      primary.disabled = false;
      if (current?.sheet !== sheet) return;
      if (!verified) { wrong("Wrong password"); return; }
      trustedUntil = Date.now() + TRUST_MS;
      succeed(true);
    }

    primary.addEventListener("click", confirm);
    cancel?.addEventListener("click", () => { if (current?.sheet === sheet) finish({ action: "cancel" }); });
    password?.addEventListener("input", () => {
      error.textContent = "";
      field.classList.remove("wrong");
      field.classList.toggle("filled", Boolean(password.value));
    });
    sheet.toggleAttribute("data-fresh", !password);
    sheet.addEventListener("keydown", (event) => {
      if (event.key === "Tab") sheet.removeAttribute("data-fresh");
      if (event.key === "Escape") {
        event.preventDefault();
        if (menu && !menu.hidden) { toggleMenu(false); account.focus(); }
        else finish({ action: "cancel" });
      } else if (event.key === "Enter" && !event.target.closest?.(".passkey-account, .passkey-menu, .passkey-cancel")) {
        event.preventDefault();
        confirm();
      }
    });
    // A click anywhere else on the line closes the menu.
    sheet.addEventListener("pointerdown", (event) => {
      if (menu && !menu.hidden && !event.target.closest(".passkey-menu, .passkey-account")) toggleMenu(false);
    });

    current = { browser, request: req.request, resolve, sheet, focusBack: document.activeElement };
    // A line still saying "Signed in" makes way at once.
    document.getElementById("still-passkey-sheet")?.remove();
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

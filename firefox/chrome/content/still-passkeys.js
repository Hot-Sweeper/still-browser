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
  const { localize } = ChromeUtils.importESModule("resource://still/StillWords.sys.mjs");
  const HTML = "http://www.w3.org/1999/xhtml";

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

  const { iconNode } = ChromeUtils.importESModule("resource://still/StillIcons.sys.mjs");
  const icon = (name, className = "") => iconNode(document, name, { className });
  const keyIcon = () => icon("key");
  // A USB security key.
  const usbIcon = () => icon("security-key");
  const chevron = () => icon("chevron-down");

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

  const checkIcon = () => icon("check");
  const arrowIcon = () => icon("arrow-right");
  const closeIcon = () => icon("close");

  function show(item) {
    const { browser, req, resolve } = item;
    const layer = document.getElementById("still-layer");
    if (!layer || !browser.isConnected) { resolve({ action: "cancel" }); return; }

    const site = String(req.rpId || "").replace(/^www\./, "");
    const accountName = (p) => p.userName || p.displayName || localize("Account");
    const choosing = req.kind === "create" || req.kind === "get";

    // One sentence: "Sign in to github.com as you@example.com". The site stands out in it.
    const lead = {
      create: localize("Save a passkey for {site}"),
      get: localize("Sign in to {site}"),
      none: localize("No passkey for {site}"),
      unreadable: localize("Your passkeys could not be read. Nothing was changed."),
      exists: localize("Passkey already saved for {site}")
    }[req.kind];
    const done = { create: localize("Saved for {site}"), get: localize("Signed in to {site}") }[req.kind] || lead;
    const title = h("span", { class: "passkey-title", id: "still-passkey-title" });
    const say = (sentence) => {
      const [before, after] = sentence.split("{site}");
      title.replaceChildren(before, ...(after === undefined ? [] : [h("b", { text: site }), after]));
    };
    say(lead);

    // The account, part of the sentence. A small menu holds the other
    // accounts and the security key.
    let choice = req.passkeys?.[0]?.id || null;
    const accounts = req.kind === "get" ? req.passkeys : [];
    const named = { create: req.userName, get: accounts[0] && accountName(accounts[0]), exists: req.userName }[req.kind] || "";
    const accountLabel = h("span", { class: "passkey-account-name", text: named });
    let account = null, menu = null;
    if (choosing) {
      account = h("button", { type: "button", class: "passkey-account", "aria-haspopup": "menu", "aria-expanded": "false",
        title: localize(accounts.length > 1 ? "Choose account" : "More options") },
        named ? h("span", { class: "passkey-as", text: localize("as") }) : null, named ? accountLabel : null, chevron());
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
        h("span", { class: "passkey-menu-check" }, usbIcon()), h("span", { text: localize("Use a security key") }));
      keyRow.addEventListener("click", () => { if (current?.sheet === sheet) finish({ action: "fallback" }); });
      menu = h("div", { class: "passkey-menu", role: "menu", "aria-label": localize("Options"), hidden: true },
        ...rows, rows.length ? h("hr") : null, keyRow);
      account.addEventListener("click", () => toggleMenu(menu.hidden));
    } else if (named) {
      account = h("span", { class: "passkey-account static" }, h("span", { class: "passkey-as", text: localize("as") }), accountLabel);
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
      placeholder: localize("Password"), "aria-label": localize("Your computer password") }) : null;
    // Read out by screen readers; the field itself shows the error.
    const error = h("span", { class: "passkey-error visually-hidden", role: "alert" });

    const primaryLabel = { create: localize("Save"), get: localize("Sign in"), none: localize("Use a security key"), unreadable: localize("Use a security key"), exists: localize("OK") }[req.kind];
    const primary = password
      ? h("button", { type: "button", class: "passkey-button primary passkey-go", title: primaryLabel, "aria-label": primaryLabel }, arrowIcon())
      : h("button", { type: "button", class: "passkey-button primary", text: primaryLabel });
    const field = password ? h("span", { class: "passkey-field" }, password, primary) : null;
    const cancel = req.kind === "exists" ? null
      : h("button", { type: "button", class: "passkey-button passkey-cancel", title: localize("Not now (Esc)"), "aria-label": localize("Not now") }, closeIcon());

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
      say(done);
      finish({ action: "confirm", id: choice, verified }, true);
    }
    async function confirm() {
      if (busy || current?.sheet !== sheet) return;
      if (req.kind === "none" || req.kind === "unreadable") { finish({ action: "fallback" }); return; }
      if (req.kind === "exists") { finish({ action: "cancel" }); return; }
      if (!password) { succeed(trusted); return; }
      if (!password.value) { wrong(localize("Password")); return; }
      busy = true;
      sheet.classList.add("busy");
      primary.disabled = true;
      const verified = await StillPasskeys.verifyPassword(password.value);
      busy = false;
      sheet.classList.remove("busy");
      primary.disabled = false;
      if (current?.sheet !== sheet) return;
      if (!verified) { wrong(localize("Wrong password")); return; }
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

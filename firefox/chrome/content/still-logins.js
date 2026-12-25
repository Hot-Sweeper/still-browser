// Still's saved-login list: opens under a page's sign-in field in place of
// Firefox's login dropdown. Loaded after still-window.js into each window.
//
// It lists the logins saved for this site first, including other subdomains
// and related sites (a host's customer login and its servers), scrolls when
// there are more than fit, filters as you type a username, and can search
// every saved login. Picking one fills it through Firefox's login manager.
// Passwords are never read here: only the origin, username and dates are
// shown; the stored login goes to Firefox's own fill code unchanged.
//
// The page side is StillLoginChild/StillLoginParent.
(function stillLogins() {
  "use strict";
  if (window.StillLogins || !window.StillChrome) return;

  const { StillShared } = ChromeUtils.importESModule("resource://still/StillShared.sys.mjs");
  const { localize } = ChromeUtils.importESModule("resource://still/StillWords.sys.mjs");
  const HTML = "http://www.w3.org/1999/xhtml";
  const ROW_HEIGHT = 43;
  const VISIBLE_ROWS = 7;
  // Sites that share one account. A login saved for one is offered on the
  // others. Add your own in about:config: still.logins.related, groups
  // separated by ";" and sites by spaces ("example.com example-mail.net").
  const RELATED = [
    // webgo: customer login (login.webgo.de) and its hosting servers and
    // webmail (sNNN.goserver.host).
    ["webgo.de", "goserver.host"]
  ];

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
  const icon = (name) => iconNode(document, name);

  const ICON_SEARCH = "search";
  const ICON_NEXT = "chevron-right";
  const ICON_RETURN = "enter";
  const ICON_PERSON = "artist";
  const ICON_KEY = "key";

  // ------------------------------------------------------------ the logins

  function baseDomain(host) {
    try { return Services.eTLD.getBaseDomainFromHost(host); } catch { return host; }
  }

  function relatedGroups() {
    const groups = RELATED.map((group) => group.slice());
    try {
      const own = Services.prefs.getStringPref("still.logins.related", "");
      for (const part of own.split(";")) {
        const sites = part.trim().toLowerCase().split(/[\s,]+/).filter(Boolean);
        if (sites.length > 1) groups.push(sites);
      }
    } catch {}
    return groups;
  }

  function hostOf(origin) {
    try { return new URL(origin).host; } catch { return origin || ""; }
  }

  // How close a saved login is to the page: 3 same origin, 2 same site,
  // 1 related site, 0 other.
  function closeness(entry, page) {
    if (entry.origin === page.origin || entry.origin.replace(/^http:/, "https:") === page.origin) return 3;
    if (entry.base === page.base) return 2;
    return page.related.has(entry.base) ? 1 : 0;
  }

  async function loadLogins() {
    // With a primary password set and not yet entered, reading would prompt
    // on every sign-in field; ask only when you choose to unlock.
    if (!Services.logins.isLoggedIn) return null;
    const groups = relatedGroups();
    const all = await Services.logins.getAllLogins();
    return all.map((login) => {
      const host = hostOf(login.origin);
      const base = baseDomain(host.replace(/:\d+$/, ""));
      const aliases = groups.filter((group) => group.includes(base)).flat();
      return {
        login,
        guid: login.guid,
        origin: login.origin,
        host,
        base,
        username: login.username || "",
        used: Number(login.QueryInterface(Ci.nsILoginMetaInfo).timeLastUsed) || 0,
        // Searching "webgo" finds the goserver.host login too.
        words: `${login.username || ""} ${host} ${aliases.join(" ")} ${aliases.map((site) => site.split(".")[0]).join(" ")}`.toLowerCase()
      };
    });
  }

  // ---------------------------------------------------------------- the UI

  const layer = document.getElementById("still-layer");
  const search = h("input", {
    class: "login-search", type: "search", placeholder: localize("Search saved logins"), "aria-label": localize("Search saved logins"),
    autocomplete: "off", spellcheck: "false", "aria-controls": "still-login-list"
  });
  const count = h("small", { class: "login-count" });
  const head = h("label", { class: "login-head" }, h("span", { class: "login-head-icon" }, icon(ICON_SEARCH)), search, count);
  const list = h("div", { class: "login-list", id: "still-login-list", role: "listbox", "aria-label": localize("Saved logins") });
  const sheet = h("div", { class: "login-sheet", hidden: true, role: "dialog", "aria-label": localize("Saved logins") },
    head, list);
  layer?.append(sheet);

  const state = {
    actor: null,      // StillLoginParent of the focused field
    browser: null,
    field: null,      // { kind, id, rect, value, origin }
    page: null,       // { origin, host, base, related }
    entries: null,    // saved logins, or null while locked
    typed: false,     // a username was typed since the field got focus
    showAll: false,
    rows: [],         // what the list shows: { type, entry? }
    selected: -1,
    open: false,
    dismissed: false, // typing a password or pressing Esc closes pending suggestions
    quietUntil: 0     // just filled: the field's refocus does not reopen
  };

  function query() {
    const text = search.value.trim().toLowerCase();
    if (text) return { text, from: "search" };
    if (state.typed && state.field?.kind === "username" && state.field.value.trim()) {
      return { text: state.field.value.trim().toLowerCase(), from: "field" };
    }
    return { text: "", from: "" };
  }

  function buildRows() {
    const rows = [];
    if (!state.entries) {
      rows.push({ type: "unlock" });
      return rows;
    }
    const page = state.page;
    const { text } = query();
    const words = text.split(/\s+/).filter(Boolean);
    const matches = (entry) => words.every((word) => entry.words.includes(word));
    const scored = state.entries.map((entry) => ({ entry, near: closeness(entry, page) }))
      .sort((a, b) => b.near - a.near || b.entry.used - a.entry.used || a.entry.username.localeCompare(b.entry.username));
    const site = scored.filter((item) => item.near > 0 && matches(item.entry));
    const others = scored.filter((item) => item.near === 0 && matches(item.entry));
    if (site.length) {
      rows.push({ type: "label", text: localize("For {site}", { site: page.host }), site: true });
      for (const item of site) rows.push({ type: "login", entry: item.entry, near: item.near });
    } else if (!text && !state.showAll) {
      rows.push({ type: "empty", text: localize("No login saved for {site}", { site: page.name }) });
    }
    if (text || state.showAll) {
      if (others.length) {
        rows.push({ type: "label", text: localize(site.length ? "Other saved logins" : "Saved logins") });
        for (const item of others) rows.push({ type: "login", entry: item.entry, near: 0 });
      } else if (!site.length) {
        rows.push({ type: "empty", text: localize("No saved login matches “{text}”", { text }) });
      }
    } else if (others.length) {
      rows.push({ type: "more", text: state.entries.length === 1 ? localize("Show saved login") : localize("Show all {count} saved logins", { count: state.entries.length }) });
    }
    return rows;
  }

  function letterIcon(host) {
    return h("span", { class: "address-icon letter", text: (host.replace(/^www\./, "") || "·").charAt(0).toLocaleUpperCase() });
  }

  function siteIcon(origin, host) {
    if (!/^https?:/i.test(origin)) return letterIcon(host);
    const img = h("img", { class: "address-icon", alt: "", src: `page-icon:${origin}/` });
    img.addEventListener("error", () => img.replaceWith(letterIcon(host)), { once: true });
    return img;
  }

  function selectable(row) {
    return row && ["login", "more", "unlock"].includes(row.type);
  }

  function render(selectFirst = false) {
    state.rows = buildRows();
    state.selected = selectFirst ? state.rows.findIndex(selectable) : -1;
    const elements = state.rows.map((row, index) => {
      if (row.site) {
        return h("div", { class: "login-label site", role: "presentation" },
          siteIcon(state.page.origin, state.page.host), h("span", { text: row.text }));
      }
      if (row.type === "label") return h("div", { class: "login-label", role: "presentation", text: row.text });
      if (row.type === "empty") return h("div", { class: "login-empty", role: "presentation", text: row.text });
      const props = {
        class: `address-row login-row ${row.type}${index === state.selected ? " selected" : ""}`,
        role: "option", "aria-selected": index === state.selected ? "true" : "false", "data-index": index, tabindex: "-1"
      };
      if (row.type === "more") {
        return h("div", props, h("span", { class: "address-icon glyph" }, icon(ICON_KEY)),
          h("span", { class: "address-title", text: row.text }), h("span", { class: "login-next" }, icon(ICON_NEXT)));
      }
      if (row.type === "unlock") {
        return h("div", props, h("span", { class: "address-icon glyph" }, icon(ICON_KEY)),
          h("span", { class: "login-text" }, h("span", { class: "address-title", text: localize("Unlock saved logins") }),
            h("small", { text: localize("Asks for your primary password") })));
      }
      const { entry } = row;
      const where = row.near === 1 ? `${entry.host} · ${localize("related site")}` : entry.host;
      // Only exact matches can share the origin shown in the heading.
      const exact = entry.origin === state.page.origin;
      const name = entry.username || localize("Saved password");
      if (exact) {
        props.class += " exact";
        props["aria-label"] = `${name}, ${entry.host}`;
      }
      const mark = exact ? h("span", { class: "address-icon glyph" }, icon(entry.username ? ICON_PERSON : ICON_KEY))
        : siteIcon(entry.origin, entry.host);
      return h("div", props, mark,
        h("span", { class: "login-text" },
          h("span", { class: "address-title", text: name }),
          !exact && h("small", { text: where, title: entry.origin })),
        h("span", { class: "login-return" }, icon(ICON_RETURN)));
    });
    list.replaceChildren(...elements);
    const logins = state.rows.filter((row) => row.type === "login").length;
    // Keep a short site list compact. Longer lists and the full vault
    // have a pinned search field that stays put while filtering.
    head.hidden = !state.showAll && !search.value && document.activeElement !== search && logins < VISIBLE_ROWS;
    count.textContent = state.entries && (search.value.trim() || state.showAll) ? String(logins) : "";
    place();
    revealSelected();
  }

  function revealSelected() {
    if (state.selected < 0) { list.scrollTop = 0; return; }
    const indices = state.rows.map((row, index) => (selectable(row) ? index : -1)).filter((index) => index >= 0);
    // The first row brings its group's heading along; the last, the end.
    if (state.selected === indices[0]) list.scrollTop = 0;
    else if (state.selected === indices.at(-1)) list.scrollTop = list.scrollHeight;
    else list.querySelector(".login-row.selected")?.scrollIntoView({ block: "nearest" });
  }

  // Under the field, or above it when there is more room there.
  function place() {
    const rect = state.field?.rect;
    if (!rect) return;
    const x = rect.left - window.mozInnerScreenX;
    const y = rect.top - window.mozInnerScreenY;
    const viewW = window.innerWidth;
    const viewH = window.innerHeight;
    const width = Math.min(Math.max(rect.width, 340), 440, viewW - 16);
    const left = Math.round(Math.min(Math.max(8, x), viewW - width - 8));
    const below = viewH - (y + rect.height) - 12;
    const above = y - 12;
    const headerHeight = head.hidden ? 0 : 44;
    const want = headerHeight + 14 + Math.min(state.rows.length, VISIBLE_ROWS + 0.5) * ROW_HEIGHT;
    const down = below >= Math.min(want, 240) || below >= above;
    const room = Math.max(120, down ? below : above);
    const height = Math.min(want, room);
    sheet.style.width = `${width}px`;
    sheet.style.left = `${left}px`;
    sheet.style.maxHeight = `${Math.floor(height)}px`;
    list.style.maxHeight = `${Math.floor(height - headerHeight)}px`;
    if (down) { sheet.style.top = `${Math.round(y + rect.height + 4)}px`; sheet.style.bottom = ""; }
    else { sheet.style.top = ""; sheet.style.bottom = `${Math.round(viewH - y + 4)}px`; }
    sheet.toggleAttribute("above", !down);
  }

  function nativePopup() {
    return state.browser?.autoCompletePopup || document.getElementById("PopupAutoComplete");
  }

  function show() {
    // Firefox's dropdown offering a generated password keeps the field.
    const native = nativePopup();
    if (native && ["open", "showing"].includes(native.state)) {
      if (/generatedPassword/.test(native.getAttribute("resultstyles") || "")) return;
      native.closePopup();
    }
    render(state.field.reason === "key");
    // A site with no matches should not cover its sign-in button with a
    // shortcut to unrelated accounts. Click again or press Down to browse.
    if (state.field.reason === "focus" && state.rows[0]?.type === "empty") {
      hide({ keepField: true });
      return;
    }
    if (!state.open) {
      state.open = true;
      sheet.hidden = false;
      state.actor?.setOpen(true);
    }
  }

  function hide({ keepField = false } = {}) {
    if (state.open) {
      state.open = false;
      sheet.hidden = true;
      state.actor?.setOpen(false);
    }
    search.value = "";
    state.showAll = false;
    state.selected = -1;
    if (!keepField) {
      state.actor = null;
      state.browser = null;
      state.field = null;
    }
  }

  function move(step) {
    const indices = state.rows.map((row, index) => (selectable(row) ? index : -1)).filter((index) => index >= 0);
    if (!indices.length) return;
    let at = indices.indexOf(state.selected);
    if (Math.abs(step) > 1) at = Math.max(0, Math.min(indices.length - 1, (at < 0 ? 0 : at) + Math.sign(step) * VISIBLE_ROWS));
    else at = at < 0 ? (step > 0 ? 0 : indices.length - 1) : (at + step + indices.length) % indices.length;
    setSelected(indices[at]);
  }

  function setSelected(index) {
    if (index === state.selected) return;
    list.querySelector(".login-row.selected")?.classList.remove("selected");
    list.querySelector(`.login-row[data-index="${state.selected}"]`)?.setAttribute("aria-selected", "false");
    state.selected = index;
    const row = list.querySelector(`.login-row[data-index="${index}"]`);
    row?.classList.add("selected");
    row?.setAttribute("aria-selected", "true");
    revealSelected();
  }

  async function choose(index) {
    const row = state.rows[index];
    if (!row) return;
    if (row.type === "more") {
      state.showAll = true;
      render();
      search.focus();
      return;
    }
    if (row.type === "unlock") {
      try { state.entries = await loadAfterUnlock(); } catch {}
      if (state.open) render();
      return;
    }
    if (row.type !== "login") return;
    const { actor, field, browser } = state;
    hide();
    if (!actor || !field) return;
    state.quietUntil = Date.now() + 800;
    // Back to the page first (the search box may have had focus), then fill.
    browser?.focus();
    try { actor.fill(row.entry.login, field.fillFrom); } catch (error) { Cu.reportError(error); }
  }

  function toSearch(row) {
    search.value = query().text;
    render();
    setSelected(state.rows.findIndex((one) => one.entry === row.entry));
    search.focus();
  }

  async function loadAfterUnlock() {
    // Reading all logins asks for the primary password once.
    await Services.logins.getAllLogins();
    return loadLogins();
  }

  // ------------------------------------------------------- page messages

  async function onField(actor, field) {
    const browser = actor.browser;
    if (!browser || browser.ownerDocument !== document) return;
    const sameField = state.actor === actor && state.field?.id?.id === field.id?.id;
    // Focus can reach the next field before the previous blur timer runs.
    // Give that field its own list state, even in the same frame.
    if (state.open && (!sameField || field.reason === "focus")) hide();
    // Just filled (the fill types into the field) or just closed with Esc.
    if ((field.reason === "focus" || field.reason === "input") && Date.now() < state.quietUntil) {
      state.actor = actor; state.browser = browser; state.field = field; state.dismissed = true; state.typed = false;
      return;
    }
    if (!sameField || field.reason === "focus") {
      state.typed = false;
      state.dismissed = false;
      search.value = "";
      state.showAll = false;
    }
    if (field.reason === "input") state.typed = true;
    if (field.reason !== "focus") state.dismissed = false;
    state.actor = actor;
    state.browser = browser;
    state.field = field;
    const host = hostOf(field.origin);
    let name = host;
    try { name = new URL(field.origin).hostname; } catch {}
    state.page = { origin: field.origin, host, name, base: baseDomain(name), related: new Set() };
    for (const group of relatedGroups()) {
      if (group.includes(state.page.base)) for (const site of group) if (site !== state.page.base) state.page.related.add(site);
    }
    if (field.reason !== "input" || !state.entries) {
      try { state.entries = await loadLogins(); } catch (error) { Cu.reportError(error); state.entries = []; }
    }
    // Things may have moved on while the logins loaded.
    if (state.field !== field) return;
    // Nothing saved at all: Firefox's own dropdown (form history) stays.
    if (state.entries && !state.entries.length) { hide({ keepField: true }); return; }
    if (state.dismissed) return;
    show();
  }

  // Key messages come from the page's process, which a site could have taken
  // over. One counts only when the browser itself saw that key go to this page
  // just now, once for each press, and only while the page has the keyboard.
  const PRESS_MS = 2000;
  let presses = []; // { key, browser, at, stamp }
  window.addEventListener("keydown", (event) => {
    const browser = event.target;
    if (!event.isTrusted || browser !== document.activeElement || browser.localName !== "browser") return;
    // Firefox hands a key the page did not use back to the window: the same press.
    if (presses.some((press) => press.key === event.key && press.stamp === event.timeStamp)) return;
    presses = presses.filter((press) => Date.now() - press.at < PRESS_MS);
    presses.push({ key: event.key, browser, at: Date.now(), stamp: event.timeStamp });
  }, { capture: true, mozSystemGroup: true });

  function pressed(key) {
    const press = presses.find((one) => !one.used && one.key === key && one.browser === state.browser && Date.now() - one.at < PRESS_MS);
    if (press) press.used = true;
    return Boolean(press);
  }

  function onKey(actor, key) {
    if (actor !== state.actor || !state.open || document.activeElement !== state.browser || !pressed(key)) return;
    const row = state.rows[state.selected];
    // A login of another site is filled only by a key in Still's own window:
    // the list goes on in its search box, on the same row.
    if (key === "Enter" && row?.type === "login" && !row.near) { toSearch(row); return; }
    switch (key) {
      case "ArrowDown": move(1); break;
      case "ArrowUp": move(-1); break;
      case "PageDown": move(VISIBLE_ROWS); break;
      case "PageUp": move(-VISIBLE_ROWS); break;
      case "Enter": if (state.selected >= 0) choose(state.selected); else onDismiss(actor); break;
      case "Escape": onDismiss(actor); break;
    }
  }

  function onDismiss(actor) {
    if (actor !== state.actor) return;
    state.dismissed = true;
    hide({ keepField: true });
  }

  function onBlur(actor) {
    if (actor !== state.actor) return;
    const field = state.field;
    // Clicking into the search box moves focus out of the page; that is
    // not leaving the field.
    window.setTimeout(() => {
      if (actor !== state.actor || field !== state.field) return;
      if (sheet.contains(document.activeElement) && document.activeElement === search) return;
      hide();
    }, 0);
  }

  // Whether Firefox's own login dropdown may open (AutoCompleteParent).
  function allowNative(browser, results) {
    if (results.some((result) => result.style === "generatedPassword")) {
      if (state.browser === browser) hide({ keepField: true });
      return true;
    }
    // Still's list owns this field while it has logins to offer.
    return !(state.browser === browser && state.field && state.entries?.length !== 0);
  }

  // ------------------------------------------------------- list controls

  // Clicking a row keeps focus in the page field (no blur).
  list.addEventListener("mousedown", (event) => {
    if (document.activeElement !== search) event.preventDefault();
  });
  list.addEventListener("click", (event) => {
    const row = event.target.closest?.(".login-row");
    if (row) choose(Number(row.dataset.index));
  });
  // Hover is visual only. Opening "Show all" must not arm the first login.
  search.addEventListener("input", () => render(Boolean(search.value.trim())));
  search.addEventListener("keydown", (event) => {
    const keys = { ArrowDown: () => move(1), ArrowUp: () => move(-1), PageDown: () => move(VISIBLE_ROWS), PageUp: () => move(-VISIBLE_ROWS),
      // A key held down since the page had it is not a new press.
      Enter: () => !event.repeat && state.selected >= 0 && choose(state.selected),
      Escape: () => { if (search.value) { search.value = ""; render(); } else { const browser = state.browser; state.dismissed = true; state.quietUntil = Date.now() + 800; hide({ keepField: true }); browser?.focus(); } } };
    const run = keys[event.key];
    if (!run) return;
    event.preventDefault();
    event.stopPropagation();
    run();
  });
  search.addEventListener("blur", () => {
    window.setTimeout(() => {
      if (!state.open || document.activeElement === search) return;
      // Focus went back to the page field: the list stays; anywhere else closes it.
      if (state.browser && document.activeElement === state.browser) return;
      hide();
    }, 0);
  });
  // Wheel and touchpad scroll the list, never the page behind it.
  list.addEventListener("wheel", (event) => event.stopPropagation(), { passive: true });

  document.addEventListener("pointerdown", (event) => {
    if (state.open && !sheet.contains(event.target)) hide({ keepField: true });
  }, true);
  gBrowser.tabContainer.addEventListener("TabSelect", () => hide());
  window.addEventListener("resize", () => { if (state.open) hide({ keepField: true }); });
  window.addEventListener("deactivate", () => { if (state.open && document.activeElement !== search) hide({ keepField: true }); });

  // Firefox's login dropdown would open on top of Still's list. Patched once
  // per process; each window decides for its own pages.
  try {
    const { AutoCompleteParent } = ChromeUtils.importESModule("moz-src:///toolkit/actors/AutoCompleteParent.sys.mjs");
    const proto = AutoCompleteParent.prototype;
    if (!proto.stillLoginsPatched) {
      const original = proto.showPopupWithResults;
      proto.showPopupWithResults = function (options) {
        try {
          const browser = this.browsingContext?.top?.embedderElement;
          const owner = StillShared.loginListFor(browser);
          if (owner && !owner.allowNative(browser, options?.results || [])) return;
        } catch (error) { Cu.reportError(error); }
        return original.call(this, options);
      };
      proto.stillLoginsPatched = true;
    }
  } catch (error) { Cu.reportError(error); }

  const api = {
    onField: (...args) => { onField(...args).catch(Cu.reportError); },
    onKey,
    onDismiss,
    onBlur,
    allowNative,
    // For checks: what the list shows (never passwords).
    get view() {
      return {
        open: state.open,
        rows: state.rows.map((row) => ({ type: row.type, text: row.text, username: row.entry?.username, host: row.entry?.host, near: row.near })),
        selected: state.selected
      };
    }
  };
  window.StillLogins = api;
  StillShared.setLoginList(window, api);
})();

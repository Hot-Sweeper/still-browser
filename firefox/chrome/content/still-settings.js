"use strict";

// Still's Settings: the shared kit's page (StillUI.settingsPage) with what is
// the browser's own in front, in the frame over the window (pages.html). The
// window hands over what it already has (still-window.js, settingsParts), so
// nothing is written twice; W is the browser window itself.
// Every change applies at once; there is nothing to save.
window.installStillSettings = function (W, parts) {
  const { localize, locale, lang, lazy, state, showToast, showError, animationsAllowed, clamp, springStep,
    ROOM_SPRING, DROP_SPRING, FOLLOW_SPRING, LEAN_SPRING, PREFS, utilityModes, utilityMeta, activeUtilityModes, setUtilityModes,
    renderUtilityButton, slotLive, AGENT_LOGOS, effortMeter, effortLevels, agentState, agentViewEnabled, hideAgentView,
    tabUrl, reloadSignedInPages,
    renderPermissions, readWhatsNew, showWhatsNew, hide } = parts;
  const { h, icon } = parts.makers(document);
  const listed = (names) => new Intl.ListFormat(locale, { type: "conjunction" }).format(names);
  const SVG = "http://www.w3.org/2000/svg";
  const devices = ChromeUtils.importESModule("resource://still/StillDevices.sys.mjs").devicesHost();

  // A choice made on this page is on it already: the page is not drawn again.
  let choosing = false;
  const own = (choose) => { choosing = true; try { choose(); } finally { choosing = false; } };

  // What a press of the tool button does in each mode, in one line.
  const MODE_NOTES = {
    downloads: localize("Files you downloaded"),
    agents: localize("Tabs agents work in, live"),
    history: localize("Pages you visited"),
    bookmarks: localize("Bookmark this page, open saved ones"),
    settings: localize("This page. It stays on the button, so it is always in reach"),
    chat: localize("Ask an agent beside the page. Ctrl+E opens it anyway"),
    permissions: localize("Camera, microphone and more for this site"),
    browser: localize("Import sign-ins, history and bookmarks"),
    theme: localize("Each press switches to the next theme"),
    original: localize("Shows this site as it normally looks, or in your theme again"),
    tabdock: localize("Each press turns sliding pages from the dock on or off")
  };

  const settingSwitch = (title, note, checked, onChange) => StillUI.switchRow({ title, note: note || undefined, checked, onChange });
  const settingAction = (title, note, run) => StillUI.actionRow({ title, note: note || undefined, run });
  const card = (...rows) => h("div", { class: "st-settings-rows" }, ...rows);

  // Ad blocking is uBlock Origin, the signed release from addons.mozilla.org,
  // installed the first time it is switched on and kept up to date there.
  const AD_BLOCK_ID = "uBlock0@raymondhill.net";
  const AD_BLOCK_URL = "https://addons.mozilla.org/firefox/downloads/latest/ublock-origin/latest.xpi";
  async function adBlockAddon() {
    try {
      const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
      return await AddonManager.getAddonByID(AD_BLOCK_ID);
    } catch { return null; }
  }
  async function setAdBlock(on, row) {
    try {
      const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
      let addon = await AddonManager.getAddonByID(AD_BLOCK_ID);
      if (on && !addon) {
        showToast("Adding uBlock Origin…", null, 20000);
        const install = await AddonManager.getInstallForURL(AD_BLOCK_URL, { telemetryInfo: { source: "still-settings" } });
        addon = await install.install();
      }
      if (!addon) return;
      if (on) await addon.enable(); else await addon.disable();
      showToast(on ? "Ads are blocked from now on" : "Ads are no longer blocked");
    } catch (error) {
      console.error(error);
      row?.setAttribute("aria-checked", String(!on));
      showError(on ? "Could not add uBlock Origin. Check the connection and try again." : "Could not turn off ad blocking.");
    }
  }

  // A fact about how a feature works: a label and its value, often a
  // command or address in monospace, with an optional copy button.
  function settingInfo(label, value, { mono = false, copy = false, note = "" } = {}) {
    const valueNode = h("span", { class: `settings-value${mono ? " mono" : ""}`, text: value });
    const row = h("div", { class: "st-settings-row st-info with-value" },
      h("span", { class: "st-settings-copy" }, h("strong", { text: label }), note ? h("small", { text: note }) : null),
      h("span", { class: "settings-value-wrap" }, valueNode));
    if (copy) {
      const button = h("button", { type: "button", class: "settings-mini", text: localize("Copy") });
      button.addEventListener("click", () => {
        try { Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString(value); } catch {}
        button.textContent = localize("Copied");
        setTimeout(() => { button.textContent = localize("Copy"); }, 1400);
      });
      row.querySelector(".settings-value-wrap").append(button);
    }
    row.stillValue = valueNode;
    return row;
  }

  // Ask the summary endpoint for one token: proves it answers and names the
  // model behind it, with how long the answer took.
  async function checkSummaryModel(endpoint) {
    const started = performance.now();
    const response = await W.fetch(new URL("v1/chat/completions", endpoint), {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-GridAPI-Project": "Still", "X-GridAPI-Title": "Settings check" },
      body: JSON.stringify({ messages: [{ role: "user", content: "Reply with OK." }], max_tokens: 1 }),
      signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) throw new Error(`error ${response.status}`);
    const data = await response.json();
    return { model: data.model || localize("unknown model"), seconds: (performance.now() - started) / 1000 };
  }

  // ------------------------------------------------ the tool button's wheel
  // The tool button in the bar does one thing at a time, and scrolling it
  // turns to the next thing on its wheel. Settings shows that wheel as it
  // is: the modes on it as round buttons, left to right in scroll order,
  // and the rest resting on a shelf below. Drag one to reorder it or to
  // move it between the two; click a shelf one to add it, a wheel one to
  // put it on the button now, its minus to take it off. Keyboard: arrows
  // move along, Alt+arrows move the mode, Delete takes it off, Enter picks
  // or adds. The tiles glide on the slot springs, so nothing jumps.
  const WHEEL_HINT = localize("Scroll the tool button to go through these, left to right. Drag to reorder.");

  function buttonWheel() {
    const track = h("div", { class: "wheel-track", role: "group", "aria-label": localize("On the tool button, in scroll order") });
    const shelf = h("div", { class: "wheel-track shelf", role: "group", "aria-label": localize("Not on the tool button") });
    const shelfEmpty = h("div", { class: "wheel-empty", text: localize("Everything is on the button") });
    const caption = h("p", { class: "wheel-caption" });
    const shelfArea = h("div", { class: "wheel-shelf" }, h("div", { class: "wheel-label", text: localize("Not on the button. Click one to add it") }), shelf, shelfEmpty);
    const editor = h("div", { class: "wheel-editor" }, track, caption, shelfArea);
    const tiles = new Map();
    const motion = new Map();
    let frame = 0;
    let at = 0;
    let pending = null;
    let drag = null;
    let suppressClick = false;

    const nameOf = (mode) => utilityMeta[mode].label.replace(/ \(.*\)$/, "");
    const onWheel = (tile) => tile.parentNode === track;
    const wheelOrder = () => [...track.children].map((tile) => tile.dataset.mode);
    const position = (mode) => {
      const order = activeUtilityModes();
      return `${order.indexOf(mode) + 1} of ${order.length}`;
    };

    // What was just done stays readable a moment, even as tiles glide
    // under a resting pointer.
    let heldUntil = 0;
    function say(text, { announce = false } = {}) {
      if (announce) { slotLive.textContent = text; heldUntil = performance.now() + 1600; }
      else if (performance.now() < heldUntil) return;
      if (caption.textContent === text) return;
      caption.textContent = text;
      if (animationsAllowed()) caption.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 130, easing: "cubic-bezier(0, 0, .58, 1)" });
    }
    const describe = (mode) => say(mode ? `${nameOf(mode)}: ${MODE_NOTES[mode]}` : WHEEL_HINT);
    const hovered = (mode) => { if (!drag) describe(mode); };

    function paint() {
      const order = activeUtilityModes();
      for (const [mode, tile] of tiles) {
        const on = onWheel(tile);
        const current = on && mode === state.utilityMode;
        tile.classList.toggle("on", on);
        tile.classList.toggle("current", current);
        if (current) tile.setAttribute("aria-current", "true"); else tile.removeAttribute("aria-current");
        tile.setAttribute("aria-label", on
          ? localize(current ? "{tool}, {place} of {count} on the button, showing now" : "{tool}, {place} of {count} on the button", { tool: nameOf(mode), place: order.indexOf(mode) + 1, count: order.length })
          : localize("Add {tool} to the button", { tool: nameOf(mode) }));
      }
    }

    // Layout positions, free of the glide's translate and the lean.
    const spot = (tile) => ({ x: tile.offsetLeft, y: tile.offsetTop });

    // Puts the tiles in the given wheel order (the rest on the shelf, in
    // their usual order). Each keeps its place on screen and glides from
    // there to its new spot.
    function arrange(order) {
      const before = new Map([...tiles].map(([mode, tile]) => [mode, spot(tile)]));
      const focused = document.activeElement;
      track.replaceChildren(...order.map((mode) => tiles.get(mode)));
      const off = utilityModes.filter((mode) => !order.includes(mode)).map((mode) => tiles.get(mode));
      shelf.replaceChildren(...off);
      shelfEmpty.hidden = off.length > 0;
      if (focused?.classList?.contains("wheel-tile") && document.activeElement !== focused) focused.focus({ preventScroll: true });
      for (const [mode, tile] of tiles) {
        const was = before.get(mode);
        const now = spot(tile);
        const m = motionFor(mode);
        m.x += was.x - now.x;
        m.y += was.y - now.y;
        if (drag?.mode !== mode) m.spring = ROOM_SPRING;
      }
      paint();
      kick();
    }

    function commit(order) {
      own(() => setUtilityModes(order));
      arrange(activeUtilityModes());
    }

    function pick(mode) {
      if (state.utilityMode !== mode) {
        state.utilityMode = mode;
        Services.prefs.setStringPref(PREFS.UTILITY, mode);
        renderUtilityButton({ animate: true });
        paint();
      }
      say(`The button shows ${nameOf(mode)} now. Scroll it to switch.`, { announce: true });
    }

    function add(mode, index = Infinity) {
      const order = activeUtilityModes().filter((each) => each !== mode);
      order.splice(Math.min(index, order.length), 0, mode);
      commit(order);
      say(`${nameOf(mode)} is on the button, ${position(mode)}`, { announce: true });
    }

    function remove(mode) {
      if (mode === "settings") { say(MODE_NOTES.settings, { announce: true }); return; }
      const tile = tiles.get(mode);
      const hadFocus = document.activeElement === tile;
      const index = wheelOrder().indexOf(mode);
      commit(activeUtilityModes().filter((each) => each !== mode));
      // Focus stays on the wheel, on the one that took its place.
      if (hadFocus) track.children[Math.min(index, track.children.length - 1)]?.focus({ preventScroll: true });
      showToast(localize("Removed") + ": " + nameOf(mode), { label: localize("Undo"), run: () => {
        if (!activeUtilityModes().includes(mode)) add(mode, index);
      } });
    }

    function shift(mode, by) {
      const order = wheelOrder();
      const from = order.indexOf(mode);
      const to = clamp(from + by, 0, order.length - 1);
      if (from === to) return;
      order.splice(from, 1);
      order.splice(to, 0, mode);
      commit(order);
      say(`${nameOf(mode)} moved to ${position(mode)}`, { announce: true });
    }

    // ---- glide: the slot springs, stepped in small fixed steps
    function motionFor(mode) {
      let m = motion.get(mode);
      if (!m) motion.set(mode, m = { x: 0, y: 0, vx: 0, vy: 0, tx: 0, ty: 0, rot: 0, vr: 0, lean: 0, spring: ROOM_SPRING });
      return m;
    }
    function kick() {
      if (frame) return;
      at = performance.now();
      frame = requestAnimationFrame(step);
    }
    function step(now) {
      frame = 0;
      if (!editor.isConnected) { motion.clear(); return; }
      const elapsed = Math.min(0.05, Math.max(0, (now - at) / 1000));
      at = now;
      const instant = !animationsAllowed();
      let busy = false;
      for (const [mode, m] of motion) {
        const held = drag?.mode === mode;
        const spring = held ? FOLLOW_SPRING : m.spring;
        if (instant) {
          m.x = m.tx; m.y = m.ty; m.vx = m.vy = m.rot = m.vr = 0;
        } else {
          let left = elapsed;
          while (left > 0) {
            const dt = Math.min(left, 1 / 240);
            left -= dt;
            [m.x, m.vx] = springStep(m.x, m.vx, m.tx, spring, dt);
            [m.y, m.vy] = springStep(m.y, m.vy, m.ty, spring, dt);
            [m.rot, m.vr] = springStep(m.rot, m.vr, held ? m.lean : 0, LEAN_SPRING, dt);
          }
        }
        const resting = !held && Math.abs(m.x - m.tx) < 0.3 && Math.abs(m.y - m.ty) < 0.3
          && Math.abs(m.vx) + Math.abs(m.vy) < 8 && Math.abs(m.rot) < 0.05;
        if (resting) { m.x = m.tx; m.y = m.ty; m.vx = m.vy = m.rot = m.vr = 0; } else busy = true;
        const tile = tiles.get(mode);
        tile.style.translate = m.x || m.y ? `${m.x.toFixed(2)}px ${m.y.toFixed(2)}px` : "";
        tile.style.rotate = m.rot ? `${m.rot.toFixed(2)}deg` : "";
      }
      if (busy) frame = requestAnimationFrame(step);
    }

    // ---- drag: lift past 5 px, follow the pointer, the others make room
    // The pointer is followed through the window, and captured by the
    // editor (which stays put while tiles move between rows) once lifted.
    const ended = (event) => release(event);
    const cancelled = (event) => release(event, true);
    function listen(on) {
      const method = on ? "addEventListener" : "removeEventListener";
      window[method]("pointermove", follow, true);
      window[method]("pointerup", ended, true);
      window[method]("pointercancel", cancelled, true);
    }
    function press(event, mode, tile) {
      if (event.button !== 0 || pending) return;
      pending = { mode, tile, id: event.pointerId, x0: event.clientX, y0: event.clientY };
      listen(true);
    }

    function follow(event) {
      if (!pending || event.pointerId !== pending.id) return;
      if (!drag) {
        if (Math.hypot(event.clientX - pending.x0, event.clientY - pending.y0) < 5) return;
        const box = editor.getBoundingClientRect();
        const here = spot(pending.tile);
        const m = motionFor(pending.mode);
        drag = { ...pending, grabX: pending.x0 - box.left - here.x - m.x, grabY: pending.y0 - box.top - here.y - m.y,
          lastX: event.clientX, lastAt: event.timeStamp };
        pending.tile.classList.add("lifted");
        editor.classList.add("dragging");
        try { editor.setPointerCapture(pending.id); } catch {}
        describe(drag.mode);
      }
      const dt = Math.max(8, event.timeStamp - drag.lastAt);
      const speed = (event.clientX - drag.lastX) / dt;          // px per ms
      drag.lastX = event.clientX;
      drag.lastAt = event.timeStamp;
      drag.px = event.clientX;
      drag.py = event.clientY;
      motionFor(drag.mode).lean = clamp(speed * 4, -6, 6);
      relocate();
      aim();
      kick();
    }

    // Where the held tile would land: on the wheel among the others (by
    // its centre, row by row), or on the shelf below the caption.
    function relocate() {
      const box = editor.getBoundingClientRect();
      const tile = drag.tile;
      const cx = drag.px - box.left - drag.grabX + tile.offsetWidth / 2;
      const cy = drag.py - box.top - drag.grabY + tile.offsetHeight / 2;
      const split = shelfArea.offsetTop;
      const toShelf = drag.mode !== "settings" && cy > split;
      const order = wheelOrder().filter((mode) => mode !== drag.mode);
      if (!toShelf) {
        const others = [...track.children].filter((each) => each !== tile);
        let index = others.findIndex((each) => {
          const half = each.offsetHeight / 2;
          const ey = each.offsetTop + half;
          return cy < ey - half || (Math.abs(cy - ey) <= half && cx < each.offsetLeft + each.offsetWidth / 2);
        });
        if (index < 0) index = others.length;
        order.splice(index, 0, drag.mode);
      }
      if (order.join() !== wheelOrder().join()) arrange(order);
    }

    function aim() {
      const box = editor.getBoundingClientRect();
      const here = spot(drag.tile);
      const m = motionFor(drag.mode);
      m.tx = drag.px - box.left - drag.grabX - here.x;
      m.ty = drag.py - box.top - drag.grabY - here.y;
    }

    function release(event, cancelled = false) {
      if (!pending || (event && event.pointerId !== pending.id)) return;
      const held = drag;
      pending = null;
      drag = null;
      listen(false);
      if (!held) return;
      suppressClick = true;
      setTimeout(() => { suppressClick = false; }, 0);
      held.tile.classList.remove("lifted");
      editor.classList.remove("dragging");
      try { editor.releasePointerCapture(held.id); } catch {}
      const m = motionFor(held.mode);
      m.tx = 0; m.ty = 0; m.lean = 0; m.spring = DROP_SPRING;
      const before = activeUtilityModes();
      const order = wheelOrder();
      if (cancelled || order.join() === before.join()) { arrange(before); return; }
      own(() => setUtilityModes(order));
      arrange(activeUtilityModes());
      const name = nameOf(held.mode);
      const nowOn = order.includes(held.mode);
      say(!nowOn ? `${name} is off the button`
        : before.includes(held.mode) ? `${name} moved to ${position(held.mode)}` : `${name} is on the button, ${position(held.mode)}`, { announce: true });
    }

    function keys(event, mode, tile) {
      if (event.key === "Escape" && drag) { event.preventDefault(); event.stopPropagation(); release(null, true); return; }
      const along = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
      if (along && event.altKey) {
        if (!onWheel(tile)) return;
        event.preventDefault();
        shift(mode, along);
        return;
      }
      if (along) {
        event.preventDefault();
        const list = [...tile.parentNode.children];
        list[clamp(list.indexOf(tile) + along, 0, list.length - 1)]?.focus();
        return;
      }
      if ((event.key === "Delete" || event.key === "Backspace") && onWheel(tile)) { event.preventDefault(); remove(mode); }
    }

    function makeTile(mode) {
      const meta = utilityMeta[mode];
      const badge = mode === "settings" ? null : h("span", { class: "wheel-badge", "aria-hidden": "true" },
        icon("plus", "", ["wheel-badge-v"]));
      const tile = h("button", { type: "button", class: "wheel-tile", "data-mode": mode },
        h("span", { class: "wheel-disc" }, icon(meta.icon, meta.className || "", meta.parts), badge),
        h("span", { class: "wheel-name", text: nameOf(mode) }));
      tile.addEventListener("pointerenter", () => hovered(mode));
      tile.addEventListener("focus", () => hovered(mode));
      tile.addEventListener("click", (event) => {
        if (suppressClick) { suppressClick = false; return; }
        if (!onWheel(tile)) add(mode);
        else if (event.detail > 0 && event.target.closest?.(".wheel-badge")) remove(mode);
        else pick(mode);
      });
      tile.addEventListener("keydown", (event) => keys(event, mode, tile));
      tile.addEventListener("pointerdown", (event) => press(event, mode, tile));
      tiles.set(mode, tile);
    }

    for (const mode of utilityModes) makeTile(mode);
    editor.addEventListener("pointerleave", () => hovered(null));
    editor.addEventListener("lostpointercapture", (event) => { if (drag?.id === event.pointerId) release(event); });
    describe(null);
    arrange(activeUtilityModes());
    return editor;
  }

  // A chat agent of your own: its site's picture, drawn again in a sandboxed
  // process like every picture from outside, else its initial.
  function siteLogo(agent) {
    const holder = h("span", { class: "browser-logo" }, h("span", { class: "logo-letter", text: (agent.name || "?")[0].toUpperCase() }));
    (async () => {
      const { safePicture, pictureUrl } = ChromeUtils.importESModule("resource://still/StillPacks.sys.mjs");
      const answer = await W.fetch(new URL("/favicon.ico", agent.endpoint), { credentials: "omit", signal: AbortSignal.timeout(8000) });
      if (!answer.ok) return;
      const type = answer.headers.get("content-type")?.split(";")[0] || "";
      holder.replaceChildren(h("img", { src: await pictureUrl(await safePicture(new Uint8Array(await answer.arrayBuffer()), type, 64, { site: true })), alt: "" }));
    })().catch(() => {});
    return holder;
  }

  // Bare logos in a row. The others rest grey and faint; the chosen one is
  // in full color, its name beneath. "+" adds your own; a custom one can be
  // removed from under its name.
  function logoRow(label, items, value, { onPick, onAdd, onRemove, small = false } = {}) {
    const wrap = h("div", { class: `logo-picker${small ? " small" : ""}` });
    const row = h("div", { class: "logo-row", role: "radiogroup", "aria-label": label });
    const caption = h("div", { class: "logo-caption" });
    let chosen = value;
    let adding = false;
    let add = null;
    const paint = (id) => {
      const item = items.find((candidate) => candidate.id === id);
      const label = h("span", { class: "logo-caption-inner" }, h("span", { text: id === "__add" ? localize("Add your own") : item?.name || "" }));
      caption.replaceChildren(label);
      // The name glides to sit centred under the chosen logo.
      const place = () => {
        const marked = row.querySelector('.logo-pick[aria-checked="true"], .logo-add.active');
        if (!marked || !label.isConnected) return;
        const box = marked.getBoundingClientRect();
        const center = box.left + box.width / 2 - caption.getBoundingClientRect().left;
        const x = Math.max(0, Math.min(center - label.offsetWidth / 2, caption.clientWidth - label.offsetWidth));
        caption.style.setProperty("--caption-x", `${Math.round(x)}px`);
      };
      requestAnimationFrame(place);
      if (item?.custom && onRemove) {
        const remove = h("button", { type: "button", class: "logo-remove", text: localize("Remove") });
        remove.addEventListener("click", () => onRemove(item.id));
        label.append(remove);
      }
    };
    for (const item of items) {
      const logo = item.node || (item.logo ? h("img", { src: item.logo, alt: "" }) : null);
      const button = h("button", { type: "button", class: "logo-pick", role: "radio", "aria-checked": String(item.id === value), title: item.name, "aria-label": item.name, "data-id": item.id },
        logo || h("span", { class: "logo-letter", text: (item.name || "?")[0].toUpperCase() }));
      logo?.addEventListener?.("error", () => logo.replaceWith(h("span", { class: "logo-letter", text: (item.name || "?")[0].toUpperCase() })), { once: true });
      button.addEventListener("click", () => {
        // While adding, any logo (even the one chosen before) leaves the
        // form and shows that choice again.
        if (button.getAttribute("aria-checked") === "true" && !adding) return;
        const wasAdding = adding;
        stopAdding();
        for (const other of row.querySelectorAll(".logo-pick")) other.setAttribute("aria-checked", String(other === button));
        paint(item.id);
        if (item.id !== chosen || wasAdding) { chosen = item.id; onPick?.(item.id); }
      });
      row.append(button);
    }
    function stopAdding() {
      adding = false;
      add?.classList.remove("active");
      add?.setAttribute("aria-pressed", "false");
    }
    // "+" becomes the marked one while its form is open; Cancel (restore)
    // puts the earlier choice back.
    const restore = () => {
      stopAdding();
      for (const other of row.querySelectorAll(".logo-pick")) other.setAttribute("aria-checked", String(other.dataset.id === chosen));
      paint(chosen);
    };
    if (onAdd) {
      add = h("button", { type: "button", class: "logo-add", title: localize("Add your own"), "aria-pressed": "false", "aria-label": `${localize("Add your own")}: ${label}` },
        icon("plus"));
      add.addEventListener("click", () => {
        if (adding) { restore(); onPick?.(chosen); return; }
        adding = true;
        add.classList.add("active");
        add.setAttribute("aria-pressed", "true");
        for (const other of row.querySelectorAll(".logo-pick")) other.setAttribute("aria-checked", "false");
        paint("__add");
        onAdd(add, restore);
      });
      row.append(add);
    }
    paint(value);
    wrap.append(row, caption);
    return wrap;
  }

  // A small inline form for adding a custom engine or provider.
  function addForm(fields, onSave, onCancel) {
    const inputs = fields.map((field) => h("input", { class: "settings-field", type: field.type || "text", placeholder: field.placeholder || "",
      value: field.value || "", spellcheck: "false", "aria-label": field.label }));
    const save = h("button", { type: "button", class: "settings-mini strong", text: localize("Add") });
    const cancel = h("button", { type: "button", class: "settings-mini", text: localize("Cancel") });
    const form = h("div", { class: "logo-form" }, ...inputs, h("span", { class: "logo-form-actions" }, cancel, save));
    save.addEventListener("click", () => {
      const values = inputs.map((input) => input.value.trim());
      const problem = onSave(values);
      if (problem) { inputs[problem.index ?? 0].setAttribute("aria-invalid", "true"); inputs[problem.index ?? 0].focus(); }
    });
    cancel.addEventListener("click", onCancel);
    for (const input of inputs) input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") { event.preventDefault(); save.click(); }
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onCancel(); }
      input.removeAttribute("aria-invalid");
    });
    setTimeout(() => inputs[0]?.focus(), 0);
    if (animationsAllowed()) form.animate([{ opacity: 0, transform: "translateY(-4px)" }, { opacity: 1, transform: "none" }], { duration: 200, easing: "cubic-bezier(0, 0, .58, 1)" });
    return form;
  }

  // T3 Code's providers. T3 numbers further instances of one provider
  // (codex_2, claudeAgent_2), so the logo goes by the provider itself.
  // Grok, Kiro and Pi have no free mark yet and show their initial.
  const HARNESS_LOGOS = { codex: AGENT_LOGOS.codex, claudeAgent: AGENT_LOGOS.claude, antigravity: AGENT_LOGOS.antigravity, gemini: AGENT_LOGOS.gemini,
    opencode: AGENT_LOGOS.opencode, cursor: "resource://still/logos/cursor.svg", qwen: AGENT_LOGOS.qwen };
  const harnessLogo = (id) => HARNESS_LOGOS[String(id).replace(/_\d+$/, "")] || "";

  // A choice of two where one is the plain default (off/on, Standard/Fast)
  // reads better as a switch, named after what turning it on does.
  function switchPair(choice) {
    if (choice.values.length !== 2) return null;
    const [a, b] = choice.values;
    const offWord = /^(off|false|default|standard)$/i;
    const off = offWord.test(a.value) || a.isDefault ? a : offWord.test(b.value) || b.isDefault ? b : null;
    if (!off) return null;
    const on = off === a ? b : a;
    const plain = /^(on|true)$/i.test(on.value);
    const label = plain ? choice.name : /fast|priority/i.test(`${on.value} ${on.name}`) ? localize("Fast mode") : on.name;
    return { on: on.value, off: off.value, label, note: on.description || choice.description || "" };
  }

  // What a level does, for harnesses that do not say (T3's don't).
  const EFFORT_NOTES = {
    minimal: localize("Answers at once, barely thinks."),
    low: localize("Quick answers for simple asks."),
    medium: localize("Thinks when it helps. A good default."),
    high: localize("Thinks things through before acting."),
    xhigh: localize("Thinks longer on hard problems."),
    max: localize("Thinks as long as it needs. The slowest.")
  };
  const effortNote = (item) => item.description
    || EFFORT_NOTES[String(item.value).toLowerCase().replace(/[\s_-]+/g, "").replace(/^extrahigh$/, "xhigh").replace(/^maximum$/, "max")] || "";
  // Settings' row: the label and what the level does on the left, the
  // meter on the right.
  function effortRow(label, choice, value, onChange) {
    const note = h("small", { class: "effort-note" });
    const meter = effortMeter({
      label, values: effortLevels(choice.values, value), value, onChange,
      onShow: (item) => { note.textContent = effortNote(item); note.hidden = !note.textContent; }
    });
    return h("div", { class: "st-settings-row effort-row" },
      h("span", { class: "st-settings-copy" }, h("strong", { text: label }), note), meter.node);
  }

  // Models by class: the newest of each family (Opus, Sonnet, Sol, Luna...)
  // up front, in the harness's own order; older versions folded away.
  // Names without a version ("Default", "Opus") are the harness's own
  // pointers to the newest and stay up front.
  function versionOf(name) {
    const match = name.match(/(\d+(?:[.-]\d{1,2}(?!\d))*)/);
    if (!match || match[1].replace(/\D/g, "").length >= 6) return null;
    return match[1].split(/[.-]/).map(Number);
  }
  function sortModels(items, currentId) {
    const newer = (a, b) => { for (let i = 0; i < Math.max(a.length, b.length); i++) { const d = (a[i] || 0) - (b[i] || 0); if (d) return d > 0; } return false; };
    const families = new Map();
    const plain = [];
    for (const item of items) {
      const version = versionOf(item.name);
      if (!version) { plain.push(item); continue; }
      const family = item.name.replace(/\d{6,}/g, " ").replace(/(\d+(?:[.-]\d{1,2}(?!\d))*)/, " ").replace(/[-_\s]+/g, " ").trim().toLowerCase();
      const entry = families.get(family) || { members: [] };
      entry.members.push({ item, version });
      families.set(family, entry);
    }
    const main = [...plain];
    const older = [];
    const aliases = plain.map((item) => item.name.toLowerCase());
    for (const [family, { members }] of families) {
      const best = members.reduce((top, member) => (newer(member.version, top.version) ? member : top));
      const covered = aliases.some((alias) => alias.length > 2 && family.includes(alias.replace(/\s*\(.*\)$/, "")));
      for (const member of members) {
        if (member === best && !covered) main.push(member.item);
        else older.push(member.item);
      }
    }
    // What is chosen now always shows.
    const chosen = older.findIndex((item) => item.id === currentId);
    if (chosen >= 0) main.push(...older.splice(chosen, 1));
    older.sort((a, b) => (newer(versionOf(a.name) || [], versionOf(b.name) || []) ? -1 : 1));
    return { main, older };
  }

  // A popup menu in the manner of the system's own: it opens over its
  // button with the chosen item lined up where you clicked (long lists open
  // beneath and scroll to it), a soft highlight glides between items, the
  // chosen one carries a check. Items may have an icon and a second line.
  function iconSelect(label, items, value, onPick, { byClass = false } = {}) {
    let current = items.find((item) => item.id === value) || items[0];
    let showOlder = false;
    const face = h("span", { class: "icon-select-face" });
    const button = h("button", { type: "button", class: "icon-select", "aria-haspopup": "listbox", "aria-expanded": "false", "aria-label": label },
      face, icon("chevrons-up-down", "icon-select-chevron"));
    // The highlight lives inside the scrolling list, so it scrolls with the
    // items and never shows outside them.
    const highlight = h("span", { class: "icon-select-highlight", "aria-hidden": "true" });
    const list = h("div", { class: "icon-select-list", role: "listbox", "aria-label": label });
    const menu = h("div", { class: "icon-select-menu", hidden: true }, list);
    const optionsOf = () => [...list.querySelectorAll(".icon-select-option, .icon-select-more")];
    let pointer = null;
    const glyph = (item) => item.logo ? h("img", { src: item.logo, alt: "" })
      : item.logo === undefined ? null : h("span", { class: "logo-letter", text: item.name[0] });
    const paintFace = () => face.replaceChildren(...[glyph(current), h("span", { class: "icon-select-name", text: current.name })].filter(Boolean));
    const glide = (option) => {
      if (!option) { highlight.style.opacity = "0"; return; }
      highlight.style.opacity = "1";
      highlight.style.transform = `translateY(${option.offsetTop}px)`;
      highlight.style.height = `${option.offsetHeight}px`;
    };
    const close = () => {
      if (menu.hidden) return;
      button.setAttribute("aria-expanded", "false");
      document.removeEventListener("pointerdown", outside, true);
      const done = () => { menu.hidden = true; };
      if (animationsAllowed()) menu.animate([{ opacity: 1 }, { opacity: 0, transform: "scale(.98)" }], { duration: 110, easing: "cubic-bezier(.42, 0, 1, 1)" }).finished.then(done, done);
      else done();
    };
    const outside = (event) => { if (!menu.contains(event.target) && !button.contains(event.target)) close(); };
    const choose = (item) => {
      close();
      button.focus();
      if (item.id === current.id) return;
      current = item;
      paintFace();
      onPick(item.id);
    };
    const optionFor = (item) => {
      const option = h("button", { type: "button", class: "icon-select-option", role: "option", "aria-selected": String(item.id === current.id) },
        ...[glyph(item), h("span", { class: "icon-select-text" }, h("span", { class: "icon-select-name", text: item.name }),
          item.description ? h("small", { text: item.description }) : null),
        icon("check", "icon-select-check")].filter(Boolean));
      option.addEventListener("click", () => choose(item));
      option.addEventListener("pointerenter", () => glide(option));
      option.addEventListener("focus", () => glide(option));
      return option;
    };
    const fillList = () => {
      const { main, older } = byClass ? sortModels(items, current.id) : { main: items, older: [] };
      const nodes = [highlight, ...main.map(optionFor)];
      if (older.length) {
        const more = h("button", { type: "button", class: "icon-select-more", "aria-expanded": String(showOlder) },
          h("span", { text: localize("Older models ({count})", { count: older.length }) }), icon("chevron-down", "icon-select-more-chevron"));
        more.addEventListener("click", () => {
          showOlder = !showOlder;
          const top = list.scrollTop;
          fillList();
          list.scrollTop = top;
          list.querySelector(".icon-select-more")?.focus({ preventScroll: true });
        });
        more.addEventListener("pointerenter", () => glide(more));
        more.addEventListener("focus", () => glide(more));
        nodes.push(more);
        if (showOlder) nodes.push(...older.map((item) => { const option = optionFor(item); option.classList.add("older"); return option; }));
      }
      list.replaceChildren(...nodes);
    };
    const open = () => {
      fillList();
      menu.hidden = false;
      button.setAttribute("aria-expanded", "true");
      const chosen = list.querySelector('[aria-selected="true"]') || list.firstElementChild;
      // Short lists sit over the button, the chosen item where the button
      // is; long ones open beneath it, scrolled to the chosen item.
      const long = optionsOf().length > 7;
      menu.classList.toggle("below", long);
      if (long) {
        menu.style.top = `calc(100% + 6px)`;
        list.scrollTop = Math.max(0, chosen.offsetTop - list.clientHeight / 2 + chosen.offsetHeight / 2);
      } else {
        menu.style.top = `${button.offsetHeight / 2 - (chosen.offsetTop + chosen.offsetHeight / 2) - 5}px`;
      }
      menu.style.transformOrigin = `right ${chosen.offsetTop - list.scrollTop + chosen.offsetHeight / 2}px`;
      glide(chosen);
      if (animationsAllowed()) menu.animate([{ opacity: 0, transform: "scale(.96)" }, { opacity: 1, transform: "none" }], { duration: 170, easing: "cubic-bezier(.23, 1, .32, 1)" });
      chosen.focus({ preventScroll: true });
      document.addEventListener("pointerdown", outside, true);
    };
    button.addEventListener("click", () => (menu.hidden ? open() : close()));
    button.addEventListener("keydown", (event) => { if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); open(); } });
    // Scrolling under a still pointer: the highlight follows whatever item
    // is now beneath it.
    list.addEventListener("pointermove", (event) => { pointer = { x: event.clientX, y: event.clientY }; });
    list.addEventListener("scroll", () => {
      if (!pointer) return;
      const under = document.elementFromPoint(pointer.x, pointer.y)?.closest?.(".icon-select-option, .icon-select-more");
      glide(under && list.contains(under) ? under : null);
    });
    list.addEventListener("pointerleave", () => { pointer = null; glide(list.querySelector(".icon-select-option:focus, .icon-select-more:focus")); });
    menu.addEventListener("keydown", (event) => {
      const options = optionsOf();
      const at = options.indexOf(document.activeElement);
      if (event.key === "ArrowDown") { event.preventDefault(); options[Math.min(options.length - 1, at + 1)]?.focus(); }
      else if (event.key === "ArrowUp") { event.preventDefault(); options[Math.max(0, at - 1)]?.focus(); }
      else if (event.key === "Home") { event.preventDefault(); options[0]?.focus(); }
      else if (event.key === "End") { event.preventDefault(); options.at(-1)?.focus(); }
      else if (event.key === "Escape" || event.key === "Tab") { event.preventDefault(); event.stopPropagation(); close(); button.focus(); }
      else if (event.key.length === 1 && /\S/.test(event.key)) {
        const next = options.find((option, n) => n > at && option.textContent.toLowerCase().startsWith(event.key.toLowerCase()))
          || options.find((option) => option.textContent.toLowerCase().startsWith(event.key.toLowerCase()));
        next?.focus();
      }
    });
    paintFace();
    return h("div", { class: "st-settings-row st-info with-value" },
      h("span", { class: "st-settings-copy" }, h("strong", { text: label })),
      h("span", { class: "icon-select-wrap" }, button, menu));
  }


  // Updates (StillUpdates.sys.mjs, firefox/update.js) in the kit's own rows: a
  // tap on the version checks now, a new build says what is new, and the
  // version before this one can come back.
  function updates() {
    const { StillUpdates } = ChromeUtils.importESModule("resource://still/StillUpdates.sys.mjs");
    const { desktopUpdate } = ChromeUtils.importESModule("resource://still/StillUpdateRow.sys.mjs");
    let status = StillUpdates.last;
    let restarting = false;
    let checking = false;
    let poll = 0;
    let rows = null;

    function when(ms) {
      const date = new Date(ms);
      const today = new Date().toDateString() === date.toDateString();
      return today ? date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })
        : date.toLocaleDateString(locale, { day: "numeric", month: "long" });
    }
    function view(problem = "") {
      return desktopUpdate(status, { checking, restarting, problem, check, restart, when, localize });
    }
    function render(next = status, problem = "") {
      status = next;
      if (!rows?.version.isConnected) { clearInterval(poll); return; }
      const s = status || {};
      rows.version.setUpdate(view(problem));
      rows.auto.hidden = !s.installed;
      rows.auto.setAttribute("aria-checked", String(s.auto !== false));
      const goingBack = s.ready && s.ready.build < (s.current?.build || 0);
      rows.back.hidden = !(s.installed && s.previous && !goingBack);
      if (s.previous) rows.back.querySelector("small").textContent = StillUI.settingsWords(lang).backLine(`Still ${s.previous.version}`);
      // A download in progress shows how far it is.
      clearInterval(poll);
      if (!problem && (s.downloading != null || restarting)) {
        poll = setInterval(() => {
          if (!rows.version.isConnected) clearInterval(poll);
          else StillUpdates.peek().catch(() => {}); // tells the listener below
        }, 800);
      }
    }
    function failed(error) {
      console.error(error);
      render(status, "failed");
    }
    async function check() {
      if (checking || status?.current?.source) return;
      checking = true;
      render();
      const started = Date.now();
      let next = status;
      let problem = "";
      try { next = await StillUpdates.check(); } catch (error) { console.error(error); problem = "failed"; }
      // "Checking" stays long enough to be read.
      await new Promise((resolve) => setTimeout(resolve, Math.max(0, 600 - (Date.now() - started))));
      checking = false;
      render(next, problem);
    }
    async function restart() {
      if (restarting) return;
      restarting = true;
      render();
      try { await StillUpdates.restart(); }
      catch (error) {
        restarting = false;
        failed(error);
      }
    }
    return {
      spec: {
        row: view(),
        auto: { on: status?.auto !== false, onChange: (on) => StillUpdates.setAuto(on).then(render, failed) },
        back: { version: "", run: () => StillUpdates.rollback().then((next) => {
          render(next);
          showToast(next.ready ? localize("Still {version} comes back at the next start", { version: next.ready.version }) : localize("The previous version comes back at the next start"),
            { label: localize("Undo"), run: () => StillUpdates.unrollback().then(render, failed) });
        }, failed) }
      },
      /** The page is on screen: keep its rows current while it is. */
      follow(page) {
        const row = (name) => page.querySelector(`[data-row="${name}"]`);
        rows = { version: row("update"), auto: row("auto"), back: row("back") };
        render();
        const unlisten = StillUpdates.listen((next) => { if (!rows.version.isConnected) { unlisten(); return; } if (!checking) render(next); });
        StillUpdates.peek().catch(failed);
      }
    };
  }

  function readJsonPref(name) {
    try { const value = JSON.parse(Services.prefs.getStringPref(name, "[]")); return Array.isArray(value) ? value : []; } catch { return []; }
  }

  // Import from browser: the browsers on this computer that have something
  // to bring over, as bare logos like the other pickers (the one used last
  // first). Choosing one shows what it offers as checkable pills, all on,
  // and Import. Results are said in words where the button was.
  // A browser's own logo, full colour: the first of its candidates that
  // loads, its transparent margin trimmed (Windows tile art is mostly
  // margin), else its initial.
  async function trimmedLogo(url) {
    const img = new W.Image();
    img.src = url;
    await img.decode();
    const natural = Math.max(img.naturalWidth, img.naturalHeight) || 256;
    const scale = Math.min(1, 512 / natural);
    const width = Math.round((img.naturalWidth || 256) * scale);
    const height = Math.round((img.naturalHeight || 256) * scale);
    const canvas = h("canvas", { width, height });
    const context = canvas.getContext("2d");
    context.drawImage(img, 0, 0, width, height);
    const { data } = context.getImageData(0, 0, width, height);
    let top = height, left = width, bottom = -1, right = -1;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (data[(y * width + x) * 4 + 3] < 16) continue;
        if (x < left) left = x;
        if (x > right) right = x;
        if (y < top) top = y;
        if (y > bottom) bottom = y;
      }
    }
    if (bottom < 0) throw new Error("empty logo");
    const side = Math.max(right - left, bottom - top) + 1;
    const cx = (left + right + 1) / 2;
    const cy = (top + bottom + 1) / 2;
    const out = h("canvas", { width: 128, height: 128 });
    out.getContext("2d").drawImage(canvas, cx - side / 2, cy - side / 2, side, side, 0, 0, 128, 128);
    return out.toDataURL("image/png");
  }
  function browserLogo(browser) {
    const holder = h("span", { class: "browser-logo" });
    const tryAt = (i) => {
      const url = browser.logos?.[i];
      if (!url) { holder.replaceChildren(h("span", { class: "logo-letter", text: (browser.name || "?")[0].toUpperCase() })); return; }
      trimmedLogo(url).then((src) => holder.replaceChildren(h("img", { src, alt: "" })), () => tryAt(i + 1));
    };
    tryAt(0);
    return holder;
  }

  function importRows() {
    const chevron = icon("chevron-right", "st-chevron");
    const toggle = h("button", { type: "button", class: "st-settings-row action import-toggle", "aria-expanded": "false", "aria-controls": "still-import-picker" },
      h("span", { class: "st-settings-copy" }, h("strong", { text: localize("Import from browser") })), chevron);
    const panel = h("div", { id: "still-import-picker", class: "import-picker", role: "group", "aria-label": localize("Import from browser"), hidden: true });
    const details = h("div", { class: "import-details" });
    const other = h("button", { type: "button", class: "import-other", text: lazy.StillHost.sandboxed ? localize("Passwords from a file…") : localize("Another browser or a file…") });
    other.addEventListener("click", () => {
      try { lazy.StillImport.showImportWindow(W); } catch (error) { console.error(error); showError("Could not open the import window."); }
    });
    let browsers = null;
    let busy = false;

    const describe = (browser, { counts, done, problems }) => {
      const n = (value, one, many) => localize(value === 1 ? one : many, { count: StillUI.num(value, { lang }) });
      const parts = [];
      if (counts.signins) parts.push(n(counts.signins, "{count} sign-in cookie", "{count} sign-in cookies"));
      if (counts.bookmarks) parts.push(n(counts.bookmarks, "{count} bookmark", "{count} bookmarks"));
      if (counts.pages) parts.push(n(counts.pages, "{count} page of history", "{count} pages of history"));
      if (counts.passwords) parts.push(n(counts.passwords, "{count} password", "{count} passwords"));
      if (counts.cards) parts.push(n(counts.cards, "{count} payment card", "{count} payment cards"));
      if (done.includes("forms")) parts.push(localize("form entries"));
      const said = parts.length ? localize("Brought over {things} from {browser}.", { things: listed(parts), browser: browser.label })
        : problems.length ? "" : localize("Nothing new to bring over from {browser}.", { browser: browser.label });
      return [said, ...new Set(problems)].filter(Boolean).join(" ");
    };

    const showDetails = (browser) => {
      if (!browser) { details.replaceChildren(); return; }
      // What is locked (Chromium's encrypted sign-ins, read elsewhere) shows
      // as an unavailable pill with the reason said beneath, never faked.
      const locked = browser.locked || {};
      const lockedKinds = Object.keys(locked);
      const noteId = `still-import-locked-${browser.id}`;
      const order = Object.keys(lazy.StillImport.KINDS);
      const shownKinds = [...new Set([...browser.kinds, ...lockedKinds])].sort((a, b) => order.indexOf(a) - order.indexOf(b));
      const pills = shownKinds.map((kind) => {
        const isLocked = Boolean(locked[kind]);
        const pill = h("button", { type: "button", class: `import-kind${isLocked ? " locked" : ""}`, role: "checkbox", "data-kind": kind,
          "aria-checked": String(!isLocked), "aria-disabled": isLocked ? "true" : null, "aria-describedby": isLocked ? noteId : null },
          isLocked ? icon("lock", "import-kind-check")
            : icon("check", "import-kind-check"),
          h("span", { text: lazy.StillImport.KINDS[kind] || kind }));
        pill.addEventListener("click", () => {
          if (busy || isLocked) return;
          pill.setAttribute("aria-checked", String(pill.getAttribute("aria-checked") !== "true"));
          run.disabled = !pills.some((other) => !other.classList.contains("locked") && other.getAttribute("aria-checked") === "true");
        });
        return pill;
      });
      const lockedNote = lockedKinds.length ? h("small", { id: noteId, class: "import-where import-locked",
        text: `${localize("{things} cannot come over:", { things: listed(lockedKinds.map((kind) => lazy.StillImport.KINDS[kind])) })} ${[...new Set(Object.values(locked))].join(" ")}` }) : null;
      const run = h("button", { type: "button", class: "settings-mini strong import-run" }, h("span", { text: localize("Import") }));
      const result = h("p", { class: "import-result", role: "status" });
      const where = h("small", { class: "import-where", text: [browser.profileName ? localize("Profile {name}", { name: browser.profileName }) : "",
        browser.kinds.includes("signins") && browser.via === "still" ? localize("Close {name} first", { name: browser.name }) : ""].filter(Boolean).join(" · ") });
      run.addEventListener("click", async () => {
        if (busy) return;
        const kinds = pills.filter((pill) => !pill.classList.contains("locked") && pill.getAttribute("aria-checked") === "true").map((pill) => pill.dataset.kind);
        if (!kinds.length) return;
        busy = true;
        panel.setAttribute("aria-busy", "true");
        run.disabled = true;
        run.classList.add("pending");
        run.firstChild.textContent = localize("Importing…");
        result.textContent = "";
        result.classList.remove("shown");
        let report;
        try {
          report = await lazy.StillImport.importFrom(W, browser, kinds);
        } catch (error) {
          console.error("Still import failed", error);
          report = { counts: {}, done: [], problems: [error.plain ? error.message : localize("Could not import from {browser}.", { browser: browser.label })] };
        }
        busy = false;
        panel.removeAttribute("aria-busy");
        run.disabled = false;
        run.classList.remove("pending");
        run.firstChild.textContent = localize("Import");
        if (!panel.isConnected) return;
        result.replaceChildren(h("span", { text: describe(browser, report) }));
        // New sign-ins only reach pages that load again.
        if (report.counts.signins) {
          const reload = h("button", { type: "button", class: "settings-mini", text: localize("Reload pages") });
          reload.addEventListener("click", () => { reloadSignedInPages(); reload.disabled = true; });
          result.append(reload);
        }
        result.classList.add("shown");
      });
      details.replaceChildren(...[
        h("div", { class: "import-actions" },
          h("div", { class: "import-kinds", role: "group", "aria-label": localize("What to bring over from {browser}", { browser: browser.label }) }, ...pills), run),
        where.textContent ? where : null,
        lockedNote,
        result].filter(Boolean));
      if (animationsAllowed()) details.animate([{ opacity: 0, transform: "translateY(-4px)" }, { opacity: 1, transform: "none" }], { duration: 200, easing: "cubic-bezier(0, 0, .58, 1)" });
    };

    // Inside the sandbox (sandbox.js) other browsers' folders are not there, so
    // Still does not claim to have looked: the person hands over one file or one folder.
    const handOver = () => {
      const say = (text) => details.replaceChildren(h("p", { class: "import-result shown", role: "status", text }));
      const choice = (text, folder, use) => {
        const node = h("button", { type: "button", class: folder ? "settings-mini import-folder" : "settings-mini strong import-run", text });
        node.addEventListener("click", async () => {
          if (busy) return;
          busy = true;
          try {
            const path = await lazy.StillImport.pick(W, { folder });
            if (path) await use(path);
          } catch (error) { console.error("Still import failed", error); say(localize("That could not be read.")); }
          busy = false;
        });
        return node;
      };
      panel.replaceChildren(
        h("p", { class: "import-empty", text: localize("Still cannot look into other browsers' folders. Save the bookmarks to a file there and open it here, or choose the browser's profile folder.") }),
        h("div", { class: "import-actions" },
          choice(localize("Choose a profile folder…"), true, async (path) => {
            const browser = await lazy.StillImport.browserIn(path);
            if (browser) showDetails(browser);
            else say(localize("No bookmarks, history or sign-ins in that folder. It is the one that holds the browser's profile."));
          }),
          choice(localize("Open a bookmarks file…"), false, async (path) => {
            say(describe({ label: path.split("/").pop() }, { counts: await lazy.StillImport.importBookmarksFile(path), done: ["bookmarks"], problems: [] }));
          })),
        h("small", { class: "import-where", text: localize("Profile folders are hidden, so type the place in the dialog. Firefox: ~/.mozilla/firefox, ~/.config/mozilla/firefox. Chrome: ~/.config/google-chrome") }),
        details, other);
    };

    const fill = async () => {
      if (lazy.StillHost.sandboxed) { browsers = []; handOver(); return; }
      panel.replaceChildren(h("p", { class: "import-empty", text: localize("Looking for browsers…") }));
      try { browsers = await lazy.StillImport.findBrowsers(); } catch (error) { console.error(error); browsers = []; }
      if (!panel.isConnected && panel.hidden) return;
      if (!browsers.length) {
        panel.replaceChildren(h("p", { class: "import-empty", text: localize("No other browser with bookmarks, history or sign-ins was found on this computer.") }), other);
        return;
      }
      const first = browsers.length === 1 ? browsers[0].id : null;
      const picker = logoRow(localize("Browser"), browsers.map((browser) => ({ id: browser.id, name: browser.label, node: browserLogo(browser) })), first, {
        onPick: (id) => { if (!busy) showDetails(browsers.find((browser) => browser.id === id)); }, small: true
      });
      panel.replaceChildren(picker, details, other);
      showDetails(browsers.find((browser) => browser.id === first));
    };

    toggle.addEventListener("click", () => {
      const open = panel.hidden;
      panel.hidden = !open;
      toggle.setAttribute("aria-expanded", String(open));
      if (open && !browsers) fill();
      if (open && animationsAllowed()) panel.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: "cubic-bezier(0, 0, .58, 1)" });
    });
    return [toggle, panel];
  }

  // ---- phone: Still for Android pairs by scanning a code here, then
  // syncs over the tailnet (StillSync.sys.mjs). Paired phones say when they
  // last synced and can be removed.
  const phoneState = { code: null, expires: 0, timer: null, refresh: null, closeTimer: null };

  function syncedText(device) {
    const synced = syncedWhen(device);
    // Which Still the phone runs, from its last sync ("0.3.0 (14)" shows as "Still 0.3.0").
    const version = typeof device.app === "string" ? device.app.split(" ")[0] : "";
    return version ? `${synced} · Still ${version}` : synced;
  }

  function syncedWhen(device) {
    if (!device.lastSeen || device.lastSeen <= device.created) return localize("Connected, waiting for first sync");
    return localize("Synced {when}", { when: StillUI.sinceWords(device.lastSeen, lang) });
  }

  // The connection code as round dots, with the three corner marks as rounded
  // rings around rounded squares (radii concentric), dark on white so every
  // camera reads it in every theme.
  function qrGraphic(text) {
    const { size, modules } = lazy.StillQR.encodeQR(text);
    const svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", `0 0 ${size} ${size}`);
    svg.setAttribute("class", "pair-qr-code");
    svg.setAttribute("aria-hidden", "true");
    const corner = (x, y) => (x < 7 && y < 7) || (x >= size - 7 && y < 7) || (x < 7 && y >= size - 7);
    let d = "";
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (modules[y][x] && !corner(x, y)) d += `M${x + 0.5} ${y + 0.07}a.43.43 0 1 0 0 .86a.43.43 0 1 0 0-.86`;
      }
    }
    const dots = document.createElementNS(SVG, "path");
    dots.setAttribute("d", d);
    svg.append(dots);
    for (const [x, y] of [[0, 0], [size - 7, 0], [0, size - 7]]) {
      const ring = document.createElementNS(SVG, "rect");
      for (const [k, v] of Object.entries({ x: x + 0.5, y: y + 0.5, width: 6, height: 6, rx: 2.5, class: "ring" })) ring.setAttribute(k, v);
      const core = document.createElementNS(SVG, "rect");
      for (const [k, v] of Object.entries({ x: x + 2, y: y + 2, width: 3, height: 3, rx: 1 })) core.setAttribute(k, v);
      svg.append(ring, core);
    }
    return svg;
  }

  function phoneSection() {
    const rows = h("div", { class: "st-settings-rows phone-rows" });
    const pairRow = settingAction(localize("Share bookmarks and passwords"),
      localize("With your phone or another computer, over Tailscale. History comes too, and phones also share site sign-ins."),
      () => (phoneState.code || !card.hidden ? closePairing() : openPairing()));
    pairRow.classList.add("pair-toggle", "mode");
    pairRow.prepend(h("span", { class: "settings-mode-icon" }, icon("plus")));
    pairRow.setAttribute("aria-expanded", "false");
    pairRow.setAttribute("aria-controls", "still-pair-card");
    const join = settingAction(localize("Connect to Home"), localize("Bookmarks, passwords and history through your own home"), () => {
      if (rows.querySelector(".logo-form")) return;
      closePairing();
      const form = addForm([
        { label: localize("Home address"), placeholder: localize("Home address") },
        { label: localize("Connection code"), placeholder: localize("Connection code"), type: "password" }
      ], ([host, code]) => {
        if (!host || !code) return { index: host ? 1 : 0 };
        save.disabled = true;
        save.textContent = localize("Connecting");
        lazy.StillSync.joinHome(host, code).then(render, (error) => {
          save.disabled = false;
          save.textContent = localize("Connect");
          showError(error.status === 410 ? localize("Show a new code and try again.") :
            error.message?.includes("Update Still") ? localize(error.message) : localize("Check the address, connection code and Tailscale connection."));
        });
      }, () => form.remove());
      const save = form.querySelector(".strong");
      save.textContent = localize("Connect");
      form.querySelector("input[type=password]").autocomplete = "off";
      rows.append(form);
    });
    const card = h("div", { id: "still-pair-card", class: "pair-card", hidden: true });

    // Disconnected at once, with Undo: nobody has to connect again for a slip.
    const gone = (device, back, finish) => showToast(localize("{device} no longer syncs with Still here.", { device }), { label: localize("Undo"),
      run: () => back().catch((error) => { console.error(error); showError(localize("Check that Tailscale is running and try again.")); }),
      onClose: (undone) => { if (!undone) finish?.(); } });

    async function render() {
      if (!rows.isConnected && rows.childElementCount) return;
      let status = { devices: [] };
      try { status = await lazy.StillSync.status(); } catch (error) { console.error(error); }
      if (status.home) {
        const home = status.home;
        const note = home.syncing ? localize("Syncing") : home.problem && localize(home.problem) || (home.lastSeen ? syncedWhen(home) : localize("Waiting for first sync"));
        const sync = h("button", { type: "button", class: "settings-mini strong", text: localize("Sync now") });
        const leave = h("button", { type: "button", class: "settings-mini", text: localize("Disconnect") });
        sync.disabled = leave.disabled = home.syncing;
        sync.addEventListener("click", () => lazy.StillSync.syncHome());
        leave.addEventListener("click", async () => {
          leave.disabled = true;
          if (!await lazy.StillSync.leaveHome()) { render(); return; }
          gone(home.name, () => lazy.StillSync.returnHome(), async () => {
            if (!await lazy.StillSync.finishLeaving()) showToast(localize("Disconnected here. Disconnect this device at Home too."));
          });
        });
        rows.replaceChildren(h("div", { class: "st-settings-row st-info with-value device-row" }, icon("computer", "settings-device-icon"),
          h("span", { class: "st-settings-copy" }, h("strong", { text: localize("Home") + ": " + home.name }), h("small", { text: note })),
          h("span", { class: "logo-form-actions" }, sync, leave)));
        return;
      }
      const deviceRows = status.devices.map((device) => {
        const remove = h("button", { type: "button", class: "settings-mini", text: localize("Disconnect"), "aria-label": localize("Disconnect") + " " + device.name });
        remove.addEventListener("click", () => {
          remove.disabled = true;
          lazy.StillSync.revoke(device.id).then((kept) => gone(device.name, () => lazy.StillSync.restore(kept)),
            () => { remove.disabled = false; showError("Could not disconnect the device."); });
        });
        return h("div", { class: "st-settings-row st-info with-value device-row" },
          icon(device.model === "Still Desktop" ? "computer" : "phone", "settings-device-icon"),
          h("span", { class: "st-settings-copy" }, h("strong", { text: device.name }), h("small", { text: [device.model !== device.name ? device.model : "", syncedText(device)].filter(Boolean).join(" · ") })),
          h("span", { class: "settings-value-wrap" }, remove));
      });
      pairRow.querySelector("strong").textContent = localize(status.devices.length ? "Share with another device" : "Share bookmarks and passwords");
      rows.replaceChildren(...deviceRows, pairRow, card, ...(status.devices.length ? [] : [join]));
    }

    function countdown(left) {
      const seconds = Math.max(0, Math.ceil(left / 1000));
      return `${localize("Runs out in")} ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
    }

    async function openPairing() {
      clearTimeout(phoneState.closeTimer);
      rows.querySelector(".logo-form")?.remove();
      pairRow.setAttribute("aria-expanded", "true");
      card.hidden = false;
      card.classList.remove("paired", "expired");
      card.replaceChildren(h("div", { class: "pair-qr pending" }), h("div", { class: "pair-copy" }, h("strong", { text: localize("Getting a code ready") })));
      if (animationsAllowed()) card.animate([{ opacity: 0, translate: "0 -6px" }, { opacity: 1, translate: "0 0" }], { duration: 240, easing: "cubic-bezier(.16, 1, .3, 1)" });
      let pairing;
      try {
        pairing = await lazy.StillSync.beginPairing();
      } catch (error) {
        card.replaceChildren(h("div", { class: "pair-copy" }, h("strong", { text: localize("Connecting needs Tailscale") }),
          h("small", { text: error?.message?.includes("Tailscale") ? localize(error.message) : localize("Check that Tailscale is running and try again.") })));
        return;
      }
      if (card.hidden) { lazy.StillSync.endPairing(pairing.code).catch(() => {}); return; }
      phoneState.code = pairing.code;
      phoneState.expires = pairing.expires;
      let graphic;
      try { graphic = qrGraphic(pairing.uri); } catch (error) {
        console.error(error);
        card.replaceChildren(h("div", { class: "pair-copy" }, h("strong", { text: localize("Could not draw the code") }), h("small", { text: localize("Close this and try again.") })));
        return;
      }
      const qr = h("div", { class: "pair-qr", role: "img", "aria-label": localize("Connection code for Still on your phone") }, graphic);
      const time = h("small", { class: "pair-time", text: countdown(pairing.expires - Date.now()) });
      const again = h("button", { type: "button", class: "settings-mini", text: localize("New code"), hidden: true });
      again.addEventListener("click", () => { lazy.StillSync.endPairing(phoneState.code).catch(() => {}); openPairing(); });
      card.replaceChildren(qr, h("div", { class: "pair-copy" },
        h("strong", { text: localize("Scan or enter the code") }),
        h("small", { text: localize("Choose Connect to Home and enter this address and code.") + " " + pairing.host + ":" + pairing.port }),
        h("span", { class: "pair-typed" }, h("small", { text: localize("Code") }), h("strong", { class: "pair-short", text: pairing.short, "aria-label": `${localize("Code")} ${pairing.short.split("").join(" ")}` })),
        h("span", { class: "pair-foot" }, time, again)));
      if (animationsAllowed()) qr.animate([{ opacity: 0, scale: 0.96 }, { opacity: 1, scale: 1 }], { duration: 320, easing: "cubic-bezier(.23, 1, .32, 1)" });
      clearInterval(phoneState.timer);
      phoneState.timer = setInterval(() => {
        const left = phoneState.expires - Date.now();
        time.textContent = left > 0 ? countdown(left) : localize("This code ran out");
        if (left <= 0) {
          clearInterval(phoneState.timer);
          card.classList.add("expired");
          again.hidden = false;
          lazy.StillSync.endPairing(phoneState.code).catch(() => {});
          phoneState.code = null;
        }
      }, 1000);
    }

    function closePairing() {
      clearInterval(phoneState.timer);
      clearTimeout(phoneState.closeTimer);
      if (phoneState.code) lazy.StillSync.endPairing(phoneState.code).catch(() => {});
      phoneState.code = null;
      pairRow.setAttribute("aria-expanded", "false");
      card.hidden = true;
      card.replaceChildren();
    }

    function paired(device) {
      if (card.hidden) return render();
      clearInterval(phoneState.timer);
      phoneState.code = null;
      card.classList.add("paired");
      const check = icon("check", "pair-check");
      check.firstChild.setAttribute("pathLength", "1");
      card.replaceChildren(h("div", { class: "pair-done" }, check),
        h("div", { class: "pair-copy" }, h("strong", { text: localize("Connected to") + " " + device.name }), h("small", { text: localize("It syncs whenever both are on your tailnet.") })));
      phoneState.closeTimer = setTimeout(() => { closePairing(); render(); }, 2600);
    }

    phoneState.refresh = (event) => {
      if (!rows.isConnected) return;
      if (event?.type === "paired") paired(event.device);
      else render();
    };
    phoneState.close = closePairing;
    render();
    return rows;
  }

  try {
    const stopListening = lazy.StillSync.addListener((event) => phoneState.refresh?.(event));
    window.addEventListener("unload", () => { stopListening(); phoneState.close?.(); }, { once: true });
  } catch (error) { console.error(error); }

  function removeChoice(pref, id, redraw, restoreSelection) {
    const list = readJsonPref(pref);
    const index = list.findIndex(item => item.id === id);
    if (index < 0) return;
    const [removed] = list.splice(index, 1);
    Services.prefs.setStringPref(pref, JSON.stringify(list));
    showToast(localize("Removed"), { label: localize("Undo"), run() {
      const current = readJsonPref(pref);
      if (current.some(item => item.id === id)) return;
      current.splice(index, 0, removed);
      Services.prefs.setStringPref(pref, JSON.stringify(current));
      restoreSelection();
      redraw();
    } });
  }

  /** Builds the page. packs and onPacks: the engine, and what opens its page. */
  async function build({ packs, onPacks }) {
    // A setting the packs know of (contracts/settings.json) is kept with them.
    const kept = (key, title, note = "") => settingSwitch(localize(title), localize(note), packs.setting(key), (on) => own(() => packs.setUserSetting(key, on)));
    let detected = "";
    try { detected = await lazy.StillShared.gridApiServer(); } catch {}

    // ---- search
    const searchBox = h("div", { class: "settings-block", "data-section": "search" });
    const searchExtra = h("div");
    const aiChoice = () => Services.prefs.getStringPref("still.search.ai", "").trim();
    const summaryRows = () => {
      const custom = /^https?:\/\//.test(aiChoice()) ? aiChoice() : "";
      const endpoint = custom || detected;
      const on = aiChoice() !== "off" && Boolean(endpoint);
      const model = h("span", { class: "settings-value mono", text: localize("Checking…") });
      const runCheck = (url) => {
        if (!url) { model.textContent = localize("No endpoint"); return; }
        model.textContent = localize("Checking…");
        checkSummaryModel(url).then(({ model: name, seconds }) => { model.textContent = `${name} · ${seconds.toFixed(1)} s`; model.title = name; },
          (error) => { console.warn("Still search summaries:", error); model.textContent = localize("Not answering"); });
      };
      const field = h("input", { class: "settings-field", type: "url", spellcheck: "false", value: custom, placeholder: detected || "https://your-server/", "aria-label": localize("Summary endpoint") });
      field.addEventListener("change", () => {
        const value = field.value.trim();
        if (value && !/^https?:\/\//.test(value)) { field.setAttribute("aria-invalid", "true"); return; }
        field.removeAttribute("aria-invalid");
        Services.prefs.setStringPref("still.search.ai", value);
        lazy.StillShared.refreshSearchConfig?.().catch(console.error);
        runCheck(value || detected);
      });
      field.addEventListener("keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); field.blur(); } });
      const details = [
        h("div", { class: "st-settings-row st-info with-value" }, h("span", { class: "st-settings-copy" }, h("strong", { text: localize("Model") })), h("span", { class: "settings-value-wrap" }, model)),
        h("label", { class: "st-settings-row field-row" }, h("span", { class: "st-settings-copy" }, h("strong", { text: localize("Endpoint") })), field)
      ];
      for (const node of details) node.hidden = !on;
      const toggle = settingSwitch(localize("AI summaries"), "", on, (next) => {
        Services.prefs.setStringPref("still.search.ai", next ? custom : "off");
        lazy.StillShared.refreshSearchConfig?.().catch(console.error);
        for (const node of details) node.hidden = !next;
        if (next) runCheck(endpoint);
      });
      if (!endpoint) toggle.setAttribute("aria-disabled", "true");
      if (on) runCheck(endpoint);
      return card(toggle, ...details);
    };
    const renderSearch = () => {
      const engines = lazy.StillShared.searchEngines || [];
      const chosen = lazy.StillShared.searchEngine?.().id || "still";
      // Summaries exist for Still Search and for SearXNG's own pages.
      const extra = () => searchExtra.replaceChildren(...(["still", "searxng"].includes(lazy.StillShared.searchEngine?.().id || "still") ? [summaryRows()] : []));
      const applyEngine = (id) => {
        Services.prefs.setStringPref("still.search.engine", id);
        lazy.StillShared.refreshSearchConfig?.().catch(console.error);
        lazy.StillShared.setSearchEngine?.();
      };
      const picker = logoRow(localize("Search engine"), engines, chosen, {
        onPick: (id) => { applyEngine(id); extra(); },
        onRemove: (id) => {
          const selected = lazy.StillShared.searchEngine?.().id === id;
          removeChoice("still.search.custom", id, renderSearch, () => {
            if (selected && lazy.StillShared.searchEngine?.().id === "still") applyEngine(id);
          });
          if (selected) applyEngine("still");
          renderSearch();
        },
        onAdd: (button, restore) => {
          searchExtra.replaceChildren(addForm([
            { label: localize("Search address"), type: "url", placeholder: "https://example.com/search?q={q}" },
            { label: localize("Name"), placeholder: localize("Name (optional)") }
          ], ([url, name]) => {
            if (!/^https?:\/\/.+/.test(url)) return { index: 0 };
            const template = url.includes("{q}") ? url : url.includes("%s") ? url.replace("%s", "{q}") : `${url}${/[?&=]$/.test(url) ? "" : (url.includes("?") ? "&q=" : "?q=")}{q}`;
            const id = `custom-${Date.now().toString(36)}`;
            Services.prefs.setStringPref("still.search.custom", JSON.stringify([...readJsonPref("still.search.custom"), { id, name, url: template }]));
            applyEngine(id);
            renderSearch();
            return null;
          }, () => { restore(); extra(); }));
        }
      });
      searchBox.replaceChildren(picker, searchExtra);
      extra();
    };
    renderSearch();

    // ---- side chat
    const chat = W.StillChat;
    const chatBox = h("div", { class: "settings-block", "data-section": "chat" });
    const chatExtra = h("div");
    const renderChat = () => {
      const agents = chat?.agents?.() || [];
      const chosen = Services.prefs.getStringPref("still.chat.agent", "codex");
      const showChoices = (id) => {
        const agent = agents.find((candidate) => candidate.id === id);
        if (!agent || !chat) { chatExtra.replaceChildren(); return; }
        const rows = card();
        // The agent's own options, in a steady order: which harness (T3),
        // model, reasoning as a slider, speed and other switches, then mode.
        const ORDER = { harness: -1, model: 0, thought_level: 1, model_config: 2, mode: 3 };
        const reload = () => chat.loadChoices(agent.id).then((options) => { if (rows.isConnected) fill(options); }, () => {});
        const fill = (options) => {
          const sorted = [...options].filter((choice) => choice.values.length > 1).sort((a, b) => (ORDER[a.category] ?? 4) - (ORDER[b.category] ?? 4));
          const harness = sorted.find((choice) => choice.category === "harness");
          const harnessRow = harness ? iconSelect(localize("Harness"), harness.values.map((item) => ({ id: item.value, name: item.name, description: item.description || "", logo: harnessLogo(item.value) })),
            harness.values.some((item) => item.value === chat.savedChoice(agent.id, harness.id)) ? chat.savedChoice(agent.id, harness.id) : harness.value,
            (id) => { chat.applyChoice(agent.id, harness.id, id); reload(); }) : null;
          rows.replaceChildren(...(harnessRow ? [harnessRow] : []), ...sorted.filter((choice) => choice !== harness).map((choice) => {
            const saved = chat.savedChoice(agent.id, choice.id);
            const current = choice.values.some((item) => item.value === saved) ? saved : choice.value;
            const apply = (value) => {
              chat.applyChoice(agent.id, choice.id, value);
              // T3's options belong to the model: show the new model's own.
              if (agent.kind === "t3" && choice.category === "model") reload();
            };
            if (choice.category === "thought_level") return effortRow(localize("Reasoning"), choice, current, apply);
            const pair = switchPair(choice);
            if (pair) {
              // Ultracode is not a reasoning level: it lets the agent hand a
              // big task to many agents at once.
              const ultracode = /ultracode/i.test(`${choice.id} ${choice.name}`);
              const note = pair.note && localize(pair.note) || (ultracode ? localize("Hands big tasks to many agents at once. Uses more of your limits.") : "");
              const row = settingSwitch(localize(pair.label), note, current === pair.on, (on) => apply(on ? pair.on : pair.off));
              if (ultracode) row.classList.add("ultracode");
              return row;
            }
            return iconSelect(choice.category === "model" ? localize("Model") : localize(choice.name),
              choice.values.map((item) => ({ id: item.value, name: item.name, description: item.description || "", logo: undefined })), current, apply,
              { byClass: choice.category === "model" });
          }));
        };
        const known = chat.knownChoices(agent.id);
        if (known.length) fill(known);
        else rows.replaceChildren(h("div", { class: "st-settings-row st-info with-value" }, h("span", { class: "st-settings-copy" }, h("small", { text: localize("Asking {agent} what it offers…", { agent: agent.name }) }))));
        // Ask again when what we know is old, so new models show up.
        if (!known.length || chat.choicesAge(agent.id) > 10 * 60 * 1000) {
          chat.loadChoices(agent.id).then((options) => { if (rows.isConnected) fill(options); },
            (error) => { console.error(error); if (rows.isConnected && !known.length) rows.replaceChildren(h("div", { class: "st-settings-row st-info with-value" }, h("span", { class: "st-settings-copy" }, h("small", { text: localize("{agent} did not answer.", { agent: agent.name }) })))); });
        }
        chatExtra.replaceChildren(rows);
      };
      const items = agents.map((agent) => {
        const logo = AGENT_LOGOS[agent.id] || "";
        return { id: agent.id, name: agent.name, logo, node: logo ? null : siteLogo(agent), custom: !logo };
      });
      const picker = logoRow(localize("Side chat"), items, chosen, {
        onPick: (id) => { chat?.selectAgent(id); showChoices(id); },
        onRemove: (id) => {
          const selected = Services.prefs.getStringPref("still.chat.agent", "codex") === id;
          removeChoice("still.chat.agents", id, renderChat, () => {
            if (selected && Services.prefs.getStringPref("still.chat.agent", "codex") === "codex") chat?.selectAgent(id);
          });
          if (selected) chat?.selectAgent("codex");
          renderChat();
        },
        onAdd: (button, restore) => {
          chatExtra.replaceChildren(addForm([
            { label: localize("Endpoint"), type: "url", placeholder: localize("OpenAI-style server"), value: detected },
            { label: localize("Name"), placeholder: localize("Name"), value: detected ? localize("Home") : "" },
            { label: localize("API key"), type: "password", placeholder: localize("API key (if it needs one)") }
          ], ([endpoint, name, key]) => {
            if (!/^https?:\/\/.+/.test(endpoint)) return { index: 0 };
            const id = `custom-${Date.now().toString(36)}`;
            Services.prefs.setStringPref("still.chat.agents", JSON.stringify([...readJsonPref("still.chat.agents"),
              { id, name: name || new URL(endpoint).host, kind: "openai", endpoint, ...(key ? { key } : {}) }]));
            chat?.selectAgent(id);
            renderChat();
            return null;
          }, () => { restore(); showChoices(Services.prefs.getStringPref("still.chat.agent", "codex")); }));
        }
      });
      chatBox.replaceChildren(picker, chatExtra);
      showChoices(chosen);
    };
    renderChat();

    // ---- agents
    // Off until turned on, and the kit's sheet first says in plain words what
    // an agent can do as you. Then each agent asks once by name, and the ones
    // allowed are listed here to take back.
    const connected = [...new Set(agentState.clients)];
    const agentsOn = Services.prefs.getBoolPref("still.agent.enabled", false);
    let allowedNodes = [];
    const paintAllowed = () => {
      const names = lazy.StillAgent.allowedAgents();
      const nodes = names.length ? names.map((name) => {
        const row = settingInfo(name, "", { note: localize("Allowed to use Still") });
        const remove = h("button", { type: "button", class: "settings-mini", text: localize("Remove"), "aria-label": localize("Remove") + " " + name });
        remove.addEventListener("click", () => {
          lazy.StillAgent.forget(name);
          paintAllowed();
          showToast(localize("Removed") + ": " + name, { label: localize("Undo"), run: () => { lazy.StillAgent.restoreAllowed(name); paintAllowed(); } });
        });
        row.querySelector(".settings-value-wrap").replaceChildren(remove);
        return row;
      }) : [settingInfo(localize("Allowed"), localize("Nobody yet. Each agent asks the first time"))];
      const on = Services.prefs.getBoolPref("still.agent.enabled", false);
      for (const node of nodes) node.hidden = !on;
      if (allowedNodes[0]?.parentNode) allowedNodes[0].before(...nodes);
      for (const node of allowedNodes) node.remove();
      allowedNodes = nodes;
    };
    paintAllowed();
    const connectRows = [
      settingInfo(localize("Connect with"), "still mcp", { mono: true, copy: true }),
      settingInfo(localize("Connected"), connected.length ? listed(connected) : localize("Nobody right now"))
    ];
    const liveRow = settingSwitch(localize("Live view"), "", agentViewEnabled(), (on) => { Services.prefs.setBoolPref(PREFS.AGENT_VIEW, on); if (!on) hideAgentView(); });
    const agentRows = () => [...connectRows, ...allowedNodes, liveRow];
    for (const row of agentRows()) row.hidden = !agentsOn;
    const setAgents = (on) => {
      Services.prefs.setBoolPref("still.agent.enabled", on);
      for (const row of agentRows()) row.hidden = !on;
      if (!on) lazy.StillAgent.disconnectAll().catch(console.error);
    };
    const agentsWhat = () => [localize("An agent you allow acts as you in Still. It can:"),
      ...[localize("Use the sites you are signed in to, like your mail and accounts"), localize("Click, type and send forms, also purchases and messages"),
        localize("Read every page it opens, and see the slots you have open"), localize("Sign in with your saved passwords, without seeing them")].map((line) => `\u2022 ${line}`),
      localize("Each agent asks you once before it starts. Turn this off to stop them all at once.")].join("\n");

    // ---- browsing
    const adBlocker = await adBlockAddon();
    const boolPref = (name, fallback) => Services.prefs.getBoolPref(name, fallback);
    const browsing = [
      kept("peek_links", "Peek at links", "Shift+click a link to look at it without using a slot"),
      settingSwitch(localize("Block ads"), localize("Uses uBlock Origin, added from Mozilla's add-on site the first time"),
        Boolean(adBlocker?.isActive), (on, row) => setAdBlock(on, row)),
      settingSwitch(localize("Sites can ask to send notifications"), localize("Sites you already allowed keep sending them"),
        Services.prefs.getIntPref("permissions.default.desktop-notification", 0) !== 2,
        (on) => Services.prefs.setIntPref("permissions.default.desktop-notification", on ? 0 : 2))];

    // ---- more
    const tab = W.gBrowser.selectedTab;
    // Only a web page has permissions of its own: Still's start page is an address inside Still.
    const siteHost = (() => { try { const { protocol, host } = new URL(tabUrl(tab)); return /^https?:$/.test(protocol) ? host : ""; } catch { return ""; } })();
    const more = [
      (() => {
        const power = (() => { try { return lazy.StillShared.power(); } catch { return { present: false }; } })();
        if (!power.present) return null;
        return settingSwitch(localize("Save battery when unplugged"),
          power.battery ? (power.saving ? localize("On battery now: saving") : localize("On battery now")) : localize("Plugged in now"),
          Services.prefs.getBoolPref("still.power.saver", true), (on) => Services.prefs.setBoolPref("still.power.saver", on));
      })(),
      settingSwitch(localize("Sleep unused slots"), localize("Slots you have not opened for 30 minutes (10 on battery) free their memory and reload when you open them"),
        Services.prefs.getBoolPref("still.slots.sleep", false), (on) => Services.prefs.setBoolPref("still.slots.sleep", on)),
      settingSwitch(localize("Connect to links ahead"), localize("Pages you open from a link start loading sooner"),
        boolPref("still.speed.preconnect", true), (on) => Services.prefs.setBoolPref("still.speed.preconnect", on)),
      settingSwitch(localize("Remove trackers from links"), "",
        boolPref("privacy.query_stripping.enabled", true), (on) => Services.prefs.setBoolPref("privacy.query_stripping.enabled", on)),
      settingSwitch(localize("Ask sites not to sell or share your data"), "",
        boolPref("privacy.globalprivacycontrol.enabled", true), (on) => Services.prefs.setBoolPref("privacy.globalprivacycontrol.enabled", on)),
      kept("dock_slide", "Dock slide"),
      siteHost ? settingAction(localize("Permissions for {site}", { site: siteHost }), "", () => { hide(); renderPermissions(); }) : null,
      ...importRows()].filter(Boolean);

    const notes = await readWhatsNew();
    const update = updates();
    const page = StillUI.settingsPage({
      lang, app: { name: "Still", version: notes?.version || Services.prefs.getStringPref("still.version", "") }, onClose: hide,
      labels: { agentsWhat },
      groups: [
        { id: "search", title: localize("Search"), picker: searchBox },
        { id: "chat", title: localize("Side chat"), picker: chatBox },
        { id: "reading", title: localize("Reading"), rows: [kept("reading_progress", "Reading progress", "A thin line shows how far you are")] },
        { id: "browsing", title: localize("Browsing"), rows: browsing },
        { id: "browsing-sync", title: localize("Bookmarks, passwords and history"), picker: phoneSection() },
        { id: "tool", title: localize("Tool button"), picker: buttonWheel() }
      ],
      packs, onPacks,
      theme: { rows: [kept("pages_follow_theme", "Pages follow your theme", "Bright sites turn dark while Still is dark")] },
      agents: { on: agentsOn, onChange: setAgents },
      devices: { host: devices },
      language: { value: Services.prefs.getStringPref("still.language", "") || "system", onChange(value) {
        const language = value === "system" ? "" : value;
        Services.prefs.setStringPref("still.language", language);
        lazy.StillShared.refreshSearchConfig().catch(console.error);
        // The window is built in one language: it is another one from the next start.
        const translate = W.stillTranslator(language || Services.locale.systemLocale);
        showToast(translate("Restart Still to change the language"), { label: translate("Restart now"), run: () => ChromeUtils.importESModule("resource://still/StillHost.sys.mjs").StillHost.restart().catch(console.error) });
      } },
      more,
      updates: { ...update.spec, onWhatsNew: notes ? () => showWhatsNew(notes) : null }
    });
    page.querySelector('[data-row="agents"]').after(...agentRows());
    /** Called once the page is in the document. */
    page.shown = () => update.follow(page);
    /** Opens the browser import, folded under More. */
    page.openImport = () => {
      const fold = page.querySelector('[data-group="more"] .st-more');
      if (fold.getAttribute("aria-expanded") !== "true") fold.click();
      const toggle = page.querySelector(".import-toggle");
      if (toggle.getAttribute("aria-expanded") !== "true") toggle.click();
      requestAnimationFrame(() => toggle.scrollIntoView({ block: "start", behavior: animationsAllowed() ? "smooth" : "instant" }));
    };
    return page;
  }

  return { build, devices, choosing: () => choosing, close() { phoneState.close?.(); devices?.close(); } };
};

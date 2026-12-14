// Still's side chat: a panel on the right where you tell an agent what to do
// on the web, and it does it in Still with your sign-ins (StillChat.sys.mjs
// runs the agent). Loaded after still-window.js into each browser window.
//
// Opening: Ctrl+E, the universal button's "Side chat" mode, or resting the
// pointer at the window's right edge. Closing takes the close button (or
// Ctrl+E again), so it never disappears while you read.
(function stillChat() {
  "use strict";
  if (window.StillChat || !window.StillChrome) return;

  const HTML = "http://www.w3.org/1999/xhtml";
  const SVG = "http://www.w3.org/2000/svg";
  const PREF_AGENT = "still.chat.agent";
  const PREF_WIDTH = "still.chat.width";
  const PREF_EDGE = "still.chat.edgeOpen";
  const PREF_CHOICE = "still.chat.choice.";
  const PREF_OPTIONS = "still.chat.options.";
  const EDGE_DWELL_MS = 280;
  // Motion (DESIGN.md, "Side chat").
  const EASE_DRAWER = "cubic-bezier(.32, .72, 0, 1)";
  const EASE_OUT = "cubic-bezier(0, 0, .58, 1)";
  const EASE_OUT_STRONG = "cubic-bezier(.23, 1, .32, 1)";
  const EASE_IN = "cubic-bezier(.42, 0, 1, 1)";
  const ARRIVE_MS = 380;
  const LEAVE_MS = 210;
  const MODELS_SHOWN = 5;
  const lazy = {};
  ChromeUtils.defineESModuleGetters(lazy, {
    StillChat: "resource://still/StillChat.sys.mjs",
    StillShared: "resource://still/StillShared.sys.mjs"
  });
  const still = window.StillChrome;
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

  function h(tag, props = {}, ...children) {
    const element = document.createElementNS(HTML, tag);
    for (const [key, value] of Object.entries(props)) {
      if (value === undefined || value === null || value === false) continue;
      if (key === "class") element.className = value;
      else if (key === "text") element.textContent = value;
      else if (key.startsWith("on")) element.addEventListener(key.slice(2), value);
      else element.setAttribute(key, value === true ? "" : String(value));
    }
    element.append(...children.filter((child) => child !== null && child !== undefined && child !== false));
    return element;
  }

  function icon(paths, className = "") {
    const svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    if (className) svg.setAttribute("class", className);
    for (const d of paths) {
      const path = document.createElementNS(SVG, "path");
      path.setAttribute("d", d);
      svg.append(path);
    }
    return svg;
  }

  const ICONS = {
    close: ["m7.5 7.5 9 9m0-9-9 9"],
    plus: ["M12 6.5v11M6.5 12h11"],
    send: ["M12 18.5v-13m-5 5 5-5 5 5"],
    stop: ["M8.5 8.5h7v7h-7z"],
    chevron: ["m8 10 4 4 4-4"],
    check: ["m6.5 12.5 3.5 3.5 7.5-8"],
    cross: ["m8 8 8 8m0-8-8 8"],
    page: ["M7 4.5h7l3.5 3.5v11.5H7z", "M13.5 4.5V8.5h4"],
    mic: ["M12 4.5a2.6 2.6 0 0 0-2.6 2.6v4.6a2.6 2.6 0 0 0 5.2 0V7.1A2.6 2.6 0 0 0 12 4.5Z", "M6.8 11.4a5.2 5.2 0 0 0 10.4 0", "M12 16.6v2.9"],
    search: ["M10.8 16.1a5.3 5.3 0 1 0 0-10.6 5.3 5.3 0 0 0 0 10.6Z", "m14.7 14.7 3.8 3.8"]
  };

  function tabUrl(tab) {
    try { return tab.linkedBrowser.currentURI.spec; } catch { return ""; }
  }

  // A harness or agent logo; a missing file becomes its first letter.
  function logo(src, name, className = "chat-logo") {
    const box = h("span", { class: className, "aria-hidden": "true" });
    const letter = () => { box.classList.add("letter"); box.textContent = (name || "?").trim().charAt(0).toUpperCase(); };
    if (!src) { letter(); return box; }
    const img = h("img", { src, alt: "" });
    img.addEventListener("error", () => { img.remove(); letter(); }, { once: true });
    box.append(img);
    return box;
  }

  function agentLogo(agent) {
    if (!agent) return "";
    if (agent.logo) return agent.logo;
    if (agent.kind === "openai") return "";
    return lazy.StillChat.harnessLogo(agent.kind === "t3" ? "t3" : agent.id);
  }

  // ----------------------------------------------------------------- DOM

  const agentLogoBox = h("span", { class: "chat-agent-logo" });
  const agentLabel = h("span", { class: "chat-agent-name" });
  const agentButton = h("button", { type: "button", class: "chat-agent", "aria-haspopup": "menu", "aria-expanded": "false", title: "Choose the agent" },
    agentLogoBox, agentLabel, icon(ICONS.chevron, "chat-chevron"));
  const newButton = h("button", { type: "button", class: "chat-round chat-quiet", title: "New chat", "aria-label": "New chat" }, icon(ICONS.plus));
  const closeButton = h("button", { type: "button", class: "chat-round chat-quiet", title: "Close (Ctrl+E)", "aria-label": "Close side chat" }, icon(ICONS.close));
  const header = h("header", { class: "chat-head" }, agentButton, h("span", { class: "chat-spacer" }), newButton, closeButton);
  const log = h("div", { class: "chat-log", role: "log", "aria-live": "polite", "aria-relevant": "additions" });
  const empty = h("div", { class: "chat-empty" });
  const scroller = h("div", { class: "chat-scroll" }, empty, log);

  // The model picker: the harness's logo, the model and the reasoning level.
  const pickerLogo = h("span", { class: "chat-picker-logo" });
  const pickerName = h("span", { class: "chat-picker-name" });
  const pickerEffort = h("span", { class: "chat-picker-level", "aria-hidden": "true" });
  const picker = h("button", { type: "button", class: "chat-picker", "aria-haspopup": "menu", "aria-expanded": "false", hidden: true },
    pickerLogo, pickerName, pickerEffort, icon(ICONS.chevron, "chat-chevron"));
  const contextIcon = h("span", { class: "chat-context-icon" });
  const contextTitle = h("span", { class: "chat-context-title" });
  const contextToggle = h("button", { type: "button", class: "chat-context", "aria-pressed": "true" }, contextIcon, contextTitle);
  const bar = h("div", { class: "chat-bar" }, picker, contextToggle);

  // The composer island: a round field with round buttons on its curve.
  const input = h("textarea", { class: "chat-input", rows: "1", placeholder: "Tell it what to do on the web", "aria-label": "Message" });
  const waveCanvas = h("canvas", { class: "chat-wave-canvas", "aria-hidden": "true" });
  const waveTime = h("span", { class: "chat-wave-time", text: "0:00" });
  const waveLabel = h("span", { class: "chat-wave-label" });
  const wave = h("div", { class: "chat-wave", role: "status" }, waveCanvas, waveLabel, waveTime);
  const recCancel = h("button", { type: "button", class: "chat-round chat-rec-cancel", title: "Cancel (Esc)", "aria-label": "Cancel dictation" }, icon(ICONS.close));
  const micButton = h("button", { type: "button", class: "chat-round chat-mic", hidden: true, "aria-label": "Dictate" }, icon(ICONS.mic, "chat-mic-glyph"), icon(ICONS.check, "chat-mic-done"));
  const sendButton = h("button", { type: "button", class: "chat-round chat-send", title: "Send (Enter)", "aria-label": "Send" }, icon(ICONS.send));
  const island = h("div", { class: "chat-island" }, recCancel, h("div", { class: "chat-island-body" }, input, wave), micButton, sendButton);
  const hint = h("p", { class: "chat-hint", role: "status", "aria-live": "polite" });
  const composer = h("div", { class: "chat-composer" }, bar, hint, island);
  const resizer = h("div", { class: "chat-resizer", role: "separator", "aria-orientation": "vertical", "aria-label": "Resize side chat", tabindex: "0" });
  const menu = h("div", { class: "chat-menu", role: "menu", hidden: true });
  const panel = h("aside", { id: "still-chat", hidden: true, "aria-label": "Side chat" }, resizer, header, scroller, composer, menu);

  const host = document.getElementById("browser") || document.getElementById("tabbrowser-tabbox")?.parentNode;
  host?.append(panel);

  // ---------------------------------------------------------------- state

  const state = {
    open: false,
    agent: null,
    chat: null,
    busy: false,
    withPage: true,
    options: [],
    applied: new Set(),  // saved choices already applied to this chat
    current: null,       // the agent turn being written
    widthFrame: 0,
    edgeTimer: 0,
    motion: [],
    dictation: null,     // { agentId, backend }
    hintTimer: 0
  };

  function agents() {
    return lazy.StillChat.chatAgents();
  }

  function currentAgent() {
    const id = Services.prefs.getStringPref(PREF_AGENT, "codex");
    return agents().find((agent) => agent.id === id) || agents()[0];
  }

  function width() {
    const value = Services.prefs.getIntPref(PREF_WIDTH, 400);
    return Math.max(320, Math.min(Math.round(window.innerWidth * 0.6), value));
  }

  function applyWidth() {
    const w = width();
    panel.style.width = `${w}px`;
    document.documentElement.style.setProperty("--still-chat-open", state.open ? `${w}px` : "0px");
  }

  // ----------------------------------------------------------- open/close
  // Opening, the panel arrives over the page from beyond the edge on the
  // drawer curve, its header, conversation and composer following a beat
  // later; once it lands it takes its place beside the page. Closing, the
  // page takes its full width back at once and the panel leaves over it,
  // shorter, on ease-in. Either way the page reflows once, never during the
  // motion, and no empty strip ever shows beside it.

  function stopMotion() {
    for (const animation of state.motion) { try { animation.cancel(); } catch {} }
    state.motion = [];
  }

  // How far the panel is from its place right now (mid-motion).
  function currentShift() {
    const value = getComputedStyle(panel).translate;
    const x = parseFloat(value);
    return Number.isFinite(x) ? x : 0;
  }

  // Landed: beside the page from now on.
  function settle() {
    panel.classList.remove("floating");
    applyWidth();
  }

  function arrive(from = null) {
    stopMotion();
    if (reducedMotion.matches) {
      settle();
      state.motion = [panel.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 150, easing: EASE_OUT })];
      return;
    }
    const w = panel.getBoundingClientRect().width || width();
    const start = from ?? w;
    const animation = panel.animate([{ translate: `${start}px 0` }, { translate: "0 0" }],
      { duration: Math.max(160, ARRIVE_MS * (start / w)), easing: EASE_DRAWER });
    state.motion = [animation];
    animation.finished.then(() => { if (state.open && state.motion[0] === animation) settle(); }, () => {});
    // The contents follow the surface: from a full entrance only, so a
    // reopened panel mid-exit does not blink its contents.
    if (from === null) {
      [header, scroller, composer].forEach((part, i) => {
        state.motion.push(part.animate([{ opacity: 0, translate: "30px 0" }, { opacity: 1, translate: "0 0" }],
          { duration: 360, delay: 80 + i * 45, easing: EASE_OUT_STRONG, fill: "backwards" }));
      });
    }
  }

  function leave() {
    const from = currentShift();
    stopMotion();
    panel.classList.add("floating");
    const w = panel.getBoundingClientRect().width || width();
    const animation = reducedMotion.matches
      ? panel.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 120, easing: EASE_IN, fill: "forwards" })
      : panel.animate([{ translate: `${from}px 0` }, { translate: `${w}px 0` }],
        { duration: Math.max(90, LEAVE_MS * (1 - from / w)), easing: EASE_IN, fill: "forwards" });
    state.motion = [animation];
    animation.finished.then(() => {
      if (state.open || state.motion[0] !== animation) return;
      panel.hidden = true;
      panel.classList.remove("floating");
      stopMotion();
    }, () => {});
  }

  function open({ focus = true } = {}) {
    if (state.open) { if (focus) input.focus(); return; }
    const leaving = !panel.hidden && panel.classList.contains("floating");
    const from = leaving ? currentShift() : null;
    state.open = true;
    panel.classList.add("floating");
    panel.hidden = false;
    panel.style.width = `${width()}px`;
    renderContext();
    renderEmpty();
    ensureChat();
    refreshDictation();
    arrive(from);
    if (focus) input.focus({ preventScroll: true });
    still.state.chatOpen = true;
  }

  function close() {
    if (!state.open) return;
    state.open = false;
    hideMenu();
    cancelDictation();
    applyWidth();
    leave();
    still.state.chatOpen = false;
    if (panel.contains(document.activeElement)) gBrowser.selectedBrowser.focus();
  }

  function toggle() {
    if (state.open) close();
    else open();
  }

  closeButton.addEventListener("click", close);

  // Ctrl+E: Firefox uses it to focus a search bar that Still does not have.
  const commandSet = document.getElementById("mainCommandSet");
  const command = document.createXULElement("command");
  command.id = "still-cmd-chat";
  command.addEventListener("command", toggle);
  commandSet?.append(command);
  document.getElementById("key_search")?.setAttribute("command", "still-cmd-chat");

  // Resting the pointer at the window's right edge opens the chat (without
  // taking the keyboard from the page). A short dwell keeps a quick pass to
  // a page's scrollbar from opening it. The cursor is read once, by the
  // window layer's own check (still-window.js), which hands it here: one
  // wakeup serves the bar and the chat.
  function edgeCheck(cursor) {
    if (state.open || !Services.prefs.getBoolPref(PREF_EDGE, true) || !document.hasFocus()) {
      clearTimeout(state.edgeTimer); state.edgeTimer = 0; return;
    }
    const scale = window.devicePixelRatio || 1;
    const atEdge = cursor && cursor.y / scale > 90 && cursor.y < cursor.height - 8
      && cursor.x >= cursor.width - Math.max(2, Math.round(2 * scale)) && cursor.x < cursor.width + 1;
    if (!atEdge) { clearTimeout(state.edgeTimer); state.edgeTimer = 0; return; }
    if (!state.edgeTimer) state.edgeTimer = setTimeout(() => { state.edgeTimer = 0; open({ focus: false }); }, EDGE_DWELL_MS);
  }
  window.addEventListener("unload", () => { clearTimeout(state.edgeTimer); cancelDictation(); state.chat?.stop(); });

  // Drag the left edge to resize; arrow keys on it do the same.
  resizer.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    resizer.setPointerCapture(event.pointerId);
    panel.classList.add("resizing");
    hideMenu();
    const startX = event.clientX;
    const startW = panel.getBoundingClientRect().width;
    const move = (e) => {
      const next = Math.max(320, Math.min(window.innerWidth * 0.6, startW + startX - e.clientX));
      cancelAnimationFrame(state.widthFrame);
      state.widthFrame = requestAnimationFrame(() => { panel.style.width = `${Math.round(next)}px`; });
    };
    const up = () => {
      resizer.removeEventListener("pointermove", move);
      panel.classList.remove("resizing");
      Services.prefs.setIntPref(PREF_WIDTH, Math.round(panel.getBoundingClientRect().width));
      applyWidth();
    };
    resizer.addEventListener("pointermove", move);
    resizer.addEventListener("pointerup", up, { once: true });
    resizer.addEventListener("pointercancel", up, { once: true });
  });
  resizer.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    Services.prefs.setIntPref(PREF_WIDTH, width() + (event.key === "ArrowLeft" ? 24 : -24));
    applyWidth();
  });
  window.addEventListener("resize", () => { if (state.open) { applyWidth(); hideMenu(); } });

  // ---------------------------------------------------------------- menus
  // One popover for the agent menu (below the header) and the model picker
  // (above the composer). It grows from its button and keeps inside the
  // panel; rows are pills inside a sheet whose corner is the row radius plus
  // its inset.

  function hideMenu({ focusAnchor = false } = {}) {
    if (menu.hidden) return;
    const anchor = menu.anchor;
    menu.hidden = true;
    menu.anchor = null;
    menu.replaceChildren();
    menu.pickerKey = null;
    menu.updateFooter = null;
    anchor?.setAttribute("aria-expanded", "false");
    if (focusAnchor) anchor?.focus();
  }

  function showMenu(anchor, fill, { above = false, label = "" } = {}) {
    if (!menu.hidden && menu.anchor === anchor) { hideMenu(); return; }
    hideMenu();
    menu.anchor = anchor;
    menu.setAttribute("aria-label", label);
    fill(menu);
    const box = anchor.getBoundingClientRect();
    const own = panel.getBoundingClientRect();
    menu.style.left = `${Math.max(8, box.left - own.left - 4)}px`;
    menu.style.top = menu.style.bottom = "";
    if (above) {
      menu.style.bottom = `${own.bottom - box.top + 6}px`;
      menu.style.maxHeight = `${Math.min(520, Math.max(200, box.top - own.top - 18))}px`;
    } else {
      menu.style.top = `${box.bottom - own.top + 6}px`;
      menu.style.maxHeight = `${Math.min(520, Math.max(200, own.bottom - box.bottom - 24))}px`;
    }
    menu.classList.toggle("above", above);
    menu.classList.toggle("agents", anchor === agentButton);
    menu.hidden = false;
    anchor.setAttribute("aria-expanded", "true");
    if (!reducedMotion.matches) {
      menu.animate([{ opacity: 0, transform: `translateY(${above ? 6 : -6}px) scale(.97)` }, { opacity: 1, transform: "none" }],
        { duration: 190, easing: EASE_OUT_STRONG });
    }
    const target = menu.querySelector('.chat-menu-item[aria-checked="true"]:not([hidden])') || menu.querySelector(".chat-menu-item:not([hidden])");
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "nearest" });
  }

  function menuRow({ name, detail = "", checked = false, logoSrc = undefined, onPick }) {
    const row = h("button", { type: "button", role: "menuitemradio", class: "chat-menu-item", "aria-checked": String(Boolean(checked)) },
      logoSrc !== undefined ? logo(logoSrc, name, "chat-logo chat-menu-logo") : null,
      h("span", { class: "chat-menu-copy" }, h("span", { class: "chat-menu-name", text: name }), detail ? h("small", { text: detail }) : null),
      h("span", { class: "chat-menu-check" }, checked ? icon(ICONS.check) : null));
    row.addEventListener("click", () => onPick(row));
    return row;
  }

  menu.addEventListener("keydown", (event) => {
    const items = [...menu.querySelectorAll('.chat-menu-item:not([hidden]), .chat-menu-more:not([hidden]), .chat-effort-seg[aria-checked="true"], .chat-toggle')];
    const index = items.indexOf(document.activeElement);
    const search = menu.querySelector(".chat-menu-search input");
    if (event.key === "Escape") {
      event.preventDefault(); event.stopPropagation();
      if (search?.value && document.activeElement === search) { search.value = ""; search.dispatchEvent(new Event("input")); return; }
      hideMenu({ focusAnchor: true });
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      const next = index < 0 ? (step > 0 ? 0 : items.length - 1) : (index + step + items.length) % items.length;
      items[next]?.focus();
      items[next]?.scrollIntoView({ block: "nearest" });
    } else if (event.key === "Home" || event.key === "End") {
      if (document.activeElement === search || document.activeElement?.closest?.(".chat-effort")) return;
      event.preventDefault();
      (event.key === "Home" ? items[0] : items[items.length - 1])?.focus();
    } else if (event.key === "Tab") {
      hideMenu();
    } else if (search && event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey && document.activeElement !== search && event.key !== " ") {
      // Typing finds a model.
      search.focus();
    }
  });
  document.addEventListener("pointerdown", (event) => {
    if (!menu.hidden && !menu.contains(event.target) && !menu.anchor?.contains(event.target)) hideMenu();
  }, true);

  agentButton.addEventListener("click", () => {
    const active = currentAgent();
    showMenu(agentButton, (sheet) => {
      sheet.replaceChildren(h("div", { class: "chat-menu-list" }, ...agents().map((agent) => menuRow({
        name: agent.name, checked: agent.id === active.id, logoSrc: agentLogo(agent),
        detail: agent.kind === "t3" ? "As a T3 Code thread, with T3's harnesses" : agent.kind === "openai" ? "Plain chat, no tools" : "Runs here, directly",
        onPick: () => {
          hideMenu({ focusAnchor: true });
          if (agent.id === active.id) return;
          Services.prefs.setStringPref(PREF_AGENT, agent.id);
          switchAgent();
        }
      }))));
    }, { label: "Agent" });
  });

  function switchAgent() {
    cancelDictation();
    state.chat?.stop();
    state.chat = null;
    state.agent = null;
    state.options = [];
    setBusy(false);
    log.replaceChildren();
    state.current = null;
    renderEmpty();
    ensureChat();
    refreshDictation();
  }

  newButton.addEventListener("click", async () => {
    if (state.busy) state.chat?.cancel();
    log.replaceChildren();
    state.current = null;
    renderEmpty();
    try { await state.chat?.reset(); } catch (error) { showError(error); }
    input.focus();
  });

  function ensureChat() {
    if (state.chat) return state.chat;
    const agent = currentAgent();
    state.agent = agent;
    state.applied = new Set();
    agentLabel.textContent = agent.name;
    agentLogoBox.replaceChildren(logo(agentLogo(agent), agent.name));
    // What the agent offered last time, until it answers (no empty picker).
    renderChoices(knownChoices(agent.id), { live: false });
    const chat = lazy.StillChat.createChat(agent, (event) => { if (state.chat === chat) onEvent(event); });
    state.chat = chat;
    // Start the agent as the panel opens, so the first reply is quick.
    chat.start().catch((error) => { if (state.chat === chat) showError(error); });
    return chat;
  }

  // ------------------------------------------------------- model picker

  function modelChoice() {
    return state.options.find((choice) => choice.category === "model" || choice.id === "model" || choice.id === "__model") || null;
  }

  function effortChoice() {
    return state.options.find((choice) => choice.category === "thought_level") || null;
  }

  // The model groups: T3 gives one per harness; a direct agent is one.
  function modelGroups() {
    const choice = modelChoice();
    if (!choice) return [];
    if (choice.groups?.length) return choice.groups.map((group) => ({ ...group, current: group.id === choice.group }));
    return [{ id: state.agent?.id || "", name: state.agent?.name || "Models", logo: agentLogo(state.agent), current: true, models: choice.values }];
  }

  function effortName(item) {
    return (item?.name || "").replace(/^Default.*$/i, "Auto");
  }

  // On/off options of the model (T3's Ultracode, Fast Mode): switches.
  function toggleChoices() {
    return state.options.filter((choice) => choice.category !== "thought_level" && choice.category !== "model" && choice.category !== "harness"
      && choice.values.length === 2 && choice.values.every((item) => item.value === "true" || item.value === "false"));
  }

  // Picker contents that need a rebuild when they change; anything else
  // (reasoning, switches) is updated in place, so the slider can glide.
  function pickerKey() {
    const choice = modelChoice();
    const effort = effortChoice();
    return JSON.stringify([choice?.value, choice?.group, choice?.values.map((item) => item.value), (choice?.groups || []).map((group) => group.id),
      effort?.id, effort?.values.map((item) => item.value), toggleChoices().map((item) => item.id)]);
  }

  function renderPicker() {
    const choice = modelChoice();
    picker.hidden = !choice;
    if (!choice) return;
    const groups = modelGroups();
    const group = groups.find((item) => item.current) || groups[0];
    const model = choice.values.find((item) => item.value === choice.value);
    pickerLogo.replaceChildren(logo(group?.logo || "", group?.name || ""));
    pickerName.textContent = model?.name || choice.value || "Default model";
    const effort = effortChoice();
    const index = effort ? effort.values.findIndex((item) => item.value === effort.value) : -1;
    const level = effort ? effortName(effort.values[index]) : "";
    pickerEffort.hidden = !level;
    pickerEffort.textContent = effort ? effortShort(effort.values[index]) : "";
    picker.title = `${group?.name ? `${group.name}, ` : ""}${pickerName.textContent}${level ? `, reasoning ${level.toLowerCase()}` : ""}`;
    picker.setAttribute("aria-label", `Model: ${picker.title}`);
  }

  function saveChoice(id, value) {
    Services.prefs.setStringPref(`${PREF_CHOICE}${state.agent.id}.${id}`, value);
  }

  async function pickModel(group, value) {
    const choice = modelChoice();
    const chat = state.chat;
    if (!choice || !chat) return;
    try {
      if (choice.groups?.length && group.id !== choice.group) {
        saveChoice("harness", group.id);
        await chat.choose("harness", group.id);
      }
      saveChoice(choice.id, value);
      await chat.choose(choice.id, value);
    } catch (error) { showError(error); }
  }

  function pickEffort(value) {
    const choice = effortChoice();
    if (!choice || choice.value === value) return;
    saveChoice(choice.id, value);
    choice.value = value;
    renderPicker();
    state.chat?.choose(choice.id, value).catch(showError);
  }

  function pickToggle(choice, on) {
    const value = on ? "true" : "false";
    if (choice.value === value) return;
    saveChoice(choice.id, value);
    choice.value = value;
    state.chat?.choose(choice.id, value).catch(showError);
  }

  // A level's short name for the segments ("Extra high" is "XHigh").
  function effortShort(item) {
    const name = effortName(item);
    return name.replace(/^extra[\s-]*high$/i, "XHigh").replace(/^ultra\s*think$/i, "Ultra").replace(/^minimal$/i, "Min")
      .replace(/^maximum$/i, "Max").replace(/^(\w+)\s+(\w+)$/, (whole, a, b) => whole.length > 7 ? a : whole);
  }

  // Reasoning as a segmented control of words, the same design as Settings:
  // one pill track at 8% text with 3 px padding, a filled pill behind the
  // chosen word that slides 240 ms between segments. Arrow keys move the
  // choice (a radio group); six levels fit 260 px, more wrap into two
  // balanced rows instead of scrolling.
  function effortSegments(choice) {
    const values = choice.values;
    let index = Math.max(0, values.findIndex((item) => item.value === choice.value));
    const name = h("span", { class: "chat-effort-name", "aria-hidden": "true" });
    const glide = h("span", { class: "chat-effort-glide", "aria-hidden": "true" });
    const segments = values.map((item, i) => {
      const segment = h("button", { type: "button", role: "radio", class: "chat-effort-seg", title: item.name, "aria-label": item.name, text: effortShort(item) });
      segment.addEventListener("click", () => { select(i); pickEffort(values[i].value); });
      return segment;
    });
    const group = h("div", { class: "chat-effort", role: "radiogroup", "aria-label": choice.name || "Reasoning" }, glide, ...segments);
    group.style.setProperty("--columns", String(Math.ceil(values.length / 2)));
    // The highlight follows the chosen segment's box; the first placement
    // and reduced motion jump, every other change glides.
    const place = () => {
      const segment = segments[index];
      if (!segment?.offsetWidth) return;
      glide.style.translate = `${segment.offsetLeft}px ${segment.offsetTop}px`;
      glide.style.width = `${segment.offsetWidth}px`;
      glide.style.height = `${segment.offsetHeight}px`;
      if (!glide.classList.contains("placed")) requestAnimationFrame(() => glide.classList.add("placed"));
    };
    const fit = () => {
      if (!group.isConnected || !group.offsetWidth) return;
      group.classList.remove("two-rows");
      if (group.scrollWidth > group.clientWidth + 1) group.classList.add("two-rows");
      place();
    };
    function select(i) {
      index = i;
      segments.forEach((segment, n) => {
        segment.setAttribute("aria-checked", String(n === i));
        segment.tabIndex = n === i ? 0 : -1;
      });
      // The full name only when the segment shortens it ("Ultrathink").
      name.textContent = effortName(values[i]) === effortShort(values[i]) ? "" : effortName(values[i]);
      place();
    }
    group.addEventListener("keydown", (event) => {
      // Left and right choose; up and down leave for the rows.
      const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
      const jump = event.key === "Home" ? 0 : event.key === "End" ? values.length - 1 : null;
      if (step === undefined && jump === null) return;
      event.preventDefault();
      event.stopPropagation();
      const next = jump ?? Math.max(0, Math.min(values.length - 1, index + step));
      select(next);
      segments[next].focus();
      pickEffort(values[next].value);
    });
    select(index);
    requestAnimationFrame(fit);
    const head = h("div", { class: "chat-effort-head" }, h("span", { class: "chat-effort-label", text: "Reasoning" }), name);
    const update = (fresh) => {
      const i = fresh.values.findIndex((item) => item.value === fresh.value);
      if (i >= 0 && i !== index) select(i);
    };
    return { parts: [head, group], update };
  }

  function toggleRow(choice) {
    const row = h("button", { type: "button", role: "switch", class: "chat-toggle", "aria-checked": String(choice.value === "true") },
      h("span", { class: "chat-toggle-name", text: choice.name }), h("span", { class: "chat-switch", "aria-hidden": "true" }, h("i")));
    // Ultracode keeps its purple, as in T3 Code and Settings.
    if (/ultracode/i.test(choice.id)) row.classList.add("ultracode");
    row.addEventListener("click", () => {
      const on = row.getAttribute("aria-checked") !== "true";
      row.setAttribute("aria-checked", String(on));
      pickToggle(choice, on);
    });
    return { row, update: (fresh) => row.setAttribute("aria-checked", String(fresh.value === "true")) };
  }

  // Reasoning and switches in their own quiet area under the list, its
  // corners concentric with the sheet.
  function pickerFooter() {
    const effort = effortChoice();
    const toggles = toggleChoices();
    if (!effort && !toggles.length) { menu.updateFooter = null; return null; }
    const slider = effort ? effortSegments(effort) : null;
    const rows = toggles.map((choice) => ({ id: choice.id, ...toggleRow(choice) }));
    menu.updateFooter = () => {
      if (slider && effortChoice()) slider.update(effortChoice());
      for (const item of rows) {
        const fresh = state.options.find((choice) => choice.id === item.id);
        if (fresh) item.update(fresh);
      }
    };
    return h("div", { class: "chat-menu-footer" }, ...(slider?.parts || []),
      rows.length ? h("div", { class: "chat-toggles" }, ...rows.map((item) => item.row)) : null);
  }

  function fillPicker(sheet) {
    const choice = modelChoice();
    const groups = modelGroups();
    const total = groups.reduce((sum, group) => sum + group.models.length, 0);
    const list = h("div", { class: "chat-menu-list" });
    const sections = groups.map((group) => {
      const rows = group.models.map((model, i) => {
        const checked = group.current && model.value === choice.value;
        const row = menuRow({ name: model.name, checked, onPick: () => { hideMenu({ focusAnchor: true }); if (!checked) pickModel(group, model.value); } });
        row.dataset.find = `${group.name} ${model.name}`.toLowerCase();
        row.folded = i >= MODELS_SHOWN && !checked;
        row.hidden = row.folded;
        return row;
      });
      const folded = rows.filter((row) => row.folded).length;
      const more = folded ? h("button", { type: "button", class: "chat-menu-more", text: `${folded} more` }) : null;
      more?.addEventListener("click", () => {
        for (const row of rows) { row.folded = false; row.hidden = false; }
        more.remove();
        section.more = null;
        rows.find((row) => row.folded === false && rows.indexOf(row) >= MODELS_SHOWN)?.focus();
      });
      const head = h("div", { class: "chat-menu-group", role: "presentation" }, logo(group.logo, group.name, "chat-logo chat-menu-logo"), h("span", { text: group.name }));
      const section = h("div", { class: "chat-menu-section", role: "group", "aria-label": group.name }, head, ...rows, more);
      section.rows = rows;
      section.more = more;
      return section;
    });
    list.append(...sections);
    const none = h("p", { class: "chat-menu-none", text: "No model by that name", hidden: true });
    list.append(none);
    const parts = [];
    if (total > 10) {
      const field = h("input", { type: "text", placeholder: "Find a model", "aria-label": "Find a model", spellcheck: "false" });
      field.addEventListener("input", () => {
        const query = field.value.trim().toLowerCase();
        let shown = 0;
        for (const section of sections) {
          let any = 0;
          for (const row of section.rows) {
            row.hidden = query ? !row.dataset.find.includes(query) : row.folded;
            if (!row.hidden) any++;
          }
          if (section.more) section.more.hidden = Boolean(query);
          section.hidden = !any;
          shown += any;
        }
        none.hidden = shown > 0;
      });
      field.addEventListener("keydown", (event) => {
        if (event.key === "Enter") { event.preventDefault(); list.querySelector(".chat-menu-item:not([hidden])")?.click(); }
      });
      parts.push(h("label", { class: "chat-menu-search" }, icon(ICONS.search), field));
    }
    parts.push(list);
    const footer = pickerFooter();
    if (footer) parts.push(footer);
    sheet.pickerKey = pickerKey();
    sheet.replaceChildren(...parts);
  }

  picker.addEventListener("click", () => showMenu(picker, fillPicker, { above: true, label: "Model" }));

  // Model and reasoning choices from the agent, remembered per agent.
  function renderChoices(options, { live = true } = {}) {
    state.options = options;
    renderPicker();
    if (!menu.hidden && menu.anchor === picker && live) {
      // Keep the open picker in step: in place when only reasoning or a
      // switch changed, rebuilt when the models did (a new harness).
      if (menu.pickerKey === pickerKey() && menu.updateFooter) {
        menu.updateFooter();
      } else {
        const focused = document.activeElement?.closest?.(".chat-menu-footer") ? null : document.activeElement?.textContent;
        fillPicker(menu);
        if (focused) [...menu.querySelectorAll(".chat-menu-item")].find((row) => row.textContent === focused)?.focus();
      }
    }
    if (!live) return;
    // Apply what you chose last time, once per new session.
    const agent = state.agent;
    for (const choice of options) {
      if (state.applied.has(choice.id)) continue;
      state.applied.add(choice.id);
      const saved = Services.prefs.getStringPref(`${PREF_CHOICE}${agent.id}.${choice.id}`, "");
      if (saved && saved !== choice.value && choice.values.some((item) => item.value === saved)) {
        state.chat?.choose(choice.id, saved).catch(() => {});
      }
    }
  }

  // ------------------------------------------------------------- context

  // The page in front of you, which the agent is told about with each
  // message (unless you switch it off for the chat). Read fresh every
  // time: switching slots mid-conversation moves the focus with you.
  function isStartPage(url) {
    return !url || url === "about:blank" || /^moz-extension:\/\/[^/]+\/newtab\.html$/.test(url) || url.startsWith("about:");
  }

  function pageContext() {
    const tab = gBrowser.selectedTab;
    const url = tabUrl(tab);
    if (isStartPage(url)) return null;
    const slot = still.slotIndex(tab);
    return { id: tab.linkedBrowser.browserId, slot: slot >= 0 ? slot + 1 : null, title: tab.label || url, url, image: tab.getAttribute("image") || "" };
  }

  // Every slot of this window (at most five), the current one marked.
  function slotsContext() {
    const tabs = (still.slotTabs?.() || []).slice(0, 5);
    return tabs.map((tab, i) => {
      const url = tabUrl(tab);
      const current = tab === gBrowser.selectedTab;
      return `${current ? "* " : ""}${i + 1}. ${isStartPage(url) ? "(start page)" : `"${tab.label || url}" ${url} (tab ${tab.linkedBrowser.browserId})`}${current ? " (in front of the user)" : ""}`;
    });
  }

  function renderContext() {
    const page = pageContext();
    contextToggle.hidden = !page;
    if (!page) return;
    contextTitle.textContent = page.title;
    contextIcon.replaceChildren(page.image ? h("img", { src: page.image, alt: "" }) : icon(ICONS.page));
    contextToggle.setAttribute("aria-pressed", String(state.withPage));
    contextToggle.title = state.withPage
      ? `The agent knows you are looking at ${page.title}. Click to leave it out.`
      : "The page is left out. Click to tell the agent about it.";
  }

  contextToggle.addEventListener("click", () => { state.withPage = !state.withPage; renderContext(); });
  gBrowser.tabContainer.addEventListener("TabSelect", () => { if (state.open) renderContext(); });
  gBrowser.tabContainer.addEventListener("TabAttrModified", (event) => { if (state.open && event.target === gBrowser.selectedTab) renderContext(); });
  // A new page in the current slot (same tab, new address) moves the chip too.
  gBrowser.addProgressListener({
    QueryInterface: ChromeUtils.generateQI(["nsIWebProgressListener", "nsISupportsWeakReference"]),
    onLocationChange(progress) { if (state.open && progress?.isTopLevel !== false) renderContext(); }
  });

  const GUIDE = [
    "You are the side chat of Still, the user's own web browser.",
    "Do what the user asks on the web with the \"still\" MCP tools (tabs, open_tab, navigate, snapshot, read_page, click, type, fill_form, press_keys, scroll, screenshot, wait_for, log_in and the rest). They use the user's real tabs, cookies and saved sign-ins.",
    "When the user says \"this page\" or \"here\", work in the tab named below; the user watches the agent's pointer there. For lookups elsewhere, open hidden agent tabs with open_tab instead of taking the user's slots.",
    "Take a snapshot before acting on a page and a fresh one after it changes. Prefer refs from the latest snapshot.",
    "Ask before anything that cannot be undone or costs money: sending messages or mail, posting, buying, deleting, changing account settings.",
    "Answer briefly in plain language. Do not edit files on this computer unless asked."
  ].join("\n");

  // Each message carries the whole browser as it is now: the open slots
  // and the page in focus. Leaving the page out (the chip) leaves out both.
  function promptBlocks(text, first) {
    const blocks = [];
    const page = state.withPage ? pageContext() : null;
    const lines = [];
    if (first) lines.push(GUIDE);
    if (state.withPage) {
      const slots = slotsContext();
      if (slots.length) lines.push(`The user's open slots now (* marks the one in front of them):\n${slots.join("\n")}`);
      lines.push(page ? `The page in front of the user: tab ${page.id}${page.slot ? ` (slot ${page.slot})` : ""}, "${page.title}", ${page.url}`
        : "The page in front of the user: a start page, no website.");
    }
    if (lines.length) blocks.push({ type: "text", text: `<still-context>\n${lines.join("\n\n")}\n</still-context>` });
    blocks.push({ type: "text", text });
    return blocks;
  }

  // ----------------------------------------------------------------- send

  function setBusy(busy) {
    state.busy = busy;
    panel.classList.toggle("busy", busy);
    sendButton.replaceChildren(icon(busy ? ICONS.stop : ICONS.send));
    sendButton.title = busy ? "Stop (Esc)" : "Send (Enter)";
    sendButton.setAttribute("aria-label", busy ? "Stop" : "Send");
    fitInput();
  }

  async function send() {
    const text = input.value.trim();
    if (!text || state.busy || dictating()) return;
    const chat = ensureChat();
    const first = !log.querySelector(".chat-user");
    renderContext();
    input.value = "";
    fitInput();
    empty.hidden = true;
    const page = state.withPage ? pageContext() : null;
    appendUser(text, page);
    state.current = beginTurn();
    setBusy(true);
    try {
      const reason = await chat.prompt(promptBlocks(text, first));
      if (state.chat !== chat) return;
      finishTurn(reason);
    } catch (error) {
      if (state.chat !== chat) return;
      finishTurn("failed");
      showError(error);
    } finally {
      if (state.chat === chat) setBusy(false);
      // Ends the live view's run with "Done".
      try { window.StillChrome.agent.finished?.(); } catch {}
    }
  }

  sendButton.addEventListener("click", () => {
    if (state.busy) state.chat?.cancel();
    else send();
  });
  input.addEventListener("keydown", (event) => {
    if (dictating()) return;
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); send(); }
    else if (event.key === "Escape" && state.busy) { event.preventDefault(); state.chat?.cancel(); }
  });
  function fitInput() {
    input.style.height = "auto";
    input.style.height = `${Math.min(180, Math.max(24, input.scrollHeight))}px`;
    island.classList.toggle("tall", input.scrollHeight > 34);
    // Send only once there is something to send; stop whenever it works.
    const show = Boolean(input.value.trim()) || state.busy;
    if (island.classList.contains("can-send") !== show) island.classList.toggle("can-send", show);
    sendButton.disabled = !show || (dictating() && !state.busy);
    sendButton.tabIndex = show ? 0 : -1;
  }
  input.addEventListener("input", fitInput);

  // ----------------------------------------------------------- dictation
  // The microphone records in this window: getUserMedia, then the raw
  // samples straight from the audio graph (no lossy codec on the way; a
  // ScriptProcessorNode, since chrome windows cannot load AudioWorklet
  // modules); StillChat.sys.mjs sends 16 kHz PCM to T3 Code's own dictation when the
  // agent is T3 Code, or to GridAPI. While recording, the field shows the
  // live level as a moving waveform; Esc cancels, the check (or Enter)
  // stops and puts the words where the cursor was.

  const voice = {
    phase: "",          // "", "starting", "recording", "transcribing"
    stream: null,
    capture: null,
    chunks: [],
    context: null,
    analyser: null,
    frame: 0,
    levels: [],
    started: 0,
    lastPush: 0,
    selection: null,
    token: 0
  };

  function dictating() {
    return Boolean(voice.phase);
  }

  function setVoicePhase(phase) {
    voice.phase = phase;
    if (phase) panel.dataset.dictation = phase;
    else delete panel.dataset.dictation;
    micButton.setAttribute("aria-pressed", String(phase === "recording"));
    micButton.title = phase === "recording" ? "Stop and insert (Enter)" : state.dictation?.backend?.id ? `Dictate (${state.dictation.backend.note})` : "Dictate";
    micButton.setAttribute("aria-label", phase === "recording" ? "Stop and insert" : "Dictate");
    micButton.disabled = phase === "transcribing" || phase === "starting";
    waveLabel.textContent = phase === "transcribing" ? "Transcribing" : phase === "recording" ? "Listening" : "";
    input.readOnly = Boolean(phase);
    fitInput();
  }

  function showHint(text, { error = false, ms = 6000 } = {}) {
    clearTimeout(state.hintTimer);
    hint.textContent = text;
    hint.classList.toggle("error", error);
    hint.classList.add("shown");
    if (ms) state.hintTimer = setTimeout(() => hint.classList.remove("shown"), ms);
  }

  // Which backend dictates for the current agent; the mic shows once known.
  async function refreshDictation() {
    const agent = state.agent || currentAgent();
    if (voice.phase) return;
    const known = state.dictation?.agentId === agent.id ? state.dictation : null;
    if (known && (!known.backend || Date.now() - known.at < 60 * 1000)) return;
    const token = ++voice.token;
    state.dictation = { agentId: agent.id, backend: known?.backend || null, at: Date.now() };
    if (!known) { micButton.hidden = true; panel.classList.remove("with-mic"); }
    let backend;
    try { backend = await lazy.StillChat.dictationFor(agent); } catch (error) { backend = { id: null, reason: error.message }; }
    if (token !== voice.token) return;
    state.dictation.backend = backend;
    state.dictation.at = Date.now();
    micButton.hidden = !backend.id;
    micButton.title = backend.id ? `Dictate (${backend.note})` : "";
    panel.classList.toggle("with-mic", Boolean(backend.id));
  }

  async function startDictation() {
    if (voice.phase || !state.dictation?.backend?.id) return;
    hideMenu();
    setVoicePhase("starting");
    voice.selection = { start: input.selectionStart, end: input.selectionEnd };
    try {
      voice.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
    } catch (error) {
      setVoicePhase("");
      showHint(/NotAllowed|Permission/i.test(error?.name || "") ? "Still may not use the microphone. Allow it in the system's privacy settings."
        : /NotFound/i.test(error?.name || "") ? "No microphone was found." : `The microphone did not start: ${error?.message || error}`, { error: true });
      return;
    }
    if (voice.phase !== "starting") { stopTracks(); return; }
    voice.chunks = [];
    voice.levels = [];
    try {
      voice.context = new AudioContext();
      const source = voice.context.createMediaStreamSource(voice.stream);
      voice.analyser = voice.context.createAnalyser();
      voice.analyser.fftSize = 1024;
      source.connect(voice.analyser);
      voice.capture = voice.context.createScriptProcessor(4096, 1, 1);
      voice.capture.onaudioprocess = (event) => { if (voice.phase === "recording") voice.chunks.push(event.inputBuffer.getChannelData(0).slice(0)); };
      // Pulled through a silent gain, so the graph runs without a sound.
      const mute = voice.context.createGain();
      mute.gain.value = 0;
      source.connect(voice.capture).connect(mute).connect(voice.context.destination);
    } catch (error) {
      stopTracks();
      setVoicePhase("");
      showHint(`The microphone did not start: ${error?.message || error}`, { error: true });
      return;
    }
    if (voice.phase !== "starting") { stopTracks(); return; }
    voice.started = performance.now();
    voice.lastPush = 0;
    setVoicePhase("recording");
    sizeWave();
    drawWave();
    micButton.focus({ preventScroll: true, focusVisible: false });
  }

  function stopTracks() {
    if (voice.capture) voice.capture.onaudioprocess = null;
    voice.capture?.disconnect();
    voice.capture = null;
    cancelAnimationFrame(voice.frame);
    voice.frame = 0;
    for (const track of voice.stream?.getTracks() || []) track.stop();
    voice.stream = null;
    voice.context?.close().catch(() => {});
    voice.context = null;
    voice.analyser = null;
  }

  function cancelDictation() {
    if (!voice.phase) return;
    voice.token++;
    voice.chunks = [];
    stopTracks();
    setVoicePhase("");
  }

  async function finishDictation() {
    if (voice.phase !== "recording") return;
    const rate = voice.context.sampleRate;
    const chunks = voice.chunks;
    voice.chunks = [];
    stopTracks();
    const length = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    const samples = new Float32Array(length);
    let at = 0;
    for (const chunk of chunks) { samples.set(chunk, at); at += chunk.length; }
    await transcribeAudio(async () => {
      const audio = new AudioBuffer({ length: Math.max(1, length), numberOfChannels: 1, sampleRate: rate });
      audio.copyToChannel(samples, 0);
      return audio;
    });
  }

  // A recording file (any format the platform decodes), for checks.
  function transcribeBlob(blob) {
    return transcribeAudio(async () => {
      const context = new AudioContext();
      try { return await context.decodeAudioData(await blob.arrayBuffer()); } finally { context.close().catch(() => {}); }
    });
  }

  // Audio to text in the field, where the cursor was.
  async function transcribeAudio(getAudio) {
    const token = ++voice.token;
    setVoicePhase("transcribing");
    try {
      const pcm = await toPcm16(await getAudio());
      if (pcm.byteLength < 16000 * 2 * 0.3) throw new Error("That was too short to hear anything.");
      const backend = state.dictation?.backend;
      const text = await lazy.StillChat.transcribe(backend?.id, pcm);
      if (token !== voice.token) return "";
      setVoicePhase("");
      if (!text) { showHint("Nothing was heard. Try again a little closer to the microphone."); return ""; }
      insertText(text);
      return text;
    } catch (error) {
      if (token !== voice.token) return "";
      setVoicePhase("");
      showHint(error?.message || String(error), { error: true, ms: 9000 });
      return "";
    }
  }

  async function toPcm16(audio) {
    const offline = new OfflineAudioContext(1, Math.max(1, Math.ceil(audio.duration * 16000)), 16000);
    const source = offline.createBufferSource();
    source.buffer = audio;
    source.connect(offline.destination);
    source.start();
    const samples = (await offline.startRendering()).getChannelData(0);
    const out = new Uint8Array(samples.length * 2);
    const view = new DataView(out.buffer);
    for (let i = 0; i < samples.length; i++) {
      const s = Math.max(-1, Math.min(1, samples[i]));
      view.setInt16(i * 2, Math.round(s < 0 ? s * 32768 : s * 32767), true);
    }
    return out;
  }

  function insertText(text) {
    const { start, end } = voice.selection || { start: input.value.length, end: input.value.length };
    const before = input.value.slice(0, start);
    const after = input.value.slice(end);
    const lead = before && !/\s$/.test(before) ? " " : "";
    const tail = after && !/^\s/.test(after) ? " " : "";
    input.setRangeText(lead + text + tail, start, end, "end");
    fitInput();
    input.focus({ preventScroll: true });
  }

  function sizeWave() {
    const box = waveCanvas.getBoundingClientRect();
    const scale = window.devicePixelRatio || 1;
    waveCanvas.width = Math.max(1, Math.round(box.width * scale));
    waveCanvas.height = Math.max(1, Math.round(box.height * scale));
  }

  // The live level as bars scrolling left, one every 50 ms.
  function drawWave(now = performance.now()) {
    if (voice.phase !== "recording" || !voice.analyser) return;
    const data = new Float32Array(voice.analyser.fftSize);
    voice.analyser.getFloatTimeDomainData(data);
    let sum = 0;
    for (const value of data) sum += value * value;
    const level = Math.min(1, Math.sqrt(Math.sqrt(sum / data.length)) * 1.9);
    if (now - voice.lastPush >= 50) {
      voice.levels.push(level);
      voice.lastPush = now;
    } else if (voice.levels.length) {
      voice.levels[voice.levels.length - 1] = Math.max(voice.levels[voice.levels.length - 1], level);
    }
    const seconds = Math.floor((now - voice.started) / 1000);
    waveTime.textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
    const ctx = waveCanvas.getContext("2d");
    const scale = window.devicePixelRatio || 1;
    const w = waveCanvas.width;
    const hgt = waveCanvas.height;
    const step = 5 * scale;
    const barW = 2.5 * scale;
    const count = Math.floor(w / step);
    if (voice.levels.length > count) voice.levels.splice(0, voice.levels.length - count);
    ctx.clearRect(0, 0, w, hgt);
    ctx.fillStyle = getComputedStyle(waveCanvas).color;
    const levels = voice.levels;
    for (let i = 0; i < levels.length; i++) {
      const x = w - (levels.length - i) * step;
      const barH = Math.max(2 * scale, levels[i] * hgt * 0.92);
      const y = (hgt - barH) / 2;
      ctx.beginPath();
      ctx.roundRect(x, y, barW, barH, barW / 2);
      ctx.fill();
    }
    voice.frame = requestAnimationFrame(drawWave);
  }

  micButton.addEventListener("click", () => {
    if (voice.phase === "recording") finishDictation();
    else startDictation();
  });
  recCancel.addEventListener("click", () => { cancelDictation(); input.focus({ preventScroll: true }); });
  panel.addEventListener("keydown", (event) => {
    if (!dictating()) return;
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); cancelDictation(); input.focus({ preventScroll: true }); }
    else if (event.key === "Enter" && voice.phase === "recording" && event.target !== recCancel) {
      event.preventDefault(); event.stopPropagation(); finishDictation();
    }
  }, true);

  // ------------------------------------------------------------- rendering

  function renderEmpty() {
    const agent = currentAgent();
    empty.hidden = Boolean(log.childElementCount);
    empty.replaceChildren(
      logo(agentLogo(agent), agent.name, "chat-logo chat-empty-logo"),
      h("p", { class: "chat-empty-title", text: `Ask ${agent.name} to do something on the web.` }),
      h("p", { class: "chat-empty-note", text: agent.kind === "t3"
        ? "This chat runs as a T3 Code thread. Replies arrive when each step is done."
        : "It uses your tabs and sign-ins. You can watch its pointer on the page." }),
      h("div", { class: "chat-suggestions" }, ...[
        "Summarize this page",
        "Find the cheapest option on this page",
        "Fill in this form with my details"
      ].map((text) => h("button", { type: "button", class: "chat-suggestion", text, onclick: () => { input.value = text; fitInput(); input.focus(); } }))));
  }

  function nearBottom() {
    return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80;
  }

  function keepScrolled(stick) {
    if (stick) scroller.scrollTop = scroller.scrollHeight;
  }

  function appendUser(text, page) {
    log.append(h("div", { class: "chat-user" },
      h("div", { class: "chat-bubble", text }),
      page ? h("div", { class: "chat-user-page", text: page.title }) : null));
    keepScrolled(true);
  }

  // While the agent works, one line under the reply says what it does, with
  // the same light sweeping across it as the agent pill (no dots).
  function beginTurn() {
    const el = h("div", { class: "chat-turn" });
    const text = h("span", { class: "chat-status-text", text: state.agent?.kind === "t3" ? "Working in T3 Code" : "Working" });
    const status = h("div", { class: "chat-status" }, text);
    el.append(status);
    log.append(el);
    keepScrolled(true);
    return { el, status, statusText: text, tools: new Map(), steps: null, thought: null, frame: 0, dirty: new Set(), lastKind: "", lastText: null };
  }

  function setActivity(turn, words) {
    if (turn.statusText.textContent !== words) turn.statusText.textContent = words;
  }

  function finishTurn(reason) {
    const turn = state.current;
    if (!turn) return;
    turn.status.remove();
    if (reason === "cancelled") turn.el.append(h("p", { class: "chat-note", text: "Stopped." }));
    else if (reason === "max_tokens") turn.el.append(h("p", { class: "chat-note", text: "The reply was cut off because it got too long." }));
    else if (reason === "refusal") turn.el.append(h("p", { class: "chat-note", text: "The agent declined this request." }));
    for (const [, tool] of turn.tools) if (tool.status === "in_progress" || tool.status === "pending") setToolStatus(tool, reason === "cancelled" ? "failed" : "completed");
    if (turn.thought) turn.thought.classList.remove("live");
    state.current = null;
  }

  function showError(error) {
    const message = error?.message || String(error);
    const stick = nearBottom();
    const row = h("div", { class: "chat-error", role: "alert" }, h("p", { text: message }));
    const retry = h("button", { type: "button", class: "chat-option", text: "Start again" });
    retry.addEventListener("click", () => { row.remove(); switchAgent(); });
    row.append(retry);
    log.append(row);
    empty.hidden = true;
    keepScrolled(stick || true);
  }

  function onEvent(event) {
    const turn = state.current;
    switch (event.type) {
      case "options":
        renderChoices(event.options || []);
        rememberChoices(state.agent, event.options || []);
        break;
      case "text":
        if (turn) addText(turn, event);
        break;
      case "thought":
        if (turn) addThought(turn, event.text);
        break;
      case "tool":
        if (turn) addTool(turn, event.call);
        break;
      case "plan":
        if (turn) renderPlan(turn, event.entries);
        break;
      case "permission":
        askPermission(event);
        break;
      case "notice":
        log.append(h("p", { class: "chat-note", text: event.text }));
        break;
      case "title":
        if (event.link) panel.dataset.link = event.link;
        break;
      case "exit":
        if (state.busy) return;
        log.append(h("p", { class: "chat-note", text: `${state.agent?.name || "The agent"} stopped. It starts again with your next message.` }));
        state.chat = null;
        break;
    }
  }

  // Text after a tool step (or from a new message) starts a new block, so
  // the reply reads in the order things happened.
  function addText(turn, event) {
    const stick = nearBottom();
    let entry = turn.lastKind === "text" ? turn.lastText : null;
    if (entry && event.id && entry.id && entry.id !== event.id) entry = null;
    if (!entry) {
      entry = { id: event.id, text: "", el: h("div", { class: "chat-text" }) };
      turn.el.insertBefore(entry.el, turn.status.isConnected ? turn.status : null);
    }
    entry.text = event.whole ? event.text : entry.text + event.text;
    turn.lastKind = "text";
    turn.lastText = entry;
    turn.dirty.add(entry);
    setActivity(turn, "Writing");
    if (!turn.frame) {
      turn.frame = requestAnimationFrame(() => {
        turn.frame = 0;
        for (const item of turn.dirty) item.el.replaceChildren(markdown(item.text));
        turn.dirty.clear();
        keepScrolled(stick);
      });
    }
  }

  function addThought(turn, text) {
    if (!turn.thought) {
      const body = h("div", { class: "chat-thought-body" });
      turn.thought = h("details", { class: "chat-thought live" }, h("summary", { text: "Thinking" }), body);
      turn.thought.body = body;
      turn.thought.raw = "";
      turn.el.insertBefore(turn.thought, turn.status);
    }
    turn.thought.raw += text;
    turn.thought.body.textContent = turn.thought.raw;
    turn.lastKind = "thought";
    setActivity(turn, "Thinking");
  }

  // Still's own tools get plain names; anything else keeps the agent's title.
  const TOOL_NAMES = {
    tabs: "Looked at the tabs", open_tab: "Opened a tab", navigate: "Opened a page", show_tab: "Showed a tab", close_tab: "Closed a tab",
    snapshot: "Read the page", read_page: "Read the page", screenshot: "Looked at the page", click: "Clicked", type: "Typed",
    fill_form: "Filled in a form", press_keys: "Pressed keys", select_option: "Chose an option", hover: "Pointed at something",
    drag: "Dragged", scroll: "Scrolled", wait_for: "Waited", evaluate: "Ran a script on the page", log_in: "Signed in",
    upload_files: "Uploaded files", handle_dialog: "Answered a dialog", bookmarks: "Searched bookmarks", history: "Searched history",
    downloads: "Checked downloads", signed_in_sites: "Checked sign-ins", cookies: "Checked cookies"
  };

  // The same while it happens, for the status line.
  const TOOL_DOING = {
    tabs: "Looking at the tabs", open_tab: "Opening a tab", navigate: "Opening a page", snapshot: "Reading the page", read_page: "Reading the page",
    screenshot: "Looking at the page", click: "Clicking", type: "Typing", fill_form: "Filling in a form", press_keys: "Pressing keys",
    select_option: "Choosing an option", scroll: "Scrolling", wait_for: "Waiting for the page", log_in: "Signing in", evaluate: "Running a script"
  };

  // The same tools as a request, for permission questions.
  const TOOL_ASKS = {
    open_tab: "open a tab", navigate: "open a page", close_tab: "close a tab", click: "click on the page", type: "type on the page",
    fill_form: "fill in a form", press_keys: "press keys", select_option: "choose an option", drag: "drag something",
    evaluate: "run a script on the page", log_in: "sign in with your saved password", upload_files: "upload files",
    handle_dialog: "answer a dialog", cookies: "read cookies", show_tab: "show you a tab"
  };

  function toolId(call) {
    const raw = call.rawInput || {};
    return raw.tool || ((call.title || "").match(/(?:mcp[._]+still[._]+|still[:._]\s*)(\w+)/) || [])[1];
  }

  function toolAsk(call) {
    const tool = toolId(call);
    return tool && TOOL_ASKS[tool] ? `wants to ${TOOL_ASKS[tool]}` : call.title ? `wants to run: ${call.title}` : "asks to continue";
  }

  function toolName(call) {
    const raw = call.rawInput || {};
    const title = call.title || "";
    const tool = toolId(call);
    if (tool && TOOL_NAMES[tool]) {
      const args = raw.arguments || {};
      const detail = args.url ? ` · ${String(args.url).replace(/^https?:\/\/(www\.)?/, "").slice(0, 40)}`
        : args.text && tool === "type" ? ` · “${String(args.text).slice(0, 30)}”`
        : args.keys ? ` · ${String(args.keys).slice(0, 20)}` : "";
      return TOOL_NAMES[tool] + detail;
    }
    if (/^mcp__still__startup|mcp_startup/.test(title)) return null;
    return title || "Working";
  }

  function stepsBlock(turn) {
    if (!turn.steps || turn.lastKind !== "tool") {
      turn.steps = h("ol", { class: "chat-steps" });
      turn.el.insertBefore(turn.steps, turn.status);
    }
    return turn.steps;
  }

  function addTool(turn, call) {
    let tool = turn.tools.get(call.toolCallId);
    if (!tool) {
      const name = toolName(call);
      if (name === null) return;
      const stick = nearBottom();
      const glyph = h("span", { class: "chat-step-glyph", "aria-hidden": "true" });
      const label = h("span", { class: "chat-step-name", text: name });
      tool = { el: h("li", { class: "chat-step" }, glyph, label), glyph, label, status: "", id: toolId(call) };
      turn.tools.set(call.toolCallId, tool);
      stepsBlock(turn).append(tool.el);
      turn.lastKind = "tool";
      keepScrolled(stick);
    } else if (call.title) {
      const name = toolName(call);
      if (name) tool.label.textContent = name;
    }
    if (call.status) setToolStatus(tool, call.status);
    if (call.status === "in_progress" || call.status === "pending") setActivity(turn, TOOL_DOING[tool.id] || "Working");
    else if (call.status) setActivity(turn, "Working");
  }

  function setToolStatus(tool, status) {
    if (tool.status === status) return;
    tool.status = status;
    tool.el.dataset.status = status;
    tool.glyph.replaceChildren(status === "completed" ? icon(ICONS.check) : status === "failed" ? icon(ICONS.cross) : h("span", { class: "chat-spinner" }));
  }

  function renderPlan(turn, entries) {
    if (!turn.plan) {
      turn.plan = h("ol", { class: "chat-plan", "aria-label": "Plan" });
      turn.el.insertBefore(turn.plan, turn.status);
    }
    turn.plan.replaceChildren(...entries.map((entry) => h("li", { class: `chat-plan-item ${entry.status}` },
      h("span", { class: "chat-plan-box", "aria-hidden": "true" }, entry.status === "completed" ? icon(ICONS.check) : null),
      h("span", { text: entry.content }))));
  }

  // The agent asks before a step. The question waits in the chat with the
  // agent's own choices; nothing happens until you pick one.
  function askPermission({ request, respond }) {
    open({ focus: false });
    const call = request.toolCall || {};
    const card = h("div", { class: "chat-permission", role: "group", "aria-label": "The agent asks for permission" },
      h("p", { class: "chat-permission-title", text: `${state.agent?.name || "The agent"} ${toolAsk(call)}` }));
    const row = h("div", { class: "chat-permission-options" });
    const options = request.options || [];
    const answer = (optionId, name) => {
      respond(optionId);
      card.classList.add("answered");
      row.replaceChildren(h("span", { class: "chat-note", text: name }));
    };
    options.forEach((option, index) => {
      const button = h("button", { type: "button", class: `chat-option ${/reject/.test(option.kind) ? "reject" : index === 0 ? "primary" : ""}`, text: option.name });
      button.addEventListener("click", () => answer(option.optionId, option.name));
      row.append(button);
    });
    if (!options.length) {
      const deny = h("button", { type: "button", class: "chat-option reject", text: "Stop" });
      deny.addEventListener("click", () => answer(null, "Stopped"));
      row.append(deny);
    }
    card.append(row);
    (state.current?.el || log).insertBefore(card, state.current?.status?.isConnected ? state.current.status : null);
    keepScrolled(true);
    row.querySelector(".primary")?.focus({ preventScroll: true });
  }

  // ------------------------------------------------------------- markdown
  // Enough Markdown for chat replies, built as DOM nodes (never parsed as
  // HTML): paragraphs, headings, lists, code blocks, inline code, bold,
  // italics and links (which open in a slot).

  function inline(text) {
    const out = document.createDocumentFragment();
    const pattern = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\[[^\]]+\]\((https?:\/\/[^)\s]+)\))|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])|(\*[^*\s][^*]*\*)/g;
    let last = 0;
    for (const match of text.matchAll(pattern)) {
      if (match.index > last) out.append(text.slice(last, match.index));
      const [token] = match;
      if (match[1]) out.append(h("code", { text: token.slice(1, -1) }));
      else if (match[2]) out.append(h("strong", { text: token.slice(2, -2) }));
      else if (match[3]) out.append(linkNode(token.slice(1, token.indexOf("](")), match[4]));
      else if (match[5]) out.append(linkNode(token, token));
      else if (match[6]) out.append(h("em", { text: token.slice(1, -1) }));
      last = match.index + token.length;
    }
    if (last < text.length) out.append(text.slice(last));
    return out;
  }

  function linkNode(label, url) {
    const a = h("a", { href: url, class: "chat-link", title: url, text: label });
    a.addEventListener("click", (event) => {
      event.preventDefault();
      still.openNewSlot({ url });
    });
    return a;
  }

  function markdown(source) {
    const root = document.createDocumentFragment();
    const lines = source.replace(/\r/g, "").split("\n");
    let list = null;
    let para = [];
    const flush = () => {
      if (para.length) { root.append(h("p", {}, inline(para.join(" ")))); para = []; }
    };
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (/^```/.test(line)) {
        flush(); list = null;
        const body = [];
        for (i++; i < lines.length && !/^```/.test(lines[i]); i++) body.push(lines[i]);
        root.append(h("pre", { class: "chat-code" }, h("code", { text: body.join("\n") })));
        continue;
      }
      const bullet = line.match(/^\s*(?:[-*•]|(\d+)[.)])\s+(.*)$/);
      if (bullet) {
        flush();
        const ordered = Boolean(bullet[1]);
        if (!list || list.ordered !== ordered) { list = h(ordered ? "ol" : "ul"); list.ordered = ordered; root.append(list); }
        list.append(h("li", {}, inline(bullet[2])));
        continue;
      }
      const heading = line.match(/^#{1,6}\s+(.*)$/);
      if (heading) { flush(); list = null; root.append(h("p", { class: "chat-heading" }, inline(heading[1]))); continue; }
      if (!line.trim()) { flush(); list = null; continue; }
      if (list && /^\s{2,}\S/.test(line)) { list.lastElementChild?.append(" ", inline(line.trim())); continue; }
      list = null;
      para.push(line.trim());
    }
    flush();
    return root;
  }

  // ------------------------------------------------------------- startup

  setBusy(false);
  fitInput();
  agentLabel.textContent = currentAgent()?.name || "";
  agentLogoBox.replaceChildren(logo(agentLogo(currentAgent()), currentAgent()?.name));

  // What each agent offers (models, reasoning effort), kept so Settings can
  // show them without starting the agent.
  function rememberChoices(agent, options) {
    if (!agent || !options.length) return;
    try { Services.prefs.setStringPref(`${PREF_OPTIONS}${agent.id}`, JSON.stringify({ at: Date.now(), options })); } catch {}
  }

  function knownChoices(agentId) {
    try {
      const saved = JSON.parse(Services.prefs.getStringPref(`${PREF_OPTIONS}${agentId}`, "[]"));
      return Array.isArray(saved) ? saved : saved.options || [];
    } catch { return []; }
  }

  // How old the remembered choices are (Infinity when there are none).
  function choicesAge(agentId) {
    try { return Date.now() - (JSON.parse(Services.prefs.getStringPref(`${PREF_OPTIONS}${agentId}`, "{}")).at || 0); } catch { return Infinity; }
  }

  // Settings asks for an agent's choices it has not seen yet: a short-lived
  // session reports them, then stops.
  function loadChoices(agentId) {
    const agent = agents().find((candidate) => candidate.id === agentId);
    if (!agent) return Promise.resolve([]);
    return new Promise((resolve, reject) => {
      let chat = null;
      const timer = setTimeout(() => { chat?.stop(); reject(new Error(`${agent.name} did not answer`)); }, 45000);
      chat = lazy.StillChat.createChat(agent, (event) => {
        if (event.type !== "options" || !event.options?.length) return;
        clearTimeout(timer);
        rememberChoices(agent, event.options);
        chat.stop();
        resolve(event.options);
      });
      chat.start().catch((error) => { clearTimeout(timer); chat.stop(); reject(error); });
    });
  }

  // A choice made in Settings: saved for the agent, applied to its open chat.
  function applyChoice(agentId, id, value) {
    Services.prefs.setStringPref(`${PREF_CHOICE}${agentId}.${id}`, value);
    if (state.chat && state.agent?.id === agentId) state.chat.choose(id, value).catch(showError);
  }

  function selectAgent(id) {
    if (Services.prefs.getStringPref(PREF_AGENT, "codex") === id) return;
    Services.prefs.setStringPref(PREF_AGENT, id);
    if (state.chat) switchAgent();
  }

  window.StillChat = { onCursor: edgeCheck, open, close, toggle, isOpen: () => state.open, agents: () => agents(), knownChoices, choicesAge, loadChoices, applyChoice, selectAgent,
    savedChoice: (agentId, id) => Services.prefs.getStringPref(`${PREF_CHOICE}${agentId}.${id}`, ""),
    // For checks: dictation from a recording instead of the microphone, and
    // which backend the microphone uses.
    dictateRecording: (blob) => { voice.selection = { start: input.selectionStart, end: input.selectionEnd }; return transcribeBlob(blob); },
    dictation: () => ({ phase: voice.phase, backend: state.dictation?.backend || null }) };
})();

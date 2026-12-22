// Checks rearranging slots and the agent visuals on a disposable, headless
// profile: dragging a slot with the pointer, moving one with the keyboard,
// Escape cancelling a drag, dropping an agent tab into the row, and a real
// agent client clicking on the page in front (its pointer, ring, steps).
// Captures go to firefox/.local/checks/arrange-*.png.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { launch } = require('./session');
const { desktop } = require('./desktop');

const out = path.join(__dirname, '..', '.local', 'checks');
fs.mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function page(color, label, extra = '') {
  return 'data:text/html,' + encodeURIComponent(`<title>${label}</title><body style="margin:0;background:${color};color:white;font:700 64px sans-serif;display:grid;place-items:center;height:100vh"><div>${label}${extra}</div></body>`);
}

// Slots move by the system's drag and drop, which a headless Firefox does not
// have: on Linux this check brings a desktop of its own.
async function main() {
  const own = process.platform === 'linux' ? await desktop() : null;
  if (own) Object.assign(process.env, own.env);
  try { await windowChecks(!own); } finally { await own?.stop(); }
  await realAgent();
}

async function windowChecks(headless) {
  const s = await launch({ headless });
  const m = s.marionette;
  const run = m.run.bind(m);
  // Still's agent engine and Marionette share Firefox's remote agent; when
  // the agent starts its engine, Marionette's session ends. Start a new one.
  const rebind = async () => {
    try { await m.send('WebDriver:DeleteSession', {}); } catch {}
    await m.session();
    await m.chrome();
  };
  m.run = (script, args) => run(script, args).catch(async (error) => {
    if (!/discarded|no such window|currentSession|session/i.test(error.message)) { error.message += `\n(in: ${script.trim().slice(0, 90)})`; throw error; }
    await rebind();
    return run(script, args);
  });
  const capture = async (name) => {
    const file = path.join(out, `arrange-${process.env.STILL_CHECK_THEME ? `${process.env.STILL_CHECK_THEME}-` : ''}${name}.png`);
    fs.writeFileSync(file, Buffer.from(await m.screenshot(), 'base64'));
    console.log('captured', file);
  };
  const order = () => m.run('return StillChrome.slotTabs().map((tab) => tab.label);');
  try {
    await m.chrome();
    await m.run('window.resizeTo(1400, 860);');
    // STILL_CHECK_THEME=dark (or oled, light) checks another appearance.
    if (process.env.STILL_CHECK_THEME) await m.run('StillChrome.applyTheme(arguments[0]);', [process.env.STILL_CHECK_THEME]);
    await wait(2500);
    await m.run(`
      const urls = arguments[0];
      gBrowser.selectedBrowser.fixupAndLoadURIString(urls[0], { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
      for (const url of urls.slice(1)) gBrowser.addTrustedTab(url);
      gBrowser.selectedTab = gBrowser.tabs[0];
    `, [[page('#b4462c', 'ONE'), page('#2c6cb4', 'TWO'), page('#2c8f55', 'THREE'), page('#7a4fb4', 'FOUR')]]);
    await wait(1500);
    assert.deepEqual(await order(), ['ONE', 'TWO', 'THREE', 'FOUR']);

    await m.run('document.querySelector("#still-reveal").dispatchEvent(new MouseEvent("mouseenter", { clientX: 300 }));');
    await wait(700);
    await capture('bar');

    // ---- pointer drag: ONE to the third place
    const open = 'document.querySelector("#still-reveal").dispatchEvent(new MouseEvent("mouseenter", { clientX: 300 }));';
    await m.run(open);
    await wait(700);
    const centers = await m.run(`return [...document.querySelectorAll("#still-chrome .slot-row > .slot")].map((node) => {
      const box = node.getBoundingClientRect(); return [box.left + box.width / 2, box.top + box.height / 2]; });`);
    // Real pointer input through Marionette's actions (chrome coordinates).
    const mouse = (type, x, y) => m.send('WebDriver:PerformActions', { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' },
      actions: type === 'mousedown' ? [{ type: 'pointerMove', x: Math.round(x), y: Math.round(y), origin: 'viewport' }, { type: 'pointerDown', button: 0 }]
        : type === 'mouseup' ? [{ type: 'pointerMove', x: Math.round(x), y: Math.round(y), origin: 'viewport' }, { type: 'pointerUp', button: 0 }]
        : [{ type: 'pointerMove', x: Math.round(x), y: Math.round(y), origin: 'viewport' }] }] });
    // The press and the first move are real input and start a real drag
    // session. From there the system has the pointer, which nobody here holds:
    // the moves, the drop and its end are told as the system would tell them.
    const drag = (type, x, y) => m.run(`const [type, x, y] = arguments;
      const session = Cc["@mozilla.org/widget/dragservice;1"].getService(Ci.nsIDragService).getCurrentSession(window);
      if (!session) return "no drag session";
      if (type === "cancel") session.userCancelled();
      else {
        const data = new DataTransfer();
        data.setData("application/x-still-slot", "");
        (document.elementFromPoint(x, y) || document.documentElement).dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, screenX: x, screenY: y, dataTransfer: data }));
      }
      if (type !== "dragover") session.endDragSession(true);
      return "";`, [type, x, y]).then((error) => assert.equal(error, '', `${type}: the slot is on a real drag`));
    const pickUp = async (x, y) => { await mouse('mousedown', x, y); await mouse('mousemove', x + 14, y); };
    const [x0, y0] = centers[0];
    const tabStyle = () => m.run(`const slot = document.querySelector("#still-chrome .slot");
      const surface = slot.querySelector(".slot-surface");
      const bar = surface.getBoundingClientRect();
      const close = getComputedStyle(slot.querySelector(".slot-close"));
      return { x: bar.x + bar.width / 2, width: bar.width,
        round: parseFloat(getComputedStyle(surface).borderRadius) >= bar.height / 2,
        hover: matchMedia("(hover: hover)").matches,
        clickable: close.pointerEvents === "auto", opacity: Number(close.opacity) };`);
    await mouse('mousemove', ...centers[1]);
    await wait(300);
    const rest = await tabStyle();
    assert.ok(rest.round && Math.abs(rest.x - x0) < .5, 'the tab is round and centered at rest');
    if (rest.hover) assert.ok(!rest.clickable && !rest.opacity, 'Close does not intercept clicks at rest');
    await mouse('mousemove', x0, y0);
    await wait(300);
    const hovered = await tabStyle();
    assert.ok(hovered.round && Math.abs(hovered.x - x0) < .5, 'hover keeps the center fixed');
    assert.ok(hovered.clickable && hovered.opacity === 1, 'hover reveals Close');
    if (rest.hover) assert.ok(hovered.width > rest.width, 'the tab expands on hover');
    await pickUp(x0, y0);
    for (let i = 1; i <= 12; i++) { await drag('dragover', x0 + (centers[2][0] - x0) * i / 12, y0 + i * 0.6); await wait(16); }
    await wait(120);
    const mid = await m.run(`return { lifted: !!document.querySelector(".slot.lifted"), shifted: [...document.querySelectorAll("#still-chrome .slot-row > .slot")].map((node) => node.style.translate || "") };`);
    console.log('mid-drag', JSON.stringify(mid));
    assert.ok(mid.lifted, 'the dragged slot lifts');
    await capture('drag-mid');
    await drag('drop', centers[2][0], y0 + 7);
    await m.send('WebDriver:ReleaseActions', {});
    await wait(900);
    assert.deepEqual(await order(), ['TWO', 'THREE', 'ONE', 'FOUR'], 'drop moves the slot');
    const settled = await m.run('return [...document.querySelectorAll("#still-chrome .slot-row > .slot")].every((node) => !node.style.translate);');
    assert.ok(settled, 'slots settle with no leftover offsets');
    assert.equal(await m.run('return gBrowser.selectedTab.label;'), 'ONE', 'a drag does not switch slots');

    // ---- Escape cancels a drag
    await pickUp(centers[0][0], y0);
    for (let i = 1; i <= 8; i++) { await drag('dragover', centers[0][0] + (centers[3][0] - centers[0][0]) * i / 8, y0); await wait(16); }
    assert.ok(await m.run('return [...document.querySelectorAll("#still-chrome .slot-row > .slot")].filter((node) => parseFloat(node.style.translate)).length > 2;'), 'the others make room');
    await drag('cancel');
    await m.send('WebDriver:ReleaseActions', {});
    await wait(900);
    assert.deepEqual(await order(), ['TWO', 'THREE', 'ONE', 'FOUR'], 'Escape keeps the order');

    // ---- keyboard: Ctrl+Shift+Left on FOUR
    await m.run(`const pill = document.querySelectorAll("#still-chrome .slot-row > .slot")[3]; pill.focus();
      pill.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", ctrlKey: true, shiftKey: true, bubbles: true }));`);
    await wait(700);
    assert.deepEqual(await order(), ['TWO', 'THREE', 'FOUR', 'ONE'], 'Ctrl+Shift+Left moves the focused slot');

    // ---- a plain click still switches, a double-click still edits
    await m.run(open);
    await wait(500);
    const now = await m.run(`return [...document.querySelectorAll("#still-chrome .slot-row > .slot")].map((node) => {
      const box = node.getBoundingClientRect(); return [box.left + box.width / 2, box.top + box.height / 2]; });`);
    await m.send('WebDriver:PerformActions', { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' },
      actions: [{ type: 'pointerMove', x: Math.round(now[1][0]), y: Math.round(now[1][1]), origin: 'viewport' }, { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }] }] });
    await wait(500);
    assert.equal(await m.run('return gBrowser.selectedTab.label;'), 'THREE', 'a click switches slots');
    await m.send('WebDriver:PerformActions', { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' },
      actions: [{ type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }, { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }] }] });
    await wait(400);
    assert.ok(await m.run('return !!document.querySelector(".slot.editing");'), 'a double-click edits the address');
    await m.run('window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); document.querySelector(".slot-inline input")?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));');
    await m.run('gBrowser.selectedTab = StillChrome.slotTabs()[3];');
    await wait(500);

    // ---- agent visuals (the window side; a real agent runs further below).
    // Marionette and Still's agent engine cannot hold sessions at once, so
    // this part feeds the window the same updates StillAgent sends.
    const agentTab = await m.run(`const tab = StillChrome.agent.openTab(arguments[0]); return tab.linkedBrowser.browserId;`, [page('#e9ecef', 'AGENT', '<br><button style="font-size:28px;padding:14px 26px">Sign in</button>').replace('color%3Awhite', 'color%3A%23222')]);
    await m.run(`StillChrome.agent.update({ clients: ["Check"], engine: true });`);
    await wait(500);
    const notice = () => m.run(`const line = document.querySelector("#still-agent-narration");
      const step = line.querySelector(".agent-narration-text");
      const stop = line.querySelector("button");
      const bar = line.getBoundingClientRect();
      const button = stop.getBoundingClientRect();
      const mark = line.querySelector(".agent-narration-mark").getBoundingClientRect();
      const style = getComputedStyle(stop);
      return { stop: style.opacity === "1" && style.pointerEvents === "auto",
        centered: Math.abs(bar.left + bar.width / 2 - innerWidth / 2) < 0.5,
        collapsed: style.opacity === "0" && style.pointerEvents === "none",
        hover: matchMedia("(hover: hover)").matches,
        motion: matchMedia("(prefers-reduced-motion: no-preference) and (forced-colors: none)").matches,
        shimmer: getComputedStyle(step).animationName === "still-agent-shimmer",
        left: button.left, width: bar.width, x: mark.x + mark.width / 2, y: mark.y + mark.height / 2,
        insets: [mark.left - bar.left, button.top - bar.top, bar.right - button.right, bar.bottom - button.bottom],
        logo: line.querySelector(".agent-client-logo")?.getAttribute("src") || "",
        fits: step.scrollWidth <= step.clientWidth + 1, passive: getComputedStyle(line).pointerEvents === "none" };`);
    const connected = await notice();
    assert.ok(connected.centered, 'the connection notice is centered in the window');
    assert.ok(connected.passive && !connected.shimmer, 'connection status stays still and lets clicks through');
    assert.ok(connected.hover ? connected.collapsed : connected.stop, 'Stop waits for hover except on touch screens');
    assert.equal(connected.logo, '', 'an unknown client keeps the Still mark');
    assert.equal(await m.run('return document.querySelectorAll(".agent-dock:not([hidden]) .agent-dock-site").length;'), 1, 'the agent tab shows beside the mark');
    const front = await m.run('return gBrowser.selectedBrowser.browserId;');
    const send = (activity) => m.run(`StillChrome.agent.update({ clients: ["Check"], engine: true, activity: arguments[0] });`, [activity]);
    await send({ tab: agentTab, label: "Opening", target: "example.com" });
    await send({ tab: front, client: "Codex", label: "Reading the page", target: "" });
    await wait(250);
    assert.ok(await m.run('return document.querySelector("#still-agent-narration").classList.contains("visible");'), 'steps without an element are narrated');
    const reading = await notice();
    assert.ok(reading.fits && reading.shimmer === reading.motion, 'the step fits and respects motion preferences');
    assert.equal(reading.logo, 'resource://still/logos/openai.svg', 'the active harness supplies the mark');
    await capture('agent-narrate');
    await mouse('mousemove', reading.x, reading.y);
    await wait(320);
    const expanded = await notice();
    assert.ok(reading.centered && expanded.centered, 'the pill expands equally to the left and right');
    assert.ok(expanded.stop && (!reading.hover || expanded.width > reading.width), 'hover reveals Stop');
    assert.ok(Math.max(...expanded.insets) - Math.min(...expanded.insets) < 0.1, 'the mark and Stop share the curve of the bar');
    await send({ tab: front, client: "Codex", label: "Scrolling" });
    assert.equal((await notice()).left, expanded.left, 'a new step cannot move Stop under the pointer');
    await mouse('mousemove', 500, 300);
    await wait(320);
    const collapsed = await notice();
    assert.ok(collapsed.centered, 'the shorter step remains centered after collapse');
    if (reading.hover) assert.ok(collapsed.collapsed, 'leaving the notice hides Stop');
    await m.run('document.querySelector("#still-agent-narration button").focus();');
    await wait(320);
    assert.ok((await notice()).stop, 'keyboard focus also reveals Stop');
    await m.run('document.querySelector("#still-agent-narration button").blur();');
    const box = await m.run(`const area = gBrowser.selectedBrowser.getBoundingClientRect(); return { x: area.width / 2 - 90, y: area.height / 2 + 30, width: 180, height: 56 };`);
    await send({ tab: front, label: "Clicking", target: "Sign in", box });
    await wait(130);
    await capture('agent-aim');
    await wait(400);
    const visuals = await m.run(`return { pointer: document.querySelector("#still-agent-pointer").classList.contains("visible"),
      label: document.querySelector(".agent-pointer-label").textContent,
      ring: document.querySelector("#still-agent-focus").classList.contains("visible"),
      narration: document.querySelector("#still-agent-narration").classList.contains("visible") };`);
    console.log('agent visuals', JSON.stringify(visuals));
    assert.ok(visuals.pointer && visuals.ring, 'pointer and ring show on the page in front');
    assert.ok(!visuals.narration, 'the pointer label replaces the narration');
    assert.match(visuals.label, /Clicking.*Sign in/);
    await capture('agent-aimed');
    await send({ tab: front, label: "Typing in", target: "Search", box: { ...box, y: box.y + 90, width: 320 } });
    await wait(500);
    await capture('agent-typing');
    // Working in a slot behind the current one marks that slot.
    const behind = await m.run('return StillChrome.slotTabs()[1].linkedBrowser.browserId;');
    await send({ tab: behind, label: "Scrolling", target: "" });
    assert.ok(await m.run('return !!document.querySelector(".slot.agent-busy");'), 'a slot behind is marked');
    const calm = await m.run(`const busy = document.querySelector(".slot.agent-busy");
      const dock = document.querySelector(".agent-dock");
      const box = dock.getBoundingClientRect();
      return { ring: document.querySelectorAll(".agent-light, .agent-dock-star").length,
        round: Math.abs(box.width - box.height) < 0.5, sites: dock.querySelectorAll(".agent-dock-site").length,
        title: getComputedStyle(busy.querySelector(".slot-title")).animationName,
        motion: matchMedia("(prefers-reduced-motion: no-preference) and (forced-colors: none)").matches };`);
    console.log('agent marks', JSON.stringify(calm));
    assert.equal(calm.ring, 0, 'no running light or star in the bar');
    assert.ok(calm.round && calm.sites === 1, 'the agent dock is a circle with one icon');
    if (calm.motion) assert.equal(calm.title, 'still-agent-shimmer', 'the busy slot title shimmers');
    const opened = { tab: { id: agentTab } };

    // The gallery and slot lights work without a floating preview. Only an
    // explicit opt-in should start streaming a background tab.
    assert.ok(await m.run(`const view = document.querySelector("#still-agent-view");
      return view.inert && !view.classList.contains("visible") && getComputedStyle(view).pointerEvents === "none";`),
      'background work leaves the page unobstructed by default');
    await m.run('Services.prefs.setBoolPref("still.agent.liveView", true);');
    // ---- the live view: the agent works in its hidden tab
    await send({ tab: agentTab, label: "Clicking", target: "Sign in", box: { x: 520, y: 330, width: 240, height: 70 } });
    await wait(400);
    const pill = await m.run(`const view = document.querySelector("#still-agent-view"); const box = view.getBoundingClientRect();
      return { visible: view.classList.contains("visible"), open: view.classList.contains("open"), radius: getComputedStyle(view).borderTopLeftRadius,
        centered: Math.abs(box.left + box.width / 2 - innerWidth / 2) < 1, height: Math.round(box.height) };`);
    console.log('live pill', JSON.stringify(pill));
    assert.ok(pill.visible && !pill.open && pill.centered, 'the live view rests as a pill at the bottom centre');
    assert.equal(pill.radius, '21px', 'a pill: radius half its height');
    assert.equal(await m.run('return getComputedStyle(document.querySelector("#still-agent-narration")).visibility;'), 'hidden', 'one pill: the notice steps aside');
    await m.run('document.querySelector(".agent-view-caption").click();');
    await wait(1200);
    const live = await m.run(`const view = document.querySelector("#still-agent-view");
      const canvas = view.querySelector("canvas");
      const pixel = canvas.width ? [...canvas.getContext("2d").getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1).data] : [];
      return { visible: view.classList.contains("visible"), frame: view.classList.contains("has-frame"), aiming: view.classList.contains("aiming"),
        size: [canvas.width, canvas.height], pixel, step: view.querySelector(".agent-view-step").textContent, place: view.querySelector(".agent-view-place").textContent,
        stage: view.querySelector(".agent-view-stage").localName, radii: [getComputedStyle(view).borderTopLeftRadius, getComputedStyle(view.querySelector(".agent-view-stage")).borderTopLeftRadius],
        marks: view.querySelectorAll(".agent-star, .agent-client-logo").length };`);
    console.log('live view', JSON.stringify(live));
    assert.ok(live.visible && live.frame && live.aiming, 'the live view shows the hidden agent tab with the pointer');
    assert.equal(live.step, 'Clicking “Sign in”');
    assert.equal(live.place, 'Agent tab');
    assert.equal(live.stage, 'button', 'the picture shows the tab');
    assert.deepEqual(live.radii, ['18px', '13px'], 'a click opens it into the page, concentric corners');
    assert.equal(live.marks, 0, 'no star or harness logo on the card');
    await capture('agent-live-view');

    // ---- the gallery behind the agent's icon in the bar: each of its tabs and what it does
    await m.run(open);
    await wait(500);
    await m.run('document.querySelector(".agent-dock").click();');
    await wait(400);
    await send({ tab: agentTab, client: "Codex", label: "Clicking", target: "Sign in", box: { x: 520, y: 330, width: 240, height: 70 } });
    await wait(1500);
    const gallery = await m.run(`const page = document.querySelector("#still-agent-gallery");
      const canvas = page.querySelector(".agent-tile-canvas");
      const at = canvas?.width ? [...canvas.getContext("2d").getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height * .9), 1, 1).data].slice(0, 3) : [];
      return { open: !page.hidden, tiles: page.querySelectorAll(".agent-tile").length, title: page.querySelector(".agent-tile-title")?.textContent,
        step: page.querySelector(".agent-tile-meta")?.textContent, status: page.querySelector(".agent-gallery-status-text").textContent, picture: at,
        stop: [...page.querySelectorAll("button")].some((node) => /Stop/.test(node.textContent) && !node.hidden) };`);
    console.log('gallery', JSON.stringify(gallery));
    assert.ok(gallery.open && gallery.tiles === 1, 'the gallery shows the one agent tab');
    assert.equal(gallery.title, 'AGENT');
    assert.match(gallery.step, /Clicking “Sign in”/, 'the click is told on its tile');
    assert.match(gallery.status, /Clicking “Sign in” in AGENT/, 'and in the status line');
    assert.deepEqual(gallery.picture, [233, 236, 239], 'with a live picture of the page');
    assert.ok(gallery.stop, 'agents can be stopped from here');
    await capture('agent-panel');

    // ---- drop the agent tab into the row (synthetic drag events)
    const dropped = await m.run(`
      const id = arguments[0];
      const tab = gBrowser.tabs.find((t) => t.linkedBrowser.browserId === id);
      StillChrome.state.draggingAgentTab = tab;
      const row = document.querySelector("#still-chrome .slot-row");
      const target = row.children[1].getBoundingClientRect();
      const data = new DataTransfer();
      data.setData("application/x-still-agent-tab", String(id));
      const fire = (type) => row.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, clientX: target.left + 20, clientY: target.top + 10, dataTransfer: data }));
      fire("dragenter"); fire("dragover");
      return { ghost: document.querySelector(".still-slot-ghost").classList.contains("visible"), dt: data.types.join(",") };
    `, [opened.tab.id]);
    console.log('drag preview', JSON.stringify(dropped));
    await wait(350);
    await capture('agent-drop-preview');
    await m.run(`
      const row = document.querySelector("#still-chrome .slot-row");
      // Layout position: the preview has already slid this slot aside.
      const box = row.getBoundingClientRect();
      const target = { left: box.left + row.children[1].offsetLeft, top: box.top };
      const data = new DataTransfer();
      data.setData("application/x-still-agent-tab", String(arguments[0]));
      row.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, clientX: target.left + 20, clientY: target.top + 10, dataTransfer: data }));
      StillChrome.state.draggingAgentTab = null;
    `, [opened.tab.id]);
    await wait(900);
    const after = await order();
    console.log('after agent drop', JSON.stringify(after));
    assert.equal(after[1], 'AGENT', 'the agent tab lands where it was dropped');
    assert.equal(await m.run('return document.querySelectorAll(".agent-dock:not([hidden]) .agent-dock-site").length;'), 0, 'it leaves the agent tabs');
    await capture('agent-dropped');
    // ---- links and text dropped from a page
    const dropText = (index, type, value) => m.run(`
      const row = document.querySelector("#still-chrome .slot-row");
      const box = row.getBoundingClientRect();
      const node = [...row.children].at(arguments[0]);
      const at = { clientX: box.left + node.offsetLeft + 30, clientY: box.top + 12 };
      const data = new DataTransfer();
      data.setData(arguments[1], arguments[2]);
      for (const type of ["dragenter", "dragover"]) row.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, ...at, dataTransfer: data }));
      const hint = node.querySelector(".slot-drop-hint")?.textContent;
      row.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, ...at, dataTransfer: data }));
      return hint;
    `, [index, type, value]);
    const hintLoad = await dropText(0, 'text/uri-list', 'https://example.com/dropped');
    assert.equal(hintLoad, 'Open here');
    let firstUrl = '';
    for (let i = 0; i < 40 && !/example\.com/.test(firstUrl); i++) {
      await wait(250);
      firstUrl = await m.run('const browser = StillChrome.slotTabs()[0].linkedBrowser; return browser.currentURI.spec + " " + (browser.userTypedValue || "");');
    }
    console.log('dropped link', firstUrl);
    assert.match(firstUrl, /example\.com\/dropped/, 'a link dropped on a slot opens there');
    await m.run('for (const tab of StillChrome.slotTabs().slice(3)) gBrowser.removeTab(tab);');
    await wait(400);
    // Behind the slots in use the row ends with one empty slot.
    const hintNew = await dropText(-1, 'text/plain', 'still browser slots');
    assert.equal(hintNew, 'Open in a new slot');
    await wait(1200);
    const lastUrl = await m.run('const tabs = StillChrome.slotTabs(); return [tabs.length, tabs[tabs.length - 1].linkedBrowser.currentURI.spec];');
    console.log('dropped text', JSON.stringify(lastUrl));
    assert.equal(lastUrl[0], 4, 'text on an empty slot opens a new slot');
    assert.match(lastUrl[1], /still(%20|\+)browser(%20|\+)slots/, 'and searches for it');
    console.log('window checks passed');
  } finally {
    await s.stop();
  }
}

// A real agent client on a second disposable profile without Marionette:
// the aim pause and target names must not change what the agent does.
async function realAgent() {
  const s = await launch({ headless: true, marionette: false });
  const { StillClient } = require('../agent/client');
  try {
    let agent = null;
    for (let i = 0; i < 60 && !agent; i++) {
      await wait(500);
      try { agent = await new StillClient({ dir: s.agentDir, client: 'Check' }).connect(); } catch {}
    }
    assert.ok(agent, 'agent connects');
    const form = page('#2c6cb4', 'FORM', '<br><input placeholder="Search" style="font-size:24px"><button style="font-size:28px" onclick="this.textContent=\'Done \'+document.querySelector(\'input\').value">Sign in</button>');
    const { tab } = await agent.call('tabs.open', { url: form });
    await agent.call('page.wait', { tab: tab.id, text: 'FORM' });
    const snap = await agent.call('page.snapshot', { tab: tab.id });
    const field = /textbox "Search" \[ref=(e\d+)\]/.exec(snap.text)?.[1];
    const button = /button "Sign in" \[ref=(e\d+)\]/.exec(snap.text)?.[1];
    assert.ok(field && button, `snapshot has the field and the button:\n${snap.text}`);
    await agent.call('input.type', { tab: tab.id, ref: field, text: 'still' });
    await agent.call('input.click', { tab: tab.id, ref: button });
    const text = await agent.call('page.text', { tab: tab.id });
    assert.match(text.text, /Done still/, 'typing and clicking still land');
    agent.close();
    console.log('agent checks passed');
  } finally {
    await s.stop();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });

// Still's window layer in a real browser: the bar, the strip the slots slide on, the edges, the
// dock, the tool panel. Every step starts with the pages ONE, TWO and THREE, judges what it sees
// and goes on; if anything was wrong the check ends with 1. Pictures: firefox/.local/checks/
//   node firefox/tools/check-ui.js [step,step…]     without names: every step
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { launch } = require('./session');

const out = path.join(__dirname, '..', '.local', 'checks');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const page = (color, label) => `data:text/html,<body style="margin:0;background:${encodeURIComponent(color)};color:white;font:700 120px sans-serif;display:grid;place-items:center;height:100vh">${label}</body>`;
const PAGES = [page('#b4462c', 'ONE'), page('#2c6cb4', 'TWO'), page('#2c8f55', 'THREE')];
const MORE = page('#aa7722', 'MORE');

// A full-window animated WebGL shader: a page that is heavy to draw.
const shaderPage = (label) => 'data:text/html,' + encodeURIComponent(`<body style="margin:0;overflow:hidden;background:#000"><canvas id=c style="position:fixed;inset:0;width:100vw;height:100vh"></canvas>
<div style="position:fixed;inset:0;display:grid;place-items:center;color:#fff;font:700 110px sans-serif">${label}</div><script>
const c=document.getElementById('c'),g=c.getContext('webgl');
const fit=()=>{c.width=innerWidth;c.height=innerHeight;g&&g.viewport(0,0,c.width,c.height)};fit();onresize=fit;window.frames=0;
if(g){const sh=(t,s)=>{const o=g.createShader(t);g.shaderSource(o,s);g.compileShader(o);return o};
const p=g.createProgram();g.attachShader(p,sh(g.VERTEX_SHADER,'attribute vec2 a;void main(){gl_Position=vec4(a,0,1);}'));
g.attachShader(p,sh(g.FRAGMENT_SHADER,'precision highp float;uniform float t;uniform vec2 r;void main(){vec2 u=gl_FragCoord.xy/r;float v=sin(u.x*9.+t*1.3)*cos(u.y*7.-t);gl_FragColor=vec4(.5+.5*v,.3,.5-.4*v,1);}'));
g.linkProgram(p);g.useProgram(p);const b=g.createBuffer();g.bindBuffer(g.ARRAY_BUFFER,b);g.bufferData(g.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]),g.STATIC_DRAW);
const l=g.getAttribLocation(p,'a');g.enableVertexAttribArray(l);g.vertexAttribPointer(l,2,g.FLOAT,false,0,0);
const T=g.getUniformLocation(p,'t'),R=g.getUniformLocation(p,'r');
(function f(n){g.uniform1f(T,n/1000);g.uniform2f(R,c.width,c.height);g.drawArrays(g.TRIANGLES,0,3);window.frames++;requestAnimationFrame(f)})(0);}
</script></body>`);

let session, m;
const failures = [];
let step = '';
const ok = (what, pass, seen) => {
  console.log(`  ${pass ? 'ok  ' : 'FAIL'} ${what}${seen === undefined ? '' : `: ${typeof seen === 'string' ? seen : JSON.stringify(seen)}`}`);
  if (!pass) failures.push(`${step}: ${what}`);
};
const same = (what, seen, wanted) => {
  let pass = true;
  try { assert.deepEqual(seen, wanted); } catch { pass = false; }
  ok(what, pass, pass ? seen : `${JSON.stringify(seen)}, wanted ${JSON.stringify(wanted)}`);
};

// What the steps read in the window. `slide` is what must be gone once the strip rests.
const HELPERS = `
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const { state } = StillChrome;
  const panels = () => [...gBrowser.tabpanels.children];
  const panelAt = (index) => document.getElementById(gBrowser.tabs[index].linkedPanel);
  const width = gBrowser.tabpanels.getBoundingClientRect().width;
  const offset = (panel) => { const t = getComputedStyle(panel).transform; return t === "none" ? 0 : new DOMMatrixReadOnly(t).m41; };
  const stretch = (panel) => { const s = getComputedStyle(panel).scale; return s === "none" ? 1 : parseFloat(s); };
  const selected = () => gBrowser.tabs.indexOf(gBrowser.selectedTab);
  const moving = () => panels().some((panel) => panel.matches(".still-slide-in, .still-slide-out") || panel.getAnimations().length);
  // At rest: the chosen page is the one in front and nothing slides, springs or waits to.
  const rest = async () => { for (const end = performance.now() + 5000; performance.now() < end && !panelAt(selected()).matches(".deck-selected");) await frame();
    for (const end = performance.now() + 5000; performance.now() < end && (state.strip || state.slide || state.stretch || moving());) await frame(); };
  const leftovers = () => ({ slide: Boolean(state.strip || state.slide), classes: panels().filter((panel) => panel.matches(".still-slide-in, .still-slide-out")).length,
    animations: panels().reduce((sum, panel) => sum + panel.getAnimations().length, 0), offset: Math.round(offset(panelAt(selected()))) });
  const open = () => document.getElementById("still-chrome").classList.contains("open");
`;
const CLEAN = { slide: false, classes: 0, animations: 0, offset: 0 };
/** Runs an async function body in the window; a throw in there is a throw here. */
const inWindow = async (body, ...args) => {
  const got = await m.runAsync(`const done = arguments[arguments.length - 1], args = [...arguments].slice(0, -1);
    (async () => { ${HELPERS} ${body} })().then((value) => done({ value: value ?? null }), (error) => done({ error: String(error) + " " + (error.stack || "") }));`, args);
  if (got.error) throw new Error(got.error);
  return got.value;
};
const until = async (what, body, ...args) => {
  const seen = await inWindow(`for (const end = performance.now() + 6000; performance.now() < end; await sleep(40)) { const got = await (async () => { ${body} })(); if (got) return true; } return false;`, ...args);
  ok(what, seen);
  return seen;
};
const picture = async (name) => { fs.writeFileSync(path.join(out, `${name}.png`), Buffer.from(await m.screenshot(), 'base64')); };
const pointer = (x, y) => m.send('WebDriver:PerformActions', { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' },
  actions: [{ type: 'pointerMove', x: Math.round(x), y: Math.round(y), origin: 'viewport', duration: 40 }] }] });

/** The same start for every step: these pages, loaded and painted once, the first one in front, at rest. */
async function fresh(urls = PAGES) {
  await inWindow(`
    document.getElementById("still-replacement-cancel")?.closest("[hidden]") || document.getElementById("still-replacement-cancel")?.click();
    const old = [...gBrowser.tabs];
    state.bypassLimit = true;
    const added = args[0].map((url) => gBrowser.addTrustedTab(url));
    state.bypassLimit = false;
    gBrowser.selectedTab = added[0];
    for (const tab of old) gBrowser.removeTab(tab, { animate: false });
    for (const end = performance.now() + 10000; performance.now() < end && added.some((tab, i) => tab.linkedBrowser.currentURI.spec !== args[0][i] || tab.hasAttribute("busy"));) await sleep(50);
    for (const tab of [...added.slice(1), added[0]]) { gBrowser.selectedTab = tab; await rest(); await sleep(120); }
    if (selected() !== 0 || gBrowser.tabs.length !== args[0].length) throw new Error("the step could not begin fresh: " + selected() + " of " + gBrowser.tabs.length);
  `, urls);
}

const STEPS = {
  async splash() {
    ok('the opening is over and the window is free', await inWindow('return !document.getElementById("still-splash") && !state.starting && !document.documentElement.hasAttribute("still-starting");'));
    await m.run('StillChrome.replaySplash();');
    ok('it plays again', await inWindow('return Boolean(document.getElementById("still-splash")?.getAnimations({ subtree: true }).length);'));
    await wait(200);
    await picture('splash');
    await until('and goes away by itself', 'return !document.getElementById("still-splash") && !state.starting;');
  },

  async bar() {
    await pointer(700, 500);
    await until('the bar is away while the pointer is on the page', 'return !open();');
    await pointer(700, 1);
    await until('the pointer at the top edge brings it', 'return open();');
    await wait(500);
    const row = await inWindow(`const slots = [...document.querySelectorAll("#still-chrome .slot:not(.leaving)")];
      return { titles: slots.map((slot) => slot.querySelector(".slot-title")?.textContent || "").filter(Boolean).length, active: slots.findIndex((slot) => slot.classList.contains("active")),
        empty: slots.filter((slot) => slot.classList.contains("empty")).length, inside: slots.every((slot) => { const r = slot.getBoundingClientRect(); return r.width > 20 && r.left >= 0 && r.right <= innerWidth && r.top >= 0; }) };`);
    same('three pages, the first one marked, one open place, all in the window', row, { titles: 3, active: 0, empty: 1, inside: true });
    await picture('bar');
    await pointer(700, 500);
    await until('the pointer back on the page sends it away', 'return !open();');
  },

  async slide() {
    const mid = await inWindow(`StillChrome.activate(gBrowser.tabs[1], 1);
      for (let i = 0; i < 60 && !state.slide; i++) await frame();
      if (!state.slide) return "no slide";
      state.slide.animations.forEach((animation) => { animation.pause(); animation.currentTime = 90; });
      await frame();
      return { one: offset(panelAt(0)) / width, two: offset(panelAt(1)) / width };`);
    ok('partway, both pages lie side by side', mid.one < 0 && mid.one > -1 && Math.abs(mid.two - mid.one - 1) < 0.01, mid);
    await picture('slide-mid');
    const end = await inWindow('state.slide?.animations.forEach((animation) => animation.play()); await rest(); return { selected: selected(), ...leftovers() };');
    same('it lands on the second page and leaves nothing behind', end, { selected: 1, ...CLEAN });
  },

  async rapid() {
    const turn = await inWindow(`StillChrome.activate(gBrowser.tabs[1], 1);
      for (let i = 0; i < 60 && !state.slide; i++) await frame();
      await sleep(90);
      const read = () => [offset(panelAt(0)), offset(panelAt(1))];
      const before = read();
      StillChrome.activate(gBrowser.tabs[0], -1);
      const after = read();
      await rest();
      return { before, after, jump: Math.max(...before.map((x, i) => Math.abs(after[i] - x))) / width, end: { selected: selected(), ...leftovers() } };`);
    ok('it was under way when it turned round', turn.before[0] < -1, turn.before.map(Math.round));
    ok('turning round does not jump', turn.jump < 0.05, turn.jump);
    same('and it is back on the first page', turn.end, { selected: 0, ...CLEAN });
    // A page that leaves the strip while it is still turning must not keep its place out there: it
    // may come back without a slide.
    const back = await inWindow(`StillChrome.activate(gBrowser.tabs[2], 1); await rest();
      StillChrome.activate(gBrowser.tabs[0], -1);
      for (const end = performance.now() + 2000; performance.now() < end && !(offset(panelAt(0)) > -width * 0.95 && state.slide);) await frame();
      await sleep(60);
      StillChrome.activate(gBrowser.tabs[1], 1); await rest();
      StillChrome.activate(gBrowser.tabs[2], 0); await rest();
      return { selected: selected(), ...leftovers() };`);
    same('a page left behind on the way comes back in its place', back, { selected: 2, ...CLEAN });
  },

  async wheel() {
    // Real Ctrl+wheel notches over the page: they switch slots and never zoom.
    await pointer(700, 500);
    const spin = (count) => inWindow(`const box = gBrowser.selectedBrowser.getBoundingClientRect(), before = selected();
      for (let i = 0; i < args[0]; i++) {
        windowUtils.sendWheelEvent(box.left + box.width / 2, box.top + box.height / 2, 0, 3, 0, 1, Ci.nsIDOMWindowUtils.MODIFIER_CONTROL, 0, 0, 0);
        await sleep(45);
      }
      for (let i = 0; i < 40 && selected() !== before + args[0]; i++) await sleep(50);
      await rest();
      return { selected: selected(), zoom: ZoomManager.getZoomForBrowser(gBrowser.selectedBrowser), ...leftovers() };`, count);
    same('one notch is one slot, and no zoom', await spin(1), { selected: 1, zoom: 1, ...CLEAN });
    await fresh([...PAGES, MORE, MORE]);
    same('three quick notches are three slots', await spin(3), { selected: 3, zoom: 1, ...CLEAN });
  },

  async glide() {
    await fresh([...PAGES, MORE, MORE]);
    // A fast spin to the end, two notches against the edge, one back. Between two frames no page may
    // move further than the fastest spring could have carried it: more is a jump.
    const got = await inWindow(`const plan = [[0, 1], [60, 1], [125, 1], [190, 1], [700, 1], [780, 1], [1300, -1]];
      const start = performance.now(), frames = [];
      for (const [at, direction] of plan) setTimeout(() => StillChrome.onWheelGesture("slots", direction), at);
      let reached = 0, widest = 1, narrowest = 1, pushed = 0;
      while (performance.now() - start < 1900) {
        await frame();
        // The time the pages are drawn for: the clock runs on while a frame waits.
        const now = performance.now() - start, drawn = document.timeline.currentTime, last = panelAt(4);
        reached = Math.max(reached, selected());
        frames.push({ drawn, at: panels().map((panel) => panel.matches(".deck-selected, .still-slide-in, .still-slide-out") ? offset(panel) / width : null) });
        if (now > 700 && now < 1290) { widest = Math.max(widest, stretch(last)); narrowest = Math.min(narrowest, stretch(last)); pushed = Math.max(pushed, Math.abs(offset(last))); }
      }
      await rest();
      let speed = 0;
      frames.forEach(({ drawn, at }, i) => i && at.forEach((x, j) => {
        const before = frames[i - 1].at[j];
        if (x === null || before === null || (Math.abs(x) > 1.5 && Math.abs(before) > 1.5)) return;
        const time = drawn - frames[i - 1].drawn;
        if (time > 0) speed = Math.max(speed, Math.abs(x - before) / time * 1000);
      }));
      return { frames: frames.length, reached, speed: +speed.toFixed(1), widest: +widest.toFixed(3), narrowest, pushed: Math.round(pushed), end: { selected: selected(), ...leftovers() } };`);
    ok('the spin reaches the last slot', got.reached === 4, got.reached);
    ok('no page jumps on the way (slots a second)', got.speed < 30, got.speed);
    ok('the edge stretches the page, never shrinks it and shows no gap', got.widest > 1.001 && got.widest < 1.15 && got.narrowest >= 1 && got.pushed === 0, { widest: got.widest, narrowest: got.narrowest, pushed: got.pushed });
    same('one notch back rests on the fourth slot', got.end, { selected: 3, ...CLEAN });
  },

  async perf() {
    await fresh(['ONE', 'TWO', 'THREE'].map(shaderPage));
    const got = await inWindow(`const start = performance.now();
      StillChrome.activate(gBrowser.tabs[1], 1);
      while (!state.slide && performance.now() - start < 2000) await frame();
      const begun = Math.round(performance.now() - start);
      await frame(); await frame();
      const compositor = state.slide?.animations.map((animation) => animation.isRunningOnCompositor) || [];
      await rest();
      for (const index of [2, 1, 0, 1, 2, 1, 0, 2]) { StillChrome.activate(gBrowser.tabs[index]); await sleep(45); }
      await rest();
      const end = { selected: selected(), ...leftovers() };
      const shot = performance.now();
      const captured = await StillChrome.captureBrowser(gBrowser.selectedBrowser);
      return { begun, compositor, end, captured: Boolean(captured?.canvas.width), captureMs: Math.round(performance.now() - shot) };`);
    console.log(`  slide began after ${got.begun} ms, picture of a heavy page ${got.captureMs} ms`);
    ok('the slide runs on the compositor, heavy pages or not', got.compositor.length === 2 && got.compositor.every(Boolean), got.compositor);
    same('eight quick switches end on the last one asked for', got.end, { selected: 2, ...CLEAN });
    ok('the page can be pictured for the way back', got.captured);
  },

  async vertical() {
    await inWindow('gBrowser.selectedBrowser.fixupAndLoadURIString(args[0], { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });', page('#663399', 'NEXT'));
    await until('the next page is there', 'return gBrowser.selectedBrowser.currentURI.spec === args[0] && gBrowser.selectedBrowser.canGoBack && !gBrowser.selectedTab.hasAttribute("busy");', page('#663399', 'NEXT'));
    await wait(500);
    // Back, the old page leaves upwards and the earlier one follows from below; forward the other way.
    for (const [way, direction, url] of [['back', -1, PAGES[0]], ['forward', 1, page('#663399', 'NEXT')]]) {
      const mid = await inWindow(`BrowserCommands[args[0]]();
        for (const end = performance.now() + 5000; performance.now() < end && !state.vertical?.animations;) await frame();
        if (!state.vertical?.animations) return "no slide";
        const { canvas, animations } = state.vertical;
        animations.forEach((animation) => { animation.pause(); animation.currentTime = 70; });
        const part = (node) => new DOMMatrixReadOnly(getComputedStyle(node).transform).m42 / canvas.getBoundingClientRect().height;
        return { old: part(canvas), now: part(panelAt(0)) };`, way);
      ok(`${way}: the old page leaves ${direction < 0 ? 'upwards' : 'downwards'}, the other follows right behind`, mid.old * direction > 0.02 && mid.old * direction < 1 && Math.abs(mid.old - mid.now - direction) < 0.01, mid);
      await picture(`vertical-${way}`);
      const end = await inWindow('state.vertical?.animations?.forEach((animation) => animation.play()); for (const end = performance.now() + 4000; performance.now() < end && state.vertical;) await frame(); await rest(); return { at: gBrowser.selectedBrowser.currentURI.spec === args[0], over: !state.vertical, ...leftovers() };', url);
      same('it ends there with nothing left over', end, { at: true, over: true, ...CLEAN });
      await wait(300);
    }
  },

  async newtab() {
    await inWindow('BrowserCommands.openTab();');
    await until('a new slot opens in front', 'return gBrowser.tabs.length === 4 && selected() === 3 && !state.slide;');
    await until("it is Still's own start page", 'return gBrowser.selectedBrowser.currentURI.spec === BROWSER_NEW_TAB_URL && /^(moz-extension|chrome|resource):/.test(BROWSER_NEW_TAB_URL) && !gBrowser.selectedTab.hasAttribute("busy");');
    await wait(400);
    const seen = await inWindow('return { popups: [...document.querySelectorAll("panel, menupopup")].filter((p) => p.state === "open" || p.state === "showing").map((p) => p.id), urlbar: gURLBar.focused };');
    same("nothing of Firefox's opens with it, and its hidden address bar has not the keys", seen, { popups: [], urlbar: false });
    await picture('newtab');
  },

  async edit() {
    await inWindow(`await PlacesUtils.history.insertMany(["https://github.com/", "https://example.org/still"].map((url) => ({ url, title: url === "https://github.com/" ? "GitHub" : "Something else", visits: [{ date: new Date() }] })));
      StillChrome.beginEdit(gBrowser.selectedTab);
      const input = document.querySelector(".slot-inline input");
      input.value = "git"; input.dispatchEvent(new Event("input"));`);
    await until('typing in the slot offers a page from the history', 'return [...document.querySelectorAll(".address-sheet:not([hidden]) *")].some((node) => node.textContent.trim() === "GitHub");');
    const place = await inWindow('const slot = document.querySelector(".slot-inline").getBoundingClientRect(), sheet = document.querySelector(".address-sheet").getBoundingClientRect(); return { below: sheet.top >= slot.bottom - 1, inside: sheet.left >= 0 && sheet.right <= innerWidth && sheet.bottom <= innerHeight };');
    same('the list is under the slot and in the window', place, { below: true, inside: true });
    await picture('edit');
    await inWindow('document.querySelector(".slot-inline input").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));');
    await until('Escape puts it away, the page stays', 'return !document.querySelector(".slot-inline") && !document.querySelector(".address-sheet") && gBrowser.selectedBrowser.currentURI.spec === args[0];', PAGES[0]);
  },

  async panel() {
    await inWindow(`await PlacesUtils.history.insert({ url: "https://example.org/panel", title: "Seen before", visits: [{ date: new Date() }] });
      state.utilityMode = "history"; document.querySelector(".utility-button").click();`);
    await until('the tool button opens the history with the page in it', 'const panel = document.querySelector(".utility-panel:not(.agent-panel)"); return !panel.hidden && panel.textContent.includes("Seen before");');
    await wait(400);
    ok('it is in the window', await inWindow('const r = document.querySelector(".utility-panel:not(.agent-panel)").getBoundingClientRect(); return r.width > 100 && r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;'));
    await picture('panel');
    await inWindow('document.querySelector(".utility-button").click();');
    await until('and closes it', 'return document.querySelector(".utility-panel:not(.agent-panel)").hidden;');
  },

  async overflow() {
    await fresh([...PAGES, MORE, MORE]);
    await inWindow('gBrowser.addTab(args[0], { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });', page('#555555', 'SIX'));
    await until('a sixth page asks which one it may replace', 'return !document.getElementById("still-replacement-backdrop").hidden;');
    await picture('overflow');
    await inWindow('document.getElementById("still-replacement-cancel").click();');
    await until('Cancel leaves the five as they were', 'return document.getElementById("still-replacement-backdrop").hidden && StillChrome.slotTabs().length === 5 && gBrowser.tabs.length === 5 && StillChrome.slotTabs().every((tab) => tab.linkedBrowser.currentURI.spec !== args[0]);', page('#555555', 'SIX'));
  },

  async edge() {
    const armed = await inWindow(`StillChrome.activate(gBrowser.tabs[2], 0); await rest();
      StillChrome.cycleSlot(1);
      await sleep(450);
      return { offered: document.documentElement.getAttribute("still-edge"), tabs: gBrowser.tabs.length, stretched: stretch(panelAt(2)) > 1.001 };`);
    same('past the last slot a new one is offered, not opened', armed, { offered: 'new-slot', tabs: 3, stretched: true });
    await picture('edge');
    await inWindow('StillChrome.cycleSlot(1);');
    await until('one more notch opens it', 'return gBrowser.tabs.length === 4 && selected() === 3 && !document.documentElement.hasAttribute("still-edge") && !state.slide;');
    await fresh();
    await inWindow('StillChrome.activate(gBrowser.tabs[2], 0); await rest(); StillChrome.cycleSlot(1);');
    await until('left alone, the offer goes away and the page is as before', 'return !document.documentElement.hasAttribute("still-edge") && !state.stretch && stretch(panelAt(2)) === 1 && gBrowser.tabs.length === 3;');
  },

  async dock() {
    await inWindow('StillChrome.showDock(); StillChrome.moveDock(1);');
    await wait(500);
    const seen = await inWindow('return { shown: !document.querySelector("#still-tab-dock, .tab-dock").hidden, items: document.querySelectorAll(".tab-dock-item").length, marked: [...document.querySelectorAll(".tab-dock-item")].findIndex((item) => item.classList.contains("selected")), selected: selected() };');
    same('the dock shows three pages and an open place, the second marked', seen, { shown: true, items: 4, marked: 1, selected: 0 });
    await picture('dock');
    await inWindow('StillChrome.releaseDock();');
    await until('letting go takes that slot and puts the dock away', 'return selected() === 1 && document.querySelector("#still-tab-dock, .tab-dock").hidden && !state.slide;');
  }
};

async function main() {
  const wanted = process.argv[2] ? process.argv[2].split(',') : Object.keys(STEPS);
  const unknown = wanted.filter((name) => !Object.hasOwn(STEPS, name));
  if (unknown.length) throw new Error(`No such step: ${unknown.join(', ')}. There are ${Object.keys(STEPS).join(', ')}`);
  fs.mkdirSync(out, { recursive: true });
  session = await launch();
  m = session.marionette;
  try {
    await m.chrome();
    step = 'start';
    await until('the window is ready', 'return Boolean(window.StillChrome) && !state.starting;');
    for (step of wanted) {
      console.log(step);
      try { await fresh(); await STEPS[step](); } catch (error) { ok('the step ran to its end', false, error.message); }
    }
    step = 'console';
    const errors = await m.run(`return Services.console.getMessageArray()
      .filter((message) => message instanceof Ci.nsIScriptError && !(message.flags & Ci.nsIScriptError.warningFlag))
      .map((message) => message.errorMessage + " @ " + message.sourceName + ":" + message.lineNumber).filter((message) => /still/i.test(message));`);
    ok("no script error in Still's own files", !errors.length, errors.length ? errors.slice(-10) : undefined);
  } finally { await session.stop(); }
  if (failures.length) throw new Error(`${failures.length} failed:\n  ${failures.join('\n  ')}`);
  console.log('Still window checks: OK');
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });

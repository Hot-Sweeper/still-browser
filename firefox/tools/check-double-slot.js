// Double slots, in an isolated profile: the tabs of a split share one slot
// in the bar, a click on a part shows that page, the double slot moves as
// one piece, and a double click splits it apart again.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { launch } = require('./session');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const out = path.join(__dirname, '..', '.local', 'checks');
const page = (color, label) => `data:text/html,<title>${label}</title><body style="margin:0;background:${color};color:white;font:700 60px sans-serif;display:grid;place-items:center;height:100vh">${label}</body>`;

async function main() {
  fs.mkdirSync(out, { recursive: true });
  const session = await launch({ headless: true, args: ['--width', '1400', '--height', '900'] });
  const m = session.marionette;
  const shot = async (name) => fs.writeFileSync(path.join(out, `${name}.png`), Buffer.from(await m.screenshot(), 'base64'));
  const tab = (label) => `gBrowser.tabs.find((t) => t.label === "${label}")`;
  // The row as text: a double slot is [A+B], the part you are in has a *.
  const row = () => m.run(`return [...document.querySelectorAll("#still-chrome .slot-row > .slot")].map((p) => p.classList.contains("empty")
    ? "_" : p.stillParts ? "[" + [...p.querySelectorAll(".slot-part")].map((x) => x.querySelector(".slot-title").textContent + (x.classList.contains("current") ? "*" : "")).join("+") + "]"
    : p.querySelector(".slot-title").textContent).join(" ");`);
  try {
    await m.chrome();
    await wait(1500);
    await m.run(`const u = arguments[0]; gBrowser.selectedBrowser.fixupAndLoadURIString(u[0], { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
      for (const x of u.slice(1)) gBrowser.addTrustedTab(x); gBrowser.selectedTab = gBrowser.tabs[0];`,
    [[page('%23224', 'ONE'), page('%23242', 'TWO'), page('%23422', 'THREE'), page('%23442', 'FOUR')]]);
    await wait(1500);
    await m.run('document.querySelector("#still-reveal").dispatchEvent(new MouseEvent("mouseenter", { clientX: 300 }));');
    await wait(600);
    assert.equal(await row(), 'ONE TWO THREE FOUR _');

    // THREE joins TWO on the right: one double slot, four places in the row.
    await m.run(`gBrowser.selectedTab = ${tab('TWO')}; StillChrome.tiles.drop("right", ${tab('THREE')});`);
    await wait(900);
    assert.equal(await row(), 'ONE [TWO+THREE*] FOUR _', 'TWO and THREE share one slot');
    assert.equal(await m.run('return document.querySelector("#still-chrome .slot-row").style.getPropertyValue("--slot-cells");'), '4');
    assert.equal(await m.run('return document.querySelector("#still-chrome .slot.empty .slot-empty-label").textContent;'), 'Slot 5', 'the empty place is still the fifth slot');
    await shot('double-slot');

    // Ctrl+wheel steps over the double slot as one place. A mouse wheel turns in
    // lines (deltaMode 1); the same in pixels is a touchpad stroke, which means
    // something else (StillChrome's controlPad, check-pad-glide.js).
    const spin = async (direction) => {
      await m.run(`document.querySelector("#still-chrome").dispatchEvent(new WheelEvent("wheel", { deltaY: arguments[0] * 3, deltaMode: 1, ctrlKey: true, bubbles: true, cancelable: true }));`, [direction]);
      await wait(450);
      return m.run('return gBrowser.selectedTab.label;');
    };
    await m.run(`gBrowser.selectedTab = ${tab('ONE')};`);
    await wait(400);
    assert.equal(await spin(1), 'THREE', 'into the double slot, the part last used');
    assert.equal(await spin(1), 'FOUR', 'one more notch leaves it');
    assert.equal(await spin(-1), 'THREE');
    assert.equal(await spin(-1), 'ONE');
    await m.run(`gBrowser.selectedTab = ${tab('THREE')};`);
    await wait(400);

    // Sliding from ONE into the split: the split rides the strip as one
    // page, its two tiles side by side, both moving.
    await m.run(`gBrowser.selectedTab = ${tab('ONE')};`);
    await wait(600);
    await m.run(`document.querySelector("#still-chrome").dispatchEvent(new WheelEvent("wheel", { deltaY: 3, deltaMode: 1, ctrlKey: true, bubbles: true, cancelable: true }));`);
    await wait(90);
    const mid = await m.run(`const box = (l) => { const r = document.getElementById(gBrowser.tabs.find((t) => t.label === l).linkedPanel).getBoundingClientRect(); return [Math.round(r.left), Math.round(r.width)]; };
      return { ONE: box("ONE"), TWO: box("TWO"), THREE: box("THREE"), grid: gBrowser.tabpanels.hasAttribute("still-strip-tiles") };`);
    await shot('double-slot-slide');
    assert.ok(mid.grid, 'the split keeps its tiles while it slides');
    assert.ok(mid.ONE[0] < 0 && mid.ONE[0] > -1400, `ONE is sliding out (${mid.ONE})`);
    assert.ok(mid.TWO[1] < 760 && mid.TWO[0] > 0 && mid.TWO[0] < 1400, `TWO slides in as a half (${mid.TWO})`);
    assert.ok(Math.abs(mid.THREE[0] - mid.TWO[0] - mid.TWO[1]) < 3, `THREE rides beside TWO (${mid.TWO} ${mid.THREE})`);
    await wait(800);
    const rest = await m.run(`return { strip: gBrowser.tabpanels.hasAttribute("still-strip-tiles"), two: Math.round(document.getElementById(${tab('TWO')}.linkedPanel).getBoundingClientRect().left) };`);
    assert.deepEqual(rest, { strip: false, two: 0 }, 'the split rests in place');
    // And out again, toward FOUR: the split leaves whole, still tiled.
    await m.run(`document.querySelector("#still-chrome").dispatchEvent(new WheelEvent("wheel", { deltaY: 3, deltaMode: 1, ctrlKey: true, bubbles: true, cancelable: true }));`);
    await wait(90);
    const out2 = await m.run(`const box = (l) => { const r = document.getElementById(gBrowser.tabs.find((t) => t.label === l).linkedPanel).getBoundingClientRect(); return [Math.round(r.left), Math.round(r.width)]; };
      return { TWO: box("TWO"), THREE: box("THREE"), FOUR: box("FOUR") };`);
    assert.ok(out2.TWO[1] < 760 && out2.TWO[0] < 0, `TWO slides out as a half (${out2.TWO})`);
    assert.ok(Math.abs(out2.THREE[0] - out2.TWO[0] - out2.TWO[1]) < 3, `THREE leaves beside TWO (${out2.THREE})`);
    assert.ok(out2.FOUR[0] > 0 && out2.FOUR[1] > 1300, `FOUR slides in whole (${out2.FOUR})`);
    await wait(800);
    await m.run(`gBrowser.selectedTab = ${tab('THREE')};`);
    await wait(400);

    // Ctrl+wheel inside a frame of a tiled page switches slots too.
    await m.run(`const b = ${tab('THREE')}.linkedBrowser;
      b.fixupAndLoadURIString('data:text/html,<title>THREE</title><body style="margin:0;background:%23422"><iframe src="data:text/html,<body style=background:%23633>frame</body>" style="border:0;width:100%;height:100vh"></iframe>', { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });`);
    await wait(1500);
    await m.run(`const r = document.getElementById(${tab('THREE')}.linkedPanel).getBoundingClientRect();
      window.windowUtils.sendWheelEvent(r.left + r.width / 2, r.top + r.height / 2, 0, 3, 0, WheelEvent.DOM_DELTA_LINE, Event.CONTROL_MASK, 0, 0, 0);`);
    await wait(700);
    assert.equal(await m.run('return gBrowser.selectedTab.label;'), 'FOUR', 'a wheel over the frame on the right half moved on');
    await m.run(`gBrowser.selectedTab = ${tab('THREE')};`);
    await wait(500);

    // A click on a part shows that page.
    await m.run('document.querySelector("#still-chrome .slot-part").click();');
    await wait(300);
    assert.equal(await m.run('return gBrowser.selectedTab.label;'), 'TWO');
    assert.equal(await row(), 'ONE [TWO*+THREE] FOUR _');

    // Ctrl+Shift+Right on a part moves the whole double slot.
    await m.run(`const part = document.querySelector("#still-chrome .slot-part"); part.focus();
      part.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", ctrlKey: true, shiftKey: true, bubbles: true }));`);
    await wait(700);
    assert.equal(await row(), 'ONE FOUR [TWO*+THREE] _', 'the double slot moved as one');
    assert.deepEqual(await m.run('return gBrowser.tabs.map((t) => t.label + (t.splitview ? "*" : ""));'), ['ONE', 'FOUR', 'TWO*', 'THREE*'], 'the split stayed whole');

    // Dragged to the front, as one piece.
    await m.run(`const pill = document.querySelector("#still-chrome .slot.group"); const r = pill.getBoundingClientRect();
      const first = document.querySelector("#still-chrome .slot-row > .slot").getBoundingClientRect();
      const x = r.left + 30, y = r.top + 20;
      pill.dispatchEvent(new PointerEvent("pointerdown", { button: 0, clientX: x, clientY: y, bubbles: true }));
      const dt = new DataTransfer();
      pill.dispatchEvent(new DragEvent("dragstart", { dataTransfer: dt, clientX: x, clientY: y, bubbles: true, cancelable: true }));
      for (let i = 1; i <= 6; i++) window.dispatchEvent(new DragEvent("dragover", { dataTransfer: dt, clientX: x - (r.left - first.left) * i / 6, clientY: y + (i === 6 ? 200 : 4), bubbles: true, cancelable: true }));
      window.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, clientX: first.left + 30, clientY: y, bubbles: true, cancelable: true }));
      document.dispatchEvent(new DragEvent("dragend", { dataTransfer: dt, clientX: first.left + 30, clientY: y, bubbles: true }));`);
    await wait(900);
    assert.equal(await row(), '[TWO*+THREE] ONE FOUR _', 'dragged to the front, never torn off');
    assert.equal(await m.run('return [...Services.wm.getEnumerator("navigator:browser")].length;'), 1);

    // Double click splits it apart: each page back in a slot of its own.
    await m.run('document.querySelector("#still-reveal").dispatchEvent(new MouseEvent("mouseenter", { clientX: 300 })); StillChrome.state.hideTimer && clearTimeout(StillChrome.state.hideTimer);');
    await wait(500);
    await m.run('document.querySelector("#still-chrome .slot.group").dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));');
    await wait(120);
    const moving = await m.run('return [...document.querySelectorAll("#still-chrome .slot-row > .slot")].some((p) => p.style.translate || p.stillSurface?.getAnimations().length);');
    assert.ok(moving, 'the slots grow out of the double slot');
    await wait(900);
    assert.equal(await row(), 'TWO THREE ONE FOUR _', 'split apart, every page in its own slot');
    assert.equal(await m.run('return gBrowser.tabs.some((t) => t.splitview);'), false);
    assert.deepEqual(await m.run('return [...document.querySelectorAll("#still-chrome .slot")].map((p) => p.style.translate).filter(Boolean);'), [], 'no slot is left moved');
    await shot('double-slot-apart');
  } finally {
    await session.stop();
  }
}

main().then(() => console.log('Double slot check passed.'), (error) => { console.error(error); process.exitCode = 1; });

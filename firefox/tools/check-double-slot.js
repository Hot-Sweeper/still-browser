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

    // Ctrl+wheel steps over the double slot as one place.
    const spin = async (direction) => {
      await m.run(`document.querySelector("#still-chrome").dispatchEvent(new WheelEvent("wheel", { deltaY: arguments[0] * 100, deltaMode: 0, ctrlKey: true, bubbles: true, cancelable: true }));`, [direction]);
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

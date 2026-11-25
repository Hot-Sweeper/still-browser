// A slot drag that ends without the usual events (Wayland can drop them)
// must still leave the row at rest: no slot hovering, none shifted.
const assert = require('node:assert/strict');
const { launch } = require('./session');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const page = (color, label) => `data:text/html,<title>${label}</title><body style="margin:0;background:${color}">${label}</body>`;

async function main() {
  const session = await launch({ headless: true, args: ['--width', '1400', '--height', '900'] });
  const m = session.marionette;
  try {
    await m.chrome();
    await wait(1500);
    await m.run(`const u = arguments[0]; gBrowser.selectedBrowser.fixupAndLoadURIString(u[0], { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
      for (const x of u.slice(1)) gBrowser.addTrustedTab(x); gBrowser.selectedTab = gBrowser.tabs[0];`,
    [[page('%23224', 'ONE'), page('%23242', 'TWO'), page('%23422', 'THREE'), page('%23442', 'FOUR')]]);
    await wait(1500);
    await m.run('document.querySelector("#still-reveal").dispatchEvent(new MouseEvent("mouseenter", { clientX: 300 }));');
    await wait(800);
    // Pick up THREE and pull it down far enough to tear; then nothing more.
    const torn = await m.run(`const pill = document.querySelectorAll("#still-chrome .slot")[2]; const r = pill.getBoundingClientRect();
      const x = r.left + 40, y = r.top + 20;
      pill.dispatchEvent(new PointerEvent("pointerdown", { button: 0, clientX: x, clientY: y, bubbles: true }));
      const dt = new DataTransfer();
      pill.dispatchEvent(new DragEvent("dragstart", { dataTransfer: dt, clientX: x, clientY: y, bubbles: true, cancelable: true }));
      for (const Y of [y + 40, y + 200, y + 300]) window.dispatchEvent(new DragEvent("dragover", { dataTransfer: dt, clientX: x, clientY: Y, bubbles: true, cancelable: true }));
      return pill.classList.contains("torn");`);
    assert.equal(torn, true, 'the slot tore off');
    await wait(1500);
    const after = await m.run(`return { dragging: !!StillChrome.state.draggedTab, windows: [...Services.wm.getEnumerator("navigator:browser")].length,
      moved: [...document.querySelectorAll("#still-chrome .slot")].map((p) => p.style.translate).filter(Boolean) };`);
    assert.equal(after.dragging, false, 'the drag is over');
    assert.equal(after.windows, 2, 'let go over its own page, it opened in its own window');
    assert.deepEqual(after.moved, [], 'no slot is left moved off its place');
  } finally {
    await session.stop();
  }
}

main().then(() => console.log('Drag check passed.'), (error) => { console.error(error); process.exitCode = 1; });

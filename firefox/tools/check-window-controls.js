// Window controls and the side chat, in an isolated profile:
// 1. While the side chat is open, the top edge over its column does not
//    reveal the bar; the page area still does, and the open bar stays open.
// 2. A pointer click on minimize, maximize or close within 400 ms of the bar
//    showing itself is ignored; a later one, or a keyboard press, counts.
// The window's own minimize, maximize and close are stubbed, so nothing
// really closes.
//   node firefox/tools/check-window-controls.js
const assert = require('node:assert/strict');
const { launch } = require('./session');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  const session = await launch({ headless: true, args: ['--width', '1400', '--height', '900'] });
  const m = session.marionette;
  try {
    await m.chrome();
    await m.run('window.resizeTo(1400, 900);');
    await wait(3000);
    await m.run(`window.__calls = [];
      window.minimize = () => window.__calls.push("minimize");
      window.maximize = () => window.__calls.push("maximize");
      window.restore = () => window.__calls.push("restore");
      BrowserCommands.tryToCloseWindow = () => window.__calls.push("close");`);
    const barOpen = () => m.run('return document.getElementById("still-chrome").classList.contains("open");');
    const hideBar = async () => {
      await m.run('document.getElementById("still-chrome").classList.remove("open");');
      await wait(100);
    };
    const enterTop = (x) => m.run('document.getElementById("still-reveal").dispatchEvent(new MouseEvent("mouseenter", { clientX: arguments[0], clientY: 1 }));', [x]);

    // 1. The side chat's column does not reveal the bar.
    await m.run('StillChat.open();');
    await wait(900);
    const left = await m.run('return document.getElementById("still-chat").getBoundingClientRect().left;');
    console.log('side chat column starts at', Math.round(left), 'of', await m.run('return innerWidth;'));
    assert.ok(left > 0 && left < 1400, 'the side chat is open at the right');
    await hideBar();
    await enterTop(Math.round(left + 20));
    await wait(100);
    assert.equal(await barOpen(), false, 'the top edge over the chat does not reveal the bar');
    await enterTop(1395);
    await wait(100);
    assert.equal(await barOpen(), false, 'nor at the window corner');
    await enterTop(Math.round(left / 2));
    await wait(100);
    assert.equal(await barOpen(), true, 'the page area still reveals it');
    await m.run('StillChat.close();');
    await wait(700);
    await hideBar();
    await enterTop(1395);
    await wait(100);
    assert.equal(await barOpen(), true, 'with the chat closed the corner reveals the bar again');

    // 2. Clicks right as the bar shows are ignored.
    const click = (selector, detail) => m.run('document.querySelector(arguments[0]).dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: arguments[1] }));', [selector, detail]);
    const controls = ['#still-chrome .minimize-control', '#still-chrome .maximize-control', '#still-chrome .close-control'];
    for (const selector of controls) {
      await hideBar();
      await m.run('window.__calls = [];');
      await enterTop(700);
      await click(selector, 1);
      await wait(150);
      await click(selector, 1);
      assert.deepEqual(await m.run('return window.__calls;'), [], `${selector}: pointer clicks within 400 ms are ignored`);
      await wait(400);
      await click(selector, 1);
      const later = await m.run('return window.__calls;');
      assert.equal(later.length, 1, `${selector}: a click after 400 ms counts`);
    }
    // Keyboard: Enter on a focused control (a click with detail 0) counts at once.
    await hideBar();
    await m.run('window.__calls = [];');
    await enterTop(700);
    await m.run('document.querySelector("#still-chrome .close-control").focus();');
    await click('#still-chrome .close-control', 0);
    assert.deepEqual(await m.run('return window.__calls;'), ['close'], 'keyboard activation is never held back');
    console.log('window controls ok');
  } finally {
    await session.stop();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });

// Settings > Tool button: the wheel editor. Adding, taking off, dragging to
// reorder and between wheel and shelf, keys, and picking what the button
// shows, all with real mouse events. Screenshots go to the given folder.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { launch } = require('./session');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const out = process.argv[2] || path.join(require('node:os').tmpdir(), 'still-wheel');

async function main() {
  fs.mkdirSync(out, { recursive: true });
  const session = await launch({ headless: true, args: ['--width', '1280', '--height', '900'] });
  const m = session.marionette;
  const shot = async (name) => {
    const file = path.join(out, `wheel-${name}.png`);
    fs.writeFileSync(file, Buffer.from(await m.screenshot(), 'base64'));
    const box = await m.run(`const r = document.getElementById("still-pages").contentDocument.querySelector(".wheel-editor").closest(".st-settings-group").getBoundingClientRect();
      return { x: r.left, y: r.top, w: r.width, h: r.height, dpr: devicePixelRatio };`);
    const s = box.dpr, pad = 14;
    execFileSync('magick', [file, '-crop', `${Math.round((box.w + pad * 2) * s)}x${Math.round((box.h + pad * 2) * s)}+${Math.round((box.x - pad) * s)}+${Math.round((box.y - pad) * s)}`, '+repage', file]);
    console.log('shot', file);
  };
  const read = () => m.run(`const modes = (sel) => [...document.getElementById("still-pages").contentDocument.querySelectorAll(sel)].map((t) => t.dataset.mode);
    return { wheel: modes(".wheel-track:not(.shelf) .wheel-tile"), shelf: modes(".wheel-track.shelf .wheel-tile"),
      pref: Services.prefs.getStringPref("still.utility.modes", ""), current: StillChrome.state.utilityMode,
      caption: document.getElementById("still-pages").contentDocument.querySelector(".wheel-caption").textContent,
      moving: [...document.getElementById("still-pages").contentDocument.querySelectorAll(".wheel-tile")].filter((t) => t.style.translate || t.style.rotate).length };`);
  // Real mouse input through WebDriver actions (pointer events, clicks).
  const mouse = (steps) => m.send('WebDriver:PerformActions', { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' },
    actions: steps.map(([type, x, y]) => type === 'mousemove' ? { type: 'pointerMove', x: Math.round(x), y: Math.round(y), origin: 'viewport', duration: 16 }
      : { type: type === 'mousedown' ? 'pointerDown' : 'pointerUp', button: 0 }) }] });
  const center = (mode, part = '') => m.run(`const t = document.getElementById("still-pages").contentDocument.querySelector('.wheel-tile[data-mode="' + arguments[0] + '"]' + arguments[1]);
    const r = t.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2];`, [mode, part]);
  const click = async (mode, part = '') => { const [x, y] = await center(mode, part); await mouse([['mousemove', x, y], ['mousedown', x, y], ['mouseup', x, y]]); await wait(500); };
  const drag = async (mode, to, { hold = 0, finish = true } = {}) => {
    const [x, y] = await center(mode, ' .wheel-disc');
    const steps = [['mousemove', x, y], ['mousedown', x, y]];
    for (let i = 1; i <= 16; i++) steps.push(['mousemove', x + (to[0] - x) * i / 16, y + (to[1] - y) * i / 16]);
    await mouse(steps);
    await wait(hold || 450);
    if (finish) { await mouse([['mouseup', to[0], to[1]]]); await wait(700); }
  };
  try {
    await m.chrome();
    await wait(2500);
    await m.run('StillChrome.showSettings();');
    await wait(700);
    await m.run('document.getElementById("still-pages").contentDocument.querySelector(".wheel-editor").scrollIntoView({ block: "center" });');
    await wait(400);

    let s = await read();
    assert.deepEqual(s.wheel, ['downloads', 'agents', 'history', 'bookmarks', 'settings']);
    assert.deepEqual(s.shelf, ['chat', 'permissions', 'browser', 'theme', 'original', 'tabdock']);
    for (const look of ['oled', 'dark', 'light']) {
      await m.run('StillChrome.applyTheme(arguments[0]);', [look]);
      await wait(400);
      await shot(`rest-${look}`);
    }
    await m.run('StillChrome.applyTheme("oled");');

    // A shelf mode joins the end of the wheel.
    await click('chat');
    s = await read();
    assert.equal(s.pref, 'downloads,agents,history,bookmarks,settings,chat');
    assert.match(s.caption, /Side chat is on the button, 6 of 6/);

    // Dragged to the front: it lands first, and the rest made room.
    const front = await center('downloads', ' .wheel-disc');
    await drag('chat', [front[0] - 20, front[1]], { finish: false });
    await shot('dragging');
    s = await read();
    assert.equal(s.wheel[0], 'chat', 'the others made room while it was held');
    assert.equal(s.pref, 'downloads,agents,history,bookmarks,settings,chat', 'nothing saved until it is let go');
    await mouse([['mouseup', front[0] - 20, front[1]]]);
    await wait(700);
    s = await read();
    assert.equal(s.pref, 'chat,downloads,agents,history,bookmarks,settings');
    assert.equal(s.moving, 0, 'every tile came to rest');
    assert.notEqual(s.current, 'chat', 'a drag does not count as a click');

    // Down onto the shelf: off the wheel.
    const shelfSpot = await m.run('const r = document.getElementById("still-pages").contentDocument.querySelector(".wheel-track.shelf").getBoundingClientRect(); return [r.left + 40, r.top + 30];');
    await drag('history', shelfSpot);
    s = await read();
    assert.equal(s.pref, 'chat,downloads,agents,bookmarks,settings');
    assert.ok(s.shelf.includes('history'));

    // Settings cannot leave the wheel.
    await drag('settings', shelfSpot);
    s = await read();
    assert.ok(s.wheel.includes('settings'));

    // Escape puts a held tile back.
    const first = await center('chat', ' .wheel-disc');
    await m.run('document.getElementById("still-pages").contentDocument.querySelector(\'.wheel-tile[data-mode="bookmarks"]\').focus();');
    await drag('bookmarks', [first[0] - 20, first[1]], { finish: false });
    await m.run('document.getElementById("still-pages").contentDocument.querySelector(\'.wheel-tile[data-mode="bookmarks"]\').dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));');
    await mouse([['mouseup', first[0] - 20, first[1]]]);
    await wait(700);
    s = await read();
    assert.equal(s.pref, 'chat,downloads,agents,bookmarks,settings');
    assert.equal(s.moving, 0);

    // The minus takes one off; hovering shows what a mode does.
    const [ax, ay] = await center('agents');
    await mouse([['mousemove', ax, ay]]);
    await wait(250);
    s = await read();
    assert.equal(s.caption, 'Agent tabs: Tabs agents work in, live');
    await shot('hover');
    await click('agents', ' .wheel-badge');
    s = await read();
    assert.equal(s.pref, 'chat,downloads,bookmarks,settings');

    // Keys: Alt+Left moves, Delete takes off, focus stays on the wheel.
    await m.run(`const t = document.getElementById("still-pages").contentDocument.querySelector('.wheel-tile[data-mode="bookmarks"]'); t.focus();
      t.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", altKey: true, bubbles: true, cancelable: true }));`);
    await wait(500);
    s = await read();
    assert.equal(s.pref, 'chat,bookmarks,downloads,settings');
    await m.run(`document.getElementById("still-pages").contentDocument.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true, cancelable: true }));`);
    await wait(500);
    s = await read();
    assert.equal(s.pref, 'chat,downloads,settings');
    assert.equal(await m.run('return document.getElementById("still-pages").contentDocument.activeElement.dataset.mode;'), 'downloads');

    // A click on a wheel mode puts it on the button now.
    await click('downloads');
    s = await read();
    assert.equal(s.current, 'downloads');
    assert.equal(await m.run('return document.querySelector(".utility-icon-stage").dataset.mode;'), 'downloads');
    // Scrolling the real button follows the new order.
    await m.run('StillChrome.state.utilityMode = "chat";');
    await m.run('document.querySelector(".utility-button").dispatchEvent(new WheelEvent("wheel", { deltaY: 100, bubbles: true, cancelable: true }));');
    assert.equal(await m.run('return StillChrome.state.utilityMode;'), 'downloads');

    console.log('PASS wheel editor');
  } finally {
    await session.stop();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });

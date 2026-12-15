// The slot's address list with lots of matching history, in an isolated
// profile: more than five suggestions, the first five and the search row
// where they always were and the box as tall as before; the rest scrolls up
// inside it with the wheel and keys.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { launch } = require('./session');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const out = process.argv[2] || path.join(__dirname, '..', '.local', 'checks');

async function main() {
  fs.mkdirSync(out, { recursive: true });
  const session = await launch({ headless: true, args: ['--width', '1300', '--height', '900'] });
  const m = session.marionette;
  const shot = async (name) => fs.writeFileSync(path.join(out, `${name}.png`), Buffer.from(await m.screenshot(), 'base64'));
  const look = () => m.run(`const list = document.querySelector('#still-address-list'); const lr = list.getBoundingClientRect();
    const rows = [...list.querySelectorAll('.address-row')]; const sel = list.querySelector('.address-row.selected')?.getBoundingClientRect();
    return { rows: rows.length, kinds: rows.map((row) => row.classList.contains('page') ? 'page' : 'other'), more: !!list.querySelector('.address-more'),
      scrollTop: list.scrollTop, scrollHeight: list.scrollHeight, clientHeight: list.clientHeight, bottom: list.closest('.address-sheet').getBoundingClientRect().bottom,
      windowHeight: innerHeight, selected: rows.findIndex((row) => row.classList.contains('selected')),
      selectedVisible: sel ? sel.top >= lr.top - 1 && sel.bottom <= lr.bottom + 1 : null };`);
  const key = (name) => m.run(`document.querySelector('.slot-inline input').dispatchEvent(new KeyboardEvent('keydown', { key: arguments[0], bubbles: true }));`, [name]);
  try {
    await m.chrome();
    await wait(1500);
    await m.runAsync(`const done = arguments[arguments.length - 1];
      const pages = [];
      for (let i = 1; i <= 30; i++) pages.push({ url: 'https://docs' + i + '.example.test/guide', title: 'Example docs ' + i, visits: [{ date: new Date() }] });
      PlacesUtils.history.insertMany(pages).then(() => done(true), (error) => done(String(error)));`);
    await m.run(`StillChrome.beginEdit(gBrowser.selectedTab);
      const input = document.querySelector('.slot-inline input'); input.value = 'example'; input.dispatchEvent(new Event('input'));`);
    await wait(900);
    let now = await look();
    assert.ok(now.rows > 20, `many suggestions (${now.rows})`);
    assert.deepEqual(now.kinds.slice(0, 6), ['page', 'page', 'page', 'page', 'page', 'other'], 'five hits, then the search row');
    assert.equal(now.more, true, 'the rest under "More from history"');
    assert.ok(now.scrollHeight > now.clientHeight + 100, 'the list scrolls');
    assert.ok(now.bottom <= now.windowHeight, 'the list stays inside the window');
    assert.ok(now.clientHeight > 220 && now.clientHeight < 270, `the box is as tall as five hits and the search row (${now.clientHeight})`);
    // One card with the slot: it starts at the slot's top edge, the field
    // stays on top and takes clicks, and the slot's own fill steps aside.
    const card = await m.run(`const pill = document.querySelector('#still-chrome .slot.editing'); const sheet = document.querySelector('.address-sheet');
      const p = pill.getBoundingClientRect(); const c = sheet.getBoundingClientRect(); const input = pill.querySelector('.slot-inline input'); const i = input.getBoundingClientRect();
      return { dTop: c.top - p.top, inside: c.left <= p.left && c.right >= p.right, onTop: document.elementFromPoint(i.left + 10, i.top + i.height / 2) === input,
        surface: getComputedStyle(pill.querySelector('.slot-surface')).visibility, radius: parseFloat(getComputedStyle(sheet).borderTopLeftRadius), half: p.height / 2 };`);
    assert.ok(Math.abs(card.dTop + 1) < 1.5, `the card starts at the slot's edge (${card.dTop})`);
    assert.ok(card.inside, 'the card holds the whole slot');
    assert.ok(card.onTop, 'the field stays on top of the card');
    assert.equal(card.surface, 'hidden', "the slot's own fill steps aside");
    assert.ok(Math.abs(card.radius - card.half - 1) < 1.5, `round like the slot (${card.radius} vs ${card.half})`);
    await shot('address-list');

    const wheeled = await m.runAsync(`const done = arguments[arguments.length - 1]; const list = document.querySelector('#still-address-list');
      const r = list.getBoundingClientRect(); const before = list.scrollTop;
      window.windowUtils.sendWheelEvent(r.left + 60, r.top + 80, 0, 160, 0, WheelEvent.DOM_DELTA_PIXEL, 0, 0, 0, 0);
      setTimeout(() => done({ before, after: list.scrollTop }), 600);`);
    assert.ok(wheeled.after > wheeled.before, `the wheel scrolls the list (${wheeled.before} -> ${wheeled.after})`);

    for (let i = 0; i < 20; i++) await key('ArrowDown');
    await wait(200);
    now = await look();
    assert.ok(now.selected >= 15 && now.selectedVisible, `arrow keys reach the lower rows and keep them in view (${now.selected})`);
    await key('PageUp'); await key('PageUp'); await key('PageUp');
    await wait(200);
    now = await look();
    assert.equal(now.selected, 0);
    assert.equal(now.scrollTop, 0, 'back at the top');
    await key('PageDown');
    await wait(200);
    assert.equal((await look()).selected, 7, 'Page Down jumps a page');
    await shot('address-list-scrolled');

    // A short query: the search row alone, as narrow slots see it most.
    await m.run(`const input = document.querySelector('.slot-inline input'); input.value = 'satisfying renders'; input.dispatchEvent(new Event('input'));`);
    await wait(700);
    await shot('address-list-short');
    for (const theme of ['light', 'dark', 'oled']) {
      await m.run(`StillChrome.applyTheme(arguments[0]);`, [theme]);
      await wait(400);
      await shot(`address-list-short-${theme}`);
    }
  } finally {
    await session.stop();
  }
}

main().then(() => console.log('Address list check passed.'), (error) => { console.error(error); process.exitCode = 1; });

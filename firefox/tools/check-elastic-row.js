// The elastic row, in an isolated profile: pages sit side by side and only
// one open place follows them. A new page takes the open place's spot and
// the next open place grows in after it; a closed page narrows away where
// it was and the rest close up; with five pages there is no open place.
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
  const row = () => m.run(`return [...document.querySelectorAll("#still-chrome .slot-row > .slot")].map((p) => p.classList.contains("empty")
    ? "_" : p.querySelector(".slot-title").textContent).join(" ");`);
  const widths = () => m.run(`return [...document.querySelectorAll("#still-chrome .slot-row > .slot")].map((p) => Math.round(p.getBoundingClientRect().width));`);
  const reveal = () => m.run('document.querySelector("#still-reveal").dispatchEvent(new MouseEvent("mouseenter", { clientX: 300 }));');
  const add = (color, label) => m.run('gBrowser.addTrustedTab(arguments[0]);', [page(color, label)]);
  const close = (label) => m.run(`gBrowser.removeTab(gBrowser.tabs.find((t) => t.label === "${label}"), { animate: false, closeWindowWithLastTab: false });`);
  const ghosts = () => m.run('return [...document.querySelectorAll("#still-chrome > .slot.leaving")].map((g) => Math.round(g.getBoundingClientRect().width));');
  try {
    await m.chrome();
    await wait(1500);
    await m.run(`gBrowser.selectedBrowser.fixupAndLoadURIString(arguments[0], { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });`, [page('%23224', 'ONE')]);
    await wait(1200);
    await reveal();
    await wait(700);
    assert.equal(await row(), 'ONE _', 'one page, then one open place');
    assert.equal(await m.run('return document.querySelector("#still-chrome .slot.empty .slot-empty-label").textContent;'), 'Slot 2');
    const two = await widths();
    assert.ok(Math.abs(two[0] - two[1]) <= 1, `the two places share the row (${two})`);

    // A new page takes the open place's spot; the next one grows in.
    await add('%23242', 'TWO');
    await wait(60);
    await reveal();
    const growing = await widths();
    await shot('elastic-grow');
    await wait(800);
    assert.equal(await row(), 'ONE TWO _');
    const three = await widths();
    assert.ok(growing[2] < three[2] - 20, `the open place grows in (${growing} then ${three})`);
    assert.ok(Math.max(...three) - Math.min(...three) <= 1, `three equal places (${three})`);
    assert.equal(await m.run('return document.querySelectorAll("#still-chrome .slot.elastic").length;'), 0, 'nothing is left mid-way');

    // A closed page narrows away where it was; the rest close up.
    await close('TWO');
    await wait(50);
    const leaving = await ghosts();
    await shot('elastic-close');
    assert.equal(leaving.length, 1, 'the closed page narrows away over the bar');
    assert.ok(leaving[0] < three[1], `it is narrowing (${leaving[0]} < ${three[1]})`);
    await wait(800);
    assert.equal((await ghosts()).length, 0, 'and is gone once narrowed');
    assert.equal(await row(), 'ONE _');

    // Five pages: no open place. Closing one brings it back.
    for (const [color, label] of [['%23422', 'THREE'], ['%23442', 'FOUR'], ['%23244', 'FIVE'], ['%23424', 'SIX']]) {
      await add(color, label);
      await wait(250);
    }
    await reveal();
    await wait(800);
    assert.equal(await row(), 'ONE THREE FOUR FIVE SIX', 'five pages and no open place');
    await shot('elastic-full');
    await close('FOUR');
    await wait(800);
    assert.equal(await row(), 'ONE THREE FIVE SIX _');
    assert.equal(await m.run('return document.querySelector("#still-chrome .slot.empty .slot-empty-label").textContent;'), 'Slot 5');
    const back = await widths();
    assert.ok(Math.max(...back) - Math.min(...back) <= 1, `five equal places again (${back})`);
    console.log('elastic row: ok');
  } finally {
    await session.stop();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });

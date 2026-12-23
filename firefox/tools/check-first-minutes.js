// What someone new meets: a profile without Firefox's own bookmarks, the gear until Settings was
// opened once, no permissions for Still's own pages, one row "Connect a device", Base with tabs
// from the left and a plus, and a new language that offers the restart it needs. And what someone
// who knows Still keeps: the star, and Still's own row of slots.
//   node firefox/tools/check-first-minutes.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { launch } = require('./session');

const out = path.join(__dirname, '..', '.local', 'checks');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const PAGES = 'const d = document.getElementById("still-pages").contentDocument;';

(async () => {
  const server = http.createServer((request, response) => response.writeHead(200, { 'Content-Type': 'text/html' }).end('<title>Seite</title>Seite'));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const site = `http://127.0.0.1:${server.address().port}/`;
  let session;
  try {
    // ---- a new profile
    session = await launch({ extension: true });
    let m = session.marionette;
    await m.chrome();
    await wait(2500);
    const tool = () => m.run('return document.querySelector(".utility-icon-stage").dataset.mode;');
    const settings = async () => {
      await m.run('StillChrome.showSettings();');
      for (let i = 0; i < 40 && !await m.run(`${PAGES} return Boolean(d.querySelector("[data-row=packs]"));`); i++) await wait(250);
      await wait(400);
    };
    const rows = () => m.run(`${PAGES} return [...d.querySelectorAll(".st-settings-row strong, .st-settings-row .st-settings-title")].map((node) => node.textContent);`);
    const close = async () => { await m.run(`${PAGES} d.querySelector(".st-settings-close").click();`); await wait(500); };
    const go = async (url) => { await m.run('gBrowser.selectedBrowser.fixupAndLoadURIString(arguments[0], { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });', [url]); await wait(1200); };

    assert.equal(await m.runAsync(`const done = arguments[arguments.length - 1]; const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs");
      const count = (node) => (node.uri ? 1 : 0) + (node.children || []).reduce((sum, one) => sum + count(one), 0); PlacesUtils.promiseBookmarksTree("").then((tree) => done(count(tree)));`), 0, 'a new profile has no bookmarks');
    assert.equal(await tool(), 'settings', 'the button is the gear');
    await go(await m.run('return WebExtensionPolicy.getByID("still-prototype@tim.local").getURL("newtab.html");'));
    await settings();
    const seen = await m.run(`${PAGES} return d.body.textContent;`);
    assert.ok(!/Permissions for/.test(seen), 'no permissions for the start page');
    assert.ok(/Share bookmarks and passwords/.test(seen), 'the older way to connect says what it shares');
    assert.equal((await rows()).filter((line) => line === 'Connect a device').length <= 1, true, 'one row Connect a device');
    assert.equal(await tool(), 'settings', 'the gear stays while Settings is open');
    await close();
    assert.equal(await tool(), 'bookmarks', 'then it is the star');
    await go(site);
    await settings();
    assert.ok((await m.run(`${PAGES} return d.body.textContent;`)).includes(`Permissions for ${new URL(site).host}`), 'permissions for a web page');

    // ---- Base
    const row = () => m.run(`const row = document.querySelector("#still-chrome .slot-row").getBoundingClientRect();
      return [...document.querySelectorAll("#still-chrome .slot-row > .slot")].map((node) => { const box = node.getBoundingClientRect(), label = node.querySelector(".slot-empty-label");
        return { left: Math.round(box.left - row.left), width: Math.round(box.width), empty: node.matches(".empty"), name: node.getAttribute("aria-label"), label: label && getComputedStyle(label).display !== "none" ? label.textContent : "" }; });`);
    const own = await row();
    assert.equal(own[1].label, 'Slot 2', "Still's own open place");
    assert.ok(Math.abs(own[0].width - own[1].width) <= 1, "Still's own slots share the row");
    const base = async () => {
      await m.run(`${PAGES} d.querySelector("[data-row=packs]").click();`);
      await wait(700);
      await m.run(`${PAGES} d.querySelector('[data-id="app.still.base"] .st-pack-head').click();`);
      await wait(900);
      await close();
      await close();
    };
    await base();
    let tabs = await row();
    assert.deepEqual(tabs.map((one) => [one.empty, one.label]), [[false, ''], [true, '']], 'Base: a tab and a plus');
    assert.deepEqual([tabs[0].left, tabs[0].width], [0, 240], 'a tab of the usual width, from the left');
    assert.ok(tabs[1].left < 256 && tabs[1].width <= 48, 'the plus right after it');
    assert.equal(tabs[1].name, 'New tab');
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, 'first-minutes-base.png'), Buffer.from(await m.screenshot(), 'base64'));
    await m.run('document.querySelector("#still-chrome .slot.empty").click();');
    await wait(900);
    tabs = await row();
    assert.deepEqual(tabs.map((one) => one.empty), [false, false, true], 'the plus opens a tab');
    // Its page has a search field of its own, and that is where the typing goes.
    assert.equal(await m.run('return document.activeElement === gBrowser.selectedBrowser;'), true, 'the new page has the keyboard');
    await m.content();
    const handles = await m.send('WebDriver:GetWindowHandles');
    await m.send('WebDriver:SwitchToWindow', { handle: (handles.value || handles).at(-1), focus: false });
    const field = await m.run('const a = document.activeElement; return [a.localName, a.type, document.hasFocus(), location.pathname];');
    await m.chrome();
    assert.ok(/^(input|textarea)$/.test(field[0]) && field[2], `its search field waits for words (${field})`);
    for (let i = 0; i < 3; i++) await m.run('StillChrome.openNewSlot({ url: "about:blank" });');
    await wait(900);
    tabs = await row();
    assert.equal(tabs.length, 5);
    assert.ok(tabs.every((one) => !one.empty && one.width === tabs[0].width && one.width <= 240), 'five tabs, no plus');

    // ---- a new language
    await settings();
    await m.run(`${PAGES} for (const fold of d.querySelectorAll(".st-more[aria-expanded=false]")) fold.click(); [...d.querySelectorAll('[data-row="language"] button')].find((one) => one.textContent.trim() === "Deutsch").click();`);
    await wait(400);
    assert.deepEqual(await m.run('return [Services.prefs.getStringPref("still.language"), document.querySelector("#still-toast").textContent];'),
      ['de', 'Starte Still neu, um die Sprache zu ändernJetzt neu starten']);
    await session.stop();

    // ---- someone who knows Still
    session = await launch({ prefs: { 'still.security.strictChosen': true } });
    m = session.marionette;
    await m.chrome();
    await wait(2000);
    assert.equal(await m.run('return document.querySelector(".utility-icon-stage").dataset.mode;'), 'bookmarks', 'a profile from before keeps its star');
    console.log('First minutes: no foreign bookmarks, the gear once, Base with tabs and a plus');
  } finally { await session?.stop(); server.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });

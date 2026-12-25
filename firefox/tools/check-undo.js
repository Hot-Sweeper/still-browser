// Nothing is lost by a slip, and nothing is open twice, in a disposable headless profile:
// the toast waits while the pointer or the keyboard is on it and Ctrl+Z is its Undo, a failure
// looks and is said like one, a slot a person closes comes back with its place and its way back,
// a page that is open comes forward instead of loading again, a slot's menu copies the address,
// and a page goes out of the history (and back) for this computer and its other devices.
//   node firefox/tools/check-undo.js
const assert = require('node:assert/strict');
const http = require('node:http');
const { launch } = require('./session');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end(`<title>Page ${req.url}</title><body style="height:3000px"><input id="field"><p>${req.url}</p>${req.url.startsWith('/shuts') ? '<script>setTimeout(() => window.close(), 400)</script>' : ''}`);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const at = (path) => `http://127.0.0.1:${server.address().port}${path}`;
  const session = await launch({ headless: true, extension: true, prefs: { 'still.theme': 'oled', 'dom.allow_scripts_to_close_windows': true } });
  const m = session.marionette;
  const actions = (id, type, list, more = {}) => m.send('WebDriver:PerformActions', { actions: [{ type, id, ...more, actions: list }] });
  const key = (value, ctrl = true) => actions('keys', 'key', [
    ...(ctrl ? [{ type: 'keyDown', value: '' }] : []), { type: 'keyDown', value }, { type: 'keyUp', value }, ...(ctrl ? [{ type: 'keyUp', value: '' }] : [])]);
  const point = (x, y) => actions('mouse', 'pointer', [{ type: 'pointerMove', x: Math.round(x), y: Math.round(y), origin: 'viewport' }], { parameters: { pointerType: 'mouse' } });
  const until = async (what, code, args = []) => {
    for (let i = 0; i < 80; i++) { if (await m.run(`return ${code}`, args)) return; await wait(75); }
    throw new Error(`${what}: ${JSON.stringify(await slots())} / ${JSON.stringify(await toast())}`);
  };
  const slots = () => m.run('return gBrowser.tabs.filter((tab) => !tab.hidden && !tab.closing).map((tab) => tab.linkedBrowser.currentURI.spec.replace(/^http:..[^/]+/, ""));');
  const toast = () => m.run('const t = document.getElementById("still-toast"), b = t.querySelector("button"); return { shown: t.classList.contains("show"), failed: t.classList.contains("failed"), text: t.querySelector("span:not(.toast-bookmark)").textContent, action: b.hidden ? "" : b.textContent };');
  const quiet = async () => { await point(300, 300); await m.run('StillChrome.showToast(" ");'); await wait(100); };
  const open = async (path) => {
    await m.run('gBrowser.selectedTab = gBrowser.addTrustedTab(arguments[0]);', [at(path)]);
    await until(`${path} opens`, 'gBrowser.selectedBrowser.currentURI.spec === arguments[0] && !gBrowser.selectedTab.hasAttribute("busy")', [at(path)]);
  };
  try {
    await m.chrome();
    await wait(2500);

    // ------------------------------------------------------------ the toast
    await m.run('window.undone = 0; StillChrome.showToast("Something went", { label: "Undo", run: () => window.undone++ });');
    await wait(400);
    const box = await m.run('const b = document.getElementById("still-toast").getBoundingClientRect(); return [b.x + 24, b.y + b.height / 2];');
    await point(...box);
    await point(box[0] + 2, box[1]);
    await wait(6600);
    assert.equal((await toast()).shown, true, 'the toast waits while the pointer is on it');
    await point(300, 300);
    await wait(1200);
    assert.equal((await toast()).shown, true, 'it stays a moment after the pointer left');
    await wait(2000);
    assert.equal((await toast()).shown, false, 'and then goes');
    await m.run('StillChrome.showToast("Something went", { label: "Undo", run: () => window.undone++ }); document.querySelector("#still-toast button").focus();');
    await wait(6600);
    assert.equal((await toast()).shown, true, 'it waits while the keyboard is in it');
    await m.run('gBrowser.selectedBrowser.focus();');
    await key('z');
    await wait(300);
    assert.deepEqual([await m.run('return window.undone;'), (await toast()).shown], [1, false], 'Ctrl+Z is the Undo it offers');
    await key('z');
    await wait(200);
    assert.equal(await m.run('return window.undone;'), 1, 'and only while it stands there');

    await open('/one');
    const handles = (await m.send('WebDriver:GetWindowHandles')).value ?? await m.send('WebDriver:GetWindowHandles');
    await m.content();
    await m.send('WebDriver:SwitchToWindow', { handle: handles.at(-1) });
    await m.run('document.getElementById("field").focus();');
    await m.chrome();
    await key('a', false);
    await wait(200);
    await m.run('StillChrome.showToast("Something went", { label: "Undo", run: () => window.undone++ });');
    await wait(200);
    await key('z');
    await wait(300);
    assert.equal(await m.run('return window.undone;'), 1, 'somebody typing in a page takes back a letter, not the toast');
    await m.content();
    assert.equal(await m.run('const field = document.getElementById("field"), text = field.value; field.blur(); return text;'), '', 'the letter is gone');
    await m.chrome();
    console.log('Toast: waits under the pointer and the keyboard, Ctrl+Z is its Undo');

    await m.run('StillChrome.showError("Could not open Settings");');
    await wait(300);
    assert.deepEqual(await toast(), { shown: true, failed: true, text: 'Could not open Settings', action: '' });
    assert.ok(await m.run('return [...document.querySelectorAll("#still-layer [role=alert]")].some((node) => node.textContent.trim());'), 'a failure is said at once');
    await quiet();
    assert.equal((await toast()).failed, false);
    console.log('A failure looks like one and is said at once');

    // ----------------------------------------------------------- closing
    await open('/two');
    await m.run('gBrowser.selectedBrowser.fixupAndLoadURIString(arguments[0], { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });', [at('/two/next')]);
    await until('the next page', 'gBrowser.selectedBrowser.currentURI.spec === arguments[0]', [at('/two/next')]);
    await open('/three');
    const before = await slots();
    const middle = before.indexOf('/two/next');
    await wait(700);
    await m.run('gBrowser.selectedTab = gBrowser.tabs[arguments[0]];', [middle]);
    await wait(400);
    await m.run('gBrowser.selectedBrowser.focus();');
    await key('w');
    await wait(400);
    assert.deepEqual(await toast(), { shown: true, failed: false, text: 'Slot closed', action: 'Undo' }, 'Ctrl+W offers Undo');
    assert.equal((await slots()).includes('/two/next'), false);
    // Another one closes before Undo is pressed: each toast brings back its own.
    await m.run('gBrowser.removeTab(gBrowser.tabs.find((tab) => tab.linkedBrowser.currentURI.spec === arguments[0]), { animate: false });', [at('/three')]);
    await wait(200);
    await m.run('document.querySelector("#still-toast button").click();');
    await until('the last one closed comes back', 'gBrowser.selectedBrowser.currentURI.spec === arguments[0]', [at('/three')]);
    assert.equal((await slots()).includes('/two/next'), false, 'and only that one');
    await m.run('SessionStore.undoCloseTab(window, 0);');
    await until('the other too', 'gBrowser.selectedBrowser.currentURI.spec === arguments[0]', [at('/two/next')]);
    assert.deepEqual(await slots(), before, 'each in its old place');
    assert.equal(await m.run('return gBrowser.selectedBrowser.canGoBack;'), true, 'with its way back');

    await quiet();
    await m.run('const home = gBrowser.addTrustedTab(BROWSER_NEW_TAB_URL); setTimeout(() => gBrowser.removeTab(home, { animate: false }), 500);');
    await wait(900);
    assert.notEqual((await toast()).text, 'Slot closed', 'an empty start page is nothing to bring back');
    await m.run('gBrowser.selectedTab = gBrowser.addTrustedTab(arguments[0]);', [at('/shuts')]);
    await until('it closes itself', '!gBrowser.tabs.some((tab) => tab.linkedBrowser.currentURI.spec === arguments[0])', [at('/shuts')]);
    await wait(300);
    assert.notEqual((await toast()).text, 'Slot closed', 'a page that closed itself is not said');

    // The last page: the start page that took its place goes again.
    await m.run('for (const tab of [...gBrowser.tabs]) if (tab.linkedBrowser.currentURI.spec !== arguments[0]) gBrowser.removeTab(tab, { animate: false });', [at('/one')]);
    await wait(300);
    await m.run('gBrowser.removeTab(gBrowser.tabs.find((tab) => !tab.closing), { animate: false, closeWindowWithLastTab: false });');
    await wait(800);
    assert.deepEqual(await slots().then((list) => list.length), 1);
    await m.run('document.querySelector("#still-toast button").click();');
    await until('the last page comes back', 'gBrowser.selectedBrowser.currentURI.spec === arguments[0]', [at('/one')]);
    await wait(300);
    assert.deepEqual(await slots(), ['/one']);
    console.log('Closing: says so, and Undo brings the page back where it was');

    // -------------------------------------------------------- open twice
    await open('/two');
    const ask = async (text) => {
      await m.run('StillChrome.beginEdit(gBrowser.selectedTab);');
      await until('the address field', 'Boolean(document.querySelector(".slot-inline input"))');
      await m.run('const field = document.querySelector(".slot-inline input"); field.value = arguments[0]; field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));', [text]);
      await wait(700);
    };
    await ask(at('/one/#there'));
    assert.deepEqual([await m.run('return gBrowser.selectedBrowser.currentURI.spec;'), await slots()], [at('/one'), ['/one', '/two']], 'an address another slot shows goes to that slot');
    assert.deepEqual([(await toast()).text, (await toast()).action], ['This page is open already', 'Open anyway']);
    await m.run('document.querySelector("#still-toast button").click();');
    await until('opened anyway', 'gBrowser.tabs.filter((tab) => tab.linkedBrowser.currentURI.spec.startsWith(arguments[0])).length === 2', [at('/one')]);
    await quiet();
    await ask(at('/one?other=1'));
    assert.equal((await slots())[1], '/one?other=1', 'another query is another page');
    // From another app (xdg-open), as Firefox takes it in.
    const external = (path) => m.run(`browserDOMWindow.openURI(Services.io.newURI(arguments[0]), null, Ci.nsIBrowserDOMWindow.OPEN_NEWTAB, Ci.nsIBrowserDOMWindow.OPEN_EXTERNAL, Services.scriptSecurityManager.getSystemPrincipal());`, [at(path)]);
    await external('/one');
    await wait(700);
    assert.deepEqual([(await slots()).length, await m.run('return gBrowser.selectedBrowser.currentURI.spec;'), (await toast()).text], [2, at('/one'), 'This page is open already'], 'a link from another app too');
    await external('/four');
    await until('a new one opens', 'gBrowser.selectedBrowser.currentURI.spec === arguments[0]', [at('/four')]);
    assert.equal((await slots()).length, 3);
    // A second copy with the keyboard, or by a page, is meant.
    await m.run('gBrowser.addTrustedTab(arguments[0]);', [at('/one')]);
    await wait(600);
    assert.equal((await slots()).length, 4);
    console.log('An open page comes forward instead of opening twice');

    // -------------------------------------------------------- the menu
    await m.run(`const pill = [...document.querySelectorAll("#still-chrome .slot")].find((node) => node.stillTab === gBrowser.selectedTab);
      const b = pill.getBoundingClientRect();
      pill.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: b.x + 20, clientY: b.y + 10 }));`);
    await wait(200);
    assert.equal(await m.run('return document.querySelector("#still-layer .st-menu .st-menu-item").textContent;'), 'Copy link');
    await m.run('document.querySelector("#still-layer .st-menu .st-menu-item").click();');
    assert.equal((await toast()).text, 'Address copied');
    assert.equal(await m.run(`const transfer = Cc["@mozilla.org/widget/transferable;1"].createInstance(Ci.nsITransferable);
      transfer.init(null); transfer.addDataFlavor("text/plain");
      Services.clipboard.getData(transfer, Ci.nsIClipboard.kGlobalClipboard);
      const out = {}; transfer.getTransferData("text/plain", out);
      return out.value.QueryInterface(Ci.nsISupportsString).data;`), at('/four'));
    console.log('Copy link: in the menu of a slot');

    // -------------------------------------------------------- the history
    const store = (code, args = []) => m.runAsync(`const [args, done] = arguments; (async () => {
      const { StillSync } = ChromeUtils.importESModule("resource://still/StillSync.sys.mjs");
      ${code} })().then(done, (error) => done(String(error)));`, [args]);
    const url = 'https://example.org/secret';
    await store(`await StillSync.start();
      await PlacesUtils.history.insertMany([{ url: "https://example.org/before", title: "Before", visits: [{ date: new Date(Date.now() - 9000) }] },
        { url: args[0], title: "Secret plan", visits: [{ date: new Date(Date.now() - 5000) }, { date: new Date(Date.now() - 86400000), transition: PlacesUtils.history.TRANSITIONS.TYPED }] }]);
      await PlacesUtils.bookmarks.insert({ parentGuid: PlacesUtils.bookmarks.unfiledGuid, url: args[0], title: "Secret plan" });
      await PlacesUtils.bookmarks.insert({ parentGuid: PlacesUtils.bookmarks.unfiledGuid, url: "https://never.example/opened", title: "Zebra recipes" });`, [url]);
    const known = () => store(`const db = await PlacesUtils.promiseDBConnection();
      const row = (await db.execute("SELECT visit_count, (SELECT COUNT(*) FROM moz_historyvisits WHERE place_id = moz_places.id AND visit_type = 2) AS typed FROM moz_places WHERE url = :url", { url: args[0] }))[0];
      await StillSync.recording;
      const told = (await StillSync.db.execute("SELECT COUNT(*) FROM history_removed WHERE url = :url", { url: args[0] }))[0].getResultByIndex(0);
      return [row?.getResultByName("visit_count") || 0, row?.getResultByName("typed") || 0, told];`, [url]);
    assert.deepEqual(await known(), [2, 1, 0]);
    await m.run('StillChrome.state.utilityMode = "history"; document.querySelector(".utility-button").click();');
    await until('the history', '[...document.querySelectorAll(".history-row")].some((row) => row.title === arguments[0])', [url]);
    const menu = async (address) => {
      await m.run('const row = [...document.querySelectorAll(".history-row")].find((row) => row.title === arguments[0]); row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 200, clientY: 200 }));', [address]);
      return m.run('return [...document.querySelectorAll("#still-layer .st-menu .st-menu-item")].map((node) => node.textContent + (node.classList.contains("st-danger") ? "!" : ""));');
    };
    assert.deepEqual(await menu(url), ['Open', 'Copy link', 'Remove!']);
    await m.run('document.querySelector("#still-layer .st-menu .st-danger").click();');
    await until('the row goes', '![...document.querySelectorAll(".history-row")].some((row) => row.title === arguments[0])', [url]);
    await wait(200);
    assert.deepEqual([(await toast()).text, (await toast()).action], ['Removed from history', 'Undo']);
    assert.deepEqual(await known(), [0, 0, 1], 'gone here, and the other devices are told, though the page is a bookmark');
    await m.run('document.querySelector("#still-toast button").click();');
    await until('the row is back', '[...document.querySelectorAll(".history-row")].some((row) => row.title === arguments[0])', [url]);
    await wait(200);
    assert.deepEqual(await known(), [2, 1, 0], 'Undo puts its visits back and tells nobody');
    await m.run('document.querySelector(".utility-button").click();');
    console.log('History: a page goes out, and Undo puts it back');

    // ---------------------------------------- bookmarks nobody opened yet
    await m.run('StillChrome.state.utilityMode = "bookmarks"; document.querySelector(".utility-button").click();');
    await until('the bookmarks', '[...document.querySelectorAll(".history-row")].some((row) => row.title === "https://never.example/opened")');
    assert.deepEqual(await menu('https://never.example/opened'), ['Open', 'Copy link'], 'Remove is the history’s');
    await key('', false);
    await m.run('document.querySelector(".utility-button").click(); StillChrome.beginEdit(gBrowser.selectedTab);');
    await until('the address field', 'Boolean(document.querySelector(".slot-inline input"))');
    await m.run('const field = document.querySelector(".slot-inline input"); field.value = "zebra"; field.dispatchEvent(new Event("input"));');
    await until('the bookmark comes up', '[...document.querySelectorAll(".address-row.page .address-title")].some((node) => node.textContent === "Zebra recipes")');
    console.log('Address field: finds a bookmark never opened here');
  } finally { server.close(); await session.stop(); }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });

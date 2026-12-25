// Still has no private windows: no menu, key or command offers one, and a page
// asked for in one, from a menu, an extension or the command line, is opened
// nowhere, above all not in the normal session. Still says so in one line.
// Headless, with a server of its own that counts who came.
const assert = require('node:assert/strict');
const http = require('node:http');
const { launch } = require('./session');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const NOTICE = 'Still has no private windows yet. Nothing was opened';

async function main() {
  const asked = [];
  const server = http.createServer((request, response) => {
    if (request.url !== '/favicon.ico') asked.push(request.url);
    response.writeHead(200, { 'Content-Type': 'text/html' });
    response.end('<!doctype html><title>A page</title><a href="/secret">link</a>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const site = `http://127.0.0.1:${server.address().port}`;
  // As from another program, with Still closed: `still --private-window <address>`.
  const session = await launch({ headless: true, args: ['--private-window', `${site}/secret-start`] });
  const m = session.marionette;
  const said = () => m.run('const t = document.querySelector("#still-toast"); return t.classList.contains("show") ? t.querySelector("span:not(.toast-bookmark)").textContent : "";');
  const until = async (ask, label, ms = 15000) => {
    for (const end = Date.now() + ms; ; await wait(100)) {
      if (await ask()) return;
      if (Date.now() > end) throw new Error(`Timed out: ${label}`);
    }
  };
  const quietly = () => m.run('window.StillChrome.showToast(".", null, 1); return new Promise((resolve) => setTimeout(resolve, 100));');
  const look = () => m.run(`return { windows: [...Services.wm.getEnumerator("navigator:browser")].filter((win) => !win.closed).length,
    pages: gBrowser.tabs.map((tab) => tab.linkedBrowser.currentURI.spec).filter((url) => url.startsWith("http")),
    isPrivate: ChromeUtils.importESModule("resource://gre/modules/PrivateBrowsingUtils.sys.mjs").PrivateBrowsingUtils.isWindowPrivate(window) };`);
  const nothing = { windows: 1, pages: [], isPrivate: false };
  try {
    await m.chrome();
    await until(() => m.run('return !!window.StillChrome;'), "Still's window");
    await until(async () => await said() === NOTICE, 'the line at the start');
    assert.deepEqual(await look(), nothing, 'an ordinary window opens, without the address');

    // Firefox's own switch hides every entry; the key is gone.
    assert.deepEqual(await m.run(`return [ChromeUtils.importESModule("resource://gre/modules/PrivateBrowsingUtils.sys.mjs").PrivateBrowsingUtils.enabled,
      !!document.getElementById("key_privatebrowsing"), document.getElementById("Tools:PrivateBrowsing").hidden, document.getElementById("menu_newPrivateWindow").hidden];`), [false, false, true, true]);
    await m.content();
    await m.send('WebDriver:Navigate', { url: `${site}/` });
    const [x, y] = await m.run('const r = document.querySelector("a").getBoundingClientRect(); return [Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2)];');
    await m.send('WebDriver:PerformActions', { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [
      { type: 'pointerMove', origin: 'viewport', x, y }, { type: 'pointerDown', button: 2 }, { type: 'pointerUp', button: 2 }] }] });
    await m.chrome();
    await until(() => m.run('return document.getElementById("contentAreaContextMenu").state === "open";'), "the link's menu");
    assert.deepEqual(await m.run('return ["context-openlink", "context-openlinkprivate"].map((id) => document.getElementById(id).hidden);'), [false, true], "a link's menu offers no private window");
    await m.run('document.getElementById("contentAreaContextMenu").hidePopup();');

    // What Firefox does behind "Open Link in New Private Window".
    asked.length = 0;
    await quietly();
    await m.run('openLinkIn(arguments[0], "window", { private: true, triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({}) });', [`${site}/secret-link`]);
    await until(async () => await said() === NOTICE, 'the line for a link');
    await wait(1500);
    assert.deepEqual([asked, await look()], [[], { ...nothing, pages: [`${site}/`] }], 'the page was opened nowhere');

    // The command line of a second start, handed over to the Still that runs.
    // Firefox asks its handlers in this order; Still's comes first.
    const remote = (...words) => m.run(`const line = Cu.createCommandLine(arguments[0], null, Ci.nsICommandLine.STATE_REMOTE_EXPLICIT);
      for (const { data } of Services.catMan.enumerateCategory("command-line-handler")) {
        try { Cc[Services.catMan.getCategoryEntry("command-line-handler", data)].getService(Ci.nsICommandLineHandler).handle(line); }
        catch (error) { if (error.result === Cr.NS_ERROR_ABORT) break; }
      }`, [words]);
    for (const words of [['--private-window', `${site}/secret-1`], ['--private-window'], ['--private', `${site}/secret-2`], ['--private', '--new-tab', `${site}/secret-3`], ['--private-window', `${site}/secret-4`, `${site}/secret-5`]]) {
      await quietly();
      await remote(...words);
      await until(async () => await said() === NOTICE, `the line for ${words[0]}`);
      await wait(1200);
      assert.deepEqual([asked, await look()], [[], { ...nothing, pages: [`${site}/`] }], words.join(' '));
    }
    // An ordinary link from another program still opens.
    await remote('--new-tab', `${site}/ordinary`);
    await until(() => asked.includes('/ordinary'), 'an ordinary link opens');
    console.log('PASS: no private windows, and nothing asked for in one is opened');
  } finally {
    await session.stop();
    server.close();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });

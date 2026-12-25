// A module's section on the new tab page lies in the window, and the page under
// it can change in many ways. Whatever happens, it is drawn over Still's own new
// tab page and over nothing else, and it is back when that page is. Looked at in
// every frame and between them, in every window, while the page under it changes.
//   node firefox/tools/check-module-places.js
const assert = require('node:assert/strict');
const http = require('node:http');
const { launch } = require('./session');
const { packBytes, addPack } = require('./fixture-pack');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const ID = 'org.still-test.dots';

(async () => {
  const server = http.createServer((request, response) => {
    if (request.url === '/away') { response.writeHead(302, { location: '/landed' }); response.end(); return; }
    response.setHeader('content-type', 'text/html');
    response.end('<!doctype html><title>Your bank</title><body style="background:#fff;height:3000px">Your bank<button id="full" style="position:fixed;inset:0;width:100%" onclick="document.documentElement.requestFullscreen()">x</button>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const site = `http://127.0.0.1:${server.address().port}/`;
  const session = await launch({ headless: true, extension: true, args: ['--width', '1280', '--height', '800'], prefs: { 'still.language': 'en', 'still.theme': 'oled', 'dom.security.https_only_mode': false, 'network.lna.blocking': false, 'full-screen-api.allow-trusted-requests-only': false } });
  const m = session.marionette;
  // Every module's page that is seen and not in the bar, and the page that lies under its middle.
  const run = (script, given = []) => m.runAsync(`const done = arguments[arguments.length - 1], given = arguments[0];
    const f = document.getElementById("still-pages"), e = f?.contentWindow?.engine;
    window.moduleLook ||= {
      windows: () => [...Services.wm.getEnumerator("navigator:browser")].filter((w) => !w.closed),
      drawn(w) { return [...w.document.querySelectorAll("browser.st-slot-frame")].filter((one) => !one.closest("#still-strip") && one.closest(".st-slot")?.dataset.mode === "module" && one.checkVisibility({ visibilityProperty: true }) && one.getBoundingClientRect().height > 0 && !this.behind(w, one)); },
      // In a panel Firefox keeps but does not paint (toolkit xul.css, deck), so nothing of it is met at its middle.
      behind(w, one) { const b = one.getBoundingClientRect(); return w.getComputedStyle(one).pointerEvents !== "none" && !w.document.elementsFromPoint(b.left + b.width / 2, b.top + b.height / 2).includes(one); },
      // The page of the same panel, which moves as one piece with it; else whatever lies there.
      under(w, one) { const b = one.getBoundingClientRect(), below = one.closest(".browserStack")?.querySelector(":scope > browser[type=content]") || w.document.elementsFromPoint(b.left + b.width / 2, b.top + b.height / 2).find((node) => node.localName === "browser" && node !== one);
        const page = below?.browsingContext?.currentWindowGlobal; return page?.documentPrincipal.addonId === "still-prototype@tim.local" && page.documentURI.filePath === "/newtab.html" && page.isCurrentGlobal ? "" : page?.documentURI.spec.slice(0, 40) || "nothing"; },
      bad: [], looks: 0,
      look() { for (const w of this.windows()) for (const one of this.drawn(w)) { this.looks++; const on = this.under(w, one); if (on) this.bad.push(on); } },
      frame() { this.look(); requestAnimationFrame(() => this.frame()); }
    };
    const look = window.moduleLook;
    (async () => { ${script} })().then((v) => done({ v }), (x) => done({ x: String(x) + (x?.stack || "") }));`, [given]).then((r) => { if (r?.x) throw new Error(r.x); return r?.v; });
  const until = async (script, what, ms = 9000) => { for (const from = Date.now(); Date.now() - from < ms; await wait(80)) if (await run(`return Boolean(${script})`)) return; assert.fail(`${what}: ${JSON.stringify(await run('return look.windows().map((w) => [w.gBrowser?.currentURI.spec.slice(0, 40), look.drawn(w).length])'))}`); };
  const shown = 'look.drawn(window).length === 1', hidden = 'look.drawn(window).length === 0';
  const go = (url) => run('gBrowser.selectedBrowser.fixupAndLoadURIString(given[0], { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() })', [url]);
  const left = [];
  const never = async (what) => { await wait(250); const bad = await run('const out = [...new Set(look.bad)], n = look.bad.length; look.bad.length = 0; return n ? [n, ...out] : null'); if (bad) left.push([what, ...bad]); console.log(bad ? 'FAIL' : 'ok  ', what, bad ? JSON.stringify(bad) : ''); };
  try {
    await m.chrome();
    for (let i = 0; i < 80 && !await run('return f?.dataset.ready === "true"'); i++) await wait(250);
    const newtab = await run('return WebExtensionPolicy.getByID("still-prototype@tim.local").getURL("newtab.html")');
    assert.equal((await addPack(m, await packBytes('dots-and-clock'))).ok, true);
    await run(`e.approve("${ID}", e.review("${ID}").fingerprint)`);
    await run('look.frame(); setInterval(() => look.look(), 1);');
    await go(newtab);
    await until(shown, 'the section on the new tab page');
    await never('the new tab page itself');

    // Zoomed with the page: it fills the room the page keeps, no more and no less.
    const fits = async (zoom) => {
      await run('ZoomManager.setZoomForBrowser(gBrowser.selectedBrowser, given[0])', [zoom]);
      await wait(700);
      await m.content();
      const room = await m.run('const b = document.querySelector(".start-module").lastElementChild.getBoundingClientRect(); return [b.left, b.top, b.right, b.bottom].map((v) => v * devicePixelRatio)');
      await m.chrome();
      const [part, page, look] = await run('const p = gBrowser.selectedBrowser.getBoundingClientRect(), one = look.drawn(window)[0]; return [...[one.closest(".still-start-section"), one].map((node) => { const b = node.getBoundingClientRect(); return [b.left - p.left, b.top - p.top, b.right - p.left, b.bottom - p.top].map((v) => v * devicePixelRatio); }), one.browsingContext.fullZoom]');
      const off = (box) => Math.max(...box.map((v, i) => Math.abs(v - room[i])));
      assert.ok(Math.abs(look - zoom) < 0.01, 'the module is zoomed with the page');
      assert.ok(off(part) <= 2 && off(page) <= 2, `the section fits its room at ${zoom * 100} %`);
    };
    for (const zoom of [1, 1.5, 0.8, 1]) await fits(zoom);
    console.log('ok   zoomed with the page');

    await go(site);
    await until(`gBrowser.currentURI.spec === ${JSON.stringify(site)}`, 'the site');
    await wait(700);
    assert.equal(await run(`return ${hidden}`), true, 'gone on a site');
    await never('to a site in the same tab');
    await run('gBrowser.goBack()');
    await until(shown, 'Back shows it again');
    await never('Back');
    await run('gBrowser.goForward()');
    await until(hidden, 'Forward');
    await wait(700);
    await never('Forward');
    for (let i = 0; i < 3; i++) { await run('gBrowser.goBack()'); await wait(120 * i + 40); await run('gBrowser.goForward()'); await wait(150); }
    await wait(700);
    await never('Back and Forward, fast');
    await run('gBrowser.goBack()');
    await until(shown, 'back');
    await run('gBrowser.reload()');
    await wait(400);
    await until(shown, 'reloaded');
    await never('reload');
    await go(`${site}away`);
    await until(`/landed$/.test(gBrowser.currentURI.spec)`, 'the redirect');
    await wait(500);
    await never('a redirect');
    await go(newtab);
    await until(shown, 'new tab page again');
    await run('gBrowser.selectedBrowser.loadURI(Services.io.newURI("data:text/html,<body style=background:red>"), { triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({}) })').catch(() => {});
    await wait(500);
    await go('http://127.0.0.1:9/');
    await wait(900);
    await never('an address nobody answers');
    await go(newtab);
    await until(shown, 'new tab page again');

    // Slots: to a site and back, moved, closed.
    await run('window.home = gBrowser.selectedTab; window.other = gBrowser.addTab(given[0], { triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({}) });', [site]);
    await wait(900);
    for (let i = 0; i < 3; i++) { await run('gBrowser.selectedTab = other'); await wait(i ? 90 : 900); await run('gBrowser.selectedTab = home'); await wait(i ? 90 : 900); }
    await until(shown, 'the slot with the new tab page');
    await never('from slot to slot');
    await run('gBrowser.moveTabTo(home, { tabIndex: 1 }); gBrowser.selectedTab = other;');
    await wait(600);
    await run('gBrowser.moveTabTo(home, { tabIndex: 0 }); gBrowser.selectedTab = home;');
    await until(shown, 'after moving the slot');
    await never('a slot moved');

    // Side by side with a site.
    await run('gBrowser.addTabSplitView([home, other], {}); gBrowser.selectedTab = home;');
    await wait(900);
    await until(shown, 'side by side');
    await run('gBrowser.selectedTab = other;');
    await wait(900);
    assert.equal(await run(`return ${shown}`), true, 'its tile is still there');
    await never('side by side with a site');
    await run('home.splitview.unsplitTabs();');
    await wait(600);
    await run('gBrowser.selectedTab = other;');
    await wait(600);
    assert.equal(await run(`return ${hidden}`), true, 'and gone with the slot');
    await never('taken apart');

    // A site that fills the screen.
    await run('gBrowser.selectedBrowser.focus()');
    await m.content();
    await m.send('WebDriver:SwitchToWindow', { handle: (await m.send('WebDriver:GetWindowHandles')).at(-1), focus: false }).catch(() => {});
    await m.chrome();
    await run('gBrowser.selectedTab = home');
    await until(shown, 'before the full screen');
    await run('document.documentElement.setAttribute("inDOMFullscreen", "true"); await new Promise((r) => setTimeout(r, 50));');
    assert.equal(await run(`return ${hidden}`), true, 'gone while something fills the screen');
    await run('document.documentElement.removeAttribute("inDOMFullscreen")');
    await until(shown, 'after the full screen');
    await never('full screen');

    // Another window takes the slot, and has its own.
    await run('StillChrome.state.detachingUntil = Date.now() + 8000; window.second = gBrowser.replaceTabWithWindow(home); await new Promise((r) => setTimeout(r, 4000));');
    await until('look.windows().length === 2 && look.drawn(second).length === 1', 'in the window that took the slot', 15000);
    assert.equal(await run(`return ${hidden}`), true, 'not in the one it left');
    await never('a slot in another window');
    await run('second.gBrowser.selectedBrowser.fixupAndLoadURIString(given[0], { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() }); await new Promise((r) => setTimeout(r, 1200));', [site]);
    assert.equal(await run('return look.drawn(second).length'), 0);
    await never('a site in the second window');
    await run('second.close(); await new Promise((r) => setTimeout(r, 500));');

    // The page's process goes down.
    await go(newtab);
    await until(shown, 'before the crash');
    await run('Cc["@mozilla.org/processtools-service;1"].getService(Ci.nsIProcessToolsService).kill(gBrowser.selectedBrowser.browsingContext.currentWindowGlobal.osPid)');
    await wait(1500);
    await never('the page crashed');

    // A private window: Still has none and closes it, with nothing drawn until then.
    const quiet = await run('const p = OpenBrowserWindow({ private: true }); let drawn = 0; for (let i = 0; i < 50 && p && !p.closed; i++) { drawn += p.document?.querySelectorAll("browser.st-slot-frame").length || 0; await new Promise((r) => setTimeout(r, 100)); } return { drawn, closed: !p || p.closed };');
    assert.deepEqual(quiet, { drawn: 0, closed: true }, 'no module in a private window, and no such window');
    assert.ok(await run('return look.looks') > 100, 'it was looked at');
    assert.deepEqual(left, [], 'drawn over something else');
    console.log('PASS places of a module');
  } finally { await session.stop(); server.close(); }
})().then(() => process.exit(0), (error) => { console.error(error); process.exit(1); });

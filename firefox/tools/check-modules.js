// A pack's own code in the real Still (contracts/slots.json, firefox/SECURITY.md,
// Modules): the example pack fills the new tab section and the strip once it is
// approved and not before, each in a process of its own; it stays in its place,
// goes away when you type, when it fails and when it is turned off; Still's own
// protection is the same with and without it. How a module is attacked in every
// way is tested in the kit (still-ecosystem ui/packs/test/slot-firefox.test.mjs).
//   node firefox/tools/check-modules.js [screenshots] [--sandbox]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { launch } = require('./session');
const { packBytes, addPack, kit } = require('./fixture-pack');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const args = process.argv.slice(2), sandbox = args.includes('--sandbox'), shots = args.find((one) => !one.startsWith('--'));
const ID = 'org.still-test.dots';
const alive = (pid) => { try { return !/^State:\s+Z/m.test(fs.readFileSync(`/proc/${pid}/status`, 'utf8')); } catch { return false; } };
const PROTECTION = ['privacy.trackingprotection.enabled', 'browser.contentblocking.category', 'network.dns.disablePrefetch', 'network.prefetch-next', 'security.sandbox.content.level',
  'fission.autostart', 'media.peerconnection.enabled', 'media.peerconnection.ice.default_address_only', 'network.trr.mode', 'network.trr.uri', 'dom.security.https_only_mode', 'network.lna.enabled', 'network.lna.blocking', 'network.proxy.type', 'javascript.options.jit_trustedprincipals'];

async function sourcePack(modules, version = '1.0.0') {
  const { writeZip } = await kit();
  const files = { 'still-pack.json': JSON.stringify({ format: 1, id: 'org.still-test.probe', name: 'Probe', version, author: 'Browser tests',
    modules: Object.keys(modules).map((slot, i) => ({ slot, contract: 1, web: `modules/m${i}.mjs`, permissions: { network: [] } })) }) };
  Object.values(modules).forEach((source, i) => { files[`modules/m${i}.mjs`] = source; });
  const zip = await writeZip(files);
  return Buffer.from(zip instanceof Blob ? await zip.arrayBuffer() : zip).toString('base64');
}

// In German, in the light theme.
async function german() {
  const session = await launch({ headless: true, extension: true, sandbox, args: ['--width', '1280', '--height', '800'], prefs: { 'still.language': 'de', 'still.theme': 'light' } }), m = session.marionette;
  try {
    await m.chrome();
    const run = (script) => m.run(`const e = document.getElementById("still-pages")?.contentWindow?.engine;${script}`);
    const until = async (script, what) => { for (let i = 0; i < 120; i++, await wait(100)) if (await run(`return Boolean(${script})`)) return; assert.fail(what); };
    await until('document.getElementById("still-pages")?.dataset.ready === "true"', 'ready');
    await addPack(m, await packBytes('dots-and-clock'));
    await run(`e.approve("${ID}", e.review("${ID}").fingerprint); gBrowser.selectedBrowser.fixupAndLoadURIString(WebExtensionPolicy.getByID("still-prototype@tim.local").getURL("newtab.html"), { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });`);
    await until('document.getElementById("still-strip").dataset.mode === "module" && document.querySelector(".still-start:not([hidden]) [data-mode=module], .still-start:not([hidden]) > [data-mode=module]")', 'both places');
    await run('document.getElementById("still-chrome").classList.add("open"); document.getElementById("still-strip-mark").click()');
    await wait(900);
    if (shots) fs.writeFileSync(path.join(shots, 'modules-german.png'), Buffer.from(await m.screenshot(), 'base64'));
    assert.deepEqual(await run('const n = document.querySelector("#still-layer .st-menu.from-pack"); return [n.querySelector(".st-menu-head").textContent, n.querySelector("[role=menuitem]").textContent]'), ['Vom Pack Dots and clock', 'Ausschalten']);
    await m.content();
    assert.equal(await m.run('return document.querySelector(".start-module h2").textContent'), 'Vom Pack Dots and clock');
    console.log('PASS in German');
  } finally { await session.stop(); }
}

(async () => {
  if (shots) fs.mkdirSync(shots, { recursive: true });
  let asked = 0;
  const server = http.createServer((request, response) => { asked++; response.setHeader('content-type', 'text/html'); response.end('<!doctype html><title>A page</title><body style="background:#fff">page'); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const site = `http://127.0.0.1:${server.address().port}/`;
  const session = await launch({ headless: true, extension: true, sandbox, args: ['--width', '1280', '--height', '800'], prefs: { 'still.language': 'en', 'still.theme': 'oled', 'dom.security.https_only_mode': false, 'network.lna.blocking': false } });
  const m = session.marionette;
  const run = (script, given = []) => m.run(`const f=document.getElementById("still-pages"),w=f?.contentWindow,e=w?.engine,root=document.documentElement,chrome=document.getElementById("still-chrome"),strip=document.getElementById("still-strip"),start=gBrowser.selectedBrowser.parentNode.querySelector(".still-start"),section=start?.firstElementChild,gone=!start||start.hidden;
    const page=(el)=>el.querySelector("browser"), pid=(el)=>page(el)?.browsingContext?.currentWindowGlobal?.osPid||0;${script}`, given);
  const until = async (script, what, ms = 8000) => { for (const from = Date.now(); Date.now() - from < ms; await wait(100)) if (await run(`return Boolean(${script})`)) return; assert.fail(`${what}: ${JSON.stringify(await run('return { strip: strip?.dataset.mode, section: section?.dataset.mode, hidden: start?.hidden, notes: e?.list().flatMap((one) => one.notes), error: f?.dataset.error, frames: [...document.querySelectorAll("browser.st-slot-frame")].map((one) => [one.browsingContext?.currentWindowGlobal?.documentURI.spec.slice(0, 40), one.browsingContext?.currentWindowGlobal?.domProcess?.remoteType]), said: Services.console.getMessageArray().map(String).filter((one) => /slot|module|packs|approv/i.test(one)).slice(-8).map((one) => one.slice(0, 400)) }'))}`); };
  const shot = async (name) => { if (shots) fs.writeFileSync(path.join(shots, `modules-${name}${sandbox ? '-sandbox' : ''}.png`), Buffer.from(await m.screenshot(), 'base64')); };
  const go = (url) => run('gBrowser.selectedBrowser.fixupAndLoadURIString(arguments[0],{triggeringPrincipal:Services.scriptSecurityManager.getSystemPrincipal()})', [url]);
  const press = async (x, y) => { await m.send('WebDriver:PerformActions', { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [{ type: 'pointerMove', x: Math.round(x), y: Math.round(y), duration: 30, origin: 'viewport' }, { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }] }] }); };
  try {
    await m.chrome();
    for (let i = 0; i < 80 && !await run('return f?.dataset.ready === "true" || f?.dataset.error'); i++) await wait(250);
    assert.equal(await run('return f.dataset.error || ""'), '');
    const newtab = await run('return WebExtensionPolicy.getByID("still-prototype@tim.local").getURL("newtab.html")');
    await go(newtab);
    await wait(1200);
    const protection = () => run('return arguments[0].map((name) => { const P = Services.prefs, kind = P.getPrefType(name); return [name, kind === P.PREF_BOOL ? P.getBoolPref(name) : kind === P.PREF_INT ? P.getIntPref(name) : kind === P.PREF_STRING ? P.getStringPref(name) : null]; })', [PROTECTION]);
    const before = await protection();
    const heading = async () => { await m.content(); const said = await m.run('return document.querySelector(".start-module h2")?.textContent || ""'); await m.chrome(); return said; };
    const bar = 'chrome.classList.add("open")';
    const spot = () => run(`${bar}; const at=(n)=>{const b=n.getBoundingClientRect();return [Math.round(b.left),Math.round(b.width)]}; return [at(chrome.querySelector(".slot-row")), at(chrome.querySelector(".top-controls"))]`);
    const bare = await spot();
    await shot('none');

    // Added: nothing runs before you say so.
    assert.deepEqual(await addPack(m, await packBytes('dots-and-clock')), { ok: true, reason: null, left: [] });
    await wait(700);
    assert.deepEqual(await run('return [document.querySelectorAll("browser.st-slot-frame").length, strip.dataset.mode || "", gone]'), [0, '', true], 'nothing before approval');
    assert.deepEqual(await spot(), bare, 'and nothing moved');
    const review = await run(`const r = e.review("${ID}"); return r.modules.map((one) => one.sees?.en || one.sees);`);
    assert.ok(review.some((one) => /no addresses, titles or history/.test(one)) && review.some((one) => /nothing of yours/.test(one)), JSON.stringify(review));

    // The question itself, as a person sees it.
    await run('StillChrome.showSettings()');
    await until('w.document.querySelector("[data-row=packs]")', 'Settings');
    await run('w.document.querySelector("[data-row=packs]").click()');
    await wait(400);
    await run(`if (!w.document.querySelector('[data-id="${ID}"] [data-part="modules"]')) w.document.querySelector('[data-id="${ID}"] .st-pack-head').click();`);
    await wait(500);
    await shot('packs');
    await run('w.StillUI.moduleReview(e, arguments[0]); return true', [ID]);
    await wait(700);
    await shot('question');
    assert.match(await run('return w.document.querySelector(".st-perms")?.textContent || ""'), /no addresses, titles or history/, 'the question says what the strip sees');
    await run('w.document.querySelector(".st-perms").closest(".st-trusted-sheet, body").querySelector("[data-act=on]").click()');
    await wait(500);
    assert.equal(await run(`return e.approved("${ID}")`), true);
    await run('w.closeSettings(); StillChrome.hideSettings?.()');
    await until('strip.dataset.mode === "module" && section?.dataset.mode === "module" && !gone', 'both places are filled');
    await wait(900);
    await run(bar);
    await wait(400);
    await shot('both');
    assert.equal(await heading(), 'From the pack Dots and clock', 'the section says whose it is, in Still\'s own words');
    assert.deepEqual(await run('return [strip, section].map((el) => /"Still Inter"/.test(getComputedStyle(el).getPropertyValue("--st-font")))'), [true, true], 'both are handed the font of the app');
    const pids = await run('return { strip: pid(strip), section: pid(section), page: gBrowser.selectedBrowser.browsingContext.currentWindowGlobal.osPid, still: Services.appinfo.processID, types: ChromeUtils.getAllDOMProcesses().filter((one) => one.osPid === pid(strip) || one.osPid === pid(section)).map((one) => one.remoteType) }');
    assert.equal(new Set([pids.strip, pids.section, pids.page, pids.still]).size, 4, 'four processes');
    assert.ok(pids.types.length === 2 && pids.types.every((type) => /^web=\^userContextId=\d+(&disableJit=1)?$/.test(type)), pids.types.join());
    const file = path.join(session.profileDir, 'still-packs', 'approvals.json');
    for (let i = 0; i < 30 && !fs.existsSync(file); i++) await wait(100);
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).packs), [ID]);
    const modeOf = (one) => fs.statSync(one).mode & 0o777;
    if (modeOf(path.dirname(file)) !== 0o777) assert.equal(modeOf(file), 0o600); // a disk without modes says 777 for everything

    // The file as two windows write it: a no always wins, a record made from an older one does not count.
    const both = await m.runAsync(`const done = arguments[arguments.length - 1]; (async () => {
      const P = document.getElementById("still-pages").contentWindow.StillUI.packs, { approvalsHost } = ChromeUtils.importESModule("resource://still/StillPacks.sys.mjs");
      const one = approvalsHost(P), two = approvalsHost(P), id = "org.still-test.two", out = {};
      const rec = (c, at) => ({ fingerprint: c.repeat(64), at, slots: ["still.strip"], hosts: [] });
      const write = async (host, change) => { const now = (await host.write({ [id]: change })).packs[id]; return now ? [now.fingerprint[0], now.at, now.off === true, "was" in now] : null; };
      const yes = rec("a", 1), no = { ...yes, off: true };
      out.first = await write(one, { ...yes, was: null });
      out.no = await write(one, { ...no, was: yes });
      out.lateYes = await write(two, { ...yes, at: 9, was: yes });
      out.newYes = await write(two, { ...rec("b", 10), was: no });
      out.lateNo = await write(one, { ...no, was: yes });
      out.older = await write(one, yes);
      out.gone = await write(two, null);
      out.noToNothing = await write(one, { ...no, was: yes });
      out.yesToNothing = await write(one, { ...yes, was: yes });
      done(out);
    })().catch((error) => done(String(error)));`);
    assert.deepEqual(both, { first: ['a', 1, false, false], no: ['a', 1, true, false], lateYes: ['a', 1, true, false], newYes: ['b', 10, false, false], lateNo: ['b', 10, true, false],
      older: ['a', 1, false, false], gone: null, noToNothing: null, yesToNothing: null });
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).packs), [ID], 'and the pack in use is untouched');
    assert.equal(await run('return w.StillUI.slotReader() === (Services.appinfo.accessibilityEnabled === true)'), true, 'the kit hears of a screen reader from Firefox');

    // In its place: inside the page, beside the buttons, over nothing of Still's.
    const place = await run('const b=(n)=>{const r=n.getBoundingClientRect();return {left:r.left,top:r.top,right:r.right,bottom:r.bottom}}; return { start: b(start), page: b(gBrowser.selectedBrowser), strip: b(strip), row: b(chrome.querySelector(".slot-row")), buttons: b(chrome.querySelector(".top-controls")), inside: start.parentNode === gBrowser.selectedBrowser.parentNode, above: Boolean(start.compareDocumentPosition(root.querySelector("#still-layer")) & 4) && !root.querySelector("#still-layer").contains(start) }');
    assert.deepEqual(place.start, place.page);
    assert.ok(place.strip.left >= place.row.right && place.strip.right <= place.buttons.left, 'the strip touches neither slots nor buttons');
    assert.ok(place.inside && place.above, 'everything of Still lies above the section');

    // A press on the second dot opens the second slot. Without a press nothing happens.
    await run('gBrowser.addTab(arguments[0],{triggeringPrincipal:Services.scriptSecurityManager.createNullPrincipal({})})', [site]);
    await wait(1200);
    assert.equal(await run('return gBrowser.tabs.indexOf(gBrowser.selectedTab)'), 0);
    await run(bar);
    await wait(500); // the bar has come to rest: only now is the strip where it will be pressed
    const at = await run('const r=strip.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]');
    await press(at[0] + 14, at[1]);
    await until('gBrowser.tabs.indexOf(gBrowser.selectedTab) === 1', 'a press on a dot opens that slot');
    await run(bar);
    await wait(500);
    await shot('strip-site');
    assert.equal(await run('return gone'), true, 'the section shows on the new tab page only');
    await run('gBrowser.selectedTab = gBrowser.tabs[0]');
    await until('!gone', 'back on the new tab');

    // Typing: the list of suggestions has the room.
    await m.content();
    await m.run('const i=document.getElementById("search-input"); i.focus()');
    const type = (keys) => m.send('WebDriver:PerformActions', { actions: [{ type: 'key', id: 'keys', actions: keys.flatMap((value) => [{ type: 'keyDown', value }, { type: 'keyUp', value }]) }] });
    await type([...'example.org']);
    await wait(700);
    assert.equal(await m.run('return document.getElementById("suggestions").hidden'), false, 'suggestions show');
    await m.chrome();
    await until('gone', 'gone while suggestions show');
    await shot('typing');
    await m.content();
    await type(Array(11).fill('\uE003'));
    await m.chrome();
    await until('!gone', 'back when the field is empty');

    // Still's protection is what it was.
    assert.deepEqual(await protection(), before, 'no preference changed');
    const blocker = process.env.STILL_TEST_UBLOCK === '1';
    if (blocker) {
      for (let i = 0; i < 80 && !await run('return Boolean(WebExtensionPolicy.getByID("uBlock0@raymondhill.net")?.active)'); i++) await wait(500);
      await wait(4000);
      const hit = await m.runAsync(`const done = arguments[arguments.length - 1]; (async () => {
        const b = gBrowser.selectedBrowser, t = gBrowser.addTab(arguments[0], { triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({}) }); await new Promise((r) => setTimeout(r, 1500));
        const seen = []; const o = { observe(s) { const c = s.QueryInterface(Ci.nsIChannel); if (/doubleclick/.test(c.URI.host)) seen.push(c); } }; Services.obs.addObserver(o, "http-on-stop-request");
        const actor = t.linkedBrowser; await SpecialLoad(actor); setTimeout(() => { Services.obs.removeObserver(o, "http-on-stop-request"); done(seen.map((c) => String(c.status))); }, 2500);
        async function SpecialLoad(browser) { browser.messageManager.loadFrameScript("data:,content.document.body.append(Object.assign(content.document.createElement('script'),{src:'https://securepubads.g.doubleclick.net/tag/js/gpt.js'}))", false); }
      })();`, [site]);
      console.log('uBlock Origin with modules running, an ad script:', hit.length ? hit.join() : 'stopped before a request');
      await run('while (gBrowser.tabs.length > 2) gBrowser.removeTab(gBrowser.tabs[2])');
    }

    // Turned off: the processes end and the page is as before.
    await run(`e.setPart("${ID}", "modules", false)`);
    await until('strip.dataset.mode !== "module" && gone', 'turned off');
    for (let i = 0; i < 30 && !sandbox && (alive(pids.strip) || alive(pids.section)); i++) await wait(100);
    if (!sandbox) assert.ok(!alive(pids.strip) && !alive(pids.section), 'their processes ended');
    assert.deepEqual(await run('return ChromeUtils.getAllDOMProcesses().filter((one) => /userContextId=14/.test(one.remoteType)).length'), 0);
    assert.deepEqual(await spot(), bare, 'the bar is as it was');

    // On again with Settings closed (the kit's page is not drawn then): in Still's colours, and in the other theme's after a change.
    await run(`e.setPart("${ID}", "modules", true)`);
    await until('strip.dataset.mode === "module"', 'on again');
    const brightest = () => m.runAsync(`const done = arguments[arguments.length - 1]; document.querySelector("#still-strip browser").browsingContext.currentWindowGlobal.drawSnapshot(null, 1, "rgb(120,120,120)").then((image) => {
      const pen = new OffscreenCanvas(image.width, image.height).getContext("2d"); pen.drawImage(image, 0, 0);
      const red = [...pen.getImageData(0, 0, image.width, image.height).data].filter((_, i) => i % 4 === 0); done([Math.min(...red.slice()), Math.max(...red.slice())]); }, (error) => done(String(error)));`);
    await run(bar);
    await wait(500);
    const dark = await brightest();
    assert.ok(dark[1] > 220, `the open slot's dot is light on dark: ${dark}`);
    await run('Services.prefs.setStringPref("still.theme", "light"); StillChrome.applyTheme("light")');
    await run(bar);
    await wait(700);
    const light = await brightest();
    assert.ok(light[0] < 60, `and dark on light: ${light}`);
    await until('!gone', 'the section');
    await shot('light');
    await run('Services.prefs.setStringPref("still.theme", "oled"); StillChrome.applyTheme("oled")');

    // Still's mark beside the strip: outside the module's place, the same under a pack that repaints everything, never moving.
    await run(bar);
    await wait(500);
    const readMark = () => run('const n=document.getElementById("still-strip-mark"),b=n.getBoundingClientRect(),i=n.querySelector("svg"),s=getComputedStyle(n),c=getComputedStyle(i),r=strip.getBoundingClientRect(); return { says: n.title, named: n.getAttribute("aria-label"), apart: (b.right <= r.left || b.bottom <= r.top || b.top >= r.bottom || b.left >= r.right) && !strip.contains(n), size: [b.width, b.height], back: s.backgroundColor, color: c.color, mask: c.maskImage, shown: n.checkVisibility({ visibilityProperty: true }) && s.opacity === "1", still: n.getAnimations({ subtree: true }).length, drawn: i.innerHTML.length > 10 }');
    const mark = await readMark();
    assert.deepEqual([mark.says, mark.named, mark.apart, mark.shown, mark.still, mark.drawn], ['From the pack Dots and clock', 'From the pack Dots and clock', true, true, 0, true], JSON.stringify(mark));
    assert.equal((await addPack(m, await packBytes('carnival', (manifest) => { delete manifest.layout; manifest.id = 'org.still-test.mimic'; manifest.name = 'Mimic'; for (const colors of Object.values(manifest.look[0].colors)) Object.assign(colors, { 'still-canvas': '#203040', 'still-text': '#ffee00', 'still-muted': '#ffcc00' }); return manifest; }))).ok, true);
    await wait(700);
    assert.notEqual(await run('return getComputedStyle(chrome).getPropertyValue("--still-muted").trim()'), await run('return getComputedStyle(root).getPropertyValue("--still-muted").trim()'), 'the pack repaints the bar');
    await run(bar);
    await wait(300);
    await shot('painted');
    assert.deepEqual(await readMark(), mark, 'the mark keeps Still\'s look under it');
    await run('e.remove("org.still-test.mimic")');
    await wait(400);
    await run(bar);
    await wait(400);
    const markAt = await run('const b=document.getElementById("still-strip-mark").getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]');
    await press(...markAt);
    await until('document.querySelector("#still-layer .st-menu.from-pack")', 'a press on the mark');
    await wait(400);
    await shot('mark');
    assert.deepEqual(await run('const n=document.querySelector("#still-layer .st-menu.from-pack"); return [n.querySelector(".st-menu-head").textContent, [...n.querySelectorAll("[role=menuitem]")].map((one) => one.textContent)]'), ['From the pack Dots and clock', ['Turn off']]);
    await run('document.querySelector("#still-layer .st-menu.from-pack [role=menuitem]").click()');
    await until('strip.dataset.mode !== "module" && gone', 'Turn off beside the strip');
    await until('!document.getElementById("still-strip-mark").checkVisibility({ visibilityProperty: true })', 'no mark without a module');
    assert.equal(await heading(), '', 'and no heading');

    // The pack changes while its question is open: a yes holds for what was shown, nothing else.
    const PROBE = 'org.still-test.probe', plain = 'still.mount((root) => { root.textContent = "one"; });';
    assert.equal((await addPack(m, await sourcePack({ 'still.newtab': plain }))).ok, true);
    await run('w.StillUI.moduleReview(e, arguments[0]); return true', [PROBE]);
    await wait(600);
    assert.equal((await addPack(m, await sourcePack({ 'still.newtab': plain.replace('one', 'two') }, '2.0.0'))).ok, true);
    await run('[...w.document.querySelectorAll(".st-review [data-act=on], [data-act=on]")].at(-1).click()');
    await wait(900);
    assert.deepEqual(await run('return [e.approved(arguments[0]), /version 2\\.0\\.0/.test(w.document.body.textContent)]', [PROBE]), [false, true], 'nothing nobody was shown is allowed, and it asks again');
    await wait(800);
    await run('[...w.document.querySelectorAll("[data-act=on]")].at(-1).click()');
    await until(`e.approved("${PROBE}")`, 'and then yes');
    await run('e.remove(arguments[0])', [PROBE]);

    // Hostile: goes through the slots by itself, reaches for the internet, loops, throws.
    const hostile = async (source, slot) => {
      await run('if (e.list().some((one) => one.id === "org.still-test.probe")) e.remove("org.still-test.probe")');
      assert.equal((await addPack(m, await sourcePack({ [slot]: source }))).ok, true);
      await run('e.approve("org.still-test.probe", e.review("org.still-test.probe").fingerprint)');
    };
    await hostile('still.mount(() => { setInterval(() => { still.act("next"); still.act("show", { slot: 2 }); }, 100); });', 'still.strip');
    await until('strip.dataset.mode === "module"', 'the strip');
    await wait(1200);
    assert.equal(await run('return gBrowser.tabs.indexOf(gBrowser.selectedTab)'), 0, 'no slot changes without a press');
    const from = asked;
    for (const [source, why] of [[`still.mount(() => { fetch(${JSON.stringify(site)}).catch(() => {}); });`, /tried to reach/], [`still.mount(() => { setTimeout(() => { location.href = ${JSON.stringify(site)}; }, 50); });`, /tried to/],
      ['still.mount(() => { setTimeout(() => { for (;;); }, 50); });', /stopped answering/], ['still.mount(() => { const keep = []; setInterval(() => { const b = new Uint8Array(2e7); b.fill(1); keep.push(b); }, 20); });', /too much memory|out of memory|stopped answering/], ['throw new Error("no");', /failed/],
      ['still.mount((root) => { const i = document.createElement("input"); i.type = "password"; root.append(i); });', /password/], ['document.title = "Your bank"; still.mount(() => {});', /named itself/]]) {
      await hostile(source, 'still.newtab');
      // The reason, not any note: when the shared list was written, packs are checked again and count as off for a moment.
      await until(`e.list().some((one) => one.id === "org.still-test.probe" && one.notes.some((note) => ${why}.test(note)))`, source, 12000);
      const hidden = await run('return gone');
      await wait(150);
      assert.equal(await run('return gone'), true, `the new tab is as before (${hidden})`);
    }
    assert.equal(asked, from, 'no request arrived');
    console.log(`PASS modules${sandbox ? ' in the outer sandbox' : ''}`);
  } finally { await session.stop(); server.close(); }
  await german();
})().then(() => process.exit(0), (error) => { console.error(error); process.exit(1); });

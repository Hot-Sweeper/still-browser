// Idle sleep, slow first loads, rapid slot switching and a real restart.
// Local fixtures and a disposable profile only.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { launch } = require('./session');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(read, message) {
  for (let i = 0; i < 100; i++) { if (await read()) return; await wait(100); }
  throw new Error(message);
}
async function main() {
  let releaseSlow;
  const slow = new Promise(resolve => { releaseSlow = resolve; });
  const server = http.createServer(async (req, res) => {
    if (req.url === '/slow') await slow;
    res.setHeader('Content-Type', 'text/html');
    res.end(`<title>${req.url === '/slow' ? 'Slow site' : 'Saved work'}</title><body style="background:#15212b;color:white"><input id="draft"><div style="height:4000px">Session fixture</div>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'still-session-check-'));
  let session;
  try {
    session = await launch({ profile, headless: true });
    let m = session.marionette;
    await m.chrome();
    await until(() => m.run('return !!window.StillChrome?.state.restored;'), 'Startup did not finish');
    await m.content();
    await m.send('WebDriver:Navigate', { url: base + '/work' });
    const workHandle = (await m.send('WebDriver:GetWindowHandle')).value;
    await m.run(`document.querySelector('#draft').value = 'Keep this unfinished draft'; document.querySelector('#draft').dispatchEvent(new Event('input', {bubbles:true})); window.scrollTo(0, 900);`);
    await m.chrome();
    await m.run(`window.workTab = gBrowser.selectedTab; window.homeTab = gBrowser.addTrustedTab('about:newtab'); gBrowser.selectedTab = homeTab;`);
    // Age just the window's idle clock, with no minute-long real sleep.
    await m.run(`Services.prefs.setBoolPref('still.slots.sleep', true);
      window.realNow = window.Date.now; window.Date.now = () => realNow() + 2 * 60 * 60 * 1000;
      window.originalPrepare = gBrowser.prepareDiscardBrowser; window.flushed = 0;
      gBrowser.prepareDiscardBrowser = async function(tab) { window.flushed++; return window.originalPrepare.call(this, tab); };`);
    await m.runAsync(`const done=arguments[0]; StillChrome.sleepSlots().then(()=>done(true), e=>done(String(e)));`);
    assert.deepEqual(await m.run(`return {flushed: window.flushed, pending: workTab.hasAttribute('pending'), url: workTab.linkedBrowser.currentURI.spec};`), { flushed: 1, pending: true, url: base + '/work' });
    await m.run(`window.Date.now = realNow; StillChrome.activate(workTab);`);
    await until(() => m.run(`return workTab.label === 'Saved work' && !workTab.hasAttribute('pending') && !workTab.hasAttribute('busy') && !SessionStore.isTabRestoring(workTab);`), 'Sleeping page did not wake');
    await m.content();
    await m.send('WebDriver:SwitchToWindow', {handle: workHandle});
    await until(() => m.run(`return !!document.querySelector('#draft');`), 'Restored document not available');
    assert.equal(await m.run(`return document.querySelector('#draft')?.value;`), 'Keep this unfinished draft', 'Sleep lost form state');
    assert.ok(await m.run('return window.scrollY;') > 800, 'Sleep lost scroll position');
    await m.chrome();
    console.log('PASS: idle sleep flushes and restores the URL, draft and scroll position');

    // Selecting a page while its state flush is pending cancels the unload.
    await m.run(`gBrowser.selectedTab = homeTab; window.Date.now = () => realNow() + 2 * 60 * 60 * 1000;
      window.raced = 0; gBrowser.prepareDiscardBrowser = async function(tab) { window.raced++; StillChrome.activate(tab); await window.originalPrepare.call(this,tab); };`);
    await m.runAsync(`const done=arguments[0];StillChrome.sleepSlots().then(()=>done(true));`);
    assert.ok(await m.run('return window.raced;') > 0, 'Selection race did not reach the flush');
    assert.equal(await m.run(`return workTab.hasAttribute('pending');`), false, 'Selected page was unloaded during flush');
    await m.run(`window.Date.now = realNow; gBrowser.prepareDiscardBrowser = originalPrepare;
      gBrowser.selectedTab = homeTab; window.slowTab = gBrowser.addTrustedTab(arguments[0], {inBackground:true});`, [base + '/slow']);
    await until(() => m.run(`return slowTab.hasAttribute('busy');`), 'Slow request did not start');
    await m.run(`StillChrome.activate(slowTab);`);
    await wait(250);
    assert.equal(await m.run(`return [...document.querySelectorAll('.slot')].find(p=>p.stillTab===slowTab)?.querySelector('.brand-favicon') !== null;`), false, 'Loading website uses Still branding');
    await m.run(`gBrowser.selectedTab=homeTab; window.Date.now=()=>realNow()+2*60*60*1000;`);
    await m.runAsync(`const done=arguments[0]; StillChrome.sleepSlots().then(()=>done(true));`);
    assert.equal(await m.run(`return slowTab.hasAttribute('pending');`), false, 'Loading page was discarded');
    await m.run(`window.Date.now=realNow;`);
    releaseSlow();
    await until(() => m.run(`return slowTab.label === 'Slow site' && !slowTab.hasAttribute('busy');`), 'Slow page did not finish');
    // Rapid input while waking a page must settle on the final selection.
    await m.run(`for(let i=0;i<20;i++) StillChrome.activate(i%2 ? slowTab : workTab); StillChrome.activate(workTab);`);
    await until(() => m.run(`return !StillChrome.state.strip && gBrowser.tabpanels.querySelector('.deck-selected')?.id === workTab.linkedPanel;`), 'Rapid switches did not settle on selected page');
    console.log('PASS: selection during flush, slow loading and rapid switching');
    // The start page is in front when Still quits, and has to be there again.
    await m.run(`gBrowser.selectedTab = homeTab;`);
    await until(() => m.run(`return !StillChrome.state.strip && gBrowser.selectedBrowser.documentURI?.spec.startsWith('moz-extension:') && !homeTab.hasAttribute('busy');`), 'The start page did not open').catch(async (error) => {
      throw new Error(`${error.message}: ${await m.run(`return JSON.stringify([Boolean(StillChrome.state.strip), homeTab.linkedBrowser.currentURI?.spec, homeTab.linkedBrowser.documentURI?.spec, homeTab.outerHTML.slice(0, 300)]);`)}`);
    });
    await wait(1000);
    await session.stop(); session = null;
    session = await launch({ profile, headless: true }); m = session.marionette;
    await m.chrome();
    await until(() => m.run(`return StillChrome.state.restored && gBrowser.tabs.length === 3;`), 'Session did not restore');
    assert.match(await m.run(`return gBrowser.selectedBrowser.currentURI.spec;`), /^moz-extension:.*newtab\.html/, 'Restart changed the slot in front');
    await until(() => m.run(`return gBrowser.selectedBrowser.documentURI?.spec === gBrowser.selectedBrowser.currentURI.spec && !gBrowser.selectedTab.hasAttribute('busy');`), 'The start page came back as an empty page');
    await m.content();
    await until(() => m.run(`return !!document.querySelector('input')?.getBoundingClientRect().width;`), 'The start page came back without its search field');
    await m.chrome();
    console.log('PASS: the start page in front is there again after a restart');
    assert.ok(await m.run(`return gBrowser.tabs.some(t=>t.linkedBrowser.currentURI.spec === arguments[0]);`, [base + '/work']), 'Restart lost saved page');
    assert.ok(await m.run(`return gBrowser.tabs.some(t=>t.linkedBrowser.currentURI.spec === arguments[0]);`, [base + '/slow']), 'Restart lost slow page');
    for (const url of [base + '/slow', base + '/work', base + '/slow', base + '/work']) {
      await m.run(`StillChrome.activate(gBrowser.tabs.find(t=>t.linkedBrowser.currentURI.spec === arguments[0]));`, [url]);
      await until(() => m.run(`const t=gBrowser.selectedTab; return !t.hasAttribute('pending') && !t.hasAttribute('busy') && !StillChrome.state.strip && gBrowser.tabpanels.querySelector('.deck-selected')?.id===t.linkedPanel;`), 'Restored slot failed to display');
    }
    console.log('PASS: real restart retains page identities and switching wakes restored slots');
    // Starts that were cut off (power, a kill) must never keep Still closed.
    await session.stop(); session = null;
    session = await launch({ profile, headless: true, prefs: { 'toolkit.startup.recent_crashes': 9, 'toolkit.startup.last_success': 1 } }); m = session.marionette;
    await m.chrome();
    await until(() => m.run('return !!window.StillChrome?.state.restored;'), 'Still does not open after starts that were cut off');
    assert.equal(await m.run('return Services.appinfo.inSafeMode;'), false);
    console.log('PASS: Still opens after many starts that were cut off');
    // Every way home leads to Still's own start page, never to Firefox's.
    for (const go of ['BrowserCommands.home();', 'gBrowser.selectedTab = gBrowser.addTrustedTab("about:newtab");', 'gBrowser.selectedTab = gBrowser.addTrustedTab("about:home");']) {
      await m.run('gBrowser.selectedTab = gBrowser.addTrustedTab(arguments[0]);', [base + '/work']);
      await until(() => m.run('return gBrowser.selectedBrowser.currentURI.spec === arguments[0] && !gBrowser.selectedTab.hasAttribute("busy");', [base + '/work']), 'The page before it did not open');
      await m.run(go);
      await until(() => m.run('return /^moz-extension:.*newtab\\.html$/.test(gBrowser.selectedBrowser.documentURI?.spec) && !gBrowser.selectedTab.hasAttribute("busy");'), `${go} did not lead to the start page`);
    }
    console.log("PASS: Alt+Home and Firefox's own addresses open Still's start page");
  } finally {
    releaseSlow();
    if (session) await session.stop();
    fs.rmSync(profile, { recursive: true, force: true });
    server.closeAllConnections(); server.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

// Fast JavaScript only for known sites (StillJit.sys.mjs), in a fresh
// profile with local test sites (127.0.0.x are separate sites):
// a new site runs without the JIT, a site visited on two days gets it, a
// frame is judged by its own site, the site panel switches it both ways,
// and Firefox's spare processes are still used.
const assert = require('node:assert/strict');
const http = require('node:http');
const { launch } = require('./session');

let PORT = 0; // a free one, chosen below
const NEW = '127.0.0.2';
const KNOWN = '127.0.0.3';
const url = (host, query = '') => `http://${host}:${PORT}/${query}`;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, label, timeout = 20000) {
  const end = Date.now() + timeout;
  for (;;) {
    let value;
    try { value = await check(); } catch {}
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out: ${label}`);
    await wait(250);
  }
}

// Page side: does this document have the JIT? WebAssembly needs it.
const PAGE = `let x = 0; const t0 = performance.now(); for (let i = 0; i < 5e6; i++) x = (x + i * 7) % 1000003;
  return { jit: typeof WebAssembly === 'object', ms: Math.round(performance.now() - t0) };`;
const JIT = 'ChromeUtils.importESModule("resource://still/StillJit.sys.mjs").StillJit';
const PANEL = `const panel = document.querySelector('.utility-panel');
  const row = panel && !panel.hidden && [...panel.querySelectorAll('.permission-setting')]
    .find((item) => item.querySelector('strong')?.textContent === 'Fast JavaScript');
  return row ? { note: row.querySelector('small').textContent, button: row.querySelector('button').textContent } : null;`;
// Browser side: the kind of process the selected page runs in, once loaded.
const KIND = `const b = gBrowser.selectedBrowser; const type = b.browsingContext.currentWindowGlobal?.domProcess?.remoteType || '';
  return b.currentURI.spec.startsWith('http') && !b.webProgress.isLoadingDocument ? (type.includes('disableJit=1') ? 'none' : 'jit') : '';`;
const CLICK = `[...document.querySelectorAll('.utility-panel .permission-setting')]
  .find((item) => item.querySelector('strong')?.textContent === 'Fast JavaScript').querySelector('button').click(); return true;`;

async function main() {
  const answer = (request, response) => {
    response.setHeader('content-type', 'text/html');
    const frame = /frame=([\d.]+)/.exec(request.url);
    response.end(frame ? `<title>top</title><iframe src="http://${frame[1]}:${PORT}/inner"></iframe>` : '<title>page</title>page');
  };
  // Only on this computer's own test addresses, on whatever port is free.
  const servers = [];
  for (const host of [NEW, KNOWN]) {
    const server = http.createServer(answer);
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(PORT, host, resolve); });
    PORT = server.address().port;
    servers.push(server);
  }
  let session;
  try {
    session = await launch({ headless: true, prefs: { 'dom.security.https_only_mode': false, 'network.lna.blocking': false, 'still.security.jit': 'familiar' } });
    const m = session.marionette;
    const visit = async (target) => { await m.content(); await m.send('WebDriver:Navigate', { url: target }); return m.run(PAGE); };
    const inFrame = async () => {
      const frame = await until(() => m.send('WebDriver:FindElement', { using: 'css selector', value: 'iframe' }), 'frame');
      await m.send('WebDriver:SwitchToFrame', { element: frame.value });
      const result = await until(async () => (await m.run('return document.readyState')) === 'complete' && m.run(PAGE), 'frame loaded');
      await m.send('WebDriver:SwitchToParentFrame', {});
      return result;
    };

    await m.chrome();
    await until(() => m.run(`return ${JIT}.started;`), 'Still answers Firefox for the JIT');
    assert.equal(await m.run('return Services.prefs.getStringPref("still.security.jit");'), 'familiar');

    const fresh = await visit(url(NEW));
    assert.equal(fresh.jit, false, 'a new site runs without the JIT');
    console.log(`new site: no JIT (loop ${fresh.ms} ms)`);

    // Two visits on different days make a site known.
    await m.chrome();
    await m.runAsync(`const done = arguments[arguments.length - 1];
      const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs");
      PlacesUtils.history.insert({ url: ${JSON.stringify(url(KNOWN, 'old'))}, visits: [
        { date: new Date(Date.now() - 3 * 86400000), transition: PlacesUtils.history.TRANSITIONS.LINK },
        { date: new Date(Date.now() - 86400000), transition: PlacesUtils.history.TRANSITIONS.LINK }] })
        .then(() => ${JIT}.refresh()).then(() => done(true), (error) => done(String(error)));`);
    assert.equal(await m.run(`return ${JIT}.sites.has(${JSON.stringify(KNOWN)});`), true, 'known site from history');
    const known = await visit(url(KNOWN));
    assert.equal(known.jit, true, 'a known site keeps the JIT');
    console.log(`known site: JIT (loop ${known.ms} ms, ${Math.round(fresh.ms / Math.max(known.ms, 1))}x faster)`);

    // Frames: each judged by its own site.
    await visit(url(KNOWN, `?frame=${NEW}`));
    assert.equal((await inFrame()).jit, false, 'a new site framed by a known one runs without the JIT');
    await visit(url(NEW, `?frame=${KNOWN}`));
    assert.equal((await inFrame()).jit, true, 'a known site framed by a new one keeps the JIT');
    console.log('frames: judged by their own site');

    // Site panel: on for one site, then back to automatic.
    await visit(url(NEW));
    await m.chrome();
    await m.run('window.StillChrome.showSitePanel(); return true;');
    const entries = await m.run('return gBrowser.selectedBrowser.browsingContext.sessionHistory.count;');
    let row = await until(() => m.run(PANEL), 'Fast JavaScript row');
    assert.equal(row.button, 'Turn on');
    assert.match(row.note, /new site/);
    await m.run(CLICK);
    await until(async () => (await m.run(KIND)) === 'jit', 'page loaded again with the JIT');
    row = await until(() => m.run(PANEL), 'Fast JavaScript row after turning on');
    assert.equal(row.button, 'Turn off');
    assert.match(row.note, /you turned it on/);
    await m.run(CLICK);
    await until(async () => (await m.run(KIND)) === 'none', 'page loaded again without the JIT');
    assert.equal(await m.run(`return Services.perms.testExactPermissionFromPrincipal(
      Services.scriptSecurityManager.createContentPrincipalFromOrigin("https://${NEW}"), "still-jit");`), 0, 'back to automatic, no choice left behind');
    assert.equal(await m.run('return gBrowser.selectedBrowser.browsingContext.sessionHistory.count;'), entries, 'no extra history entries');
    console.log('site panel: turns the JIT on and off for one site, history unchanged');

    // Known sites still get Firefox's ready spare processes.
    const kinds = await until(async () => { const list = await m.run('return ChromeUtils.getAllDOMProcesses().map((p) => p.remoteType);'); return list.includes('prealloc') && list; }, 'spare process', 15000);
    assert.ok(kinds.some((kind) => kind === `webIsolated=http://${KNOWN}`), 'known site in a normal process');
    assert.ok(kinds.some((kind) => kind?.startsWith(`webIsolated=http://${NEW}`) && kind.includes('disableJit=1')), 'new site in a no-JIT process');
    console.log(`processes: ${kinds.filter(Boolean).join(', ')}`);

    console.log('PASS: Fast JavaScript only for known sites');
  } finally {
    if (session) await session.stop();
    for (const server of servers) server.close();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });

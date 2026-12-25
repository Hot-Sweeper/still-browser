// Run alone. Only the test runtime uses this port. Never stop the user's search service.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { install, testRuntime } = require('../install-runtime');
const { launch } = require('./session');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function main() {
  const dir = path.join(install(testRuntime), 'still-chrome');
  // Without its engine Still never looks after the service at all, and nothing here means anything.
  const engine = path.join(dir, 'searxng', process.platform === 'win32' ? 'searxng-sidecar.exe' : 'searxng-sidecar');
  assert.ok(fs.existsSync(engine), 'Still Search is not built in this checkout (build/searxng-sidecar): run node scripts/build-searxng.js, or link the folder of a checkout that has it');
  const originals = new Map();
  let checks = 0, iconAsks = 0, session;
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/search?')) {
      res.writeHead(503);
      res.end();
      return;
    }
    if (req.url.startsWith('/__still_searxng_health?')) checks++;
    if (req.url.startsWith('/favicon_proxy')) iconAsks++;
    res.end('still-searxng-ok');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    for (const name of ['StillShared.sys.mjs', 'extension/newtab.js', 'extension/manifest.json']) {
      const file = path.join(dir, name);
      const source = fs.readFileSync(file, 'utf8');
      originals.set(file, source);
      // Exercise more than three successful probes, then pause the timer
      // so only a real results request can bring the service back.
      fs.writeFileSync(file, source.replaceAll('48230', String(port)).replace(
        'lazy.setInterval(() => checkSearch(), 15000);',
        'let probes = 0; lazy.setInterval(() => { if (++probes <= 3) checkSearch(); }, 1500);'));
    }
    session = await launch({ headless: true, cleanup: true });
    const m = session.marionette;
    await m.chrome();
    for (let i = 0; i < 60 && checks < 4; i++) await wait(250);
    console.log('Healthy reuse checks', checks);
    assert.ok(checks >= 4);
    // A profile from before, whose service asked an icon service for every site in the results.
    const settings = path.join(session.profileDir, 'still-search', 'settings.yml');
    const secret = 'ab'.repeat(32);
    fs.mkdirSync(path.dirname(settings), { recursive: true });
    fs.writeFileSync(settings, `search:\n  favicon_resolver: "duckduckgo"\nserver:\n  secret_key: "${secret}"\n`);
    const icons = await m.runAsync(`const done = arguments[0]; (async () => {
      await PlacesUtils.history.insert({ url: 'https://known.example/', visits: [{ date: new Date() }] });
      await PlacesUtils.favicons.setFaviconForPage(Services.io.newURI('https://known.example/'), Services.io.newURI('https://known.example/icon.svg'), Services.io.newURI('data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>'), 0, false);
      const { StillShared } = ChromeUtils.importESModule('resource://still/StillShared.sys.mjs');
      return Object.keys(await StillShared.faviconsFor(['https://known.example/', 'https://known.example/other', 'https://never.example/']));
    })().then(done, (error) => done(String(error)));`);
    assert.deepEqual([icons, iconAsks], [['https://known.example/', 'https://known.example/other'], 0], 'icons come from the browser itself, and nobody is asked for one');
    await m.run(`gBrowser.selectedBrowser.fixupAndLoadURIString(
      window.BROWSER_NEW_TAB_URL + "?q=artificial+analysis",
      {triggeringPrincipal:Services.scriptSecurityManager.getSystemPrincipal()})`);
    await wait(1200);
    await m.content();
    assert.match(await m.run('return document.querySelector("#results").innerText'), /Still Search is not responding/);
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    await m.run('document.querySelector("#results .notice button").click()');
    let count = 0;
    for (let i = 0; i < 60 && !count; i++) {
      await wait(250);
      count = await m.run('return document.querySelectorAll("#results a.result").length');
    }
    console.log('Results after outage', count, await m.run('return document.location.pathname'));
    assert.ok(count > 0);
    const now = fs.readFileSync(settings, 'utf8');
    assert.match(now, /favicon_resolver: ""/, 'an old profile stops asking the icon service');
    assert.ok(now.includes(secret), 'and keeps the rest');
  } finally {
    server.close();
    for (const [file, source] of originals) fs.writeFileSync(file, source);
    await session?.stop();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

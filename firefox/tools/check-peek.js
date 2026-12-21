// Peek, reading progress and link preconnect, in an isolated profile.
// Shift+click opens a link in a card over the slot; Esc closes it; "Open in
// slot" moves the page into a slot, the card staying until the slot has it.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { launch } = require('./session');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const out = path.join(__dirname, '..', '.local', 'checks');

async function until(check, label, timeout = 8000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await check()) return;
    await wait(100);
  }
  throw new Error(`Timed out: ${label}`);
}

async function main() {
  fs.mkdirSync(out, { recursive: true });
  const filler = Array.from({ length: 80 }, (_, i) => `<p>Paragraph ${i + 1}. Calm text to scroll through.</p>`).join('');
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    if (req.url.startsWith('/target')) {
      res.end(`<!doctype html><title>Peeked page</title><body style="margin:0;font:20px sans-serif;background:#f4efe6">
        <h1 style="padding:40px">Peeked page</h1><input id=box value=kept><script>window.loadedAt = performance.timeOrigin;
        document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && window.trapEsc) e.preventDefault(); });</script>${filler}</body>`);
      return;
    }
    res.end(`<!doctype html><title>Article</title><body style="margin:0;font:20px sans-serif;background:#1d2b3a;color:#eee">
      <h1 style="padding:40px">Article</h1><p><a id=go href="/target" style="font-size:40px;padding:40px;display:inline-block;color:#9cf">Peek me</a>
      <a id=far href="https://example.org/">Elsewhere</a></p>${filler}</body>`);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  let session;
  try {
    session = await launch({ headless: true, args: ['--width', '1400', '--height', '900'], prefs: { 'network.http.debug-observations': true } });
    const m = session.marionette;
    await m.chrome();
    await wait(1500);
    await m.run(`gBrowser.selectedBrowser.fixupAndLoadURIString(arguments[0], { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });`, [`${base}/`]);
    await until(async () => (await m.run('return gBrowser.selectedBrowser.contentTitle;')) === 'Article', 'article loads');
    const slotsBefore = await m.run('return gBrowser.tabs.filter((t) => !t.hidden).length;');

    // Shift+click the link with real input.
    await m.content();
    const link = (await m.send('WebDriver:FindElement', { using: 'css selector', value: '#go' })).value;
    const linkId = Object.values(link)[0];
    await m.send('WebDriver:PerformActions', { actions: [
      { type: 'key', id: 'kb', actions: [{ type: 'keyDown', value: '' }, { type: 'pause', duration: 0 }, { type: 'pause', duration: 0 }, { type: 'keyUp', value: '' }] },
      { type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [
        { type: 'pointerMove', origin: { 'element-6066-11e4-a52e-4f735466cecf': linkId }, x: 0, y: 0, duration: 0 },
        { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }] }
    ] });
    await m.send('WebDriver:ReleaseActions');
    await m.chrome();
    await until(async () => (await m.run('const b = document.querySelector(".peek-browser"); return b?.contentTitle;')) === 'Peeked page', 'peek loads the link');
    assert.equal(await m.run('return document.getElementById("still-peek").hidden;'), false, 'peek card shows');
    assert.equal(await m.run('return gBrowser.tabs.filter((t) => !t.hidden).length;'), slotsBefore, 'peek takes no slot');
    assert.equal(await m.run('return Services.wm.getEnumerator("navigator:browser").hasMoreElements() && [...Services.wm.getEnumerator("navigator:browser")].length;'), 1, 'no new window');
    await until(async () => (await m.run('return document.querySelector(".peek-title").textContent;')) === 'Peeked page', 'bar shows the title');
    await wait(500);
    fs.writeFileSync(path.join(out, 'peek-open.png'), Buffer.from(await m.screenshot(), 'base64'));

    // Esc inside the peeked page closes it, unless the page uses Esc itself.
    await m.run('document.querySelector(".peek-browser").focus();');
    const pressEscape = () => m.send('WebDriver:PerformActions', { actions: [{ type: 'key', id: 'kb', actions: [{ type: 'keyDown', value: '' }, { type: 'keyUp', value: '' }] }] })
      .then(() => m.send('WebDriver:ReleaseActions'));
    await pressEscape();
    await until(async () => await m.run('return document.getElementById("still-peek").hidden;'), 'Esc closes peek');
    assert.equal(await m.run('return document.querySelector(".peek-browser");'), null, 'peek browser removed');
    console.log('peek: shift+click opens, Esc closes');

    // Open again and move it into a slot: same document, no reload.
    await m.run(`window.openLinkIn(arguments[0], "window", { openerBrowser: gBrowser.selectedBrowser, triggeringPrincipal: Services.scriptSecurityManager.createContentPrincipal(Services.io.newURI(arguments[0]), {}) });`, [`${base}/target`]);
    await until(async () => (await m.run('return document.querySelector(".peek-browser")?.contentTitle;')) === 'Peeked page', 'peek again');
    await m.run('document.querySelector(".peek-open").click();');
    await until(async () => await m.run('return document.getElementById("still-peek").hidden;'), 'peek closes after open in slot');
    const after = await m.run(`return { slots: gBrowser.tabs.filter((t) => !t.hidden).length, url: gBrowser.selectedBrowser.currentURI.spec,
      title: gBrowser.selectedBrowser.contentTitle };`);
    assert.equal(after.slots, slotsBefore + 1, 'page took a new slot');
    assert.equal(after.url, `${base}/target`, 'slot shows the peeked page');
    assert.equal(after.title, 'Peeked page', 'slot has loaded the page when the card lets go');
    console.log('peek: open in slot hands the page to a new slot');

    // Reading progress: scroll the article slot and read its fill.
    await m.run('gBrowser.selectedTab = gBrowser.tabs[0];');
    await wait(400);
    await m.content();
    await m.run('window.scrollTo(0, (document.scrollingElement.scrollHeight - innerHeight) / 2);');
    await m.chrome();
    await until(async () => Number(await m.run(`return [...document.querySelectorAll("#still-chrome .slot:not(.empty)")][0]?.style.getPropertyValue("--read");`)) > 0.4, 'slot fills while reading');
    await m.run('document.querySelector("#still-reveal").dispatchEvent(new MouseEvent("mouseenter", { clientX: 300 }));');
    await wait(900);
    fs.writeFileSync(path.join(out, 'peek-progress.png'), Buffer.from(await m.screenshot(), 'base64'));
    await m.run('StillChrome.showSettings();');
    await until(async () => await m.run('return [...document.getElementById("still-pages").contentDocument.querySelectorAll(".st-settings-group h3")].some((h) => h.textContent === "Browsing");'), 'settings show Browsing');
    await wait(600);
    fs.writeFileSync(path.join(out, 'peek-settings.png'), Buffer.from(await m.screenshot(), 'base64'));
    await m.run('document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); StillChrome.queueRender();');
    console.log('progress:', await m.run(`return [...document.querySelectorAll("#still-chrome .slot:not(.empty)")][0].style.getPropertyValue("--read");`));

    // Preconnect: hovering a link to another site asks Firefox to connect.
    await m.run(`window.__pre = []; Services.obs.addObserver((s, t, d) => window.__pre.push(d), "speculative-connect-request");`);
    await m.content();
    await m.run('window.scrollTo(0, 0);');
    const far = Object.values((await m.send('WebDriver:FindElement', { using: 'css selector', value: '#far' })).value)[0];
    await m.send('WebDriver:PerformActions', { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [
      { type: 'pointerMove', origin: { 'element-6066-11e4-a52e-4f735466cecf': far }, x: 0, y: 0, duration: 0 }] }] });
    await m.chrome();
    await until(async () => (await m.run('return window.__pre.some((key) => key.includes("example.org:443"));')), 'hovering a link preconnects to its site', 4000);
    console.log('preconnect: hovering a link connects to its site');
  } finally {
    await session?.stop();
    server.close();
  }
}

main().then(() => console.log('Peek check passed.'), (error) => { console.error(error); process.exitCode = 1; });

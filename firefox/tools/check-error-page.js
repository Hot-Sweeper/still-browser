// Firefox's error pages in Still's look, in an isolated profile: a server
// answering 502 with nothing in it shows the themed page (not a blank one),
// with Still's mark in place of the fox, in light, in dark and in OLED black.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { launch } = require('./session');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const out = process.argv[2] || path.join(__dirname, '..', '.local', 'checks');

async function main() {
  fs.mkdirSync(out, { recursive: true });
  const server = http.createServer((request, response) => { response.writeHead(502, { 'Content-Length': 0 }); response.end(); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/`;
  const session = await launch({ headless: true, args: ['--width', '1400', '--height', '900'] });
  const m = session.marionette;
  const shot = async (name) => fs.writeFileSync(path.join(out, `${name}.png`), Buffer.from(await m.screenshot(), 'base64'));
  const inPage = async (script) => {
    await m.send('Marionette:SetContext', { value: 'content' });
    try { return await m.run(script); } finally { await m.send('Marionette:SetContext', { value: 'chrome' }); }
  };
  const look = () => inPage(`const card = document.querySelector("net-error-card")?.shadowRoot;
    const img = card?.querySelector(".img-container > img"); const title = card?.querySelector("#error-title");
    return { copy: card?.textContent, host: card?.querySelector("strong")?.textContent, uri: document.documentURI.split("?")[0], bg: getComputedStyle(document.body).backgroundColor,
      mark: img ? getComputedStyle(img).content : null, title: title ? getComputedStyle(title).color : null, words: title?.textContent };`);
  try {
    await m.chrome();
    await wait(1500);
    // The theme as a person picks it; pages and error pages follow it.
    await m.run(`StillChrome.applyTheme("light");
      gBrowser.selectedBrowser.fixupAndLoadURIString(arguments[0], { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });`, [url]);
    await wait(2500);
    let now = await look();
    assert.equal(now.uri, 'about:neterror', 'an empty 502 shows the error page, not a blank page');
    assert.match(now.mark, /still-error-mark\.svg/, 'Still\'s mark replaces the fox');
    assert.equal(now.bg, 'rgb(247, 247, 245)', 'light canvas from the start page');
    assert.equal(now.title, 'rgb(32, 34, 32)');
    await shot('error-page-light');

    await m.run('StillChrome.applyTheme("dark");');
    await wait(1500);
    now = await look();
    assert.equal(now.bg, 'rgb(17, 19, 18)', 'dark canvas from the start page');
    assert.equal(now.title, 'rgb(236, 238, 236)');
    await shot('error-page-dark');

    // A site that does not answer at all gets the same page.
    const closed = http.createServer();
    await new Promise((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const gone = `http://127.0.0.1:${closed.address().port}/`;
    await new Promise((resolve) => closed.close(resolve));
    await m.run(`gBrowser.selectedBrowser.fixupAndLoadURIString(arguments[0], { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });`, [gone]);
    await wait(2500);
    now = await look();
    assert.equal(now.uri, 'about:neterror');
    assert.match(now.mark, /still-error-mark\.svg/);
    assert.equal(now.bg, 'rgb(17, 19, 18)');
    assert.match(now.copy, /Still can[’']t connect to the server/);
    assert.match(now.copy, /Still is permitted to access the web/);
    assert.doesNotMatch(now.copy, /Firefox/);
    assert.equal(now.host, new URL(gone).host);
    await shot('error-page-refused');

    await m.run('StillChrome.applyTheme("oled");');
    await wait(1500);
    now = await look();
    assert.equal(now.bg, 'rgb(0, 0, 0)', 'black in OLED');
    assert.equal(now.title, 'rgb(236, 238, 236)', 'and its words stay readable');
    await shot('error-page-oled');
  } finally {
    await session.stop();
    server.close();
  }
}

main().then(() => console.log('Error page check passed.'), (error) => { console.error(error); process.exitCode = 1; });

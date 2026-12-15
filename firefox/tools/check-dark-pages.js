// Pages that follow the theme stay readable: a bright page is darkened and
// stays so; a page whose darkening leaves its text too faint (here text
// coloured inside @scope, which Dark Reader skips) goes back to how it normally looks,
// and stays so for the session; a page dark by itself is left alone.
const assert = require('node:assert/strict');
const http = require('node:http');
const { launch } = require('./session');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Each page reports in its title whether Dark Reader is on it, and its canvas.
const REPORT = `<script>setInterval(() => { document.title = (document.querySelector("style.darkreader") ? "dark" : "normal") + "|" + getComputedStyle(document.documentElement).backgroundColor; }, 150);</script>`;
const TEXT = '<p>Still keeps the pages you read calm and easy on the eyes, day and night, in every theme you pick.</p>'.repeat(12);

function server() {
  const pages = {
    '/bright': `<!doctype html><title>?</title><style>body { background: #fff; color: #222; font: 16px sans-serif }</style>${TEXT}${REPORT}`,
    // Text coloured inside @scope, which Dark Reader leaves as it is: dark
    // text on a darkened page.
    '/scoped': `<!doctype html><title>?</title><style>body { background: #fff; font: 16px sans-serif } @scope (body) { p { color: #1a1a1a } }</style>${TEXT}${REPORT}`,
    '/dark': `<!doctype html><title>?</title><style>body { background: #101010; color: #eee; font: 16px sans-serif }</style>${TEXT}${REPORT}`
  };
  const handler = (request, response) => {
    const url = new URL(request.url, 'http://x');
    const page = pages[url.pathname];
    if (!page) { response.writeHead(404).end(); return; }
    response.writeHead(200, { 'Content-Type': 'text/html' });
    response.end(page);
  };
  const s = http.createServer(handler);
  return new Promise((resolve) => s.listen(0, '127.0.0.1', () => resolve(s)));
}

async function main() {
  const site = await server();
  const port = site.address().port;
  const session = await launch({ headless: true, args: ['--width', '1200', '--height', '800'], prefs: {
    'network.dns.localDomains': 'bright-site.test,broken-site.test,dark-site.test',
    'dom.security.https_first': false, 'dom.security.https_only_mode': false, 'dom.security.https_first_schemeless': false,
    'still.theme': 'dark'
  } });
  const m = session.marionette;
  const open = async (url) => {
    await m.run('gBrowser.selectedBrowser.fixupAndLoadURIString(arguments[0], { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });', [url]);
  };
  const title = () => m.run('return gBrowser.selectedBrowser.contentTitle;');
  // The title after the page settled (the late check runs 1.5 s after load).
  const settled = async () => { await wait(3500); return title(); };
  try {
    await m.chrome();
    await m.run('StillChrome.applyTheme("dark");');
    await wait(1500);

    await open(`http://bright-site.test:${port}/bright`);
    assert.match(await settled(), /^dark\|/, 'a bright page is darkened and stays so');

    await open(`http://broken-site.test:${port}/scoped`);
    assert.equal(await settled(), 'normal|rgba(0, 0, 0, 0)', 'unreadable darkening goes back to the normal page');
    // Remembered: the same site does not try again this session.
    await open(`http://broken-site.test:${port}/scoped`);
    await wait(400);
    assert.match(await title(), /^normal\|/, 'not darkened at all on the next visit');
    assert.equal(await settled(), 'normal|rgba(0, 0, 0, 0)');

    await open(`http://dark-site.test:${port}/dark`);
    assert.equal(await settled(), 'normal|rgba(0, 0, 0, 0)', 'a dark page is left alone');

    // Other sites still darken.
    await open(`http://bright-site.test:${port}/bright`);
    assert.match(await settled(), /^dark\|/);
    console.log('PASS dark pages fall back when unreadable');
  } finally {
    await session.stop();
    site.close();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });

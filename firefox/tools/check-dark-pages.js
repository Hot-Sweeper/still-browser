// Pages that follow the theme stay readable: a bright page is darkened and
// stays so; a page whose darkening leaves its text too faint (here text
// coloured inside @scope, which Dark Reader skips) goes back to how it normally looks,
// and stays so for the session; a page dark by itself is left alone. And what
// Still fetches for a page to darken it never comes from this computer or the
// home network, not by a redirect either.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const vm = require('node:vm');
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

// The extension's own handler, asked as a page's script asks it.
async function fetches() {
  const asked = [];
  const local = http.createServer((request, response) => {
    asked.push(request.url);
    if (request.url === '/away') response.writeHead(302, { Location: '/search?q=anything' });
    response.end('body {}');
  });
  await new Promise((resolve) => local.listen(0, '127.0.0.1', resolve));
  const here = `http://127.0.0.1:${local.address().port}`;
  let handler;
  const wanted = [];
  // Everything else of the browser: there, and without an answer.
  const any = new Proxy(async () => ({}), { get: () => any });
  const browser = { action: any, permissions: any, scripting: any, storage: any, tabs: any, alarms: any, history: any,
    runtime: { onMessage: { addListener: (fn) => { handler = fn; } }, onInstalled: any, onStartup: any, getURL: (file) => `moz-extension://still/${file}` } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../extension/background.js'), 'utf8'), { browser, console, URL, navigator: { language: 'en' },
    // The language Still speaks stands in a file of its own (local-config.json), nobody's address.
    setTimeout, clearTimeout, setInterval() {}, fetch: (url, options) => { if (url === 'local-config.json') return Promise.resolve(Response.json({})); wanted.push(url); return url.startsWith(here) ? fetch(url, { redirect: options.redirect }) : Promise.reject(new Error('offline')); } });
  const ask = async (url, page = 'https://news.example/') => (await handler({ type: 'dark-pages-fetch', url }, { tab: { id: 1 }, url: page })) || null;
  try {
    for (const url of ['http://127.0.0.1:48230/search?q=x', 'http://127.1/x', 'https://2130706433/x', 'https://[::1]/x', 'https://192.168.1.1/x.css', 'https://100.100.1.2/x', 'https://localhost/x',
      'https://localhost./x', 'https://router/x', 'https://nas.local/x', 'https://box.lan/x', 'https://fritz.box/x', 'https://nas.fritz.box/x', 'https://ares.example.ts.net/x', 'file:///etc/passwd', 'not an address']) assert.equal(await ask(url), null, url);
    assert.deepEqual(wanted, [], 'nothing on this computer or the home network is asked for a website');
    await ask('https://cdn.example/site.css');
    assert.deepEqual(wanted, ['https://cdn.example/site.css'], 'other sites are');
    assert.equal((await ask(`${here}/own.css`, `${here}/`)).data.byteLength, 7, "a local page's own files are too");
    assert.equal(await ask(`${here}/away`, `${here}/`), null);
    assert.deepEqual(asked, ['/own.css', '/away'], 'a redirect is not followed');
  } finally { local.close(); }
}

async function main() {
  await fetches();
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

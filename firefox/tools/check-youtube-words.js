// Still's YouTube speaks Still's language, not the browser's, and shows nothing that leads nowhere:
// a page shaped like YouTube comes through a proxy of this check (nothing reaches the network), the
// real extension draws on it, and every word and name is read out in German. No download button.
//   node firefox/tools/check-youtube-words.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { launch } = require('./session');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const window = {};
require('node:vm').runInNewContext(fs.readFileSync(path.join(__dirname, '../../src/youtube-words.js'), 'utf8'), { window, navigator: {}, localStorage: { getItem: () => null } });
const { words } = window.__stillYouTubeWords;
const keys = new Set(Object.keys(words).filter((key) => words[key] !== key && !Object.values(words).includes(key)));
const ENGLISH = /\b(the|your|with|this|these|and|from|has|have|open|close|show|hide|could|not|without|again|page|next|every|views|ago)\b/i;

async function main() {
  const video = { videoRenderer: { videoId: 'abcdefghijk', title: { runs: [{ text: 'Ein Video' }] }, ownerText: { runs: [{ text: 'Kanal', navigationEndpoint: { browseEndpoint: { browseId: 'UC0000000000000000000000' }, commandMetadata: { webCommandMetadata: { url: '/@kanal' } } } }] }, viewCountText: { simpleText: '1.234.567 views' }, publishedTimeText: { simpleText: 'vor 2 Tagen' } } };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://www.youtube.com');
    res.setHeader('content-type', 'text/html');
    if (url.hostname !== 'www.youtube.com') { res.statusCode = 404; res.end(); return; }
    const data = url.pathname === '/results' ? { contents: { twoColumnSearchResultsRenderer: { primaryContents: { sectionListRenderer: { contents: [{ itemSectionRenderer: { contents: [video] } }] } } } } } : { contents: {} };
    res.end(`<!doctype html><html lang="de"><head><script>window.ytInitialData = ${JSON.stringify(data)};</script></head><body><ytd-app><ytd-page-manager>
      ${url.pathname === '/watch' ? '<ytd-watch-flexy><div id="movie_player"><video class="html5-main-video"></video></div><ytd-watch-metadata><div id="actions"><div id="top-level-buttons-computed"><button>Teilen</button><button>Speichern</button></div></div></ytd-watch-metadata></ytd-watch-flexy>' : ''}
    </ytd-page-manager></ytd-app></body></html>`);
  });
  server.on('connect', (req, socket) => socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const session = await launch({ headless: true, extension: true, prefs: { 'still.language': 'de', 'intl.accept_languages': 'en-US',
    'network.proxy.type': 1, 'network.proxy.http': '127.0.0.1', 'network.proxy.http_port': port, 'network.proxy.ssl': '127.0.0.1', 'network.proxy.ssl_port': port,
    'network.stricttransportsecurity.preloadlist': false, 'dom.security.https_only_mode': false, 'dom.security.https_first': false } });
  const m = session.marionette;
  const wrong = new Set(), read = new Set();
  const lines = async () => (await m.run(`
    const lines = [], walk = (root) => {
      for (const node of root.querySelectorAll("*")) {
        if (/^(script|style|title)$/i.test(node.localName) || node.closest("#channels label")) continue;
        for (const name of ["title", "aria-label", "placeholder", "alt"]) if (node.getAttribute(name)) lines.push(node.getAttribute(name));
        for (const child of node.childNodes) if (child.nodeType === 3 && child.data.trim()) lines.push(child.data.trim());
        if (node.shadowRoot) walk(node.shadowRoot);
      }
    };
    if (location.protocol === "moz-extension:") walk(document);
    else for (const node of document.querySelectorAll('[id^="still-youtube"]')) { walk({ querySelectorAll: () => [node, ...node.querySelectorAll("*")] }); }
    return lines;`)).map((line) => line.replaceAll('\u00a0', ' '));
  const look = async (where, expected) => {
    const found = await lines();
    for (const line of new Set(found)) { read.add(line); if (keys.has(line) || ENGLISH.test(line)) wrong.add(`${where}: ${line}`); }
    for (const line of expected) assert.ok(found.includes(line), `${where} does not say ${line}: ${JSON.stringify(found.slice(0, 60))}`);
  };
  const go = async (url) => { await m.send('WebDriver:Navigate', { url }); await wait(1500); };
  try {
    await m.chrome();
    await wait(2500);
    const manage = await m.run('return WebExtensionPolicy.getByID("still-prototype@tim.local").getURL("manage.html");');
    await m.content();
    await go('http://www.youtube.com/');
    assert.equal(await m.run('return navigator.language;'), 'en-US');
    await look('home', ['Ausgewählt', 'Auf YouTube suchen', 'Später ansehen', 'Quellen verwalten']);
    assert.equal(await m.run('return localStorage.getItem("still-youtube-language");'), 'de', 'the next page is drawn in it from the start');
    for (const mode of ['subscriptions', 'history', 'music', 'normal']) {
      await m.run(`document.querySelector('#still-youtube-home .still-feed-mode [data-mode="${mode}"]').click();`);
      await wait(700);
      await look(`home, ${mode}`, []);
    }
    await go('http://www.youtube.com/results?search_query=katze');
    await look('search', ['Ergebnisse für „katze“', '1 Video', '1,2 Mio. Aufrufe · vor 2 Tagen']);
    await go('http://www.youtube.com/@kanal/videos');
    await look('channel', ['Startseite', 'Abonnieren']);
    await go('http://www.youtube.com/watch?v=abcdefghijk');
    await look('watch', ['Player Lab', 'Höhe des Videos', 'Zurücksetzen']);
    assert.deepEqual(await m.run('return [!!document.querySelector("#still-youtube-player-lab"), !!document.querySelector("#still-youtube-download-host")];'), [true, false], 'Player Lab stands there, a download button nobody answers does not');
    assert.equal(await m.run('return document.querySelector("#still-youtube-player-lab").parentElement.id;'), 'top-level-buttons-computed');
    await m.chrome();
    await m.run('gBrowser.selectedBrowser.fixupAndLoadURIString(arguments[0], { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });', [manage]);
    await wait(1500);
    await m.content();
    await look('manage', ['Quellen verwalten', 'Kanäle suchen']);
  } finally { await session.stop(); server.close(); server.closeAllConnections(); }
  assert.deepEqual([...wrong], []);
  console.log(`German YouTube: ${read.size} lines read, none in English, and no download button`);
}
main().catch((error) => { console.error(error); process.exitCode = 1; });

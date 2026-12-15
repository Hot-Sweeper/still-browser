// Still's security baseline (firefox/SECURITY.md), in a fresh profile:
// the engine matches the installed Firefox, the hardened defaults and Strict
// tracking protection are active, plain HTTP pages are stopped, and the site
// panel turns tracking protection off and on for one site.
// Needs the network. STILL_TEST_UBLOCK=1 also installs uBlock Origin from
// addons.mozilla.org and opens its controls from the site panel.
const assert = require('node:assert/strict');
const { launch } = require('./session');
const { engineBuild, sourceRuntime, testRuntime } = require('../install-runtime');
const UBLOCK = 'uBlock0@raymondhill.net';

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

const EXPECTED = {
  'browser.contentblocking.category': 'strict',
  'privacy.trackingprotection.enabled': true,
  'privacy.trackingprotection.socialtracking.enabled': true,
  'privacy.trackingprotection.cryptomining.enabled': true,
  'privacy.trackingprotection.fingerprinting.enabled': true,
  'network.cookie.cookieBehavior': 5,
  'dom.security.https_only_mode': true,
  'network.trr.mode': 5,
  'media.peerconnection.ice.default_address_only': true,
  'pdfjs.enableScripting': false,
  'network.lna.blocking': true,
  'network.lna.block_trackers': true,
  'network.lna.block_insecure_contexts': true,
  'network.http.referer.XOriginTrimmingPolicy': 2,
  'browser.region.update.enabled': false,
  'network.captive-portal-service.enabled': false,
  'network.connectivity-service.enabled': false,
  'security.pki.crlite_mode': 2,
  'browser.safebrowsing.malware.enabled': true,
  'browser.safebrowsing.phishing.enabled': true,
  'toolkit.telemetry.enabled': false,
  'datareporting.healthreport.uploadEnabled': false,
  'still.security.jit': 'familiar'
};

const PANEL = `const panel = document.querySelector('.utility-panel');
  return panel && !panel.hidden ? [...panel.querySelectorAll('.permission-setting')].map((row) => ({
    title: row.querySelector('strong')?.textContent, note: row.querySelector('small')?.textContent,
    button: row.querySelector('button')?.textContent })) : null;`;
const CLICK = (title) => `const row = [...document.querySelectorAll('.utility-panel .permission-setting')]
  .find((item) => item.querySelector('strong')?.textContent === ${JSON.stringify(title)});
  row.querySelector('button').click(); return true;`;

async function main() {
  const blocker = process.env.STILL_TEST_UBLOCK === '1';
  let session;
  try {
    // Marionette's own test prefs would hide Firefox's real defaults.
    session = await launch({ headless: true, args: ['--width', '1400', '--height', '900'], prefs: { 'remote.prefs.recommended': false, 'still.security.jit': 'familiar' } });
    const m = session.marionette;

    assert.equal(engineBuild(testRuntime), engineBuild(sourceRuntime), 'Still runs an older Firefox than the one installed');
    console.log(`engine: ${engineBuild(testRuntime)}`);

    await m.chrome();
    await until(() => m.run('return Services.prefs.getStringPref("browser.contentblocking.category", "") === "strict"'), 'Strict tracking protection');
    const prefs = await m.run(`const out = {};
      for (const name of ${JSON.stringify(Object.keys(EXPECTED))}) {
        const type = Services.prefs.getPrefType(name);
        out[name] = type === 32 ? Services.prefs.getStringPref(name) : type === 64 ? Services.prefs.getIntPref(name) : type === 128 ? Services.prefs.getBoolPref(name) : null;
      }
      out.fission = Services.appinfo.fissionAutostart;
      out.sandbox = Services.prefs.getIntPref("security.sandbox.content.level", 0);
      return out;`);
    for (const [name, value] of Object.entries(EXPECTED)) assert.equal(prefs[name], value, name);
    assert.equal(prefs.fission, true, 'every site in its own process');
    assert.ok(prefs.sandbox >= 4, `content sandbox level ${prefs.sandbox}`);
    console.log(`prefs: ${Object.keys(EXPECTED).length} hardened defaults, site isolation on, sandbox level ${prefs.sandbox}`);

    // Plain HTTP: Firefox's HTTPS-Only notice instead of the page.
    await m.content();
    await m.send('WebDriver:Navigate', { url: 'http://neverssl.com/' }).catch(() => {});
    await until(() => m.run('return document.documentURI.startsWith("about:httpsonlyerror")'), 'HTTPS-Only notice for a plain HTTP site');
    console.log('http: plain HTTP stopped with the HTTPS-Only notice');

    // Site panel: tracking protection off for one site, then on again.
    await m.send('WebDriver:Navigate', { url: 'https://example.com/' });
    await m.chrome();
    await m.run('window.StillChrome.showSitePanel(); return true;');
    let rows = await until(() => m.run(PANEL), 'site panel');
    assert.equal(rows[0].title, 'Tracking protection');
    assert.equal(rows[0].button, 'Turn off');
    const allowed = 'return ChromeUtils.importESModule("resource://gre/modules/ContentBlockingAllowList.sys.mjs").ContentBlockingAllowList.includes(gBrowser.selectedBrowser);';
    await m.run(CLICK('Tracking protection'));
    await until(() => m.run(allowed), 'site added to the allow list');
    rows = await until(() => m.run(PANEL), 'site panel after turning off');
    assert.equal(rows[0].button, 'Turn on');
    await m.run(CLICK('Tracking protection'));
    await until(async () => !(await m.run(allowed)), 'site removed from the allow list');
    console.log('site panel: tracking protection turns off and on for one site');

    if (blocker) {
      await until(() => m.runAsync(`const done = arguments[arguments.length - 1];
        const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
        AddonManager.getAddonByID(${JSON.stringify(UBLOCK)}).then((addon) => done(Boolean(addon?.isActive)), () => done(false));`), 'uBlock Origin installed', 90000);
      await m.run('window.StillChrome.showSitePanel(); return true;');
      rows = await until(async () => { const list = await m.run(PANEL); return list?.some((item) => item.title === 'Ad blocker') && list; }, 'ad blocker row');
      await m.run(CLICK('Ad blocker'));
      const url = await until(() => m.run('const b = window.StillChrome.state && document.querySelector("#still-peek:not([hidden]) browser"); const u = b?.currentURI?.spec || ""; return u.includes("popup-fenix.html") && b.contentTitle ? u : "";'), 'uBlock Origin controls in the peek card', 20000);
      console.log(`ad blocker: uBlock Origin active, controls open in the peek card (${url.replace(/^moz-extension:\/\/[^/]+/, 'moz-extension://...')})`);
    }

    console.log('PASS: security baseline');
  } finally {
    if (session) await session.stop();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });

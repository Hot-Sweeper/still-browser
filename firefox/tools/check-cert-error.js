// A deliberately untrusted loopback server. Exceptions stay in the disposable test profile.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const { execFileSync } = require('node:child_process');
const { launch } = require('./session');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function main() {
  const out = process.argv[2] || fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'still-cert-'));
  fs.mkdirSync(out, { recursive: true });
  const temp = fs.mkdtempSync(path.join(out, 'tls-'));
  const key = path.join(temp, 'key.pem'), cert = path.join(temp, 'cert.pem');
  let server, session;
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
      '-subj', '/CN=other.test', '-keyout', key, '-out', cert], { stdio: 'ignore' });
    server = https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) },
      (_, res) => res.end('Local test reached'));
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    session = await launch({
      headless: true, args: ['--width', '1040', '--height', '760'],
      prefs: { 'network.dns.localDomains': 'still-warning.dev,still-warning.test', 'still.theme': 'oled' },
    });
    const m = session.marionette;
    await m.chrome();
    await wait(1800);
    // .dev is HSTS preloaded. Only this test profile resolves the host locally.
    const host = 'still-warning.dev:' + server.address().port;
    await m.run(`gBrowser.selectedBrowser.fixupAndLoadURIString(arguments[0], {
      triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal()
    })`, ['https://' + host]);
    await wait(2600);
    await m.content();
    const card = 'const c=document.querySelector("net-error-card").shadowRoot;';
    const shot = async name => {
      await m.chrome();
      fs.writeFileSync(path.join(out, name + '.png'), Buffer.from(await m.screenshot(), 'base64'));
      await m.content();
    };
    const read = expr => m.run(card + 'return ' + expr);
    assert.match(await read('document.documentURI'), /^about:certerror/);
    assert.equal(await read('c.querySelector("#error-title").textContent'), 'Connection blocked');
    assert.equal(await read('c.querySelector("#error-intro strong").textContent'), host);
    assert.equal(await read('c.querySelector("#badStsCertExplanation").textContent'),
      host + ' requires a secure connection (HSTS). You can’t add an exception.');
    assert.equal(await read('c.querySelector("#returnButton").textContent'), 'Go back');
    await shot('warning');
    await m.run(card + 'c.querySelector("#advanced-button").click()');
    await wait(800);
    await shot('details');
    const details = await read('c.querySelector(".advanced-container").innerText');
    assert.equal(await read('c.querySelector("#exception-button")'), null);
    assert.match(details, /Certificate details/);
    assert.match(details, /View the site.s certificate/i);
    assert.match(details, /MOZILLA_PKIX_ERROR_SELF_SIGNED_CERT/);
    assert.doesNotMatch(details, /Accept the Risk|Firefox/i);
    await m.chrome();
    await m.run('StillChrome.applyTheme("light")');
    await m.send('WebDriver:SetWindowRect',{width:390,height:760});
    await wait(900);
    await shot('narrow');
    assert.ok(await read('document.documentElement.scrollWidth <= innerWidth'));
    assert.equal(await read('c.querySelector("#advanced-button").textContent'), 'Hide details');
    await m.run(card + 'c.querySelector("#advanced-button").click()');
    await wait(500);
    assert.equal(await read('c.querySelector("#advanced-button").textContent'), 'Show details');
    // Same certificate, ordinary host. Exercise the native delay and reload.
    await m.chrome();
    await m.run(`gBrowser.selectedBrowser.fixupAndLoadURIString(arguments[0], {
      triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal()
    })`, ['https://still-warning.test:' + server.address().port]);
    await wait(2400);
    await m.content();
    await m.run(card + 'c.querySelector("#advanced-button").click()');
    await wait(250);
    const button = 'c.querySelector("#exception-button")';
    assert.equal(await read(button + '.disabled'), true);
    assert.equal(await read(button + '.textContent'), 'Connect anyway (risky)');
    await m.run(card + button + '.scrollIntoView({block:"center"})');
    await wait(2400);
    assert.equal(await read(button + '.disabled'), false);
    await shot('connect');
    await m.run(card + button + '.click()');
    await wait(1800);
    assert.match(await m.run('return document.body.innerText'), /Local test reached/);
    console.log('HSTS block, details, narrow layout, exception delay and connection passed.');
  } finally {
    fs.rmSync(temp, { recursive: true });
    server?.close();
    await session?.stop();
  }
}

main().catch(e => { console.error(e); process.exitCode = 1; });

// Still's sync hub (StillSync.sys.mjs), in an isolated profile with a fake
// phone: pairing (one-time, expiring codes), the tailnet identity check,
// device secrets, sealed logins and cookies, bookmarks both ways with the
// newer edit winning, history with the device it came from, acks, and
// revoking. No real data, tailnet or `tailscale serve` is touched.
const assert = require('node:assert/strict');
const http = require('node:http');
const { webcrypto } = require('node:crypto');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { subtle } = webcrypto;
const getRandomValues = (array) => webcrypto.getRandomValues(array);
const { launch } = require('./session');

const LOGIN = 'owner@example.test';
const enc = new TextEncoder();
const b64 = (bytes) => Buffer.from(bytes).toString('base64url');
const unb64 = (text) => new Uint8Array(Buffer.from(text, 'base64url'));

function request(port, method, path, { body, login = LOGIN, auth } = {}) {
  const payload = body === undefined ? '' : JSON.stringify(body);
  const headers = { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) };
  if (login) headers['Tailscale-User-Login'] = login;
  if (auth) headers.Authorization = `Bearer ${auth}`;
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const raw = Buffer.concat(chunks);
        const json = /json/.test(res.headers['content-type'] || '');
        resolve({ status: res.statusCode, body: json && raw.length ? JSON.parse(raw.toString()) : null, raw });
      });
    });
    req.on('error', reject);
    req.end(payload);
  });
}

async function main() {
  const session = await launch({ headless: true, prefs: { 'still.sync.testLogin': LOGIN, 'still.sync.noServe': true, 'still.sync.name': 'Test Desk' } });
  const m = session.marionette;
  await m.send('Marionette:SetContext', { value: 'chrome' });
  const chrome = (body) => m.runAsync(`const done = arguments[arguments.length - 1];
    const { StillSync } = ChromeUtils.importESModule("resource://still/StillSync.sys.mjs");
    const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs");
    (async () => { ${body} })().then(done, (e) => done({ error: String(e), stack: e.stack }));`);
  const ok = async (body) => {
    const result = await chrome(body);
    if (result && result.error) throw new Error(`${result.error}\n${result.stack}`);
    return result;
  };
  try {
    // Pairing.
    const pairing = await ok('return await StillSync.beginPairing();');
    assert.match(pairing.uri, /^still-pair:\?/);
    const params = new URLSearchParams(pairing.uri.slice('still-pair:?'.length));
    const port = await m.run('return Services.prefs.getIntPref("still.sync.port");');
    assert.equal((await request(port, 'GET', '/v1/hello', { login: null })).status, 403, 'no tailnet identity is refused');
    assert.equal((await request(port, 'GET', '/v1/hello', { login: 'someone@else.test' })).status, 403, 'another tailnet user is refused');
    const hello = await request(port, 'GET', '/v1/hello');
    assert.equal(hello.status, 200);
    assert.equal(hello.body.name, 'Test Desk');

    const phone = await subtle.generateKey({ name: 'X25519' }, true, ['deriveBits']);
    const phonePublic = b64(new Uint8Array(await subtle.exportKey('raw', phone.publicKey)));
    assert.equal((await request(port, 'POST', '/v1/pair', { body: { code: 'wrong', publicKey: phonePublic } })).status, 410);
    const paired = await request(port, 'POST', '/v1/pair', { body: { code: params.get('c'), name: 'Test Phone', model: 'Pixel', publicKey: phonePublic } });
    assert.equal(paired.status, 200, JSON.stringify(paired.body));
    assert.equal(paired.body.desktop.publicKey, params.get('k'), 'the hub key matches the QR code');
    assert.equal((await request(port, 'POST', '/v1/pair', { body: { code: params.get('c'), publicKey: phonePublic } })).status, 410, 'a code works once');
    const auth = `${paired.body.device}.${paired.body.secret}`;
    assert.equal((await request(port, 'POST', '/v1/sync', { body: { protocol: 1 }, auth: `${paired.body.device}.nope` })).status, 401);

    // The phone's sealing key.
    const desk = await subtle.importKey('raw', unb64(paired.body.desktop.publicKey), { name: 'X25519' }, false, []);
    const shared = await subtle.deriveBits({ name: 'X25519', public: desk }, phone.privateKey, 256);
    const base = await subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
    const key = await subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: enc.encode('still-sync-v1'), info: enc.encode(paired.body.device) }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    const seal = async (collection, value) => {
      const iv = getRandomValues(new Uint8Array(12));
      const data = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(collection) }, key, enc.encode(JSON.stringify(value)));
      return `${b64(iv)}.${b64(new Uint8Array(data))}`;
    };
    const open = async (collection, sealed) => {
      const [iv, data] = sealed.split('.');
      return JSON.parse(Buffer.from(await subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv), additionalData: enc.encode(collection) }, key, unb64(data))).toString());
    };
    const sync = async (body = {}) => {
      const res = await request(port, 'POST', '/v1/sync', { body: { protocol: 1, ...body }, auth });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      const out = res.body;
      out.logins = await open('logins', out.logins.sealed);
      out.cookies = await open('cookies', out.cookies.sealed);
      const ack = await request(port, 'POST', '/v1/ack', { body: { syncId: out.syncId }, auth });
      assert.equal(ack.status, 200);
      return out;
    };

    // Desktop data.
    await ok(`
      await PlacesUtils.bookmarks.insert({ guid: "deskbookmrk1", parentGuid: PlacesUtils.bookmarks.toolbarGuid, url: "https://desk.example/", title: "Desk" });
      const info = Cc["@mozilla.org/login-manager/loginInfo;1"].createInstance(Ci.nsILoginInfo);
      info.init("https://desk.example", "https://desk.example", null, "me", "desk-secret", "user", "pass");
      await Services.logins.addLoginAsync(info);
      Services.cookies.add("desk.example", "/", "sid", "desk-cookie", true, true, false, Date.now() + 86400000, {}, Ci.nsICookie.SAMESITE_LAX, Ci.nsICookie.SCHEME_HTTPS, false);
      await PlacesUtils.history.insert({ url: "https://desk.example/read", title: "Desk read", visits: [{ date: new Date() }] });
    `);

    const first = await sync();
    assert.ok(first.bookmarks.changes.some((b) => b.guid === 'deskbookmrk1' && b.url === 'https://desk.example/'), 'desktop bookmark reaches the phone');
    assert.ok(first.bookmarks.changes.some((b) => b.guid === 'toolbar_____' && b.children.includes('deskbookmrk1')), 'with its folder order');
    assert.ok(first.logins.changes.some((l) => l.password === 'desk-secret'), 'desktop login reaches the phone, sealed');
    assert.ok(first.cookies.changes.some((c) => c.host === 'desk.example' && c.value === 'desk-cookie'), 'desktop cookie reaches the phone, sealed');
    const visit = first.history.changes.find((v) => v.url === 'https://desk.example/read');
    assert.ok(visit && visit.device.kind === 'desktop' && visit.device.name === 'Test Desk', 'desktop visit carries its device');

    // Site icons the computer has come over for the phone's lists.
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    await ok(`await PlacesUtils.favicons.setFaviconForPage(Services.io.newURI("https://desk.example/read"), Services.io.newURI("https://desk.example/favicon.png"), Services.io.newURI("data:image/png;base64,${png}"));`);
    const icons = await request(port, 'POST', '/v1/icons', { body: { urls: ['https://desk.example/read', 'https://nothing.example/'], size: 32 }, auth });
    assert.equal(icons.status, 200, JSON.stringify(icons.body));
    assert.equal(Buffer.from(icons.body.icons['https://desk.example/read'].data, 'base64url').toString('base64'), png, 'the computer sends its icon');
    assert.ok(!icons.body.icons['https://nothing.example/'], 'no icon, no entry');
    assert.equal((await request(port, 'POST', '/v1/icons', { body: { urls: [] } })).status, 401, 'icons need a paired device');

    // Crash reports from the phone land in the profile as text.
    const report = await request(port, 'POST', '/v1/report', { body: { reports: [{ name: '1-crash.txt', text: 'Boom at line 1' }] }, auth });
    assert.equal(report.body.saved, 1, JSON.stringify(report.body));

    // The phone app this computer offers, sent whole across several pieces.
    const appDir = fs.mkdtempSync(path.join(os.tmpdir(), 'still-app-'));
    const apk = crypto.randomBytes(3 * 1024 * 1024 + 123);
    fs.writeFileSync(path.join(appDir, 'still.apk'), apk);
    fs.writeFileSync(path.join(appDir, 'still.json'), JSON.stringify({ versionCode: 9, versionName: '9.0', sha256: crypto.createHash('sha256').update(apk).digest('hex') }));
    assert.equal((await request(port, 'GET', '/v1/app', { auth })).body.available, false, 'no app yet');
    await ok(`Services.prefs.setStringPref("still.sync.appDir", ${JSON.stringify(appDir)});`);
    const release = await request(port, 'GET', '/v1/app', { auth });
    assert.equal(release.body.versionCode, 9);
    assert.equal(release.body.size, apk.length);
    assert.ok(!release.body.path, 'no paths leave the computer');
    const download = await request(port, 'GET', '/v1/app.apk', { auth });
    assert.equal(download.status, 200);
    assert.ok(download.raw.equals(apk), 'the app arrives byte for byte');
    assert.equal((await request(port, 'GET', '/v1/app.apk')).status, 401, 'only paired phones download it');
    fs.rmSync(appDir, { recursive: true, force: true });

    const quiet = await sync();
    assert.equal(quiet.bookmarks.changes.length, 0, 'nothing twice after an ack');
    assert.equal(quiet.logins.changes.length, 0);
    assert.equal(quiet.cookies.changes.length, 0);
    assert.equal(quiet.history.changes.length, 0);

    // Phone changes.
    const now = Date.now();
    const toolbarChildren = first.bookmarks.changes.find((b) => b.guid === 'toolbar_____').children;
    const second = await sync({
      bookmarks: { changes: [
        { guid: 'phonebookmk1', kind: 'bookmark', parent: 'mobile______', title: 'From phone', url: 'https://phone.example/', modified: now, added: now },
        { guid: 'deskbookmrk1', kind: 'bookmark', parent: 'toolbar_____', title: 'Desk (renamed on phone)', url: 'https://desk.example/', modified: now + 1000 },
        { guid: 'toolbar_____', kind: 'folder', parent: 'root________', title: '', children: toolbarChildren, modified: now }
      ] },
      logins: { sealed: await seal('logins', { changes: [{ guid: '{aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee}', origin: 'https://phone.example', formActionOrigin: 'https://phone.example', httpRealm: null, username: 'pm', password: 'phone-secret', usernameField: '', passwordField: '', created: now, modified: now }] }) },
      cookies: { sealed: await seal('cookies', { changes: [{ host: '.phone.example', name: 'token', path: '/', value: 'phone-cookie', secure: true, httpOnly: true, session: false, expiry: now + 86400000, sameSite: 1, schemeMap: 2 }] }) },
      history: { changes: [{ url: 'https://phone.example/article', title: 'Read on phone', at: now - 5000 }] }
    });
    assert.ok(!second.history.changes.some((v) => v.url === 'https://phone.example/article'), 'the phone does not get its own visits back');
    assert.ok(!second.bookmarks.changes.some((b) => b.guid === 'phonebookmk1'), 'no echo of what the phone sent');

    const onDesk = await ok(`
      const phoneMark = await PlacesUtils.bookmarks.fetch("phonebookmk1");
      const renamed = await PlacesUtils.bookmarks.fetch("deskbookmrk1");
      const login = (await Services.logins.getAllLogins()).find((l) => l.origin === "https://phone.example");
      const cookie = Services.cookies.cookies.find((c) => c.name === "token");
      const db = await PlacesUtils.promiseDBConnection();
      const rows = await db.execute("SELECT p.url, v.visit_date FROM moz_historyvisits v JOIN moz_places p ON p.id = v.place_id WHERE p.url = 'https://phone.example/article'");
      const devices = await StillSync.visitDevices(rows.map((r) => ({ url: r.getResultByName("url"), date: r.getResultByName("visit_date") })));
      return { phoneMark: phoneMark && { parent: phoneMark.parentGuid, title: phoneMark.title }, renamed: renamed.title,
        login: login && login.password, cookie: cookie && cookie.value, device: devices.get("https://phone.example/article") };
    `);
    assert.deepEqual(onDesk.phoneMark, { parent: 'mobile______', title: 'From phone' }, 'phone bookmark lands in Mobile bookmarks');
    assert.equal(onDesk.renamed, 'Desk (renamed on phone)', 'the newer edit wins');
    assert.equal(onDesk.login, 'phone-secret', 'phone login saved on the computer');
    assert.equal(onDesk.cookie, 'phone-cookie', 'phone sign-in saved on the computer');
    assert.equal(onDesk.device?.name, 'Test Phone', 'history knows the visit came from the phone');

    // Deleting on the computer reaches the phone as a tombstone.
    await ok('await PlacesUtils.bookmarks.remove("phonebookmk1"); await PlacesUtils.history.remove("https://desk.example/read");');
    const third = await sync();
    assert.ok(third.bookmarks.changes.some((b) => b.guid === 'phonebookmk1' && b.deleted), 'removed bookmark reaches the phone');
    assert.ok(third.history.removed.includes('https://desk.example/read'), 'removed page reaches the phone');

    // A cookie changed on both sides: the computer's stays.
    await ok('Services.cookies.add("desk.example", "/", "sid", "desk-newer", true, true, false, Date.now() + 86400000, {}, Ci.nsICookie.SAMESITE_LAX, Ci.nsICookie.SCHEME_HTTPS, false);');
    const fourth = await sync({ cookies: { sealed: await seal('cookies', { changes: [{ host: 'desk.example', name: 'sid', path: '/', value: 'phone-older', secure: true, httpOnly: true, session: false, expiry: Date.now() + 86400000, sameSite: 1, schemeMap: 2 }] }) } });
    assert.ok(fourth.cookies.changes.some((c) => c.name === 'sid' && c.value === 'desk-newer'), 'the computer\'s sign-in goes back to the phone');
    assert.equal(await m.run('return Services.cookies.cookies.find((c) => c.name === "sid").value;'), 'desk-newer');

    // Without an ack the same changes come again.
    await ok('await PlacesUtils.bookmarks.insert({ guid: "deskbookmrk2", parentGuid: PlacesUtils.bookmarks.menuGuid, url: "https://two.example/", title: "Two" });');
    const unacked = await request(port, 'POST', '/v1/sync', { body: { protocol: 1 }, auth });
    assert.ok(unacked.body.bookmarks.changes.some((b) => b.guid === 'deskbookmrk2'));
    const again = await sync();
    assert.ok(again.bookmarks.changes.some((b) => b.guid === 'deskbookmrk2'), 'a lost reply is sent again');

    // Typing the short code works too, once, and wrong guesses end codes.
    const typed = await ok('return await StillSync.beginPairing();');
    assert.match(typed.short, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    const phone2 = await subtle.generateKey({ name: 'X25519' }, true, ['deriveBits']);
    const phone2Public = b64(new Uint8Array(await subtle.exportKey('raw', phone2.publicKey)));
    const byShort = await request(port, 'POST', '/v1/pair', { body: { code: typed.short.toLowerCase(), name: 'Typed Phone', publicKey: phone2Public } });
    assert.equal(byShort.status, 200, 'the short code pairs, in any case and with its dash');
    assert.equal((await request(port, 'POST', '/v1/pair', { body: { code: typed.short, publicKey: phone2Public } })).status, 410, 'a short code works once');
    const guessed = await ok('return await StillSync.beginPairing();');
    for (let i = 0; i < 8; i++) await request(port, 'POST', '/v1/pair', { body: { code: 'AAAA-AAAA', publicKey: phone2Public } });
    assert.equal((await request(port, 'POST', '/v1/pair', { body: { code: guessed.short, publicKey: phone2Public } })).status, 410, 'eight wrong guesses end every open code');
    await ok(`await StillSync.revoke(${JSON.stringify(byShort.body.device)});`);

    // Revoking.
    const status = await ok('return await StillSync.status();');
    assert.equal(status.devices.length, 1);
    await ok('await StillSync.beginPairing();');
    const agreed = 'const count = async (table) => (await StillSync.db.execute(`SELECT COUNT(*) FROM ${table}`))[0].getResultByIndex(0); return [await count("agreed"), await count("cursors")];';
    const before = await ok(agreed);
    await ok(`StillSync.keptByCheck = await StillSync.revoke(${JSON.stringify(paired.body.device)});`);
    assert.equal((await request(port, 'POST', '/v1/sync', { body: { protocol: 1 }, auth })).status, 401, 'a revoked phone is refused');
    assert.deepEqual(await ok(agreed), [0, 0], 'and nothing of it stays');

    // Undo: the same phone goes on where it was, without a new code.
    await ok('for (const code of [...StillSync.pairings.keys()]) await StillSync.endPairing(code);');
    assert.equal((await ok('return await StillSync.status();')).serving, false, 'with no device nothing listens');
    await ok('await StillSync.restore(StillSync.keptByCheck);');
    assert.deepEqual(await ok(agreed), before, 'what both sides agreed on is back');
    assert.equal((await ok('return await StillSync.status();')).devices.length, 1);
    const taken = await sync();
    assert.ok(!taken.bookmarks.changes.some((b) => b.guid === 'deskbookmrk1'), 'and nothing is sent twice');
    console.log('Sync hub: pairing, identity, sealing, both-way merge, history devices, acks and revoking all work.');
  } finally {
    await session.stop();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });

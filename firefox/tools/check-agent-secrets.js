// What an agent is shown of your sign-ins, with a made-up login on a page of
// its own: log_in types the password and it stands in no answer afterwards, not
// in a snapshot (also of a field you filled yourself, or one in a label),
// not after "Show password", not from a script, an error, a dialog or the
// address. Cookies are given with their real dates, and one that has run out
// does not count as signed in.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { launch } = require('./session');
const { StillClient } = require('../agent/client');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const PASSWORD = `fake "pass's" & 1`;
const DOTS = '••••••••';

const page = `<!doctype html><meta charset="utf-8"><title>Sign in</title>
<form onsubmit="return false"><label>User name <input id="user" name="username"></label>
<label>Password <input id="pass" name="password" type="password"></label>
<button id="show" type="button" onclick="document.getElementById('pass').type = 'text'">Show password</button></form>
<p><label for="again">Again <input id="mine" type="password"></label> <input id="again"></p>`;

async function main() {
  const server = http.createServer((request, response) => { response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); response.end(page); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const session = await launch({ headless: true, prefs: { 'dom.security.https_only_mode': false } });
  const m = session.marionette;
  let client;
  try {
    for (let i = 0; i < 80 && !fs.existsSync(path.join(session.agentDir, 'agent.json')); i++) await wait(250);
    await m.chrome();
    await m.runAsync(`const done = arguments[arguments.length - 1];
      const login = Cc["@mozilla.org/login-manager/loginInfo;1"].createInstance(Ci.nsILoginInfo);
      login.init(arguments[0], arguments[0], null, "fake-user", arguments[1], "", "");
      Services.logins.addLogins([login]).then(() => done(true), (error) => done(String(error)));`, [origin, PASSWORD]);
    client = new StillClient({ dir: session.agentDir, client: 'check' });
    await client.connect();

    // Cookies: when one ends, and that it has ended.
    const ends = Date.now() + 90 * 86400000;
    await m.run(`const add = (host, expiry) => Services.cookies.add(host, "/", "session", "fake", true, true, false, expiry, {}, Ci.nsICookie.SAMESITE_LAX, Ci.nsICookie.SCHEME_HTTPS);
      add("dated.example", arguments[0]); add("ended.example", Date.now() + 1500);`, [ends]);
    const listed = async () => (await client.call('account.signedIn')).sites.map((site) => site.site).filter((site) => site.endsWith('.example')).sort();
    assert.deepEqual(await listed(), ['dated.example', 'ended.example']);
    assert.equal((await client.call('account.cookies', { domain: 'dated.example' })).cookies[0].expires, new Date(ends).toISOString());
    await wait(1700);
    assert.deepEqual(await listed(), ['dated.example'], 'a sign-in that has run out is not one');

    const { tab: { id: tab } } = await client.call('tabs.open', { url: `${origin}/` });
    const kept = (label, answer) => {
      const text = JSON.stringify(answer);
      for (const form of [PASSWORD, 'pass\'s', 'pass\'\'s', encodeURIComponent(PASSWORD), 'pass%27s']) assert.ok(!text.includes(form), `${label}: ${text}`);
      return answer;
    };
    const run = (script) => client.call('page.evaluate', { tab, script });
    const snapshot = async (label) => kept(label, await client.call('page.snapshot', { tab })).text;

    // A field you filled yourself: a snapshot says that it is filled, no more.
    await run('() => { document.getElementById("mine").value = "typed by hand"; }');
    const mine = await snapshot('a password typed by hand');
    assert.ok(!mine.includes('typed by hand'), mine);
    assert.match(mine, new RegExp(`textbox \\[[^\\]]*\\]: ${DOTS}`), 'filled shows as filled');
    assert.match(mine, new RegExp(`textbox "Again ${DOTS}"`), 'also in the name of another field');

    const filled = kept('log_in', await client.call('account.fillLogin', { tab }));
    assert.deepEqual([filled.username, filled.filled], ['fake-user', ['username', 'password']]);
    assert.equal((await run('document.getElementById("pass").value.length')).result, PASSWORD.length, 'the password is in the page');
    const after = await snapshot('the page after log_in');
    assert.match(after, /textbox "User name"[^\n]*fake-user/);
    assert.match(after, new RegExp(`textbox "Password"[^\\n]*${DOTS}`), 'filled shows as filled');

    const button = /button "Show password" \[ref=(e\d+)\]/.exec(after)[1];
    kept('Show password', await client.call('input.click', { tab, ref: button }));
    assert.equal((await run('document.getElementById("pass").type')).result, 'text');
    assert.match(await snapshot('the page with the password shown'), new RegExp(`textbox "Password"[^\\n]*${DOTS}`));
    assert.equal(kept('a script', await run('() => ({ list: [document.getElementById("pass").value] })')).result.list[0], DOTS);
    const thrown = await run('() => { throw new Error("it is " + document.getElementById("pass").value); }').catch((error) => error);
    assert.ok(thrown.message.includes(DOTS), thrown.message);
    kept('an error', { message: thrown.message });
    kept('the address', await run('() => { history.replaceState(null, "", "?p=" + encodeURIComponent(document.getElementById("pass").value)); }'));
    assert.match(kept('the tab', await client.call('page.text', { tab })).tab.url, new RegExp(`p=${DOTS}`));
    // As a sign-in form sent with GET leaves it there.
    await run('() => { history.replaceState(null, "", "?" + new URLSearchParams({ p: document.getElementById("pass").value })); }');
    assert.match(kept('the tab', await client.call('page.text', { tab })).tab.url, new RegExp(`p=${DOTS}`));
    client.takeEvents();
    await run('() => { setTimeout(() => alert(document.getElementById("pass").value), 50); }');
    await wait(600);
    kept('a dialog on the page', await client.call('page.snapshot', { tab }));
    const dialog = client.takeEvents().find((event) => event.type === 'dialog');
    assert.equal(dialog?.message, DOTS, 'a dialog told of');
    await client.call('dialog.handle', { tab, accept: true });

    // Another site in that tab: nothing of it is touched.
    await client.call('tabs.navigate', { tab, url: `${origin.replace('127.0.0.1', 'localhost')}/` });
    assert.equal((await run(JSON.stringify(PASSWORD))).result, PASSWORD, 'other sites are answered as they are');
    console.log('PASS: an agent is shown no password, and cookies with their real dates');
  } finally {
    client?.close?.();
    await session.stop();
    server.close();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });

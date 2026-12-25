// Still's saved-login list, in an isolated profile with made-up logins:
// it opens under a sign-in field instead of Firefox's dropdown, offers a
// related site's login (webgo.de and goserver.host), scrolls with the wheel
// and the arrow keys without cutting rows off, filters as you type, searches
// every saved login, and fills the chosen one. Keys the page's process makes up
// do nothing. No real login is touched.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { launch } = require('./session');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const out = path.join(__dirname, '..', '.local', 'checks');

const page = `<!doctype html><meta charset="utf-8"><title>Sign in</title>
<style>body { font: 15px sans-serif; padding: 60px; } input { display: block; margin: 8px 0; width: 280px; padding: 8px; }</style>
<form method="post" action="/login"><h1>Kunden-Login</h1>
<input id="user" name="username" placeholder="Benutzername">
<input id="pass" name="password" type="password" placeholder="Passwort">
<button>Anmelden</button></form>`;

async function main() {
  fs.mkdirSync(out, { recursive: true });
  let submissions = 0;
  const server = http.createServer((request, response) => {
    if (request.method === 'POST' && request.url === '/login') submissions++;
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(page);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const origin = `http://login.webgo.de:${port}`;
  const session = await launch({
    headless: true, args: ['--width', '1300', '--height', '900'],
    prefs: { 'dom.security.https_only_mode': false, 'network.dns.localDomains': 'login.webgo.de', 'signon.rememberSignons': true, 'signon.autofillForms': false }
  });
  const m = session.marionette;
  const shot = async (name) => fs.writeFileSync(path.join(out, `${name}.png`), Buffer.from(await m.screenshot(), 'base64'));
  const view = () => m.run('return window.StillLogins.view;');
  const list = () => m.run(`const l = document.querySelector(".login-list"); const s = document.querySelector(".login-sheet");
    const sel = l.querySelector(".login-row.selected"); const lr = l.getBoundingClientRect(); const r = sel?.getBoundingClientRect();
    const rows = [...l.querySelectorAll(".login-row")].map((row) => row.getBoundingClientRect());
    return { hidden: s.hidden, scrollTop: l.scrollTop, scrollHeight: l.scrollHeight, clientHeight: l.clientHeight,
      sheetBottom: s.getBoundingClientRect().bottom, windowHeight: innerHeight, rowHeights: rows.map((row) => Math.round(row.height)),
      selectedVisible: r ? r.top >= lr.top - 1 && r.bottom <= lr.bottom + 1 : null };`);
  // Into the window, as your keyboard does it: Firefox hands them on to the page.
  const keys = async (...values) => {
    await m.chrome();
    await m.send('WebDriver:PerformActions', { actions: [{ type: 'key', id: 'kb', actions: values.flatMap((value) => [{ type: 'keyDown', value }, { type: 'keyUp', value }]) }] });
    await m.content();
  };
  const ARROW_DOWN = '';
  const ARROW_UP = '';
  const ENTER = '';
  const ESCAPE = '';
  try {
    await m.chrome();
    await wait(1500);
    // Made-up logins: one on a related site (the webgo case), a few on this
    // site, and enough others to need the scrollbar.
    await m.runAsync(`
      const done = arguments[arguments.length - 1];
      const make = (origin, username, i) => {
        const info = Cc["@mozilla.org/login-manager/loginInfo;1"].createInstance(Ci.nsILoginInfo);
        info.init(origin, origin, null, username, "fake-pass-" + i, "", "");
        return info;
      };
      const logins = [make("https://s307.goserver.host", "kunde-4711", 0)];
      for (let i = 1; i <= 12; i++) logins.push(make(arguments[0], "site-user-" + i + "@example.test", i));
      for (let i = 1; i <= 30; i++) logins.push(make("https://other" + i + ".example.test", "other-" + i, 100 + i));
      logins.push(make("https://github.com", "octo-fake", 999));
      Services.logins.addLogins(logins).then(() => {
        gBrowser.selectedBrowser.fixupAndLoadURIString(arguments[0] + "/", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
        done(true);
      }, (error) => done(String(error)));`, [origin]);
    await wait(2500);

    // Focusing the username field opens Still's list, not Firefox's.
    await m.content();
    await m.run('document.getElementById("user").focus();');
    await m.chrome();
    await wait(800);
    let now = await view();
    assert.equal(now.open, true, 'the list opens on focus');
    assert.equal(now.selected, -1, 'focus alone does not arm a saved login');
    assert.equal(now.rows[0].text, `For login.webgo.de:${port}`);
    assert.equal(await m.run('return document.querySelectorAll(".login-row.exact").length;'), 12);
    assert.equal(await m.run('return document.querySelector(".login-head").hidden;'), false, 'long site lists keep search available');
    const site = now.rows.filter((row) => row.type === 'login');
    assert.equal(site.length, 13, 'this site\'s 12 logins and the related one');
    assert.ok(site.some((row) => row.host === 's307.goserver.host' && row.near === 1), 'the goserver.host login is offered on login.webgo.de');
    assert.equal(now.rows.at(-1).type, 'more', 'a row shows all saved logins');
    assert.equal(await m.run('return document.getElementById("PopupAutoComplete")?.state || "closed";'), 'closed', 'Firefox\'s dropdown stays closed');
    let box = await list();
    assert.ok(box.scrollHeight > box.clientHeight + 40, 'more rows than fit: the list scrolls');
    assert.ok(box.rowHeights.every((height) => height >= 38), 'no row is squeezed');
    assert.ok(box.sheetBottom <= box.windowHeight, 'the list stays inside the window');
    await shot('logins-site');

    // Arrow keys in the field move through the list and keep the row in view.
    await m.content();
    await keys(...Array(10).fill(ARROW_DOWN));
    await m.chrome();
    await wait(300);
    now = await view();
    box = await list();
    assert.equal(now.rows[now.selected].type, 'login');
    assert.ok(box.scrollTop > 0, 'the list scrolled with the arrow keys');
    assert.equal(box.selectedVisible, true, 'the selected row is visible');
    await m.content();
    await keys(...Array(9).fill(ARROW_UP));
    await m.chrome();
    await wait(200);
    assert.equal((await list()).scrollTop, 0, 'back up to the top');

    // Keys the page's process only says were pressed do nothing: a site that took
    // its process over must not leaf through the logins. A real one counts once.
    const forge = (...names) => m.run(`const actor = gBrowser.selectedBrowser.browsingContext.currentWindowGlobal.getActor("StillLogin");
      const fill = actor.fill, filled = [];
      actor.fill = (login) => { filled.push(login.username); };
      for (const key of arguments[0]) actor.receiveMessage({ name: "StillLogin:Key", data: { key } });
      actor.fill = fill;
      const { open, selected, rows } = window.StillLogins.view;
      return { filled, open, selected, rows: rows.length };`, [names]);
    await wait(2100);
    now = await view();
    const same = { filled: [], open: true, selected: now.selected, rows: now.rows.length };
    assert.deepEqual(await forge('ArrowUp', 'Enter', 'ArrowDown', 'ArrowDown', 'Enter'), same, 'forged keys neither move, open all logins nor fill one');
    await m.content();
    await keys(ARROW_DOWN, ARROW_UP);
    await m.chrome();
    await wait(300);
    assert.equal((await view()).selected, same.selected, 'real keys move');
    assert.deepEqual(await forge('ArrowDown', 'ArrowUp', 'ArrowDown', 'Enter'), same, 'each real key counts once');

    // The wheel (and touchpads, same events) scrolls the list.
    const wheeled = await m.runAsync(`const done = arguments[arguments.length - 1]; const l = document.querySelector(".login-list"); const r = l.getBoundingClientRect();
      const before = l.scrollTop;
      window.windowUtils.sendWheelEvent(r.left + 40, r.top + 60, 0, 120, 0, WheelEvent.DOM_DELTA_PIXEL, 0, 0, 0, 0);
      setTimeout(() => done({ before, after: l.scrollTop }), 600);`);
    assert.ok(wheeled.after > wheeled.before, `the wheel scrolls the list (${wheeled.before} -> ${wheeled.after})`);

    // Typing a username filters the list, across all saved logins.
    await m.content();
    await keys(...'other-2');
    await m.chrome();
    await wait(600);
    now = await view();
    const typed = now.rows.filter((row) => row.type === 'login').map((row) => row.username);
    assert.ok(typed.length >= 1 && typed.every((name) => name.includes('other-2')), `typing filters (${typed.join(', ')})`);
    await shot('logins-typed');
    // Enter on another site's login only goes on in Still's own search box, on
    // the same row; the next Enter is a key in Still's own window and fills it.
    await m.content();
    await keys(ARROW_DOWN, ENTER);
    await m.chrome();
    await wait(300);
    const chosen = await m.run(`const v = window.StillLogins.view; const s = document.querySelector(".login-search");
      return { open: v.open, name: v.rows[v.selected]?.username, focused: document.activeElement === s, text: s.value, first: v.rows.find((row) => row.type === "login").username };`);
    assert.deepEqual(chosen, { open: true, name: typed[0], focused: true, text: 'other-2', first: typed[0] }, 'another site\'s login waits for a second Enter in Still\'s search box');
    await m.content();
    assert.equal(await m.run('return document.getElementById("pass").value;'), '', 'nothing is filled yet');
    await m.chrome();
    await m.run('document.querySelector(".login-search").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", repeat: true, bubbles: true }));');
    assert.equal((await view()).open, true, 'an Enter still held down is not a second one');
    await m.run('document.querySelector(".login-search").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));');
    await wait(1200);
    await m.content();
    assert.equal(await m.run('return document.getElementById("user").value;'), typed[0], 'the second Enter fills it');
    await m.run('const u = document.getElementById("user"); u.value = ""; u.blur();');
    await m.chrome();
    await wait(300);
    assert.equal((await view()).open, false, 'leaving the field closes the list');

    // "Show all" then search: "webgo" finds the goserver.host login, "octo" another site's.
    await m.content();
    await m.run('document.getElementById("user").focus();');
    await m.chrome();
    await wait(600);
    await m.run(`const rows = [...document.querySelectorAll(".login-row.more")]; rows.at(-1).click();`);
    await wait(300);
    now = await view();
    assert.equal(now.rows.filter((row) => row.type === 'login').length, 44, 'all saved logins are listed');
    assert.equal(now.selected, -1, 'show all does not preselect an unrelated account');
    assert.equal(await m.run('return document.activeElement?.classList.contains("login-search");'), true, 'the search box takes focus');
    await shot('logins-all');
    await m.run(`const s = document.querySelector(".login-search"); s.value = "webgo"; s.dispatchEvent(new Event("input"));`);
    await wait(200);
    now = await view();
    const found = now.rows.filter((row) => row.type === 'login').map((row) => row.host);
    assert.ok(found.includes('s307.goserver.host') && found.every((host) => /webgo\.de|goserver\.host/.test(host)), 'searching "webgo" finds the related login');
    await m.run(`const s = document.querySelector(".login-search"); s.value = "kunde"; s.dispatchEvent(new Event("input"));`);
    await wait(200);
    now = await view();
    assert.deepEqual(now.rows.filter((row) => row.type === 'login').map((row) => row.host), ['s307.goserver.host'], 'search by username');
    await m.run(`const s = document.querySelector(".login-search"); s.value = "webgo"; s.dispatchEvent(new Event("input"));`);
    await wait(200);
    await shot('logins-search');
    await m.run(`const s = document.querySelector(".login-search"); s.value = "kunde"; s.dispatchEvent(new Event("input"));`);
    await wait(200);

    // Enter fills the chosen login into the page (through Firefox's login manager).
    await m.run(`document.querySelector(".login-search").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));`);
    await wait(1200);
    await m.content();
    const filled = await m.run('return { user: document.getElementById("user").value, pass: document.getElementById("pass").value.length };');
    assert.equal(filled.user, 'kunde-4711', 'the username is filled');
    assert.equal(filled.pass, 'fake-pass-0'.length, 'the password is filled');
    await m.chrome();
    assert.equal((await view()).open, false, 'the list closes after filling');

    // Esc closes it, ArrowDown brings it back.
    await m.content();
    await m.run('document.getElementById("pass").focus();');
    await m.chrome();
    await wait(600);
    assert.equal((await view()).open, true, 'the password field opens it too');
    await m.content();
    await keys(ESCAPE);
    await m.chrome();
    await wait(200);
    assert.equal((await view()).open, false, 'Esc closes it');
    await m.content();
    await keys(ARROW_DOWN);
    await m.chrome();
    await wait(600);
    assert.equal((await view()).open, true, 'ArrowDown reopens it');
    await m.content();
    await keys(ARROW_DOWN, ENTER);
    await m.chrome();
    await wait(1000);
    await m.content();
    assert.match(await m.run('return document.getElementById("user").value;'), /^site-user-\d+@example\.test$/, 'Enter in the field fills the selected login');

    // The webgo case: nothing saved for login.webgo.de itself, only the
    // hosting server's login. It is still offered first, with the rest one row away.
    await m.chrome();
    await m.runAsync(`const done = arguments[arguments.length - 1];
      const remove = (login) => (Services.logins.removeLoginAsync ? Services.logins.removeLoginAsync(login) : Services.logins.removeLogin(login));
      Services.logins.getAllLogins().then((all) => Promise.all(all.filter((login) => login.origin === arguments[0]).map(remove)))
        .then(() => done(true), (error) => done(String(error)));`, [origin]);
    await m.content();
    await m.run('document.getElementById("pass").blur(); const u = document.getElementById("user"); u.value = ""; u.blur(); u.focus();');
    await m.chrome();
    await wait(800);
    now = await view();
    assert.deepEqual(now.rows.map((row) => row.type), ['label', 'login', 'more']);
    assert.equal(now.rows[1].host, 's307.goserver.host');
    assert.equal(now.rows[2].text, 'Show all 32 saved logins');
    assert.equal(await m.run('return document.querySelector(".login-head").hidden;'), true, 'short lists start with the site');
    assert.match(await m.run('return document.querySelector(".login-row.login small").textContent;'), /goserver\.host/, 'related logins retain their origin');
    await shot('logins-webgo');

    // Typing invalidates an earlier keyboard selection. The site receives
    // Return even if the actor has not heard back from the window yet.
    await m.content();
    await m.run(`const form = document.querySelector("form");
      form.dataset.submits = "0";
      form.addEventListener("submit", e => {
        e.preventDefault();
        form.dataset.submits = String(Number(form.dataset.submits) + 1);
      });
      const pass = document.querySelector("#pass");
      pass.value = "";
      pass.focus();`);
    await wait(450);
    await keys(ARROW_DOWN, ...'manual', ENTER);
    await wait(250);
    const formState = () => m.run(`return [document.querySelector("form").dataset.submits,
      document.querySelector("#pass").value === "manual", document.activeElement.id];`);
    assert.deepEqual(await formState(), ['1', true, 'pass']);
    await m.chrome();
    assert.equal((await view()).open, false, 'manual password input dismisses suggestions');
    await m.content();
    await keys(ENTER);
    assert.deepEqual(await formState(), ['2', true, 'pass'], 'second Return never fills a different password');

    // Dark look.
    await m.chrome();
    await m.run('Services.prefs.setIntPref("layout.css.prefers-color-scheme.content-override", 0); Services.prefs.setIntPref("ui.systemUsesDarkTheme", 1);');
    await m.content();
    await m.run('const u = document.getElementById("user"); u.blur(); u.focus();');
    await m.chrome();
    await wait(800);
    await shot('logins-dark');

    // Same local server, unrelated origin. The only possible suggestion
    // would be "Show all". Return should submit a real POST exactly once.
    await m.content();
    await m.send('WebDriver:Navigate', { url: `http://127.0.0.1:${port}/` });
    await m.run('document.querySelector("#pass").focus()');
    await wait(500);
    await m.chrome();
    assert.equal((await view()).open, false, 'no unrelated accounts on focus');
    await m.content();
    await keys(ARROW_DOWN);
    await wait(500);
    await m.chrome();
    now = await view();
    assert.equal(now.open, true);
    assert.equal(now.rows[now.selected].type, 'more');
    await m.content();
    await keys(...'dummy', ENTER);
    for (let i = 0; i < 30 && !submissions; i++) await wait(100);
    assert.equal(submissions, 1, 'Return submits the page instead of opening login search');
  } finally {
    await session.stop();
    server.close();
  }
}

main().then(() => console.log('Saved-login list check passed.'), (error) => { console.error(error); process.exitCode = 1; });

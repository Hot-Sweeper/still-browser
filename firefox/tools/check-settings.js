// Settings: the browser import picker, harness logos, the reasoning bars
// and the round close button, in OLED and light, in a disposable profile.
//
//   node firefox/tools/check-settings.js        a made-up home with Firefox,
//                                               Chromium and Brave profiles, a
//                                               made-up Windows drive with Edge
//                                               and a made-up T3 Code: imports
//                                               from them for real
//   node firefox/tools/check-settings.js real   READS YOUR OWN BROWSERS: those
//                                               on this computer and on mounted
//                                               Windows drives. Imports Edge
//                                               history and Opera GX bookmarks
//                                               from Windows (if there) into the
//                                               throwaway profile
//
// Screenshots go to STILL_SHOTS (default firefox/.local/checks/still-settings).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Your own browsers are read only with that word, never by a run without one.
const mode = process.argv[2] === 'real' ? 'real' : 'fake';
const out = process.env.STILL_SHOTS || path.join(__dirname, '..', '.local', 'checks', 'still-settings');
const realHome = os.homedir();
let fakeHome = null;
if (mode === 'fake') {
  fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'still-import-home-'));
  // Still's test runtime stays where it is.
  process.env.XDG_DATA_HOME = process.env.XDG_DATA_HOME || path.join(realHome, '.local', 'share');
  process.env.HOME = fakeHome;
  process.env.XDG_CONFIG_HOME = path.join(fakeHome, '.config');
  // T3 Code as Settings sees it: two harnesses, one with levels and Ultracode.
  process.env.T3CODE_HOME = path.join(fakeHome, '.t3');
  const caches = path.join(fakeHome, '.t3', 'caches');
  fs.mkdirSync(caches, { recursive: true });
  const harness = (displayName, models) => JSON.stringify({ enabled: true, installed: true, status: 'ready', displayName, models });
  const levels = ['low', 'medium', 'high', 'max'].map((id) => ({ id, label: id[0].toUpperCase() + id.slice(1), isDefault: id === 'high' }));
  fs.writeFileSync(path.join(caches, 'claudeAgent.json'), harness('Claude', [{ slug: 'claude-opus-5-5', name: 'Claude Opus', capabilities: { optionDescriptors: [
    { id: 'effort', label: 'Reasoning', type: 'select', options: levels }, { id: 'ultracode', label: 'Ultracode', type: 'boolean' }] } }]));
  fs.writeFileSync(path.join(caches, 'codex.json'), harness('Codex', [{ slug: 'one', name: 'One' }]));
}
const { launch } = require('./session');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Made-up browser profiles, written by the test browser's own SQLite.
const makeFakeBrowsers = `
  const done = arguments[arguments.length - 1];
  (async () => {
    const { Sqlite } = ChromeUtils.importESModule("resource://gre/modules/Sqlite.sys.mjs");
    const root = arguments[0];
    const us = (ms) => ms * 1000;
    const now = Date.now();
    const ff = PathUtils.join(root, ".config", "mozilla", "firefox");
    const profile = PathUtils.join(ff, "test1234.default-release");
    await IOUtils.makeDirectory(profile, { createAncestors: true });
    await IOUtils.writeUTF8(PathUtils.join(ff, "profiles.ini"), "[Profile0]\\nName=default-release\\nIsRelative=1\\nPath=test1234.default-release\\nDefault=1\\n\\n[General]\\nVersion=2\\n");
    let db = await Sqlite.openConnection({ path: PathUtils.join(profile, "places.sqlite") });
    await db.execute("CREATE TABLE moz_places (id INTEGER PRIMARY KEY, url TEXT, title TEXT, visit_count INTEGER, hidden INTEGER DEFAULT 0, typed INTEGER DEFAULT 0, last_visit_date INTEGER)");
    await db.execute("CREATE TABLE moz_historyvisits (id INTEGER PRIMARY KEY, place_id INTEGER, visit_date INTEGER, visit_type INTEGER)");
    await db.execute("CREATE TABLE moz_bookmarks (id INTEGER PRIMARY KEY, type INTEGER, fk INTEGER, parent INTEGER, position INTEGER, title TEXT, dateAdded INTEGER, guid TEXT)");
    const pages = [["https://firefox-import-one.example/", "Fox one", 3], ["https://firefox-import-two.example/page", "Fox two", 1], ["https://firefox-import-three.example/", "Fox three", 2]];
    for (const [i, [url, title, visits]] of pages.entries()) {
      await db.execute("INSERT INTO moz_places (id, url, title, visit_count, last_visit_date) VALUES (?, ?, ?, ?, ?)", [i + 1, url, title, visits, us(now - i * 3600000)]);
      for (let v = 0; v < visits; v++) await db.execute("INSERT INTO moz_historyvisits (place_id, visit_date, visit_type) VALUES (?, ?, ?)", [i + 1, us(now - i * 3600000 - v * 86400000), v ? 1 : 2]);
    }
    const marks = [
      [1, 2, null, 0, 0, "", "root________"], [2, 2, null, 1, 0, "toolbar", "toolbar_____"], [3, 2, null, 1, 1, "menu", "menu________"],
      [4, 2, null, 1, 2, "unfiled", "unfiled_____"], [5, 1, 1, 2, 0, "Fox one", "aaaaaaaaaaaa"], [6, 2, null, 3, 0, "Reading", "bbbbbbbbbbbb"],
      [7, 1, 2, 6, 0, "Fox two", "cccccccccccc"], [8, 3, null, 6, 1, "", "dddddddddddd"], [9, 1, 3, 4, 0, "Fox three", "eeeeeeeeeeee"]
    ];
    for (const row of marks) await db.execute("INSERT INTO moz_bookmarks (id, type, fk, parent, position, title, guid, dateAdded) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [...row, us(now - 7 * 86400000)]);
    await db.close();
    db = await Sqlite.openConnection({ path: PathUtils.join(profile, "cookies.sqlite") });
    await db.execute("CREATE TABLE moz_cookies (id INTEGER PRIMARY KEY, originAttributes TEXT NOT NULL DEFAULT '', name TEXT, value TEXT, host TEXT, path TEXT, expiry INTEGER, lastAccessed INTEGER, creationTime INTEGER, isSecure INTEGER, isHttpOnly INTEGER, inBrowserElement INTEGER DEFAULT 0, sameSite INTEGER DEFAULT 0, schemeMap INTEGER DEFAULT 0, isPartitionedAttributeSet INTEGER DEFAULT 0)");
    await db.execute("INSERT INTO moz_cookies (originAttributes, name, value, host, path, expiry, isSecure, isHttpOnly, sameSite, schemeMap) VALUES ('', 'sid', 'fox-session', '.firefox-import-one.example', '/', ?, 1, 1, 1, 2)", [now + 30 * 86400000]);
    await db.execute("INSERT INTO moz_cookies (originAttributes, name, value, host, path, expiry, isSecure, isHttpOnly, sameSite, schemeMap) VALUES ('', 'old', 'gone', '.firefox-import-one.example', '/', ?, 1, 0, 0, 2)", [Math.floor((now - 86400000) / 1000)]);
    await db.execute("INSERT INTO moz_cookies (originAttributes, name, value, host, path, expiry, isSecure, isHttpOnly, sameSite, schemeMap) VALUES ('^userContextId=2', 'jar', 'container', '.firefox-import-one.example', '/', ?, 1, 0, 0, 2)", [now + 86400000]);
    await db.close();

    // Chromium (bookmarks and history) and Brave (bookmarks only).
    const chromeTime = (ms) => String((ms + 11644473600000) * 1000);
    const chromium = async (dir, label, withHistory) => {
      await IOUtils.makeDirectory(PathUtils.join(dir, "Default"), { createAncestors: true });
      await IOUtils.writeJSON(PathUtils.join(dir, "Local State"), { browser: { last_redirect_origin: "" }, profile: { info_cache: { Default: { name: "Person 1" } } } });
      await IOUtils.writeJSON(PathUtils.join(dir, "Default", "Bookmarks"), { version: 1, roots: {
        bookmark_bar: { type: "folder", name: "Bookmarks bar", children: [{ type: "url", name: label + " mark", url: "https://" + label.toLowerCase() + "-import.example/", date_added: chromeTime(now - 86400000) }] },
        other: { type: "folder", name: "Other bookmarks", children: [] }, synced: { type: "folder", name: "Mobile", children: [] } } });
      if (!withHistory) return;
      const h = await Sqlite.openConnection({ path: PathUtils.join(dir, "Default", "History") });
      await h.execute("CREATE TABLE urls (id INTEGER PRIMARY KEY, url TEXT, title TEXT, visit_count INTEGER, typed_count INTEGER, last_visit_time INTEGER, hidden INTEGER DEFAULT 0)");
      await h.execute("INSERT INTO urls (id, url, title, visit_count, typed_count, last_visit_time) VALUES (1, 'https://chromium-history.example/', 'Chromium page', 2, 1, ?)", [chromeTime(now - 3600000)]);
      await h.execute("CREATE TABLE visits (id INTEGER PRIMARY KEY, url INTEGER, visit_time INTEGER, transition INTEGER)");
      await h.execute("INSERT INTO visits (url, visit_time, transition) VALUES (1, ?, 1), (1, ?, 0)", [chromeTime(now - 3600000), chromeTime(now - 90000000)]);
      await h.close();
    };
    await chromium(PathUtils.join(root, ".config", "chromium"), "Chromium", true);
    await chromium(PathUtils.join(root, ".config", "BraveSoftware", "Brave-Browser"), "Brave", false);
    await chromium(PathUtils.join(root, "drives", "c", "Users", "sam", "AppData", "Local", "Microsoft", "Edge", "User Data"), "Edge", false);
  })().then(() => done("ok"), (error) => done("error: " + error));
`;

async function main() {
  fs.mkdirSync(out, { recursive: true });
  const session = await launch({ headless: true, args: ['--width', '1280', '--height', '900'], prefs: { 'still.chat.agent': 't3', 'still.chat.choice.t3.harness': 'claudeAgent', 'still.chat.choice.t3.model': 'claude-opus-5-5', 'still.import.testHome': fakeHome || '' } });
  const m = session.marionette;
  const shots = [];
  const shot = async (name, selector, pad = 16) => {
    const file = path.join(out, `${mode}-${name}.png`);
    fs.writeFileSync(file, Buffer.from(await m.screenshot(), 'base64'));
    if (selector) {
      const box = await m.run(`const inPages = arguments[0].startsWith("#still-pages ");
        const el = inPages ? document.getElementById("still-pages").contentDocument.querySelector(arguments[0].slice(13)) : document.querySelector(arguments[0]); if (!el) return null; const r = el.getBoundingClientRect();
        return { x: r.left, y: r.top, w: r.width, h: r.height, dpr: devicePixelRatio };`, [selector]);
      if (box) {
        const { execFileSync } = require('node:child_process');
        const s = box.dpr;
        const geometry = `${Math.round((box.w + pad * 2) * s)}x${Math.round((box.h + pad * 2) * s)}+${Math.max(0, Math.round((box.x - pad) * s))}+${Math.max(0, Math.round((box.y - pad) * s))}`;
        execFileSync('magick', [file, '-crop', geometry, '+repage', file]);
      }
    }
    shots.push(file);
  };
  const theme = (name) => m.run('StillChrome.applyTheme(arguments[0]);', [name]);
  try {
    await m.chrome();
    await wait(2500);
    if (mode === 'fake') assert.equal(await m.runAsync(makeFakeBrowsers, [fakeHome]), 'ok');

    // What detection finds, as plain data.
    const found = await m.runAsync(`const done = arguments[arguments.length - 1];
      const { StillImport } = ChromeUtils.importESModule("resource://still/StillImport.sys.mjs");
      StillImport.findBrowsers().then((list) => done(list.map((b) => ({ id: b.id, label: b.label, kinds: b.kinds, locked: Object.keys(b.locked || {}), logos: b.logos, profile: b.profileName }))), (e) => done(String(e)));`);
    console.log('browsers found:', JSON.stringify(found));
    // Windows browsers carry the account when several have some: "Edge on Windows (tim)".
    const idOf = (label) => (found.find((b) => b.label === label) || found.find((b) => b.label.startsWith(`${label} (`)))?.id;
    if (mode === 'fake') {
      assert.deepEqual(found.map((b) => b.label).sort(), ['Brave', 'Chromium', 'Edge on Windows', 'Firefox'], 'the made-up browsers, and no other');
      assert.deepEqual(found.find((b) => b.label === 'Firefox').kinds, ['signins', 'bookmarks', 'history']);
    }

    for (const name of ['oled', 'light']) {
      await theme(name);
      await m.run('if (!document.querySelector("#still-settings").hidden) document.getElementById("still-pages").contentDocument.querySelector(".st-settings-close").click();');
      await wait(300);
      await m.run('StillChrome.showSettings(); document.getElementById("still-pages").contentDocument.querySelector("main").scrollTop = 0;');
      await wait(900);
      await shot(`${name}-close-rest`, '#still-pages .st-settings-head', 12);
      // Hover the close button: Marionette moves its own virtual pointer.
      const close = await m.run('const r = document.getElementById("still-pages").contentDocument.querySelector(".st-settings-close").getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2];');
      await m.send('WebDriver:PerformActions', { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [{ type: 'pointerMove', x: Math.round(close[0]), y: Math.round(close[1]) }] }] });
      await wait(400);
      await shot(`${name}-close-hover`, '#still-pages .st-settings-head', 12);
      await m.send('WebDriver:PerformActions', { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [{ type: 'pointerMove', x: 5, y: 600 }] }] });
      await m.send('WebDriver:ReleaseActions', {});

      // Side chat: harness list (T3 Code) and the reasoning bars.
      const harness = await m.runAsync(`const done = arguments[arguments.length - 1];
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        (async () => {
          for (let i = 0; i < 60 && !document.getElementById("still-pages").contentDocument.querySelector(".icon-select"); i++) await wait(250);
          const button = document.getElementById("still-pages").contentDocument.querySelector(".icon-select");
          if (!button) return null;
          button.scrollIntoView({ block: "center" });
          button.click();
          await wait(400);
          return [...document.getElementById("still-pages").contentDocument.querySelectorAll(".icon-select-menu:not([hidden]) .icon-select-option")].map((o) =>
            ({ name: o.querySelector(".icon-select-name").textContent, logo: o.querySelector("img")?.getAttribute("src") || "letter " + (o.querySelector(".logo-letter")?.textContent || "") }));
        })().then(done, (e) => done(String(e)));`);
      console.log('harness list:', JSON.stringify(harness));
      if (harness) await shot(`${name}-harness-list`, '#still-pages .icon-select-menu:not([hidden])', 14);
      await m.run('document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); document.getElementById("still-pages").contentDocument.querySelector(".icon-select-menu:not([hidden])") && document.getElementById("still-pages").contentDocument.querySelector(".icon-select").click();');
      await wait(300);
      const hasEffort = await m.run('const s = document.getElementById("still-pages").contentDocument.querySelector(".effort-meter"); if (!s) return false; s.scrollIntoView({ block: "center" }); return true;');
      if (hasEffort) {
        await wait(700);
        const meter = () => m.run(`const g = document.getElementById("still-pages").contentDocument.querySelector(".effort-meter");
          const steps = [...g.querySelectorAll(".effort-step")], words = [...g.querySelectorAll(".effort-word")];
          return { role: g.getAttribute("role"), now: Number(g.getAttribute("aria-valuenow")), text: g.getAttribute("aria-valuetext"),
            words: words.map((w) => w.textContent), on: words.findIndex((w) => w.classList.contains("on")),
            lit: steps.map((s) => s.classList.contains("lit")), heights: steps.map((s) => Math.round(s.getBoundingClientRect().height)),
            ultrathink: words.some((w) => /ultra/i.test(w.title)),
            wider: words.some((w) => w.scrollWidth > w.clientWidth + 1) };`);
        const rest = await meter();
        console.log('reasoning meter:', JSON.stringify(rest));
        assert.equal(rest.role, 'slider');
        assert.equal(rest.on, rest.now, 'the chosen word is the level');
        assert.deepEqual(rest.lit, rest.lit.map((_, i) => i <= rest.now), 'steps up to the level are lit');
        assert.ok(rest.heights.every((h, i) => i === 0 || h > rest.heights[i - 1]), 'each step is taller than the one before');
        assert.equal(rest.wider, false, 'the words fit under their steps');
        await shot(`${name}-meter-rest`, '#still-pages .effort-row', 10);
        // Drag with Marionette's pointer from the first step to the last and
        // catch the fill on its way up.
        const ends = await m.run(`const steps = [...document.getElementById("still-pages").contentDocument.querySelectorAll(".effort-step")];
          return steps.map((s) => { const b = s.getBoundingClientRect(); return [Math.round(b.left + b.width / 2), Math.round(b.bottom - 3)]; });`);
        await m.send('WebDriver:PerformActions', { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [
          { type: 'pointerMove', x: ends[0][0], y: ends[0][1] }, { type: 'pointerDown', button: 0 },
          { type: 'pointerMove', duration: 160, x: ends.at(-1)[0], y: ends.at(-1)[1] }, { type: 'pointerUp', button: 0 }] }] });
        await wait(90);
        await shot(`${name}-meter-rising`, '#still-pages .effort-row', 10);
        await wait(600);
        const top = await meter();
        await shot(`${name}-meter-top`, '#still-pages .effort-row', 10);
        console.log('after drag to the end:', top.text);
        assert.equal(top.now, rest.words.length - 1);
        // A click lands on the step under it.
        await m.send('WebDriver:PerformActions', { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [
          { type: 'pointerMove', x: ends[1][0], y: ends[1][1] }, { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }] }] });
        await wait(500);
        assert.equal((await meter()).now, 1);
        // Hovering previews: unlit steps up to the pointer brighten.
        await m.send('WebDriver:PerformActions', { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [
          { type: 'pointerMove', x: ends.at(-2)[0], y: ends.at(-2)[1] }] }] });
        await wait(250);
        assert.ok(await m.run('return document.getElementById("still-pages").contentDocument.querySelectorAll(".effort-step.ghost").length > 0;'), 'hover previews the level');
        await shot(`${name}-meter-hover`, '#still-pages .effort-row', 10);
        await m.send('WebDriver:PerformActions', { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [{ type: 'pointerMove', x: 5, y: 600 }] }] });
        await m.send('WebDriver:ReleaseActions', {});
        // Keys: Home goes to the first level, ArrowRight one up.
        await m.run('const g = document.getElementById("still-pages").contentDocument.querySelector(".effort-meter"); g.focus(); g.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true })); g.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));');
        assert.equal((await meter()).now, 1);
      } else console.log('no reasoning choice for this harness and model');

      // Ultracode: green when on, the plain switch colour when off.
      const ultra = await m.run('const row = document.getElementById("still-pages").contentDocument.querySelector(".st-settings-row.ultracode"); if (!row) return null; row.scrollIntoView({ block: "center" }); return row.getAttribute("aria-checked");');
      if (ultra !== null) {
        await wait(200);
        if (ultra === 'true') await m.run('document.getElementById("still-pages").contentDocument.querySelector(".st-settings-row.ultracode").click();');
        await wait(350);
        await shot(`${name}-ultracode-off`, '#still-pages .st-settings-row.ultracode', 8);
        await m.run('document.getElementById("still-pages").contentDocument.querySelector(".st-settings-row.ultracode").click();');
        await wait(350);
        await shot(`${name}-ultracode-on`, '#still-pages .st-settings-row.ultracode', 8);
        const colour = await m.run(`const track = document.getElementById("still-pages").contentDocument.querySelector(".st-settings-row.ultracode .st-switch");
          const current = getComputedStyle(track).backgroundColor;
          track.style.background = "color-mix(in srgb, var(--still-switch-on) 100%, transparent)";
          const expected = getComputedStyle(track).backgroundColor;
          track.style.removeProperty("background");
          return [current, expected];`);
        console.log('ultracode on:', colour);
        assert.equal(colour[0], colour[1]);
        // Back off, as it was.
        await m.run('document.getElementById("still-pages").contentDocument.querySelector(".st-settings-row.ultracode").click();');
      } else console.log('no Ultracode switch for this harness and model');

      // The import picker, opened as the button's import mode opens it.
      await m.run('document.getElementById("still-pages").contentDocument.querySelector(".st-settings-close").click();');
      await wait(300);
      await m.run(`StillChrome.showSettings();`);
      await wait(700);
      await m.run(`const more = document.getElementById("still-pages").contentDocument.querySelector(".st-more"); if (more.getAttribute("aria-expanded") !== "true") more.click();
        document.getElementById("still-pages").contentDocument.querySelector(".import-toggle").scrollIntoView({ block: "center" });`);
      await wait(300);
      // Hover the last row of the group: its fill must follow the corners.
      const last = await m.run('const r = document.getElementById("still-pages").contentDocument.querySelector(".import-toggle").getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2, getComputedStyle(document.getElementById("still-pages").contentDocument.querySelector(".import-toggle").closest(".st-settings-rows")).borderBottomLeftRadius, getComputedStyle(document.getElementById("still-pages").contentDocument.querySelector(".import-toggle").closest(".st-settings-rows")).overflow];');
      assert.deepEqual(last.slice(2), ['12px', 'hidden'], 'the group rounds what is in it');
      await m.send('WebDriver:PerformActions', { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [{ type: 'pointerMove', x: Math.round(last[0]), y: Math.round(last[1]) }] }] });
      await wait(300);
      await shot(`${name}-last-row-hover`, '#still-pages [data-group="more"] .st-settings-rows', 14);
      await m.send('WebDriver:PerformActions', { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [{ type: 'pointerMove', x: 5, y: 600 }] }] });
      await m.send('WebDriver:ReleaseActions', {});
      await m.run('document.getElementById("still-pages").contentDocument.querySelector(".import-toggle").click();');
      await m.runAsync(`const done = arguments[arguments.length - 1];
        (async () => { for (let i = 0; i < 80 && !document.getElementById("still-pages").contentDocument.querySelector(".import-picker .logo-row, .import-picker .import-other"); i++) await new Promise((r) => setTimeout(r, 100)); })().then(() => done(true));`);
      await wait(500);
      // Pick a Windows browser with locked sign-ins when there is one, else
      // Firefox; its pills show, all on.
      const pick = mode === 'fake' ? idOf('Firefox') : (found.find((b) => b.locked.length)?.id || found[0]?.id);
      if (pick) {
        await m.run('document.getElementById("still-pages").contentDocument.querySelector(`.import-picker .logo-pick[data-id="${arguments[0]}"]`)?.click();', [pick]);
        await wait(600);
      }
      await m.run('document.getElementById("still-pages").contentDocument.querySelector(".import-picker").scrollIntoView({ block: "center" });');
      await wait(300);
      await shot(`${name}-import-picker`, '#still-pages .import-picker', 14);
    }

    if (mode === 'fake') {
      // Import everything Firefox offers, for real, into this throwaway profile.
      const said = await m.runAsync(`const done = arguments[arguments.length - 1];
        (async () => {
          document.getElementById("still-pages").contentDocument.querySelector(".import-run").click();
          for (let i = 0; i < 200 && !document.getElementById("still-pages").contentDocument.querySelector(".import-result.shown"); i++) await new Promise((r) => setTimeout(r, 100));
          return document.getElementById("still-pages").contentDocument.querySelector(".import-result")?.textContent || "";
        })().then(done, (e) => done(String(e)));`);
      console.log('firefox import said:', said);
      await wait(300);
      await m.run('document.getElementById("still-pages").contentDocument.querySelector(".import-picker").scrollIntoView({ block: "center" });');
      await shot('light-import-done', '#still-pages .import-picker', 14);
      const facts = await m.runAsync(`const done = arguments[arguments.length - 1];
        (async () => {
          const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs");
          const page = await PlacesUtils.history.fetch("https://firefox-import-one.example/", { includeVisits: true });
          const folder = (await PlacesUtils.bookmarks.search({ title: "From Firefox" }))[0];
          const tree = folder ? await PlacesUtils.promiseBookmarksTree(folder.guid) : null;
          const titles = [];
          const walk = (node) => { if (node.uri) titles.push(node.title); (node.children || []).forEach(walk); };
          if (tree) walk(tree);
          return { visits: page?.visits?.length || 0, title: page?.title, bookmarks: titles.sort(), folders: (tree?.children || []).map((c) => c.title),
            cookie: Services.cookies.cookieExists(".firefox-import-one.example", "/", "sid", {}),
            expired: Services.cookies.cookieExists(".firefox-import-one.example", "/", "old", {}),
            container: Services.cookies.cookieExists(".firefox-import-one.example", "/", "jar", {}) };
        })().then(done, (e) => done(String(e)));`);
      console.log('after firefox import:', JSON.stringify(facts));
      assert.equal(facts.visits, 3);
      assert.deepEqual(facts.bookmarks, ['Fox one', 'Fox three', 'Fox two']);
      assert.equal(facts.cookie, true);
      assert.equal(facts.expired, false);
      assert.equal(facts.container, false);
      assert.match(said, /^Brought over 1 sign-in cookie, 3 bookmarks, and 3 pages of history from Firefox\./);

      // Chromium through Firefox's own importer: bookmarks and history.
      await m.run('document.getElementById("still-pages").contentDocument.querySelector(`.import-picker .logo-pick[data-id="${arguments[0]}"]`).click();', [idOf('Chromium')]);
      await wait(300);
      const kinds = await m.run('return [...document.getElementById("still-pages").contentDocument.querySelectorAll(".import-kind")].map((k) => k.dataset.kind);');
      console.log('chromium offers:', kinds);
      const chromiumSaid = await m.runAsync(`const done = arguments[arguments.length - 1];
        (async () => {
          document.getElementById("still-pages").contentDocument.querySelector(".import-run").click();
          for (let i = 0; i < 300 && !document.getElementById("still-pages").contentDocument.querySelector(".import-result.shown"); i++) await new Promise((r) => setTimeout(r, 100));
          const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs");
          const mark = await PlacesUtils.bookmarks.fetch({ url: "https://chromium-import.example/" });
          const page = await PlacesUtils.history.fetch("https://chromium-history.example/");
          return { said: document.getElementById("still-pages").contentDocument.querySelector(".import-result")?.textContent || "", mark: Boolean(mark), page: Boolean(page) };
        })().then(done, (e) => done(String(e)));`);
      console.log('chromium import:', JSON.stringify(chromiumSaid));
      assert.equal(chromiumSaid.mark, true);
      assert.equal(chromiumSaid.page, true);
      await m.run('document.getElementById("still-pages").contentDocument.querySelector(".import-picker").scrollIntoView({ block: "center" });');
      await shot('light-import-chromium-done', '#still-pages .import-picker', 14);

      // Inside the sandbox those folders are not there: Still says so instead of
      // "none was found", and takes the one file or folder that is handed over.
      await m.run(`const { StillHost } = ChromeUtils.importESModule("resource://still/StillHost.sys.mjs");
        const { StillImport } = ChromeUtils.importESModule("resource://still/StillImport.sys.mjs");
        window.stillReal = { pick: StillImport.pick, sandboxed: Object.getOwnPropertyDescriptor(StillHost, "sandboxed") };
        Object.defineProperty(StillHost, "sandboxed", { configurable: true, get: () => true });
        window.stillHanded = [];
        StillImport.pick = async (win, { folder }) => { const [wanted, path] = window.stillHanded.shift(); return wanted === (folder ? "folder" : "file") ? path : ""; };
        document.getElementById("still-pages").contentDocument.querySelector(".st-settings-close").click();`);
      await wait(400);
      await m.run('StillChrome.showSettings({ importing: true });');
      await wait(1200);
      const picker = () => m.run(`const p = document.getElementById("still-pages").contentDocument.querySelector(".import-picker");
        return { text: p.querySelector(".import-empty")?.textContent, main: p.querySelector(".import-run").textContent, logos: p.querySelectorAll(".logo-pick").length,
          said: p.querySelector(".import-result.shown")?.textContent || "", kinds: [...p.querySelectorAll(".import-kind")].map((k) => k.dataset.kind) };`);
      const hand = async (kind, file) => {
        await m.run(`window.stillHanded.push([arguments[0], arguments[1]]);
          document.getElementById("still-pages").contentDocument.querySelector(arguments[0] === "folder" ? ".import-folder" : ".import-run").click();`, [kind, file]);
        await wait(1200);
        return picker();
      };
      const told = await picker();
      assert.match(told.text, /^Still cannot look into other browsers' folders\./);
      assert.deepEqual([told.main, told.logos], ['Open a bookmarks file…', 0]);
      await shot('light-import-sandbox', '#still-pages .import-picker', 14);
      const file = path.join(fakeHome, 'bookmarks.html');
      fs.writeFileSync(file, '<!DOCTYPE NETSCAPE-Bookmark-file-1><DL><p><DT><A HREF="https://handed-over.example/">Handed over</A></DL>');
      assert.equal((await hand('file', file)).said, 'Brought over 1 bookmark from bookmarks.html.');
      assert.equal(await m.runAsync(`const done = arguments[arguments.length - 1]; const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs");
        PlacesUtils.bookmarks.fetch({ url: "https://handed-over.example/" }).then((mark) => done(mark?.title), (e) => done(String(e)));`), 'Handed over');
      assert.match((await hand('folder', fakeHome)).said, /^No bookmarks, history or sign-ins in that folder\./);
      assert.deepEqual((await hand('folder', path.join(fakeHome, '.config', 'mozilla', 'firefox', 'test1234.default-release'))).kinds, ['signins', 'bookmarks', 'history'], 'a profile folder');
      assert.deepEqual((await hand('folder', path.join(fakeHome, '.config', 'chromium'))).kinds, ['bookmarks', 'history'], "or the browser's own");
      await m.run(`document.getElementById("still-pages").contentDocument.querySelector(".import-details .import-run").click();`);
      await wait(1500);
      assert.match((await picker()).said, /from Chromium\.$/);
      await m.run(`ChromeUtils.importESModule("resource://still/StillImport.sys.mjs").StillImport.pick = window.stillReal.pick;
        Object.defineProperty(ChromeUtils.importESModule("resource://still/StillHost.sys.mjs").StillHost, "sandboxed", window.stillReal.sandboxed);`);
    }
    if (mode === 'real') {
      // Browsers on a mounted Windows drive: bring over Edge's history and
      // Opera GX's bookmarks for real, into this throwaway profile only.
      const runImport = (id, kinds) => m.runAsync(`const done = arguments[arguments.length - 1];
        (async () => {
          document.getElementById("still-pages").contentDocument.querySelector(\`.import-picker .logo-pick[data-id="\${arguments[0]}"]\`).click();
          await new Promise((r) => setTimeout(r, 300));
          for (const pill of document.getElementById("still-pages").contentDocument.querySelectorAll(".import-kind:not(.locked)")) {
            if ((pill.getAttribute("aria-checked") === "true") !== arguments[1].includes(pill.dataset.kind)) pill.click();
          }
          document.getElementById("still-pages").contentDocument.querySelector(".import-run").click();
          for (let i = 0; i < 1200 && !document.getElementById("still-pages").contentDocument.querySelector(".import-result.shown"); i++) await new Promise((r) => setTimeout(r, 100));
          return document.getElementById("still-pages").contentDocument.querySelector(".import-result")?.textContent || "";
        })().then(done, (e) => done(String(e)));`, [id, kinds]);
      const edge = idOf('Edge on Windows');
      if (edge) {
        const said = await runImport(edge, ['history']);
        console.log('Edge on Windows:', said);
        assert.match(said, /Brought over [\d,]+ pages? of history from Edge on Windows( \(\w+\))?\./);
      }
      const gx = idOf('Opera GX on Windows');
      if (gx) {
        const said = await runImport(gx, ['bookmarks']);
        console.log('Opera GX on Windows:', said);
        assert.match(said, /Brought over [\d,]+ bookmarks? from Opera GX on Windows( \(\w+\))?\./);
        await m.run('document.getElementById("still-pages").contentDocument.querySelector(".import-picker").scrollIntoView({ block: "center" });');
        await wait(300);
        await shot('light-import-windows-done', '#still-pages .import-picker', 14);
      }
    }
    console.log('screenshots:\n' + shots.join('\n'));
  } finally {
    await session.stop();
    if (fakeHome) fs.rmSync(fakeHome, { recursive: true, force: true });
  }
}

main().catch((error) => { console.error(error); process.exit(1); });

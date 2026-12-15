// The history panel, as on the phone: pages under their day with the site's
// icon (a black one recoloured on dark), title and short address; a run of
// the same page shows once; typing searches; Escape clears, then closes;
// arrows walk the list. Screenshots in OLED, dark and light go to the folder.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { launch } = require('./session');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const out = process.argv[2] || path.join(require('node:os').tmpdir(), 'still-history');

// A black square, the kind of one-colour icon that sinks into OLED.
const BLACK = 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect x="4" y="4" width="24" height="24" rx="5" fill="#000"/></svg>').toString('base64');

async function main() {
  fs.mkdirSync(out, { recursive: true });
  const session = await launch({ headless: true, args: ['--width', '1280', '--height', '900'] });
  const m = session.marionette;
  const panel = () => m.run(`const p = document.querySelector(".utility-panel");
    return { hidden: p.hidden, days: [...p.querySelectorAll(".history-day")].map((d) => d.textContent),
      rows: [...p.querySelectorAll(".history-row")].map((r) => [r.querySelector(".history-copy span").textContent, r.querySelector(".history-copy small").textContent]),
      focused: document.activeElement?.className || "", search: p.querySelector(".history-search")?.value };`);
  try {
    await m.chrome();
    await wait(1500);
    await m.runAsync(`const done = arguments[arguments.length - 1];
      const now = Date.now();
      const at = (ms) => new Date(now - ms);
      const yesterday = new Date(); yesterday.setDate(yesterday.getDate() - 1); yesterday.setHours(12, 0, 0, 0);
      (async () => {
        await PlacesUtils.history.insertMany([
          { url: "https://github.com/mozilla", title: "Mozilla on GitHub", visits: [{ date: yesterday }] },
          { url: "https://login.example.com/a/1", title: "Example sign-in", visits: [{ date: at(60000) }] },
          { url: "https://login.example.com/welcome", title: "Example sign-in", visits: [{ date: at(50000) }] },
          { url: "https://login.example.com/admin", title: "Example sign-in", visits: [{ date: at(40000) }] },
          { url: "https://news.example.org/today?id=5", title: "Calm news of the day", visits: [{ date: at(30000) }] },
          { url: "https://en.wikipedia.org/wiki/Lighthouse", title: "Lighthouse - Wikipedia", visits: [{ date: at(20000) }] }
        ]);
        await PlacesUtils.favicons.setFaviconForPage(Services.io.newURI("https://github.com/mozilla"), Services.io.newURI("https://github.com/favicon.svg"),
          Services.io.newURI(arguments[0]), 0, false).catch((e) => dump("favicon " + e + "\\n"));
        done(true);
      })().catch((e) => done(String(e)));`, [BLACK]);

    const open = async () => {
      await m.run('StillChrome.state.utilityMode = "history"; document.querySelector(".utility-button").click();');
      await wait(700);
    };
    await open();
    let seen = await panel();
    assert.equal(seen.hidden, false);
    assert.deepEqual(seen.days, ['Today', 'Yesterday']);
    assert.deepEqual(seen.rows, [
      ['Lighthouse - Wikipedia', 'en.wikipedia.org/wiki/Lighthouse'],
      ['Calm news of the day', 'news.example.org/today?id=5'],
      ['Example sign-in', 'login.example.com/admin'],
      ['Mozilla on GitHub', 'github.com/mozilla']
    ], 'newest first, short addresses, the sign-in hops once (where it ended)');
    assert.equal(seen.focused, 'history-search', 'the search is ready for typing');
    assert.deepEqual(await m.run('return [...document.querySelectorAll(".history-row .history-letter")].map((l) => l.textContent);'), ['W', 'E', 'E'],
      'sites without an icon show the letter of their name');
    // The black icon on a dark theme takes the text colour.
    await m.run('StillChrome.applyTheme("oled");');
    await m.run('document.querySelector(".utility-button").click();');
    await wait(200);
    await open();
    assert.equal(await m.run('const row = [...document.querySelectorAll(".history-row")].find((r) => /GitHub/.test(r.textContent)); return row.querySelector(".history-icon").className;'),
      'history-icon recolour', 'a black icon is recoloured on OLED');
    fs.writeFileSync(path.join(out, 'history-oled.png'), Buffer.from(await m.screenshot(), 'base64'));

    // Typing searches all of history.
    await m.run('const s = document.querySelector(".history-search"); s.value = "wiki"; s.dispatchEvent(new Event("input"));');
    await wait(500);
    seen = await panel();
    assert.deepEqual(seen.rows.map((row) => row[0]), ['Lighthouse - Wikipedia']);
    await m.run('const s = document.querySelector(".history-search"); s.value = "nothing like this"; s.dispatchEvent(new Event("input"));');
    await wait(500);
    assert.match(await m.run('return document.querySelector(".history-list").textContent;'), /Nothing in your history matches/);

    // Escape clears the words first, then closes the panel.
    const key = (value) => m.send('WebDriver:PerformActions', { actions: [{ type: 'key', id: 'keys', actions: [{ type: 'keyDown', value }, { type: 'keyUp', value }] }] });
    await m.run('document.querySelector(".history-search").focus();');
    await key('');
    await wait(500);
    seen = await panel();
    assert.equal(seen.hidden, false);
    assert.equal(seen.search, '');
    assert.equal(seen.rows.length, 4);
    // Arrows walk from the search into the list.
    await key('');
    await key('');
    const focusedText = await m.run('return document.activeElement.className + " " + document.activeElement.textContent;');
    assert.match(focusedText, /^history-row .?Calm news/, 'arrows walk into the list');
    await key('');
    await key('');
    assert.equal((await panel()).focused, 'history-search');
    await key('');
    await wait(300);
    assert.equal((await panel()).hidden, true, 'Escape on an empty search closes');
    assert.match((await panel()).focused, /utility-button/, 'Escape returns focus to the toolbar');

    for (const theme of ['dark', 'light']) {
      await m.run('StillChrome.applyTheme(arguments[0]);', [theme]);
      await wait(300);
      await open();
      fs.writeFileSync(path.join(out, `history-${theme}.png`), Buffer.from(await m.screenshot(), 'base64'));
      await m.run('document.querySelector(".utility-button").click();');
      await wait(200);
    }
    // Reopen before Places resolves. Only the latest opening may append rows.
    assert.equal(await m.runAsync(`const done = arguments[arguments.length - 1];
      PlacesUtils.bookmarks.insertTree({ guid: PlacesUtils.bookmarks.unfiledGuid, children: [
        { url: "https://github.com/mozilla", title: "Mozilla on GitHub" },
        { url: "https://en.wikipedia.org/wiki/Lighthouse", title: "Lighthouse" }
      ] }).then(() => done(true), e => done(String(e)));`), true);
    for (const theme of ['oled', 'dark', 'light']) {
      await m.run(`StillChrome.applyTheme(arguments[0]);
        StillChrome.state.utilityMode = "bookmarks";
        const button = document.querySelector(".utility-button");
        button.click(); button.click(); button.click();`, [theme]);
      await wait(500);
      const bookmarks = await m.run(`const panel = document.querySelector('.utility-panel');
        const row = panel.querySelector('[title="https://github.com/mozilla"]');
        return [panel.querySelectorAll('.action').length, row?.querySelector('small')?.textContent,
          row?.querySelector('img')?.src.startsWith('data:image/'),
          panel.querySelector('[title="https://en.wikipedia.org/wiki/Lighthouse"] .history-letter')?.textContent];`);
      assert.deepEqual(bookmarks, [1, 'github.com/mozilla', true, 'W']);

      await m.run('document.querySelector(".utility-button").click();');
    }
    // Leave the built-in Mozilla icons and the missing-icon case in the capture.
    assert.equal(await m.runAsync(`const done = arguments[arguments.length - 1];
      PlacesUtils.bookmarks.fetch({ url: "https://github.com/mozilla" })
        .then(item => PlacesUtils.bookmarks.remove(item.guid)).then(() => done(true), e => done(String(e)));`), true);
    for (const theme of ['oled', 'dark', 'light']) {
      await m.run('StillChrome.applyTheme(arguments[0]); document.querySelector(".utility-button").click();', [theme]);
      await wait(500);
      assert.equal(await m.run(`return !!document.querySelector('.utility-panel [title="https://github.com/mozilla"]');`), false);
      fs.writeFileSync(path.join(out, `bookmarks-${theme}.png`), Buffer.from(await m.screenshot(), 'base64'));
      await m.run('document.querySelector(".utility-button").click();');
    }
    console.log('PASS history and bookmarks');
  } finally {
    await session.stop();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });

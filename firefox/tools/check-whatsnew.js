// What's new after an update: the first start of a new version shows the
// release's notes (firefox/whatsnew/<version>/) once, in the shared
// StillUI.whatsNew window over Still: title, summary, pictures that load,
// New and Changed with the old way struck through. Continue closes it and it
// does not come back; a new profile starts quietly; Settings, Updates opens
// it again. Screenshots in OLED, dark and light go to the folder given.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { launch } = require('./session');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const out = process.argv[2] || path.join(require('node:os').tmpdir(), 'still-whatsnew');
const root = path.resolve(__dirname, '..', '..');
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const notes = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'whatsnew', version, 'whatsnew.json'), 'utf8'));

async function main() {
  fs.mkdirSync(out, { recursive: true });
  // As if the version before had run in this profile.
  const session = await launch({ headless: true, args: ['--width', '1280', '--height', '800'], prefs: { 'still.whatsnew.seen': '0.0.1', 'still.theme': 'oled' } });
  const m = session.marionette;
  const capture = async (name) => {
    const shot = await m.send('WebDriver:TakeScreenshot', { full: false, hash: false });
    fs.writeFileSync(path.join(out, `${name}.png`), Buffer.from(shot.value || shot, 'base64'));
  };
  const seen = () => m.run(`const frame = document.getElementById("still-whatsnew");
    const doc = frame?.contentDocument;
    const dialog = doc?.querySelector(".st-whatsnew");
    if (!dialog) return { frame: Boolean(frame) };
    return {
      frame: true,
      open: dialog.classList.contains("st-open"),
      title: dialog.querySelector("h2")?.textContent,
      version: dialog.querySelector(".st-wn-version")?.textContent,
      kicker: dialog.querySelector(".st-wn-kicker")?.textContent,
      summary: dialog.querySelector(".st-wn-sum")?.textContent,
      pictures: [...dialog.querySelectorAll(".st-wn-media img")].map((img) => [img.complete && img.naturalWidth > 0, img.alt]),
      groups: [...dialog.querySelectorAll(".st-wn-group h3, .st-wn-group summary")].map((h) => h.querySelector(".st-wn-label").textContent),
      struck: [...dialog.querySelectorAll(".st-wn-was s")].map((s) => s.textContent),
      theme: doc.documentElement.dataset.stillTheme,
      focused: doc.activeElement?.textContent || ""
    };`);
  const waitFor = async (test, label, ms = 6000) => {
    const end = Date.now() + ms;
    let last;
    while (Date.now() < end) { last = await seen(); if (test(last)) return last; await wait(150); }
    throw new Error(`${label}: ${JSON.stringify(last)}`);
  };
  const close = async (how) => {
    if (how === 'continue') await m.run('document.getElementById("still-whatsnew").contentDocument.querySelector(".st-review-foot .st-primary").click();');
    else await m.run(`const doc = document.getElementById("still-whatsnew").contentDocument;
      doc.querySelector(".st-whatsnew").dispatchEvent(new doc.defaultView.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));`);
    await waitFor((s) => !s.frame, `closing with ${how}`);
  };

  try {
    await m.chrome();
    let state = await waitFor((s) => s.open && s.pictures?.every(([loaded]) => loaded), 'shown after the update', 12000);
    assert.equal(state.version, `Still ${version}`);
    assert.equal(state.title, notes.new[0].title);
    assert.equal(state.kicker, "What's new");
    assert.equal(state.summary, notes.new[0].line);
    // A version without a picture of its own shows Still's mark.
    assert.equal(state.pictures.length, notes.new.filter((item) => item.media).length || 1, 'every headline picture loads');
    // The interactive rail presents three headlines before the extra list.
    const headlineCount = notes.new[0].demo === 'tabs' ? 3 : 1;
    assert.deepEqual(state.groups, [notes.new.length > headlineCount && 'Also new', notes.changed?.length && 'Changed', notes.removed?.length && 'Removed'].filter(Boolean));
    assert.deepEqual(state.struck, (notes.changed || []).map((item) => item.was).filter(Boolean), 'the old way is struck through');
    const geometry = await m.run(`const doc = document.getElementById("still-whatsnew").contentDocument;
      const panel = doc.querySelector(".st-whatsnew"), button = panel.querySelector(".st-primary");
      const outer = panel.getBoundingClientRect(), inner = button.getBoundingClientRect();
      return [inner.left - outer.left, outer.bottom - inner.bottom, outer.right - inner.right,
        parseFloat(doc.defaultView.getComputedStyle(panel).borderBottomLeftRadius) - inner.height / 2];`);
    assert.ok(geometry.every(v => Math.abs(v - geometry[0]) < 1), 'Continue and the outer corners share a centre');
    assert.equal(state.theme, 'oled', 'it wears Still\'s theme');
    state = await waitFor((s) => s.focused === 'Continue', 'Continue has the focus', 3000);
    assert.equal(await m.run('return Services.prefs.getStringPref("still.whatsnew.seen", "");'), version);
    await wait(700);
    await capture('whatsnew-oled');
    if (notes.new[0].demo === 'tabs') {
      const titles = await m.run(`const doc = document.getElementById("still-whatsnew").contentDocument;
        const buttons = doc.querySelectorAll(".st-wn-rail button");
        const title = () => doc.querySelector('.st-wn-page[aria-hidden="false"] h2').textContent;
        buttons[1].click();
        const second = title();
        buttons[1].dispatchEvent(new doc.defaultView.KeyboardEvent("keydown", {key:"ArrowRight", bubbles:true}));
        return [second, title()];`);
      assert.deepEqual(titles, notes.new.slice(1, 3).map(item => item.title));
    }
    await close('continue');

    // Once per version: the next start says nothing.
    await m.run('StillChrome.whatsNew.afterUpdate();');
    await wait(2000);
    assert.equal((await seen()).frame, false, 'shown once per version');

    // A new profile has nothing that changed to tell about.
    await m.run('Services.prefs.clearUserPref("still.whatsnew.seen"); StillChrome.whatsNew.afterUpdate();');
    await wait(2000);
    assert.equal((await seen()).frame, false, 'a new profile starts quietly');
    assert.equal(await m.run('return Services.prefs.getStringPref("still.whatsnew.seen", "");'), version);

    // Settings, Updates: What's new in <version> opens it again.
    await m.run('StillChrome.showSettings({ section: "updates" });');
    await wait(1500);
    const row = await m.run(`const row = document.getElementById("still-pages").contentDocument.querySelector("[data-row=whatsnew]");
      if (!row || row.hidden) return null; row.click(); return row.textContent;`);
    assert.equal(row, `What's newWhat changed in ${version}`);
    await waitFor((s) => s.open, 'opened from Settings');
    await close('escape');

    for (const theme of ['dark', 'light']) {
      await m.run(`StillChrome.applyTheme(arguments[0]); StillChrome.whatsNew.show();`, [theme]);
      state = await waitFor((s) => s.open && s.pictures?.every(([loaded]) => loaded), `shown in ${theme}`);
      assert.equal(state.theme, theme);
      await wait(700);
      await capture(`whatsnew-${theme}`);
      await close('continue');
    }
    if (notes.de) await german();
    console.log(`PASS what's new: once after an update, pictures, themes, quiet on a new profile, again from Settings (${out})`);
  } finally {
    await session.stop();
  }
}

// The same notes in German, item by item, for a Still in German.
async function german() {
  for (const group of ['new', 'changed', 'removed']) assert.equal((notes.de[group] || []).length, (notes[group] || []).length, `${group}: as many items in German`);
  const session = await launch({ headless: true, args: ['--width', '1280', '--height', '800'], prefs: { 'still.whatsnew.seen': '0.0.1', 'still.theme': 'light', 'still.language': 'de' } });
  const m = session.marionette;
  try {
    await m.chrome();
    let state;
    for (let i = 0; i < 80 && !state?.loaded; i++) {
      await wait(150);
      state = await m.run(`const dialog = document.getElementById("still-whatsnew")?.contentDocument?.querySelector(".st-whatsnew.st-open");
        if (!dialog) return null;
        return { title: dialog.querySelector("h2").textContent, kicker: dialog.querySelector(".st-wn-kicker").textContent, version: dialog.querySelector(".st-wn-version").textContent,
          items: dialog.querySelectorAll(".st-wn-item").length, loaded: [...dialog.querySelectorAll(".st-wn-media img")].every((img) => img.complete && img.naturalWidth > 0) };`);
    }
    assert.deepEqual(state, { title: notes.de.new[0].title, kicker: 'Was ist neu', version: `Still ${version}`,
      items: notes.de.new.length - 1 + (notes.de.changed || []).length + (notes.de.removed || []).length, loaded: true });
    await wait(700);
    const shot = await m.send('WebDriver:TakeScreenshot', { full: false, hash: false });
    fs.writeFileSync(path.join(out, 'whatsnew-german.png'), Buffer.from(shot.value || shot, 'base64'));
  } finally {
    await session.stop();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

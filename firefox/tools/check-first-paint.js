// No flash: from the first picture of the window, and of every new tab, the
// ground has the colour of the theme (or of the pack) and nothing lies on it
// that does not belong there. Judged from a recorded screen (frames.js), with
// the browser slowed down so that short moments show.
//   node firefox/tools/check-first-paint.js [oled dark light pack-dark pack-light]
//   STILL_CHECK_SLOW=60 (share of one core in percent, 0 for full speed)
//   STILL_CHECK_OUT=<folder> keeps the pictures.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch } = require('./session');
const { screen, STEP } = require('./frames');
const { packBytes, addPack } = require('./fixture-pack');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const slow = Number(process.env.STILL_CHECK_SLOW ?? 60), out = process.env.STILL_CHECK_OUT || '';
const CASES = {
  oled: { theme: 'oled', ground: '#000000' }, dark: { theme: 'dark', ground: '#050605' }, light: { theme: 'light', ground: '#f2f2ee' },
  'pack-dark': { theme: 'dark', ground: '#240a2e', pack: true }, 'pack-light': { theme: 'light', ground: '#fff4d6', pack: true }
};
// Colours only: everything else of the page stays where Still has it.
const colours = ({ format, id, name, version, author, description }) => ({ format, id, name, version, author, description,
  look: [{ colors: { dark: { 'still-canvas': '#240a2e' }, light: { 'still-canvas': '#fff4d6' } } }] });
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

(async () => {
  const wanted = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(CASES), wrong = [];
  const S = await screen();
  // Left and right of what the new tab page and the start's mark hold, under the slots'
  // shade and over the line that names a loading address: ground and nothing else.
  let places = [];
  const look = ({ pixels }) => {
    const white = (x, y) => pixels.subarray((y * S.width + x) * 3, (y * S.width + x) * 3 + 3).every((part) => part === 255);
    let w = S.width, h = S.height;
    while (w > 1 && white(w - 1, 30)) w--;
    while (h > 1 && white(1, h - 1)) h--;
    assert.ok(w * STEP > 900 && h * STEP > 500, 'The window is too small to judge');
    places = [];
    for (let y = Math.ceil(240 / STEP); y < h - Math.ceil(80 / STEP); y++) {
      for (let x = 1; x < w - 2; x++) if (Math.abs(x - w / 2) * STEP > 340) places.push((y * S.width + x) * 3);
    }
  };
  const share = ({ pixels }, [r, g, b]) => places.filter((i) => Math.abs(pixels[i] - r) < 4 && Math.abs(pixels[i + 1] - g) < 4 && Math.abs(pixels[i + 2] - b) < 4).length / places.length;
  const common = ({ pixels }) => {
    const seen = new Map();
    for (const i of places) { const key = pixels.subarray(i, i + 3).toString('hex'); seen.set(key, (seen.get(key) || 0) + 1); }
    return `#${[...seen].sort((a, b) => b[1] - a[1])[0][0]}`;
  };
  const judge = (what, frames, ground, { start = false } = {}) => {
    if (out) S.sheet(frames, path.join(out, `${what.replaceAll(' ', '-')}.png`), { most: 120 });
    assert.ok(frames.length, `${what}: nothing was recorded`);
    look(frames.at(-1));
    // Until the window is there, the empty white screen.
    const from = start ? frames.findIndex((frame) => share(frame, [255, 255, 255]) < 1) : 0;
    assert.ok(from >= 0 && frames.length > from + 1, `${what}: nothing was recorded`);
    const bad = frames.slice(from).filter((frame) => share(frame, rgb(ground)) < 0.92); // its name and field slide through
    for (const frame of bad.slice(0, 6)) wrong.push(`${what}, ${frame.at - frames[from].at} ms: ${common(frame)} instead of ${ground} (${Math.round(share(frame, rgb(ground)) * 100)} % right)`);
    console.log(`${bad.length ? 'WRONG' : 'ok   '} ${what}: ${frames.length - from} pictures, ${bad.length} wrong`);
  };
  try {
    for (const name of wanted) {
      const { theme, ground, pack } = CASES[name];
      const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'still-first-'));
      const options = { profile, extension: true, wrap: S.wrap({ slow }), prefs: { 'still.language': 'en', 'still.theme': theme } };
      let session = null, tape = S.record();
      try {
        // The very first start: nothing is cached and nothing remembered.
        session = await launch(options);
        await session.marionette.chrome();
        await wait(4000);
        judge(`${name} first start`, await tape.stop(), pack ? CASES[theme].ground : ground, { start: true });
        if (pack) {
          const m = session.marionette;
          for (let i = 0; i < 200 && !await m.run('return document.getElementById("still-pages")?.dataset.ready === "true"'); i++) await wait(150);
          const added = await addPack(m, await packBytes('carnival', colours));
          assert.ok(added.ok, String(added.reason));
          await m.run('document.getElementById("still-pages").contentWindow.engine.setOn("org.still-test.carnival", true)');
          await wait(4000);
        }
        await session.stop(); session = null;
        await wait(1000);
        tape = S.record();
        session = await launch(options);
        await session.marionette.chrome();
        await wait(4000);
        judge(`${name} start`, await tape.stop(), ground, { start: true });
        for (const nth of ['first', 'second', 'third']) {
          tape = S.record();
          await wait(300);
          await session.marionette.run('StillChrome.openNewSlot()');
          await wait(3500);
          judge(`${name} ${nth} new tab`, await tape.stop(), ground);
        }
        tape = null;
      } finally {
        await tape?.stop?.().catch(() => {});
        await session?.stop();
        fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
      }
    }
  } finally { await S.stop(); }
  assert.ok(!wrong.length, wrong.join('\n'));
  console.log('Every first picture has its ground');
})().then(() => process.exit(0), (error) => { console.error(error.message); process.exit(1); });

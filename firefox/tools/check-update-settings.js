// Settings' Updates group against a scratch install and a local release
// source: the version row, a tap that checks (Checking, then Update ready
// with what is new and Restart to update), Update by itself, the previous
// version, going back and its Undo; a source folder says so. Screenshots in
// OLED, dark and light go to the folder given.
//   node firefox/tools/check-update-settings.js [screenshots] [scratch]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { launch } = require('./session');
const { run, signedReleases } = require('./test-release');

const root = path.resolve(__dirname, '..', '..');
const shots = path.resolve(process.argv[2] || path.join(require('node:os').tmpdir(), 'still-update-settings'));
const work = path.resolve(process.argv[3] || '/mnt/cachyos-volumes/ai/LinuxWork/still-update-settings');
const appDir = path.join(work, 'app');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(shots, { recursive: true });
  const { release, releases } = signedReleases(work);
  release(100, '0.9.0', 'First');
  const first = JSON.parse(fs.readFileSync(path.join(releases, 'still-desktop-linux-x64.json'), 'utf8'));
  const server = http.createServer((request, response) => {
    const file = path.join(releases, path.basename(new URL(request.url, 'http://x').pathname));
    if (!fs.existsSync(file)) { response.writeHead(404).end(); return; }
    response.writeHead(200, { 'Content-Length': fs.statSync(file).size });
    fs.createReadStream(file).pipe(response);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const env = { STILL_UPDATE_DIR: appDir, STILL_UPDATE_RELEASES: `http://127.0.0.1:${server.address().port}/`,
    HOME: path.join(work, 'home'), STILL_FIREFOX_PROFILE: path.join(work, 'profile') };
  const unpacked = path.join(work, 'unpacked');
  fs.mkdirSync(unpacked, { recursive: true });
  run('tar', ['-xzf', path.join(releases, first.file), '-C', unpacked]);
  let packages = path.join(root, 'firefox', 'agent', 'node_modules');
  if (!fs.existsSync(packages)) fs.mkdirSync(packages = path.join(work, 'node_modules'));
  fs.symlinkSync(packages, path.join(unpacked, 'firefox', 'agent', 'node_modules'));
  run(process.execPath, [path.join(unpacked, 'firefox', 'launcher.js'), 'install'], env);
  release(101, '0.9.1', 'Pages stay readable in every theme|History shows each site\'s icon');

  const session = await launch({ headless: true, args: ['--width', '1200', '--height', '900'], prefs: {
    'still.update.command': process.execPath,
    'still.update.args': JSON.stringify([path.join(appDir, 'current', 'firefox', 'launcher.js')]),
    'still.update.env': JSON.stringify(env)
  } });
  const m = session.marionette;
  const row = () => m.run(`const row = document.getElementById("still-pages").contentDocument.querySelector("[data-row=update]");
    const auto = document.getElementById("still-pages").contentDocument.querySelector("[data-row=auto]");
    const back = document.getElementById("still-pages").contentDocument.querySelector("[data-row=back]");
    return { title: row.querySelector("strong").textContent, note: row.querySelector("small").textContent,
      action: row.querySelector(".st-update-action").hidden ? "" : row.querySelector(".st-update-action").textContent,
      auto: auto && !auto.hidden ? auto.getAttribute("aria-checked") : "hidden", back: !back || back.hidden ? "" : back.textContent };`);
  // The tick stands only after a check that worked.
  const tick = () => m.run(`const { iconNode } = ChromeUtils.importESModule("resource://still/StillIcons.sys.mjs");
    const drawn = (svg) => [...svg.querySelectorAll("[d], [points]")].map((part) => part.getAttribute("d") || part.getAttribute("points")).join();
    return drawn(document.getElementById("still-pages").contentDocument.querySelector("[data-row=update] svg")) === drawn(iconNode(document, "check"));`);
  const until = async (test, what) => {
    for (let i = 0; i < 80; i++) { const seen = await row(); if (test(seen)) return seen; await wait(150); }
    throw new Error(`Timed out waiting for ${what}: ${JSON.stringify(await row())}`);
  };
  const open = async () => {
    await m.run('StillChrome.showSettings({ section: "updates" });');
    await wait(600);
    await m.run('document.getElementById("still-pages").contentDocument.querySelector("[data-group=updates]").scrollIntoView({ block: "center" });');
  };
  try {
    await m.chrome();
    await wait(1500);
    await open();
    let seen = await until((s) => /^Still 0\.9\.0/.test(s.title), 'the version');
    assert.deepEqual(seen, { title: 'Still 0.9.0', note: 'Not checked yet', action: '', auto: 'true', back: '' });
    assert.equal(await tick(), false, 'no tick before a check');
    fs.writeFileSync(path.join(shots, 'updates-before-oled.png'), Buffer.from(await m.screenshot(), 'base64'));

    // A tap checks: Checking first, then the new build with what is new.
    await m.run('document.getElementById("still-pages").contentDocument.querySelector("[data-row=update]").click();');
    assert.equal((await row()).note, 'Checking');
    seen = await until((s) => s.title.startsWith('Update ready'), 'the update');
    assert.deepEqual(seen, { title: 'Update ready, 0.9.1', note: 'Pages stay readable in every theme\nHistory shows each site\'s icon\nInstalls when you close Still',
      action: 'Restart to update', auto: 'true', back: '' });
    for (const theme of ['oled', 'dark', 'light']) {
      await m.run('StillChrome.applyTheme(arguments[0]);', [theme]);
      await wait(300);
      fs.writeFileSync(path.join(shots, `updates-ready-${theme}.png`), Buffer.from(await m.screenshot(), 'base64'));
    }
    await m.run('StillChrome.applyTheme("oled");');

    // Update by itself off: the switch says so and the note drops its line.
    await m.run('document.getElementById("still-pages").contentDocument.querySelector("[data-row=auto]").click();');
    seen = await until((s) => s.auto === 'false' && !/close Still/.test(s.note), 'update by itself off');
    assert.equal(JSON.parse(run(process.execPath, [path.join(appDir, 'current', 'firefox', 'launcher.js'), 'update', 'status'], env).stdout).auto, false);

    // Downloaded, then applied as if Still had closed: 0.9.1 with 0.9.0 kept.
    await m.run('return ChromeUtils.importESModule("resource://still/StillUpdates.sys.mjs").StillUpdates.download().then(() => true);');
    run(process.execPath, [path.join(appDir, 'current', 'firefox', 'launcher.js'), 'update', 'apply'], env);
    await m.run('document.getElementById("still-pages").contentDocument.querySelector(".st-settings-close")?.click();');
    await open();
    seen = await until((s) => /^Still 0\.9\.1/.test(s.title), 'the new version');
    assert.equal(seen.title, 'Still 0.9.1, up to date');
    assert.equal(await tick(), true, 'the tick after a check that worked');
    assert.match(seen.back, /Go back to the previous versionStill 0\.9\.0/);
    await wait(300);
    fs.writeFileSync(path.join(shots, 'updates-previous-oled.png'), Buffer.from(await m.screenshot(), 'base64'));
    await m.run('document.getElementById("still-pages").contentDocument.querySelector("[data-row=back]").click();');
    await until((s) => s.title.startsWith('Going back'), 'going back');
    // Undo in the toast: this version stays.
    assert.equal(await m.run('const undo = [...document.querySelectorAll("#still-toast button")].find((b) => !b.hidden && b.textContent === "Undo"); undo?.click(); return Boolean(undo);'), true, 'the toast offers Undo');
    seen = await until((s) => !s.title.startsWith('Going back'), 'staying');
    assert.equal(seen.title, 'Still 0.9.1, up to date');
    assert.match(seen.back, /Go back to the previous version/);
    await m.run('document.getElementById("still-pages").contentDocument.querySelector("[data-row=back]").click();');
    seen = await until((s) => s.title.startsWith('Going back'), 'going back');
    assert.deepEqual([seen.title, seen.note, seen.action, seen.back], ['Going back to Still 0.9.0', 'When you close Still', 'Restart now', '']);
    assert.match(await m.run('return document.querySelector("#still-toast > span:not(.toast-bookmark)").textContent;'), /Still 0\.9\.0 comes back when you close Still/);

    // A source folder: its version, and git keeps it current.
    await m.run(`Services.prefs.setStringPref("still.update.args", JSON.stringify([arguments[0]]));`, [path.join(root, 'firefox', 'launcher.js')]);
    await m.run('document.getElementById("still-pages").contentDocument.querySelector(".st-settings-close")?.click();');
    await open();
    seen = await until((s) => /from source/.test(s.title), 'source mode');
    assert.deepEqual([seen.note, seen.auto, seen.back], ['Runs from your source folder. Git keeps it current', 'hidden', '']);
    console.log('PASS update settings');
  } finally {
    await session.stop();
    server.close();
    fs.rmSync(work, { recursive: true, force: true });
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });

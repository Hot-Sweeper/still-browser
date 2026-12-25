// Integration check on a desktop of its own (desktop.js): real Linux launcher, disposable profile, existing-instance
// link forwarding, an unchanged install preserving the compiled cache, and old compiled scripts dropped once after a change,
// and a start after a crash.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { install, testRuntime } = require('../install-runtime');
const { holder } = require('../running');
const { Marionette } = require('./marionette');
const { desktop } = require('./desktop');

async function main() {
  assert.equal(process.platform, 'linux');
  const runtime = install(testRuntime);
  const stamp = path.join(runtime, 'still.cfg');
  const before = fs.statSync(stamp).mtimeMs;
  install(testRuntime);
  assert.equal(fs.statSync(stamp).mtimeMs, before);
  // The build before an update: one of Still's modules is another one, and Firefox
  // will keep its compiled copy of it in the profile.
  const layer = path.join(runtime, '.still-layer-version'), version = fs.readFileSync(layer, 'utf8');
  fs.appendFileSync(path.join(runtime, 'still-chrome', 'StillWords.sys.mjs'), '\nexport const buildBefore = true;\n');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'still-launch-'));
  const port = 29000 + Math.floor(Math.random() * 1000);
  fs.writeFileSync(path.join(profile, 'user.js'), [
    `user_pref("marionette.port", ${port});`,
    'user_pref("still.import.electron.done", true);',
    'user_pref("still.import.history.done", true);'
  ].join('\n'));
  // As if a source had changed since the last build: the launcher makes a new one first.
  const extension = require('../build.js');
  const builtFrom = path.join(__dirname, '../.local/build-sources.json');
  fs.rmSync(builtFrom, { force: true });
  assert.equal(extension.stale(), true);
  const log = fs.openSync(path.join(profile, 'launch.log'), 'w');
  const desk = await desktop();
  // A desktop entry and icons of its own, too: Still changes its icon with the
  // theme, and that must never be the entry of the Still you use.
  const data = path.join(profile, 'data');
  // Still started again by its launcher has no arguments; this is how Marionette comes back.
  const env = { ...desk.env, MOZ_MARIONETTE: '1', XDG_DATA_HOME: data, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1', STILL_FIREFOX_RUNTIME: runtime, STILL_FIREFOX_PROFILE: profile };
  const launcher = path.join(__dirname, '..', 'launcher.js');
  execFileSync(process.execPath, [path.join(__dirname, 'create-shortcut.js')], { env, stdio: 'ignore' });
  const child = spawn(process.execPath, [launcher, '--marionette', '--remote-allow-system-access'], { env, stdio: ['ignore', log, log] });
  let m = new Marionette(port), after = null;
  try {
    await m.connect(45000);
    await m.session();
    await m.chrome();
    assert.equal(extension.stale(), false, 'the launcher built the new tab page before Still started');
    const pid = holder(profile);
    assert.ok(pid, 'the profile says which process has it open');
    assert.equal(path.basename(fs.readlinkSync(`/proc/${pid}/exe`)), 'still');
    execFileSync('qml6', [path.join(__dirname, 'check-linux-taskbar.qml'), '--', String(pid)], {
      env: { ...env, QT_QPA_PLATFORM: 'wayland', QT_FORCE_STDERR_LOGGING: '1' }, stdio: 'inherit', timeout: 20000
    });
    const identity = fs.readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0');
    assert.ok(identity.includes('MOZ_APP_REMOTINGNAME=still'));
    assert.ok(fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes('--name\0still\0'));
    const readyBy = Date.now() + 15000;
    while (!await m.run('return !!window.StillChrome;')) {
      assert.ok(Date.now() < readyBy, 'Still interface did not initialize');
      await new Promise(r => setTimeout(r, 100));
    }
    const old = 'return "buildBefore" in ChromeUtils.importESModule("resource://still/StillWords.sys.mjs");';
    const purged = (one) => fs.readFileSync(`/proc/${one}/environ`, 'utf8').split('\0').includes('MOZ_PURGE_CACHES=1');
    const note = path.join(profile, 'still-layer');
    assert.equal(await m.run(old), true);
    for (let i = 0; i < 100 && !fs.existsSync(note); i++) await new Promise(r => setTimeout(r, 100));
    assert.equal(fs.readFileSync(note, 'utf8'), version, 'the profile notes the build it runs');
    // The update: the launcher finds another build noted and copies its own files again.
    fs.writeFileSync(note, 'the build before');
    fs.writeFileSync(layer, 'the build before');

    const uri = 'http://127.0.0.1:9/still-launch-check';
    const forwarded = spawn(process.execPath, [launcher, '--new-tab', uri], { env, stdio: ['ignore', log, log] });
    const exit = await Promise.race([once(forwarded, 'exit'), new Promise((_, reject) => {
      const timeout = setTimeout(() => { forwarded.kill(); reject(new Error('Second launch did not forward')); }, 15000);
      timeout.unref();
    })]);
    assert.equal(exit[0], 0);
    const deadline = Date.now() + 10000;
    while (!await m.run('return [...gBrowser.tabs].some(t => t.linkedBrowser.currentURI.spec === arguments[0]);', [uri])) {
      assert.ok(Date.now() < deadline, 'URL did not reach existing Still');
      await new Promise(r => setTimeout(r, 100));
    }
    assert.equal(holder(profile), pid);

    // Restart now: Still closes, its launcher clears up, and a new launcher starts it whole.
    const mark = path.join(profile, 'still-restart');
    // A page that says no to closing: Still stays, and nothing is left to start it again later.
    const refused = await m.runAsync(`const done = arguments[arguments.length - 1], can = window.CanCloseWindow; window.CanCloseWindow = () => false;
      ChromeUtils.importESModule("resource://still/StillHost.sys.mjs").StillHost.restart().then(() => { window.CanCloseWindow = can; done("stays"); }, (error) => done(String(error)));`);
    assert.deepEqual([refused, fs.existsSync(mark)], ['stays', false]);
    await m.run('ChromeUtils.importESModule("resource://still/StillHost.sys.mjs").StillHost.restart();');
    if (child.exitCode === null) await Promise.race([once(child, 'exit'), new Promise((_, reject) => setTimeout(reject, 15000, new Error('Still did not close to start again')).unref())]);
    m.close();
    m = new Marionette(port);
    await m.connect(45000);
    await m.session();
    await m.chrome();
    const next = holder(profile);
    assert.notEqual(next, pid);
    assert.equal(fs.existsSync(mark), false, 'asked once, started once');
    assert.equal(await m.run(old), false, 'no compiled copy of the build before is left');
    assert.equal(purged(next), true);
    for (let i = 0; i < 100 && fs.readFileSync(note, 'utf8') !== version; i++) await new Promise(r => setTimeout(r, 100));
    assert.equal(require('../install-runtime').staleScripts(runtime, profile), false, 'and the next start keeps the new ones');
    const parentOf = (one) => Number(/^PPid:\s*(\d+)/m.exec(fs.readFileSync(`/proc/${one}/status`, 'utf8'))[1]);
    let above = parentOf(next);
    while (above > 1 && !fs.readFileSync(`/proc/${above}/cmdline`, 'utf8').includes(launcher)) above = parentOf(above);
    assert.ok(above > 1, 'the launcher started it, with its sandbox');
    assert.equal(await m.run('return ChromeUtils.importESModule("resource://still/StillHost.sys.mjs").StillHost.sandboxed;'), true, 'in the sandbox again');
    // A crash: Firefox's link stays behind, and Still starts again as ever.
    m.close();
    process.kill(next, 'SIGKILL');
    for (let i = 0; i < 100 && holder(profile); i++) await new Promise(r => setTimeout(r, 100));
    assert.equal(holder(profile), 0);
    assert.ok(fs.lstatSync(path.join(profile, 'lock')).isSymbolicLink(), 'the link is still there');
    after = spawn(process.execPath, [launcher, '--marionette', '--remote-allow-system-access'], { env, stdio: ['ignore', log, log] });
    m = new Marionette(port);
    await m.connect(45000);
    await m.session();
    await m.chrome();
    assert.equal(await m.run('return ChromeUtils.importESModule("resource://still/StillHost.sys.mjs").StillHost.sandboxed;'), true);
    assert.ok(![0, pid, next].includes(holder(profile)));
    console.log('PASS: Still identity, interface startup, links reuse the same process, unchanged install preserves caches, old compiled scripts go once after a change, a changed source is built first, Restart now goes through the launcher, a start after a crash');
  } catch (error) {
    console.error(fs.readFileSync(path.join(profile, 'launch.log'), 'utf8').slice(-4000));
    throw error;
  } finally {
    try { await m.send('Marionette:Quit', { flags: ['eForceQuit'] }); } catch {}
    m.close();
    for (const one of [child, after]) if (one && one.exitCode === null) await Promise.race([once(one, 'exit'), new Promise(r => setTimeout(() => { one.kill(); r(); }, 5000))]);
    fs.closeSync(log);
    fs.rmSync(layer, { force: true });
    await desk.stop();
    fs.rmSync(profile, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

// Still's Linux updates end to end, without a browser: two signed releases
// served from a local "release source"; the older one installed into a
// scratch app folder (with its own HOME, so ~/.local/bin/still is never
// touched); then check, download, apply, go back, Undo that, and refusals of a
// forged manifest and a damaged download. The releases are made from a copy of this
// checkout that trusts a key made here and thrown away afterwards; the real
// release key is never read, and Still as it is refuses what this key signs.
//   node firefox/tools/check-updates.js [scratch folder]
const assert = require('node:assert/strict');
const { execFile, spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const { verifyManifest, platform } = require('../../src/updates');
const { run, signedReleases } = require('./test-release');
const { holder } = require('../running');

const root = path.resolve(__dirname, '..', '..');
const work = path.resolve(process.argv[2] || '/mnt/cachyos-volumes/ai/LinuxWork/still-update-check');
const appDir = path.join(work, 'app');
const home = path.join(work, 'home');

async function main() {
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(home, { recursive: true });
  const { release, releases, real } = signedReleases(work);
  release(100, '0.9.0', 'First');
  const manifest = path.join(releases, 'still-desktop-linux-x64.json');
  const first = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  assert.throws(() => verifyManifest(first, platform(), real), /signature|key/i, "Still's own keys refuse a release somebody else signed");
  assert.throws(() => verifyManifest({ ...first, key: real[0].id }, platform(), real), /signature/i, 'also when it names the real key');

  // A source for the updater: the files in `releases`, one of them swappable.
  const served = new Map();
  const server = http.createServer((request, response) => {
    const name = path.basename(new URL(request.url, 'http://x').pathname);
    const file = served.get(name) || path.join(releases, name);
    if (!fs.existsSync(file)) { response.writeHead(404).end(); return; }
    response.writeHead(200, { 'Content-Length': fs.statSync(file).size });
    fs.createReadStream(file).pipe(response);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const env = { STILL_UPDATE_DIR: appDir, STILL_UPDATE_RELEASES: `http://127.0.0.1:${server.address().port}/`, HOME: home,
    STILL_FIREFOX_PROFILE: path.join(work, 'profile') };
  // Asynchronous, so the source above can answer while the updater runs.
  const still = (...args) => new Promise((resolve) => {
    execFile(process.execPath, [path.join(appDir, 'current', 'firefox', 'launcher.js'), 'update', ...args],
      { env: { ...process.env, ...env } }, (_error, stdout) => resolve(JSON.parse(stdout.trim().split('\n').pop())));
  });
  try {
    // Install 100 as a person would from the unpacked archive. The agent
    // tools' packages come from this checkout (a link), not from npm.
    const unpacked = path.join(work, 'unpacked');
    fs.mkdirSync(unpacked, { recursive: true });
    run('tar', ['-xzf', path.join(releases, first.file), '-C', unpacked]);
    let packages = path.join(root, 'firefox', 'agent', 'node_modules');
    if (!fs.existsSync(packages)) fs.mkdirSync(packages = path.join(work, 'node_modules'));
    fs.symlinkSync(packages, path.join(unpacked, 'firefox', 'agent', 'node_modules'));
    run(process.execPath, [path.join(unpacked, 'firefox', 'launcher.js'), 'install'], env);
    assert.match(fs.readFileSync(path.join(home, '.local', 'bin', 'still'), 'utf8'), /app\/current\/firefox\/launcher\.js/);
    let status = await still('status');
    assert.deepEqual([status.installed, status.current.build, status.current.version, status.auto], [true, 100, '0.9.0', true]);

    // Nothing newer yet.
    status = await still('check');
    assert.equal(status.available, null);
    assert.equal(status.problem, '');

    // 101 appears: found, downloaded, checked and made ready.
    release(101, '0.9.1', 'Pages stay readable|History with site icons');
    status = await still('check');
    assert.deepEqual(status.available, { version: '0.9.1', build: 101, notes: ['Pages stay readable', 'History with site icons'], size: status.available.size });
    status = await still('download');
    assert.equal(status.ready.build, 101);
    assert.equal(fs.lstatSync(path.join(appDir, 'releases', '101', 'firefox', 'agent', 'node_modules')).isSymbolicLink(), true, 'agent packages reused');
    // Still is open: nothing is swapped. It holds the lock Firefox holds.
    fs.mkdirSync(env.STILL_FIREFOX_PROFILE, { recursive: true });
    const open = spawn('python3', ['-I', '-c', 'import fcntl, sys\nfile = open(sys.argv[1], "w")\nfcntl.lockf(file, fcntl.LOCK_EX)\nprint("open", flush=True)\nsys.stdin.read()', path.join(env.STILL_FIREFOX_PROFILE, '.parentlock')]);
    await once(open.stdout, 'data');
    assert.equal(holder(env.STILL_FIREFOX_PROFILE), open.pid);
    assert.equal((await still('apply')).applied, false, 'never while Still runs');
    open.kill('SIGKILL');
    await once(open, 'exit');
    // Killed: Firefox's link stays behind, with a number that is somebody else's out here.
    fs.symlinkSync('127.0.0.1:+1', path.join(env.STILL_FIREFOX_PROFILE, 'lock'));
    assert.equal(holder(env.STILL_FIREFOX_PROFILE), 0, 'a Still that crashed is not running');
    // Closed: 101 takes over, 100 is kept as the previous version.
    status = await still('apply');
    assert.deepEqual([status.applied, status.current.build, status.previous.build, status.ready], [true, 101, 100, null]);

    // Go back: 100 again, and 101 is not offered by itself afterwards.
    status = await still('rollback');
    assert.equal(status.ready.build, 100);
    status = await still('apply');
    assert.deepEqual([status.current.build, status.previous.build], [100, 101]);
    assert.equal((await still('check')).available, null, 'the build you left is not offered again');

    // A newer build after that is.
    release(102, '0.9.2', 'Even calmer');
    const good = JSON.parse(fs.readFileSync(manifest, 'utf8'));
    assert.equal((await still('check')).available.build, 102);

    // A forged manifest (a different archive under Still's signature) is refused.
    const forged = path.join(work, 'forged.json');
    fs.writeFileSync(forged, JSON.stringify({ ...good, sha256: 'f'.repeat(64) }));
    served.set('still-desktop-linux-x64.json', forged);
    status = await still('check');
    assert.equal(status.problem, 'The release signature does not match');
    assert.equal(status.available, null);
    served.delete('still-desktop-linux-x64.json');

    // A damaged download is refused and nothing is made ready.
    assert.equal((await still('check')).available.build, 102);
    const damaged = path.join(work, 'damaged.tar.gz');
    const bytes = fs.readFileSync(path.join(releases, good.file));
    bytes[bytes.length >> 1] ^= 0xff;
    fs.writeFileSync(damaged, bytes);
    served.set(good.file, damaged);
    const refused = await still('download');
    assert.equal(refused.error, 'The download was damaged');
    status = await still('status');
    assert.equal(status.ready, null);
    assert.equal(status.downloading, null);
    assert.equal(status.problem, refused.error);
    served.delete(good.file);

    // Update by itself off: a ready build waits for Restart to update.
    await still('auto', 'off');
    await still('download');
    const takeOver = () => loadUpdate(env).takeOver();
    assert.deepEqual(takeOver(), { root: '', restart: false }, 'off: nothing goes in when Still closes, nor at the next start');
    assert.equal((await still('status')).ready.build, 102, 'and it still waits');
    await still('restart');
    const after = takeOver();
    assert.equal(after.restart, true);
    assert.match(after.root, /releases\/102$/, 'Restart to update applies it');
    assert.equal((await still('status')).restartWaiting, false, 'asked once');
    // The launcher asks the same on both ways, before it starts Still and after.
    assert.equal(fs.readFileSync(path.join(root, 'firefox', 'launcher.js'), 'utf8').match(/update\.takeOver\(\)/g).length, 2);

    // Undo right after going back: the build in use stays, and what waited waits again.
    release(103, '0.9.3', 'Calmest');
    await still('check');
    await still('download');
    const before = await still('status');
    assert.deepEqual([before.current.build, before.ready.build, before.available.build], [102, 103, 103]);
    status = await still('rollback');
    assert.deepEqual([status.ready.build, status.available], [100, null]);
    status = await still('unrollback');
    assert.deepEqual([status.ready.build, status.available.build, status.current.build], [103, 103, 102]);
    assert.deepEqual(await still('unrollback'), status, 'with nothing to undo it changes nothing');
    assert.equal((await still('check')).available.build, 103, 'newer builds are offered as before');
    // Going back is the person's own word: it goes in with the switch off too.
    await still('rollback');
    assert.match(takeOver().root, /releases\/100$/);
    console.log('PASS updates: install, check, download, apply on close, go back and Undo, forged and damaged refused, update by itself');
  } finally {
    server.close();
    fs.rmSync(work, { recursive: true, force: true });
  }
}

// update.js as the installed launcher sees it, with the scratch folders.
function loadUpdate(env) {
  Object.assign(process.env, env);
  const file = path.join(appDir, 'current', 'firefox', 'update.js');
  delete require.cache[require.resolve(file)];
  return require(file);
}

main().catch((error) => { console.error(error); process.exitCode = 1; });

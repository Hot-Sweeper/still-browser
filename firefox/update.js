// Still's updates on Linux (src/updates.js holds what Windows shares).
//
// An installed Still lives in ~/.local/share/still/app:
//   releases/<build>/   one complete Still (this folder's parent, release.json)
//   current, previous   links to the build in use and the one before it
//   ready               the build that takes over the next time Still closes
//   state.json, settings.json, downloads/
// ~/.local/bin/still starts app/current/firefox/launcher.js. Nothing is
// swapped while Still runs: the launcher applies a ready build as Still
// quits, or before it starts (after a crash or a logout), so an update never
// lands mid use. With "Update by itself" off, a build that was downloaded
// waits for "Restart to update". A Still run from its source folder (a git
// checkout) shows its version and leaves updating to git.
//
// `still update status|check|download|restart|rollback|unrollback|auto on|off` answers
// in JSON for Settings (StillUpdates.sys.mjs), which reaches it from inside
// the sandbox through the host broker.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { createUpdater, readJson, writeJson } = require('../src/updates');
const { dataRoot } = require('./install-runtime');
const { holder } = require('./running');

const appDir = process.env.STILL_UPDATE_DIR || path.join(dataRoot, 'app');
const releasesDir = path.join(appDir, 'releases');
const bundleRoot = path.resolve(__dirname, '..');
const link = (name) => path.join(appDir, name);

function realpath(file) {
  try { return fs.realpathSync(file); } catch { return ''; }
}

// This build: a release says so in release.json; a source folder only has
// the version in package.json.
function thisBuild(root = bundleRoot) {
  const release = readJson(path.join(root, 'release.json'), null);
  if (release?.build) return { version: release.version, build: release.build, notes: release.notes || [], source: false };
  return { version: readJson(path.join(root, 'package.json'), {}).version || '', build: 0, notes: [], source: true };
}

const installed = () => Boolean(realpath(releasesDir)) && realpath(bundleRoot).startsWith(`${realpath(releasesDir)}${path.sep}`);
const current = () => thisBuild(realpath(link('current')) || bundleRoot);
const updater = () => createUpdater({ dir: appDir, current: current() });
const readyBuild = () => Number(readJson(link('ready'), {}).build || 0);
const releaseDir = (build) => path.join(releasesDir, String(build));

function describe(root) {
  if (!root || !fs.existsSync(path.join(root, 'release.json'))) return null;
  const { version, build, notes } = thisBuild(root);
  return { version, build, notes };
}

function status() {
  const u = updater();
  const state = u.state();
  const ready = readyBuild();
  const now = installed() ? current() : thisBuild();
  // Only what is newer than the build in use (after a swap the last check
  // still names the build that is now current).
  if (state.available && state.available.build <= now.build) state.available = null;
  return {
    current: now,
    installed: installed(),
    auto: u.settings().auto !== false,
    available: state.available ? { version: state.available.version, build: state.available.build, notes: state.available.notes || [], size: state.available.size } : null,
    ready: ready ? describe(releaseDir(ready)) : null,
    previous: describe(realpath(link('previous'))),
    downloading: state.downloading && Date.now() - state.downloading.at < 60000 ? state.downloading.share : null,
    restartWaiting: fs.existsSync(link('restart')),
    checkedAt: state.checkedAt || 0,
    problem: state.problem || ''
  };
}

// Unpacks a checked archive into releases/<build> and marks it ready. The
// agent tools' packages come from the build in use when they did not change
// (hard links, so no space is spent), otherwise npm installs them.
function stage(archive, build) {
  const target = releaseDir(build);
  if (fs.existsSync(path.join(target, 'release.json'))) { writeJson(link('ready'), { build }); return target; }
  const part = `${target}.part`;
  fs.rmSync(part, { recursive: true, force: true });
  fs.mkdirSync(part, { recursive: true });
  const tar = spawnSync('tar', ['-xzf', archive, '-C', part, '--no-same-owner'], { stdio: 'pipe' });
  if (tar.status !== 0) { fs.rmSync(part, { recursive: true, force: true }); throw new Error(`Could not unpack the update: ${tar.stderr}`); }
  const unpacked = thisBuild(part);
  if (unpacked.build !== build || !fs.existsSync(path.join(part, 'firefox', 'launcher.js'))) {
    fs.rmSync(part, { recursive: true, force: true });
    throw new Error('The update is not the build its release names');
  }
  const agent = path.join(part, 'firefox', 'agent');
  const from = path.join(realpath(link('current')) || bundleRoot, 'firefox', 'agent');
  const lock = (dir) => { try { return fs.readFileSync(path.join(dir, 'package-lock.json'), 'utf8'); } catch { return ''; } };
  let deps = false;
  if (lock(agent) && lock(agent) === lock(from) && fs.existsSync(path.join(from, 'node_modules'))) {
    deps = spawnSync('cp', ['-al', path.join(from, 'node_modules'), agent]).status === 0
      || spawnSync('cp', ['-a', path.join(from, 'node_modules'), agent]).status === 0;
  }
  if (!deps && fs.existsSync(path.join(agent, 'package.json'))) {
    const npm = spawnSync('npm', ['ci', '--omit=dev', '--no-audit', '--no-fund'], { cwd: agent, stdio: 'pipe', timeout: 15 * 60 * 1000 });
    if (npm.status !== 0) { fs.rmSync(part, { recursive: true, force: true }); throw new Error('Could not install the agent tools for the update'); }
  }
  fs.rmSync(target, { recursive: true, force: true });
  fs.renameSync(part, target);
  writeJson(link('ready'), { build });
  return target;
}

async function download() {
  if (!installed()) throw new Error('Still runs from its source folder; git keeps it current');
  const u = updater();
  const { available } = u.state();
  if (!available) throw new Error('There is no update to download');
  if (readyBuild() === available.build) return status();
  u.save({ downloading: { share: 0, at: Date.now() }, problem: '' });
  try {
    const archive = await u.download((share) => u.save({ downloading: { share, at: Date.now() } }));
    stage(archive, available.build);
    u.save({ downloading: null });
  } catch (error) {
    u.save({ downloading: null, problem: error.message || String(error) });
    throw error;
  }
  return status();
}

const stillRunning = () => holder(process.env.STILL_FIREFOX_PROFILE || path.join(dataRoot, 'profile')) > 0;

function setLink(name, target) {
  const temp = `${link(name)}.${process.pid}`;
  fs.rmSync(temp, { force: true });
  fs.symlinkSync(target, temp);
  fs.renameSync(temp, link(name));
}

// The ready build becomes current, the one in use becomes previous, older
// builds go. Only while Still is closed. Returns the new current folder.
function apply() {
  const build = readyBuild();
  if (!build || !fs.existsSync(path.join(releaseDir(build), 'release.json'))) { fs.rmSync(link('ready'), { force: true }); return ''; }
  if (stillRunning()) return '';
  const before = realpath(link('current'));
  if (before && before !== realpath(releaseDir(build))) setLink('previous', before);
  setLink('current', releaseDir(build));
  fs.rmSync(link('ready'), { force: true });
  const keep = new Set([realpath(link('current')), realpath(link('previous'))]);
  for (const name of fs.readdirSync(releasesDir)) {
    const dir = path.join(releasesDir, name);
    if (!keep.has(realpath(dir))) fs.rmSync(dir, { recursive: true, force: true });
  }
  return realpath(link('current'));
}

// Back to the build before: it is made ready, and that build is not offered
// again by itself (a newer one is). `back` keeps what stood there before.
function rollback() {
  const previous = describe(realpath(link('previous')));
  if (!previous) throw new Error('There is no previous version to go back to');
  const u = updater();
  const { skip, available } = u.state();
  writeJson(link('ready'), { build: previous.build, back: { skip, available, ready: readyBuild() } });
  u.save({ skip: current().build, available: null });
  return status();
}

// Undo, while Still is still open: the build in use stays.
function unrollback() {
  const { back } = readJson(link('ready'), {});
  if (back) {
    updater().save({ skip: back.skip, available: back.available });
    if (back.ready) writeJson(link('ready'), { build: back.ready });
    else fs.rmSync(link('ready'), { force: true });
  }
  return status();
}

// Whether the ready build may go in now: "Update by itself" is on, Restart to
// update was asked for, or the person is going back.
function mayApply() {
  return updater().settings().auto !== false || fs.existsSync(link('restart')) || Boolean(readJson(link('ready'), {}).back);
}

// Called by the launcher before Still starts and when it has closed. Returns
// { root, restart }: the build to run next and whether to start it now.
function takeOver() {
  if (!installed()) return { root: '', restart: false };
  const restart = fs.existsSync(link('restart'));
  const root = readyBuild() && mayApply() ? apply() : '';
  fs.rmSync(link('restart'), { force: true });
  return { root, restart };
}

// First install from an unpacked release (`node firefox/launcher.js install`):
// it becomes releases/<build> and current, and ~/.local/bin/still starts it.
// A `still` that starts something else (a source folder) is left alone
// unless --force is given.
function install({ force = false } = {}) {
  const build = thisBuild();
  if (build.source) throw new Error('Only a release can be installed; this is a source folder');
  fs.mkdirSync(releasesDir, { recursive: true });
  const target = releaseDir(build.build);
  if (realpath(target) !== realpath(bundleRoot)) {
    fs.rmSync(target, { recursive: true, force: true });
    const copy = spawnSync('cp', ['-a', bundleRoot, target]);
    if (copy.status !== 0) throw new Error(`Could not copy Still to ${target}`);
  }
  const agent = path.join(target, 'firefox', 'agent');
  if (fs.existsSync(path.join(agent, 'package.json')) && !fs.existsSync(path.join(agent, 'node_modules'))) {
    if (spawnSync('npm', ['ci', '--omit=dev', '--no-audit', '--no-fund'], { cwd: agent, stdio: 'inherit' }).status !== 0) throw new Error('Could not install the agent tools');
  }
  setLink('current', target);
  const shim = path.join(require('node:os').homedir(), '.local', 'bin', 'still');
  const wanted = `#!/bin/sh\nexec node "${path.join(appDir, 'current', 'firefox', 'launcher.js')}" "$@"\n`;
  const existing = fs.existsSync(shim) ? fs.readFileSync(shim, 'utf8') : '';
  if (existing && existing !== wanted && !force) {
    console.log(`Installed Still ${build.version} in ${target}. ${shim} starts another Still; run with --force to point it here.`);
    return;
  }
  fs.mkdirSync(path.dirname(shim), { recursive: true });
  fs.writeFileSync(shim, wanted, { mode: 0o755 });
  console.log(`Installed Still ${build.version}. Start it with: still`);
}

async function cli(args) {
  const [command, value] = args;
  let result;
  if (command === 'status') result = status();
  else if (command === 'check') {
    const u = updater();
    const { skip } = u.state();
    const checked = await u.check();
    if (checked.available && skip && checked.available.build <= skip) u.save({ available: null });
    result = status();
  } else if (command === 'download') result = await download();
  else if (command === 'restart') { writeJson(link('restart'), { at: Date.now() }); result = status(); }
  else if (command === 'rollback') result = rollback();
  else if (command === 'unrollback') result = unrollback();
  else if (command === 'auto' && ['on', 'off'].includes(value)) { updater().setSettings({ auto: value === 'on' }); result = status(); }
  else if (command === 'apply') result = { applied: Boolean(apply()), ...status() };
  else throw new Error('Usage: still update status|check|download|restart|rollback|unrollback|auto on|off|apply');
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

module.exports = { cli, status, takeOver, install, installed, thisBuild, stage, appDir };

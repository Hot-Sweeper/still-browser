// Prepares Still's Firefox runtime: a copy of the signed Firefox build with
// Still's window layer installed through Firefox's enterprise autoconfig hook.
// The original runtime folder is never modified.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const root = path.resolve(__dirname, '..');
const windows = process.platform === 'win32';
const sourceExecutableName = windows ? 'firefox.exe' : 'firefox';
const executableName = windows ? 'firefox.exe' : 'still';
const dataRoot = path.join(process.env.XDG_DATA_HOME || path.join(require('node:os').homedir(), '.local', 'share'), 'still');
const prototypeRoot = windows ? path.join(path.parse(root).root, 'Still Firefox Prototype', 'runtime') : path.join(dataRoot, 'runtime');
const sourceRuntime = process.env.STILL_FIREFOX_SOURCE_RUNTIME || (windows ? path.join(prototypeRoot, 'core') : '/usr/lib/firefox');
const userRuntime = process.env.STILL_FIREFOX_RUNTIME || path.join(prototypeRoot, 'still');
// Automated checks use their own copy, so they never change the files of a
// Still that is open (a running Still mixing old and new files breaks).
const testRuntime = path.join(prototypeRoot, 'test');
const chromeSource = path.join(__dirname, 'chrome');
// The version this Still is: a release says so in release.json, a source
// folder in package.json.
function bundleVersion() {
  for (const file of ['release.json', 'package.json']) {
    try { const { version } = JSON.parse(fs.readFileSync(path.join(root, file), 'utf8')); if (version) return String(version); } catch {}
  }
  return '';
}

// A running Still keeps some files open (Still Search). Those are left in
// place when unchanged; anything else that cannot be replaced is an error.
function copyFile(source, target) {
  try {
    fs.copyFileSync(source, target);
    if (!windows) fs.chmodSync(target, fs.statSync(source).mode & 0o777);
  } catch (error) {
    const same = fs.existsSync(target) && fs.statSync(target).size === fs.statSync(source).size;
    if (!same || !['EPERM', 'EBUSY', 'ETXTBSY'].includes(error.code)) {
      throw new Error(`Could not update ${target} (${error.code}). Close Still and try again.`);
    }
  }
}

function copyDirectory(from, to, skip = () => false) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    if (skip(entry.name)) continue;
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    if (entry.isSymbolicLink() && !windows) {
      // Distro runtimes can contain optional dangling library links. Preserve
      // the source target without turning a relative link into a broken copy.
      const link = fs.readlinkSync(source);
      const resolved = path.resolve(path.dirname(source), link);
      fs.rmSync(target, { force: true });
      fs.symlinkSync(resolved, target);
    }
    else if (entry.isDirectory()) copyDirectory(source, target, skip);
    else copyFile(source, target);
  }
}

// What the start page needs to know about this computer (StillShared.sys.mjs).
const LOCAL_CONFIG = 'local-config.json';

function syncDirectory(from, to, keep = []) {
  copyDirectory(from, to);
  const wanted = new Set(fs.readdirSync(from));
  for (const name of fs.readdirSync(to)) {
    if (wanted.has(name) || keep.includes(name)) continue;
    try { fs.rmSync(path.join(to, name), { recursive: true, force: true }); } catch {}
  }
}

// Hash only deployable Still inputs, not the large Firefox engine or sidecar.
// An unchanged launch must preserve Firefox's compiled startup caches.
function layerVersion() {
  const hash = createHash('sha256');
  function add(file) {
    hash.update(path.relative(root, file));
    if (!fs.existsSync(file)) { hash.update('missing'); return; }
    if (fs.statSync(file).isDirectory()) {
      for (const name of fs.readdirSync(file).sort()) add(path.join(file, name));
    } else hash.update(fs.readFileSync(file));
  }
  for (const file of [__filename, chromeSource, path.join(__dirname, 'build'),
    path.join(root, 'src', 'assets', 'still-icon.png'), path.join(root, 'build', 'icon.ico'),
    path.join(root, 'build', 'searxng-sidecar', 'still-build.json'), path.join(__dirname, 'whatsnew')]) add(file);
  hash.update(bundleVersion());
  return hash.digest('hex');
}

// Firefox's version and build of a runtime folder (its application.ini).
function engineBuild(dir) {
  try {
    const ini = fs.readFileSync(path.join(dir, 'application.ini'), 'utf8');
    const field = (name) => (ini.match(new RegExp(`^${name}=(.*)$`, 'm')) || [])[1] || '';
    return `${field('Version')} ${field('BuildID')}`.trim();
  } catch { return ''; }
}

// Still's copy of Firefox follows the installed Firefox: when the system
// updates Firefox (every security release), the next start copies the new
// build, so Still never runs an engine with known holes. The new copy is
// made beside the old one and swapped in whole, so no file of the old
// version stays behind. A busy runtime (Windows, where Still may be open)
// keeps the old build until the next start.
function copyEngine(runtime) {
  if (!fs.existsSync(path.join(sourceRuntime, sourceExecutableName))) {
    throw new Error(`Firefox runtime not found: ${sourceRuntime}`);
  }
  const complete = path.join(runtime, '.still-runtime-complete');
  if (!fs.existsSync(complete)) {
    console.log(`Copying Firefox runtime to ${runtime}`);
    copyDirectory(sourceRuntime, runtime);
    fs.writeFileSync(complete, '1\n');
    return true;
  }
  const next = `${runtime}.next`;
  const old = `${runtime}.old`;
  console.log(`Updating Firefox in ${runtime}: ${engineBuild(runtime) || 'unknown'} -> ${engineBuild(sourceRuntime)}`);
  fs.rmSync(next, { recursive: true, force: true });
  fs.rmSync(old, { recursive: true, force: true });
  try {
    copyDirectory(sourceRuntime, next);
    fs.writeFileSync(path.join(next, '.still-runtime-complete'), '1\n');
    fs.renameSync(runtime, old);
    fs.renameSync(next, runtime);
  } catch (error) {
    if (!fs.existsSync(runtime) && fs.existsSync(old)) fs.renameSync(old, runtime);
    fs.rmSync(next, { recursive: true, force: true });
    console.warn(`Firefox update postponed (${error.code || error.message}); it installs on the next start.`);
    return false;
  }
  fs.rmSync(old, { recursive: true, force: true });
  return true;
}

function install(runtime = userRuntime) {
  let engineInstalled = false;
  const sourceBuild = engineBuild(sourceRuntime);
  if (!fs.existsSync(path.join(runtime, '.still-runtime-complete'))
      || (sourceBuild && engineBuild(runtime) !== sourceBuild)) {
    engineInstalled = copyEngine(runtime);
  }
  const version = layerVersion();
  const versionFile = path.join(runtime, '.still-layer-version');
  // A matching layer stamp alone cannot detect an interrupted engine copy.
  const searchSource = path.join(root, 'build', 'searxng-sidecar');
  const searchTarget = path.join(runtime, 'still-chrome', 'searxng');
  const executable = windows ? 'searxng-sidecar.exe' : 'searxng-sidecar';
  const stamp = dir => {
    try { return fs.readFileSync(path.join(dir, 'still-build.json'), 'utf8'); } catch { return ''; }
  };
  const repairSearch = fs.existsSync(path.join(searchSource, executable)) && (
    !fs.existsSync(path.join(searchTarget, executable)) ||
    !fs.existsSync(path.join(searchTarget, '_internal', 'base_library.zip')) ||
    stamp(searchSource) !== stamp(searchTarget));
  if (!repairSearch && !engineInstalled && fs.existsSync(versionFile) && fs.readFileSync(versionFile, 'utf8') === version) return runtime;
  fs.rmSync(path.join(runtime, 'autoconfig-ok.txt'), { force: true });
  fs.mkdirSync(path.join(runtime, 'defaults', 'pref'), { recursive: true });
  fs.copyFileSync(path.join(chromeSource, 'still-autoconfig.js'), path.join(runtime, 'defaults', 'pref', 'still-autoconfig.js'));
  fs.copyFileSync(path.join(chromeSource, 'still.cfg'), path.join(runtime, 'still.cfg'));
  // Plasma also matches the executable basename, before the Wayland app ID.
  // Use a real Still executable (a symlink still resolves to firefox in /proc).
  if (!windows) copyFile(path.join(runtime, sourceExecutableName), path.join(runtime, executableName));
  const target = path.join(runtime, 'still-chrome');
  // Never delete files under a running Still: files are overwritten in place,
  // and only files that no longer exist in the source are removed.
  syncDirectory(path.join(chromeSource, 'content'), target, ['searxng', 'extension', 'whatsnew', 'still-icon.png', 'still.ico', 'mouse-navigation-helper.exe']);
  // What's new for this version (firefox/whatsnew/<version>/: whatsnew.json
  // and its pictures), served as resource://still/whatsnew/ for the window
  // to show once after an update.
  const whatsNew = path.join(__dirname, 'whatsnew', bundleVersion());
  if (fs.existsSync(path.join(whatsNew, 'whatsnew.json'))) syncDirectory(whatsNew, path.join(target, 'whatsnew'));
  else fs.rmSync(path.join(target, 'whatsnew'), { recursive: true, force: true });
  if (repairSearch) {
    fs.rmSync(searchTarget, { recursive: true, force: true });
    copyDirectory(searchSource, searchTarget, (name) => name.endsWith('.tar.gz'));
  }
  copyFile(path.join(root, 'src', 'assets', 'still-icon.png'), path.join(target, 'still-icon.png'));
  const extension = path.join(__dirname, 'build');
  if (fs.existsSync(path.join(extension, 'manifest.json'))) {
    syncDirectory(extension, path.join(target, 'extension'), [LOCAL_CONFIG]);
    // Still writes it on every start. Inside the outer sandbox this folder is
    // read only and the launcher mounts a file of its own here (sandbox.js),
    // which needs one to be there.
    const local = path.join(target, 'extension', LOCAL_CONFIG);
    if (!fs.existsSync(local)) fs.writeFileSync(local, '{}');
  }
  // Window and taskbar icon, applied by StillShared.sys.mjs.
  const icon = path.join(root, 'build', 'icon.ico');
  if (fs.existsSync(icon)) fs.copyFileSync(icon, path.join(target, 'still.ico'));
  // Firefox keeps compiled copies of these scripts in each profile, by path
  // and not by date: staleScripts() tells the launcher when to drop them.
  fs.writeFileSync(versionFile, version);
  console.log(`Installed Still window layer in ${runtime}`);
  return runtime;
}

// Whether a profile was last used with another build of Still's layer. Still
// notes the one it runs in the profile once its window is up (StillShared.sys.mjs).
function staleScripts(runtime, profile) {
  const read = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };
  return read(path.join(runtime, '.still-layer-version')) !== read(path.join(profile, 'still-layer'));
}

if (require.main === module) {
  try { install(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}

module.exports = { install, staleScripts, LOCAL_CONFIG, engineBuild, sourceRuntime, runtime: userRuntime, testRuntime, executableName, dataRoot };

// Makes a Still desktop release: the archive and its signed manifest
// (src/updates.js). Nothing is uploaded unless --publish is given.
//
//   node scripts/release-desktop.js --notes "One line|Another line" [--out dir]
//     [--platform linux-x64|win-x64] [--build N] [--version 0.1.5] [--publish]
//
// linux-x64 packs Still on Firefox from this checkout (firefox/, without the
// agent tools' packages, which the updater reuses or installs). win-x64 packs
// build/win-unpacked (electron-builder's folder, made on Windows).
// The signing key is ~/.config/still/release-key.pem (STILL_RELEASE_KEY),
// never in the repository; its public half is in src/update-keys.json.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { APP, manifestName, platform, sign, verifyManifest, sha256, writeJson } = require('../src/updates');

const root = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const option = (name, fallback = '') => { const at = args.indexOf(`--${name}`); return at >= 0 ? args[at + 1] : fallback; };
const flag = (name) => args.includes(`--${name}`);

function run(command, list, options = {}) {
  const result = spawnSync(command, list, { cwd: root, encoding: 'utf8', ...options });
  if (result.status !== 0) throw new Error(`${command} ${list.join(' ')} failed: ${result.stderr || result.error?.message || ''}`);
  return (result.stdout || '').trim();
}

function copy(from, to, skip = () => false) {
  const stat = fs.lstatSync(from);
  if (skip(from)) return;
  fs.mkdirSync(path.dirname(to), { recursive: true });
  if (stat.isDirectory()) {
    fs.mkdirSync(to, { recursive: true });
    for (const name of fs.readdirSync(from)) copy(path.join(from, name), path.join(to, name), skip);
  } else if (stat.isSymbolicLink()) {
    fs.symlinkSync(fs.readlinkSync(from), to);
  } else {
    fs.copyFileSync(from, to);
    fs.chmodSync(to, stat.mode & 0o777);
  }
}

function main() {
  const target = option('platform', platform());
  const version = option('version', JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version);
  const build = Number(option('build', run('git', ['rev-list', '--count', 'HEAD'])));
  const notes = option('notes', '').split('|').map((line) => line.trim()).filter(Boolean).slice(0, 3);
  const out = path.resolve(option('out', path.join(root, 'build', 'releases')));
  const keyFile = process.env.STILL_RELEASE_KEY || path.join(os.homedir(), '.config', 'still', 'release-key.pem');
  const keys = JSON.parse(fs.readFileSync(path.join(root, 'src', 'update-keys.json'), 'utf8'));
  if (!Number.isInteger(build) || build < 1) throw new Error('No build number');
  if (!notes.length) throw new Error('Say what is new: --notes "One line|Another line" (three at most)');
  if (!fs.existsSync(keyFile)) throw new Error(`The release key is missing: ${keyFile}`);

  const file = `${APP}-${target}-${build}.tar.gz`;
  const staging = path.join(out, `.staging-${build}`);
  fs.rmSync(staging, { recursive: true, force: true });
  fs.mkdirSync(staging, { recursive: true });
  const release = { app: APP, platform: target, version, build, notes, made: new Date().toISOString(), commit: run('git', ['rev-parse', '--short', 'HEAD']) };
  let folder;
  if (target.startsWith('linux')) {
    if (!fs.existsSync(path.join(root, 'firefox', 'build', 'manifest.json'))) run(process.execPath, [path.join(root, 'firefox', 'build.js')]);
    folder = path.join(staging, 'still');
    const skip = (file) => /[/\\]firefox[/\\](agent[/\\]node_modules|tools|\.local)$/.test(file) || /[/\\]\.git$/.test(file);
    for (const item of ['package.json', 'LICENSE', 'src/updates.js', 'src/update-keys.json', 'src/assets/still-icon.png', 'build/icon.ico', 'firefox']) {
      if (fs.existsSync(path.join(root, item))) copy(path.join(root, item), path.join(folder, item), skip);
    }
    // --no-search leaves Still Search's engine out (checks only).
    if (!flag('no-search') && fs.existsSync(path.join(root, 'build', 'searxng-sidecar'))) {
      copy(path.join(root, 'build', 'searxng-sidecar'), path.join(folder, 'build', 'searxng-sidecar'), (file) => file.endsWith('.tar.gz'));
    }
  } else if (target.startsWith('win')) {
    const unpacked = path.join(root, 'build', 'win-unpacked');
    if (!fs.existsSync(path.join(unpacked, 'Still.exe'))) throw new Error('Build the Windows app first (npm run pack on Windows)');
    folder = path.join(staging, 'win-unpacked');
    copy(unpacked, folder);
  } else throw new Error(`No releases for ${target} yet`);
  writeJson(path.join(folder, 'release.json'), release);

  const archive = path.join(out, file);
  run('tar', ['-czf', archive, '-C', folder, '.']);
  fs.rmSync(staging, { recursive: true, force: true });
  const unsigned = { app: APP, platform: target, version, build, notes, file, size: fs.statSync(archive).size };
  return sha256(archive).then((hash) => {
    const manifest = sign({ ...unsigned, sha256: hash }, fs.readFileSync(keyFile, 'utf8'), keys[keys.length - 1].id);
    verifyManifest(manifest, target, keys);
    const manifestFile = path.join(out, manifestName(target));
    writeJson(manifestFile, manifest);
    console.log(`Still ${version} (build ${build}) for ${target}:\n  ${archive} (${(manifest.size / 1048576).toFixed(1)} MB)\n  ${manifestFile}`);
    // One GitHub release per version holds every platform's files, so
    // releases/latest/download/<manifest> finds each of them.
    if (flag('publish')) {
      const tag = `desktop-v${version}`;
      const exists = spawnSync('gh', ['release', 'view', tag], { cwd: root, stdio: 'ignore' }).status === 0;
      if (exists) run('gh', ['release', 'upload', tag, archive, manifestFile, '--clobber'], { stdio: 'inherit' });
      else run('gh', ['release', 'create', tag, archive, manifestFile, '--title', `Still ${version}`, '--notes', notes.join('\n'), '--latest'], { stdio: 'inherit' });
    }
  });
}

Promise.resolve().then(main).catch((error) => { console.error(error.message || error); process.exitCode = 1; });

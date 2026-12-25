// Makes a Still desktop release: the archive and its signed manifest
// (src/updates.js). Nothing is uploaded unless --publish is given.
//
//   node scripts/release-desktop.js [--notes "One line|Another line"] [--out dir]
//     [--platform linux-x64|win-x64] [--build N] [--version 0.1.5] [--publish]
//
// What's new comes with the release: firefox/whatsnew/<version>/whatsnew.json
// and the pictures it names (still-ecosystem DESIGN.md, What's new), written
// in everyday words, never commit messages. It travels inside the archive
// (firefox/whatsnew/<version>/ on Linux, whatsnew/ on Windows). The short notes for the
// Updates row (three lines) are --notes, or else the titles of what is new.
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

// The release's What's new, checked: the version matches, the groups have
// titles, and every picture is there.
function readWhatsNew(version) {
  const dir = path.join(root, 'firefox', 'whatsnew', version);
  const file = path.join(dir, 'whatsnew.json');
  if (!fs.existsSync(file)) return null;
  const notes = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (String(notes.version) !== version) throw new Error(`${file} is for ${notes.version}, not ${version}`);
  const groups = ['new', 'changed', 'removed'];
  const items = groups.flatMap((group) => notes[group] || []);
  // The same in German under "de", item by item.
  if (notes.de) {
    for (const group of groups) if ((notes.de[group] || []).length !== (notes[group] || []).length) throw new Error(`${file}: "${group}" has another number of items in German`);
    items.push(...groups.flatMap((group) => notes.de[group] || []));
  }
  if (!items.length) throw new Error(`${file} says nothing is new`);
  for (const item of items) {
    if (!item.title) throw new Error(`${file}: every item needs a title`);
    if (/[\u2013\u2014]/.test(JSON.stringify(item))) throw new Error(`${file}: no dashes in What's new ("${item.title}")`);
    const src = item.media?.src;
    if (src && (!/^[\w][\w./-]*$/.test(src) || src.split('/').includes('..') || !fs.existsSync(path.join(dir, src)))) {
      throw new Error(`${file}: the picture ${src} is missing`);
    }
  }
  return { dir, notes };
}

function main() {
  const target = option('platform', platform());
  const version = option('version', JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version);
  const build = Number(option('build', run('git', ['rev-list', '--count', 'HEAD'])));
  const whatsNew = readWhatsNew(version);
  if (!whatsNew) console.warn(`No What's new for ${version} (firefox/whatsnew/${version}/whatsnew.json); Still will only say it updated.`);
  const fromWhatsNew = [...(whatsNew?.notes.new || []), ...(whatsNew?.notes.changed || [])].map((item) => item.title);
  const notes = (option('notes', '') ? option('notes', '').split('|') : fromWhatsNew).map((line) => line.trim()).filter(Boolean).slice(0, 3);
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
    // The computer's copy of the kit; the phone's has its own releases.
    run(process.execPath, [path.join(root, 'firefox', 'tools', 'sync-ui.js'), '--check', '--only', 'web']);
    run(process.execPath, [path.join(root, 'firefox', 'build.js')]);
    folder = path.join(staging, 'still');
    // Only this version's What's new goes along.
    const otherNotes = (file) => path.dirname(file) === path.join(root, 'firefox', 'whatsnew') && path.basename(file) !== version;
    const skip = (file) => /[/\\]firefox[/\\](agent[/\\]node_modules|tools|\.local)$/.test(file) || /[/\\]\.git$/.test(file) || otherNotes(file);
    for (const item of ['package.json', 'LICENSE', 'src/updates.js', 'src/update-keys.json', 'src/assets/still-icon.png', 'build/icon.ico', 'firefox']) {
      if (fs.existsSync(path.join(root, item))) copy(path.join(root, item), path.join(folder, item), skip);
    }
    // Computers without a compiler get the raw mouse library ready made.
    require('../firefox/raw-mouse').compile(path.join(folder, 'firefox', 'raw-mouse', 'still-raw-mouse.so'));
    // --no-search leaves Still Search's engine out (checks only).
    if (!flag('no-search')) {
      if (!fs.existsSync(path.join(root, 'build', 'searxng-sidecar', 'searxng-sidecar'))) throw new Error('Still Search is not built in this checkout (build/searxng-sidecar): a release without it could not search. Run node scripts/build-searxng.js first');
      copy(path.join(root, 'build', 'searxng-sidecar'), path.join(folder, 'build', 'searxng-sidecar'), (file) => file.endsWith('.tar.gz'));
    }
  } else if (target.startsWith('win')) {
    const unpacked = path.join(root, 'build', 'win-unpacked');
    if (!fs.existsSync(path.join(unpacked, 'Still.exe'))) throw new Error('Build the Windows app first (npm run pack on Windows)');
    folder = path.join(staging, 'win-unpacked');
    copy(unpacked, folder);
    if (whatsNew) copy(whatsNew.dir, path.join(folder, 'whatsnew'));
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
      else run('gh', ['release', 'create', tag, archive, manifestFile, '--title', `Still ${version}`, '--notes', [whatsNew?.notes.summary, ...notes.map((line) => `- ${line}`)].filter(Boolean).join('\n'), '--latest'], { stdio: 'inherit' });
    }
  });
}

Promise.resolve().then(main).catch((error) => { console.error(error.message || error); process.exitCode = 1; });

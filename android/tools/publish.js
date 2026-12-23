#!/usr/bin/env node
// Hands the newest release build of Still for Android to desktop Still, which
// offers it to paired phones over the tailnet ("Update ready" in the app).
// Run after `./gradlew :app:assembleRelease`: npm run android:publish
//
// The build first has to pass as an update over the published one, on an emulator:
// npm run android:check-update -- --serial emulator-<port>. Without that nothing goes out.
//
// The short note under "Update ready" comes from `--notes "..."`, else the
// What's new summary, else the commit named "Android <version>: <what changed>". The build also goes on
// Still's public GitHub releases (tag android-<version>), the source phones
// use when no computer is paired or Home is off (Tim approved this, 2026-12-21;
// `--no-github` skips it). Push the commit first: the tag points at it.
//
// What's new (the sheet a phone shows once after updating) comes from
// android/whatsnew/<version>/whatsnew.json and the pictures beside it, written
// for the person in everyday words (ecosystem DESIGN.md, What's new). It is
// copied next to the build; without one the phone just says it updated.
//
// `--rollback [version]` prepares going back: it builds the release before
// the published one (or the version named) from its own commit, in a
// worktree on the big disk, with a versionCode above the published build.
// Phones then offer "Go back to Still <version>" and install it as an
// ordinary update, so nothing on the phone is lost. Run it with the Android
// environment loaded (AndroidDev/env.sh), like the build itself.
'use strict';
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const dataHome = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
const dir = process.env.STILL_APP_DIR || path.join(dataHome, 'still', 'android');
fs.mkdirSync(dir, { recursive: true });

const args = process.argv.slice(2);
const flag = name => { const i = args.indexOf(name); return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : undefined; };
const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8' }).trim();
const sha256 = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const readJson = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

/** Releases named in commits ("Android 0.12.1: ..."), newest first, with their commits. */
function releases() {
  return git('log', '--format=%H %s', '--', 'android').split('\n').map(line => {
    const match = /^(\w+) Android (\d+\.\d+\.\d+): (.*)$/.exec(line);
    return match && { commit: match[1], versionName: match[2], note: match[3].trim() };
  }).filter(Boolean);
}

/** The app first, then the note that names it, so a phone never sees a half-copied file. */
function place(apk, name, manifest) {
  fs.copyFileSync(apk, path.join(dir, `${name}.apk.tmp`));
  fs.renameSync(path.join(dir, `${name}.apk.tmp`), path.join(dir, `${name}.apk`));
  fs.writeFileSync(path.join(dir, `${name}.json.tmp`), JSON.stringify(manifest, null, 2));
  fs.renameSync(path.join(dir, `${name}.json.tmp`), path.join(dir, `${name}.json`));
}

function publish() {
  const out = path.join(__dirname, '..', 'app', 'build', 'outputs', 'apk', 'release');
  const element = JSON.parse(fs.readFileSync(path.join(out, 'output-metadata.json'), 'utf8')).elements[0];
  const apk = path.join(out, element.outputFile);
  // A going-back build took the next versionCode; a release has to go past it.
  const back = readJson(path.join(dir, 'still-back.json'));
  if (back && back.versionCode >= element.versionCode) {
    throw new Error(`Raise versionCode above ${back.versionCode}: the going-back build to ${back.versionName} uses it.`);
  }
  function whatsNew() {
    const given = flag('--notes') ?? process.env.STILL_WHATS_NEW;
    if (given) return given.trim();
    const summary = readJson(path.join(root, 'android', 'whatsnew', element.versionName, 'whatsnew.json'))?.summary;
    if (summary) return summary.trim();
    const own = releases().find(release => release.versionName === element.versionName);
    return own ? own.note.charAt(0).toUpperCase() + own.note.slice(1) : '';
  }
  const last = path.join(dir, 'still.apk');
  if (fs.existsSync(last) && !require('./check-update').passed(sha256(last), sha256(apk))) {
    throw new Error(`Not published: this build has not passed as an update over ${readJson(path.join(dir, 'still.json'))?.versionName ?? 'the last release'}.\nRun npm run android:check-update -- --serial emulator-<port>`);
  }
  const manifest = { versionCode: element.versionCode, versionName: element.versionName, sha256: sha256(apk), whatsNew: whatsNew(), commit: git('rev-parse', 'HEAD'), published: new Date().toISOString() };
  place(apk, 'still', manifest);
  // What's new travels with the build.
  const notesFrom = path.join(root, 'android', 'whatsnew', element.versionName);
  const notesTo = path.join(dir, 'whatsnew');
  fs.rmSync(notesTo, { recursive: true, force: true });
  const notes = readJson(path.join(notesFrom, 'whatsnew.json'));
  if (notes) {
    fs.cpSync(notesFrom, notesTo, { recursive: true });
    fs.writeFileSync(path.join(notesTo, 'whatsnew.json'), JSON.stringify({ version: element.versionName, ...notes, versionName: element.versionName }, null, 2));
  } else {
    console.warn(`No What's new for ${element.versionName} (android/whatsnew/${element.versionName}/whatsnew.json); phones will only say they updated.`);
  }
  // A newer release makes the old way back meaningless.
  for (const file of ['still-back.json', 'still-back.apk']) fs.rmSync(path.join(dir, file), { force: true });
  console.log(`Still for Android ${manifest.versionName} (${manifest.versionCode}) is ready for paired phones.`);

  if (!args.includes('--no-github')) {
    // Phones read still-android.json and still-android.apk from the newest android-* release.
    const named = path.join(dir, 'github');
    fs.rmSync(named, { recursive: true, force: true });
    fs.mkdirSync(named);
    fs.linkSync(path.join(dir, 'still.apk'), path.join(named, 'still-android.apk'));
    fs.writeFileSync(path.join(named, 'still-android.json'), JSON.stringify(manifest, null, 2));
    const extra = [];
    if (fs.existsSync(path.join(notesTo, 'whatsnew.json'))) {
      for (const file of fs.readdirSync(notesTo)) {
        const to = path.join(named, file === 'whatsnew.json' ? 'still-android-whatsnew.json' : `whatsnew-${file}`);
        fs.copyFileSync(path.join(notesTo, file), to);
        extra.push(to);
      }
    }
    const tag = `android-${manifest.versionName}`;
    if (!git('branch', '-r', '--contains', 'HEAD')) throw new Error(`Push ${git('rev-parse', '--short', 'HEAD')} first: ${tag} is tagged at it.`);
    execFileSync('gh', ['release', 'create', tag, '--repo', 'Hot-Sweeper/still-browser', '--title', `Still for Android ${manifest.versionName}`,
      '--notes', manifest.whatsNew || `Still for Android ${manifest.versionName}`, '--latest=false',
      // Tag the commit this build came from (pushed), not whatever main is.
      '--target', git('rev-parse', 'HEAD'),
      path.join(named, 'still-android.apk'), path.join(named, 'still-android.json'), ...extra], { stdio: 'inherit' });
    fs.rmSync(named, { recursive: true, force: true });
    // gh can leave a release as a draft (0.14.15 did); phones never see drafts.
    const draft = () => execFileSync('gh', ['release', 'view', tag, '--repo', 'Hot-Sweeper/still-browser', '--json', 'isDraft', '-q', '.isDraft'], { encoding: 'utf8' }).trim() === 'true';
    if (draft()) execFileSync('gh', ['release', 'edit', tag, '--repo', 'Hot-Sweeper/still-browser', '--draft=false', '--latest=false'], { stdio: 'inherit' });
    if (draft()) throw new Error(`${tag} is still a draft on GitHub; phones away from Home will not see it.`);
    console.log(`Published ${tag} for phones without a computer.`);
  }
  // A reminder, never a block: the engine's security fixes only reach phones when its version moves.
  require('./check-engine').check({ quiet: true }).catch(error => console.warn(`Could not check GeckoView: ${error.message}`));
}

function rollback() {
  const current = readJson(path.join(dir, 'still.json'));
  if (!current) throw new Error('Nothing is published yet, so there is nothing to go back from.');
  const known = releases();
  const wanted = flag('--rollback');
  const here = known.findIndex(release => release.versionName === current.versionName);
  const target = wanted ? known.find(release => release.versionName === wanted) : known[here + 1];
  if (!target || (here >= 0 && target.versionName === current.versionName)) throw new Error(`No earlier release to go back to from ${current.versionName}.`);
  const versionCode = current.versionCode + 1;
  // The worktree builds on the big disk; the Android environment says where that is.
  const base = process.env.STILL_ROLLBACK_DIR || (process.env.GRADLE_USER_HOME ? path.join(path.dirname(process.env.GRADLE_USER_HOME), 'still-rollback') : null);
  if (!base) throw new Error('Load the Android environment first (AndroidDev/env.sh), or set STILL_ROLLBACK_DIR.');
  const tree = path.join(base, target.versionName);
  console.log(`Building Still ${target.versionName} (${target.commit.slice(0, 7)}) as versionCode ${versionCode} in ${tree}`);
  try { git('worktree', 'remove', '--force', tree); } catch {}
  fs.rmSync(tree, { recursive: true, force: true });
  fs.mkdirSync(base, { recursive: true });
  git('worktree', 'add', '--detach', tree, target.commit);
  try {
    // What git does not carry: the SDK's address and the prebuilt Python wheels.
    const android = path.join(tree, 'android');
    fs.copyFileSync(path.join(root, 'android', 'local.properties'), path.join(android, 'local.properties'));
    for (const wheel of fs.readdirSync(path.join(root, 'android', 'wheels'))) {
      const to = path.join(android, 'wheels', wheel);
      if (!fs.existsSync(to)) fs.copyFileSync(path.join(root, 'android', 'wheels', wheel), to);
    }
    const gradleFile = path.join(android, 'app', 'build.gradle.kts');
    const source = fs.readFileSync(gradleFile, 'utf8');
    if (!/versionCode = \d+/.test(source)) throw new Error('Could not find versionCode in that build.');
    fs.writeFileSync(gradleFile, source.replace(/versionCode = \d+/, `versionCode = ${versionCode}`));
    execFileSync(path.join(android, 'gradlew'), ['-q', ':app:assembleRelease'], { cwd: android, stdio: 'inherit' });
    try { execFileSync(path.join(android, 'gradlew'), ['-q', '--stop'], { cwd: android, stdio: 'ignore' }); } catch {}
    const out = path.join(android, 'app', 'build', 'outputs', 'apk', 'release');
    const element = JSON.parse(fs.readFileSync(path.join(out, 'output-metadata.json'), 'utf8')).elements[0];
    const apk = path.join(out, element.outputFile);
    place(apk, 'still-back', { versionCode: element.versionCode, versionName: element.versionName, sha256: sha256(apk), whatsNew: `Back to ${element.versionName}`, commit: target.commit, published: new Date().toISOString() });
    console.log(`Phones on ${current.versionName} can now go back to ${element.versionName} without losing anything.`);
  } finally {
    // The build is copied out; the worktree and its gigabytes go.
    try { git('worktree', 'remove', '--force', tree); } catch {}
    fs.rmSync(tree, { recursive: true, force: true });
  }
}

try {
  if (args.includes('--rollback')) rollback();
  else publish();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}

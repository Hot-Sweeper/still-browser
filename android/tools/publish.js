#!/usr/bin/env node
// Hands the newest release build of Still for Android to desktop Still, which
// offers it to paired phones over the tailnet ("Update ready" in the app).
// Run after `./gradlew :app:assembleRelease`: npm run android:publish
//
// What's new comes from `--notes "..."`, or else from the commit named
// "Android <version>: <what changed>". `--github` also puts the build on
// Still's public GitHub releases (tag android-<version>), the source phones
// use when no computer is paired. That upload is public, so it never runs
// without the flag.
'use strict';
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const out = path.join(__dirname, '..', 'app', 'build', 'outputs', 'apk', 'release');
const meta = JSON.parse(fs.readFileSync(path.join(out, 'output-metadata.json'), 'utf8'));
const element = meta.elements[0];
const apk = path.join(out, element.outputFile);
const dataHome = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
const dir = process.env.STILL_APP_DIR || path.join(dataHome, 'still', 'android');
fs.mkdirSync(dir, { recursive: true });

const hash = crypto.createHash('sha256');
for (const chunk of [fs.readFileSync(apk)]) hash.update(chunk);
const args = process.argv.slice(2);
const flag = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
function whatsNew() {
  const given = flag('--notes') ?? process.env.STILL_WHATS_NEW;
  if (given) return given.trim();
  try {
    const subjects = execFileSync('git', ['log', '-50', '--format=%s', '--', 'android'], { cwd: path.join(__dirname, '..', '..'), encoding: 'utf8' }).split('\n');
    const prefix = `Android ${element.versionName}: `;
    const line = subjects.find(subject => subject.startsWith(prefix));
    if (line) { const text = line.slice(prefix.length).trim(); return text.charAt(0).toUpperCase() + text.slice(1); }
  } catch {}
  return '';
}
const manifest = { versionCode: element.versionCode, versionName: element.versionName, sha256: hash.digest('hex'), whatsNew: whatsNew(), published: new Date().toISOString() };
// The app first, then the note that names it, so a phone never sees a half-copied file.
fs.copyFileSync(apk, path.join(dir, 'still.apk.tmp'));
fs.renameSync(path.join(dir, 'still.apk.tmp'), path.join(dir, 'still.apk'));
fs.writeFileSync(path.join(dir, 'still.json.tmp'), JSON.stringify(manifest, null, 2));
fs.renameSync(path.join(dir, 'still.json.tmp'), path.join(dir, 'still.json'));
console.log(`Still for Android ${manifest.versionName} (${manifest.versionCode}) is ready for paired phones.`);

if (args.includes('--github')) {
  // Phones read still-android.json and still-android.apk from the newest android-* release.
  const named = path.join(dir, 'github');
  fs.rmSync(named, { recursive: true, force: true });
  fs.mkdirSync(named);
  fs.linkSync(path.join(dir, 'still.apk'), path.join(named, 'still-android.apk'));
  fs.writeFileSync(path.join(named, 'still-android.json'), JSON.stringify(manifest, null, 2));
  const tag = `android-${manifest.versionName}`;
  execFileSync('gh', ['release', 'create', tag, '--repo', 'Hot-Sweeper/still-browser', '--title', `Still for Android ${manifest.versionName}`,
    '--notes', manifest.whatsNew || `Still for Android ${manifest.versionName}`, '--latest=false',
    path.join(named, 'still-android.apk'), path.join(named, 'still-android.json')], { stdio: 'inherit' });
  fs.rmSync(named, { recursive: true, force: true });
  console.log(`Published ${tag} for phones without a computer.`);
}
// A reminder, never a block: the engine's security fixes only reach phones when its version moves.
require('./check-engine').check({ quiet: true }).catch(error => console.warn(`Could not check GeckoView: ${error.message}`));

#!/usr/bin/env node
// Hands the newest release build of Still for Android to desktop Still, which
// offers it to paired phones over the tailnet ("Update ready" in the app).
// Run after `./gradlew :app:assembleRelease`: npm run android:publish
'use strict';
const crypto = require('node:crypto');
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
const manifest = { versionCode: element.versionCode, versionName: element.versionName, sha256: hash.digest('hex'), published: new Date().toISOString() };
// The app first, then the note that names it, so a phone never sees a half-copied file.
fs.copyFileSync(apk, path.join(dir, 'still.apk.tmp'));
fs.renameSync(path.join(dir, 'still.apk.tmp'), path.join(dir, 'still.apk'));
fs.writeFileSync(path.join(dir, 'still.json.tmp'), JSON.stringify(manifest, null, 2));
fs.renameSync(path.join(dir, 'still.json.tmp'), path.join(dir, 'still.json'));
console.log(`Still for Android ${manifest.versionName} (${manifest.versionCode}) is ready for paired phones.`);
// A reminder, never a block: the engine's security fixes only reach phones when its version moves.
require('./check-engine').check({ quiet: true }).catch(error => console.warn(`Could not check GeckoView: ${error.message}`));

#!/usr/bin/env node
// Is Still for Android on the newest GeckoView? Mozilla ships security fixes
// (and plain bug fixes) as new GeckoView builds (162.0.x and the next major), and the app only gets
// them when the pinned version in app/build.gradle.kts moves. Run it with
// npm run android:check-engine; publishing runs it too and warns.
// Exit 0: current. Exit 1: a newer build exists. Exit 2: could not check.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const META = 'https://maven.mozilla.org/maven2/org/mozilla/geckoview/geckoview/maven-metadata.xml';
const gradle = path.join(__dirname, '..', 'app', 'build.gradle.kts');

function pinned() {
  const match = fs.readFileSync(gradle, 'utf8').match(/org\.mozilla\.geckoview:geckoview:([0-9.]+)/);
  if (!match) throw new Error('no GeckoView version in app/build.gradle.kts');
  return match[1];
}

// "162.0.20261204170453": major, minor, then the build's date and time.
function key(version) { return version.split('.').map(part => BigInt(part)); }
function newer(a, b) {
  const x = key(a), y = key(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const p = x[i] ?? 0n, q = y[i] ?? 0n;
    if (p !== q) return p > q;
  }
  return false;
}

async function check({ quiet = false } = {}) {
  const current = pinned();
  const response = await fetch(META, { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error(`maven.mozilla.org answered ${response.status}`);
  const versions = [...(await response.text()).matchAll(/<version>([0-9.]+)<\/version>/g)].map(m => m[1]);
  const ahead = versions.filter(v => newer(v, current)).sort((a, b) => (newer(a, b) ? 1 : -1));
  if (!ahead.length) {
    if (!quiet) console.log(`GeckoView ${current} is the newest release.`);
    return 0;
  }
  const sameMajor = ahead.filter(v => v.split('.')[0] === current.split('.')[0]);
  const latest = ahead[ahead.length - 1];
  console.warn(`GeckoView ${current} is behind: ${latest} is out${sameMajor.length ? ` (newer builds of ${current.split('.')[0]}: ${sameMajor.join(', ')}; Mozilla's advisories say whether they fix security)` : ''}.`);
  console.warn('Move the version in android/app/build.gradle.kts, build, test and publish.');
  return 1;
}

module.exports = { check };

if (require.main === module) {
  check().then(code => process.exit(code), error => {
    console.warn(`Could not check GeckoView: ${error.message}`);
    process.exit(2);
  });
}

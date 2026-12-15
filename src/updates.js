// Still's desktop updates, shared by Linux (firefox/update.js) and Windows
// (src/main.js). Node only, no dependencies.
//
// A release is a manifest next to its archive:
//   still-desktop-<platform>.json
//     { app, platform, version, build, notes: [], file, size, sha256, key, signature }
// The signature is Ed25519 over the manifest's fields in a fixed order
// (payload()), made with Still's release key (scripts/release-desktop.js).
// Nothing is trusted before both the signature and the archive's sha256 check
// out. The check is one GET of the manifest: it sends nothing but the app's
// name (in the address); the version is compared here.
//
// Where releases come from: the home server when one is set (over
// Tailscale), otherwise the app's own release source, GitHub Releases of the
// public repository, so a standalone install still updates.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const APP = 'still-desktop';
const RELEASES = 'https://github.com/Hot-Sweeper/still-browser/releases/latest/download/';
const KEYS = JSON.parse(fs.readFileSync(path.join(__dirname, 'update-keys.json'), 'utf8'));

function platform() {
  const os = process.platform === 'win32' ? 'win' : process.platform === 'darwin' ? 'mac' : 'linux';
  return `${os}-${process.arch}`;
}

const manifestName = (target = platform()) => `${APP}-${target}.json`;

function payload(manifest) {
  return JSON.stringify([manifest.app, manifest.platform, manifest.version, manifest.build,
    manifest.notes || [], manifest.file, manifest.size, manifest.sha256]);
}

function sign(manifest, privateKeyPem, keyId) {
  const signature = crypto.sign(null, Buffer.from(payload(manifest)), crypto.createPrivateKey(privateKeyPem)).toString('base64');
  return { ...manifest, key: keyId, signature };
}

// Throws unless the manifest is for this app and platform, well formed and
// signed by one of Still's keys.
function verifyManifest(manifest, target = platform(), keys = KEYS) {
  if (!manifest || manifest.app !== APP) throw new Error('This is not a Still desktop release');
  if (manifest.platform !== target) throw new Error(`This release is for ${manifest.platform}, not ${target}`);
  if (!Number.isInteger(manifest.build) || manifest.build < 1) throw new Error('The release has no build number');
  if (typeof manifest.file !== 'string' || !/^[\w.-]+$/.test(manifest.file)) throw new Error('The release names no archive');
  if (!/^[0-9a-f]{64}$/.test(manifest.sha256 || '')) throw new Error('The release has no checksum');
  if (!Number.isInteger(manifest.size) || manifest.size < 1) throw new Error('The release has no size');
  const key = keys.find((each) => each.id === manifest.key);
  if (!key) throw new Error('The release is signed with a key Still does not know');
  const publicKey = crypto.createPublicKey({ key: Buffer.from(key.publicKey, 'base64'), format: 'der', type: 'spki' });
  if (!crypto.verify(null, Buffer.from(payload(manifest)), publicKey, Buffer.from(String(manifest.signature || ''), 'base64'))) {
    throw new Error('The release signature does not match');
  }
  return manifest;
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value, null, 1));
  fs.renameSync(temp, file);
}

// One updater keeps its state in `dir` (state.json, downloads/).
// current: { version, build } of the running build (build 0: unknown).
function createUpdater({ dir, current, target = platform(), keys = KEYS, fetchImpl = globalThis.fetch }) {
  const stateFile = path.join(dir, 'state.json');
  const settingsFile = path.join(dir, 'settings.json');
  const state = () => readJson(stateFile, {});
  const save = (changes) => { const next = { ...state(), ...changes }; writeJson(stateFile, next); return next; };
  const settings = () => ({ auto: true, home: '', ...readJson(settingsFile, {}) });

  function sources() {
    const list = [];
    const home = process.env.STILL_UPDATE_HOME || settings().home;
    if (home) list.push({ name: 'home', url: new URL(manifestName(target), home.endsWith('/') ? home : `${home}/`).href });
    list.push({ name: 'releases', url: new URL(manifestName(target), process.env.STILL_UPDATE_RELEASES || RELEASES).href });
    return list;
  }

  async function fetchManifest(source) {
    const response = await fetchImpl(source.url, { redirect: 'follow', signal: AbortSignal.timeout(15000), headers: { accept: 'application/json' } });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`${source.name} answered ${response.status}`);
    return verifyManifest(await response.json(), target, keys);
  }

  // The newest release any source offers; null when there is none newer.
  async function check() {
    let found = null;
    let problem = '';
    for (const source of sources()) {
      try {
        const manifest = await fetchManifest(source);
        if (manifest && (!found || manifest.build > found.manifest.build)) found = { manifest, source };
        if (manifest) break; // the first source that answers is the one used
      } catch (error) {
        problem = error.message || String(error);
      }
    }
    const available = found && found.manifest.build > (current.build || 0)
      ? { ...found.manifest, url: new URL(found.manifest.file, found.source.url).href, source: found.source.name } : null;
    const next = save({ available, checkedAt: Date.now(), problem: found ? '' : problem });
    return { current, available, problem: next.problem };
  }

  // Downloads the available release once and checks its size and sha256.
  // Returns the archive's path.
  async function download(onProgress = () => {}) {
    const { available } = state();
    if (!available) throw new Error('There is no update to download');
    verifyManifest(available, target, keys);
    const downloads = path.join(dir, 'downloads');
    fs.mkdirSync(downloads, { recursive: true });
    const file = path.join(downloads, available.file);
    if (fs.existsSync(file) && fs.statSync(file).size === available.size && await sha256(file) === available.sha256) return file;
    const partial = `${file}.part`;
    const response = await fetchImpl(available.url, { redirect: 'follow', signal: AbortSignal.timeout(30 * 60 * 1000) });
    if (!response.ok || !response.body) throw new Error(`The download answered ${response.status}`);
    const hash = crypto.createHash('sha256');
    const out = fs.createWriteStream(partial);
    let done = 0;
    let shown = -1;
    try {
      for await (const chunk of response.body) {
        done += chunk.length;
        if (done > available.size) throw new Error('The download is larger than the release says');
        hash.update(chunk);
        if (!out.write(chunk)) await new Promise((resolve) => out.once('drain', resolve));
        const percent = Math.floor((done / available.size) * 100);
        if (percent !== shown) { shown = percent; onProgress(done / available.size); }
      }
      await new Promise((resolve, reject) => out.end((error) => (error ? reject(error) : resolve())));
    } catch (error) {
      out.destroy();
      fs.rmSync(partial, { force: true });
      throw error;
    }
    if (done !== available.size || hash.digest('hex') !== available.sha256) {
      fs.rmSync(partial, { force: true });
      throw new Error('The download was damaged');
    }
    fs.renameSync(partial, file);
    // Only the newest archive is kept.
    for (const name of fs.readdirSync(downloads)) if (name !== available.file) fs.rmSync(path.join(downloads, name), { force: true, recursive: true });
    return file;
  }

  return {
    dir, current, target, sources, check, download, state, save, settings,
    setSettings: (changes) => writeJson(settingsFile, { ...settings(), ...changes })
  };
}

function sha256(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', (chunk) => hash.update(chunk)).on('end', () => resolve(hash.digest('hex'))).on('error', reject);
  });
}

module.exports = { APP, RELEASES, platform, manifestName, payload, sign, verifyManifest, createUpdater, sha256, readJson, writeJson };

// Releases for the update checks, made from a copy of this checkout that trusts
// a key made here and thrown away with the work folder. The real release key
// is never read. release() is scripts/release-desktop.js itself, unchanged.
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');

function run(command, args, env = {}) {
  const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', env: { ...process.env, ...env }, maxBuffer: 64 << 20 });
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')}:\n${result.stdout}\n${result.stderr}`);
  return result;
}

/** { release(build, version, notes), releases: the folder they land in,
    real: the keys Still itself trusts, which know nothing of these }. */
function signedReleases(work) {
  const source = path.join(work, 'source'), releases = path.join(work, 'releases'), signingKey = path.join(work, 'throwaway-key.pem');
  // The files of this checkout as they are now, saved or not yet committed.
  for (const name of run('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard']).stdout.split('\0').filter(Boolean)) {
    if (/^(android|native)\//.test(name) || !fs.existsSync(path.join(root, name))) continue;
    fs.mkdirSync(path.dirname(path.join(source, name)), { recursive: true });
    fs.copyFileSync(path.join(root, name), path.join(source, name));
  }
  const pair = crypto.generateKeyPairSync('ed25519');
  fs.writeFileSync(signingKey, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  const file = path.join(source, 'src', 'update-keys.json');
  const real = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify([{ ...real[0], id: 'check', publicKey: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64') }], null, 2));
  const git = run('git', ['rev-parse', '--absolute-git-dir']).stdout.trim();
  // The copy has no android/, and whether the kits are the newest is asked by a real release, not here:
  // with no still-ecosystem in sight the release checks the kit's fingerprints only.
  const alone = { HOME: work, STILL_ECOSYSTEM: '' };
  const release = (build, version, notes) => run(process.execPath, [path.join(source, 'scripts', 'release-desktop.js'), '--build', String(build),
    '--version', version, '--notes', notes, '--out', releases, '--no-search'], { ...alone, STILL_RELEASE_KEY: signingKey, GIT_DIR: git, GIT_WORK_TREE: source });
  return { release, releases, real };
}
module.exports = { run, signedReleases };

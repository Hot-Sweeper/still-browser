// Raw mouse movement for games on Linux: puts raw-mouse/raw-mouse.c beside
// Still's Firefox and says how to load it (README, "Raw mouse for games").
// Whatever goes wrong here, Still starts without it and the mouse behaves as
// in Firefox. STILL_RAW_MOUSE=0 leaves it out.
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const source = path.join(__dirname, 'raw-mouse', 'raw-mouse.c');
// Only a release brings one ready made (scripts/release-desktop.js).
const NAME = 'still-raw-mouse.so';
const FLAGS = ['-O2', '-Wall', '-Wextra', '-Werror', '-fPIC', '-shared', '-fvisibility=hidden', '-Wl,-z,relro,-z,now,-z,noexecstack'];

function compile(target) {
  const next = `${target}.${process.pid}`;
  const errors = [];
  try {
    for (const compiler of ['cc', 'gcc', 'clang']) {
      const result = spawnSync(compiler, [...FLAGS, '-o', next, source, '-ldl', '-lpthread'], { encoding: 'utf8', timeout: 30000 });
      if (result.status === 0) { fs.renameSync(next, target); return; }
      errors.push(`${compiler}: ${(result.stderr || result.error?.message || 'failed').trim()}`);
    }
  } finally { fs.rmSync(next, { force: true }); }
  throw new Error(errors.join('\n'));
}

/** The variables Firefox needs to start with the library, or none. */
function prepare(runtime) {
  if (process.platform !== 'linux' || process.env.STILL_RAW_MOUSE === '0') return {};
  try {
    const target = path.join(runtime, NAME);
    // The loader splits its list at these.
    if (/[\s:]/.test(target)) throw new Error('its folder has a space or colon in its name');
    const stamp = path.join(runtime, '.still-raw-mouse-version');
    const version = createHash('sha256').update(fs.readFileSync(source)).update(FLAGS.join(' ')).digest('hex');
    let made = '';
    try { made = fs.readFileSync(stamp, 'utf8'); } catch {}
    if (made !== version || !fs.existsSync(target)) {
      const ready = path.join(__dirname, 'raw-mouse', NAME);
      if (fs.existsSync(ready)) {
        fs.copyFileSync(ready, `${target}.${process.pid}`);
        fs.renameSync(`${target}.${process.pid}`, target);
      } else compile(target);
      fs.writeFileSync(stamp, version);
    }
    return { STILL_RAW_MOUSE: target, LD_PRELOAD: [target, process.env.LD_PRELOAD].filter(Boolean).join(':') };
  } catch (error) {
    console.error(`Raw mouse for games is off: ${error.message}`);
    return {};
  }
}

module.exports = { prepare, compile, NAME };

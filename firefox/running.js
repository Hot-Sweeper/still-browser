// Whether a Still has a profile open, for everything outside of it: the
// launcher, the updater and the agent tools.
//
// Firefox locks <profile>/.parentlock for as long as it runs, and the kernel
// names who holds that lock, by its number out here. The number in Firefox's
// own `lock` link is one of inside the sandbox (sandbox.js), and the link stays
// behind when Still is killed.
const fs = require('node:fs');
const path = require('node:path');

// The process that has the profile open, or 0.
function holder(profile) {
  if (process.platform === 'win32') return 0;
  try {
    const { ino } = fs.statSync(path.join(profile, '.parentlock'));
    for (const line of fs.readFileSync('/proc/locks', 'utf8').split('\n')) {
      // "108: POSIX  ADVISORY  WRITE 3513117 00:25:12149458 0 EOF"
      const [, kind, , access, pid, place] = line.split(/\s+/);
      if (kind === 'POSIX' && access === 'WRITE' && Number(place?.split(':')[2]) === ino) return Number(pid);
    }
  } catch {}
  return 0;
}

module.exports = { holder };

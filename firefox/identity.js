// Keep GTK/Wayland window identity and Firefox's remote-command namespace in
// agreement with still.desktop. Do not use -no-remote for normal launches:
// subsequent links must reach the existing Still, even while Firefox is open.
function browserArgs() {
  return process.platform === 'linux' ? ['--class', 'still', '--name', 'still'] : [];
}

// Video decodes inside Firefox's media decoder sandbox (RDD), on the CPU.
// Decoders are a common attack path, and on a desktop CPU this is smooth
// (4K60 AV1 or VP9 takes about half of one core). STILL_GPU_VIDEO=1 decodes
// on an NVIDIA GPU instead, through nvidia-vaapi-driver: its direct backend
// needs NVIDIA device nodes and calls that the sandbox blocks, so that mode
// turns the decoder's sandbox off (Still's outer sandbox still contains it).
// Variables already set in the environment win.
function nvidiaVideoEnv() {
  if (process.env.STILL_GPU_VIDEO !== '1') return {};
  const fs = require('node:fs');
  const drivers = ['/usr/lib/dri', '/usr/lib64/dri', '/usr/lib/x86_64-linux-gnu/dri']
    .map((dir) => `${dir}/nvidia_drv_video.so`);
  if (!drivers.some((file) => fs.existsSync(file))) return {};
  return { LIBVA_DRIVER_NAME: 'nvidia', NVD_BACKEND: 'direct', MOZ_DISABLE_RDD_SANDBOX: '1' };
}

function browserEnv() {
  return process.platform === 'linux'
    ? { ...nvidiaVideoEnv(), ...process.env, MOZ_APP_REMOTINGNAME: 'still', MOZ_APP_TITLE: 'Still' }
    : { ...process.env };
}

// The app icon follows Still's theme (StillShared.sys.mjs): still.desktop
// points at the tile for the look in use. Plasma takes a window's icon from
// that entry when the window opens and keeps it, so the launcher sets it
// from the saved theme before Firefox starts; Still updates it when the
// theme changes. wait: rebuild Plasma's app cache before returning.
function setAppIcon(look, { wait = false } = {}) {
  if (!['dark', 'light', 'oled'].includes(look)) throw new Error('unknown look');
  const fs = require('node:fs');
  const path = require('node:path');
  const data = process.env.XDG_DATA_HOME || path.join(require('node:os').homedir(), '.local', 'share');
  const entry = path.join(data, 'applications', 'still.desktop');
  const icon = path.join(data, 'still', 'icons', `still-icon-${look}.svg`);
  if (!fs.existsSync(entry) || !fs.existsSync(icon)) return false;
  const text = fs.readFileSync(entry, 'utf8');
  const line = `Icon=${icon}`;
  const next = /^Icon=.*$/m.test(text) ? text.replace(/^Icon=.*$/m, line) : text.replace(/^\[Desktop Entry\]$/m, `$&\n${line}`);
  if (next === text) return false;
  fs.writeFileSync(`${entry}.tmp`, next);
  fs.renameSync(`${entry}.tmp`, entry);
  const { spawn, spawnSync } = require('node:child_process');
  for (const tool of ['kbuildsycoca6', 'kbuildsycoca5']) {
    const found = spawnSync('which', [tool], { encoding: 'utf8' }).stdout.trim();
    if (!found) continue;
    if (wait) spawnSync(found, [], { stdio: 'ignore', timeout: 5000 });
    else spawn(found, [], { stdio: 'ignore' }).on('error', () => {});
    break;
  }
  return true;
}

// The look saved in a profile ("system" is only known inside Firefox).
function savedLook(profile) {
  try {
    const prefs = require('node:fs').readFileSync(require('node:path').join(profile, 'prefs.js'), 'utf8');
    const look = /user_pref\("still\.theme",\s*"([a-z]+)"\);/.exec(prefs)?.[1];
    return ['dark', 'light', 'oled'].includes(look) ? look : null;
  } catch { return null; }
}

module.exports = { browserArgs, browserEnv, setAppIcon, savedLook };

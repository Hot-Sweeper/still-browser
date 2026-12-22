// A desktop of its own for the checks that need a real window (Linux): a KWin
// without a screen, with its own runtime folder and message bus. Nothing
// appears on the desktop you work on, and nothing there can disturb a check.
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check, label) {
  for (let i = 0; i < 150; i++) { if (check()) return; await wait(100); }
  throw new Error(`The check's own desktop did not start: ${label}`);
}

/** hz: how often its screen is drawn in a second (KWin's own without a screen is 60). */
async function desktop({ width = 1600, height = 1000, hz = 60 } = {}) {
  // Sockets only, and their paths must stay short.
  const run = fs.mkdtempSync('/tmp/still-desk-');
  fs.chmodSync(run, 0o700);
  const bus = path.join(run, 'bus');
  const env = { ...process.env, XDG_RUNTIME_DIR: run, DBUS_SESSION_BUS_ADDRESS: `unix:path=${bus}`,
    XDG_CONFIG_HOME: path.join(run, 'config'), XDG_CACHE_HOME: path.join(run, 'cache'), XDG_CURRENT_DESKTOP: 'KDE', XDG_SESSION_TYPE: 'wayland' };
  for (const name of ['DISPLAY', 'XAUTHORITY', 'WAYLAND_DISPLAY', 'WAYLAND_SOCKET']) delete env[name];
  const children = [];
  const start = (command, args, extra = {}) => {
    const child = spawn(command, args, { env: { ...env, ...extra }, stdio: 'ignore' });
    child.on('error', () => {});
    children.push(child);
  };
  const stop = async () => {
    for (const child of children.reverse()) if (child.exitCode === null && child.pid) {
      child.kill('SIGTERM');
      for (let i = 0; i < 30 && child.exitCode === null && child.signalCode === null; i++) await wait(100);
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
    // A browser that is just closing may write once more.
    for (let i = 0; i < 4; i++) { fs.rmSync(run, { recursive: true, force: true }); await wait(500); }
  };
  try {
    start('dbus-daemon', ['--session', '--nofork', '--nopidfile', `--address=unix:path=${bus}`]);
    await until(() => fs.existsSync(bus), 'dbus-daemon');
    // KWin lets only its own shell list windows; the checks ask it instead.
    start('kwin_wayland', ['--virtual', '--socket', 'still-check', '--width', String(width), '--height', String(height),
      '--no-lockscreen', '--no-global-shortcuts', '--no-kactivities'], { KWIN_WAYLAND_NO_PERMISSION_CHECKS: '1' });
    await until(() => fs.existsSync(path.join(run, 'still-check')), 'kwin_wayland');
    if (hz !== 60) {
      const kscreen = (...list) => spawnSync('kscreen-doctor', list, { env: { ...env, WAYLAND_DISPLAY: 'still-check' }, encoding: 'utf8', timeout: 10000 }).stdout || '';
      const set = () => new RegExp(`@${hz - 1}\\.\\d+\\*|@${hz}(\\.\\d+)?\\*`).test(kscreen('-o').replace(/\x1b\[[0-9;]*m/g, ''));
      kscreen(`output.Virtual-0.addCustomMode.${width}.${height}.${hz * 1000}.full`);
      kscreen(`output.Virtual-0.mode.${width}x${height}@${hz}`);
      await until(set, `a screen at ${hz} Hz (kscreen-doctor)`);
    }
  } catch (error) { await stop(); throw error; }
  return { env: { ...env, WAYLAND_DISPLAY: 'still-check' }, stop };
}
module.exports = { desktop };

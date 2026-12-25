// A desktop of its own for the checks that need a real window (Linux): a KWin
// without a screen, with its own runtime folder and message bus. Nothing
// appears on the desktop you work on, and nothing there can disturb a check.
//
// Reading this file takes the desktop you work on out of reach: a check, and
// everything it starts, no longer knows its address. session.js and marionette.js
// read it first, and launch() brings a desktop of its own to every browser that
// is not headless.
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const REAL = ['DISPLAY', 'XAUTHORITY', 'WAYLAND_DISPLAY', 'WAYLAND_SOCKET'];
if (process.platform === 'linux') for (const name of REAL) delete process.env[name];

const NAME = 'still-check', open = new Set();
/** Whether env leads to a desktop this check brought itself, one that still runs. */
const isOwn = (env) => env.WAYLAND_DISPLAY === NAME && !env.DISPLAY && open.has(env.XDG_RUNTIME_DIR);

async function until(check, label) {
  for (let i = 0; i < 150; i++) { if (check()) return; await wait(100); }
  throw new Error(`The check's own desktop did not start: ${label}`);
}

/** hz: how often its screen is drawn in a second (KWin's own without a screen is 60). scale: the screen's. */
async function desktop({ width = 1600, height = 1000, hz = 60, scale = 1 } = {}) {
  // Sockets only, and their paths must stay short.
  const run = fs.mkdtempSync('/tmp/still-desk-');
  fs.chmodSync(run, 0o700);
  const bus = path.join(run, 'bus');
  const env = { ...process.env, XDG_RUNTIME_DIR: run, DBUS_SESSION_BUS_ADDRESS: `unix:path=${bus}`,
    XDG_CONFIG_HOME: path.join(run, 'config'), XDG_CACHE_HOME: path.join(run, 'cache'), XDG_CURRENT_DESKTOP: 'KDE', XDG_SESSION_TYPE: 'wayland',
    // kscreen-doctor asks KWin itself instead of a service.
    KSCREEN_BACKEND_INPROCESS: '1' };
  for (const name of REAL) delete env[name];
  const children = [];
  // A check that ends early leaves nothing running.
  const now = () => { for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); fs.rmSync(run, { recursive: true, force: true }); };
  process.once('exit', now);
  const start = (command, args, extra = {}) => {
    const child = spawn(command, args, { env: { ...env, ...extra }, stdio: 'ignore' });
    child.on('error', () => {});
    children.push(child);
  };
  const stop = async () => {
    open.delete(run);
    for (const child of children.reverse()) if (child.exitCode === null && child.pid) {
      child.kill('SIGTERM');
      for (let i = 0; i < 30 && child.exitCode === null && child.signalCode === null; i++) await wait(100);
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
    // A program that is just closing may write once more: the last look is at the very end (now).
    for (let i = 0; i < 4; i++) { fs.rmSync(run, { recursive: true, force: true }); await wait(500); }
  };
  try {
    // No service files: nothing of the desktop is started on this bus. The desktop's own portal
    // would come up without a screen and crash again and again, with a crash report each time.
    const config = path.join(run, 'bus.conf');
    fs.writeFileSync(config, `<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN" "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig><type>session</type><listen>unix:path=${bus}</listen><auth>EXTERNAL</auth>
<policy context="default"><allow send_destination="*" eavesdrop="true"/><allow eavesdrop="true"/><allow own="*"/></policy></busconfig>`);
    start('dbus-daemon', [`--config-file=${config}`, '--nofork', '--nopidfile']);
    await until(() => fs.existsSync(bus), 'dbus-daemon');
    // KWin lets only its own shell list windows; the checks ask it instead.
    start('kwin_wayland', ['--virtual', '--socket', NAME, '--width', String(width), '--height', String(height),
      '--no-lockscreen', '--no-global-shortcuts', '--no-kactivities'], { KWIN_WAYLAND_NO_PERMISSION_CHECKS: '1' });
    await until(() => fs.existsSync(path.join(run, NAME)), 'kwin_wayland');
    const kscreen = (...list) => spawnSync('kscreen-doctor', list, { env: { ...env, WAYLAND_DISPLAY: NAME }, encoding: 'utf8', timeout: 10000 }).stdout || '';
    const screen = () => kscreen('-o').replace(/\x1b\[[0-9;]*m/g, '');
    if (hz !== 60) {
      const set = () => new RegExp(`@${hz - 1}\\.\\d+\\*|@${hz}(\\.\\d+)?\\*`).test(screen());
      kscreen(`output.Virtual-0.addCustomMode.${width}.${height}.${hz * 1000}.full`);
      kscreen(`output.Virtual-0.mode.${width}x${height}@${hz}`);
      await until(set, `a screen at ${hz} Hz (kscreen-doctor)`);
    }
    if (scale !== 1) {
      kscreen(`output.Virtual-0.scale.${scale}`);
      await until(() => Number(/Scale: ([\d.]+)/.exec(screen())?.[1]) === scale, `a screen at scale ${scale} (kscreen-doctor)`);
    }
  } catch (error) { await stop(); throw error; }
  open.add(run);
  return { env: { ...env, WAYLAND_DISPLAY: NAME }, stop };
}
module.exports = { desktop, isOwn };

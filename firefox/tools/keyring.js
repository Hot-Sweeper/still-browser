// A message bus of a check's own with a keyring in memory on it (Linux).
// Passkeys and sealed secrets need a keyring; a check must neither write into
// yours nor hang because there is none, or because it is locked.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

// Puts it into this process's environment, which the browser inherits.
async function keyring() {
  if (process.platform !== 'linux') return { stop() {} };
  // In the runtime folder, the only place Still's outer sandbox lets its bus
  // proxy reach.
  const run = fs.mkdtempSync(path.join(process.env.XDG_RUNTIME_DIR || '/tmp', 'still-keys-'));
  const bus = path.join(run, 'bus');
  const before = process.env.DBUS_SESSION_BUS_ADDRESS;
  const children = [];
  const stop = () => {
    for (const child of children.reverse()) child.kill('SIGTERM');
    if (before === undefined) delete process.env.DBUS_SESSION_BUS_ADDRESS;
    else process.env.DBUS_SESSION_BUS_ADDRESS = before;
    fs.rmSync(run, { recursive: true, force: true });
  };
  // Starts a program and waits for its first line.
  const start = (command, args, env = process.env) => new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, stdio: ['ignore', 'pipe', 'inherit'] });
    children.push(child);
    child.on('error', reject);
    child.on('exit', () => reject(new Error(`${command} ended before it was ready`)));
    child.stdout.once('data', resolve);
  });
  try {
    // No service files: nothing of the desktop can be started on this bus.
    const config = path.join(run, 'bus.conf');
    fs.writeFileSync(config, `<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN" "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig><type>session</type><listen>unix:path=${bus}</listen><auth>EXTERNAL</auth>
<policy context="default"><allow send_destination="*" eavesdrop="true"/><allow eavesdrop="true"/><allow own="*"/></policy></busconfig>`);
    await start('dbus-daemon', [`--config-file=${config}`, '--nofork', '--nopidfile', '--print-address']);
    process.env.DBUS_SESSION_BUS_ADDRESS = `unix:path=${bus}`;
    await start('/usr/bin/python3', [path.join(__dirname, 'test-keyring.py')]);
  } catch (error) { stop(); throw error; }
  return { stop };
}
module.exports = { keyring };

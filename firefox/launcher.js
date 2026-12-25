// Starts Still on Firefox: Still's runtime (see install-runtime.js) with a
// persistent profile. The browser starts Still Search itself. No automation or
// remote debugging is attached, so sites see an ordinary Firefox.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { install, runtime: installedRuntime, executableName, dataRoot } = require('./install-runtime');
const { browserArgs, browserEnv, setAppIcon, savedLook } = require('./identity');
const sandbox = require('./sandbox');
const update = require('./update');
const devices = require('./devices');
const rawMouse = require('./raw-mouse');

const root = path.resolve(__dirname, '..');
const prototypeRoot = path.join(path.parse(root).root, 'Still Firefox Prototype');
const profile = process.env.STILL_FIREFOX_PROFILE || (process.platform === 'win32' ? path.join(prototypeRoot, 'profile') : path.join(dataRoot, 'profile'));

// Firefox marks a profile in use with a `lock` link naming the owner's pid.
function stillIsRunning() {
  if (process.platform === 'win32') return false;
  try {
    const pid = Number(fs.readlinkSync(path.join(profile, 'lock')).split('+').pop());
    if (!pid) return false;
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

async function main() {
  // An installed Still takes a ready update before it starts (update.js),
  // and then runs the new build's own launcher.
  if (update.installed() && !stillIsRunning()) {
    const root = update.apply();
    if (root && root !== fs.realpathSync(path.resolve(__dirname, '..'))) {
      const next = spawn(process.execPath, [path.join(root, 'firefox', 'launcher.js'), ...process.argv.slice(2)], { stdio: 'inherit' });
      next.on('exit', (code) => { process.exitCode = code || 0; });
      return;
    }
  }
  const running = stillIsRunning();
  // A checkout: what changed in its sources is built now, so Still never
  // starts with an older new tab page than its own window.
  const built = path.join(__dirname, 'build', 'manifest.json');
  if (!running && !update.installed()) {
    const extension = require('./build.js');
    try {
      if (extension.stale()) extension.build();
    } catch (error) {
      if (!fs.existsSync(built)) throw error;
      console.error(`Could not build Still's extension, starting with the last one: ${error.message}`);
    }
  }
  if (!fs.existsSync(built)) throw new Error('Run npm run firefox:build before launching Still on Firefox.');
  // A running Still only needs the link handed over. Updating its files now
  // would fail on its busy executable and drop the link; the update installs
  // on the next start instead.
  const runtime = running && fs.existsSync(path.join(installedRuntime, executableName)) ? installedRuntime : install();
  fs.mkdirSync(profile, { recursive: true });

  console.log(`Profile: ${profile}`);
  const firefox = [path.join(runtime, executableName), ...browserArgs(), '-profile', profile, '--wait-for-browser', ...process.argv.slice(2)];
  // The app icon for the saved theme, before the window exists (identity.js).
  if (process.platform === 'linux') {
    try { const look = savedLook(profile); if (look) setAppIcon(look, { wait: true }); } catch (error) { console.error(error.message); }
  }
  // A running Still only gets the link; nothing is loaded for that.
  const preload = running ? {} : rawMouse.prepare(runtime);
  // Linux: inside Still's outer sandbox (sandbox.js) unless STILL_SANDBOX=0.
  const boxed = sandbox.sandboxAvailable() ? await sandbox.prepare({ runtime, profile, dataRoot, env: preload }) : null;
  if (boxed) console.log('Sandbox: on');
  process.on('exit', () => boxed?.cleanup());
  // Still asks to be started again by leaving this mark before it closes (StillHost.restart).
  const again = path.join(profile, 'still-restart');
  if (!running) fs.rmSync(again, { force: true });
  const child = spawn(boxed ? boxed.command : firefox[0], boxed ? [...boxed.args, '--', ...firefox] : firefox.slice(1), {
    cwd: runtime,
    // Where Still's own helpers are, `still devices` and `still quiet` (StillHost.sys.mjs).
    env: { ...browserEnv(), ...(boxed ? {} : preload), STILL_HELPER_COMMAND: JSON.stringify([process.execPath, __filename]) },
    stdio: boxed ? boxed.stdio('inherit') : 'inherit'
  });
  devices.repairLater();
  let stopping = false;
  const stop = (signal) => {
    if (stopping) return;
    stopping = true;
    if (signal && child.exitCode === null) child.kill(signal);
  };
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));
  child.on('error', (error) => {
    stop();
    console.error(error.message);
    process.exitCode = 1;
  });
  child.on('exit', (code) => {
    stop();
    boxed?.cleanup();
    process.exitCode = code || 0;
    // Still has closed: a ready update takes over now (update.js), and
    // Restart to update and Restart now start it again.
    try {
      const { root, restart } = update.afterQuit();
      const asked = !running && fs.existsSync(again);
      if (asked) fs.rmSync(again, { force: true });
      if (restart || asked) {
        const launcher = path.join(root || path.resolve(__dirname, '..'), 'firefox', 'launcher.js');
        spawn(process.execPath, [launcher], { detached: true, stdio: 'ignore' }).unref();
      }
    } catch (error) { console.error(`Update: ${error.message}`); }
  });
}

// `still mcp` and `still agent ...` talk to a running Still (see agent/);
// they never start a second browser process themselves.
const [mode, ...rest] = process.argv.slice(2);
if (mode === 'mcp') {
  require('./agent/mcp').main();
} else if (mode === 'acp') {
  // `still acp codex|claude`: an Agent Client Protocol adapter on stdio, for
  // Still's side chat (or any ACP client). Adapters are pinned in agent/.
  const adapters = {
    codex: '@agentclientprotocol/codex-acp',
    claude: '@agentclientprotocol/claude-agent-acp'
  };
  // Each adapter's own command, from its package.json "bin": newer versions
  // no longer export their files by path.
  const adapterEntry = (name) => {
    const manifest = require.resolve(`${name}/package.json`, { paths: [path.join(__dirname, 'agent')] });
    const { bin, main } = JSON.parse(fs.readFileSync(manifest, 'utf8'));
    const file = typeof bin === 'string' ? bin : Object.values(bin || {})[0] || main || 'dist/index.js';
    return path.join(path.dirname(manifest), file);
  };
  const entry = adapters[rest[0]] ? adapterEntry(adapters[rest[0]]) : null;
  if (!entry) {
    console.error(`Usage: still acp ${Object.keys(adapters).join('|')}`);
    process.exitCode = 2;
  } else {
    const child = require('node:child_process').spawn(process.execPath, [entry, ...rest.slice(1)], { stdio: 'inherit' });
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => child.kill(signal));
    child.on('exit', (code, signal) => { process.exitCode = code ?? (signal ? 1 : 0); });
  }
} else if (mode === 'update') {
  // `still update ...`: Settings' Updates group (update.js).
  update.cli(rest).catch((error) => {
    process.stdout.write(`${JSON.stringify({ error: error.message || String(error) })}\n`);
    process.exitCode = 1;
  });
} else if (mode === 'devices') {
  // `still devices`: Settings' Devices group (devices.js).
  devices.main().then(() => process.exit(0), () => process.exit(1));
} else if (mode === 'quiet') {
  // `still quiet`: Do Not Disturb, for a pack's sounds (quiet.js).
  require('./quiet').main().then(() => process.exit(0), () => process.exit(1));
} else if (mode === 'install') {
  try { update.install({ force: rest.includes('--force') }); } catch (error) { console.error(error.message); process.exitCode = 1; }
} else if (mode === 'agent') {
  require('./agent/cli').main(rest).catch((error) => {
    console.error(error.message || error);
    process.exitCode = 1;
  });
} else {
  main().catch((error) => {
    console.error(error.message || error);
    process.exitCode = 1;
  });
}

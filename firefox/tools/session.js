// Launches Still's Firefox runtime with a profile and a Marionette connection.
// Used by the launcher (persistent profile) and by the UI checks (disposable).
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { desktop, isOwn } = require('./desktop');
const { Marionette } = require('./marionette');
const { install, testRuntime, executableName } = require('../install-runtime');
const { browserArgs, browserEnv } = require('../identity');
const rawMouse = require('../raw-mouse');

const extensionDir = path.join(__dirname, '..', 'build');

// A check that waits for something that never comes ends without a word, and Node calls that a
// success. One whose browser was never stopped did not come to its end; nothing of it stays behind.
const open = new Set();
process.on('exit', (code) => {
  for (const drop of open) try { drop(); } catch {}
  if (code || !open.size) return;
  console.error('The check ended before it was done: its browser was never stopped');
  process.exitCode = 1;
});

/** Starts the browser. Without headless it gets a desktop of its own on Linux (desktop.js), never yours;
    a check that needs a special one makes it first and puts its env into process.env. */
async function launch({ profile, port = 2828 + Math.floor(Math.random() * 500), headless = false, extension = false, imports = false, cleanup = false, args = [], marionette: useMarionette = true, prefs = {}, sandbox = false, wrap = [] } = {}) {
  const runtime = install(testRuntime);
  const disposable = !profile;
  const profileDir = profile || fs.mkdtempSync(path.join(os.tmpdir(), 'still-ff-'));
  fs.mkdirSync(profileDir, { recursive: true });
  fs.writeFileSync(path.join(profileDir, 'user.js'), [
    `user_pref("marionette.port", ${port});`,
    'user_pref("browser.shell.checkDefaultBrowser", false);',
    'user_pref("datareporting.policy.dataSubmissionPolicyBypassNotification", true);',
    'user_pref("toolkit.telemetry.reportingpolicy.firstRun", false);',
    // Test windows sit behind other apps; keep them painting and playing.
    'user_pref("widget.windows.window_occlusion_tracking.enabled", false);',
    'user_pref("media.autoplay.default", 0);',
    // Test browsers get their own agent socket, never the running Still's.
    `user_pref("still.packs.testDir", ${JSON.stringify(path.join(profileDir, 'still-packs'))});`,
    `user_pref("still.agent.dir", ${JSON.stringify(path.join(profileDir, 'agent'))});`,
    'user_pref("still.agent.debug", true);',
    // Agents are off by default; test profiles let their own clients in.
    'user_pref("still.agent.enabled", true);',
    // Checks run without the ad blocker unless they ask for it.
    `user_pref("still.security.adblock", ${process.env.STILL_TEST_UBLOCK === '1'});`,
    // A fresh profile knows no sites, so every site would run without the
    // JIT; checks measure Still itself unless they ask (check-jit does).
    'user_pref("still.security.jit", "on");',
    // Nor do they look into the browsers on this computer or its mounted
    // drives: only check-settings.js does, and only when told "real".
    `user_pref("still.import.testHome", ${JSON.stringify(path.join(profileDir, 'no-home'))});`,
    // Checks never change the app icon of the Still you use.
    'user_pref("still.appIcon.follow", false);',
    ...Object.entries(prefs).map(([name, value]) => `user_pref(${JSON.stringify(name)}, ${JSON.stringify(value)});`),
    // Checks never make sound; the personal profile keeps its own volume.
    ...(disposable ? ['user_pref("media.volume_scale", "0.0");'] : []),
    // The first-start imports copy and read large databases; only the import
    // checks want them.
    ...(imports ? [] : ['user_pref("still.import.electron.done", true);', 'user_pref("still.import.history.done", true);'])
  ].join('\n'));
  // wrap: what the browser is started through (a slower computer, another screen); it must hand over with exec.
  const firefox = [...wrap, path.join(runtime, executableName),
    ...browserArgs(), '-no-remote', '-profile', profileDir, ...(useMarionette ? ['--marionette', '--remote-allow-system-access'] : []),
    ...(headless ? ['--headless'] : []), ...args
  ];
  // sandbox: run inside Still's outer sandbox, as the launcher does.
  const preload = rawMouse.prepare(runtime);
  const boxed = sandbox ? await require('../sandbox').prepare({ runtime, profile: profileDir, dataRoot: require('../install-runtime').dataRoot, extraBinds: extension ? [[extensionDir, extensionDir, 'ro']] : [], env: preload }) : null;
  // wrap with a screen of its own (frames.js) brings that one.
  const own = process.platform === 'linux' && !headless && !wrap.some((part) => part.startsWith('DISPLAY=')) && !isOwn(process.env) ? await desktop() : null;
  const child = spawn(boxed ? boxed.command : firefox[0], boxed ? [...boxed.args, '--', ...firefox] : firefox.slice(1), { stdio: ((base) => boxed ? boxed.stdio(base) : base)(process.env.STILL_TEST_LOG ? ['ignore', fs.openSync(process.env.STILL_TEST_LOG, 'a'), fs.openSync(process.env.STILL_TEST_LOG, 'a')] : 'ignore'), windowsHide: false, env: { ...browserEnv(), ...(boxed ? {} : preload), ...own?.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' } });
  const drop = () => { child.kill('SIGKILL'); boxed?.cleanup(); if (disposable) fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 5 }); };
  open.add(drop);
  let marionette = null, stopped = false;
  const session = {
    child, marionette, profileDir, runtime, agentDir: path.join(profileDir, 'agent'),
    sandbox: boxed,
    async stop() {
      if (stopped) return;
      stopped = true;
      open.delete(drop);
      if (marionette) {
        try { await marionette.send('Marionette:Quit', { flags: ['eForceQuit'] }); } catch {}
        marionette.close();
      } else if (child.exitCode === null) {
        try { child.kill('SIGTERM'); } catch {}
      }
      await new Promise((resolve) => {
        if (child.exitCode !== null) return resolve();
        const timer = setTimeout(() => { try { child.kill(); } catch {} resolve(); }, 5000);
        child.once('exit', () => { clearTimeout(timer); resolve(); });
      });
      boxed?.cleanup();
      await own?.stop();
      // Disposable profiles hold a full cache; never leave them behind.
      if (disposable || cleanup) {
        for (let attempt = 0; attempt < 20; attempt++) {
          try { fs.rmSync(profileDir, { recursive: true, force: true }); break; } catch { await new Promise((r) => setTimeout(r, 500)); }
        }
      }
    }
  };
  try {
    marionette = session.marionette = useMarionette ? await new Marionette(port).connect(45000) : null;
    if (marionette) await marionette.session();
    if (marionette && extension && fs.existsSync(path.join(extensionDir, 'manifest.json'))) {
      // Still loads the extension itself on every start (StillShared.sys.mjs),
      // from the runtime that install() just filled. Installing it here a second
      // time left it broken: enabled, but without its pages or background.
      await marionette.chrome();
      const ready = await marionette.runAsync(`const done = arguments[arguments.length - 1];
        (async () => {
          const { StillShared } = ChromeUtils.importESModule("resource://still/StillShared.sys.mjs");
          await StillShared.extensionReady;
          for (let i = 0; i < 100 && !WebExtensionPolicy.getByID("still-prototype@tim.local")?.active; i++) await new Promise((resolve) => ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs").setTimeout(resolve, 100));
          return Boolean(WebExtensionPolicy.getByID("still-prototype@tim.local")?.active);
        })().then(done, (error) => done(String(error)));`);
      if (ready !== true) throw new Error(`Still's extension did not start: ${ready}`);
      await marionette.content();
    }
  } catch (error) { await session.stop(); throw error; }
  return session;
}

module.exports = { launch };

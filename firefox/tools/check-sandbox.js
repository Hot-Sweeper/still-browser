// Still's outer sandbox (firefox/sandbox.js), headless with a fresh profile:
// pages load; the home folder is hidden apart from Still's data, Downloads
// (writable) and the personal folders (read only); no process but Still's own
// is in sight; Still's own files are read only; Firefox's sandbox and the system's Firefox policies still apply; the
// host broker runs allowed programs and refuses the rest; agents outside
// still reach Still's agent socket. Needs the network.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { launch } = require('./session');
const { sandboxAvailable } = require('../sandbox');
const { holder } = require('../running');
const { StillClient } = require('../agent/client');

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, label, timeout = 20000) {
  const end = Date.now() + timeout;
  for (;;) {
    let value;
    try { value = await check(); } catch {}
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out: ${label}`);
    await wait(250);
  }
}

async function main() {
  if (!sandboxAvailable()) throw new Error('bubblewrap or xdg-dbus-proxy is missing');
  const home = os.homedir();
  let session;
  try {
    session = await launch({ headless: true, sandbox: true, extension: true, prefs: { 'remote.prefs.recommended': false } });
    const m = session.marionette;
    await m.chrome();

    const seen = await m.runAsync(`const done = arguments[arguments.length - 1];
      const home = ${JSON.stringify(home)};
      (async () => {
        const exists = (p) => IOUtils.exists(p).catch(() => false);
        const out = {
          broker: Boolean(Services.env.get("STILL_HOST_SOCKET")),
          ssh: await exists(home + "/.ssh"),
          bashrc: await exists(home + "/.bashrc"),
          config: await exists(home + "/.config/autostart"),
          projects: await exists(home + "/Projects/still-browser/package.json"),
          t3userdata: await exists(home + "/.t3/userdata"),
          userns: Services.sysinfo.getProperty("hasUserNamespaces"),
          contentSandbox: Services.sysinfo.getProperty("canSandboxContent"),
          level: Services.prefs.getIntPref("security.sandbox.content.level", 0),
          policies: Object.keys(Services.policies.getActivePolicies() || {}),
          display: Services.env.get("DISPLAY")
        };
        const downloads = home + "/Downloads/.still-sandbox-check";
        try { await IOUtils.writeUTF8(downloads, "ok"); out.downloadsWritable = true; await IOUtils.remove(downloads); } catch { out.downloadsWritable = false; }
        const runtime = Services.dirsvc.get("GreD", Ci.nsIFile).path + "/still-chrome/.still-sandbox-check";
        try { await IOUtils.writeUTF8(runtime, "no"); out.runtimeWritable = true; await IOUtils.remove(runtime); } catch { out.runtimeWritable = false; }
        const pictures = home + "/Pictures";
        out.pictures = await exists(pictures);
        if (out.pictures) {
          try { await IOUtils.writeUTF8(pictures + "/.still-sandbox-check", "no"); out.picturesWritable = true; await IOUtils.remove(pictures + "/.still-sandbox-check"); } catch { out.picturesWritable = false; }
        }
        const { StillHost } = ChromeUtils.importESModule("resource://still/StillHost.sys.mjs");
        const run = async (command, args) => {
          const proc = await StillHost.call({ command, arguments: args, stderr: "stdout" });
          let text = "";
          for (let chunk; (chunk = await proc.stdout.readString());) text += chunk;
          return { exitCode: (await proc.wait()).exitCode, text: text.slice(0, 200) };
        };
        out.refused = await run("bash", ["-c", "id"]);
        out.refusedArgs = await run("tailscale", ["up", "--reset"]);
        out.allowed = StillHost.hasCommand("tailscale") ? await run("tailscale", ["status", "--json"]) : null;
        out.t3 = StillHost.hasCommand("t3") ? await run("t3", ["--version"]) : null;
        try { await StillHost.readJSON(home + "/.ssh/config"); out.readSecret = true; } catch { out.readSecret = false; }
        // Do Not Disturb, for a pack's sounds: one word, yes or no.
        const quiet = await StillHost.quiet();
        out.quiet = await quiet.stdout.readString();
        await quiet.stdin.close();
        out.quietEnds = (await quiet.wait()).exitCode;
        // Beside Still's own folder lies the sync service's socket: not here.
        out.stillRun = (await IOUtils.getChildren(Services.env.get("XDG_RUNTIME_DIR") + "/still").catch(() => [])).map((p) => PathUtils.filename(p));
        out.processes = await Promise.all((await IOUtils.getChildren("/proc")).filter((p) => /^\\/proc\\/\\d+$/.test(p))
          .map((p) => IOUtils.read(p + "/cmdline", { maxBytes: 4096 }).then((bytes) => new TextDecoder().decode(bytes), () => "")));
        out.syncKeys = await exists((Services.env.get("XDG_DATA_HOME") || home + "/.local/share") + "/still/sync");
        return out;
      })().then(done, (error) => done({ error: String(error) }));`);
    assert.ok(!seen.error, seen.error);
    assert.equal(seen.broker, true, 'host broker socket');
    assert.equal(seen.ssh, false, '~/.ssh is hidden');
    assert.equal(seen.bashrc, false, '~/.bashrc is hidden');
    assert.equal(seen.config, false, '~/.config is hidden');
    assert.equal(seen.projects, false, 'project files are hidden');
    assert.equal(seen.t3userdata, false, "T3's data is hidden");
    assert.equal(seen.display, '', 'no X11 display inside');
    assert.equal(seen.downloadsWritable, true, 'Downloads is writable');
    assert.equal(seen.runtimeWritable, false, "Still's own files are read only");
    if (seen.pictures) assert.equal(seen.picturesWritable, false, 'Pictures is read only');
    assert.equal(seen.userns, true, "Firefox's own sandbox still gets user namespaces");
    assert.equal(seen.contentSandbox, true, "Firefox's content sandbox works inside");
    assert.ok(seen.level >= 4, `content sandbox level ${seen.level}`);
    if (fs.existsSync('/etc/firefox/policies/policies.json')) assert.ok(seen.policies.length, 'system Firefox policies still apply');
    assert.equal(seen.refused.exitCode, 126, 'the broker refuses bash');
    assert.match(seen.refused.text, /not allowed/);
    assert.equal(seen.refusedArgs.exitCode, 126, 'the broker refuses tailscale up');
    assert.match(seen.quiet, /^[01]\n$/, 'Do Not Disturb is a yes or no');
    assert.equal(seen.quietEnds, 0, 'and the question ends when nobody listens');
    assert.deepEqual(seen.stillRun, ['browser'], "only Still's own folder, never the sync service's socket");
    assert.ok(seen.processes.some((line) => line.includes(session.profileDir)), 'Still sees its own processes');
    assert.ok(!seen.processes.some((line) => line.includes(path.basename(__filename))), 'and none outside, such as this check');
    assert.equal(seen.syncKeys, false, "the sync service's keys are hidden");
    assert.equal(seen.readSecret, false, 'the broker reads only its three settings files');
    if (seen.allowed) assert.match(seen.allowed.text, /^\s*\{/, 'tailscale status runs outside and answers');
    if (seen.t3) assert.equal(seen.t3.exitCode, 0, `t3 runs outside for the side chat: ${seen.t3.text}`);
    console.log(`files: home hidden, Downloads writable, ${seen.pictures ? 'Pictures read only, ' : ''}runtime read only`);
    console.log(`firefox: user namespaces ${seen.userns}, content sandbox level ${seen.level}, system policies [${seen.policies.join(', ')}]`);
    // The outer seccomp filter covers Firefox's main process (which has no
    // filter of its own) and every process it starts.
    const mainPid = holder(session.profileDir);
    assert.ok(mainPid, 'from outside, the profile says which process has it open');
    const status = fs.readFileSync(`/proc/${mainPid}/status`, 'utf8');
    assert.equal(/Seccomp:\s*(\d)/.exec(status)?.[1], '2', 'main process runs under the outer seccomp filter');
    // The same filter, tried call by call in a throwaway sandbox.
    const filterFile = path.join(os.tmpdir(), `still-seccomp-${process.pid}.bpf`);
    fs.writeFileSync(filterFile, require('../sandbox').seccompFilter());
    const filterFd = fs.openSync(filterFile, 'r');
    const probe = spawnSync('bwrap', ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--seccomp', '3', '--', '/usr/bin/python3', '-I', '-c',
      'import ctypes, os\nlibc = ctypes.CDLL(None, use_errno=True)\n'
      + 'def call(nr, *a):\n    libc.syscall(ctypes.c_long(nr), *[ctypes.c_long(x) for x in a]); return ctypes.get_errno()\n'
      + 'print(call(425, 1, 0), call(323, 0), call(321, 0, 0, 0), call(250, 0, 0), os.system("unshare -U true") == 0)'],
    { stdio: ['ignore', 'pipe', 'pipe', filterFd], encoding: 'utf8', timeout: 15000 });
    fs.closeSync(filterFd);
    fs.rmSync(filterFile, { force: true });
    assert.equal(probe.stdout.trim(), '38 1 1 1 True', `seccomp: io_uring, userfaultfd, bpf and keyctl refused, user namespaces kept (${probe.stderr})`);
    console.log('seccomp: Firefox under the outer filter; io_uring, userfaultfd, bpf and keyring calls refused');
    console.log(`broker: bash and "tailscale up" refused, ${seen.allowed ? 'tailscale status answered' : 'tailscale not installed'}`);

    await m.content();
    await m.send('WebDriver:Navigate', { url: 'https://example.com/' });
    assert.match(await m.run('return document.title;'), /Example/);
    console.log('web: https://example.com loads');

    // Still Search (its sidecar runs inside the sandbox too).
    await m.chrome();
    const search = await m.run(`return WebExtensionPolicy.getByID('still-prototype@tim.local')?.getURL('newtab.html') || '';`);
    assert.ok(search, "Still's own pages are there");
    await m.content();
    await m.send('WebDriver:Navigate', { url: `${search}?q=firefox` });
    await until(() => m.run('return document.querySelectorAll("a[href^=\\"http\\"]").length > 5;'), 'Still Search results', 30000);
    console.log('search: Still Search answers inside the sandbox');

    // The start page's own settings: the language and the search address reach
    // it although the runtime is read only (it once stayed English and always
    // used Still Search).
    await m.chrome();
    const own = await m.runAsync(`const done = arguments[arguments.length - 1];
      (async () => {
        const { StillShared } = ChromeUtils.importESModule("resource://still/StillShared.sys.mjs");
        const file = Services.dirsvc.get("GreD", Ci.nsIFile).path + "/still-chrome/extension/local-config.json";
        const started = await IOUtils.readJSON(file);
        Services.prefs.setStringPref("still.language", "de");
        Services.prefs.setStringPref("still.search.engine", "duckduckgo");
        await StillShared.refreshSearchConfig();
        const changed = await IOUtils.readJSON(file);
        const code = await IOUtils.writeUTF8(file.replace("local-config.json", "newtab.js"), "no").then(() => "written", () => "refused");
        Services.prefs.clearUserPref("still.language");
        Services.prefs.clearUserPref("still.search.engine");
        await StillShared.refreshSearchConfig();
        return { started, changed, code };
      })().then(done, (error) => done({ error: String(error) }));`);
    assert.ok(!own.error, own.error);
    assert.ok(own.started.language, 'the start page is told the language at the start');
    assert.equal(own.changed.language, 'de', 'a language chosen in Settings reaches the start page');
    assert.match(own.changed.searchUrl, /^https:\/\/duckduckgo\.com\//, 'a search engine chosen in Settings reaches the start page');
    assert.equal(own.code, 'refused', "the extension's code beside it stays read only");
    console.log('start page: language and search engine reach it, its code stays read only');

    const agentDir = session.agentDir;
    await until(() => fs.existsSync(path.join(agentDir, 'agent.json')), 'agent socket');
    const client = new StillClient({ dir: agentDir, client: 'sandbox check' });
    await client.connect();
    const tabs = await client.call('tabs.list', {});
    client.close?.();
    assert.ok(tabs, 'an agent outside talks to Still inside');
    console.log('agents: the agent socket answers from outside the sandbox');

    console.log('PASS: Still runs in its outer sandbox');
  } finally {
    if (session) await session.stop();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });

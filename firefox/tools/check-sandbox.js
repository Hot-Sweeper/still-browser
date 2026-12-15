// Still's outer sandbox (firefox/sandbox.js), headless with a fresh profile:
// pages load; the home folder is hidden apart from Still's data, Downloads
// (writable) and the personal folders (read only); Still's own files are read
// only; Firefox's sandbox and the system's Firefox policies still apply; the
// host broker runs allowed programs and refuses the rest; agents outside
// still reach Still's agent socket. Needs the network.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch } = require('./session');
const { sandboxAvailable } = require('../sandbox');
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
    assert.equal(seen.readSecret, false, 'the broker reads only its three settings files');
    if (seen.allowed) assert.match(seen.allowed.text, /^\s*\{/, 'tailscale status runs outside and answers');
    if (seen.t3) assert.equal(seen.t3.exitCode, 0, `t3 runs outside for the side chat: ${seen.t3.text}`);
    console.log(`files: home hidden, Downloads writable, ${seen.pictures ? 'Pictures read only, ' : ''}runtime read only`);
    console.log(`firefox: user namespaces ${seen.userns}, content sandbox level ${seen.level}, system policies [${seen.policies.join(', ')}]`);
    console.log(`broker: bash and "tailscale up" refused, ${seen.allowed ? 'tailscale status answered' : 'tailscale not installed'}`);

    await m.content();
    await m.send('WebDriver:Navigate', { url: 'https://example.com/' });
    assert.match(await m.run('return document.title;'), /Example/);
    console.log('web: https://example.com loads');

    // Still Search (its sidecar runs inside the sandbox too).
    await m.chrome();
    const search = await m.run(`return WebExtensionPolicy.getByID('still-prototype@tim.local')?.getURL('newtab.html') || '';`);
    if (search) {
      await m.content();
      await m.send('WebDriver:Navigate', { url: `${search}?q=firefox` });
      await until(() => m.run('return document.querySelectorAll("a[href^=\\"http\\"]").length > 5;'), 'Still Search results', 30000);
      console.log('search: Still Search answers inside the sandbox');
    }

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

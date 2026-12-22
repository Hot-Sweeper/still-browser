// Settings' Devices group with Still in its outer sandbox (firefox/sandbox.js):
// Connect installs, starts and asks the real sync service through the host
// broker; what the page says is true when the service cannot start; a pack
// list written outside shows inside and the other way round; and the service's
// socket, its keys and any other call stay out of reach. With all that on, a
// pack's modules run in their sealed pages, one that tries to leave is stopped,
// and the sync service still answers. Everything lies in a
// temp folder, `systemctl` is a stand-in that starts the service in its
// loopback test mode, and the session bus is an empty one of its own.
//   node firefox/tools/check-sandbox-devices.js [screenshots]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const runtimes = path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'still', 'runtime');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'still-box-'));
const at = (...names) => path.join(work, ...names);
for (const name of ['home', 'data/still', 'config', 'cache', 'run', 'bin']) fs.mkdirSync(at(name), { recursive: true, mode: 0o700 });
// The Firefox runtime is large and stays where the other checks keep it.
fs.mkdirSync(runtimes, { recursive: true });
fs.symlinkSync(runtimes, at('data/still/runtime'));

fs.writeFileSync(at('service.mjs'), `
const { startService } = await import(process.env.XDG_DATA_HOME + '/still/sync/service/sync/service.mjs');
const service = await startService({ test: { loopback: true, nearby: [] }, name: 'This desktop' });
process.on('SIGTERM', async () => { await service.close(); process.exit(0); });
`);
fs.writeFileSync(at('bin', 'systemctl'), `#!${process.execPath}
const fs = require('node:fs');
fs.appendFileSync(${JSON.stringify(at('systemctl.log'))}, process.argv.slice(2).join(' ') + '\\n');
if (fs.existsSync(${JSON.stringify(at('broken'))})) { console.error('Failed to connect to bus'); process.exit(1); }
if (['start', 'restart'].includes(process.argv[3])) {
  const child = require('node:child_process').spawn(process.execPath, [${JSON.stringify(at('service.mjs'))}], { detached: true, stdio: 'ignore',
    env: { ...process.env, NODE_TEST_CONTEXT: 'child', TMPDIR: ${JSON.stringify(work)} } });
  fs.writeFileSync(${JSON.stringify(at('service.pid'))}, String(child.pid));
  child.unref();
}
`, { mode: 0o755 });
fs.writeFileSync(at('bus.conf'), `<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN" "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig><type>session</type><listen>unix:path=${at('run/bus')}</listen><auth>EXTERNAL</auth>
<policy context="default"><allow send_destination="*"/><allow own="*"/></policy></busconfig>`);

// Before sandbox.js and session.js load: they read the environment once.
Object.assign(process.env, { HOME: at('home'), XDG_DATA_HOME: at('data'), XDG_CONFIG_HOME: at('config'), XDG_CACHE_HOME: at('cache'), XDG_RUNTIME_DIR: at('run'),
  DBUS_SESSION_BUS_ADDRESS: `unix:path=${at('run/bus')}`, PATH: `${at('bin')}:${process.env.PATH}`,
  STILL_HELPER_COMMAND: JSON.stringify([process.execPath, path.join(__dirname, '..', 'launcher.js')]) });
for (const name of ['STILL_NO_SYNC', 'STILL_SANDBOX', 'WAYLAND_DISPLAY', 'DISPLAY']) delete process.env[name];

async function until(check, label, timeout = 15000) {
  for (const end = Date.now() + timeout; Date.now() < end; await wait(150)) { const value = await Promise.resolve().then(check).catch(() => null); if (value) return value; }
  throw new Error(`Timed out: ${label}`);
}

async function main() {
  const { launch } = require('./session');
  const { sandboxAvailable } = require('../sandbox');
  const { StillClient } = require('../agent/client');
  const { kit, packBytes, addPack } = require('./fixture-pack');
  if (!sandboxAvailable()) throw new Error('bubblewrap or xdg-dbus-proxy is missing');
  const shots = process.argv[2];
  if (shots) fs.mkdirSync(shots, { recursive: true });
  const bus = spawn('dbus-daemon', [`--config-file=${at('bus.conf')}`, '--nofork'], { stdio: 'ignore' });
  let session;
  try {
    await until(() => fs.existsSync(at('run/bus')), 'the bus');
    const packs = at('data/still/packs');
    session = await launch({ headless: true, sandbox: true, args: ['about:blank'], prefs: { 'still.language': 'en', 'still.packs.testDir': packs, 'still.agent.dir': '' } });
    const m = session.marionette;
    await m.chrome();
    const run = (script, args = []) => m.run(`const f = document.getElementById("still-pages"), w = f.contentWindow, d = f.contentDocument; ${script}`, args);
    const shot = async (name) => { if (shots) { await wait(500); fs.writeFileSync(path.join(shots, name), Buffer.from(await m.screenshot(), 'base64')); } };
    await until(() => m.run('return document.getElementById("still-pages")?.dataset.ready === "true"'), 'the pages');
    assert.equal(await m.run('return Boolean(Services.env.get("STILL_HOST_SOCKET"))'), true, 'inside the sandbox');

    // Looking at Settings starts nothing.
    await m.run('StillChrome.showSettings()');
    await until(() => run('return !!d.querySelector(".st-devices [data-row=connect]")'), 'the Devices group');
    await wait(1000);
    assert.equal(fs.existsSync(at('systemctl.log')), false, 'no service before Continue');

    // A computer where it cannot start: the sheet says so.
    const phase = () => run('return d.querySelector(".st-review-body")?.dataset.phase');
    fs.writeFileSync(at('broken'), '');
    await run('d.querySelector(".st-devices [data-row=connect]").click()');
    await until(async () => await phase() === 'intro', 'what will run');
    await run('d.querySelector(".st-review [data-go]").click()');
    await until(async () => await phase() === 'failed', 'that it did not start');
    const { reason } = await run('return { reason: d.querySelector(".st-review-body").textContent }');
    assert.match(reason, /could not/i, reason);
    assert.equal(fs.existsSync(at('run/still/sync.sock')), false);
    await shot('sandbox-cannot-start.png');

    // And where it can: Try again starts the real service, outside.
    fs.rmSync(at('broken'));
    await run('d.querySelector(".st-review [data-again]").click()');
    await until(async () => await phase() === 'open', 'Connect open');
    assert.ok(fs.existsSync(at('config/systemd/user/still-sync.service')), 'its unit is written outside');
    assert.ok(fs.existsSync(at('run/still/sync.sock')), 'and it listens outside');
    await shot('sandbox-connect.png');

    // What is inside: Still's own folder, never the service's socket or keys.
    const seen = await m.runAsync(`const done = arguments[arguments.length - 1], [run, data] = arguments;
      (async () => {
        const names = async (dir) => (await IOUtils.getChildren(dir).catch(() => [])).map((p) => PathUtils.filename(p)).sort();
        const { StillHost } = ChromeUtils.importESModule("resource://still/StillHost.sys.mjs");
        const helper = await StillHost.devices();
        await helper.stdin.write(JSON.stringify({ id: 1, call: "uninstall", args: {} }) + "\\n");
        const said = await helper.stdout.readString();
        await helper.stdin.close();
        return { run: await names(run + "/still"), data: await names(data + "/still"), said, ends: (await helper.wait()).exitCode };
      })().then(done, (error) => done({ error: String(error) }));`, [at('run'), at('data')]);
    assert.ok(!seen.error, seen.error);
    assert.deepEqual(seen.run, ['browser'], "the service's socket is not inside");
    assert.ok(fs.existsSync(at('data/still/sync/device.json')) && !seen.data.includes('sync'), "nor are its keys");
    assert.deepEqual(JSON.parse(seen.said), { id: 1, ok: false, error: 'no-call' }, 'a call that is not on the list is refused');
    assert.equal(seen.ends, 0);

    // Agents outside still find Still, in its own folder beside the service's socket.
    const client = new StillClient({ client: 'sandbox check' });
    assert.equal(client.dir, at('run/still/browser'));
    await client.connect();
    assert.ok(await client.call('tabs.list', {}), 'an agent outside talks to Still inside');
    client.close();

    // The shared folder, both ways: a choice made inside, a change from outside.
    const own = () => JSON.parse(fs.readFileSync(path.join(packs, 'apps', 'still.json'), 'utf8'));
    await run('d.querySelector(".st-review [data-cancel]").click(); w.engine.setUserSetting("peek_links", false)');
    await until(() => own().user.settings.peek_links === false, 'a choice reaches the folder');
    const next = own();
    next.user.settings.reading_progress = false;
    fs.writeFileSync(path.join(packs, 'apps', 'still.json.new'), JSON.stringify(next));
    fs.renameSync(path.join(packs, 'apps', 'still.json.new'), path.join(packs, 'apps', 'still.json'));
    await until(() => m.run('return Services.prefs.getBoolPref("still.slots.progress") === false'), 'a change from outside shows inside');
    console.log('PASS sync from inside the sandbox');

    // A pack's modules, in the same Still: sealed inside the sandbox, with the service running.
    await m.run('StillChrome.closePages?.(); const uri = WebExtensionPolicy.getByID("still-prototype@tim.local").getURL("newtab.html"); gBrowser.selectedBrowser.fixupAndLoadURIString(uri, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() })');
    const modes = () => m.run(`const mode = (id) => (id ? document.getElementById(id) : gBrowser.selectedBrowser.parentNode.querySelector(".still-start-section"))?.dataset.mode || "none";
      return [mode("still-strip"), mode("")]`);
    const approve = (id) => run('return w.engine.approve(arguments[0], w.engine.review(arguments[0]).fingerprint)', [id]);
    const dots = 'org.still-test.dots';
    assert.equal((await addPack(m, await packBytes('dots-and-clock'))).ok, true);
    await wait(800);
    assert.ok(!(await modes()).includes('module'), 'nothing runs before the person said so');
    assert.equal(await approve(dots), true);
    await until(async () => (await modes()).join() === 'module,module', 'both modules');
    const pages = await m.run(`return [...document.querySelectorAll("browser.st-slot-frame")].map((one) => { const page = one.browsingContext.currentWindowGlobal; return [page.osPid, page.domProcess.remoteType, page.documentPrincipal.isNullPrincipal]; })`);
    assert.equal(new Set(pages.map(([pid]) => pid)).size, pages.length, 'each in a process of its own');
    assert.ok(pages.every(([, type, none]) => /^web=\^userContextId=/.test(type) && none), JSON.stringify(pages));
    const { writeZip } = await kit();
    const zip = await writeZip({ 'still-pack.json': JSON.stringify({ format: 1, id: 'org.still-test.away', name: 'Away', version: '1.0.0', author: 'Someone', modules: [{ slot: 'still.strip', contract: 1, web: 'modules/away.mjs', permissions: { network: [] } }] }),
      'modules/away.mjs': 'still.mount(() => { setTimeout(() => { location.href = "https://example.com/?" + JSON.stringify(still.state); }, 600); });' });
    await run('w.engine.setOn(arguments[0], false)', [dots]);
    assert.equal((await addPack(m, Buffer.from(zip instanceof Blob ? await zip.arrayBuffer() : zip).toString('base64'))).ok, true);
    assert.equal(await approve('org.still-test.away'), true);
    const notes = await until(() => run('return w.engine.list().find((one) => one.id === "org.still-test.away").notes.find((note) => /leave/.test(note))'), 'one that leaves is stopped');
    assert.match(notes, /tried to leave its frame/);
    await run('w.engine.setOn("org.still-test.away", false); w.engine.setOn(arguments[0], true)', [dots]);
    await until(async () => (await modes())[0] === 'module', 'the first pack again');
    await until(() => own().order?.length || own().user, 'the list outside');
    assert.ok(!JSON.stringify(own()).includes('fingerprint'), 'a yes to code is not in the list other devices get');
    const status = await m.runAsync(`const done = arguments[arguments.length - 1];
      (async () => { const { StillHost } = ChromeUtils.importESModule("resource://still/StillHost.sys.mjs"); const helper = await StillHost.devices();
        await helper.stdin.write(JSON.stringify({ id: 1, call: "status", args: {} }) + "\\n"); const said = await helper.stdout.readString(); await helper.stdin.close(); return JSON.parse(said); })().then(done, (error) => done({ error: String(error) }));`);
    assert.equal(status.ok, true, JSON.stringify(status));
    console.log('PASS modules, sync and the sandbox together');
  } finally {
    if (session) await session.stop();
    try { process.kill(Number(fs.readFileSync(at('service.pid'), 'utf8')), 'SIGTERM'); } catch {}
    bus.kill();
    await wait(500);
    fs.rmSync(work, { recursive: true, force: true });
  }
}

main().then(() => process.exit(0), (error) => { console.error(error); process.exit(1); });

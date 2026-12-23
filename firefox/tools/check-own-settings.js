// Your own look and feel settings live with the packs (contracts/settings.json)
// so they can go along to Still on your other devices: what was set before
// joins once, a pack only gives a default, your own choice wins, a value set
// anywhere in Still is your choice, one that arrives from another device shows
// at once, and nothing outside the contract gets in. Also the Devices group,
// against a made-up sync service.
//   node firefox/tools/check-own-settings.js [screenshots]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch } = require('./session');
const { packBytes, addPack, checkPacksPage } = require('./fixture-pack');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'still-own-'));
const calls = path.join(work, 'calls.jsonl');
const phase = path.join(work, 'phase');
// Stands in for `still devices`: one phone here, and every call written down.
fs.writeFileSync(path.join(work, 'devices.js'), `
const fs = require('node:fs');
let gone = false;
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, call, args } = JSON.parse(line);
  if (call === 'pack.remove') gone = true;
  fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ call, args }) + '\\n');
  let phase = null; try { phase = fs.readFileSync(${JSON.stringify(phase)}, 'utf8'); } catch {}
  const result = ['status', 'pack.remove', 'connect.start', 'connect.cancel'].includes(call) ? { installed: true, running: true, on: true, name: 'This desktop', tailnet: 'ok', address: 'https://desktop.example.ts.net:4750', home: false, held: null,
    connect: phase && { phase, code: '123 456', name: 'Still on Pixel', nearby: [] },
    missing: gone ? [] : [{ id: 'org.example.moss', name: 'Moss' }],
    devices: [{ id: 'aaaa', name: 'Still on Pixel', app: 'still', kind: 'phone', lastSeen: Date.now() - 60000, state: 'ok', online: true }] } : {};
  process.stdout.write(JSON.stringify({ id, ok: true, result }) + '\\n');
}).on('close', () => { fs.appendFileSync(${JSON.stringify(calls)}, '{"call":"closed"}\\n'); process.exit(0); });
`);

async function main() {
  const shots = process.argv[2];
  if (shots) fs.mkdirSync(shots, { recursive: true });
  process.env.STILL_HELPER_COMMAND = JSON.stringify([process.execPath, path.join(work, 'devices.js')]);
  delete process.env.STILL_NO_SYNC;
  // As someone who had two things set before the packs knew of them.
  const session = await launch({ headless: true, args: ['--width', '1200', '--height', '860'], prefs: {
    'still.language': 'en', 'still.slots.progress': false, 'still.utility.modes': 'history,settings,downloads' } });
  const m = session.marionette;
  const run = (script, args = []) => m.run(`const f=document.getElementById("still-pages"),w=f.contentWindow,d=f.contentDocument,e=w.engine;
    const pref=(n)=>Services.prefs.getPrefType(n)===Services.prefs.PREF_BOOL?Services.prefs.getBoolPref(n):Services.prefs.getStringPref(n,"");${script}`, args);
  const until = async (test, what) => { for (let i = 0; i < 60; i++) { if (await test().catch(() => false)) return; await wait(150); } throw new Error(`Timed out: ${what}`); };
  const folder = path.join(session.profileDir, 'still-packs');
  const own = () => JSON.parse(fs.readFileSync(path.join(folder, 'apps', 'still.json'), 'utf8'));
  const saved = async () => { await m.runAsync('const done=arguments[arguments.length-1]; document.getElementById("still-pages").contentWindow.flushed().then(()=>done(1))'); return own().user.settings; };
  const row = (title) => `[...d.querySelectorAll('.st-settings-row[role="switch"]')].find((r) => r.querySelector("strong").textContent === ${JSON.stringify(title)})`;
  try {
    await m.chrome();
    await until(() => m.run('return document.getElementById("still-pages")?.dataset.ready === "true"'), 'the pages');
    await wait(500);

    // What was set before is the person's own choice; what never was stays free.
    // The saved list also names what it leaves out, so a mode added later shows; Still itself gets the list alone.
    const hidden = ['agents', 'bookmarks', 'chat', 'permissions', 'browser', 'theme', 'original', 'tabdock'].map((mode) => `-${mode}`);
    assert.deepEqual(await saved(), { reading_progress: false, tool_button: ['history', 'settings', 'downloads', ...hidden] });
    assert.equal(await run('return pref("still.utility.modes")'), 'history,settings,downloads');
    assert.equal(await run('return pref("still.packs.joined")'), true);

    // A pack gives defaults for all five: only the three nobody chose change.
    assert.equal((await addPack(m, await packBytes())).ok, true);
    await wait(500);
    const now = () => run('return { progress: pref("still.slots.progress"), pages: pref("still.darkPages"), peek: pref("still.peek.enabled"), dock: pref("still.tabdock.slide"), tool: pref("still.utility.modes") }');
    assert.deepEqual(await now(), { progress: false, pages: false, peek: false, dock: false, tool: 'history,settings,downloads' });
    assert.deepEqual(Object.keys(await saved()).sort(), ['reading_progress', 'tool_button'], 'a pack is never taken for a choice');

    // Your own choice on top, from Settings, and it stays when the pack goes.
    await m.run('StillChrome.showSettings()');
    await until(() => run('return !!d.querySelector("[data-row=packs]")'), 'Settings');
    assert.equal(await run(`return ${row('Peek at links')}.getAttribute("aria-checked")`), 'false', 'Settings shows what the pack says');
    await run(`${row('Peek at links')}.click()`);
    assert.equal(await run('return pref("still.peek.enabled")'), true);
    assert.equal((await saved()).peek_links, true);
    await run('e.setOn("org.still-test.carnival", false)');
    assert.deepEqual(await now(), { progress: false, pages: true, peek: true, dock: true, tool: 'history,settings,downloads' }, 'off: only your own is left');
    await run('e.setOn("org.still-test.carnival", true)');
    assert.equal(await run('return pref("still.peek.enabled")'), true, 'your choice wins again');

    // Its options stand on the Packs page, each with its control.
    await checkPacksPage(m);
    await run('w.document.querySelector(".st-settings-close").click()');
    await until(() => run('return !!d.querySelector("[data-row=packs]")'), 'Settings again');

    // Changed elsewhere in Still (an agent asked to, the dock): your choice too.
    await run('Services.prefs.setBoolPref("still.tabdock.slide", true)');
    assert.equal((await saved()).dock_slide, true);

    // Arrives from another device: shown at once, Settings too, in its place.
    await run(`${row('Reading progress')}.scrollIntoView({ block: "center" })`);
    const at = await run('return d.querySelector("main").scrollTop');
    const file = own();
    file.user.settings = { ...file.user.settings, reading_progress: true, tool_button: ['settings', 'chat'], 'security.jit': 'off', permissions: { camera: 'allow' }, pages_follow_theme: 'no' };
    file.user.layout = { ...file.user.layout, desktop: { layout: 'base', options: { 'tabs.position': 'top', 'address.position': 'bottom' } } };
    fs.writeFileSync(path.join(folder, 'apps', 'still.json'), JSON.stringify(file));
    await until(async () => (await now()).progress === true, 'the other device\'s choice');
    assert.deepEqual(await now(), { progress: true, pages: false, peek: true, dock: true, tool: 'settings,chat' }, 'and a value that is no value is left out');
    assert.equal(await m.run('return document.documentElement.getAttribute("still-address")'), 'bottom');
    await until(() => run(`return ${row('Reading progress')}.getAttribute("aria-checked") === "true"`), 'Settings shows it');
    assert.ok(Math.abs(await run('return d.querySelector("main").scrollTop') - at) < 60, 'and stays where it was');
    assert.equal(await m.run('return Services.prefs.getPrefType("permissions.camera") + Services.prefs.getPrefType("security.jit")'), 0);
    assert.equal(await m.run('return Services.prefs.prefHasUserValue("still.security.jit") && Services.prefs.getStringPref("still.security.jit") === "off"'), false);

    // A save leaves alone what did not change, however sync or another app laid
    // it out (the file's time is the time of the change), and keeps what Still
    // does not know. A pack file that went away meanwhile comes back with it.
    const sharedFile = path.join(folder, 'state.json');
    const shared = { ...JSON.parse(fs.readFileSync(sharedFile, 'utf8')), made: { 'packs/x': 7 }, later: [1] };
    fs.writeFileSync(sharedFile, JSON.stringify(shared, null, 4));
    fs.utimesSync(sharedFile, 1.7e9, 1.7e9);
    await wait(1800);
    const before = fs.readFileSync(sharedFile, 'utf8');
    await run('e.setUserSetting("peek_links", false)');
    assert.equal((await saved()).peek_links, false);
    assert.equal(fs.readFileSync(sharedFile, 'utf8'), before, 'the shared list says the same: not written');
    assert.equal(fs.statSync(sharedFile).mtimeMs, 1.7e12);
    const packFile = path.join(folder, 'files', `${shared.installed['org.still-test.carnival'].fingerprint}.stillpack`);
    fs.rmSync(packFile);
    await run('e.setOn("org.still-test.carnival", false)');
    await saved();
    const after = JSON.parse(fs.readFileSync(sharedFile, 'utf8'));
    assert.deepEqual([after.made, after.later, after.shared.packs['org.still-test.carnival'].on], [{ 'packs/x': 7 }, [1], false], 'unknown keys go back as they came');
    assert.ok(fs.existsSync(packFile), 'and the pack\'s file is there again');
    assert.deepEqual(fs.readdirSync(folder).filter((name) => /lock|tmp/.test(name)), []);

    /* ---- Devices */
    await until(() => run('return /Pixel/.test(d.querySelector("[data-group=devices]")?.textContent || "")'), 'the devices');
    assert.deepEqual(await run('return [...d.querySelectorAll("[data-group]")].map((g) => g.dataset.group).slice(-5)'), ['theme', 'agents', 'devices', 'more', 'updates']);
    await run('d.querySelector("[data-group=devices]").scrollIntoView({ block: "center" })');
    await wait(400);
    if (shots) fs.writeFileSync(path.join(shots, 'devices.png'), Buffer.from(await m.screenshot(), 'base64'));

    // Settings drawn again under the open Connect sheet (a setting that just came over): the sheet goes on.
    fs.writeFileSync(phase, 'open');
    await run('d.querySelector(".st-devices [data-row=connect]").click()');
    await until(() => run('return !!d.querySelector(".st-review-body[data-phase=open]")'), 'the Connect sheet');
    await run('const was = d.querySelector(".st-devices"); w.redrawSettings(); w.stillWas = was');
    await until(() => run('return !w.stillWas.isConnected'), 'Settings drawn again');
    fs.writeFileSync(phase, 'code');
    await until(() => run('return d.querySelector(".st-review-body[data-phase=code] .st-connect-code")?.textContent === "123 456"'), 'the code on the open sheet');
    fs.rmSync(phase);
    await run('d.querySelector(".st-review [data-cancel]").click()');
    await until(() => run('return !d.querySelector(".st-review")'), 'the sheet closed');

    // Packs, with the same service: a pack whose file never came is named, and Remove goes there.
    await run('d.querySelector("[data-row=packs]").click()');
    await until(() => run('return /Moss/.test(d.querySelector(\'[data-missing="org.example.moss"]\')?.textContent || "")'), 'the pack whose file never came');
    if (shots) { await run('d.querySelector("[data-missing]").scrollIntoView({ block: "center" })'); await wait(400); fs.writeFileSync(path.join(shots, 'pack-never-came.png'), Buffer.from(await m.screenshot(), 'base64')); }
    await run('d.querySelector("[data-missing] button").click()');
    await until(() => run('return !d.querySelector("[data-missing]")'), 'Remove');
    assert.deepEqual(fs.readFileSync(calls, 'utf8').trim().split('\n').map(JSON.parse).filter((c) => c.call === 'pack.remove'), [{ call: 'pack.remove', args: { id: 'org.example.moss' } }]);

    await m.run('StillChrome.hideSettings()');
    await until(async () => /"closed"/.test(fs.readFileSync(calls, 'utf8')), 'the helper ends with Settings');

    // The helper itself knows only its list of calls.
    const { CALLS } = require('../devices');
    for (const line of fs.readFileSync(calls, 'utf8').trim().split('\n').map(JSON.parse)) if (line.call !== 'closed') assert.ok(CALLS.has(line.call), line.call);
    const { spawnSync } = require('node:child_process');
    const asked = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(path.join(__dirname, '..', 'devices.js'))}).main().then(() => process.exit(0))`],
      { input: '{"id":1,"call":"eval","args":{}}\nnot json\n{"id":2,"call":"__proto__"}\n', encoding: 'utf8', timeout: 20000,
        env: { ...process.env, XDG_RUNTIME_DIR: work, HOME: work, XDG_DATA_HOME: work } });
    assert.deepEqual(asked.stdout.trim().split('\n').map(JSON.parse), [{ id: 1, ok: false, error: 'no-call' }, { id: 2, ok: false, error: 'no-call' }], asked.stderr);
    console.log('PASS own settings and devices');
  } finally {
    await session.stop();
    fs.rmSync(work, { recursive: true, force: true });
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });

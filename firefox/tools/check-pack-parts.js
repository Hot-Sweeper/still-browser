// What a pack does in the window, each part in the real thing: the buttons and
// their order, icons, clicks, wheel and keys on Still's own bar, sounds; that
// your own choice wins, that broken values are left out one by one, and that
// all of it goes away with the pack.
//   node firefox/tools/check-pack-parts.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { contract } = require('./build-contract');
const { launch } = require('./session');
const { readPack, packBytes, addPack, checkPacksPage, kit } = require('./fixture-pack');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Stands in for the launcher: Still's own quiet.js, with a made-up computer
// whose Do Not Disturb is what the file `state` says.
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'still-parts-'));
const note = path.join(work, 'asked'), state = path.join(work, 'state');
fs.writeFileSync(note, '');
fs.writeFileSync(path.join(work, 'helper.js'), `
const fs = require('node:fs');
const { EventEmitter } = require('node:events');
fs.appendFileSync(${JSON.stringify(note)}, process.argv[2] + ' ');
const read = () => { try { return fs.readFileSync(${JSON.stringify(state)}, 'utf8'); } catch { return ''; } };
const ask = async (args) => { for (;;) { const now = read(); if (now) return args.join(' ').includes('ListNames') ? "['org.freedesktop.Notifications']" : now === '1' ? '(<true>,)' : '(<false>,)'; await new Promise((r) => setTimeout(r, 50)); } };
const listen = () => { const child = new EventEmitter(); child.stdout = new EventEmitter(); let was = read();
  setInterval(() => { const now = read(); if (now !== was) { was = now; child.stdout.emit('data', ''); } }, 50); child.kill = () => {}; return child; };
require(${JSON.stringify(path.join(__dirname, '../quiet.js'))}).main({ options: { ask, listen } }).then(() => { fs.appendFileSync(${JSON.stringify(note)}, 'closed '); process.exit(0); });
`);
process.env.STILL_HELPER_COMMAND = JSON.stringify([process.execPath, path.join(work, 'helper.js')]);
// Settings asks the same helper about your devices (check-own-settings.js);
// here only what sounds ask for counts.
process.env.STILL_NO_SYNC = '1';
const asked = () => fs.readFileSync(note, 'utf8');
const says = async (now) => { fs.writeFileSync(state, now); await wait(700); };

(async () => {
  let loads = 0;
  const server = http.createServer((request, response) => {
    if (request.url !== '/favicon.ico') loads++;
    response.setHeader('content-type', 'text/html');
    response.end('<!doctype html><title>Page</title><input id="field"><p>Text</p>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/`;
  const session = await launch({ headless: true, extension: true, args: ['--width', '1280', '--height', '800'], prefs: { 'still.language': 'en', 'still.agent.enabled': false } });
  const m = session.marionette;
  const run = (script, args = []) => m.run(`const f=document.getElementById("still-pages"),w=f.contentWindow,e=w.engine,root=document.documentElement,chrome=document.getElementById("still-chrome"),slots=()=>[...chrome.querySelectorAll(".slot:not(.empty)")];${script}`, args);
  const open = async (count) => {
    await run(`while (gBrowser.tabs.length > 1) gBrowser.removeTab(gBrowser.tabs[1]);`);
    await wait(300);
    for (let i = 1; i < count; i++) { await run('StillChrome.openNewSlot({ url: arguments[0] })', [`${url}${i}`]); await wait(500); }
    await wait(900);
  };
  const tabs = () => run('return gBrowser.tabs.length');
  const at = () => run('return [...gBrowser.tabs].indexOf(gBrowser.selectedTab)');
  const mouse = (script) => run(`const slot = slots().at(-1), r = slot.getBoundingClientRect(), x = r.left + r.width / 3, y = r.top + r.height / 2; ${script}`);
  const key = (name, target = 'slots().at(-1)', extra = '') => run(`const t = ${target}; t.focus(); t.dispatchEvent(new KeyboardEvent("keydown", { key: "${name}", bubbles: true, cancelable: true${extra} }))`);
  const panel = () => run('const p = document.querySelector("#still-layer .utility-panel"); return p && !p.hidden ? p.dataset.mode : ""');
  const settings = () => run('return !document.getElementById("still-settings").hidden');
  try {
    await m.chrome();
    for (let i = 0; i < 60 && !await m.run('return document.getElementById("still-pages")?.dataset.ready === "true"'); i++) await wait(250);
    await run('gBrowser.selectedBrowser.fixupAndLoadURIString(arguments[0],{triggeringPrincipal:Services.scriptSecurityManager.getSystemPrincipal()})', [url]);
    await wait(1200);
    // Listens in on what the window plays, instead of a loudspeaker.
    await run(`window.stillHeard = []; window.AudioContext = class { constructor() { this.destination = {}; }
      createBuffer(channels, length, rate) { return { channels, length, rate, copyToChannel() {} }; }
      createBufferSource() { return { set buffer(b) { window.stillHeard.push(b.length); }, connect: (n) => n, start() {}, stop() {} }; }
      createGain() { return { gain: {}, connect: (n) => n }; } };`);

    // Without a pack: nothing of it answers.
    await open(3);
    const before = await at();
    await mouse('slot.dispatchEvent(new WheelEvent("wheel", { deltaY: 100, bubbles: true, cancelable: true }))');
    await key('s');
    await wait(500);
    assert.deepEqual([await at(), await settings()], [before, false], 'no pack: a key and the wheel do what they did');
    const plain = await run('return [...document.querySelectorAll("#still-chrome .top-control:not([hidden])")].map((n) => n.className)');

    assert.equal((await addPack(m, await packBytes())).ok, true);
    await wait(1500);

    // Buttons, in the pack's order, each doing its thing.
    const buttons = await run('return [...document.querySelectorAll("#still-chrome .top-control")].filter((n) => !n.hidden).map((n) => n.dataset.button || [...n.classList].find((c) => /^(utility-button|minimize|maximize|close)/.test(c)))');
    assert.deepEqual(buttons, ['settings', 'close-control', 'chat', 'bookmarks', 'history', 'downloads', 'utility-button', 'maximize-control', 'minimize-control']);
    assert.deepEqual(await run('return [...document.querySelectorAll("#still-address .nav-control")].map((n) => n.dataset.button)'), ['reload', 'back', 'forward']);
    for (const name of ['bookmarks', 'history', 'downloads']) {
      await run(`document.querySelector('#still-chrome [data-button="${name}"]').click()`);
      await wait(500);
      assert.equal(await panel(), name, `the ${name} button opens it`);
      await run(`document.querySelector('#still-chrome [data-button="${name}"]').click()`);
      await wait(400);
    }
    // Icons: each one shown is the pack's shape, drawn from pixels.
    const masks = await run(`return [...document.querySelectorAll("#still-chrome .top-control svg, #still-address .address-nav svg")].filter((n) => getComputedStyle(n).display !== "none").map((n) => [n.dataset.icon || n.getAttribute("class") || n.parentNode.className, getComputedStyle(n).maskImage.slice(0, 26)])`);
    const offered = contract().iconNames;
    const bare = masks.filter(([name, mask]) => (offered.includes(name) || !name) && mask !== 'url("data:image/png;base64');
    assert.ok(masks.length > 8);
    assert.deepEqual(bare, [], "every button wears the pack's icon");

    // Clicks, wheel and keys.
    await open(3);
    const from = await at();
    await mouse('slot.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, bubbles: true, cancelable: true }))');
    await wait(600);
    assert.notEqual(await at(), from, 'the wheel goes through the slots');
    let seen = loads;
    await key('r');
    await wait(900);
    assert.ok(loads > seen, 'R loads the page again');
    await mouse('slot.dispatchEvent(new MouseEvent("auxclick", { button: 1, clientX: x, clientY: y, bubbles: true, cancelable: true }))');
    await wait(900);
    assert.equal(await tabs(), 2, 'a middle click closes the slot');
    await key('h');
    await wait(500);
    assert.equal(await panel(), 'history', 'H opens the history');
    await run('StillChrome.hideUtilityPanel?.(); window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))');
    await key('s');
    await wait(900);
    assert.equal(await settings(), true, 'S opens Settings');
    await run('StillChrome.hideSettings()');
    await wait(400);

    // Never while something is typed, never with Ctrl, never on a site.
    await run('StillChrome.beginEdit(gBrowser.selectedTab)');
    await wait(400);
    await key('delete', 'document.activeElement');
    await key('Delete', 'document.activeElement');
    await wait(400);
    assert.equal(await tabs(), 2, 'Delete in the address edits text');
    await run('document.activeElement.blur()');
    await wait(500);
    await key('Delete', 'slots().at(-1)', ', ctrlKey: true');
    await m.content();
    await m.run('document.getElementById("field").focus(); document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true })); document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "s", bubbles: true }))');
    await m.chrome();
    await wait(400);
    assert.deepEqual([await tabs(), await settings()], [2, false]);

    // Your own choice on a key, over the pack's; back when it is taken away.
    await run('e.setUserGesture("key.s", "none")');
    await key('s');
    await wait(500);
    assert.equal(await settings(), false, 'your own choice wins');
    await run('e.setUserGesture("key.s", null)');

    // Sounds: only once the person turns that part on, one at a time, and
    // never from a part no pack may touch.
    const heard = async (script) => { await run('window.stillHeard.length = 0'); await run(script); await wait(1100); return run('return window.stillHeard.length'); };
    assert.equal(await heard('StillChrome.showToast("Saved")'), 0, 'quiet until its Sounds are on');
    assert.equal(asked(), '', 'the computer is asked nothing while they are off');
    await run('e.setPart("org.still-test.carnival", "sounds", true)');
    await wait(400);
    assert.equal(await heard('StillChrome.showToast("Saved")'), 0, 'silent until the computer has said');
    await says('1');
    assert.equal(await heard('StillChrome.showToast("Saved")'), 0, 'silent in Do Not Disturb');
    await says('0');
    assert.equal(await heard('StillChrome.showToast("Saved")'), 1, 'a toast');
    assert.equal(await heard('StillChrome.showSettings()'), 0);
    await checkPacksPage(m);
    await run('w.document.querySelector(".st-settings-close").click()');
    await wait(900);
    const flip = (title) => heard(`[...f.contentDocument.querySelectorAll('[role="switch"]')].find((r) => r.querySelector("strong")?.textContent === "${title}").click()`);
    assert.equal(await flip('Peek at links'), 1, 'a switch in Settings');
    assert.equal(await flip('Agents'), 0, 'not the one that lets agents in');
    await run('f.contentDocument.querySelector(".st-review-foot button").click(); StillChrome.hideSettings(); e.setUserSetting("peek_links", undefined)');
    await wait(500);
    await run('e.setPart("org.still-test.carnival", "sounds", false)');
    assert.equal(await heard('StillChrome.showToast("Saved")'), 0, 'its sounds off: quiet');
    assert.equal(asked(), 'quiet closed ', 'and the question has ended');

    // A pack with broken parts: those are left out, named, and the rest works.
    const { manifest, files } = readPack();
    const { writeZip } = await kit();
    manifest.id = 'org.still-test.broken';
    manifest.name = 'Broken';
    manifest.settings = [{ values: { peek_links: 'maybe', dock_slide: false } }];
    manifest.layouts[0].options['tabs.position'] = 'ceiling';
    manifest.gestures[0].values['key.b'] = 'formatDisk';
    delete manifest.sounds;
    const oled = files['images/oled.webp'].slice(0, 900);
    const zip = await writeZip({ ...files, 'images/oled.webp': oled, 'still-pack.json': JSON.stringify(manifest) });
    await run('e.setOn("org.still-test.carnival", false)');
    const added = await addPack(m, Buffer.from(zip instanceof Blob ? await zip.arrayBuffer() : zip).toString('base64'));
    assert.equal(added.ok, true, added.reason);
    assert.ok(['settings', 'layouts', 'gestures'].every((part) => added.left.some((where) => where.startsWith(part))), `left out: ${added.left}`);
    await wait(1800);
    assert.deepEqual(await run('return [root.getAttribute("still-tabs"), root.getAttribute("still-address"), e.setting("peek_links"), e.setting("dock_slide"), e.gesture("key.b"), e.gesture("key.h")]'), ['top', 'bottom', true, false, null, 'history']);
    assert.equal(await run('return ChromeUtils.importESModule("resource://still/StillPacks.sys.mjs").startLook().picture'), '', 'a damaged picture is not shown');

    // All off: the bar as it was.
    await run('e.setOn("org.still-test.broken", false)');
    await wait(900);
    assert.deepEqual(await run('return [...document.querySelectorAll("#still-chrome .top-control:not([hidden])")].map((n) => n.className)'), plain);
    assert.equal(await run('return getComputedStyle(document.querySelector("#still-chrome .close-control svg")).maskImage'), 'none');
    console.log('PASS pack parts');
  } finally {
    await session.stop();
    server.close();
    fs.rmSync(work, { recursive: true, force: true });
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });

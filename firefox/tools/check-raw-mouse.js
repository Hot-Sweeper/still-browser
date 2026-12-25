// Raw mouse for games (README): movements with known accelerated and raw
// values go through Still, in its outer sandbox on a KWin of its own, and the
// page's movementX/Y must add up to the raw ones: crawling, slow diagonals and
// flicks, at screen scales 1, 1.3 and 1.5. A page that does not ask must get
// exactly what Firefox gives without the library, which runs last.
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const readline = require('node:readline');
const { desktop } = require('./desktop');

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, label, timeout = 20000) {
  const end = Date.now() + timeout;
  for (;;) {
    let value;
    try { value = await check(); } catch {}
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out: ${label}`);
    await wait(100);
  }
}

// [accelerated x, y, raw x, y] in 1/256 pixels, as the compositor sends them.
const repeat = (count, make) => Array.from({ length: count }, (_, i) => make(i).map(Math.round));
const PATTERNS = {
  // A tenth of a count and less with every event.
  crawl: repeat(3000, () => [10, -5, 26, -13]),
  // One count at a time, mostly sideways: what Firefox bends or loses.
  'slow diagonal': repeat(1500, (i) => [0.4 * 256, i % 3 ? 0 : 0.4 * 256, 256, i % 3 ? 0 : 256]),
  'slow diagonal back': repeat(1500, (i) => [i % 2 ? 0 : -0.7 * 256, -0.7 * 256, i % 2 ? 0 : -256, -256]),
  // Up to 400 counts per event, accelerated almost three times.
  flick: repeat(240, (i) => { const v = Math.round(400 * Math.sin(Math.PI * (i % 60) / 60)) * (i % 120 < 60 ? 1 : -1.5); return [v * 2.8 * 256, -v * 0.9 * 256, v * 256, -v * 0.3 * 256]; }),
  'every size': repeat(1200, (i) => [i * 128, -i * 300, (i % 2 ? 1 : -1) * i * 256, i * 256])
};
const total = (events, at) => events.reduce((sum, event) => sum + event[at], 0) / 256;
// Firefox 160's own arithmetic (nsWindowWayland.cpp, relative_pointer_handle_relative_motion).
const firefoxTotal = (events, at, scale) => events.reduce((sum, event) => sum + Math.trunc(event[at] / 256 * scale), 0);

const PAGE = `<!doctype html><title>Mouse</title><style>html,body{margin:0;height:100%}</style><body><script>
  const log = { x: 0, y: 0, cx: 0, cy: 0, events: 0, errors: 0, changes: 0, answer: null, first: null };
  let want = null;
  const ask = (raw) => (raw === null ? document.body.requestPointerLock() : document.body.requestPointerLock({ unadjustedMovement: raw }))
    .then(() => { log.answer = 'yes'; }, (error) => { log.answer = error.name; });
  const reset = () => Object.assign(log, { x: 0, y: 0, cx: 0, cy: 0, events: 0, errors: 0, changes: 0, answer: null });
  addEventListener('mousemove', (e) => { log.x += e.movementX; log.y += e.movementY; log.events++; });
  addEventListener('pointermove', (e) => { for (const c of e.getCoalescedEvents()) { log.cx += c.movementX; log.cy += c.movementY; } });
  addEventListener('click', () => { if (want) ask(want.raw); });
  document.addEventListener('pointerlockerror', () => log.errors++);
  document.addEventListener('pointerlockchange', () => log.changes++);
</script>`;

async function one(scale, withLibrary) {
  const desk = await desktop({ scale });
  Object.assign(process.env, desk.env);
  for (const name of ['DISPLAY', 'XAUTHORITY']) delete process.env[name];
  if (!withLibrary) process.env.STILL_RAW_MOUSE = '0';
  const socket = path.join(desk.env.XDG_RUNTIME_DIR, desk.env.WAYLAND_DISPLAY);
  fs.renameSync(socket, `${socket}-kwin`);
  const mouse = spawn('python3', [path.join(__dirname, 'wayland-mouse.py'), `${socket}-kwin`, socket], { stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = readline.createInterface({ input: mouse.stdout })[Symbol.asyncIterator]();
  const answer = async () => { const { value, done } = await lines.next(); if (done) throw new Error('wayland-mouse.py ended'); return JSON.parse(value); };
  const tell = (command) => { mouse.stdin.write(`${JSON.stringify(command)}\n`); return answer(); };
  const server = http.createServer((request, response) => {
    response.setHeader('content-type', 'text/html');
    response.end(request.url === '/outer'
      ? `<!doctype html><title>Outer</title><style>html,body{margin:0;height:100%}iframe{border:0;width:100%;height:100%;display:block}</style><iframe src="http://localhost:${server.address().port}/"></iframe>` : PAGE);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/`;
  let session;
  try {
    await answer();
    // Only now: sandbox.js takes the runtime folder from the environment when it is read.
    const { launch } = require('./session');
    session = await launch({ sandbox: true, prefs: { 'network.lna.blocking': false } });
    const m = session.marionette;
    const chrome = async (script) => { await m.chrome(); try { return await m.run(script); } finally { await m.content(); } };
    const page = (script) => m.run(`const page = window; ${script}`);
    const open = async (address) => { await m.send('WebDriver:Navigate', { url: address }); };

    // Told as a float; Wayland and Firefox count scales in 120ths.
    const told = () => chrome('return window.docShell.QueryInterface(Ci.nsIBaseWindow).devicePixelsPerDesktopPixel;');
    const factor = Math.round(await told() * 120) / 120;
    assert.ok(Math.abs(factor - scale) < 0.001, `the window's scale is ${factor}, not ${scale}`);
    await chrome('window.fullScreen = true; window.focus();');
    await wait(1500);
    const centre = [1600 / scale / 2, 1000 / scale / 2];
    const click = async () => { await tell({ move: [centre[0] + 5, centre[1]] }); await tell({ move: centre }); await tell({ click: true }); };
    const lock = async (raw) => {
      owed = { x: 0, y: 0 };
      await page(`page.want = null; page.eval('reset(); want = { raw: ${raw} }');`);
      await click();
      return until(() => page('return page.eval("log.answer");'), 'an answer to requestPointerLock');
    };
    const read = () => page('return JSON.parse(page.eval("JSON.stringify(log)"));');
    const release = async () => {
      await page('page.eval("want = null; document.exitPointerLock()");');
      await until(() => page('return !page.document.pointerLockElement;'), 'the pointer to be free');
      await wait(200);
    };
    const feed = async (events) => {
      await page(`page.eval('Object.assign(log, { x: 0, y: 0, cx: 0, cy: 0, events: 0 })');`);
      assert.equal(await tell({ feed: events, every: 0.001 }), true, 'Still holds no lock');
      let last = -1;
      await until(async () => { const { events: now } = await read(); const same = now === last; last = now; if (!same) await wait(200); return same; }, 'the movement to arrive');
      return read();
    };
    // What the page was given since raw movement began, against the raw total: a
    // part of a count waits for the next event, also from one pattern to the next.
    let owed = { x: 0, y: 0 };
    const near = (name, got, want) => {
      for (const [axis, at] of [['x', 2], ['y', 3]]) {
        owed[axis] += total(want, at) - got[axis];
        assert.ok(Math.abs(owed[axis]) < 1, `${name} at ${scale}: ${axis} is ${got[axis]}, raw ${total(want, at)}, ${owed[axis]} counts missing`);
        assert.equal(got[`c${axis}`], got[axis], `${name} at ${scale}: the merged events add up differently`);
      }
    };
    const same = (name, got, want) => {
      assert.deepEqual([got.x, got.y], [firefoxTotal(want, 0, factor), firefoxTotal(want, 1, factor)].map((n) => n + 0), `${name} at ${scale}: not Firefox's own movement`);
    };

    await open(url);
    // No click yet: Firefox's own rule still holds.
    if (withLibrary) {
      await page('page.eval("ask(true)");');
      assert.equal(await until(() => page('return page.eval("log.answer");'), 'a refusal'), 'NotAllowedError', 'a lock without a click');
    }

    for (const raw of [null, false]) {
      assert.equal(await lock(raw), 'yes');
      for (const [name, events] of Object.entries(PATTERNS)) same(name, await feed(events), events);
      await release();
    }
    const answered = await lock(true);
    if (!withLibrary) {
      assert.equal(answered, 'NotSupportedError', 'without the library Firefox must refuse raw movement');
      assert.equal(await chrome('return Services.env.get("STILL_RAW_MOUSE").startsWith("/");'), false);
      console.log(`scale ${scale}, without the library: Firefox's own movement, raw is refused`);
      return;
    }
    assert.equal(answered, 'yes');
    const log = await read();
    assert.equal(log.errors, 0, 'the page saw a pointerlockerror');
    assert.equal(log.changes, 1, 'the page saw another number of pointerlockchange');
    const table = [];
    for (const [name, events] of Object.entries(PATTERNS)) {
      const got = await feed(events);
      near(name, got, events);
      table.push({ scale, movement: name, 'raw x': total(events, 2), 'page x': got.x, 'raw y': total(events, 3), 'page y': got.y, 'before x': firefoxTotal(events, 0, factor), 'before y': firefoxTotal(events, 1, factor) });
    }
    console.table(table);

    // The same lock goes back to the desktop's movement, and to raw again.
    const again = async (raw) => { owed = { x: 0, y: 0 }; await page(`page.eval('log.answer = null; ask(${raw})');`); return until(() => page('return page.eval("log.answer");'), 'an answer'); };
    assert.equal(await again(false), 'yes');
    await wait(100);
    same('after switching back', await feed(PATTERNS.flick), PATTERNS.flick);
    assert.equal(await again(true), 'yes');
    near('after switching to raw', await feed(PATTERNS['slow diagonal']), PATTERNS['slow diagonal']);
    await release();

    // A lock that did not ask, after one that did.
    assert.equal(await lock(null), 'yes');
    same('the next lock', await feed(PATTERNS['slow diagonal']), PATTERNS['slow diagonal']);
    await release();

    // A game in a frame of another site.
    await open(`${url}outer`);
    await wait(500);
    const frame = (await m.send('WebDriver:FindElement', { using: 'css selector', value: 'iframe' })).value;
    await m.send('WebDriver:SwitchToFrame', { element: Object.values(frame)[0] });
    assert.equal(await lock(true), 'yes');
    near('in a frame', await feed(PATTERNS['slow diagonal back']), PATTERNS['slow diagonal back']);
    await release();

    // Only the browser's own process has the library.
    const pids = spawnSync('pgrep', ['-f', session.profileDir], { encoding: 'utf8' }).stdout.trim().split('\n');
    const all = new Set(pids);
    for (const line of spawnSync('ps', ['-eo', 'pid=,ppid='], { encoding: 'utf8' }).stdout.trim().split('\n').map((l) => l.trim().split(/\s+/))) if (all.has(line[1])) all.add(line[0]);
    const having = [...all].filter((pid) => { try { return fs.readFileSync(`/proc/${pid}/maps`, 'utf8').includes('/still-raw-mouse.so'); } catch { return false; } });
    assert.equal(having.length, 1, `${having.length} processes have the library`);
    assert.equal(await chrome('return Services.env.get("LD_PRELOAD");'), '', 'the library is still in the environment');
    console.log(`scale ${scale}: ok (${all.size} processes, the library in one)`);
  } finally {
    await session?.stop();
    server.close();
    mouse.kill();
    await desk.stop();
  }
}

if (process.argv[2]) {
  one(Number(process.argv[2]), process.argv[3] !== 'off').then(() => process.exit(process.exitCode || 0), (error) => { console.error(error); process.exit(1); });
} else {
  for (const run of [['1'], ['1.3'], ['1.5'], ['1.5', 'off']]) {
    const { status } = spawnSync(process.execPath, [__filename, ...run], { stdio: 'inherit', timeout: 300000 });
    if (status !== 0) { console.error(`Raw mouse check failed at scale ${run.join(' ')}`); process.exit(1); }
  }
  console.log('Raw mouse for games: ok');
}

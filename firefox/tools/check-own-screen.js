// No check may open a window on the desktop you work on, and none may end well without having come
// to its end. A trap plays that desktop: it waits at the address a check is handed, under the name
// a program tries by itself, and as an X11 screen. Nobody may knock.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

if (process.platform !== 'linux') { console.log('SKIP: only Linux has a desktop of its own for the checks'); process.exit(0); }

const run = fs.mkdtempSync('/tmp/still-trap-');
fs.chmodSync(run, 0o700);
const knocks = [];
const traps = [];
const listen = (name, at) => new Promise((resolve, reject) => {
  const server = net.createServer((socket) => { knocks.push(name); socket.destroy(); });
  server.once('error', reject);
  server.listen(at, () => resolve(server));
  traps.push(server);
});

const tool = (name) => JSON.stringify(path.join(__dirname, name));
/** Runs a small check in a process of its own that was handed the trap as its desktop. */
const check = (body, display) => new Promise((resolve) => {
  const env = { ...process.env, WAYLAND_DISPLAY: 'trap', DISPLAY: display, XDG_RUNTIME_DIR: run };
  const child = spawn(process.execPath, ['-e', body], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let said = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => { said += data; });
  const timer = setTimeout(() => child.kill('SIGKILL'), 120000);
  child.on('exit', (code) => { clearTimeout(timer); resolve({ code, said }); });
});

async function main() {
  await listen('the address it was handed', path.join(run, 'trap'));
  await listen('the usual name', path.join(run, 'wayland-0'));
  // X11 takes TCP too, so the trap needs no place among the real screens in /tmp/.X11-unix.
  const x11 = await listen('X11', { host: '127.0.0.1', port: 0 });
  const display = `127.0.0.1:${x11.address().port - 6000}`;

  // The trap works: a program that goes to its desktop is seen.
  await new Promise((resolve) => net.connect(path.join(run, 'trap')).on('close', resolve).on('error', resolve));
  assert.deepEqual(knocks.splice(0), ['the address it was handed'], 'the trap notices a visitor');

  for (const [name, options] of [['with a window', '{}'], ['without a window', '{ headless: true }']]) {
    const seen = await check(`const { launch } = require(${tool('session.js')});
      (async () => {
        const session = await launch(${options});
        await session.marionette.chrome();
        const width = await session.marionette.run('return document.documentElement.getBoundingClientRect().width;');
        await session.stop();
        console.log('WIDTH ' + width);
      })().catch((error) => { console.error(error); process.exitCode = 1; });`, display);
    assert.deepEqual(knocks, [], `a browser ${name} stays off the desktop`);
    assert.equal(seen.code, 0, seen.said);
    assert.match(seen.said, /WIDTH [1-9]/, 'the browser really had a window');
  }
  console.log('PASS: a check with and one without a window both stay off the desktop they were handed');

  const bare = await check(`require(${tool('marionette.js')}); console.log(JSON.stringify(['DISPLAY', 'WAYLAND_DISPLAY', 'WAYLAND_SOCKET', 'XAUTHORITY'].filter((name) => name in process.env)));`, display);
  assert.equal(bare.said.trim(), '[]', 'what a check starts by itself does not learn the address either');
  console.log('PASS: the address is gone for everything else a check starts');

  const early = await check(`const { launch } = require(${tool('session.js')});
    launch({ headless: true }).then(async (session) => { session.child.unref(); session.marionette.close(); session.child.kill('SIGKILL'); await new Promise(() => {}); });`, display);
  assert.equal(early.code, 1, `a check that waits for something that never comes must fail: ${early.said}`);
  assert.match(early.said, /ended before it was done/);
  console.log('PASS: a check that stops halfway without a word ends with 1');

  const list = await check(`process.argv[2] = 'nosuchstep'; process.argv[1] = ${tool('check-ui.js')}; require(${tool('check-ui.js')});`, display);
  assert.equal(list.code, 1, 'a step that does not exist is no success');
  console.log('PASS: check-ui says so when it is asked for a step it does not have');
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => {
  for (const server of traps) server.close();
  fs.rmSync(run, { recursive: true, force: true });
});

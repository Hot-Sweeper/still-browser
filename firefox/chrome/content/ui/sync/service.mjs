#!/usr/bin/env node
// still-sync: the one sync service of a computer (plans/HOME-SYNC.md, Adopting it).
//
// The packs folder is the computer's (~/.local/share/still/packs, every Still
// app on it shares it), so sync is the computer's too: one small service
// holds the device's keys and connected devices (~/.local/share/still/sync/,
// 0600), runs the peer (./peer.mjs) on 127.0.0.1 behind `tailscale serve`, and
// keeps the shared folder in step with the person's other devices
// (./folder.mjs). Apps never open a port for it: they ask it over a unix
// socket only this user can open, $XDG_RUNTIME_DIR/still/sync.sock (0600).
//
// It is a systemd user unit, installed by the first Still app where the person
// presses Connect (`node service.mjs install`), and absent until then.
//
//   node service.mjs run          the service (what the unit starts)
//   node service.mjs install      copy itself beside the keys, write the unit, start it
//   node service.mjs uninstall    stop it and remove the unit (keys and devices stay)
//   node service.mjs status       what the service says, as JSON
//
// The socket speaks one JSON object per line: { id, call, args } in,
// { id, ok, result } or { id, ok: false, error } out. Calls: status,
// connect.start, connect.ask { url }, connect.confirm, connect.cancel,
// disconnect { id }, held.answer { remove }, home.set { on }, sync.now.
// Every answer is quick; Connect's slow steps go on in the background and
// show in status.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openPeer, gates, peerUrl, PAIR_MS } from './peer.mjs';
import { createFolderBridge } from './folder.mjs';

export const PORT = 4750;
export const UNIT = 'still-sync.service';
const SYNC_EVERY_MS = 5 * 60 * 1000;
const SETTLE_MS = 3000;
const DONE_MS = 15 * 1000;
const MAX_LINE = 64 * 1024;
const here = path.dirname(fileURLToPath(import.meta.url));

/* ------------------------------------------------------------------ places */

/** Where everything lives, from the environment (XDG, then the usual defaults). */
export function places(env = process.env) {
  const home = env.HOME || os.homedir();
  const data = env.XDG_DATA_HOME || path.join(home, '.local', 'share');
  const runtime = env.XDG_RUNTIME_DIR || (process.getuid ? `/run/user/${process.getuid()}` : path.join(os.tmpdir(), 'still'));
  const config = env.XDG_CONFIG_HOME || path.join(home, '.config');
  return {
    data,
    sync: path.join(data, 'still', 'sync'),
    packs: path.join(data, 'still', 'packs'),
    service: path.join(data, 'still', 'sync', 'service'),
    socket: path.join(runtime, 'still', 'sync.sock'),
    unit: path.join(config, 'systemd', 'user', UNIT),
  };
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const inside = (dir, root) => { const r = path.relative(fs.realpathSync(root), dir); return !!r && !r.startsWith('..') && !path.isAbsolute(r); };

/** A command's output; rejects with { code: 'missing' } when it is not on this computer. */
export function runCommand(cmd, args, { timeout = 8000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout, encoding: 'utf8' }, (e, stdout, stderr) => {
      if (e) { e.code = e.code === 'ENOENT' ? 'missing' : e.code; e.stderr = String(stderr || ''); reject(e); } else resolve(stdout);
    });
  });
}

/* ------------------------------------------------------------------ tailscale */

/** This computer on the tailnet: { ok, dns, login, peers } or { ok: false, reason }. */
export async function tailnet(run = runCommand) {
  let st;
  try { st = JSON.parse(await run('tailscale', ['status', '--json'])); } catch (e) { return { ok: false, reason: e.code === 'missing' ? 'tailscale-missing' : 'tailscale-off' }; }
  if (st?.BackendState !== 'Running' || !isObj(st.Self)) return { ok: false, reason: 'tailscale-off' };
  const dns = String(st.Self.DNSName || '').replace(/\.$/, '').toLowerCase();
  const login = st.User?.[st.Self.UserID]?.LoginName;
  if (!/\.ts\.net$/.test(dns) || typeof login !== 'string') return { ok: false, reason: 'tailscale-off' };
  const peers = Object.values(isObj(st.Peer) ? st.Peer : {}).filter((p) => isObj(p) && p.UserID === st.Self.UserID && p.Online)
    .map((p) => ({ name: String(p.HostName || p.DNSName || '').slice(0, 80), dns: String(p.DNSName || '').replace(/\.$/, '').toLowerCase(), kind: /android|ios/i.test(String(p.OS)) ? 'phone' : 'computer' }))
    .filter((p) => /\.ts\.net$/.test(p.dns));
  return { ok: true, dns, login, peers };
}

/** Puts the listener on the tailnet (HTTPS, the machine's ts.net certificate). Never Funnel. */
async function serve(run, port) {
  try { await run('tailscale', ['serve', '--bg', `--https=${port}`, `http://127.0.0.1:${port}`]); return null; } catch (e) {
    return /operator|access denied|permission/i.test(e.stderr || e.message) ? 'tailscale-operator' : 'tailscale-serve';
  }
}

/* ------------------------------------------------------------------ the service */

/**
 * startService({ places, name, kind, port, run, log, test })
 *
 * test: { loopback: true, nearby: [{ name, url }] } lets two services on one
 * computer find and reach each other on 127.0.0.1 without Tailscale. It is
 * refused unless this process runs under node's test runner and every folder
 * is a temp folder, so no installed service can ever drop the Tailscale gate.
 */
export async function startService({ places: P = places(), name = os.hostname(), kind = 'computer', port = PORT, run = runCommand, log = (...a) => console.error('still-sync:', ...a), now = Date.now, test = null } = {}) {
  if (test) {
    const tmp = os.tmpdir();
    if (!process.env.NODE_TEST_CONTEXT || ![P.sync, P.packs, path.dirname(P.socket)].every((d) => { fs.mkdirSync(d, { recursive: true }); return inside(fs.realpathSync(d), tmp); })) {
      throw new Error('test mode is for node --test in temp folders only');
    }
  }
  await fsp.mkdir(P.sync, { recursive: true, mode: 0o700 });
  await fsp.chmod(P.sync, 0o700);
  await fsp.mkdir(P.packs, { recursive: true });
  await takeServiceLock(path.join(P.sync, 'service.lock'));

  const settingsFile = path.join(P.sync, 'settings.json');
  let settings = {};
  try { settings = JSON.parse(await fsp.readFile(settingsFile, 'utf8')) || {}; } catch {}
  const saveSettings = () => fsp.writeFile(settingsFile, `${JSON.stringify(settings)}\n`, { mode: 0o600 });

  // The tailnet: who may knock (the owner's own login), the names it uses, the address others keep.
  let net0 = test?.loopback ? { ok: true, test: true } : await tailnet(run);
  let listening = port;
  const hosts = [];
  let owner = null, advertise = null;
  const takeNet = (t) => {
    net0 = t;
    if (!t.ok || t.test) return;
    owner = t.login;
    hosts.splice(0, hosts.length, `${t.dns}:${listening}`, t.dns);
    advertise = `https://${t.dns}:${listening}`;
  };
  const allow = test?.loopback ? gates.loopback : (req) => gates.tailscaleServe(owner)(req);

  const bridge = createFolderBridge({ packs: P.packs, view: path.join(P.sync, 'view'), log });
  const peer = await openPeer({ dir: P.sync, packs: path.join(P.sync, 'view'), name, kind, allow, hosts, now, advertise: () => advertise, folder: bridge });
  // 4750, or the next free port; tests take any.
  for (let p = port; ; p++) {
    try { await peer.listen({ host: '127.0.0.1', port: test?.loopback ? 0 : p }); break; } catch (e) {
      if (e.code !== 'EADDRINUSE' || p > port + 10) throw e;
    }
  }
  listening = Number(new URL(peer.url).port);
  if (test?.loopback) advertise = peer.url;
  else takeNet(net0);
  let served = test?.loopback ? true : null; // null: not tried yet; true; or a reason
  const putOnTailnet = async () => {
    if (served === true) return null;
    if (!net0.ok) { takeNet(await tailnet(run)); if (!net0.ok) return net0.reason; }
    const r = await serve(run, listening);
    served = r || true;
    return r;
  };
  if (!test?.loopback && peer.peers().length) putOnTailnet().catch(() => {});

  /* ---------------------------------------------------------- syncing */

  const errors = new Map(); // device id -> what went wrong last time
  let syncing = null, again = false, lastRun = 0;
  const homeOn = () => peer.peers().length > 0 && settings.home !== false;
  async function syncAll() {
    if (syncing) { again = true; return syncing; }
    syncing = (async () => {
      do {
        again = false;
        for (const d of peer.peers()) {
          try { await peer.sync(d.id); errors.delete(d.id); } catch (e) { errors.set(d.id, e.code || 'failed'); }
        }
        lastRun = now();
      } while (again);
    })().finally(() => { syncing = null; });
    return syncing;
  }
  const soon = () => { if (homeOn()) syncAll().catch((e) => log('sync', e)); };
  const timer = setInterval(soon, SYNC_EVERY_MS);
  timer.unref?.();
  // An app changed the folder: sync after it settles.
  let settle = null;
  const watchers = [];
  const onFolder = () => { clearTimeout(settle); settle = setTimeout(soon, SETTLE_MS); settle.unref?.(); };
  for (const d of [P.packs, path.join(P.packs, 'apps')]) {
    try { fs.mkdirSync(d, { recursive: true }); watchers.push(fs.watch(d, (ev, f) => { if (f && !String(f).startsWith('.')) onFolder(); })); } catch {}
  }

  /* ---------------------------------------------------------- Connect */

  // { phase: open | asking | code | waiting | done | failed, role: answer | ask, code, id, name, kind, until, nearby, reason }
  let connect = null;
  let asking = null;
  const finish = (c) => {
    connect = { ...c, phase: 'done', until: now() + DONE_MS };
    settings.home = true;
    saveSettings().catch(() => {});
    soon();
  };
  const fail = (reason) => { connect = { phase: 'failed', reason, until: now() + PAIR_MS }; asking = null; peer.closePairing(); };
  const reasonOf = (e) => ({ 429: 'busy', 403: e.code === 'disconnected' ? 'disconnected' : 'refused', 404: 'not-open', 408: 'time', 410: 'cancelled' }[e.status] || 'unreachable');

  async function nearby() {
    if (test?.loopback) return (test.nearby || []).filter((d) => peerUrl(d.url));
    if (!net0.ok) return [];
    const known = new Set(peer.peers().map((p) => p.name));
    const found = await Promise.all(net0.peers.map(async (p) => {
      const url = `https://${p.dns}:${PORT}`;
      try {
        const r = await fetch(`${url}/sync/v1/hello`, { signal: AbortSignal.timeout(2500) });
        const b = await r.json();
        return b?.still === 'sync' ? { name: p.name, kind: p.kind, url } : null;
      } catch { return null; }
    }));
    return found.filter((d) => d && !known.has(d.name));
  }

  const calls = {
    async status() {
      if (connect && connect.until < now() && connect.phase !== 'done') fail('time');
      if (connect?.phase === 'done' && connect.until < now()) connect = null;
      if (connect?.phase === 'waiting' && connect.role === 'answer' && peer.peers().some((p) => p.id === connect.id)) finish(connect);
      const held = peer.held;
      const named = await bridge.names([...held.ids, ...peer.locked]);
      const devices = peer.peers().map((d) => ({ id: d.id, name: d.name, kind: d.kind, lastSync: d.lastSync || null, ...(errors.has(d.id) ? { error: errors.get(d.id) } : {}) }));
      const byName = held.by ? (devices.find((d) => d.id === held.by)?.name || null) : null;
      return {
        v: 1,
        device: { id: peer.id, name: peer.name, kind },
        home: homeOn(),
        devices,
        connect: connect && { phase: connect.phase, role: connect.role || null, code: connect.code || null, name: connect.name || null, kind: connect.kind || null, until: connect.until, nearby: connect.nearby || [], reason: connect.reason || null },
        held: held.ids.length ? { ids: held.ids, names: held.ids.map((id) => named[id]), by: byName } : null,
        locked: peer.locked.map((id) => ({ id, name: named[id] })),
        tailscale: test?.loopback ? { ok: true } : { ok: net0.ok && (served === true || served === null), reason: !net0.ok ? net0.reason : typeof served === 'string' ? served : null, name: net0.ok ? net0.dns.split('.')[0] : null },
        syncing: !!syncing,
        lastSync: lastRun || null,
      };
    },
    async 'connect.start'() {
      asking?.cancel();
      asking = null;
      const why = await putOnTailnet();
      if (why) { fail(why); return calls.status(); }
      peer.openPairing({
        onShow: (x) => {
          if (connect?.phase !== 'open') return;
          connect = { ...connect, phase: 'code', role: 'answer', code: x.code, id: x.id, name: x.name, kind: x.kind, until: now() + PAIR_MS };
        },
      });
      connect = { phase: 'open', until: now() + PAIR_MS, nearby: [] };
      const mine = connect;
      nearby().then((list) => { if (connect === mine) connect.nearby = list; }).catch(() => {});
      return calls.status();
    },
    async 'connect.ask'(args) {
      const url = peerUrl(args?.url);
      if (!url) throw new Error('bad-address');
      if (!connect || !['open', 'failed'].includes(connect.phase)) await calls['connect.start']();
      if (connect.phase === 'failed') return calls.status();
      peer.closePairing(); // this device asks now; it no longer answers
      const nearbyNow = connect.nearby;
      connect = { phase: 'asking', role: 'ask', until: now() + PAIR_MS, nearby: nearbyNow };
      const mine = connect;
      peer.pair(url).then((p) => {
        if (connect !== mine) return p.cancel();
        asking = p;
        connect = { ...mine, phase: 'code', code: p.code, id: p.id, name: p.name, kind: p.kind };
      }, (e) => { if (connect === mine) fail(reasonOf(e)); });
      return calls.status();
    },
    async 'connect.confirm'() {
      if (connect?.phase !== 'code') return calls.status();
      const c = connect;
      if (c.role === 'answer') {
        const ok = await peer.confirmPairing(true);
        if (!ok) fail('time');
        else if (peer.peers().some((p) => p.id === c.id)) finish(c);
        else connect = { ...c, phase: 'waiting' };
      } else {
        connect = { ...c, phase: 'waiting' };
        const mine = connect;
        asking.confirm().then(() => { if (connect === mine) finish(mine); }, (e) => { if (connect === mine) fail(reasonOf(e)); });
      }
      return calls.status();
    },
    async 'connect.cancel'() {
      if (connect?.role === 'answer' && connect.phase === 'code') await peer.confirmPairing(false);
      asking?.cancel();
      asking = null;
      peer.closePairing();
      connect = null;
      return calls.status();
    },
    async disconnect(args) {
      const id = String(args?.id || '');
      await peer.disconnect(id);
      errors.delete(id);
      soon(); // the revocation goes to every other device at once
      return calls.status();
    },
    async 'held.answer'(args) {
      await peer.answerHeld(!!args?.remove);
      soon();
      return calls.status();
    },
    async 'home.set'(args) {
      settings.home = !!args?.on;
      await saveSettings();
      soon();
      return calls.status();
    },
    async 'sync.now'() {
      if (homeOn()) await syncAll();
      return calls.status();
    },
  };

  /* ---------------------------------------------------------- the socket */

  const server = await openSocket(P.socket, async (msg) => {
    const fn = typeof msg?.call === 'string' && Object.hasOwn(calls, msg.call) ? calls[msg.call] : null;
    if (!fn) throw new Error('no-call');
    return fn(isObj(msg.args) ? msg.args : {});
  }, log);

  if (homeOn()) setTimeout(soon, 2000).unref?.();

  return {
    peer,
    socket: P.socket,
    get url() { return peer.url; },
    call: (name, args) => calls[name](args),
    syncAll,
    async close() {
      clearInterval(timer);
      clearTimeout(settle);
      for (const w of watchers) w.close();
      await new Promise((r) => server.close(r));
      await fsp.rm(P.socket, { force: true });
      await peer.close();
      await fsp.rm(path.join(P.sync, 'service.lock'), { force: true });
    },
  };
}

/** One service per computer: sync/service.lock holds the pid of the one running. */
async function takeServiceLock(file) {
  for (let i = 0; i < 2; i++) {
    try { await fsp.writeFile(file, String(process.pid), { flag: 'wx', mode: 0o600 }); return; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      const pid = Number(await fsp.readFile(file, 'utf8').catch(() => ''));
      let alive = false;
      try { alive = pid > 0 && (pid === process.pid || (process.kill(pid, 0), true)); } catch (k) { alive = k.code === 'EPERM'; }
      if (alive) throw Object.assign(new Error('still-sync is already running'), { code: 'running' });
      await fsp.rm(file, { force: true });
    }
  }
}

/** The unix socket: a folder only this user can enter, the socket itself 0600. */
async function openSocket(file, answer, log) {
  const dir = path.dirname(file);
  await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
  await fsp.chmod(dir, 0o700);
  if (fs.existsSync(file)) {
    const alive = await new Promise((r) => { const s = net.connect(file, () => { s.destroy(); r(true); }); s.on('error', () => r(false)); });
    if (alive) throw Object.assign(new Error('still-sync is already running'), { code: 'running' });
    await fsp.rm(file, { force: true });
  }
  const server = net.createServer((sock) => {
    let buf = '';
    sock.setEncoding('utf8');
    sock.on('data', (chunk) => {
      buf += chunk;
      if (buf.length > MAX_LINE) { sock.destroy(); return; }
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        let msg = null;
        try { msg = JSON.parse(line); } catch {}
        const id = isObj(msg) && (typeof msg.id === 'number' || typeof msg.id === 'string') ? msg.id : null;
        Promise.resolve().then(() => answer(msg)).then(
          (result) => sock.writable && sock.write(`${JSON.stringify({ id, ok: true, result })}\n`),
          (e) => { if (!/^[a-z-]+$/.test(e.message)) log('call', e); if (sock.writable) sock.write(`${JSON.stringify({ id, ok: false, error: /^[a-z-]+$/.test(e.message) ? e.message : 'failed' })}\n`); },
        );
      }
    });
    sock.on('error', () => {});
  });
  const old = process.umask(0o177);
  try { await new Promise((resolve, reject) => { server.once('error', reject); server.listen(file, resolve); }); } finally { process.umask(old); }
  await fsp.chmod(file, 0o600);
  return server;
}

/* ------------------------------------------------------------------ install */

/** What the service needs to run on its own, relative to the kit copy's root. */
export const SERVICE_FILES = ['still-sync.js', 'still-packs.js', 'still-tokens.js', 'packs/builtin.js', 'sync/crypto.mjs', 'sync/peer.mjs', 'sync/folder.mjs', 'sync/service.mjs', 'sync/client.mjs'];

const unitQuote = (s) => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%')}"`;

/** The systemd user unit. runtime: node, or an Electron app's own binary (electron: true). */
export function unitText({ runtime, script, data, electron = false }) {
  return [
    '[Unit]',
    'Description=Still sync: your packs the same on your own devices, over Tailscale only',
    'After=network-online.target',
    '',
    '[Service]',
    'Type=simple',
    `ExecStart=${unitQuote(runtime)} ${unitQuote(script)} run`,
    `Environment=${unitQuote(`XDG_DATA_HOME=${data}`)}`,
    ...(electron ? ['Environment=ELECTRON_RUN_AS_NODE=1'] : []),
    'Restart=on-failure',
    'RestartSec=5',
    'UMask=0077',
    'NoNewPrivileges=yes',
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n');
}

function kitVersion(root) {
  try { return Number(JSON.parse(fs.readFileSync(path.join(root, 'KIT.json'), 'utf8')).version) || 0; } catch { return 0; }
}

/**
 * Installs the service for this user: copies the service files beside the
 * keys (so it never depends on where an app lives), writes the unit and
 * starts it. A newer kit replaces an older copy; the same or older one only
 * makes sure it runs. run: the command runner (tests pass their own).
 */
export async function install({ places: P = places(), runtime = process.execPath, electron = !!process.versions.electron, from = path.resolve(here, '..'), run = runCommand } = {}) {
  if (!runtime || !fs.existsSync(runtime)) throw Object.assign(new Error('no-runtime'), { code: 'no-runtime' });
  const have = fs.existsSync(path.join(P.service, 'sync', 'service.mjs')) ? kitVersion(P.service) : -1;
  const mine = kitVersion(from);
  const script = path.join(P.service, 'sync', 'service.mjs');
  const fresh = have < 0 || mine > have;
  if (fresh) {
    await fsp.mkdir(P.service, { recursive: true, mode: 0o700 });
    for (const f of SERVICE_FILES) {
      const to = path.join(P.service, f);
      await fsp.mkdir(path.dirname(to), { recursive: true });
      await fsp.copyFile(path.join(from, f), to);
    }
    if (fs.existsSync(path.join(from, 'KIT.json'))) await fsp.copyFile(path.join(from, 'KIT.json'), path.join(P.service, 'KIT.json'));
  }
  const unit = unitText({ runtime, script, data: P.data, electron });
  const old = await fsp.readFile(P.unit, 'utf8').catch(() => null);
  // An older unit whose runtime is gone (an app updated away) is written again.
  if (old !== unit) {
    await fsp.mkdir(path.dirname(P.unit), { recursive: true });
    await fsp.writeFile(P.unit, unit, { mode: 0o644 });
  }
  await run('systemctl', ['--user', 'daemon-reload']);
  await run('systemctl', ['--user', 'enable', UNIT]);
  await run('systemctl', ['--user', fresh || old !== unit ? 'restart' : 'start', UNIT]);
  return { installed: true, version: Math.max(mine, have), updated: fresh && have >= 0 };
}

/** Stops the service and removes its unit. The keys, devices and records stay. */
export async function uninstall({ places: P = places(), run = runCommand } = {}) {
  await run('systemctl', ['--user', 'disable', '--now', UNIT]).catch(() => {});
  await fsp.rm(P.unit, { force: true });
  await run('systemctl', ['--user', 'daemon-reload']).catch(() => {});
  await run('tailscale', ['serve', `--https=${PORT}`, 'off']).catch(() => {});
  return { installed: false };
}

/* ------------------------------------------------------------------ the command */

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd = 'run', ...rest] = process.argv.slice(2);
  const flag = (n) => { const i = rest.indexOf(`--${n}`); return i >= 0 ? rest[i + 1] : undefined; };
  const out = (v) => process.stdout.write(`${JSON.stringify(v)}\n`);
  const main = async () => {
    if (cmd === 'run') {
      const svc = await startService();
      const stop = () => svc.close().finally(() => process.exit(0));
      process.on('SIGTERM', stop);
      process.on('SIGINT', stop);
      return;
    }
    if (cmd === 'install') return out(await install({ runtime: flag('runtime') || process.execPath, electron: rest.includes('--electron') || !!process.versions.electron }));
    if (cmd === 'uninstall') return out(await uninstall());
    if (cmd === 'status') { const { call } = await import('./client.mjs'); return out(await call('status')); }
    throw new Error(`unknown command ${cmd}`);
  };
  main().catch((e) => { console.error(`still-sync: ${e.message}`); process.exit(e.code === 'running' ? 0 : 1); });
}

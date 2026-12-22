// Talking to the computer's sync service (./service.mjs) from an app's host:
// the Electron main process, a test, or `node service.mjs status`.
// Qt hosts speak the same lines over the same socket themselves.
//
//   const answer = await call('status');                 // { device, home, devices, connect, held, ... }
//   const host = syncHost({ kit: '/path/to/ui/vendor/still' });
//   await host.call('status');  // { running: false, installed, runtime, devices } when it is not running
//   await host.call('install'); // installs and starts it (the first Connect), then its status
//   await host.repair();        // at the app's start: a unit whose node is gone is written again
//   await host.flush();         // at the app's quit: Disconnects waiting out their Undo are done now
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { places, repair as repairUnit, runCommand } from './service.mjs';

/** One call over the socket. Rejects with code 'not-running' when nobody listens. */
export function call(name, args = {}, { socket = places().socket, timeout = 4000 } = {}) {
  return new Promise((resolve, reject) => {
    const s = net.connect(socket);
    let buf = '';
    const done = (fn, v) => { clearTimeout(t); s.destroy(); fn(v); };
    const t = setTimeout(() => done(reject, Object.assign(new Error('timeout'), { code: 'timeout' })), timeout);
    s.setEncoding('utf8');
    s.on('connect', () => s.write(`${JSON.stringify({ id: 1, call: name, args })}\n`));
    s.on('data', (c) => {
      buf += c;
      const nl = buf.indexOf('\n');
      if (nl < 0) return;
      let msg;
      try { msg = JSON.parse(buf.slice(0, nl)); } catch { return done(reject, new Error('bad-answer')); }
      if (msg.ok) done(resolve, msg.result);
      else done(reject, Object.assign(new Error(msg.error || 'failed'), { code: msg.error || 'failed' }));
    });
    s.on('error', (e) => done(reject, Object.assign(new Error('not-running'), { code: ['ENOENT', 'ECONNREFUSED'].includes(e.code) ? 'not-running' : e.code })));
  });
}

/** node on this computer's PATH, as its real file (a version manager's link may move), or null. */
export function findNode(env = process.env) {
  for (const dir of String(env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    const f = path.join(dir, 'node');
    try { fs.accessSync(f, fs.constants.X_OK); return fs.realpathSync(f); } catch {}
  }
  return null;
}

/** The connected devices as the service left them, while it does not run: they are still connected. */
function lastDevices(sync) {
  const read = (n) => { try { return JSON.parse(fs.readFileSync(path.join(sync, n), 'utf8')) || {}; } catch { return {}; } };
  const pending = read('pending.json');
  return Object.entries(read('peers.json').peers || {}).filter(([id]) => !Object.hasOwn(pending, id))
    .map(([id, p]) => ({ id, name: String(p?.name || id), kind: String(p?.kind || 'computer'), lastSync: Number(p?.lastSync) || null }));
}

/**
 * The host side an app exposes to its page (Settings, Devices). kit: the
 * app's web kit copy (holding sync/service.mjs). runtime: node when the
 * computer has it, else an Electron app's own binary (it runs the service as
 * node with ELECTRON_RUN_AS_NODE). call(name, args) answers what the page
 * asks; 'install' sets the service up and starts it.
 */
export function syncHost({ kit, runtime = findNode(), electron = false, socket = places().socket, env = process.env, unit = places(env).unit, run = runCommand } = {}) {
  if (!runtime && electron) runtime = process.execPath;
  const usesElectron = !!runtime && electron && runtime === process.execPath && !!process.versions.electron;
  const idle = (o = {}) => ({ running: false, installed: fs.existsSync(unit), runtime: !!runtime, devices: lastDevices(places(env).sync), ...o });
  const queued = new Map(); // device id -> a Disconnect the service did not take yet (it was restarting)
  async function install() {
    if (!runtime) return idle({ installed: false });
    const args = [path.join(kit, 'sync', 'service.mjs'), 'install', '--runtime', runtime, ...(usesElectron ? ['--electron'] : [])];
    await new Promise((resolve, reject) => {
      const p = spawn(runtime, args, { env: { ...env, ...(usesElectron ? { ELECTRON_RUN_AS_NODE: '1' } : {}) }, stdio: ['ignore', 'pipe', 'pipe'] });
      let err = '';
      p.stderr.on('data', (c) => { err += c; });
      p.on('error', reject);
      p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(err.trim() || `install failed (${code})`))));
    });
    // The unit is starting: wait for its socket.
    for (let i = 0; i < 40; i++) {
      try { return await call('status', {}, { socket }); } catch { await new Promise((r) => setTimeout(r, 150)); }
    }
    return idle();
  }
  return {
    async call(name, args = {}) {
      if (name === 'install') return install();
      try {
        const r = await call(name, args, { socket });
        if (name === 'disconnect' || name === 'disconnect.undo') queued.delete(String(args?.id || ''));
        return r;
      } catch (e) {
        if (name === 'disconnect' && args?.id) queued.set(String(args.id), { ...args, undo: 0 });
        if (e.code !== 'not-running') throw e;
        return idle();
      }
    },
    /** At the app's start: writes the unit again when the node it names is gone, quietly. */
    async repair() {
      if (!runtime) return { repaired: false };
      try { return await repairUnit({ places: { ...places(env), unit }, runtime, electron: usesElectron, run }); } catch { return { repaired: false }; }
    },
    /** At the app's quit: Disconnects the service did not take yet go now, and every Undo window ends. */
    async flush({ timeout = 1500 } = {}) {
      for (const [id, args] of [...queued]) {
        try { await call('disconnect', args, { socket, timeout }); queued.delete(id); } catch {}
      }
      try { await call('disconnect.flush', {}, { socket, timeout }); return true; } catch { return false; }
    },
  };
}

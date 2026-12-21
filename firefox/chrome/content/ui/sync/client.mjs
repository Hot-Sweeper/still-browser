// Talking to the computer's sync service (./service.mjs) from an app's host:
// the Electron main process, a test, or `node service.mjs status`.
// Qt hosts speak the same lines over the same socket themselves.
//
//   const answer = await call('status');                 // { device, home, devices, connect, held, ... }
//   const host = syncHost({ kit: '/path/to/ui/vendor/still' });
//   await host.call('status');  // { running: false, installed, runtime } when it is not running yet
//   await host.call('install'); // installs and starts it (the first Connect), then its status
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { places } from './service.mjs';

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

/** node on this computer's PATH, or null. */
export function findNode(env = process.env) {
  for (const dir of String(env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    const f = path.join(dir, 'node');
    try { fs.accessSync(f, fs.constants.X_OK); return f; } catch {}
  }
  return null;
}

/**
 * The host side an app exposes to its page (Settings, Devices). kit: the
 * app's web kit copy (holding sync/service.mjs). runtime: node when the
 * computer has it, else an Electron app's own binary (it runs the service as
 * node with ELECTRON_RUN_AS_NODE). call(name, args) answers what the page
 * asks; 'install' sets the service up and starts it.
 */
export function syncHost({ kit, runtime = findNode(), electron = false, socket = places().socket, env = process.env, unit = places(env).unit } = {}) {
  if (!runtime && electron) runtime = process.execPath;
  const usesElectron = !!runtime && electron && runtime === process.execPath && !!process.versions.electron;
  async function install() {
    if (!runtime) return { running: false, installed: false, runtime: false };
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
    return { running: false, installed: true, runtime: true };
  }
  return {
    async call(name, args = {}) {
      if (name === 'install') return install();
      try { return await call(name, args, { socket }); } catch (e) {
        if (e.code !== 'not-running') throw e;
        return { running: false, installed: fs.existsSync(unit), runtime: !!runtime };
      }
    },
  };
}

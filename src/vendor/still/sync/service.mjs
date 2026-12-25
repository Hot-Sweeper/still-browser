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
// presses Connect (`node service.mjs install`), and absent until then. With no
// device connected and nobody connecting it switches itself off again after a
// minute (its unit disabled, its share off the tailnet); the next Connect
// starts it.
//
//   node service.mjs run          the service (what the unit starts)
//   node service.mjs install      copy itself beside the keys, write the unit, start it
//   node service.mjs repair       write the unit again when its runtime is gone
//   node service.mjs uninstall    stop it and remove the unit (keys and devices stay)
//   node service.mjs status       what the service says, as JSON
//
// The socket speaks one JSON object per line: { id, call, args } in,
// { id, ok, result } or { id, ok: false, error } out. Calls: status,
// connect.start { fresh }, connect.ask { url }, connect.confirm, connect.cancel,
// disconnect { id, undo }, disconnect.undo { id }, disconnect.flush,
// held.answer { remove }, home.set { on }, sync.now, pack.remove { id }.
// Every answer is quick; Connect's slow steps go on in the background and
// show in status.
//
// Disconnect is the service's from the first moment: it is kept on disk as
// pending (sync/pending.json) with the Undo window the page shows, so a page
// or an app that closes meanwhile cannot lose it. When the window ends (or an
// app quits and calls disconnect.flush) it is done, and tried again with a
// growing wait until it is.
//
// A computer that was Disconnected on another device needs new keys to come
// back. It gets them only when the person asks for it: connect.start says so
// (reason disconnected, others: who needs Connect again then), and Try again
// calls connect.start { fresh: true }.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openPeer, gates, peerUrl, sweep, PAIR_MS } from './peer.mjs';
import { createFolderBridge } from './folder.mjs';

export const PORT = 4750;
export const UNIT = 'still-sync.service';
const SYNC_EVERY_MS = 5 * 60 * 1000;
const SETTLE_MS = 3000;
const DONE_MS = 15 * 1000;
const MAX_LINE = 64 * 1024;
const UNDO_MAX_MS = 30 * 1000;
const ALONE_MS = 60 * 1000;
const LOOK_MS = 3000; // how often Connect looks for devices while it is open
const NOTE_MS = 1000;
const RETRY_MS = [1000, 2000, 5000, 15000, 60000];
const TAILNET_MS = [5000, 15000, 60000, SYNC_EVERY_MS]; // looking again for a Tailscale that was not there
const here = path.dirname(fileURLToPath(import.meta.url));

/* ------------------------------------------------------------------ places */

/**
 * Where everything lives, from the environment (XDG, then the usual defaults). STILL_PACKS_DIR as in
 * packs/folder.mjs: an app under test and its service share one folder. The installed unit never has it.
 */
export function places(env = process.env) {
  const home = env.HOME || os.homedir();
  const data = env.XDG_DATA_HOME || path.join(home, '.local', 'share');
  const runtime = env.XDG_RUNTIME_DIR || (process.getuid ? `/run/user/${process.getuid()}` : path.join(os.tmpdir(), 'still'));
  const config = env.XDG_CONFIG_HOME || path.join(home, '.config');
  return {
    data,
    sync: path.join(data, 'still', 'sync'),
    packs: env.STILL_PACKS_DIR || path.join(data, 'still', 'packs'),
    service: path.join(data, 'still', 'sync', 'service'),
    socket: path.join(runtime, 'still', 'sync.sock'),
    unit: path.join(config, 'systemd', 'user', UNIT),
  };
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const inside = (dir, root) => { const r = path.relative(fs.realpathSync(root), dir); return !!r && !r.startsWith('..') && !path.isAbsolute(r); };
/** Where a folder would really be, without making it: its nearest existing parent, resolved. */
function realPlace(dir) {
  const rest = [];
  let d = path.resolve(dir);
  for (;;) {
    try { return path.join(fs.realpathSync(d), ...rest.reverse()); } catch {}
    const up = path.dirname(d);
    if (up === d) return path.resolve(dir);
    rest.push(path.basename(d));
    d = up;
  }
}
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');

/** Temp file beside it, then rename: never written onto an existing file (it may be read only). */
async function writeAtomic(file, data, mode) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  try {
    await fsp.writeFile(tmp, data, { mode });
    await fsp.chmod(tmp, mode);
    await fsp.rename(tmp, file);
  } catch (e) { await fsp.rm(tmp, { force: true }); throw e; }
}
const readJsonFile = async (file) => { try { const v = JSON.parse(await fsp.readFile(file, 'utf8')); return isObj(v) ? v : {}; } catch { return {}; } };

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

/** Takes this computer's share of a port off the tailnet. 'missing': no tailscale, so no share either. */
async function serveOff(run, port) {
  try { await run('tailscale', ['serve', `--https=${port}`, 'off']); return true; } catch (e) { return e.code === 'missing'; }
}

/* ------------------------------------------------------------------ the service */

/**
 * startService({ places, name, kind, port, run, log, test })
 *
 * test: { loopback: true, nearby: [{ name, url }] } lets two services on one
 * computer find and reach each other on 127.0.0.1 without Tailscale. It is
 * refused unless this process runs under node's test runner and every folder
 * is a temp folder, so no installed service can ever drop the Tailscale gate.
 *
 * onAlone(still): no device is connected, nobody is connecting and nothing
 * waits, for aloneMs. It switches the service off for good and answers true;
 * still() says whether that holds after it. The caller then closes it.
 */
export async function startService({ places: P = places(), name = os.hostname(), kind = 'computer', port = PORT, run = runCommand, log = (...a) => console.error('still-sync:', ...a), now = Date.now, test = null, onAlone = null, aloneMs = ALONE_MS, lookMs = LOOK_MS, tailnetMs = TAILNET_MS } = {}) {
  if (test) {
    const tmp = os.tmpdir();
    // Checked before anything is made: a refused folder is never created.
    if (!process.env.NODE_TEST_CONTEXT || ![P.sync, P.packs, path.dirname(P.socket)].every((d) => inside(realPlace(d), tmp))) {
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
  const saveSettings = () => writeAtomic(settingsFile, `${JSON.stringify(settings)}\n`, 0o600);
  // Started again after it switched itself off.
  if (settings.off) { delete settings.off; await saveSettings(); }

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

  for (const d of [P.packs, path.join(P.packs, 'files'), path.join(P.packs, 'apps')]) await sweep(d);
  const errors = new Map(); // device id -> what went wrong last time
  const bridge = createFolderBridge({ packs: P.packs, view: path.join(P.sync, 'view'), log });
  const peer = await openPeer({ dir: P.sync, packs: path.join(P.sync, 'view'), name, kind, allow, hosts, now, advertise: () => advertise, folder: bridge, log,
    // It just synced with this computer, so it knows it: an answer from before that no longer holds.
    heard: (id) => { if (errors.get(id) === 'not-paired') errors.delete(id); } });
  // 4750, or the next free port; tests take any.
  for (let p = port; ; p++) {
    try { await peer.listen({ host: '127.0.0.1', port: test?.loopback ? 0 : p }); break; } catch (e) {
      if (e.code !== 'EADDRINUSE' || p > port + 10) throw e;
    }
  }
  listening = Number(new URL(peer.url).port);
  if (test?.loopback) advertise = peer.url;
  else takeNet(net0);
  // The tailnet share (`tailscale serve`) is recorded with its port (settings.share).
  // tests: { share: true } runs the share's commands through `run` on 127.0.0.1 too.
  const shares = !test?.loopback || !!test?.share;
  // A share left on another port (4750 taken now, so this one listens on 4751)
  // would put whatever holds that port on the tailnet: it goes off first, or
  // the service does not start.
  if (shares && Number.isInteger(settings.share) && settings.share !== listening) {
    if (!(await serveOff(run, settings.share))) {
      await peer.close();
      await fsp.rm(path.join(P.sync, 'service.lock'), { force: true });
      throw Object.assign(new Error(`the tailnet share of port ${settings.share} could not be taken off`), { code: 'share' });
    }
    delete settings.share;
    await saveSettings();
  }
  let served = shares ? null : true; // null: not tried yet; true; or a reason
  let putting = null; // one at a time: whoever asks meanwhile gets the same answer
  const putOnTailnet = () => (putting ||= (async () => {
    if (served === true) return null;
    if (!net0.ok) { takeNet(await tailnet(run)); if (!net0.ok) return net0.reason; }
    const r = await serve(run, listening);
    served = r || true;
    if (!r && settings.share !== listening) { settings.share = listening; await saveSettings(); }
    return r;
  })().finally(() => { putting = null; }));
  const connecting = () => !!connect && ['open', 'asking', 'code', 'waiting'].includes(connect.phase);
  /** No device left and nobody connecting: the share goes off the tailnet. */
  const offTailnetIfAlone = async () => {
    if (!shares || peer.peers().length || connecting()) return;
    const p = Number.isInteger(settings.share) ? settings.share : (served === true ? listening : null);
    if (p === null) return;
    if (await serveOff(run, p)) {
      delete settings.share;
      served = null;
      await saveSettings();
    }
  };
  /**
   * A connected device reaches this computer only over that share, and Tailscale may come up after this
   * service, or be switched on later. So it is tried again, with a growing wait and when somebody looks at
   * the status, until the share is there. Then nothing asks any more.
   */
  let sharing = null, shareTries = 0, triedAt = 0;
  async function keepShared() {
    if (closed || served === true || !peer.peers().length) return;
    const late = !!sharing;
    clearTimeout(sharing);
    triedAt = now();
    await putOnTailnet().catch((e) => log('tailnet', e.message));
    if (closed) return;
    if (!peer.peers().length) { await offTailnetIfAlone().catch(() => {}); return; } // the last one was Disconnected meanwhile
    if (served === true) { if (late) soon(); return; }
    clearTimeout(sharing);
    sharing = setTimeout(() => { shareTries++; keepShared(); }, tailnetMs[Math.min(shareTries, tailnetMs.length - 1)]);
    sharing.unref?.();
  }

  /* ---------------------------------------------------------- syncing */

  let syncing = null, again = false, lastRun = 0;
  const homeOn = () => peer.peers().length > 0 && settings.home !== false;
  async function syncAll() {
    if (syncing) { again = true; return syncing; }
    syncing = (async () => {
      do {
        again = false;
        for (const d of peer.peers()) {
          if (Object.hasOwn(pending, d.id)) continue; // being Disconnected
          if (!d.reachable) continue; // a phone: it only asks, it syncs when it comes
          // busy: it still answers this computer's last word; the next round will do.
          try { await peer.sync(d.id); errors.delete(d.id); } catch (e) {
            // This computer's own disk (peer.trouble says it) is no word about the other device.
            if (/^E[A-Z]+$/.test(e.code || '')) { if (e.status) errors.set(d.id, 'cannot-save'); else errors.delete(d.id); }
            else if (e.code !== 'busy') errors.set(d.id, e.code || 'failed');
            // Right after Connect: its side has not heard yet that both pressed it (409, peer.mjs joining).
            else if (e.status === 409) setTimeout(() => { if (!closed) soon(); }, 1000).unref?.();
          }
        }
        lastRun = now();
      } while (again);
    })().finally(() => { syncing = null; });
    return syncing;
  }
  const soon = () => { if (homeOn()) syncAll().catch((e) => log('sync', e)); };
  const tellFormer = () => peer.tellFormer().catch((e) => log('former', e.message));
  const timer = setInterval(() => { tellFormer(); soon(); }, SYNC_EVERY_MS);
  timer.unref?.();
  // An app changed the folder: told a moment after, with its time, whoever is in reach and Home on or
  // off; synced after it settles.
  let settle = null, noting = null;
  const note = () => peer.note().catch((e) => log('note', e.message));
  const watchers = [];
  const onFolder = () => {
    clearTimeout(settle);
    settle = setTimeout(soon, SETTLE_MS);
    settle.unref?.();
    noting ||= setTimeout(() => { noting = null; note(); }, NOTE_MS);
    noting.unref?.();
  };
  for (const d of [P.packs, path.join(P.packs, 'apps')]) {
    try { fs.mkdirSync(d, { recursive: true }); watchers.push(fs.watch(d, (ev, f) => { if (f && !String(f).startsWith('.')) onFolder(); })); } catch {}
  }

  /* ---------------------------------------------------------- Connect */

  // { phase: open | asking | code | waiting | done | failed, role: answer | ask, code, id, name, kind, until, nearby, reason }
  let connect = null;
  let asking = null;
  const finish = (c) => {
    errors.delete(c.id); // what was wrong before this Connect
    connect = { ...c, phase: 'done', until: now() + DONE_MS };
    settings.home = true;
    saveSettings().catch(() => {});
    soon();
  };
  const fail = (reason) => { connect = { phase: 'failed', reason, until: now() + PAIR_MS }; asking = null; peer.closePairing(); };
  const reasonOf = (e) => ({ 429: 'busy', 403: ['disconnected', 'they-disconnected'].includes(e.code) ? e.code : 'refused', 404: 'not-open', 408: 'time', 410: 'cancelled' }[e.status] || 'unreachable');

  async function nearby() {
    if (test?.loopback) return (test.nearby || []).filter((d) => peerUrl(d.url));
    if (!net0.ok) return [];
    // One that does not know this computer any more is not connected: it can be picked again.
    const known = new Set(peer.peers().filter((p) => errors.get(p.id) !== 'not-paired').map((p) => p.name));
    // 4750, and the port this computer's share really has (another computer whose 4750 was taken likely moved the same way).
    const ports = [...new Set([PORT, Number.isInteger(settings.share) ? settings.share : listening])];
    const found = await Promise.all(net0.peers.map(async (p) => {
      for (const port of ports) {
        const url = `https://${p.dns}:${port}`;
        try {
          const r = await fetch(`${url}/sync/v1/hello`, { redirect: 'error', signal: AbortSignal.timeout(2500) });
          const b = await r.json();
          if (b?.still === 'sync') return { name: p.name, kind: p.kind, url };
        } catch {}
      }
      return null;
    }));
    return found.filter((d) => d && !known.has(d.name));
  }

  /**
   * Looks around again and again while Connect is open: the other device may show it only now.
   * Those listed keep their place, so nothing moves under the finger. It ends with the sheet
   * (connect.cancel), with the next step, and with the time Connect has.
   */
  async function look(mine) {
    while (connect === mine && mine.phase === 'open' && mine.until > now()) {
      const found = await nearby().catch(() => []);
      const at = (d) => { const i = mine.nearby.findIndex((x) => x.url === d.url); return i < 0 ? mine.nearby.length : i; };
      mine.nearby = found.sort((a, b) => at(a) - at(b));
      await new Promise((r) => { setTimeout(r, lookMs).unref?.(); });
      if (!shares || connect !== mine) continue;
      // One that came online since.
      const t = await tailnet(run).catch(() => null);
      if (t?.ok) takeNet(t);
    }
  }

  /* ---------------------------------------------------------- Disconnect */

  // device id -> { name, until, tries, next }: Disconnects not done yet, on disk.
  const pendingFile = path.join(P.sync, 'pending.json');
  const pending = Object.create(null);
  for (const [id, p] of Object.entries(await readJsonFile(pendingFile))) {
    if (/^[0-9a-f]{16}$/.test(id) && isObj(p)) pending[id] = { name: String(p.name || id).slice(0, 80), until: Number(p.until) || 0, tries: Number(p.tries) || 0 };
  }
  const savePending = () => writeAtomic(pendingFile, `${JSON.stringify(pending)}\n`, 0o600);
  const committing = new Map(); // id -> the promise doing it
  let planned = null;
  /** Does one: the signed revocation, then forgets the device. Kept and tried again when it fails. */
  function revoke(id) {
    if (committing.has(id)) return committing.get(id);
    const job = (async () => {
      const p = pending[id];
      if (!p) return;
      try {
        await peer.disconnect(id);
        delete pending[id];
        errors.delete(id);
        await savePending().catch((e) => log('pending', e.message));
        soon(); // the revocation goes to every other device at once
        await offTailnetIfAlone().catch(() => {});
        restSoon();
      } catch (e) {
        p.tries = (p.tries || 0) + 1;
        p.next = now() + RETRY_MS[Math.min(p.tries, RETRY_MS.length) - 1];
        log('disconnect', `not done yet (${e.code || e.message}), trying again`);
        await savePending().catch(() => {});
      }
    })().finally(() => { committing.delete(id); plan(); });
    committing.set(id, job);
    return job;
  }
  /** One timer, for the next Disconnect whose Undo window (or wait after a failure) ends. */
  function plan() {
    clearTimeout(planned);
    planned = null;
    if (closed) return;
    const ids = Object.keys(pending).filter((id) => !committing.has(id));
    if (!ids.length) return;
    const when = (id) => Math.max(pending[id].until, pending[id].next || 0);
    const next = Math.min(...ids.map(when));
    planned = setTimeout(() => { for (const id of ids) if (pending[id] && when(id) <= now()) revoke(id); plan(); }, Math.max(0, next - now()));
    planned.unref?.();
  }
  let closed = false;
  plan(); // Disconnects a quit left behind: their window may be over already

  // With nothing to keep in step, and nothing to tell the person, the service is not needed: off for good, until the next Connect.
  const alone = () => !closed && !peer.peers().length && !peer.again.length && !peer.lost && !connecting() && !Object.keys(pending).length && !committing.size;
  let resting = null;
  function restSoon() {
    clearTimeout(resting);
    if (!onAlone || closed || peer.peers().length) return;
    resting = setTimeout(() => rest().catch((e) => { log('off', e.message); restSoon(); }), aloneMs);
    resting.unref?.();
  }
  async function rest() {
    // A Connect nobody ended (its app closed): its time is over.
    if (connecting() && connect.until < now()) fail('time');
    if (!alone()) return restSoon();
    await offTailnetIfAlone();
    // Never off while its share is still on the tailnet.
    if (Number.isInteger(settings.share) || !alone() || !(await onAlone(alone))) return restSoon();
    settings.off = true;
    await saveSettings();
  }
  restSoon();

  const calls = {
    async status() {
      if (connect && connect.until < now() && connect.phase !== 'done') fail('time');
      if (connect?.phase === 'done' && connect.until < now()) connect = null;
      if (connect?.phase === 'waiting' && connect.role === 'answer' && peer.peers().some((p) => p.id === connect.id)) finish(connect);
      // Tailscale may be on by now. Not waited for: it can take longer than whoever asks waits.
      if (Math.abs(now() - triedAt) > lookMs) keepShared();
      const held = peer.held;
      const named = await bridge.names(held.ids);
      const wrong = (d) => (peer.disconnected ? null : errors.get(d.id) || (d.apart ? 'clock-off' : null)); // Disconnected: said once, not beside each device
      const devices = peer.peers().filter((d) => !Object.hasOwn(pending, d.id)).map((d) => ({ id: d.id, name: d.name, kind: d.kind, lastSync: d.lastSync || null, ...(wrong(d) ? { error: wrong(d) } : {}) }));
      const gone = await peer.missing();
      const called = gone.length ? await bridge.names(gone) : {};
      const byName = held.by ? (devices.find((d) => d.id === held.by)?.name || null) : null;
      return {
        v: 1,
        device: { id: peer.id, name: peer.name, kind },
        disconnected: peer.disconnected, // on another device: Connect gives it new keys first
        again: peer.again, // names of those that need Connect again since then
        lost: peer.lost, // the devices were lost with a broken file
        full: await peer.full(), // pack files wait: those here take all the room there is for them
        trouble: peer.trouble, // why sync stands still here: [{ why: list | lock | disk | files | app, app }]
        missing: gone.map((id) => ({ id, name: called[id] })), // packs whose file no device brought
        home: homeOn(),
        devices,
        connect: connect && { phase: connect.phase, role: connect.role || null, code: connect.code || null, name: connect.name || null, kind: connect.kind || null, until: connect.until, nearby: connect.nearby || [], reason: connect.reason || null, ...(connect.reason === 'disconnected' ? { others: devices.map((d) => d.name) } : {}) },
        held: held.ids.length ? { ids: held.ids, names: held.ids.map((id) => named[id]), by: byName } : null,
        disconnecting: Object.entries(pending).map(([id, p]) => ({ id, name: p.name, until: p.until, ...(p.tries ? { failed: true } : {}) })),
        tailscale: !shares ? { ok: true } : { ok: net0.ok && (served === true || served === null), reason: !net0.ok ? net0.reason : typeof served === 'string' ? served : null, name: net0.ok && net0.dns ? net0.dns.split('.')[0] : null },
        syncing: !!syncing,
        lastSync: lastRun || null,
      };
    },
    async 'connect.start'(args) {
      asking?.cancel();
      asking = null;
      const old = peer.disconnected || (connect?.phase === 'failed' && connect.reason === 'disconnected');
      if (old && !args?.fresh) { fail('disconnected'); return calls.status(); }
      if (old) {
        // Disconnects not done yet, in their Undo window too, go with it: the new keys say them.
        await Promise.allSettled([...committing.values()]);
        await peer.renew({ out: Object.keys(pending) });
        for (const id of Object.keys(pending)) delete pending[id];
        await savePending();
        plan();
        errors.clear();
        tellFormer();
      }
      const why = await putOnTailnet();
      if (why) { fail(why); return calls.status(); }
      peer.openPairing({
        onOld: () => { if (connect?.phase === 'open') fail('disconnected'); },
        onEnd: (why, id) => { if (connect?.id === id) fail(why); },
        onShow: (x) => {
          if (connect?.phase !== 'open') return;
          connect = { ...connect, phase: 'code', role: 'answer', code: x.code, id: x.id, name: x.name, kind: x.kind, until: now() + PAIR_MS };
        },
      });
      connect = { phase: 'open', until: now() + PAIR_MS, nearby: [] };
      look(connect);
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
      await offTailnetIfAlone();
      restSoon();
      return calls.status();
    },
    // Kept as pending at once (on disk), done when its Undo window ends.
    async disconnect(args) {
      const id = String(args?.id || '');
      const d = peer.peers().find((x) => x.id === id);
      if (!d) return calls.status();
      const undo = Math.min(UNDO_MAX_MS, Math.max(0, Number(args?.undo) || 0));
      if (!Object.hasOwn(pending, id)) pending[id] = { name: d.name, until: now() + undo, tries: 0 };
      await savePending();
      if (!undo) await revoke(id);
      else plan();
      return calls.status();
    },
    async 'disconnect.undo'(args) {
      const id = String(args?.id || '');
      if (Object.hasOwn(pending, id) && !committing.has(id)) {
        delete pending[id];
        await savePending();
        plan();
      }
      return calls.status();
    },
    // An app quits (or its Settings close): no Undo can come any more.
    async 'disconnect.flush'() {
      for (const id of Object.keys(pending)) await revoke(id);
      return calls.status();
    },
    async 'held.answer'(args) {
      await peer.answerHeld(!!args?.remove);
      soon();
      return calls.status();
    },
    // A pack whose file no device brought: the person gives it up, everywhere.
    async 'pack.remove'(args) {
      await peer.removeMissing(String(args?.id || ''));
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

  keepShared();
  setTimeout(tellFormer, 2000).unref?.();
  note(); // what changed while the service was not there
  if (homeOn()) setTimeout(soon, 2000).unref?.();

  return {
    peer,
    socket: P.socket,
    get url() { return peer.url; },
    call: (name, args) => calls[name](args),
    syncAll,
    async close() {
      closed = true;
      clearTimeout(planned);
      clearTimeout(resting);
      clearTimeout(sharing);
      await Promise.allSettled([...committing.values()]);
      clearInterval(timer);
      clearTimeout(settle);
      clearTimeout(noting);
      for (const w of watchers) w.close();
      await new Promise((r) => server.close(r));
      await fsp.rm(P.socket, { force: true });
      await peer.close();
      await fsp.rm(path.join(P.sync, 'service.lock'), { force: true });
    },
  };
}

const readText = (file) => { try { return fs.readFileSync(file, 'utf8').trim(); } catch { return ''; } };

/**
 * One service per computer: sync/service.lock holds the pid of the one running and the boot id, which is
 * another after every start of the computer. After a power cut the file stays, and its number may be any
 * program's by then: it counts only for the start it was written in. A lock without a boot id (an older
 * kit's) counts only while that program is this service.
 */
async function takeServiceLock(file) {
  const boot = readText('/proc/sys/kernel/random/boot_id'); // '' where there is none: then the pid alone says it
  for (let i = 0; i < 2; i++) {
    try { await fsp.writeFile(file, `${process.pid} ${boot}`.trim(), { flag: 'wx', mode: 0o600 }); return; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      const [n, theirs] = readText(file).split(' ');
      const pid = Number(n);
      let alive = false;
      try { alive = pid > 0 && (pid === process.pid || (process.kill(pid, 0), true)); } catch (k) { alive = k.code === 'EPERM'; }
      if (alive && boot) alive = theirs ? theirs === boot : pid !== process.pid && readText(`/proc/${pid}/cmdline`).includes('service.mjs');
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
export const SERVICE_FILES = ['still-sync.js', 'still-packs.js', 'still-modules.js', 'still-arrange.js', 'still-tokens.js', 'packs/builtin.js', 'sync/crypto.mjs', 'sync/peer.mjs', 'sync/folder.mjs', 'sync/service.mjs', 'sync/client.mjs'];
const MANIFEST = 'manifest.json';

const unitQuote = (s) => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%')}"`;
const unitUnquote = (s) => s.replace(/%%/g, '%').replace(/\\(.)/g, '$1');

/**
 * The systemd user unit. runtime: node, or an Electron app's own binary
 * (electron: true). manifest: the sha256 of the copy's manifest.json, which
 * the service checks every file against before it starts. The sandbox keeps
 * it to its own folders (the Still data folder and %t/still, its socket's,
 * made by systemd since the sandbox makes /run read only), Unix and IP
 * sockets, and no new privileges. MemoryDenyWriteExecute is left out on
 * purpose: node's JIT needs memory it writes and then runs (checked, it
 * refuses to start under it).
 */
export function unitText({ runtime, script, data, electron = false, manifest = null }) {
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
    ...(manifest ? [`Environment=STILL_SYNC_MANIFEST=${manifest}`] : []),
    'Restart=on-failure',
    'RestartSec=5',
    'UMask=0077',
    'NoNewPrivileges=yes',
    'ProtectSystem=strict',
    'ProtectHome=read-only',
    `ReadWritePaths=${unitQuote(path.join(data, 'still'))}`,
    'RuntimeDirectory=still',
    'RuntimeDirectoryMode=0700',
    'RuntimeDirectoryPreserve=yes', // %t/still may hold more than the socket: never removed with the service
    'PrivateTmp=yes',
    'RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6',
    'RestrictNamespaces=yes',
    'LockPersonality=yes',
    'SystemCallArchitectures=native',
    'ProtectKernelTunables=yes',
    'ProtectKernelModules=yes',
    'ProtectKernelLogs=yes',
    'ProtectControlGroups=yes',
    'RestrictRealtime=yes',
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n');
}

/** The runtime a unit starts (the first word of ExecStart), or null. */
export function unitRuntime(text) {
  const m = /^ExecStart="((?:[^"\\]|\\.)*)"/m.exec(String(text || ''));
  return m ? unitUnquote(m[1]) : null;
}

function kitVersion(root) {
  try { return Number(JSON.parse(fs.readFileSync(path.join(root, 'KIT.json'), 'utf8')).version) || 0; } catch { return 0; }
}

/** The copy's manifest.json: the sha256 of every service file (and KIT.json). */
async function writeManifest(dir) {
  const files = {};
  for (const f of [...SERVICE_FILES, 'KIT.json']) {
    const b = await fsp.readFile(path.join(dir, f)).catch(() => null);
    if (b) files[f] = sha256(b);
  }
  const text = `${JSON.stringify({ v: 1, files }, null, 1)}\n`;
  await writeAtomic(path.join(dir, MANIFEST), text, 0o644);
  return sha256(text);
}

/**
 * Checks the copy the service runs from: manifest.json must have the sha256
 * the unit names (want), and every file the one manifest.json names.
 * Returns null when all is well, else what is wrong.
 */
export function checkManifest(dir, want) {
  let text;
  try { text = fs.readFileSync(path.join(dir, MANIFEST)); } catch { return 'manifest.json is missing'; }
  if (want && sha256(text) !== want) return 'manifest.json is not the one the unit names';
  let m;
  try { m = JSON.parse(text.toString('utf8')); } catch { return 'manifest.json is broken'; }
  for (const f of SERVICE_FILES) {
    const w = m?.files?.[f];
    let b;
    try { b = fs.readFileSync(path.join(dir, f)); } catch { return `${f} is missing`; }
    if (typeof w !== 'string' || sha256(b) !== w) return `${f} was changed`;
  }
  return null;
}

/** node as its real file (not a link a version manager may move), or null. */
function realRuntime(runtime) {
  try { return runtime ? fs.realpathSync(runtime) : null; } catch { return null; }
}

/**
 * Installs the service for this user: copies the service files beside the
 * keys (so it never depends on where an app lives), writes the unit and
 * starts it. A newer kit replaces an older copy, never the other way round;
 * the same or older one only makes sure it runs (and repairs a copy whose
 * files no longer match its manifest). Every file is written beside its place
 * and renamed onto it, so a read only copy (Qt resources are 0444) never
 * blocks a later install. run: the command runner (tests pass their own).
 */
export async function install({ places: P = places(), runtime = process.execPath, electron = !!process.versions.electron, from = path.resolve(here, '..'), run = runCommand } = {}) {
  runtime = realRuntime(runtime);
  if (!runtime) throw Object.assign(new Error('no-runtime'), { code: 'no-runtime' });
  const present = fs.existsSync(path.join(P.service, 'sync', 'service.mjs'));
  const have = present ? kitVersion(P.service) : -1;
  const mine = kitVersion(from);
  const script = path.join(P.service, 'sync', 'service.mjs');
  const broken = present && mine >= have && checkManifest(P.service) !== null;
  const fresh = have < 0 || mine > have || broken;
  if (fresh) {
    await fsp.mkdir(P.service, { recursive: true, mode: 0o700 });
    for (const f of SERVICE_FILES) await writeAtomic(path.join(P.service, f), await fsp.readFile(path.join(from, f)), 0o644);
    if (fs.existsSync(path.join(from, 'KIT.json'))) await writeAtomic(path.join(P.service, 'KIT.json'), await fsp.readFile(path.join(from, 'KIT.json')), 0o644);
    else await fsp.rm(path.join(P.service, 'KIT.json'), { force: true });
  }
  const manifest = fresh || !fs.existsSync(path.join(P.service, MANIFEST)) ? await writeManifest(P.service) : sha256(fs.readFileSync(path.join(P.service, MANIFEST)));
  const unit = unitText({ runtime, script, data: P.data, electron, manifest });
  const old = await fsp.readFile(P.unit, 'utf8').catch(() => null);
  // An older unit whose runtime is gone (an app updated away) is written again.
  if (old !== unit) await writeAtomic(P.unit, unit, 0o644);
  await run('systemctl', ['--user', 'daemon-reload']);
  await run('systemctl', ['--user', 'enable', UNIT]);
  await run('systemctl', ['--user', fresh || old !== unit ? 'restart' : 'start', UNIT]);
  return { installed: true, version: Math.max(mine, have), updated: fresh && have >= 0 };
}

/**
 * At an app's start: a unit whose runtime is gone (node updated or moved
 * away) is written again with this one, quietly, and restarted. Nothing
 * happens when there is no unit, its runtime is still there, or the service
 * switched itself off (the next Connect writes the unit anyway).
 */
export async function repair({ places: P = places(), runtime = process.execPath, electron = !!process.versions.electron, run = runCommand } = {}) {
  const old = await fsp.readFile(P.unit, 'utf8').catch(() => null);
  if (old === null) return { repaired: false, installed: false };
  const was = unitRuntime(old);
  if (was && fs.existsSync(was)) return { repaired: false, installed: true };
  if ((await readJsonFile(path.join(P.sync, 'settings.json'))).off) return { repaired: false, installed: true };
  runtime = realRuntime(runtime);
  if (!runtime) return { repaired: false, installed: true, runtime: false };
  const script = path.join(P.service, 'sync', 'service.mjs');
  const manifest = fs.existsSync(path.join(P.service, MANIFEST)) ? sha256(fs.readFileSync(path.join(P.service, MANIFEST))) : null;
  await writeAtomic(P.unit, unitText({ runtime, script, data: P.data, electron, manifest }), 0o644);
  await run('systemctl', ['--user', 'daemon-reload']);
  await run('systemctl', ['--user', 'restart', UNIT]);
  return { repaired: true, installed: true };
}

/**
 * Stops the service and removes its unit, and takes its share off the
 * tailnet (on the port it recorded). The keys, devices and records stay.
 */
export async function uninstall({ places: P = places(), run = runCommand } = {}) {
  await run('systemctl', ['--user', 'disable', '--now', UNIT]).catch(() => {});
  await fsp.rm(P.unit, { force: true });
  await run('systemctl', ['--user', 'daemon-reload']).catch(() => {});
  const file = path.join(P.sync, 'settings.json');
  const settings = await readJsonFile(file);
  const port = Number.isInteger(settings.share) ? settings.share : PORT;
  const off = await serveOff(run, port);
  if (off && Object.hasOwn(settings, 'share')) {
    delete settings.share;
    await writeAtomic(file, `${JSON.stringify(settings)}\n`, 0o600);
  }
  return { installed: false, share: off ? 'off' : 'on', port };
}

/* ------------------------------------------------------------------ the command */

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd = 'run', ...rest] = process.argv.slice(2);
  const flag = (n) => { const i = rest.indexOf(`--${n}`); return i >= 0 ? rest[i + 1] : undefined; };
  const out = (v) => process.stdout.write(`${JSON.stringify(v)}\n`);
  const main = async () => {
    if (cmd === 'run') {
      // The copy is checked against the manifest the unit names before anything runs.
      const want = process.env.STILL_SYNC_MANIFEST;
      if (want) {
        const wrong = checkManifest(path.resolve(here, '..'), want);
        if (wrong) throw new Error(`the service copy does not match its manifest: ${wrong}`);
      }
      // --test-loopback: the same test mode as the tests (node's test runner, temp folders
      // only, startService refuses anything else), for a test in another language that
      // drives a real service on 127.0.0.1 (the Android kit's PhoneSyncServiceTest). It
      // prints one line, { url, socket }, once it listens.
      const test = rest.includes('--test-loopback') ? { loopback: true } : null;
      let svc = null;
      const stop = () => svc.close().finally(() => process.exit(0));
      // Only its own unit (systemd gives it an invocation id): one started by hand stays until it is stopped.
      const onAlone = test || !process.env.INVOCATION_ID ? null : async (still) => {
        await runCommand('systemctl', ['--user', 'disable', UNIT]);
        if (!still()) { await runCommand('systemctl', ['--user', 'enable', UNIT]); return false; }
        setTimeout(stop, 500);
        return true;
      };
      svc = await startService({ test, onAlone, ...(flag('name') ? { name: flag('name') } : {}) });
      if (test) out({ url: svc.url, socket: svc.socket, id: svc.peer.id });
      process.on('SIGTERM', stop);
      process.on('SIGINT', stop);
      return;
    }
    if (cmd === 'install') return out(await install({ runtime: flag('runtime') || process.execPath, electron: rest.includes('--electron') || !!process.versions.electron }));
    if (cmd === 'repair') return out(await repair({ runtime: flag('runtime') || process.execPath, electron: rest.includes('--electron') || !!process.versions.electron }));
    if (cmd === 'uninstall') return out(await uninstall());
    if (cmd === 'status') { const { call } = await import('./client.mjs'); return out(await call('status')); }
    throw new Error(`unknown command ${cmd}`);
  };
  main().catch((e) => { console.error(`still-sync: ${e.message}`); process.exit(e.code === 'running' ? 0 : 1); });
}

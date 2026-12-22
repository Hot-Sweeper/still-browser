// `still devices`: Settings' Devices group talks to this computer's sync
// service (still-sync, one for every Still app; HOME-SYNC.md) through here,
// because the service's socket is only outside Still's sandbox (sandbox.js).
// One JSON object per line in ({ id, call, args }) and out ({ id, ok, result }
// or { id, ok: false, error }). It runs while Settings shows its devices; when
// it ends, Disconnects still in their Undo window are done.
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const CALLS = new Set(['status', 'install', 'connect.start', 'connect.ask', 'connect.confirm', 'connect.cancel',
  'disconnect', 'disconnect.undo', 'disconnect.flush', 'held.answer', 'home.set', 'sync.now', 'pack.remove']);
const kit = path.join(__dirname, 'chrome', 'content', 'ui');

async function host() {
  const { syncHost, findNode } = await import(pathToFileURL(path.join(kit, 'sync', 'client.mjs')).href);
  return syncHost({ kit, runtime: findNode() || process.execPath });
}

async function main({ input = process.stdin, output = process.stdout } = {}) {
  const sync = await host();
  const running = new Set();
  const answer = async (line) => {
    let request;
    try { request = JSON.parse(line); } catch { return; }
    const { id, call, args } = request || {};
    if (!Number.isInteger(id)) return;
    let said;
    if (!CALLS.has(call)) said = { ok: false, error: 'no-call' };
    else {
      try { said = { ok: true, result: await sync.call(call, args && typeof args === 'object' ? args : {}) }; }
      catch (error) { said = { ok: false, error: /^[a-z-]+$/.test(error.code || '') ? error.code : 'failed' }; }
    }
    output.write(`${JSON.stringify({ id, ...said })}\n`);
  };
  const lines = require('node:readline').createInterface({ input });
  lines.on('line', (line) => { const work = answer(line).finally(() => running.delete(work)); running.add(work); });
  // Settings closed, or Still did (the broker then sends SIGTERM).
  await new Promise((resolve) => { lines.on('close', resolve); process.once('SIGTERM', resolve); });
  await Promise.race([Promise.allSettled(running), new Promise((resolve) => setTimeout(resolve, 1500))]);
  await sync.flush({ timeout: 1500 });
}

/** At Still's start: the service's unit is written again when the node it names is gone. */
function repairLater() {
  if (process.env.STILL_NO_SYNC || process.platform !== 'linux') return;
  setTimeout(() => host().then((sync) => sync.repair()).catch(() => {}), 3000).unref();
}

module.exports = { main, repairLater, CALLS };

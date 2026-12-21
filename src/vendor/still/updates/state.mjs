// "Update ready", the one tiny file every Still app leaves for Still Manager
// (plans/APP-STRUCTURE.md, Built in, the same way in every app):
//
//   $XDG_STATE_HOME/still/updates/<app id>.json   (~/.local/state when unset)
//   { "id": "still-notes", "version": "0.2.0", "ready": "0.3.0" | null, "checkedAt": ISO time | null }
//
// version is the build running now, ready the newer one the app's updater has
// found (or downloaded), null when there is none. Written whole (a temp file
// beside it, then rename), by the app's updater after every check and by the
// app at start. Node only, no DOM; the twin of still_updates.py.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const APP_ID = /^still(-[a-z0-9]+)*$/;
// x.y.z, and a build after + for apps that count builds (Still Music: 0.9.24+412).
export const VERSION = /^\d+\.\d+\.\d+(\+\d+)?$/;

/** The folder: $XDG_STATE_HOME/still/updates, or ~/.local/state/still/updates. */
export function updatesDir(env = process.env) {
  const base = env.XDG_STATE_HOME && path.isAbsolute(env.XDG_STATE_HOME) ? env.XDG_STATE_HOME : path.join(env.HOME || os.homedir(), '.local', 'state');
  return path.join(base, 'still', 'updates');
}
export const updateFile = (id, env = process.env) => path.join(updatesDir(env), `${id}.json`);

/** -1, 0 or 1; the build after + counts last. */
export function compareVersions(a, b) {
  const p = (v) => String(v || '').split(/[.+]/).map((x) => Number.parseInt(x, 10) || 0);
  const x = p(a), y = p(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0) ? -1 : 1;
  return 0;
}

/** The file as the rules allow it, or null. ready is kept only when newer than version. */
export function parseUpdateState(text, id) {
  let v;
  try { v = typeof text === 'string' ? JSON.parse(text) : text; } catch { return null; }
  if (!v || typeof v !== 'object' || v.id !== id || !APP_ID.test(id) || !VERSION.test(v.version || '')) return null;
  const ready = VERSION.test(v.ready || '') && compareVersions(v.ready, v.version) > 0 ? v.ready : null;
  const checkedAt = typeof v.checkedAt === 'string' && !Number.isNaN(Date.parse(v.checkedAt)) ? v.checkedAt : null;
  return { id, version: v.version, ready, checkedAt };
}

export function readUpdateState(id, { env = process.env } = {}) {
  try { return parseUpdateState(fs.readFileSync(updateFile(id, env), 'utf8'), id); } catch { return null; }
}

/** Writes the file whole. Throws on a bad id or version; never leaves half a file. */
export function writeUpdateState({ id, version, ready = null, checkedAt = null }, { env = process.env } = {}) {
  if (!APP_ID.test(id || '')) throw new Error('bad app id');
  if (!VERSION.test(version || '')) throw new Error('bad version');
  const state = { id, version, ready: VERSION.test(ready || '') && compareVersions(ready, version) > 0 ? ready : null, checkedAt: checkedAt || null };
  const file = updateFile(id, env);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = path.join(path.dirname(file), `.${id}.json.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`);
  try {
    fs.writeFileSync(temp, `${JSON.stringify(state, null, 1)}\n`, { mode: 0o644 });
    fs.renameSync(temp, file);
  } catch (e) {
    try { fs.unlinkSync(temp); } catch {}
    throw e;
  }
  return state;
}

/** At start: the version running now; a ready update found earlier stays while it is still newer. */
export function noteRunning(id, version, { env = process.env } = {}) {
  const was = readUpdateState(id, { env });
  return writeUpdateState({ id, version, ready: was?.ready ?? null, checkedAt: was?.checkedAt ?? null }, { env });
}

/** After a check: ready is the newer version found, null when up to date. undefined
    (the source did not answer) keeps what the last answer said. */
export function noteCheck(id, version, ready, { env = process.env, now = Date.now } = {}) {
  const was = readUpdateState(id, { env });
  if (ready === undefined) return writeUpdateState({ id, version, ready: was?.ready ?? null, checkedAt: was?.checkedAt ?? null }, { env });
  return writeUpdateState({ id, version, ready, checkedAt: new Date(now()).toISOString() }, { env });
}

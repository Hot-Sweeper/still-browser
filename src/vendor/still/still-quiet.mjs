// Whether a pack's sounds stay silent now (plans/PACK-FORMAT.md, Sounds): the computer is in Do
// Not Disturb, or some app plays music or a film. A page cannot ask that, so its Electron shell
// does, over the session bus. The Qt twins are still_quiet.py and still_quiet_qt.h, the page's
// side StillUI.sounds.quietFrom.
//
//   import { serveQuiet } from '../ui/vendor/still/still-quiet.mjs';              // main
//   serveQuiet(ipcMain);
//
//   quietWatch: (tell) => {                                                       // preload
//     const hear = (_e, quiet) => tell(quiet);
//     ipcRenderer.on('still:quiet', hear);
//     ipcRenderer.send('still:quiet', true);
//     return () => { ipcRenderer.send('still:quiet', false); ipcRenderer.off('still:quiet', hear); };
//   },
//
//   StillUI.sounds.quietFrom(shell.quietWatch);                                   // page
//
// The page asks only while a pack's sounds are on; before that nothing here runs. Read are the
// notification service's Inhibited (KDE Plasma) and each media player's PlaybackStatus, nothing
// else: what plays is never asked for, and dbus-monitor --profile prints no contents. Only the
// answer, yes or no, reaches the page. Where the computer cannot say (another desktop's Do Not
// Disturb, no session bus, no gdbus or dbus-monitor, Windows, a Mac) the answer is no and the
// kit's own rules stay.
import { spawn, execFile } from 'node:child_process';

const BUS = ['org.freedesktop.DBus', '/org/freedesktop/DBus'];
const NOTIFY = ['org.freedesktop.Notifications', '/org/freedesktop/Notifications'];
const PLAYER = 'org.mpris.MediaPlayer2';
const PLAYER_PATH = '/org/mpris/MediaPlayer2';
const call = ([dest, at], ...method) => ['call', '--session', '--timeout', '2', '--dest', dest, '--object-path', at, '--method', ...method];
const get = (to, iface, key) => call(to, 'org.freedesktop.DBus.Properties.Get', iface, key);
const NAMES = call(BUS, 'org.freedesktop.DBus.ListNames');
const changed = (at, iface) => `type='signal',interface='org.freedesktop.DBus.Properties',member='PropertiesChanged',path='${at}',arg0='${iface}'`;
// Players that come or go only by their own name: every gdbus call joins the bus too, and must
// not wake the next look, or the looks never end.
export const SIGNALS = [
  changed(NOTIFY[1], NOTIFY[0]),
  changed(PLAYER_PATH, `${PLAYER}.Player`),
  `type='signal',sender='${BUS[0]}',member='NameOwnerChanged',arg0namespace='${PLAYER}'`,
];

const gdbus = (args) => new Promise((done) => { execFile('gdbus', args, { timeout: 3000 }, (e, out) => done(e ? '' : String(out))); });
const monitor = () => spawn('dbus-monitor', ['--session', '--profile', ...SIGNALS], { stdio: ['ignore', 'pipe', 'ignore'] });

/** One look at the computer: true while sounds must be silent. ask(args): what gdbus says, '' when it fails. */
export async function quietNow(ask = gdbus) {
  // Only who is there is asked: a question to a missing service would start it.
  const names = [...(await ask(NAMES)).matchAll(/'([^']+)'/g)].map((m) => m[1]);
  if (names.includes(NOTIFY[0]) && /<true>/.test(await ask(get(NOTIFY, NOTIFY[0], 'Inhibited')))) return true;
  const players = names.filter((n) => n.startsWith(`${PLAYER}.`));
  const states = await Promise.all(players.map((p) => ask(get([p, PLAYER_PATH], `${PLAYER}.Player`, 'PlaybackStatus'))));
  return states.some((s) => /'Playing'/.test(s));
}

/** tell(quiet) at once and at every change, until stop(). */
export function watchQuiet(tell, { ask = gdbus, listen = monitor } = {}) {
  let last = null, timer = null, stopped = false, looking = false, again = false;
  const say = (now) => { if (!stopped && now !== last) { last = now; tell(now); } };
  const look = async () => {
    if (looking) { again = true; return; } // one look at a time, so an old answer never comes last
    looking = true;
    do { again = false; const now = await quietNow(ask).catch(() => false); if (!again) say(now); } while (again && !stopped);
    looking = false;
  };
  const stop = () => { stopped = true; clearTimeout(timer); child?.kill(); };
  // Nothing tells of changes any more: a stale answer would be wrong for ever, so the kit's own rules stay.
  const deaf = () => { if (!stopped) { say(false); stop(); } };
  let child = null;
  try {
    child = listen();
    child.on('error', deaf);
    child.on('exit', deaf);
    child.stdout.on('data', () => { clearTimeout(timer); timer = setTimeout(look, 120); });
  } catch { deaf(); return { stop }; }
  look();
  return { stop };
}

/** The channel 'still:quiet' for every window: one watch for all, only while a page wants it. */
export function serveQuiet(ipcMain, { watch = watchQuiet } = {}) {
  const pages = new Set();
  let on = null, last = null;
  const send = (page, quiet) => { if (!page.isDestroyed()) page.send('still:quiet', quiet); };
  const leave = (page) => { if (pages.delete(page) && !pages.size) { on?.stop(); on = null; last = null; } };
  const hear = ({ sender }, want) => {
    if (!want) return leave(sender);
    if (!pages.has(sender)) { pages.add(sender); sender.once('destroyed', () => leave(sender)); }
    if (last !== null) send(sender, last);
    on ||= watch((quiet) => { last = quiet; for (const p of pages) send(p, quiet); });
  };
  ipcMain.on('still:quiet', hear);
  return { stop() { ipcMain.off('still:quiet', hear); for (const p of [...pages]) leave(p); } };
}

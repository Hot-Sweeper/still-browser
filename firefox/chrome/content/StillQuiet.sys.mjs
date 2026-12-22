// Do Not Disturb and other apps' music or films, for a pack's sounds. The
// question is asked outside the sandbox by `still quiet` (firefox/quiet.js);
// only yes or no comes back. One watch for all windows, only while one of them
// has a pack's sounds on.
const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, { StillHost: "resource://still/StillHost.sys.mjs" });

const ears = new Set();
let watch = null;

/** tell(quiet) now and at every change; true until the computer has said.
    Returns what ends it. */
export function hearQuiet(tell) {
  // Not started by Still's own launcher: nobody to ask, Still's own rules stay.
  if (!lazy.StillHost.hasHelper) { tell(false); return () => {}; }
  ears.add(tell);
  watch ??= listen();
  tell(watch.quiet);
  return () => {
    ears.delete(tell);
    if (ears.size) return;
    watch?.end();
    watch = null;
  };
}

function listen() {
  let over = false, proc = null;
  const close = () => { try { proc?.stdin.close(); } catch {} };
  const me = { quiet: true, end() { over = true; close(); } };
  const say = (quiet) => {
    if (over || quiet === me.quiet) return;
    me.quiet = quiet;
    for (const tell of ears) tell(quiet);
  };
  (async () => {
    try {
      proc = await lazy.StillHost.quiet();
      if (over) return close();
      (async () => { try { while (await proc.stderr?.readString()) { /* not needed */ } } catch {} })();
      for (let chunk; (chunk = await proc.stdout.readString());) {
        const last = chunk.trim().at(-1);
        if (last === "1" || last === "0") say(last === "1");
      }
    } catch (error) { console.error(error); }
    // It ended by itself: an old answer would be wrong for ever.
    say(false);
  })();
  return me;
}

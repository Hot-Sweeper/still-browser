// Settings' Updates group, and the quiet updates behind it. The work is
// done outside the sandbox by `still update ...` (firefox/update.js), which
// checks each release's signature and sha256 and swaps builds only while
// Still is closed. Here: run it, keep its last answer, and with "Update by
// itself" on, look for a new build a few minutes after start and every six
// hours, and download it quietly. It takes over when Still closes.
import { setTimeout, clearTimeout } from "resource://gre/modules/Timer.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  StillHost: "resource://still/StillHost.sys.mjs",
  Subprocess: "resource://gre/modules/Subprocess.sys.mjs"
});

const FIRST_CHECK_MS = 3 * 60 * 1000;
const EVERY_MS = 6 * 60 * 60 * 1000;

let last = null;
let busy = null;
let timer = 0;
const listeners = new Set();

function announce() {
  for (const listener of listeners) { try { listener(last); } catch (error) { console.error(error); } }
}

// `still update <args>`, answered in JSON on its last line. Tests point it
// at another command and folder (still.update.command, .args, .env).
async function run(...args) {
  let command = Services.prefs.getStringPref("still.update.command", "still");
  const prefix = JSON.parse(Services.prefs.getStringPref("still.update.args", "[]"));
  const environment = JSON.parse(Services.prefs.getStringPref("still.update.env", "{}"));
  if (!lazy.StillHost.sandboxed && !command.includes("/")) command = await lazy.Subprocess.pathSearch(command);
  const proc = await lazy.StillHost.call({ command, arguments: [...prefix, "update", ...args], environmentAppend: true, environment, stderr: "pipe" });
  const drain = (async () => { try { while (await proc.stderr?.readString()) { /* not needed */ } } catch {} })();
  let out = "";
  for (let chunk; (chunk = await proc.stdout.readString());) out += chunk;
  await drain;
  await proc.wait();
  const line = out.trim().split("\n").pop() || "{}";
  const answer = JSON.parse(line);
  if (answer.error) throw new Error(answer.error);
  last = answer;
  announce();
  return answer;
}

// One update action at a time; the others wait for it.
function serial(task) {
  const next = (busy || Promise.resolve()).catch(() => {}).then(task);
  busy = next;
  return next.finally(() => { if (busy === next) busy = null; });
}

async function quietly() {
  try {
    const status = await serial(() => run("status"));
    if (!status.installed || !status.auto) return;
    const checked = await serial(() => run("check"));
    if (checked.available && checked.ready?.build !== checked.available.build) {
      // An already open Settings page starts reading progress straight away.
      last = { ...checked, downloading: 0 };
      announce();
      await serial(() => run("download"));
    }
  } catch (error) {
    console.warn("Still updates:", error.message || error);
  } finally {
    clearTimeout(timer);
    timer = setTimeout(quietly, EVERY_MS);
  }
}

export const StillUpdates = {
  get last() { return last; },
  listen(listener) { listeners.add(listener); return () => listeners.delete(listener); },

  // Once per Still, from the first window.
  start() {
    if (timer) return;
    timer = setTimeout(quietly, FIRST_CHECK_MS);
  },

  status: () => serial(() => run("status")),
  // Read while something else runs (a download's progress).
  peek: () => run("status"),
  check: () => serial(() => run("check")),
  download: () => serial(() => run("download")),
  rollback: () => serial(() => run("rollback")),
  unrollback: () => serial(() => run("unrollback")),
  setAuto: (on) => serial(() => run("auto", on ? "on" : "off")),

  // Restart to update: fetch the build if it is not here yet, ask the
  // launcher to start Still again once it has closed, then close.
  async restart() {
    let status = last || await this.status();
    if (status.available && status.ready?.build !== status.available.build) status = await this.download();
    await serial(() => run("restart"));
    Services.startup.quit(Ci.nsIAppStartup.eAttemptQuit);
  }
};

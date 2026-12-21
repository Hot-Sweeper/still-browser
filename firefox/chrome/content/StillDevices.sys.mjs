// Settings' Devices group (the shared kit's) and this computer's sync service.
// The work is done outside the sandbox by `still devices` (firefox/devices.js),
// which knows a fixed list of calls; here are only the questions and answers.
// It starts with the first question and ends when Settings closes.
const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, { StillHost: "resource://still/StillHost.sys.mjs" });

/** The kit's sync host for one window's Settings, or null where Still was not
    started by its own launcher (nothing to ask then). */
export function devicesHost() {
  if (Services.env.get("STILL_NO_SYNC") || !lazy.StillHost.hasDevices) return null;
  let running = null;
  let next = 0;

  async function start() {
    const proc = await lazy.StillHost.devices();
    const waiting = new Map();
    const lost = () => { for (const { reject } of waiting.values()) reject(Object.assign(new Error("not-running"), { code: "failed" })); waiting.clear(); };
    (async () => { try { while (await proc.stderr?.readString()) { /* not needed */ } } catch {} })();
    (async () => {
      let rest = "";
      try {
        for (let chunk; (chunk = await proc.stdout.readString());) {
          const lines = (rest + chunk).split("\n");
          rest = lines.pop();
          for (const line of lines) {
            let said;
            try { said = JSON.parse(line); } catch { continue; }
            const asked = waiting.get(said.id);
            waiting.delete(said.id);
            if (said.ok) asked?.resolve(said.result);
            else asked?.reject(Object.assign(new Error(said.error || "failed"), { code: said.error || "failed" }));
          }
        }
      } catch {}
      running = null;
      lost();
    })();
    return { proc, waiting };
  }

  return {
    async call(name, args = {}) {
      const { proc, waiting } = await (running ??= start().catch((error) => { running = null; throw error; }));
      const id = ++next;
      return new Promise((resolve, reject) => {
        waiting.set(id, { resolve, reject });
        proc.stdin.write(`${JSON.stringify({ id, call: name, args })}\n`).catch(reject);
      });
    },
    /** Settings closed: its last words are said (Disconnects without Undo), then it ends. */
    async close() {
      const was = running;
      running = null;
      try { (await was)?.proc.stdin.close(); } catch {}
    }
  };
}

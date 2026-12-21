// Programs and files on the computer itself, from inside Still's sandbox.
//
// When Still runs in its outer sandbox (firefox/sandbox.js), it cannot see
// or start programs outside. A few things it does need: the side chat's
// agents, `tailscale` for phone sync, the system password check for
// passkeys, Plasma's menu cache, three settings files and the app icon.
// These go to the launcher's host broker through still-host-run.py, which
// passes input, output and exit codes through, so callers use them exactly
// like Subprocess.call. Without the sandbox everything runs directly.
const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  Subprocess: "resource://gre/modules/Subprocess.sys.mjs"
});

const socketPath = () => Services.env.get("STILL_HOST_SOCKET");

function clientPath() {
  const file = Services.dirsvc.get("GreD", Ci.nsIFile);
  file.append("still-chrome");
  file.append("still-host-run.py");
  return file.path;
}

function viaBroker(request, options = {}) {
  return lazy.Subprocess.call({
    command: "/usr/bin/python3",
    arguments: ["-I", clientPath(), JSON.stringify(request)],
    environmentAppend: true,
    environment: {},
    stderr: options.stderr || "pipe"
  });
}

async function collect(proc) {
  let out = "";
  const drain = (async () => { try { while (await proc.stderr?.readString()) { /* discard */ } } catch {} })();
  for (let chunk; (chunk = await proc.stdout.readString());) out += chunk;
  await drain;
  const { exitCode } = await proc.wait();
  return { exitCode, out };
}

export const StillHost = {
  get sandboxed() {
    return Boolean(socketPath());
  },

  // Is this program on the computer? Inside the sandbox the launcher says
  // which of the side chat's programs exist.
  hasCommand(name) {
    const list = Services.env.get("STILL_HOST_COMMANDS");
    return list.split(",").includes(name);
  },

  // Subprocess.call, run on the computer when sandboxed. `command` may be a
  // bare name there; the broker finds it and refuses anything not allowed.
  async call(options) {
    if (!this.sandboxed) return lazy.Subprocess.call(options);
    const name = options.command.split("/").pop();
    return viaBroker({ op: "run", command: name, args: options.arguments || [], cwd: options.workdir || "", env: options.environment || {} },
      { stderr: options.stderr });
  },

  // Settings' Devices group (firefox/devices.js), run by the launcher's node.
  // Only Still's own launcher says where that is.
  get hasDevices() {
    return Boolean(Services.env.get("STILL_DEVICES_COMMAND"));
  },
  async devices() {
    if (this.sandboxed) return viaBroker({ op: "devices" });
    const [command, ...args] = JSON.parse(Services.env.get("STILL_DEVICES_COMMAND"));
    return lazy.Subprocess.call({ command, arguments: args, environmentAppend: true, environment: {}, stderr: "pipe" });
  },

  async readJSON(path) {
    if (!this.sandboxed) return IOUtils.readJSON(path);
    const { exitCode, out } = await collect(await viaBroker({ op: "read", path }));
    if (exitCode !== 0) throw new Error(`Could not read ${path}`);
    return JSON.parse(out);
  },

  async setAppIcon(look) {
    const { exitCode } = await collect(await viaBroker({ op: "icon", look }));
    return exitCode === 0;
  }
};

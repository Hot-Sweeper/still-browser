// Still's outer sandbox on Linux (firefox/SECURITY.md, "Sandbox").
//
// Firefox already keeps every website in a sandboxed process. This is a second
// wall around the whole browser: Still runs inside bubblewrap and sees only
// what it needs. If a page ever got past Firefox's own sandbox, it would find
// Still's data, Downloads and the personal folders (read only), but not
// the rest of the home folder (keys, configs, other apps' data, autostart).
//
// Three helpers stay outside:
// - xdg-dbus-proxy passes only the desktop services Still uses (file picker
//   and other portals, notifications, the file manager, the keyring, media
//   keys, screen-saver inhibit). It runs with a /.flatpak-info, so the
//   portals treat Still as a sandboxed app and hand it chosen files through
//   the document portal.
// - The host broker (in the launcher) runs a fixed list of programs for
//   Still on the computer itself: the side chat's agents (codex, claude, t3,
//   gemini, opencode, qwen), `tailscale serve`/`status` for phone sync, the
//   system password check for passkeys and Plasma's menu cache. It also reads
//   three settings files, sets Still's app icon and runs Still's own two
//   helpers (devices.js for the sync service, quiet.js). Anything else is
//   refused.
// - The launcher itself, which waits for Still and then cleans up.
//
// STILL_SANDBOX=0 starts Still without the sandbox.
const { spawn, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { setAppIcon } = require('./identity');
const { LOCAL_CONFIG } = require('./install-runtime');

const APP_ID = 'app.still.Browser';
const home = os.homedir();
const runtimeDir = process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid?.() ?? 1000}`;

function which(name, extra = []) {
  const dirs = [...(process.env.PATH || '').split(':'), ...extra, '/usr/local/bin', '/usr/bin'].filter(Boolean);
  for (const dir of dirs) {
    const file = path.join(dir, name);
    try { fs.accessSync(file, fs.constants.X_OK); if (fs.statSync(file).isFile()) return file; } catch {}
  }
  return '';
}

function sandboxAvailable() {
  return process.platform === 'linux' && process.env.STILL_SANDBOX !== '0'
    && Boolean(which('bwrap')) && Boolean(which('xdg-dbus-proxy'));
}

function xdgDir(name, fallback) {
  try {
    const text = fs.readFileSync(path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'user-dirs.dirs'), 'utf8');
    const value = text.match(new RegExp(`^XDG_${name}_DIR="(.*)"$`, 'm'))?.[1];
    if (value) return value.replace('$HOME', home);
  } catch {}
  return path.join(home, fallback);
}

// ------------------------------------------------------------ host broker

const agentBin = [path.join(home, '.local', 'bin'), path.join(home, '.t3', 'bin')];
const ACP_ARGS = { gemini: ['--experimental-acp'], opencode: ['acp'], qwen: ['--experimental-acp'] };
const PASSWORD_HELPERS = ['/usr/bin/unix_chkpwd', '/usr/sbin/unix_chkpwd', '/sbin/unix_chkpwd'];

// Which programs the broker runs, and with what. Returns the full path on
// this computer, or '' to refuse.
function allowedCommand(command, args) {
  const name = path.basename(String(command || ''));
  const same = (a, b) => a.length === b.length && a.every((item, i) => item === b[i]);
  if (name === 'still' && ['acp', 'mcp'].includes(args[0])) return which('still', agentBin);
  // Settings' Updates group (update.js); never apply or install from inside.
  if (name === 'still' && args[0] === 'update' && args.length <= 3
      && (['status', 'check', 'download', 'restart', 'rollback', 'unrollback'].includes(args[1]) && args.length === 2
        || args[1] === 'auto' && ['on', 'off'].includes(args[2]))) return which('still', agentBin);
  if (name === 't3') return which('t3', agentBin);
  if (ACP_ARGS[name] && same(args, ACP_ARGS[name])) return which(name, agentBin);
  if (name === 'tailscale' && ['serve', 'status'].includes(args[0])) return which('tailscale');
  if (name === 'unix_chkpwd' && same(args, [os.userInfo().username, 'nonull'])) return PASSWORD_HELPERS.find((file) => fs.existsSync(file)) || '';
  if (['kbuildsycoca6', 'kbuildsycoca5'].includes(name) && !args.length) return which(name);
  return '';
}

const READABLE = () => [
  path.join(process.env.T3CODE_HOME || path.join(home, '.t3'), 'userdata', 'server-runtime.json'),
  path.join(process.env.T3CODE_HOME || path.join(home, '.t3'), 'userdata', 'client-settings.json'),
  path.join(home, '.config', 'GridUI Desktop', 'data', 'settings.json')
];

// Points still.desktop at the icon for the current look. The icons sit in
// Still's own data folder, which the sandbox can write.

// Frames: one type byte, a 4-byte big-endian length, then the bytes.
// From the sandbox: i stdin, e stdin closed, k signal. To it: o stdout,
// r stderr, x exit code, f refusal or failure.
function frame(type, payload = Buffer.alloc(0)) {
  const head = Buffer.alloc(5);
  head.write(type, 0, 'latin1');
  head.writeUInt32BE(payload.length, 1);
  return Buffer.concat([head, payload]);
}
const exitFrame = (code) => { const b = Buffer.alloc(4); b.writeInt32BE(code); return frame('x', b); };

function serveConnection(socket) {
  let buffer = Buffer.alloc(0);
  let request = null;
  let child = null;
  const fail = (message) => { socket.end(Buffer.concat([frame('f', Buffer.from(message)), exitFrame(126)])); };
  socket.on('error', () => {});
  socket.on('close', () => { if (child && child.exitCode === null) child.kill('SIGTERM'); });
  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    if (!request) {
      const end = buffer.indexOf(10);
      if (end < 0) { if (buffer.length > 65536) socket.destroy(); return; }
      try { request = JSON.parse(buffer.subarray(0, end).toString('utf8')); } catch { socket.destroy(); return; }
      buffer = buffer.subarray(end + 1);
      start();
      if (!child) return;
    }
    while (buffer.length >= 5) {
      const length = buffer.readUInt32BE(1);
      if (buffer.length < 5 + length) break;
      const type = String.fromCharCode(buffer[0]);
      const payload = buffer.subarray(5, 5 + length);
      buffer = buffer.subarray(5 + length);
      if (!child) continue;
      if (type === 'i') child.stdin.write(payload);
      else if (type === 'e') child.stdin.end();
      else if (type === 'k') { try { child.kill(payload.toString() === 'KILL' ? 'SIGKILL' : 'SIGTERM'); } catch {} }
    }
  });

  function start() {
    const op = request?.op;
    try {
      if (op === 'read') {
        const file = path.resolve(String(request.path || ''));
        if (!READABLE().includes(file)) return fail('not readable from the sandbox');
        let data;
        try { data = fs.readFileSync(file); } catch { return socket.end(exitFrame(1)); }
        return socket.end(Buffer.concat([frame('o', data), exitFrame(0)]));
      }
      if (op === 'icon') { setAppIcon(String(request.look)); return socket.end(exitFrame(0)); }
      // Always this build's own files: devices.js for Settings' Devices group,
      // which knows a fixed list of calls to the sync service, and quiet.js,
      // which says yes or no (Do Not Disturb) and hears nothing.
      const own = op === 'devices' || op === 'quiet';
      if (op !== 'run' && !own) return fail('unknown request');
      const args = own ? [path.join(__dirname, 'launcher.js'), op] : Array.isArray(request.args) ? request.args.map(String) : [];
      const command = own ? process.execPath : allowedCommand(request.command, args);
      if (!command) return fail(`not allowed outside the sandbox: ${path.basename(String(request.command || ''))}`);
      // Agents and helpers start in the home folder or Still's chat folder,
      // never anywhere the sandbox names.
      const chat = path.join(home, '.local', 'share', 'still', 'chat');
      const cwd = request.cwd === chat ? chat : home;
      const env = { ...process.env };
      for (const [key, value] of Object.entries(own ? {} : request.env || {})) {
        if (/^(STILL_AGENT_|STILL_HOST_|ANTHROPIC_|OPENAI_|T3)/.test(key) || key === 'STILL_AGENT_DIR') env[key] = String(value);
      }
      child = spawn(command, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
      child.stdout.on('data', (data) => socket.write(frame('o', data)));
      child.stderr.on('data', (data) => socket.write(frame('r', data)));
      child.stdin.on('error', () => {});
      child.on('error', (error) => fail(error.message));
      child.on('close', (code, signal) => socket.end(exitFrame(code ?? (signal ? 128 + (os.constants.signals[signal] || 15) : 1))));
    } catch (error) {
      fail(error.message);
    }
  }
}

function startBroker(socketPath) {
  try { fs.rmSync(socketPath, { force: true }); } catch {}
  const server = net.createServer(serveConnection);
  server.listen(socketPath);
  fs.chmodSync(socketPath, 0o600);
  return server;
}

// ------------------------------------------------------------ D-Bus proxy

const BUS_NAMES = [
  '--talk=org.freedesktop.portal.Desktop',
  '--talk=org.freedesktop.portal.Documents',
  '--talk=org.freedesktop.portal.FileTransfer',
  '--talk=org.freedesktop.Notifications',
  '--talk=org.freedesktop.FileManager1',
  '--talk=org.freedesktop.ScreenSaver',
  '--talk=org.freedesktop.secrets',
  '--talk=org.kde.StatusNotifierWatcher',
  '--own=org.mozilla.still.*',
  '--own=org.mozilla.firefox.*',
  '--own=org.mpris.MediaPlayer2.firefox.*',
  '--own=org.mpris.MediaPlayer2.still.*'
];

function flatpakInfo(dir) {
  const file = path.join(dir, 'flatpak-info');
  const instance = String(crypto.randomInt(1e9));
  fs.writeFileSync(file, `[Application]\nname=${APP_ID}\nruntime=runtime/org.freedesktop.Platform/x86_64/still\n\n[Instance]\ninstance-id=${instance}\n`);
  return { file, instance };
}

// The portals check a sandboxed app's instance against
// $XDG_RUNTIME_DIR/.flatpak/<instance>/bwrapinfo.json, as Flatpak writes it.
async function startDbusProxy(dir, { file: info, instance }) {
  const address = process.env.DBUS_SESSION_BUS_ADDRESS || `unix:path=${runtimeDir}/bus`;
  const socket = path.join(dir, 'bus');
  fs.rmSync(socket, { force: true });
  const links = [];
  for (const link of ['bin', 'lib', 'lib64', 'sbin']) {
    try { links.push('--symlink', fs.readlinkSync(`/${link}`), `/${link}`); } catch {}
  }
  const proxy = spawn(which('bwrap'), [
    '--tmpfs', '/', '--ro-bind', '/usr', '/usr', ...links, '--ro-bind', '/etc', '/etc', '--proc', '/proc', '--dev', '/dev',
    '--bind', runtimeDir, runtimeDir, '--ro-bind', info, '/.flatpak-info', '--die-with-parent', '--info-fd', '3', '--',
    which('xdg-dbus-proxy'), address, socket, '--filter', ...BUS_NAMES
  ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe'] });
  const instanceDir = path.join(runtimeDir, '.flatpak', instance);
  fs.mkdirSync(instanceDir, { recursive: true, mode: 0o700 });
  let bwrapInfo = '';
  proxy.stdio[3].on('data', (chunk) => {
    bwrapInfo += chunk;
    try { JSON.parse(bwrapInfo); fs.writeFileSync(path.join(instanceDir, 'bwrapinfo.json'), bwrapInfo); } catch {}
  });
  fs.copyFileSync(info, path.join(instanceDir, 'info'));
  const end = Date.now() + 5000;
  while (!fs.existsSync(socket)) {
    if (proxy.exitCode !== null || Date.now() > end) throw new Error('The desktop bus proxy did not start.');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  while (!fs.existsSync(path.join(instanceDir, 'bwrapinfo.json')) && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 20));
  return { proxy, socket, instanceDir };
}

// ------------------------------------------------------------ bubblewrap

function bwrapArgs({ runtime, profile, dataRoot, bus, broker, docs, config, extraBinds = [], env = {} }) {
  const args = ['--die-with-parent', '--new-session', '--unshare-pid', '--unshare-ipc', '--unshare-uts', '--unshare-cgroup-try'];
  const ro = (source, target = source) => { if (fs.existsSync(source)) args.push('--ro-bind', source, target); };
  const rw = (source, target = source) => { if (fs.existsSync(source)) args.push('--bind', source, target); };
  const dev = (source) => { if (fs.existsSync(source)) args.push('--dev-bind', source, source); };

  // The system, read only. /etc carries Firefox's system policies
  // (/etc/firefox/policies), so they still apply inside.
  ro('/usr');
  for (const link of ['bin', 'lib', 'lib64', 'sbin']) {
    const target = `/${link}`;
    try { const real = fs.readlinkSync(target); args.push('--symlink', real, target); } catch { ro(target); }
  }
  ro('/etc');
  ro('/opt');
  args.push('--proc', '/proc', '--dev', '/dev', '--tmpfs', '/dev/shm', '--ro-bind', '/sys', '/sys');
  args.push('--tmpfs', '/tmp', '--tmpfs', '/var', '--dir', '/var/tmp', '--tmpfs', '/run');
  ro('/var/cache/fontconfig');
  ro('/var/lib/dbus');
  ro('/run/systemd/resolve');
  ro('/run/NetworkManager');

  // Graphics, camera and microphone devices. Firefox asks before a site
  // may use the camera or microphone.
  dev('/dev/dri');
  for (const name of fs.readdirSync('/dev')) {
    if (/^nvidia/.test(name) || /^video\d+$/.test(name) || /^media\d+$/.test(name)) dev(`/dev/${name}`);
  }

  // The session: display, sound, the filtered bus, the agent socket and
  // the files the portals hand over. No X11, so no other window's input.
  args.push('--dir', runtimeDir, '--chmod', '0700', runtimeDir);
  const display = process.env.WAYLAND_DISPLAY || 'wayland-0';
  rw(path.isAbsolute(display) ? display : path.join(runtimeDir, display));
  rw(path.join(runtimeDir, 'pipewire-0'));
  rw(path.join(runtimeDir, 'pulse', 'native'));
  args.push('--bind', bus, path.join(runtimeDir, 'bus'));
  args.push('--bind', broker, path.join(runtimeDir, 'still-host.sock'));
  // Only Still's own folder in still/: beside it lies the socket of the sync
  // service all Still apps share, which is asked through the broker alone.
  const agents = path.join(runtimeDir, 'still', 'browser');
  fs.mkdirSync(agents, { recursive: true, mode: 0o700 });
  rw(agents);
  if (docs && fs.existsSync(docs)) args.push('--bind', docs, path.join(runtimeDir, 'doc'));

  // Home: empty, apart from what Still needs.
  args.push('--tmpfs', home);
  // Still's own data: the profile, side chat folder and app icons. The
  // Firefox runtime is read only, so nothing inside can change Still itself.
  for (const name of ['chat', 'icons']) fs.mkdirSync(path.join(dataRoot, name), { recursive: true });
  const packs = path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local/share'), 'still/packs');
  fs.mkdirSync(packs, { recursive: true });
  rw(packs);
  rw(path.join(dataRoot, 'chat'));
  rw(path.join(dataRoot, 'icons'));
  // The phone app that sync offers for download.
  ro(path.join(dataRoot, 'android'));
  ro(runtime);
  // The one file in it that Still writes: what the start page needs to know
  // (language, search address, summary server). It lies in this run's own
  // folder, made new by the launcher on every start and never in a folder
  // Still can write to, where a link could point the mount somewhere else.
  const local = path.join(runtime, 'still-chrome', 'extension', LOCAL_CONFIG);
  if (config && fs.existsSync(local)) rw(config, local);
  rw(profile);
  const downloads = xdgDir('DOWNLOAD', 'Downloads');
  fs.mkdirSync(downloads, { recursive: true });
  rw(downloads);
  // Personal folders, read only, so uploads and drag and drop just work.
  for (const [name, fallback] of [['DESKTOP', 'Desktop'], ['DOCUMENTS', 'Documents'], ['PICTURES', 'Pictures'], ['VIDEOS', 'Videos'], ['MUSIC', 'Music']]) {
    const dir = xdgDir(name, fallback);
    if (dir !== home) ro(dir);
  }
  // Look and feel.
  for (const item of ['.config/fontconfig', '.local/share/fonts', '.fonts', '.icons', '.local/share/icons', '.config/gtk-3.0',
    '.config/gtk-4.0', '.config/kdeglobals', '.config/user-dirs.dirs', '.config/mimeapps.list', '.local/share/mime', '.XCompose']) {
    ro(path.join(home, item));
  }
  // T3's provider list for the side chat (names, models; no messages).
  ro(path.join(process.env.T3CODE_HOME || path.join(home, '.t3'), 'caches'));
  // Graphics shader caches stay between starts.
  const cache = path.join(dataRoot, 'sandbox-cache');
  fs.mkdirSync(cache, { recursive: true });
  args.push('--bind', cache, path.join(home, '.cache'));
  for (const [source, target, mode] of extraBinds) args.push(mode === 'rw' ? '--bind' : '--ro-bind', source, target);

  args.push('--unsetenv', 'DISPLAY', '--unsetenv', 'XAUTHORITY', '--unsetenv', 'SSH_AUTH_SOCK', '--unsetenv', 'GPG_AGENT_INFO');
  args.push('--setenv', 'DBUS_SESSION_BUS_ADDRESS', `unix:path=${path.join(runtimeDir, 'bus')}`);
  args.push('--setenv', 'STILL_HOST_SOCKET', path.join(runtimeDir, 'still-host.sock'));
  args.push('--setenv', 'STILL_HOST_COMMANDS', hostCommands().join(','));
  args.push('--setenv', 'GTK_USE_PORTAL', '1', '--setenv', 'NO_AT_BRIDGE', '1');
  // For Firefox alone, not for bubblewrap itself (raw-mouse.js).
  for (const [name, value] of Object.entries(env)) args.push('--setenv', name, value);
  args.push('--chdir', runtime);
  return args;
}

// ------------------------------------------------------------ system calls

// A seccomp filter over everything in the sandbox, like the one Android puts
// on every app: kernel features that exploits use to break out of a
// compromised browser, and that Firefox never needs, are refused. Firefox's
// own, stricter filters for page processes still apply on top.
const SECCOMP = {
  // x86_64 numbers. io_uring answers "not supported", so callers fall back.
  enosys: { io_uring_setup: 425, io_uring_enter: 426, io_uring_register: 427 },
  eperm: {
    userfaultfd: 323, bpf: 321, perf_event_open: 298,
    add_key: 248, request_key: 249, keyctl: 250,
    kexec_load: 246, kexec_file_load: 320, init_module: 175, finit_module: 313, delete_module: 176,
    reboot: 169, swapon: 167, swapoff: 168, acct: 163, quotactl: 179, quotactl_fd: 443,
    syslog: 103, uselib: 134, lookup_dcookie: 212, open_by_handle_at: 304
  },
  // ioctl requests that type into a terminal (TIOCSTI) or reach the console.
  ioctl: 16,
  ioctlDenied: [0x5412, 0x541c]
};

function seccompFilter() {
  if (process.platform !== 'linux' || process.arch !== 'x64') return null;
  const LD_ABS = 0x20; const JEQ = 0x15; const JGE = 0x35; const RET = 0x06;
  const ALLOW = 0x7fff0000;
  const errno = (code) => 0x00050000 | code;
  const program = [];
  const op = (code, k, jt = 0, jf = 0) => program.push({ code, jt, jf, k });
  // Jumps to the shared answers at the end are patched once their place is known.
  const toEperm = []; const toEnosys = [];
  op(LD_ABS, 4); // arch
  op(JEQ, 0xc000003e, 1, 0);
  op(RET, errno(1)); // 32-bit calls into a 64-bit process
  op(LD_ABS, 0); // syscall number
  toEperm.push(program.length); op(JGE, 0x40000000); // x32
  for (const nr of Object.values(SECCOMP.enosys)) { toEnosys.push(program.length); op(JEQ, nr); }
  for (const nr of Object.values(SECCOMP.eperm)) { toEperm.push(program.length); op(JEQ, nr); }
  op(JEQ, SECCOMP.ioctl, 1, 0);
  op(RET, ALLOW);
  op(LD_ABS, 24); // ioctl request, low 32 bits of args[1]
  for (const request of SECCOMP.ioctlDenied) { toEperm.push(program.length); op(JEQ, request); }
  op(RET, ALLOW);
  const eperm = program.length; op(RET, errno(1));
  const enosys = program.length; op(RET, errno(38));
  for (const index of toEperm) program[index].jt = eperm - index - 1;
  for (const index of toEnosys) program[index].jt = enosys - index - 1;
  const buffer = Buffer.alloc(program.length * 8);
  program.forEach((item, index) => {
    if (item.jt > 255 || item.jf > 255) throw new Error('seccomp jump too far');
    buffer.writeUInt16LE(item.code, index * 8);
    buffer.writeUInt8(item.jt, index * 8 + 2);
    buffer.writeUInt8(item.jf, index * 8 + 3);
    buffer.writeUInt32LE(item.k >>> 0, index * 8 + 4);
  });
  return buffer;
}

// Which side-chat programs exist on the computer (the sandbox cannot look).
function hostCommands() {
  return ['still', 't3', 'codex', 'claude', 'gemini', 'opencode', 'qwen', 'tailscale', 'kbuildsycoca6', 'kbuildsycoca5']
    .filter((name) => which(name, agentBin));
}

// Starts the helpers and returns what launch needs: the command line to run
// Firefox inside the sandbox, and a cleanup function.
// Run folders of launchers that are gone (killed before they could clean up).
function removeStale() {
  for (const name of fs.readdirSync(runtimeDir)) {
    if (!name.startsWith('still-sandbox-')) continue;
    const dir = path.join(runtimeDir, name);
    let pid = 0;
    try { pid = Number(fs.readFileSync(path.join(dir, 'pid'), 'utf8')); } catch {}
    let alive = false;
    try { if (pid) { process.kill(pid, 0); alive = true; } } catch (error) { alive = error.code === 'EPERM'; }
    if (alive) continue;
    let instance = '';
    try { instance = fs.readFileSync(path.join(dir, 'flatpak-info'), 'utf8').match(/instance-id=(\d+)/)?.[1] || ''; } catch {}
    if (instance) fs.rmSync(path.join(runtimeDir, '.flatpak', instance), { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function prepare({ runtime, profile, dataRoot, extraBinds, env }) {
  try { removeStale(); } catch {}
  const run = fs.mkdtempSync(path.join(runtimeDir, 'still-sandbox-'));
  fs.chmodSync(run, 0o700);
  fs.writeFileSync(path.join(run, 'pid'), String(process.pid));
  const info = flatpakInfo(run);
  const { proxy, socket: bus, instanceDir } = await startDbusProxy(run, info);
  const broker = path.join(run, 'host.sock');
  const server = startBroker(broker);
  const docs = path.join(runtimeDir, 'doc', 'by-app', APP_ID);
  const config = path.join(run, LOCAL_CONFIG);
  fs.writeFileSync(config, '{}', { mode: 0o600 });
  const args = bwrapArgs({ runtime, profile, dataRoot, bus, broker, docs: fs.existsSync(docs) ? docs : '', config, extraBinds, env });
  // bubblewrap reads the filter from file descriptor 3 (see stdio below).
  const filter = process.env.STILL_SECCOMP === '0' ? null : seccompFilter();
  let filterFd = null;
  if (filter) {
    const file = path.join(run, 'seccomp.bpf');
    fs.writeFileSync(file, filter, { mode: 0o600 });
    filterFd = fs.openSync(file, 'r');
    args.unshift('--seccomp', '3');
  }
  return {
    command: which('bwrap'),
    args,
    // Standard streams for spawn, with the filter as descriptor 3.
    stdio(base = 'inherit') {
      const streams = Array.isArray(base) ? base.slice(0, 3) : [base, base, base];
      return filterFd === null ? streams : [...streams, filterFd];
    },
    cleanup() {
      try { if (filterFd !== null) fs.closeSync(filterFd); } catch {}
      filterFd = null;
      try { server.close(); } catch {}
      try { proxy.kill(); } catch {}
      try { fs.rmSync(run, { recursive: true, force: true }); } catch {}
      try { fs.rmSync(instanceDir, { recursive: true, force: true }); } catch {}
    }
  };
}

module.exports = { sandboxAvailable, prepare, allowedCommand, seccompFilter, APP_ID };

if (require.main === module) {
  // `node firefox/sandbox.js check`: can this computer run Still sandboxed?
  const ok = sandboxAvailable();
  const userns = spawnSync(which('bwrap') || 'false', ['--ro-bind', '/', '/', '--unshare-user', 'true']).status === 0;
  console.log(`bubblewrap and dbus proxy: ${ok ? 'yes' : 'no'}; nested user namespaces: ${userns ? 'yes' : 'no'}`);
}

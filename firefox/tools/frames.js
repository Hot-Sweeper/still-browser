// What a person really sees, picture by picture: a screen of its own (Xvfb),
// where the browser paints its window as on any desktop, and a recorder that
// reads that screen 60 times a second. A picture taken through the browser
// itself (Marionette) asks the page to draw at once and shows things that
// never reach a screen, so a flash can only be judged here.
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The recorder keeps every eighth point of the screen, each as it is (no mixing).
const STEP = 8, FPS = 60;

// The screen is white until the browser's window covers it, so an empty window shows as well.
async function screen({ width = 1280, height = 800 } = {}) {
  const run = fs.mkdtempSync(path.join(os.tmpdir(), 'still-run-'));
  fs.chmodSync(run, 0o700);
  const x = spawn('Xvfb', ['-displayfd', '3', '-screen', '0', `${width}x${height}x24`, '-wr', '-noreset', '-nolisten', 'tcp'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe'] });
  const number = await new Promise((resolve, reject) => {
    x.once('error', () => reject(new Error('This check needs Xvfb (xorg-server-xvfb) and ffmpeg')));
    x.once('exit', () => reject(new Error('Xvfb did not start')));
    x.stdio[3].once('data', (bytes) => resolve(String(bytes).trim()));
  });
  const display = `:${number}`, w = Math.ceil(width / STEP), h = Math.ceil(height / STEP), size = w * h * 3;
  // slow: the share of one core all of the browser's processes get together, as on a busy or an old computer.
  const wrap = ({ slow = 0 } = {}) => {
    const scope = slow && spawnSync('systemd-run', ['--user', '--scope', '-q', 'true']).status === 0
      ? ['systemd-run', '--user', '--scope', '-q', '-p', `CPUQuota=${slow}%`] : [];
    if (slow && !scope.length) console.warn('No systemd for this user: the browser runs at full speed');
    return [...scope, 'env', '-u', 'WAYLAND_DISPLAY', '-u', 'WAYLAND_SOCKET', `DISPLAY=${display}`, 'GDK_BACKEND=x11', 'MOZ_ENABLE_WAYLAND=0',
      `XDG_RUNTIME_DIR=${run}`, 'DBUS_SESSION_BUS_ADDRESS=disabled:', 'LIBGL_ALWAYS_SOFTWARE=1'];
  };
  function record() {
    const child = spawn('ffmpeg', ['-loglevel', 'fatal', '-f', 'x11grab', '-draw_mouse', '0', '-framerate', String(FPS), '-video_size', `${width}x${height}`, '-i', display,
      '-vf', `scale=${w}:${h}:flags=neighbor,format=rgb24`, '-fps_mode', 'passthrough', '-f', 'rawvideo', '-'], { stdio: ['pipe', 'pipe', 'inherit'] });
    const frames = [], started = Date.now();
    let rest = Buffer.alloc(0), last = null;
    const ended = new Promise((resolve) => child.once('close', resolve));
    child.stdin.on('error', () => {}); // it had ended by itself
    child.stdout.on('data', (bytes) => {
      rest = Buffer.concat([rest, bytes]);
      while (rest.length >= size) {
        const pixels = Buffer.from(rest.subarray(0, size));
        rest = rest.subarray(size);
        // Only what changed: the same picture again says nothing new.
        if (!last || !last.equals(pixels)) frames.push({ at: Date.now() - started, pixels });
        last = pixels;
      }
    });
    return { frames, now: () => Date.now() - started, async stop() { child.stdin.end('q'); await ended; return frames; } };
  }
  /** The recorded pictures side by side, for a person to look at. */
  function sheet(frames, file, { most = 24 } = {}) {
    const some = frames.slice(0, most), columns = Math.min(4, some.length), rows = Math.ceil(some.length / columns), gap = 2;
    const W = columns * (w + gap), H = rows * (h + gap), out = Buffer.alloc(W * H * 3, 128);
    some.forEach(({ pixels }, i) => {
      const x0 = (i % columns) * (w + gap), y0 = Math.floor(i / columns) * (h + gap);
      for (let y = 0; y < h; y++) pixels.copy(out, ((y0 + y) * W + x0) * 3, y * w * 3, (y + 1) * w * 3);
    });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const made = spawnSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${W}x${H}`, '-i', '-', '-vf', 'scale=iw*2:ih*2:flags=neighbor', '-frames:v', '1', '-update', '1', file], { input: out });
    if (made.status) throw new Error(String(made.stderr));
  }
  return {
    display, width: w, height: h, wrap, record, sheet,
    async stop() {
      x.removeAllListeners('exit');
      if (x.exitCode === null) { x.kill('SIGTERM'); await new Promise((resolve) => x.once('exit', resolve)); }
      for (let i = 0; i < 4; i++) { try { fs.rmSync(run, { recursive: true, force: true }); break; } catch { await wait(300); } }
    }
  };
}
module.exports = { screen, STEP };

// The watch over the processes pack modules run in (slot-guard-firefox.sys.mjs,
// read that first). It has a thread of its own, because a module may give the
// browser's own thread so much to do that nothing there runs on time. It looks
// at each process a few times a second and ends it with SIGKILL when it
//
//   - uses more memory than it may,
//   - makes the browser's own process grow or stall while it works,
//   - never rests.
//
// Linux only: /proc and libc. Without them no module starts.
"use strict";
/* global ctypes */
const libc = ctypes.open("libc.so.6");
const Limits = new ctypes.StructType("rlimit", [{ cur: ctypes.uint64_t }, { max: ctypes.uint64_t }]);
const prlimit = libc.declare("prlimit", ctypes.default_abi, ctypes.int, ctypes.int, ctypes.int, Limits.ptr, Limits.ptr);
const kill = libc.declare("kill", ctypes.default_abi, ctypes.int, ctypes.int, ctypes.int);
const openFile = libc.declare("open", ctypes.default_abi, ctypes.int, ctypes.char.ptr, ctypes.int);
const readFile = libc.declare("read", ctypes.default_abi, ctypes.ssize_t, ctypes.int, ctypes.char.ptr, ctypes.size_t);
const closeFile = libc.declare("close", ctypes.default_abi, ctypes.int, ctypes.int);
const RLIMIT_DATA = 2, RLIMIT_AS = 9, SIGKILL = 9, O_CLOEXEC = 0o2000000, PAGE = 4096;

function text(path) {
  const file = openFile(path, O_CLOEXEC);
  if (file < 0) return "";
  const buffer = ctypes.char.array(2048)();
  const got = Number(readFile(file, buffer.addressOfElement(0), 2047));
  closeFile(file);
  return got > 0 ? buffer.readStringReplaceMalformed() : "";
}
/** { mapped, resident, ticks, born } of a process, or null when it is gone. */
function look(pid) {
  const memory = text(`/proc/${pid}/statm`).split(" "), stat = text(`/proc/${pid}/stat`);
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  const out = { mapped: Number(memory[0]) * PAGE, resident: Number(memory[1]) * PAGE, ticks: Number(fields[11]) + Number(fields[12]), born: fields[19] };
  return out.mapped > 0 && out.resident >= 0 && out.ticks >= 0 && fields[0] !== "Z" ? out : null;
}
const bound = (pid, what, bytes) => { const want = new Limits(bytes, bytes); return prlimit(pid, what, want.address(), null) === 0; };

const watched = new Map(); // context id -> { pid, born, ticks, busy, worked }
let limits = null, timer = 0, asked = 0;
const grown = [];

function finish(id, one, why) {
  watched.delete(id);
  // The same process as at the start, not another one with its number.
  if (look(one.pid)?.born === one.born) kill(one.pid, SIGKILL);
  postMessage({ id, why });
}
function round() {
  const now = Date.now(), each = limits.look, own = look("self");
  if (own) grown.push(own.resident);
  if (grown.length > 5000 / each) grown.shift();
  const more = own ? own.resident - Math.min(...grown) : Infinity;
  const late = asked && now - asked > limits.stall;
  for (const [id, one] of [...watched]) {
    const seen = look(one.pid);
    if (!seen) continue; // over: the browser hears that from Firefox
    const share = (seen.ticks - one.ticks) * 10 / Math.max(each, now - one.at);
    one.ticks = seen.ticks;
    one.at = now;
    if (share > 0.3) one.worked = now;
    one.busy = share > 0.85 ? one.busy + each : 0;
    const works = now - one.worked < 5000;
    if (seen.resident > limits.resident || works && more > limits.browser) finish(id, one, "whyMemory");
    else if (one.busy >= limits.busy || works && late) finish(id, one, "whyBusy");
  }
  if (!asked) { asked = now; postMessage({ ask: true }); }
}
onmessage = ({ data }) => {
  if (data.here) { asked = 0; return; }
  if (data.limits) { limits = data.limits; return; }
  if (data.watch) {
    const { id, pid } = data.watch;
    const seen = look(pid);
    const good = seen && bound(pid, RLIMIT_DATA, limits.data) && bound(pid, RLIMIT_AS, seen.mapped + limits.room);
    if (good) watched.set(id, { pid, born: seen.born, ticks: seen.ticks, at: Date.now(), busy: 0, worked: 0 });
    postMessage({ id, watching: Boolean(good) });
  }
  if (data.forget) watched.delete(data.forget);
  if (watched.size && !timer) { grown.length = 0; asked = 0; timer = setInterval(round, limits.look); }
  if (!watched.size && timer) { clearInterval(timer); timer = 0; }
};

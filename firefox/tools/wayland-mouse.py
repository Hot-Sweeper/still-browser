#!/usr/bin/env python3
"""Stands between a browser and the check's own KWin (check-raw-mouse.js):
passes everything on, and adds relative pointer movements whose accelerated
and raw values the check chose. A second connection moves and clicks KWin's
pointer. Never used outside the check's own desktop.

    wayland-mouse.py <KWin's socket> <socket for the browser>

One JSON command per line on stdin, one answer per line on stdout:
  {"move": [x, y]}  {"click": true}
  {"feed": [[dx, dy, raw_x, raw_y], ...], "every": seconds}   in 1/256 pixels
"""
import array, json, os, select, socket, struct, sys, threading, time

REAL, OURS = sys.argv[1], sys.argv[2]
lock = threading.RLock()
pointers = []  # (connection, object id), the newest last


def text(value):
    raw = value.encode() + b"\0"
    return struct.pack("<I", len(raw)) + raw + b"\0" * (-len(raw) % 4)


def message(obj, opcode, body=b""):
    return struct.pack("<II", obj, (len(body) + 8) << 16 | opcode) + body


def split(data):
    """The whole messages at the start of data, and what is left."""
    out, at = [], 0
    while len(data) - at >= 8:
        obj, word = struct.unpack_from("<II", data, at)
        size = word >> 16
        if len(data) - at < size:
            break
        out.append((obj, word & 0xFFFF, data[at + 8:at + size]))
        at += size
    return out, at


class Connection:
    def __init__(self, browser):
        self.browser = browser
        self.kwin = socket.socket(socket.AF_UNIX)
        self.kwin.connect(REAL)
        self.registries, self.managers = set(), set()
        threading.Thread(target=self.run, daemon=True).start()

    def watch(self, messages):
        for obj, opcode, body in messages:
            if obj == 1 and opcode == 1:
                self.registries.add(struct.unpack_from("<I", body)[0])
            elif obj in self.registries and opcode == 0:
                size = struct.unpack_from("<I", body, 4)[0]
                if body[8:8 + size - 1] == b"zwp_relative_pointer_manager_v1":
                    self.managers.add(struct.unpack_from("<I", body, len(body) - 4)[0])
            elif obj in self.managers and opcode == 1:
                pointers.append((self, struct.unpack_from("<I", body)[0]))
            elif (self, obj) in pointers and opcode == 0:
                pointers.remove((self, obj))

    def run(self):
        ends = {self.browser: self.kwin, self.kwin: self.browser}
        held = {end: b"" for end in ends}
        fds = {end: [] for end in ends}
        while True:
            for end in select.select(list(ends), [], [])[0]:
                try:
                    data, extra, _, _ = end.recvmsg(65536, socket.CMSG_SPACE(28 * 4))
                except OSError:
                    data, extra = b"", []
                if not data:
                    with lock:
                        pointers[:] = [p for p in pointers if p[0] is not self]
                    self.browser.close(), self.kwin.close()
                    return
                for level, kind, raw in extra:
                    if level == socket.SOL_SOCKET and kind == socket.SCM_RIGHTS:
                        got = array.array("i")
                        got.frombytes(raw[:len(raw) - len(raw) % 4])
                        fds[end].extend(got)
                with lock:
                    held[end] += data
                    messages, at = split(held[end])
                    if not at:
                        continue
                    if end is self.browser:
                        self.watch(messages)
                    self.send(ends[end], held[end][:at], fds[end])
                    held[end], fds[end] = held[end][at:], []

    @staticmethod
    def send(end, data, fds=()):
        extra = [(socket.SOL_SOCKET, socket.SCM_RIGHTS, array.array("i", fds))] if fds else []
        try:
            sent = end.sendmsg([data], extra)
            if sent < len(data):
                end.sendall(data[sent:])
        except OSError:
            pass
        for fd in fds:
            os.close(fd)


class Hand:
    """KWin's own pointer, moved through org_kde_kwin_fake_input."""

    def __init__(self):
        self.end = socket.socket(socket.AF_UNIX)
        self.end.connect(REAL)
        self.end.sendall(message(1, 1, struct.pack("<I", 2)) + message(1, 0, struct.pack("<I", 3)))
        data, name = b"", None
        while True:
            data += self.end.recv(65536)
            messages, at = split(data)
            data = data[at:]
            for obj, opcode, body in messages:
                if obj == 2 and opcode == 0 and b"org_kde_kwin_fake_input\0" in body:
                    name = struct.unpack_from("<I", body)[0]
            if any(obj == 3 for obj, _, _ in messages):
                break
        if name is None:
            raise SystemExit("KWin offers no org_kde_kwin_fake_input")
        self.end.sendall(message(2, 0, struct.pack("<I", name) + text("org_kde_kwin_fake_input") + struct.pack("<II", 4, 4))
                         + message(4, 0, text("still check") + text("raw mouse check")))

    def move(self, x, y):
        self.end.sendall(message(4, 9, struct.pack("<ii", int(x * 256), int(y * 256))))

    def click(self):
        for state in (1, 0):
            self.end.sendall(message(4, 2, struct.pack("<II", 0x110, state)))
            time.sleep(0.05)


def feed(events, every):
    start = time.monotonic()
    for i, event in enumerate(events):
        with lock:
            if not pointers:
                return False
            connection, obj = pointers[-1]
            now = time.monotonic_ns() // 1000
            Connection.send(connection.browser, message(obj, 0, struct.pack("<IIiiii", now >> 32, now & 0xFFFFFFFF, *event)))
        time.sleep(max(0, start + (i + 1) * every - time.monotonic()))
    return True


server = socket.socket(socket.AF_UNIX)
server.bind(OURS)
server.listen(16)


def accept():
    while True:
        Connection(server.accept()[0])


threading.Thread(target=accept, daemon=True).start()
hand = Hand()
print(json.dumps("ready"), flush=True)
for line in sys.stdin:
    command = json.loads(line)
    answer = True
    if "move" in command:
        hand.move(*command["move"])
    if "click" in command:
        hand.click()
    if "feed" in command:
        answer = feed(command["feed"], command.get("every", 0.001))
    print(json.dumps(answer), flush=True)

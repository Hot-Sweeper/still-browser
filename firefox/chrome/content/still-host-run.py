#!/usr/bin/python3 -I
# Inside Still's sandbox: asks the launcher's host broker (firefox/sandbox.js)
# to run one allowed program on the computer, and passes its input, output
# and exit code through, so Still treats it like a program it started itself.
# Usage: still-host-run.py '<json request>'
import json, os, signal, socket, struct, sys, threading

def main():
    request = sys.argv[1].encode() + b"\n"
    sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    sock.connect(os.environ["STILL_HOST_SOCKET"])
    sock.sendall(request)
    lock = threading.Lock()

    def send(kind, payload=b""):
        with lock:
            try:
                sock.sendall(kind + struct.pack(">I", len(payload)) + payload)
            except OSError:
                pass

    def on_signal(number, _frame):
        send(b"k", b"KILL" if number == signal.SIGKILL else b"TERM")

    for number in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        signal.signal(number, on_signal)

    def pump_stdin():
        stdin = sys.stdin.buffer.raw
        while True:
            try:
                chunk = os.read(stdin.fileno(), 65536)
            except OSError:
                chunk = b""
            if not chunk:
                send(b"e")
                return
            send(b"i", chunk)

    threading.Thread(target=pump_stdin, daemon=True).start()

    out, err = sys.stdout.buffer, sys.stderr.buffer
    buffer = b""
    while True:
        chunk = sock.recv(65536)
        if not chunk:
            return 1
        buffer += chunk
        while len(buffer) >= 5:
            kind = buffer[:1]
            length = struct.unpack(">I", buffer[1:5])[0]
            if len(buffer) < 5 + length:
                break
            payload, buffer = buffer[5:5 + length], buffer[5 + length:]
            if kind == b"o":
                out.write(payload); out.flush()
            elif kind == b"r":
                err.write(payload); err.flush()
            elif kind == b"f":
                err.write(b"Still sandbox: " + payload + b"\n"); err.flush()
            elif kind == b"x":
                return struct.unpack(">i", payload)[0]

if __name__ == "__main__":
    try:
        code = main()
    except (OSError, KeyError) as error:
        sys.stderr.write(f"Still sandbox: host broker unreachable ({error})\n")
        code = 127
    sys.stdout.flush()
    os._exit(code)

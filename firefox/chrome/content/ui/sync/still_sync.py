"""Talking to the computer's sync service (service.mjs) from a Qt host in Python.

The same calls as client.mjs's syncHost, over the same unix socket
($XDG_RUNTIME_DIR/still/sync.sock, one JSON object per line). The page asks
through the host's bridge; the host answers with what the service says, or,
before the service runs, {"running": false, "installed": ..., "runtime": ...}.
'install' sets the service up (the first Connect) and starts it; that needs
node on this computer, and says so plainly when it is missing.

    host = SyncHost(kit=Path('ui/vendor/still'))
    host.call('status')                      # blocking, quick
    host.call_async('install', {}, done)     # done(result) from a worker thread
"""
import json
import os
import shutil
import socket
import subprocess
import threading
import time
from pathlib import Path

UNIT = 'still-sync.service'


def places(env=None):
    env = os.environ if env is None else env
    home = env.get('HOME') or str(Path.home())
    data = env.get('XDG_DATA_HOME') or os.path.join(home, '.local', 'share')
    runtime = env.get('XDG_RUNTIME_DIR') or f'/run/user/{os.getuid()}'
    config = env.get('XDG_CONFIG_HOME') or os.path.join(home, '.config')
    return {
        'sync': os.path.join(data, 'still', 'sync'),
        'socket': os.path.join(runtime, 'still', 'sync.sock'),
        'unit': os.path.join(config, 'systemd', 'user', UNIT),
    }


class SyncError(Exception):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


def call(name, args=None, sock_path=None, timeout=4.0):
    """One call over the socket. Raises SyncError('not-running') when nobody listens."""
    sock_path = sock_path or places()['socket']
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    s.settimeout(timeout)
    try:
        try:
            s.connect(sock_path)
        except (FileNotFoundError, ConnectionRefusedError):
            raise SyncError('not-running')
        s.sendall((json.dumps({'id': 1, 'call': name, 'args': args or {}}) + '\n').encode())
        buf = b''
        while b'\n' not in buf:
            chunk = s.recv(65536)
            if not chunk:
                raise SyncError('bad-answer')
            buf += chunk
            if len(buf) > 1 << 20:
                raise SyncError('bad-answer')
        msg = json.loads(buf.split(b'\n', 1)[0])
        if msg.get('ok'):
            return msg.get('result')
        raise SyncError(str(msg.get('error') or 'failed'))
    except socket.timeout:
        raise SyncError('timeout')
    finally:
        s.close()


class SyncHost:
    """What a Qt app exposes to its page. kit: the app's web kit copy (holding sync/service.mjs)."""

    def __init__(self, kit, runtime=None, env=None, sock_path=None, unit=None, can_install=True):
        self.kit = Path(kit)
        self.can_install = can_install  # False for fixtures and tests: never sets up the real service
        self.env = dict(os.environ if env is None else env)
        self.runtime = runtime if runtime is not None else shutil.which('node', path=self.env.get('PATH'))
        p = places(self.env)
        self.sock = sock_path or p['socket']
        self.unit = unit or p['unit']

    def _idle(self):
        return {'running': False, 'installed': os.path.exists(self.unit), 'runtime': bool(self.runtime)}

    def install(self):
        if not self.can_install:
            return self._idle()
        if not self.runtime:
            return {'running': False, 'installed': False, 'runtime': False}
        script = str(self.kit / 'sync' / 'service.mjs')
        r = subprocess.run([self.runtime, script, 'install', '--runtime', self.runtime],
                           env=self.env, capture_output=True, text=True, timeout=60)
        if r.returncode != 0:
            raise SyncError('install')
        for _ in range(40):  # the unit is starting: wait for its socket
            try:
                return call('status', {}, self.sock)
            except SyncError:
                time.sleep(0.15)
        return {'running': False, 'installed': True, 'runtime': True}

    def call(self, name, args=None):
        if name == 'install':
            return self.install()
        try:
            return call(name, args or {}, self.sock)
        except SyncError as e:
            if e.code != 'not-running':
                raise
            return self._idle()

    def call_async(self, name, args, done):
        """Runs the call on a worker thread; done({'ok': True, 'result': ...} or {'ok': False, 'error': code})."""
        def work():
            try:
                done({'ok': True, 'result': self.call(name, args)})
            except SyncError as e:
                done({'ok': False, 'error': e.code})
            except Exception:  # noqa: BLE001 - the page only needs to know it failed
                done({'ok': False, 'error': 'failed'})
        threading.Thread(target=work, daemon=True).start()

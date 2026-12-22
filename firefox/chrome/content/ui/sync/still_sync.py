"""Talking to the computer's sync service (service.mjs) from a Qt host in Python.

The same calls as client.mjs's syncHost, over the same unix socket
($XDG_RUNTIME_DIR/still/sync.sock, one JSON object per line). The page asks
through the host's bridge; the host answers with what the service says, or,
while the service does not run, {"running": false, "installed": ..., "runtime": ...,
"devices": [...]} with the devices as it left them (they are still connected).
'install' sets the service up (the first Connect) and starts it; that needs
node on this computer, and says so plainly when it is missing.

    host = SyncHost(kit=Path('ui/vendor/still'))
    host.call('status')                      # blocking, quick
    host.call_async('install', {}, done)     # done(result) from a worker thread
    host.repair()     # at the app's start (a worker thread): a unit whose node is gone is written again
    host.flush()      # at the app's quit (aboutToQuit): Disconnects waiting out their Undo are done now
    wire_app(app, host)  # both at once: repair now on a worker thread, flush on app.aboutToQuit
"""
import json
import os
import re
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
        'data': data,
        'sync': os.path.join(data, 'still', 'sync'),
        'service': os.path.join(data, 'still', 'sync', 'service'),
        'socket': os.path.join(runtime, 'still', 'sync.sock'),
        'unit': os.path.join(config, 'systemd', 'user', UNIT),
    }


def unit_runtime(text):
    """The runtime a unit starts (the first word of ExecStart), or None."""
    m = re.search(r'^ExecStart="((?:[^"\\]|\\.)*)"', text or '', re.M)
    if not m:
        return None
    return re.sub(r'\\(.)', r'\1', m.group(1).replace('%%', '%'))


def find_node(env):
    """node on PATH as its real file (a version manager's link may move), or None."""
    n = shutil.which('node', path=env.get('PATH'))
    return os.path.realpath(n) if n else None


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
    except ValueError:
        raise SyncError('bad-answer')
    except OSError:
        raise SyncError('failed')
    finally:
        s.close()


class SyncHost:
    """What a Qt app exposes to its page. kit: the app's web kit copy (holding sync/service.mjs)."""

    def __init__(self, kit, runtime=None, env=None, sock_path=None, unit=None, can_install=True):
        self.kit = Path(kit)
        self.can_install = can_install  # False for fixtures and tests: never sets up the real service
        self.env = dict(os.environ if env is None else env)
        self.runtime = runtime if runtime is not None else find_node(self.env)
        p = places(self.env)
        self.sync = p['sync']
        self.service = p['service']
        self.sock = sock_path or p['socket']
        self.unit = unit or p['unit']
        self.queued = {}  # device id -> a Disconnect the service did not take yet
        self.lock = threading.Lock()

    def _read(self, name):
        try:
            with open(os.path.join(self.sync, name), encoding='utf-8') as f:
                v = json.load(f)
            return v if isinstance(v, dict) else {}
        except (OSError, ValueError):
            return {}

    def _idle(self):
        peers, pending = self._read('peers.json').get('peers'), self._read('pending.json')
        devices = [{'id': i, 'name': str(p.get('name') or i), 'kind': str(p.get('kind') or 'computer'), 'lastSync': p.get('lastSync') or None}
                   for i, p in (peers.items() if isinstance(peers, dict) else []) if isinstance(p, dict) and i not in pending]
        return {'running': False, 'installed': os.path.exists(self.unit), 'runtime': bool(self.runtime), 'devices': devices}

    def install(self):
        if not self.can_install:
            return self._idle()
        if not self.runtime:
            return {**self._idle(), 'installed': False}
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
        return self._idle()

    def call(self, name, args=None):
        if name == 'install':
            return self.install()
        args = args or {}
        try:
            r = call(name, args, self.sock)
            if name in ('disconnect', 'disconnect.undo'):
                with self.lock:
                    self.queued.pop(str(args.get('id') or ''), None)
            return r
        except SyncError as e:
            if name == 'disconnect' and args.get('id'):
                with self.lock:
                    self.queued[str(args['id'])] = {**args, 'undo': 0}
            if e.code != 'not-running':
                raise
            return self._idle()

    def repair(self):
        """At the app's start: when the unit's node is gone, the installed service writes
        the unit again with this one and restarts it. Quiet: returns True when it did."""
        if not self.can_install or not self.runtime:
            return False
        try:
            with open(self.unit, encoding='utf-8') as f:
                was = unit_runtime(f.read())
        except OSError:
            return False
        script = os.path.join(self.service, 'sync', 'service.mjs')
        if (was and os.path.exists(was)) or not os.path.exists(script):
            return False
        try:
            r = subprocess.run([self.runtime, script, 'repair', '--runtime', self.runtime],
                               env=self.env, capture_output=True, text=True, timeout=30)
        except (OSError, subprocess.SubprocessError):
            return False
        return r.returncode == 0

    def flush(self, timeout=1.5):
        """At the app's quit: Disconnects not taken yet go now, and every Undo window ends."""
        with self.lock:
            queued = list(self.queued.items())
        for key, args in queued:
            try:
                call('disconnect', args, self.sock, timeout)
                with self.lock:
                    self.queued.pop(key, None)
            except SyncError:
                pass
        try:
            call('disconnect.flush', {}, self.sock, timeout)
            return True
        except SyncError:
            return False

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


def wire_app(app, host):
    """An app's start: repair on a worker thread now, flush when the app quits (Qt aboutToQuit)."""
    app.aboutToQuit.connect(host.flush)
    t = threading.Thread(target=host.repair, daemon=True)
    t.start()
    return t

"""Qt (PySide6): what every desktop Still app's window does the same way (DESIGN.md, The window).
The Electron twin is still-shell.cjs. Each part stands alone:

    import still_shell_qt as shell

    app = QApplication(['Still Notes'])
    one = shell.one_instance('still-notes', profile=os.environ.get('STILL_PROFILE'), off=testing)
    if one is None:
        raise SystemExit                              # the window that is there came forward
    view = Window()
    view.setPage(page)
    look = shell.FirstLook(view, prefs['theme'])      # look.set(theme) when the person picks another one
    kept = shell.KeepWindow(view, settings, (1120, 720))
    shell.Zoom(view, settings)
    shell.window_keys(view)
    one.follow(view, lambda args, folder: open_files(args))
    view.load(URL)                                    # after FirstLook and Zoom
    kept.show()                                       # in place of view.show()

    @Slot(str)                                        # the bridge, for StillUI.fieldMenu
    def edit(self, command):
        shell.edit(self.view, command)

settings is the app's own QSettings, on this device and never synced; None (a test, a fixture)
keeps nothing. The keys are 'window' and 'zoom'. The page never gets anything from here but its
theme before the first frame and the size in a toast.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import socket
import sys
import time
from pathlib import Path

from PySide6.QtCore import QCoreApplication, QEvent, QObject, QSize, QStandardPaths, Qt, QTimer
from PySide6.QtGui import QColor, QGuiApplication, QKeySequence, QPalette, QShortcut
from PySide6.QtNetwork import QLocalServer
from PySide6.QtWebEngineCore import QWebEnginePage, QWebEngineScript

try:
    import fcntl
except ImportError:  # Windows: a second start opens a second window, as before
    fcntl = None

# ------------------------------------------------------------- one instance
SHORT = 64 * 1024   # one message: a line of JSON, {"still": 1, "args": [...], "cwd": "...", "token": "..."}
ANSWERS = 8         # seconds a second start waits for the window that is there (it may still be starting)
TOKEN = 'XDG_ACTIVATION_TOKEN'


def _message(raw):
    """What a second start said: (args, cwd, token), or None for anything that is not one."""
    try:
        m = json.loads(raw)
    except ValueError:
        return None
    if not isinstance(m, dict) or m.get('still') != 1:
        return None
    args, cwd, token = m.get('args'), m.get('cwd'), m.get('token')
    if not isinstance(args, list) or len(args) > 512 or not all(isinstance(a, str) and len(a) <= 4096 for a in args):
        return None
    if not isinstance(cwd, str) or len(cwd) > 4096 or not isinstance(token, str) or not re.fullmatch(r'[\x21-\x7e]{0,256}', token):
        return None
    return args, cwd, token


def show_window(view, token=''):
    """Brings a window forward. On Wayland only with the launcher's token: without it the click seems to do nothing."""
    if token:
        os.environ[TOKEN] = token  # Qt reads it when it asks for the focus
    if view.isMinimized():
        view.setWindowState(view.windowState() & ~Qt.WindowState.WindowMinimized)
    view.show()
    view.raise_()
    view.activateWindow()
    if token:
        os.environ.pop(TOKEN, None)


class OneInstance(QObject):
    """The start that has the window. follow(view, on_start): a second start shows it, now or as soon as
    it is there. on_start(args, cwd): what that start was given; False leaves the window where it is."""

    def __init__(self, parent=None):
        super().__init__(parent)
        self._lock = self._server = self._view = self._on_start = None
        self._early = []

    def follow(self, view, on_start=None):
        self._view, self._on_start = view, on_start
        early, self._early = self._early, []
        for said in early:
            self._started(*said)

    def close(self):
        """Lets go of the place: the next start has the window. An app that starts itself again (an update) calls it before that."""
        if self._server is not None:
            self._server.close()
        if self._lock is not None:
            self._lock.close()
        self._server = self._lock = None

    def _started(self, args, cwd, token):
        if self._view is None:
            self._early.append((args, cwd, token))
        elif self._on_start is None or self._on_start(args, cwd) is not False:
            show_window(self._view, token)

    def _listen(self, lock, address):
        self._lock = lock
        QLocalServer.removeServer(address)  # one a crash left behind: nobody listens there, the lock was free
        self._server = QLocalServer(self)
        self._server.setSocketOptions(QLocalServer.SocketOption.UserAccessOption)
        self._server.newConnection.connect(self._accept)
        if not self._server.listen(address):
            print(f'window: a second start will not find this one ({self._server.errorString()})')
            self.close()
            return
        os.chmod(address, 0o600)  # Qt leaves it at 0700: only the person either way
        # At once, before the app tidies up: who starts it again now gets a new window.
        QCoreApplication.instance().aboutToQuit.connect(self.close)

    def _accept(self):
        while self._server is not None and (con := self._server.nextPendingConnection()):
            con.setReadBufferSize(SHORT + 1)
            con.said = b''
            con.disconnected.connect(con.deleteLater)
            con.readyRead.connect(lambda con=con: self._read(con))
            QTimer.singleShot(3000, con, con.abort)  # said nothing whole
            self._read(con)

    def _read(self, con):
        con.said += bytes(con.readAll())
        line, whole, _ = con.said.partition(b'\n')
        if len(con.said) > SHORT:
            con.abort()
        elif whole:
            said = _message(line)
            con.said = b''
            if said is None:
                con.abort()
                return
            con.write(b'ok\n')
            con.disconnectFromServer()
            self._started(*said)


def _place(name, profile):
    """Where this app's window is found: the person's own runtime folder, one place for each
    profile (or settings folder), so a test never meets the person's window."""
    runtime = os.environ.get('XDG_RUNTIME_DIR')
    if fcntl is None or not runtime:
        return None
    home = profile or QStandardPaths.writableLocation(QStandardPaths.StandardLocation.GenericConfigLocation)
    folder = Path(runtime) / 'still'
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    return folder / f'{name}-{hashlib.sha256(os.path.realpath(home).encode()).hexdigest()[:12]}'


def _take(place):
    """The lock of a place, or None while another start has it. The system lets go of it when the app ends, however it ends."""
    lock = os.open(f'{place}.lock', os.O_RDWR | os.O_CREAT, 0o600)
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        os.close(lock)
        return None
    return os.fdopen(lock, 'r+')


def _hand_over(address, message, seconds):
    """Says it to the window that is there. True once that one answered."""
    with socket.socket(socket.AF_UNIX) as con:
        try:
            con.settimeout(seconds)
            con.connect(address)
            con.sendall(message)
            return con.recv(3) == b'ok\n'
        except OSError:
            return False


def _given(args):
    """This start as one line for the window that is there. Too much to hand over: that window still comes."""
    try:
        cwd = os.getcwd()
    except OSError:
        cwd = ''
    said = dict(still=1, args=[str(a) for a in args], cwd=cwd, token=os.environ.get(TOKEN, ''))
    for less in ({}, dict(args=[], cwd=''), dict(token='')):
        said.update(less)
        raw = json.dumps(said).encode()
        if len(raw) < SHORT and _message(raw) is not None:
            break
    return raw + b'\n'


def one_instance(name, profile=None, off=False, args=None):
    """One window for an app. The start that gets the place goes on and gets a OneInstance; a second one
    hands over its arguments (sys.argv), its folder and the launcher's token, and gets None: it ends. Call it
    after the QApplication and before anything of the app. off: a test or a fixture, every start goes on. A
    window that does not answer keeps nobody waiting for good: that start then opens one of its own."""
    one = OneInstance()
    try:
        place = None if off else _place(name, profile)
        if place is None:
            return one
        said, end = _given(sys.argv[1:] if args is None else args), time.monotonic() + ANSWERS
        while (left := end - time.monotonic()) > 0:
            lock = _take(place)
            if lock is not None:
                one._listen(lock, f'{place}.sock')
                return one
            if _hand_over(f'{place}.sock', said, left):
                return None
            time.sleep(.05)  # it has the place and does not listen yet, or not any more
    except OSError as e:
        print(f'window: a second start will not find this one ({e})')
    return one


# -------------------------------------------------------- size and maximized
def fixed_size():
    """A screenshot or a test says its size or has a profile of its own: it gets the size the app names."""
    return any(os.environ.get(k) for k in ('STILL_WIDTH', 'STILL_HEIGHT', 'STILL_PROFILE'))


def _kept(settings, key):
    try:
        return json.loads(settings.value(key) or 'null') if settings is not None else None
    except (TypeError, ValueError):
        return None


class KeepWindow(QObject):
    """The window's size and maximized, kept on this device: a moment after the person changes them, when the
    window closes and when the app quits. size: the first start's. off: nothing is read or kept. The size stays
    inside the biggest screen there is now and above the view's minimum. show() shows it as it was left."""

    AFTER = 400  # ms

    def __init__(self, view, settings, size, off=None):
        super().__init__(view)
        self.view = view
        self.settings = None if (fixed_size() if off is None else off) else settings
        was = _kept(self.settings, 'window')
        was = was if isinstance(was, dict) else {}
        self.maximized = was.get('maximized') is True
        self._shown = False
        areas = [s.availableSize() for s in QGuiApplication.screens()] if self.settings is not None else []
        room = max(areas, key=lambda a: a.width() * a.height(), default=QSize(1 << 20, 1 << 20))
        self.size = QSize(*(w if isinstance(w, int) and w > 0 else usual for w, usual in zip((was.get('width'), was.get('height')), size)))
        self.size = self.size.boundedTo(room).expandedTo(view.minimumSize())
        view.resize(self.size)
        self._later = QTimer(self, singleShot=True, interval=self.AFTER, timeout=self.keep)
        if self.settings is not None:
            view.installEventFilter(self)
            QGuiApplication.instance().aboutToQuit.connect(self.keep)

    def show(self):
        self._shown = True
        if self.maximized:
            self.view.showMaximized()
        else:
            self.view.show()

    def eventFilter(self, view, event):  # noqa: N802 (Qt's name)
        # Looked at a moment later: while a window grows to the whole screen it does not say so yet.
        if event.type() in (QEvent.Type.Resize, QEvent.Type.WindowStateChange):
            self._later.start()
        elif event.type() == QEvent.Type.Close:
            self.keep()
        return False

    def keep(self):
        self._later.stop()
        view = self.view
        if self.settings is None or not self._shown or not view.isVisible() or view.isMinimized() or view.isFullScreen():
            return
        self.maximized = view.isMaximized()
        if not self.maximized:
            self.size = view.size()
        now = json.dumps(dict(width=self.size.width(), height=self.size.height(), maximized=self.maximized))
        if self.settings.value('window') != now:
            self.settings.setValue('window', now)


# --------------------------------------------------------- keys of the window
def _key(view, keys, run):
    for key in keys:
        s = QShortcut(QKeySequence(key), view)
        s.setContext(Qt.ShortcutContext.ApplicationShortcut)
        s.activated.connect(run)


def window_keys(view, ctrl_w=False):
    """Ctrl+Q closes and F11 is full screen. Both ask the window as its close button does, so an app's own
    closeEvent may still say no. ctrl_w: Ctrl+W closes too, only where nothing is lost by it."""
    _key(view, ['Ctrl+Q', *(['Ctrl+W'] if ctrl_w else [])], view.close)
    # Turned over alone: a maximized window is maximized again afterwards.
    _key(view, ['F11'], lambda: view.setWindowState(view.windowState() ^ Qt.WindowState.WindowFullScreen))


# ---------------------------------------------------------------------- zoom
# Still Music's steps, 67 to 200 %, and its keys: "=" is the plus key without Shift, "#" is where a German keyboard has it.
STEPS = (.67, .75, .8, .9, 1, 1.1, 1.25, 1.5, 1.75, 2)


class Zoom(QObject):
    """Ctrl with plus and minus sizes the window, Ctrl+0 is 100 % again. Kept on this device and put back at every
    load. base: the app's own scale, always times it. The kit says the new size in a toast (StillUI.windowSize)
    unless on_size(percent) does it. The keys are the window's, so a pack's module with the focus cannot take them;
    Ctrl+wheel stays the page's."""

    def __init__(self, view, settings, base=1.0, on_size=None):
        super().__init__(view)
        self.view, self.settings, self.base, self.on_size = view, settings, base, on_size
        was = _kept(settings, 'zoom')
        self.size = was if was in STEPS else 1
        _key(view, ['Ctrl++', 'Ctrl+='], lambda: self.step(1))
        _key(view, ['Ctrl+-', 'Ctrl+_'], lambda: self.step(-1))
        _key(view, ['Ctrl+0', 'Ctrl+#'], lambda: self.step(0))
        self._put()
        view.loadFinished.connect(self._put)  # Chromium keeps a zoom with the page it was set on

    def _put(self, *_):
        self.view.setZoomFactor(self.base * self.size)

    def step(self, by):
        self.set(STEPS[max(0, min(len(STEPS) - 1, STEPS.index(self.size) + by))] if by else 1)

    def set(self, size):
        self.size = size if size in STEPS else 1
        self._put()
        if self.settings is not None:
            self.settings.setValue('zoom', json.dumps(self.size))
        percent = round(self.size * 100)
        if self.on_size:
            self.on_size(percent)
        else:
            self.view.page().runJavaScript(f'window.StillUI?.windowSize?.({percent})')


# ------------------------------------------------------ the page before it is drawn
_colors = None


def _dark():
    return QGuiApplication.styleHints().colorScheme() == Qt.ColorScheme.Dark  # what prefers-color-scheme says in the page


def canvas(choice):
    """The canvas colour of a choice (system, light, dark, oled), from the kit's tokens. System follows the computer."""
    global _colors
    if _colors is None:
        js = (Path(__file__).resolve().parent / 'still-tokens.js').read_text(encoding='utf-8')
        _colors = json.loads(js[js.index('Object.freeze(') + 14:js.rindex(');')])['colors']
    if choice == 'system':
        choice = 'dark' if _dark() else 'light'
    return QColor(_colors.get(choice, _colors['oled'])['still-canvas'])


# The choice goes where the kit reads it (StillUI.theme): a profile that keeps nothing between starts has none.
FIRST = """(() => {
  const choice = %s;
  try { localStorage.setItem('still-theme', choice); } catch {}
  const theme = choice !== 'system' ? choice : matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  const paint = () => { if (document.documentElement) document.documentElement.dataset.stillTheme = theme; return !!document.documentElement; };
  if (!paint()) { const seen = new MutationObserver(() => { if (paint()) seen.disconnect(); }); seen.observe(document, { childList: true }); }
})()"""


class FirstLook(QObject):
    """The first frame in the person's theme: the window's colour, and data-still-theme before the page is drawn.
    set(choice): the person picked another one (system, light, dark, oled). System follows the computer, also while
    the app is open. Make it after view.setPage and before view.load."""

    NAME = 'still-first-look'

    def __init__(self, view, choice):
        super().__init__(view)
        self.view = view
        QGuiApplication.styleHints().colorSchemeChanged.connect(self._paint)
        self.set(choice)

    def set(self, choice):
        self.choice = choice if choice in ('system', 'light', 'dark', 'oled') else 'oled'
        # The profile's, for the app's own page only: a frame in it, a pack's module, never gets it.
        scripts = self.view.page().profile().scripts()
        for old in scripts.find(self.NAME):
            scripts.remove(old)
        script = QWebEngineScript()
        script.setName(self.NAME)
        script.setSourceCode(FIRST % json.dumps(self.choice))
        script.setInjectionPoint(QWebEngineScript.InjectionPoint.DocumentCreation)
        script.setWorldId(QWebEngineScript.ScriptWorldId.ApplicationWorld)
        script.setRunsOnSubFrames(False)
        scripts.insert(script)
        self._paint()

    def _paint(self, *_):
        color = canvas(self.choice)
        self.view.page().setBackgroundColor(color)
        # The widget under the page: what shows until Chromium has drawn once.
        palette = self.view.palette()
        palette.setColor(QPalette.ColorRole.Window, color)
        self.view.setPalette(palette)


# ------------------------------------------------------------ edit commands
EDIT = {name: getattr(QWebEnginePage.WebAction, action) for name, action in dict(
    cut='Cut', copy='Copy', paste='Paste', selectAll='SelectAll', undo='Undo', redo='Redo').items()}


def edit(view, command):
    """One of the fixed edit commands, in the field that has the focus (StillUI.fieldMenu). What the clipboard
    holds never goes through here, and the page needs no right to read it."""
    action = EDIT.get(command)
    if action is None:
        return False
    view.page().triggerAction(action)
    return True

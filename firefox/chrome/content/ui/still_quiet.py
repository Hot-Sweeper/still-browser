"""Whether a pack's sounds stay silent now (Qt, Python; plans/PACK-FORMAT.md, Sounds).

The computer is in Do Not Disturb, or some app plays music or a film. A page cannot ask that, so
its host does, over the session bus and never waiting for it. The C++ twin is still_quiet_qt.h,
Electron's still-quiet.mjs, the page's side StillUI.sounds.quietFrom.

    class Bridge(QObject):
        quietChanged = Signal(bool)

        def __init__(self):
            self.quiet = StillQuiet(self)
            self.quiet.changed.connect(self.quietChanged)

        @Slot(bool)
        def quietWatch(self, on):
            self.quiet.watch(on)

    StillUI.sounds.quietFrom(StillUI.qtQuiet(bridge))    // in the page

The page asks only while a pack's sounds are on; before that nothing here runs. Read are the
notification service's Inhibited (KDE Plasma) and each media player's PlaybackStatus, nothing
else: what plays is never asked for, and a signal's contents are never read. Where the computer
cannot say (another desktop's Do Not Disturb, no session bus, Windows, a Mac) the answer is no
and the kit's own rules stay.
"""
from PySide6.QtCore import SLOT, QObject, QTimer, Signal, Slot

try:
    from PySide6.QtDBus import QDBusConnection, QDBusMessage, QDBusPendingCallWatcher, QDBusServiceWatcher
except ImportError:  # a Qt without D-Bus
    QDBusConnection = None

NOTIFY = ('org.freedesktop.Notifications', '/org/freedesktop/Notifications')
PLAYER = 'org.mpris.MediaPlayer2'
PLAYER_PATH = '/org/mpris/MediaPlayer2'
PROPERTIES = 'org.freedesktop.DBus.Properties'


class StillQuiet(QObject):
    """changed(quiet) once after watch(True) and at every change, until watch(False)."""

    changed = Signal(bool)

    def __init__(self, parent=None, bus=None):
        super().__init__(parent)
        self._bus = bus
        self._names = None
        self._last = None
        self._look = 0      # the look that counts: an older one's answers are dropped
        self._calls = {}    # the questions still open
        self._timer = QTimer(self, singleShot=True, interval=120, timeout=self._ask)

    @Slot(bool)
    def watch(self, on):
        if on and self._names is not None:  # a page that came again hears the answer again
            if self._last is not None:
                self.changed.emit(self._last)
            return
        if not on:
            if self._names is not None:
                self._listen(False)
            self._timer.stop()
            self._names = self._last = None
            self._look += 1
            self._calls.clear()
            return
        if QDBusConnection is not None and self._bus is None:
            self._bus = QDBusConnection.sessionBus()
        if QDBusConnection is None or not self._bus.isConnected():
            self.changed.emit(False)
            return
        self._listen(True)
        self._ask()

    def _listen(self, on):
        do = self._bus.connect if on else self._bus.disconnect
        for path, iface in ((NOTIFY[1], NOTIFY[0]), (PLAYER_PATH, PLAYER + '.Player')):
            # None, any signature: '' would match only a signal without contents.
            do('', path, PROPERTIES, 'PropertiesChanged', [iface], None, self, SLOT('_stir()'))
        if on:
            # Players that come or go only by their own name (arg0namespace), never everyone on the bus.
            self._names = QDBusServiceWatcher(PLAYER + '*', self._bus, QDBusServiceWatcher.WatchModeFlag.WatchForOwnerChange, self)
            self._names.serviceOwnerChanged.connect(self._stir)
        else:
            self._names.deleteLater()

    @Slot()
    def _stir(self, *_):
        self._timer.start()

    def _call(self, to, method, args, done):
        message = QDBusMessage.createMethodCall(to[0], to[1], *method)
        message.setArguments(args)
        message.setAutoStartService(False)
        call = QDBusPendingCallWatcher(self._bus.asyncCall(message, 2000), self)
        look = self._look

        def finished(*_):
            answer = call.reply().arguments() if not call.isError() else []
            self._calls.pop(id(call), None)
            call.deleteLater()
            if look == self._look:
                done(answer[0] if answer else None)
        self._calls[id(call)] = call
        call.finished.connect(finished)

    def _ask(self):
        self._look += 1
        self._call(('org.freedesktop.DBus', '/org/freedesktop/DBus'), ('org.freedesktop.DBus', 'ListNames'), [], self._each)

    def _each(self, names):
        # Only who is there is asked: a question to a missing service would start it.
        asks = [((n, PLAYER_PATH), PLAYER + '.Player', 'PlaybackStatus', 'Playing') for n in names or () if n.startswith(PLAYER + '.')]
        if NOTIFY[0] in (names or ()):
            asks.append((NOTIFY, NOTIFY[0], 'Inhibited', True))
        left = [len(asks)]
        found = []

        def one(value, want):
            value = value.variant() if hasattr(value, 'variant') else value
            found.append(value == want)
            left[0] -= 1
            if not left[0]:
                self._say(any(found))
        for to, iface, key, want in asks:
            self._call(to, (PROPERTIES, 'Get'), [iface, key], lambda value, want=want: one(value, want))
        if not asks:
            self._say(False)

    def _say(self, quiet):
        if quiet != self._last:
            self._last = quiet
            self.changed.emit(quiet)

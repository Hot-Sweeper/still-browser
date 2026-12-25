"""Qt WebEngine (PySide6): the host guard pack modules need.

plans/PACK-FORMAT.md, Safety. A pack's module runs in slot-frame.html inside
<iframe sandbox="allow-scripts"> (StillUI.slot). A content policy cannot stop
that frame from navigating itself (location.href, a meta refresh), which
could carry what the slot shows to another address, so StillUI.slot runs no
module until the host declares this guard. The guard:

  - refuses every navigation of a child frame, except a slot frame's first
    load of slot-frame.html (acceptNavigationRequest): the token in that
    address must name an iframe the app's page made for it
    (name="still-slot-<token>", set by StillUI.slot before the frame is
    added) that has not loaded anything yet, so a module cannot bring in
    a new token, or new hosts, by navigating its own frame,
  - denies every permission a frame other than the app's own page asks for
    (notifications, camera, microphone, clipboard, fonts, ...),
  - blocks requests from sandboxed frames to anything but the hosts the
    modules declared (QWebEngineUrlRequestInterceptor),
  - ends a module that makes a frame inside its own, however it was made: in
    every sandboxed frame WebRTC and the like are taken away before anything
    of it runs (FRAME_SCRIPT, a script of the profile's at document creation),
    and the frames are looked over ten times a second, from before a slot
    frame's first load until a second after the last one is gone (an app
    without a module looks at nothing),
  - tells the page what it stopped (StillUI.slotBlocked), so the module stops,
  - gives sandboxed frames a process of their own (OWN_PROCESS below, put into
    QTWEBENGINE_CHROMIUM_FLAGS when this file is imported): Qt keeps them in
    the page's process otherwise, where a module that never rests would freeze
    the app with Tab, Escape and every button. Without the flag no module runs,
  - declares itself to the page after each load (StillUI.slotGuard),
  - tells the page whether a screen reader or the like is running
    (QAccessible.isActive, StillUI.slotReader): only then may focus stay in a
    module that nobody pressed or tabbed into,
  - keeps media from starting without a gesture (PlaybackRequiresUserGesture).

Use SlotGuardPage in place of QWebEnginePage:

    from vendor.still.slot_guard_qt import SlotGuardPage
    page = SlotGuardPage(profile, view)
    page.app_permission_requested.connect(my_handler)  # not permissionRequested
    view.setPage(page)

Import it before the QApplication is made (Qt reads the flags once, when the
web engine starts), and add to QTWEBENGINE_CHROMIUM_FLAGS after that, never
replace it:

    os.environ['QTWEBENGINE_CHROMIUM_FLAGS'] += ' --force-prefers-reduced-motion'

Qt keeps file:// and qrc: pages off the network unless
LocalContentCanAccessRemoteUrls is on; an app whose modules declare hosts
turns it on (with LocalContentCanAccessFileUrls, which Qt then needs set
again), and this interceptor is what keeps each frame to the declared hosts.
Requests from a sandboxed frame arrive with an empty or "null" initiator;
Qt does not say which frame, so the hosts are those of every slot frame the
page loaded, and each module's own content policy narrows them further.

Child frames of the app's own (other iframes) are refused too unless
allow_subframe(url) says yes; a slot frame could navigate to such an address,
so keep that list to local pages. Still Player (C++): slot_guard_qt.h.
"""
from __future__ import annotations

import json
import os
import re
import sys
from urllib.parse import parse_qs

from PySide6.QtCore import QCoreApplication, QTimer, QUrl, Signal
from PySide6.QtGui import QAccessible
from PySide6.QtWebEngineCore import (
    QWebEnginePage,
    QWebEngineScript,
    QWebEngineSettings,
    QWebEngineUrlRequestInfo,
    QWebEngineUrlRequestInterceptor,
)

FRAME = re.compile(r"/slot-frame\.html$")
TOKEN = re.compile(r"^[0-9a-f]{8,64}$")
HOST = re.compile(r"^[a-z0-9.-]{1,253}$")
# In every sandboxed frame before anything of its own (the same text in slot_guard_qt.h). Qt has no
# setting that keeps WebRTC from the network: --force-webrtc-ip-handling-policy leaves TCP and names.
FRAME_SCRIPT = """(() => {
  if (window === window.top || window.origin !== 'null') return;
  for (const k of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel', 'RTCIceCandidate', 'RTCSessionDescription', 'RTCIceTransport', 'WebTransport', 'Notification', 'BroadcastChannel', 'speechSynthesis', 'SpeechSynthesisUtterance', 'MediaMetadata', 'MediaSession']) {
    try { delete window[k]; if (k in window) Object.defineProperty(window, k, { value: undefined, configurable: false, writable: false }); } catch (e) { /* not there */ }
  }
  if (window.parent !== window.top) window.stop();
})();"""


# A process of its own for every sandboxed frame. The second one saves the empty process
# Chromium would then keep ready for the next frame (about 20 MB in every app).
OWN_PROCESS = "--site-per-process"
NO_SPARE = "--disable-features=SpareRendererForSitePerProcess"
FLAGS = "QTWEBENGINE_CHROMIUM_FLAGS"


def _own_process():
    have = os.environ.get(FLAGS, "")
    if OWN_PROCESS in have.split():
        return True
    if QCoreApplication.instance() is not None:
        return False  # too late to be sure that Qt still reads them
    more = [OWN_PROCESS] if "--disable-features" in have else [OWN_PROCESS, NO_SPARE]
    os.environ[FLAGS] = " ".join([have, *more]).strip()
    return True


_asked = _own_process()


def own_process() -> bool:
    """Sandboxed frames have a process of their own: asked for in time, and not taken out since."""
    return _asked and OWN_PROCESS in os.environ.get(FLAGS, "").split()


# Looks in a row without a slot frame before the guard stops looking.
NONE_LEFT = 10


def frame_info(url: QUrl) -> tuple[str, list[str]]:
    """The token and hosts a slot frame's first address carries (#still=<token>&hosts=a,b)."""
    q = parse_qs(url.fragment(QUrl.ComponentFormattingOption.FullyDecoded))
    token = (q.get("still") or [""])[0]
    hosts = [h.strip().lower() for h in (q.get("hosts") or [""])[0].split(",")]
    return (token if TOKEN.match(token) else ""), [h for h in hosts if HOST.match(h)]


def is_opaque(origin: QUrl) -> bool:
    """A sandboxed frame's origin: empty, or "null"."""
    return (not origin.isValid()) or origin.isEmpty() or origin.toString() in ("", "null")


class SlotRequestInterceptor(QWebEngineUrlRequestInterceptor):
    """Requests from sandboxed frames go only to the hosts the modules declared.

    Qt does not say which frame asked, so the hosts are those of every slot
    frame this page loaded; each module's own content policy narrows that to
    its own hosts. blocked(token, what) is emitted for every request refused.
    """

    blocked = Signal(str, str)

    def __init__(self, parent=None, app_interceptor: QWebEngineUrlRequestInterceptor | None = None):
        super().__init__(parent)
        self.hosts: set[str] = set()
        self.app_interceptor = app_interceptor

    def allow(self, hosts):
        self.hosts.update(hosts)

    def interceptRequest(self, info: QWebEngineUrlRequestInfo):  # noqa: N802 (Qt's name)
        if self.app_interceptor is not None:
            self.app_interceptor.interceptRequest(info)
        if info.resourceType() == QWebEngineUrlRequestInfo.ResourceType.ResourceTypeMainFrame:
            return
        if not is_opaque(info.initiator()):
            return
        url = info.requestUrl()
        scheme = url.scheme()
        if scheme in ("data", "blob"):
            return
        if scheme in ("https", "wss") and url.port() == -1 and url.host().lower() in self.hosts:
            return
        info.block(True)
        self.blocked.emit("", url.host() or scheme)


class SlotGuardPage(QWebEnginePage):
    """A QWebEnginePage that guards the slot frames in it (see the module's text)."""

    # Permission requests from the app's own page, for the app to answer.
    app_permission_requested = Signal(object)
    # What the guard stopped: (token, what), also sent to StillUI.slotBlocked.
    slot_blocked = Signal(str, str)

    def __init__(self, profile=None, parent=None, allow_subframe=None, app_interceptor=None):
        if profile is not None:
            super().__init__(profile, parent)
        else:
            super().__init__(parent)
        self._tokens: set[str] = set()
        self._allow_subframe = allow_subframe
        self.slot_interceptor = SlotRequestInterceptor(self, app_interceptor)
        self.slot_interceptor.blocked.connect(self.report_blocked)
        self.setUrlRequestInterceptor(self.slot_interceptor)
        self.settings().setAttribute(QWebEngineSettings.WebAttribute.PlaybackRequiresUserGesture, True)
        if hasattr(self, "permissionRequested"):  # Qt 6.8 and later
            self.permissionRequested.connect(self._on_permission)
        else:
            self.featurePermissionRequested.connect(self._on_feature)
        self.loadFinished.connect(self._declare)
        script = QWebEngineScript()
        script.setName("still-slot-guard")
        script.setSourceCode(FRAME_SCRIPT)
        script.setInjectionPoint(QWebEngineScript.InjectionPoint.DocumentCreation)
        script.setWorldId(QWebEngineScript.ScriptWorldId.MainWorld)
        script.setRunsOnSubFrames(True)
        # The profile's, not the page's: a frame's own process must have it before any frame is in it.
        if not self.profile().scripts().find(script.name()):
            self.profile().scripts().insert(script)
        self._ended: set[str] = set()
        self._looking = QTimer(self)
        self._looking.setInterval(100)
        self._looking.timeout.connect(self._look)
        self._none = 0
        self._own = own_process()
        if not self._own:
            print(f"slot_guard_qt: no module runs, {OWN_PROCESS} is not in {FLAGS} (see slot_guard_qt.py)", file=sys.stderr)
        self._reader = None

    # --- frames inside a module's -------------------------------------------
    def _look(self):
        self._tell_reader()
        there = False
        stack = list(self.mainFrame().children())
        while stack:
            f = stack.pop()
            # Named by the app's page before its first load, which may still be on its way.
            there = there or f.htmlName().startswith("still-slot-")
            if not FRAME.search(f.url().path()):
                stack.extend(f.children())
                continue
            there = True
            token = frame_info(f.url())[0]
            if token not in self._ended and f.children():
                self._ended.add(token)
                self.report_blocked(token, "frame")
        self._none = 0 if there else self._none + 1
        if self._none >= NONE_LEFT:
            self._looking.stop()

    # --- navigation -------------------------------------------------------
    def acceptNavigationRequest(self, url: QUrl, nav_type, is_main_frame: bool) -> bool:  # noqa: N802
        if is_main_frame:
            return self.accept_main_frame_navigation(url, nav_type)
        if (url.isLocalFile() or url.scheme() == "qrc") and FRAME.search(url.path()):
            token, hosts = frame_info(url)
            if token and token not in self._tokens and self._bound(token):
                self._tokens.add(token)
                if hasattr(self, "mainFrame"):  # Qt 6.8 and later
                    self._none = 0
                    self._looking.start()
                self.slot_interceptor.allow(hosts)
                return True
        if self._allow_subframe is not None and self._allow_subframe(url):
            return True
        self.report_blocked("", "leave")
        return False

    def _bound(self, token: str) -> bool:
        """The page holds a frame StillUI.slot made for this token that has not loaded yet.

        The iframe's name attribute is set by the app's page, never by the
        frame (htmlName, not window.name); slot frames are not searched, so
        a frame a module makes inside its own does not count.
        """
        main = getattr(self, "mainFrame", None)
        if main is None:  # Qt before 6.8 cannot list frames: each token once
            return True
        want = "still-slot-" + token
        stack = list(main().children())
        while stack:
            f = stack.pop()
            u = f.url()
            if f.htmlName() == want and (u.isEmpty() or u.toString() == "about:blank"):
                return True
            if not FRAME.search(u.path()):
                stack.extend(f.children())
        return False

    def accept_main_frame_navigation(self, url: QUrl, nav_type) -> bool:
        """The app's own page; override to restrict it."""
        return True

    # --- permissions ------------------------------------------------------
    def _own_origin(self, origin: QUrl) -> bool:
        page = self.url()
        if is_opaque(origin) or FRAME.search(origin.path()):
            return False
        return origin.scheme() == page.scheme() and origin.host() == page.host()

    def _on_permission(self, permission):
        if self._own_origin(permission.origin()):
            self.app_permission_requested.emit(permission)
            return
        permission.deny()
        self.report_blocked("", f"permission:{permission.permissionType().name}")

    def _on_feature(self, origin: QUrl, feature):  # Qt before 6.8
        if self._own_origin(origin):
            self.app_permission_requested.emit((origin, feature))
            return
        self.setFeaturePermission(origin, feature, QWebEnginePage.PermissionPolicy.PermissionDeniedByUser)
        self.report_blocked("", f"permission:{getattr(feature, 'name', feature)}")

    # --- talking to the page ----------------------------------------------
    def report_blocked(self, token: str, what: str):
        self.slot_blocked.emit(token, what)
        js = "window.StillUI && window.StillUI.slotBlocked && window.StillUI.slotBlocked(%s)" % json.dumps({"token": token, "what": what})
        self.runJavaScript(js)

    def _tell_reader(self, again=False):
        """Whether something reads the screen: at each load, and when it changed while there is a module."""
        now = QAccessible.isActive()
        if again or now != self._reader:
            self._reader = now
            self.runJavaScript("window.StillUI && window.StillUI.slotReader && window.StillUI.slotReader(%s)" % json.dumps(now))

    def _declare(self, ok: bool):
        self._tell_reader(True)
        self.runJavaScript(
            "window.StillUI && window.StillUI.slotGuard && "
            "window.StillUI.slotGuard({ navigation: true, permissions: true, requests: true, inner: %s, host: 'qt' })"
            % ("true" if hasattr(self, "mainFrame") and self._own else "false")
        )

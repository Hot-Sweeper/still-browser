// Qt WebEngine (C++): the host guard pack modules need. The C++ twin of
// slot_guard_qt.py, for Still Player and any other Qt Widgets/Quick host.
//
// plans/PACK-FORMAT.md, Safety. A content policy cannot stop a module's
// sandboxed frame from navigating itself (location.href, a meta refresh), so
// StillUI.slot runs no module until the host declares this guard. It refuses
// every child-frame navigation except a slot frame's first load (its token
// must name an iframe the page made for it, name="still-slot-<token>", that
// has not loaded yet), denies
// permissions to anything but the app's own page, keeps sandboxed frames to
// the hosts their modules declared, ends a module that makes a frame inside its
// own (in every sandboxed frame WebRTC and the like are taken away before
// anything of it runs, and the frames are looked over ten times a second, from
// before a slot frame's first load until a second after the last one is gone;
// Qt 6.8 or later, before that no module runs), reports what it stopped to
// StillUI.slotBlocked and declares itself with StillUI.slotGuard. It tells the
// page as well whether a screen reader or the like is running
// (QAccessible::isActive, StillUI.slotReader): only then may focus stay in a
// module that nobody pressed or tabbed into.
//
// Before anything else in main(), also before QtWebEngineQuick::initialize():
//
//   still_slot::ownProcess();
//
// It puts --site-per-process into QTWEBENGINE_CHROMIUM_FLAGS, so a sandboxed
// frame has a process of its own. Qt keeps it in the page's process otherwise,
// where a module that never rests would freeze the app with Tab, Escape and
// every button. Without this line no module runs.
//
//   #include "vendor/still/slot_guard_qt.h"
//   auto *page = new StillSlotGuardPage(profile, view);
//   QObject::connect(page, &StillSlotGuardPage::appPermissionRequested, ...); // not permissionRequested
//   view->setPage(page);
//
// Qt Quick (a QML WebEngineView, whose page is not a C++ class) uses
// StillSlotGuard, the same decisions as a QObject the QML calls (Still Player):
//
//   auto *guard = new StillSlotGuard(&app);
//   QQuickWebEngineProfile::defaultProfile()->setUrlRequestInterceptor(guard->interceptor());
//   engine.setInitialProperties({{"slotGuard", QVariant::fromValue(guard)}});
//
//   WebEngineView {
//     id: ui
//     settings.playbackRequiresUserGesture: true
//     profile.userScripts.collection: [ { name: "still-slot-guard", sourceCode: slotGuard.frameScript(), injectionPoint: WebEngineScript.DocumentCreation, worldId: WebEngineScript.MainWorld, runsOnSubFrames: true } ]
//     onNavigationRequested: (r) => { if (!slotGuard.acceptNavigation(r.url, r.isMainFrame, ui.mainFrame)) r.reject() }
//     onPermissionRequested: (p) => { if (!slotGuard.ownOrigin(p.origin, ui.url)) { p.deny(); slotGuard.reportBlocked("", "permission") } }
//     onLoadingChanged: (i) => { if (i.status === WebEngineView.LoadSucceededStatus) ui.runJavaScript(slotGuard.declareScript()) }
//   }
//   Timer { interval: 100; repeat: true; running: slotGuard.looking; triggeredOnStart: true; onTriggered: slotGuard.look(ui.mainFrame) }
//   Connections { target: slotGuard; function onRunScript(js) { ui.runJavaScript(js) } }
// Without the script, the timer and ownProcess() the guard does not declare itself whole and no module runs.
// The script belongs to the profile, not to the view (profile.userScripts): only so a frame's own process has it
// before any frame is in it.
// looking is true for the app's first second, which shows that the timer is there, and from then on only
// while there is a slot frame: an app without a module looks at nothing.
//
// Header only; the classes use Q_OBJECT, so list this header in the target's
// sources (CMake AUTOMOC picks it up). Needs Qt 6.8 or later for
// QWebEnginePermission; older Qt uses featurePermissionRequested.
#pragma once

#include <QAccessible>
#include <QCoreApplication>
#include <QJsonDocument>
#include <QJsonObject>
#include <QRegularExpression>
#include <QSet>
#include <QTimer>
#include <QUrl>
#include <QUrlQuery>
#include <QWebEnginePage>
#include <QWebEngineProfile>
#include <QWebEngineScript>
#include <QWebEngineScriptCollection>
#include <QWebEngineSettings>
#include <QWebEngineUrlRequestInfo>
#include <QWebEngineUrlRequestInterceptor>
#include <QtGlobal>
#if QT_VERSION >= QT_VERSION_CHECK(6, 8, 0)
#include <QWebEngineFrame>
#include <QWebEnginePermission>
#endif
#include <functional>

namespace still_slot {
// A process of its own for every sandboxed frame (see the top; the same flags in slot_guard_qt.py). The second
// one saves the empty process Chromium would then keep ready for the next frame, about 20 MB.
inline bool ownProcessAsked() { return qgetenv("QTWEBENGINE_CHROMIUM_FLAGS").split(' ').contains("--site-per-process"); }
inline void ownProcess() {
    if (ownProcessAsked()) return;
    if (QCoreApplication::instance()) { qWarning("still_slot::ownProcess() comes before the application object: no module runs"); return; }
    QByteArray flags = qgetenv("QTWEBENGINE_CHROMIUM_FLAGS");
    if (!flags.contains("--disable-features")) flags += " --disable-features=SpareRendererForSitePerProcess";
    qputenv("QTWEBENGINE_CHROMIUM_FLAGS", (flags + " --site-per-process").trimmed());
}
inline bool isSlotFrame(const QUrl &u) { return u.path().endsWith(QStringLiteral("/slot-frame.html")); }
// Where the kit's slot-frame.html is served from: the app's files, or its resources.
inline bool isKitFrame(const QUrl &u) { return (u.isLocalFile() || u.scheme() == u"qrc") && isSlotFrame(u); }
inline bool isOpaque(const QUrl &origin) {
    return !origin.isValid() || origin.isEmpty() || origin.toString() == QStringLiteral("null");
}
// The token and hosts a slot frame's first address carries (#still=<token>&hosts=a,b).
inline QPair<QString, QStringList> frameInfo(const QUrl &u) {
    const QUrlQuery q(u.fragment(QUrl::FullyDecoded));
    static const QRegularExpression token(QStringLiteral("^[0-9a-f]{8,64}$"));
    static const QRegularExpression host(QStringLiteral("^[a-z0-9.-]{1,253}$"));
    const QString t = q.queryItemValue(QStringLiteral("still"));
    QStringList hosts;
    for (const QString &h : q.queryItemValue(QStringLiteral("hosts"), QUrl::FullyDecoded).split(u',', Qt::SkipEmptyParts)) {
        const QString x = h.trimmed().toLower();
        if (host.match(x).hasMatch()) hosts << x;
    }
    return { token.match(t).hasMatch() ? t : QString(), hosts };
}
// The page holds a frame StillUI.slot made for this token that has not loaded
// yet. The iframe's name attribute comes from the app's page (htmlName, never
// window.name); slot frames are not searched, so a frame a module makes inside
// its own does not count.
#if QT_VERSION >= QT_VERSION_CHECK(6, 8, 0)
inline bool bound(const QWebEngineFrame &main, const QString &token) {
    const QString want = QStringLiteral("still-slot-") + token;
    QList<QWebEngineFrame> stack = main.children();
    while (!stack.isEmpty()) {
        const QWebEngineFrame f = stack.takeLast();
        const QUrl u = f.url();
        if (f.htmlName() == want && (u.isEmpty() || u.toString() == QStringLiteral("about:blank"))) return true;
        if (!isSlotFrame(u)) stack += f.children();
    }
    return false;
}
#endif
// In every sandboxed frame before anything of its own (the same text in slot_guard_qt.py). Qt has no
// setting that keeps WebRTC from the network: --force-webrtc-ip-handling-policy leaves TCP and names.
inline QString frameScript() {
    return QStringLiteral(
                          "(() => {\n"
                          "  if (window === window.top || window.origin !== 'null') return;\n"
                          "  for (const k of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel', 'RTCIceCandidate', 'RTCSessionDescription', 'RTCIceTransport', 'WebTransport', 'Notification', 'BroadcastChannel', 'speechSynthesis', 'SpeechSynthesisUtterance', 'MediaMetadata', 'MediaSession']) {\n"
                          "    try { delete window[k]; if (k in window) Object.defineProperty(window, k, { value: undefined, configurable: false, writable: false }); } catch (e) { /* not there */ }\n"
                          "  }\n"
                          "  if (window.parent !== window.top) window.stop();\n"
                          "})();\n");
}
#if QT_VERSION >= QT_VERSION_CHECK(6, 8, 0)
// Whether there is a slot frame, and the tokens of those that hold a frame of their own.
struct Seen { bool any = false; QStringList inner; };
constexpr int NONE_LEFT = 10; // looks in a row without a slot frame before the guard stops looking
inline Seen seen(const QWebEngineFrame &main) {
    Seen out;
    QList<QWebEngineFrame> stack = main.children();
    while (!stack.isEmpty()) {
        const QWebEngineFrame f = stack.takeLast();
        const bool slot = isSlotFrame(f.url());
        // Named by the app's page before its first load, which may still be on its way.
        if (slot || f.htmlName().startsWith(QStringLiteral("still-slot-"))) out.any = true;
        if (!slot) stack += f.children();
        else if (!f.children().isEmpty()) out.inner << frameInfo(f.url()).first;
    }
    return out;
}
#endif
inline QString readerScript(bool there) {
    return QStringLiteral("window.StillUI && window.StillUI.slotReader && window.StillUI.slotReader(%1);")
        .arg(there ? QStringLiteral("true") : QStringLiteral("false"));
}
inline QString declareScript(bool inner) {
    return readerScript(QAccessible::isActive()) + QStringLiteral("window.StillUI && window.StillUI.slotGuard && "
                          "window.StillUI.slotGuard({ navigation: true, permissions: true, requests: true, inner: %1, host: 'qt' })")
        .arg(inner && ownProcessAsked() ? QStringLiteral("true") : QStringLiteral("false"));
}
inline QString blockedScript(const QString &token, const QString &what) {
    const QJsonObject o{ { QStringLiteral("token"), token }, { QStringLiteral("what"), what } };
    return QStringLiteral("window.StillUI && window.StillUI.slotBlocked && window.StillUI.slotBlocked(%1)")
        .arg(QString::fromUtf8(QJsonDocument(o).toJson(QJsonDocument::Compact)));
}
} // namespace still_slot

// Requests from sandboxed frames (empty or "null" initiator) go only to the
// declared hosts over https/wss, or stay data:/blob:.
class StillSlotRequestInterceptor : public QWebEngineUrlRequestInterceptor {
    Q_OBJECT
public:
    explicit StillSlotRequestInterceptor(QObject *parent = nullptr, QWebEngineUrlRequestInterceptor *app = nullptr)
        : QWebEngineUrlRequestInterceptor(parent), m_app(app) {}
    void allow(const QStringList &hosts) { for (const QString &h : hosts) m_hosts.insert(h); }
    void interceptRequest(QWebEngineUrlRequestInfo &info) override {
        if (m_app) m_app->interceptRequest(info);
        if (info.resourceType() == QWebEngineUrlRequestInfo::ResourceTypeMainFrame) return;
        if (!still_slot::isOpaque(info.initiator())) return;
        const QUrl u = info.requestUrl();
        const QString s = u.scheme();
        if (s == u"data" || s == u"blob") return;
        if ((s == u"https" || s == u"wss") && u.port() == -1 && m_hosts.contains(u.host().toLower())) return;
        info.block(true);
        emit blocked(QString(), u.host().isEmpty() ? s : u.host());
    }
signals:
    void blocked(const QString &token, const QString &what);

private:
    QWebEngineUrlRequestInterceptor *m_app;
    QSet<QString> m_hosts;
};

class StillSlotGuardPage : public QWebEnginePage {
    Q_OBJECT
public:
    explicit StillSlotGuardPage(QWebEngineProfile *profile, QObject *parent = nullptr,
                                std::function<bool(const QUrl &)> allowSubframe = {},
                                QWebEngineUrlRequestInterceptor *appInterceptor = nullptr)
        : QWebEnginePage(profile, parent), m_allowSubframe(std::move(allowSubframe)),
          m_interceptor(new StillSlotRequestInterceptor(this, appInterceptor)) {
        connect(m_interceptor, &StillSlotRequestInterceptor::blocked, this, &StillSlotGuardPage::reportBlocked);
        setUrlRequestInterceptor(m_interceptor);
        settings()->setAttribute(QWebEngineSettings::PlaybackRequiresUserGesture, true);
#if QT_VERSION >= QT_VERSION_CHECK(6, 8, 0)
        connect(this, &QWebEnginePage::permissionRequested, this, [this](QWebEnginePermission p) {
            if (ownOrigin(p.origin())) { emit appPermissionRequested(p); return; }
            p.deny();
            reportBlocked(QString(), QStringLiteral("permission:%1").arg(int(p.permissionType())));
        });
#else
        connect(this, &QWebEnginePage::featurePermissionRequested, this, [this](const QUrl &origin, QWebEnginePage::Feature f) {
            if (ownOrigin(origin)) { emit appFeatureRequested(origin, f); return; }
            setFeaturePermission(origin, f, QWebEnginePage::PermissionDeniedByUser);
            reportBlocked(QString(), QStringLiteral("permission:%1").arg(int(f)));
        });
#endif
        connect(this, &QWebEnginePage::loadFinished, this, [this](bool) { m_reader = QAccessible::isActive(); runJavaScript(still_slot::declareScript(QT_VERSION >= QT_VERSION_CHECK(6, 8, 0))); });
        QWebEngineScript script;
        script.setName(QStringLiteral("still-slot-guard"));
        script.setSourceCode(still_slot::frameScript());
        script.setInjectionPoint(QWebEngineScript::DocumentCreation);
        script.setWorldId(QWebEngineScript::MainWorld);
        script.setRunsOnSubFrames(true);
        // The profile's, not the page's: a frame's own process must have it before any frame is in it.
        if (this->profile()->scripts()->find(script.name()).isEmpty()) this->profile()->scripts()->insert(script);
#if QT_VERSION >= QT_VERSION_CHECK(6, 8, 0)
        m_looking.setInterval(100);
        m_reader = QAccessible::isActive();
        connect(&m_looking, &QTimer::timeout, this, [this] {
            if (m_reader != QAccessible::isActive()) runJavaScript(still_slot::readerScript(m_reader = !m_reader));
            const still_slot::Seen s = still_slot::seen(mainFrame());
            for (const QString &token : s.inner) {
                if (m_ended.contains(token)) continue;
                m_ended.insert(token);
                reportBlocked(token, QStringLiteral("frame"));
            }
            m_none = s.any ? 0 : m_none + 1;
            if (m_none >= still_slot::NONE_LEFT) m_looking.stop();
        });
#endif
    }

    // What the guard stopped, also sent to StillUI.slotBlocked so the module stops.
    void reportBlocked(const QString &token, const QString &what) {
        emit slotBlocked(token, what);
        runJavaScript(still_slot::blockedScript(token, what));
    }

signals:
#if QT_VERSION >= QT_VERSION_CHECK(6, 8, 0)
    void appPermissionRequested(QWebEnginePermission permission);
#else
    void appFeatureRequested(const QUrl &origin, QWebEnginePage::Feature feature);
#endif
    void slotBlocked(const QString &token, const QString &what);

protected:
    bool acceptNavigationRequest(const QUrl &url, NavigationType type, bool isMainFrame) override {
        if (isMainFrame) return QWebEnginePage::acceptNavigationRequest(url, type, isMainFrame);
        if (still_slot::isKitFrame(url)) {
            const auto [token, hosts] = still_slot::frameInfo(url);
            if (!token.isEmpty() && !m_tokens.contains(token) && bound(token)) {
                m_tokens.insert(token);
                m_interceptor->allow(hosts);
#if QT_VERSION >= QT_VERSION_CHECK(6, 8, 0)
                m_none = 0;
                m_looking.start();
#endif
                return true;
            }
        }
        if (m_allowSubframe && m_allowSubframe(url)) return true;
        reportBlocked(QString(), QStringLiteral("leave"));
        return false;
    }

private:
    QTimer m_looking;
    bool m_reader = false; // what the page was told last
    int m_none = 0;
    QSet<QString> m_ended;
    // The page holds a frame StillUI.slot made for this token that has not
    // loaded yet. The iframe's name attribute comes from the app's page
    // (htmlName, never window.name); slot frames are not searched, so a frame
    // a module makes inside its own does not count.
    bool bound(const QString &token) { // mainFrame() is not const
#if QT_VERSION >= QT_VERSION_CHECK(6, 8, 0)
        return still_slot::bound(mainFrame(), token);
#else
        Q_UNUSED(token);
        return true; // Qt before 6.8 cannot list frames: each token once
#endif
    }
    bool ownOrigin(const QUrl &origin) const {
        if (still_slot::isOpaque(origin) || still_slot::isSlotFrame(origin)) return false;
        return origin.scheme() == url().scheme() && origin.host() == url().host();
    }
    std::function<bool(const QUrl &)> m_allowSubframe;
    StillSlotRequestInterceptor *m_interceptor;
    QSet<QString> m_tokens;
};

#if QT_VERSION >= QT_VERSION_CHECK(6, 8, 0)
// For Qt Quick: a QML WebEngineView asks this object (see the top of the file).
// Same rules as StillSlotGuardPage: a child frame may only make a slot frame's
// first load, into the unloaded iframe the page named for its token; slot
// frames get no permission; requests from sandboxed frames go only to the
// declared hosts (interceptor(), set on the view's profile).
class StillSlotGuard : public QObject {
    Q_OBJECT
    // Whether the frames need looking over: the Timer's running.
    Q_PROPERTY(bool looking READ looking NOTIFY lookingChanged)
public:
    explicit StillSlotGuard(QObject *parent = nullptr, std::function<bool(const QUrl &)> allowSubframe = {},
                            QWebEngineUrlRequestInterceptor *appInterceptor = nullptr)
        : QObject(parent), m_allowSubframe(std::move(allowSubframe)),
          m_interceptor(new StillSlotRequestInterceptor(this, appInterceptor)) {
        connect(m_interceptor, &StillSlotRequestInterceptor::blocked, this, &StillSlotGuard::reportBlocked);
    }
    StillSlotRequestInterceptor *interceptor() const { return m_interceptor; }
    bool looking() const { return m_looking; }

    // Whether a navigation may go. The main frame is the app's own (true here;
    // the QML decides about it); mainFrame is WebEngineView.mainFrame.
    Q_INVOKABLE bool acceptNavigation(const QUrl &url, bool isMainFrame, const QWebEngineFrame &mainFrame) {
        if (isMainFrame) return true;
        if (still_slot::isKitFrame(url)) {
            const auto [token, hosts] = still_slot::frameInfo(url);
            if (!token.isEmpty() && !m_tokens.contains(token) && still_slot::bound(mainFrame, token)) {
                m_tokens.insert(token);
                m_interceptor->allow(hosts);
                m_none = 0;
                setLooking(true);
                return true;
            }
        }
        if (m_allowSubframe && m_allowSubframe(url)) return true;
        reportBlocked(QString(), QStringLiteral("leave"));
        return false;
    }
    // A permission request from the app's own page (true) or from anything else (deny it).
    Q_INVOKABLE bool ownOrigin(const QUrl &origin, const QUrl &page) const {
        if (still_slot::isOpaque(origin) || still_slot::isSlotFrame(origin)) return false;
        return origin.scheme() == page.scheme() && origin.host() == page.host();
    }
    Q_INVOKABLE QString declareScript() { m_reader = QAccessible::isActive(); return still_slot::declareScript(m_scripted && m_looked); }
    // What runs in every sandboxed frame first (userScripts), and the look for frames inside a module's (a Timer).
    Q_INVOKABLE QString frameScript() { m_scripted = true; return still_slot::frameScript(); }
    Q_INVOKABLE void look(const QWebEngineFrame &mainFrame) {
        m_looked = true;
        if (m_reader != QAccessible::isActive()) emit runScript(still_slot::readerScript(m_reader = !m_reader));
        const still_slot::Seen s = still_slot::seen(mainFrame);
        for (const QString &token : s.inner) {
            if (m_ended.contains(token)) continue;
            m_ended.insert(token);
            reportBlocked(token, QStringLiteral("frame"));
        }
        m_none = s.any ? 0 : m_none + 1;
        if (m_none >= still_slot::NONE_LEFT) setLooking(false);
    }
    // What the guard stopped: slotBlocked for the app, runScript for the page.
    Q_INVOKABLE void reportBlocked(const QString &token, const QString &what) {
        emit slotBlocked(token, what);
        emit runScript(still_slot::blockedScript(token, what));
    }

signals:
    void slotBlocked(const QString &token, const QString &what);
    void runScript(const QString &js);
    void lookingChanged();

private:
    void setLooking(bool on) { if (m_looking != on) { m_looking = on; emit lookingChanged(); } }
    bool m_scripted = false, m_looked = false, m_looking = true, m_reader = false;
    int m_none = 0;
    QSet<QString> m_ended;
    std::function<bool(const QUrl &)> m_allowSubframe;
    StillSlotRequestInterceptor *m_interceptor;
    QSet<QString> m_tokens;
};
#endif

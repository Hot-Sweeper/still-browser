// Qt WebEngine (C++): the host guard pack modules need. The C++ twin of
// slot_guard_qt.py, for Still Player and any other Qt Widgets/Quick host.
//
// plans/PACK-FORMAT.md, Safety. A content policy cannot stop a module's
// sandboxed frame from navigating itself (location.href, a meta refresh), so
// StillUI.slot runs no module until the host declares this guard. It refuses
// every child-frame navigation except a slot frame's first load, denies
// permissions to anything but the app's own page, keeps sandboxed frames to
// the hosts their modules declared, reports what it stopped to
// StillUI.slotBlocked and declares itself with StillUI.slotGuard.
//
//   #include "vendor/still/slot_guard_qt.h"
//   auto *page = new StillSlotGuardPage(profile, view);
//   QObject::connect(page, &StillSlotGuardPage::appPermissionRequested, ...); // not permissionRequested
//   view->setPage(page);
//
// Header only; the classes use Q_OBJECT, so list this header in the target's
// sources (CMake AUTOMOC picks it up). Needs Qt 6.8 or later for
// QWebEnginePermission; older Qt uses featurePermissionRequested.
#pragma once

#include <QJsonDocument>
#include <QJsonObject>
#include <QRegularExpression>
#include <QSet>
#include <QUrl>
#include <QUrlQuery>
#include <QWebEnginePage>
#include <QWebEngineProfile>
#include <QWebEngineSettings>
#include <QWebEngineUrlRequestInfo>
#include <QWebEngineUrlRequestInterceptor>
#include <QtGlobal>
#if QT_VERSION >= QT_VERSION_CHECK(6, 8, 0)
#include <QWebEnginePermission>
#endif
#include <functional>

namespace still_slot {
inline bool isSlotFrame(const QUrl &u) { return u.path().endsWith(QStringLiteral("/slot-frame.html")); }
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
        connect(this, &QWebEnginePage::loadFinished, this, [this](bool) {
            runJavaScript(QStringLiteral("window.StillUI && window.StillUI.slotGuard && "
                                         "window.StillUI.slotGuard({ navigation: true, permissions: true, requests: true, host: 'qt' })"));
        });
    }

    // What the guard stopped, also sent to StillUI.slotBlocked so the module stops.
    void reportBlocked(const QString &token, const QString &what) {
        emit slotBlocked(token, what);
        const QJsonObject o{ { QStringLiteral("token"), token }, { QStringLiteral("what"), what } };
        runJavaScript(QStringLiteral("window.StillUI && window.StillUI.slotBlocked && window.StillUI.slotBlocked(%1)")
                          .arg(QString::fromUtf8(QJsonDocument(o).toJson(QJsonDocument::Compact))));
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
        if (url.isLocalFile() && still_slot::isSlotFrame(url)) {
            const auto [token, hosts] = still_slot::frameInfo(url);
            if (!token.isEmpty() && !m_tokens.contains(token)) {
                m_tokens.insert(token);
                m_interceptor->allow(hosts);
                return true;
            }
        }
        if (m_allowSubframe && m_allowSubframe(url)) return true;
        reportBlocked(QString(), QStringLiteral("leave"));
        return false;
    }

private:
    bool ownOrigin(const QUrl &origin) const {
        if (still_slot::isOpaque(origin) || still_slot::isSlotFrame(origin)) return false;
        return origin.scheme() == url().scheme() && origin.host() == url().host();
    }
    std::function<bool(const QUrl &)> m_allowSubframe;
    StillSlotRequestInterceptor *m_interceptor;
    QSet<QString> m_tokens;
};

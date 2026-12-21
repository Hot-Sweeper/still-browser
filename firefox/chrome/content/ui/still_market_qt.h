// The packs marketplace for a page that may not reach the internet itself (Qt, C++).
// The twin of still_market.py; the page's side is StillUI.qtMarketFetch
// (plans/PACK-FORMAT.md, Marketplace).
//
//   auto *market = new StillMarketHost(&app);
//   channel->registerObject("market", market);
//   StillUI.packsPage(packs, { fetch: StillUI.qtMarketFetch(channel.objects.market) })   // in the page
//
// Fixed hosts, https only, also after a redirect; the size asked for is a ceiling and
// never above 25 MB; no cookies, no referrer, nothing about the person. Every marketGet
// is answered once by marketAnswer(id, json): { status, etag, body (base64) } or
// { error: "offline" | "unreachable" | "refused" | "large" }.
//
// Header only with Q_OBJECT: list it in the target's sources so AUTOMOC sees it. Needs
// Qt6::Network and Qt6::Core.
#pragma once

#include <QJsonDocument>
#include <QJsonObject>
#include <QNetworkAccessManager>
#include <QNetworkInformation>
#include <QNetworkReply>
#include <QNetworkRequest>
#include <QObject>
#include <QRegularExpression>
#include <QStringList>
#include <QUrl>

class StillMarketHost : public QObject {
  Q_OBJECT
public:
  explicit StillMarketHost(QObject *parent = nullptr) : QObject(parent) { m_net.setAutoDeleteReplies(true); }

  // The same as MARKET.hosts in still-packs.js (ui/packs/test/market-host.test.mjs keeps them so).
  static QStringList hosts() {
    return {"raw.githubusercontent.com", "github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com"};
  }
  static constexpr qint64 MaxBytes = 25 * 1024 * 1024;

  // https on a known host and nothing else in it; a redirect's target may carry GitHub's own query.
  static bool allowed(const QUrl &u, bool first = true) {
    if (!u.isValid() || u.scheme() != "https" || !hosts().contains(u.host()) || u.port(443) != 443 || !u.userInfo().isEmpty()) return false;
    return !first || (!u.hasQuery() && !u.hasFragment());
  }

  Q_INVOKABLE void marketGet(int id, const QString &url, const QString &etag, int maxBytes) {
    const QUrl u(url, QUrl::StrictMode);
    if (!allowed(u)) { fail(id, "refused"); return; }
    start(id, u, etag, maxBytes > 0 ? qMin<qint64>(maxBytes, MaxBytes) : MaxBytes, 5);
  }

signals:
  void marketAnswer(int id, const QString &json);

private:
  void answer(int id, const QJsonObject &o) {
    const QString json = QString::fromUtf8(QJsonDocument(o).toJson(QJsonDocument::Compact));
    QMetaObject::invokeMethod(this, [this, id, json] { emit marketAnswer(id, json); }, Qt::QueuedConnection);
  }
  void fail(int id, const char *why) { answer(id, {{"error", QLatin1String(why)}}); }

  void start(int id, const QUrl &u, const QString &etag, qint64 limit, int hops) {
    QNetworkRequest req(u);
    req.setHeader(QNetworkRequest::UserAgentHeader, "Still");
    req.setRawHeader("Accept-Encoding", "identity");
    req.setAttribute(QNetworkRequest::RedirectPolicyAttribute, QNetworkRequest::ManualRedirectPolicy);
    req.setAttribute(QNetworkRequest::CookieLoadControlAttribute, QNetworkRequest::Manual);
    req.setAttribute(QNetworkRequest::CookieSaveControlAttribute, QNetworkRequest::Manual);
    req.setAttribute(QNetworkRequest::AuthenticationReuseAttribute, QNetworkRequest::Manual);
    req.setAttribute(QNetworkRequest::CacheLoadControlAttribute, QNetworkRequest::AlwaysNetwork);
    req.setTransferTimeout(20000);
    static const QRegularExpression tag("^[\\x21-\\x7e]{1,200}$");
    if (tag.match(etag).hasMatch()) req.setRawHeader("If-None-Match", etag.toLatin1());
    QNetworkReply *r = m_net.get(req);
    connect(r, &QNetworkReply::downloadProgress, r, [r, limit](qint64 got, qint64 total) {
      if (got > limit || total > limit) { r->setProperty("large", true); r->abort(); }
    });
    connect(r, &QNetworkReply::finished, this, [this, r, id, etag, limit, hops] {
      if (r->property("large").toBool()) { fail(id, "large"); return; }
      const int status = r->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
      const QUrl to = r->attribute(QNetworkRequest::RedirectionTargetAttribute).toUrl();
      if (to.isValid()) {
        const QUrl next = r->url().resolved(to);
        if (!hops || !allowed(next, false)) fail(id, "refused");
        else start(id, next, etag, limit, hops - 1);
        return;
      }
      if (!status) { fail(id, offline(r->error()) ? "offline" : "unreachable"); return; }
      const bool ok = status >= 200 && status < 300;
      if (ok && r->error() != QNetworkReply::NoError) { fail(id, "unreachable"); return; }
      const QByteArray body = ok ? r->readAll() : QByteArray();
      if (body.size() > limit) { fail(id, "large"); return; }
      answer(id, {{"status", status}, {"etag", QString::fromLatin1(r->rawHeader("ETag"))}, {"body", QString::fromLatin1(body.toBase64())}});
    });
  }

  static bool offline(QNetworkReply::NetworkError e) {
    if (e == QNetworkReply::HostNotFoundError || e == QNetworkReply::TemporaryNetworkFailureError) return true;
    return QNetworkInformation::loadDefaultBackend() && QNetworkInformation::instance()->reachability() == QNetworkInformation::Reachability::Disconnected;
  }

  QNetworkAccessManager m_net;
};

// Whether a pack's sounds stay silent now (Qt, C++; plans/PACK-FORMAT.md, Sounds). The C++ twin
// of still_quiet.py, for Still Player: the computer is in Do Not Disturb, or some app plays music
// or a film. The page's side is StillUI.sounds.quietFrom.
//
//   #include "vendor/still/still_quiet_qt.h"     // needs Qt DBus (Linux)
//   m_quiet = new StillQuiet(this);              // in the bridge the page talks to
//   connect(m_quiet, &StillQuiet::changed, this, &Bridge::quietChanged);   // signal void quietChanged(bool)
//   Q_INVOKABLE void quietWatch(bool on) { m_quiet->watch(on); }
//
//   StillUI.sounds.quietFrom(StillUI.qtQuiet(bridge));    // in the page
//
// The page asks only while a pack's sounds are on; before that nothing here runs. Read are the
// notification service's Inhibited (KDE Plasma) and each media player's PlaybackStatus, nothing
// else: what plays is never asked for, and a signal's contents are never read. Where the computer
// cannot say the answer is no and the kit's own rules stay. Q_OBJECT: list this header in the
// target's sources, as slot_guard_qt.h.
#pragma once

#include <QDBusConnection>
#include <QDBusMessage>
#include <QDBusPendingCallWatcher>
#include <QDBusServiceWatcher>
#include <QDBusVariant>
#include <QObject>
#include <QStringList>
#include <QTimer>
#include <functional>
#include <memory>
#include <optional>

class StillQuiet : public QObject {
    Q_OBJECT
public:
    explicit StillQuiet(QObject *parent = nullptr, const QDBusConnection &bus = QDBusConnection::sessionBus())
        : QObject(parent), m_bus(bus) {
        m_timer.setSingleShot(true);
        m_timer.setInterval(120);
        connect(&m_timer, &QTimer::timeout, this, &StillQuiet::ask);
    }

    // changed(quiet) once after watch(true) and at every change, until watch(false).
    Q_INVOKABLE void watch(bool on) {
        if (on && m_names) { // a page that came again hears the answer again
            if (m_last) emit changed(*m_last);
            return;
        }
        if (!on) {
            if (m_names) { listen(false); m_names->deleteLater(); m_names = nullptr; }
            m_timer.stop();
            m_last.reset();
            ++m_look;
            return;
        }
        if (!m_bus.isConnected()) { emit changed(false); return; }
        listen(true);
        // Players that come or go only by their own name (arg0namespace), never everyone on the bus.
        m_names = new QDBusServiceWatcher(player() + u'*', m_bus, QDBusServiceWatcher::WatchForOwnerChange, this);
        connect(m_names, &QDBusServiceWatcher::serviceOwnerChanged, this, &StillQuiet::stir);
        ask();
    }

signals:
    void changed(bool quiet);

private slots:
    void stir() { m_timer.start(); }

private:
    static QString notify() { return QStringLiteral("org.freedesktop.Notifications"); }
    static QString notifyPath() { return QStringLiteral("/org/freedesktop/Notifications"); }
    static QString player() { return QStringLiteral("org.mpris.MediaPlayer2"); }
    static QString playerPath() { return QStringLiteral("/org/mpris/MediaPlayer2"); }
    static QString properties() { return QStringLiteral("org.freedesktop.DBus.Properties"); }

    void listen(bool on) {
        const QList<QPair<QString, QString>> from{ { notifyPath(), notify() }, { playerPath(), player() + QStringLiteral(".Player") } };
        for (const auto &[path, iface] : from) {
            const QString member = QStringLiteral("PropertiesChanged");
            if (on) m_bus.connect(QString(), path, properties(), member, { iface }, QString(), this, SLOT(stir()));
            else m_bus.disconnect(QString(), path, properties(), member, { iface }, QString(), this, SLOT(stir()));
        }
    }
    void call(const QString &to, const QString &path, const QString &iface, const QString &method, const QVariantList &args,
              std::function<void(const QVariant &)> done) {
        QDBusMessage m = QDBusMessage::createMethodCall(to, path, iface, method);
        m.setArguments(args);
        m.setAutoStartService(false);
        auto *w = new QDBusPendingCallWatcher(m_bus.asyncCall(m, 2000), this);
        connect(w, &QDBusPendingCallWatcher::finished, this, [this, w, look = m_look, done = std::move(done)] {
            w->deleteLater();
            if (look == m_look) done(w->isError() ? QVariant() : w->reply().arguments().value(0)); // an older look's answer is dropped
        });
    }
    void ask() {
        ++m_look;
        call(QStringLiteral("org.freedesktop.DBus"), QStringLiteral("/org/freedesktop/DBus"), QStringLiteral("org.freedesktop.DBus"),
             QStringLiteral("ListNames"), {}, [this](const QVariant &names) { each(names.toStringList()); });
    }
    void each(const QStringList &names) {
        // Only who is there is asked: a question to a missing service would start it.
        struct Ask { QString to, path, iface, key; QVariant want; };
        QList<Ask> asks;
        for (const QString &n : names)
            if (n.startsWith(player() + u'.')) asks.append({ n, playerPath(), player() + QStringLiteral(".Player"), QStringLiteral("PlaybackStatus"), QStringLiteral("Playing") });
        if (names.contains(notify())) asks.append({ notify(), notifyPath(), notify(), QStringLiteral("Inhibited"), true });
        if (asks.isEmpty()) { say(false); return; }
        auto left = std::make_shared<qsizetype>(asks.size());
        auto quiet = std::make_shared<bool>(false);
        for (const Ask &a : std::as_const(asks))
            call(a.to, a.path, properties(), QStringLiteral("Get"), { a.iface, a.key }, [this, left, quiet, want = a.want](const QVariant &v) {
                if (v.isValid() && v.value<QDBusVariant>().variant() == want) *quiet = true;
                if (--*left == 0) say(*quiet);
            });
    }
    void say(bool quiet) {
        if (m_last == quiet) return;
        m_last = quiet;
        emit changed(quiet);
    }

    QDBusConnection m_bus;
    QDBusServiceWatcher *m_names = nullptr;
    QTimer m_timer;
    std::optional<bool> m_last;
    quint64 m_look = 0; // the look that counts
};

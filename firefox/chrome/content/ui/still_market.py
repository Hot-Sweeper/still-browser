"""The packs marketplace for a page that may not reach the internet itself (Qt, Python).

Still Storage and Still Health keep connect-src 'none': the page asks this host, and the host
gets only what Browse packs needs. The C++ twin is still_market_qt.h, the page's side
StillUI.qtMarketFetch (plans/PACK-FORMAT.md, Marketplace).

    class Bridge(QObject):
        marketAnswer = Signal(int, str)

        @Slot(int, str, str, int)
        def marketGet(self, call, url, etag, max_bytes):
            market.get_async(url, etag, max_bytes, lambda a: self.marketAnswer.emit(call, json.dumps(a)))

    StillUI.packsPage(packs, { fetch: StillUI.qtMarketFetch(bridge) })    // in the page

Fixed hosts, https only, also after a redirect; the size asked for is a ceiling and never above
25 MB; no cookies, no referrer, nothing about the person. It never raises: an answer is
{'status', 'etag', 'body' (base64)} or {'error': 'offline' | 'unreachable' | 'refused' | 'large'}.
"""
import base64
import errno
import http.client
import re
import socket
import threading
import urllib.error
import urllib.request
from urllib.parse import urlsplit

# The same as MARKET.hosts in still-packs.js (ui/packs/test/market-host.test.mjs keeps them so).
HOSTS = ('raw.githubusercontent.com', 'github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com')
MAX_BYTES = 25 * 1024 * 1024
TIMEOUT = 20  # seconds without an answer
OFFLINE = {errno.ENETUNREACH, errno.EHOSTUNREACH, errno.ENETDOWN}


def allowed(url, first=True):
    """https on a known host and nothing else in it; a redirect's target may carry GitHub's own query."""
    try:
        u = urlsplit(url)
        port = u.port
    except ValueError:
        return False
    if u.scheme != 'https' or u.hostname not in HOSTS or port not in (None, 443) or u.username or u.password:
        return False
    return not first or not re.search(r'[?#\s]', url)


class _Redirects(urllib.request.HTTPRedirectHandler):
    max_redirections = 5

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not allowed(newurl, first=False):
            raise PermissionError(newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def get(url, etag='', max_bytes=0, opener=None):
    """One GET, blocking: call it off the main thread, or use get_async."""
    if not isinstance(url, str) or not allowed(url):
        return {'error': 'refused'}
    limit = min(max_bytes, MAX_BYTES) if isinstance(max_bytes, int) and max_bytes > 0 else MAX_BYTES
    headers = {'User-Agent': 'Still', 'Accept-Encoding': 'identity'}
    if isinstance(etag, str) and etag and re.fullmatch(r'[\x21-\x7e]{1,200}', etag):
        headers['If-None-Match'] = etag
    opener = opener or urllib.request.build_opener(_Redirects())
    try:
        with opener.open(urllib.request.Request(url, headers=headers), timeout=TIMEOUT) as r:
            length = r.headers.get('Content-Length') or ''
            if length.isdigit() and int(length) > limit:
                return {'error': 'large'}
            body = r.read(limit + 1)
            if len(body) > limit:
                return {'error': 'large'}
            return {'status': r.status, 'etag': r.headers.get('ETag') or '', 'body': base64.b64encode(body).decode('ascii')}
    except urllib.error.HTTPError as e:  # 304, 404, 503: an answer, without its body
        with e:
            return {'status': e.code, 'etag': e.headers.get('ETag') or '', 'body': ''}
    except PermissionError:
        return {'error': 'refused'}
    except (OSError, ValueError, http.client.HTTPException) as e:
        why = getattr(e, 'reason', e)
        offline = isinstance(why, socket.gaierror) or getattr(why, 'errno', None) in OFFLINE
        return {'error': 'offline' if offline else 'unreachable'}


def get_async(url, etag, max_bytes, done):
    """get on a worker thread; done(answer) runs there, so let it emit a signal."""
    threading.Thread(target=lambda: done(get(url, etag, max_bytes)), daemon=True).start()

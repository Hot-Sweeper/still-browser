// Runs before YouTube's player starts.
// YouTube remembers network stalls in its saved bandwidth record. Stalls
// logged while the computer was frozen made it play its lowest quality
// (144p) for weeks afterwards. If the record holds any stall, drop it:
// YouTube measures the connection again within a few seconds.
(() => {
  try {
    const raw = localStorage.getItem('yt-player-bandwidth');
    if (!raw) return;
    const record = JSON.parse(JSON.parse(raw).data || '{}');
    if (Array.isArray(record.interruptions) && record.interruptions.length) {
      localStorage.removeItem('yt-player-bandwidth');
    }
  } catch {
    // An unreadable record is treated the same way.
    try { localStorage.removeItem('yt-player-bandwidth'); } catch {}
  }
})();

// Route-aware first-paint guard. Home, search (also a channel's own search)
// and channel pages are always Still's, in every feed mode: YouTube's own UI
// never shows through on them. If Still's page is slow to appear, nudge it to
// render; if it still is not there, offer a reload, never the native page.
(() => {
  let nudge = 0;
  let notice = 0;
  const { speak } = window.__stillYouTubeWords;
  const CUSTOM = '#still-youtube-home,#still-youtube-search,#still-youtube-channel';
  const CHANNEL = /^\/(?:@[^/]+|channel\/[^/]+|c\/[^/]+|user\/[^/]+)(?:\/(?:videos|shorts|streams))?\/?$/i;
  const CHANNEL_SEARCH = /^\/(?:@[^/]+|channel\/[^/]+|c\/[^/]+|user\/[^/]+)\/search\/?$/i;
  function stalled() {
    document.querySelector('#still-youtube-stalled')?.remove();
    if (document.querySelector(CUSTOM) || !document.body) return;
    const box = document.createElement('div');
    box.id = 'still-youtube-stalled';
    box.textContent = `${speak('Still is loading YouTube…')} `;
    const again = document.createElement('button');
    again.type = 'button';
    again.textContent = speak('Reload');
    again.onclick = () => location.reload();
    box.appendChild(again);
    document.body.appendChild(box);
  }
  function routeSurface(event) {
    let url;
    const requested = event?.detail?.url || event?.detail?.endpoint?.commandMetadata?.webCommandMetadata?.url;
    try { url = new URL(requested || location.href, location.origin); } catch { return; }
    if (url.origin !== location.origin) return;
    const custom = url.pathname === '/'
      || (url.pathname === '/results' && url.searchParams.has('search_query'))
      || (CHANNEL_SEARCH.test(url.pathname) && url.searchParams.has('query'))
      || CHANNEL.test(url.pathname);
    const root = document.documentElement;
    if (!root) return;
    clearTimeout(nudge);
    clearTimeout(notice);
    document.querySelector('#still-youtube-stalled')?.remove();
    root.dataset.stillYoutubeSurface = custom ? 'custom' : url.pathname === '/watch' ? 'watch' : 'native';
    if (!custom) return;
    nudge = setTimeout(() => {
      if (!document.querySelector(CUSTOM)) window.dispatchEvent(new Event('still-youtube-render'));
    }, 2500);
    notice = setTimeout(stalled, 8000);
  }
  routeSurface();
  for (const name of ['yt-navigate-start', 'yt-page-data-updated', 'yt-navigate-finish']) document.addEventListener(name, routeSurface);
  window.addEventListener('popstate', routeSurface);
  window.addEventListener('still-youtube-mode-change', routeSurface);
  window.addEventListener('still-youtube-route-change', routeSurface);
})();

// Still's YouTube is always dark (OLED black, see youtube-filter.js). When
// YouTube itself is set to light (signed out with a light system theme, or
// "Appearance: Light"), its text, buttons and chips keep their light-theme
// colours: dark text on Still's black. YouTube keys its dark palette on the
// root's dark attribute, so keep that set from the first paint on.
(() => {
  const root = document.documentElement;
  if (!root) return;
  const keepDark = () => { if (!root.hasAttribute('dark')) root.setAttribute('dark', ''); };
  keepDark();
  new MutationObserver(keepDark).observe(root, { attributes: true, attributeFilter: ['dark'] });
})();

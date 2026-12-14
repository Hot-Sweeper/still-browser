// YouTube live chat runs in its own document (youtube.com/live_chat), in a
// frame beside the player or in a popout window. Still's watch-page scripts
// never reach it, so this small script does two things there:
// 1. Keeps the chat on YouTube's dark palette, like the rest of Still's
//    YouTube (youtube-chat.css adds the calm OLED look on top).
// 2. Repairs the chat when YouTube's own stylesheet did not load or apply.
//    Without it the chat falls apart into raw parts: a huge chevron, columns
//    of the digits 0 to 9 (the XP counter), bare buttons and stacked text.
(() => {
  const root = document.documentElement;
  if (!root) return;
  const keepDark = () => { if (!root.hasAttribute('dark')) root.setAttribute('dark', ''); };
  keepDark();
  new MutationObserver(keepDark).observe(root, { attributes: true, attributeFilter: ['dark'] });

  // YouTube's chat sheet lays the app out as a flex column. Unstyled, the
  // custom element keeps the browser's default display, inline.
  function styled() {
    const app = document.querySelector('yt-live-chat-app');
    return !app || getComputedStyle(app).display !== 'inline';
  }

  function youtubeSheets() {
    return [...document.querySelectorAll('link[rel~="stylesheet"]')]
      .filter((link) => /^https:\/\/www\.youtube\.com\/s\//.test(link.href));
  }

  function loaded(link) {
    try { return Boolean(link.sheet && link.sheet.cssRules.length); } catch { return Boolean(link.sheet); }
  }

  // First repair: switch disabled sheets back on and load missing ones again
  // from the network, bypassing a cached copy that may be broken.
  function refetchSheets() {
    let changed = false;
    for (const link of youtubeSheets()) {
      if (link.disabled) { link.disabled = false; changed = true; }
      if (loaded(link) || link.dataset.stillRetried) continue;
      const fresh = link.cloneNode();
      const url = new URL(link.href);
      url.searchParams.set('still', String(Date.now()));
      fresh.href = url.href;
      fresh.dataset.stillRetried = '1';
      link.dataset.stillRetried = '1';
      fresh.addEventListener('load', () => link.remove(), { once: true });
      link.after(fresh);
      changed = true;
    }
    return changed;
  }

  // Last repair: load the chat again, at most once a minute so a chat that
  // cannot load its style never loops.
  const RELOAD_KEY = 'still-chat-style-reload';
  function reloadOnce() {
    let last = 0;
    try { last = Number(sessionStorage.getItem(RELOAD_KEY)) || 0; } catch {}
    if (Date.now() - last < 60000) return;
    try { sessionStorage.setItem(RELOAD_KEY, String(Date.now())); } catch {}
    location.reload();
  }

  let checking = false;
  function check() {
    if (checking || styled()) return;
    checking = true;
    const repaired = refetchSheets();
    setTimeout(() => {
      checking = false;
      if (!styled()) reloadOnce();
    }, repaired ? 4000 : 1500);
  }

  function watch() {
    check();
    // A sheet can also be dropped later (a stalled connection, a cache
    // eviction while the chat stays open). Look again now and then; this
    // reads one computed style and costs nothing measurable.
    setInterval(check, 10000);
  }
  if (document.readyState === 'complete') watch();
  else window.addEventListener('load', () => setTimeout(watch, 1500), { once: true });
})();

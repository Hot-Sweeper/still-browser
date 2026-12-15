'use strict';
const utilityRoot = document.documentElement;
const german = navigator.language.startsWith('de');
utilityRoot.lang = german ? 'de' : 'en';

(() => {
  const scheme = matchMedia('(prefers-color-scheme: light)');
  const initial = new URLSearchParams(location.search).get('theme');
  const phone = location.pathname.endsWith('/search/editor.html') || location.pathname.endsWith('/search/timer.html');
  function paint(theme) {
    utilityRoot.dataset.stillTheme = ['light', 'dark', 'oled'].includes(theme)
      ? theme : scheme.matches ? 'light' : 'dark';
  }
  paint(initial);
  if (phone && globalThis.browser?.storage) {
    // The URL is only a first-paint hint. Use the same live theme as the
    // Android bar, even when automatic darkening of websites is disabled.
    let revision = 0;
    const update = state => paint(state ? state.mode || 'light' : initial);
    const refresh = async () => {
      const current = ++revision;
      try {
        const { dark } = await browser.storage.local.get('dark');
        if (current === revision) update(dark);
      } catch { /* Keep the launch theme if the extension is restarting. */ }
    };
    browser.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || !changes.dark) return;
      revision++;
      update(changes.dark.newValue);
    });
    window.addEventListener('pageshow', refresh);
    refresh();
    return;
  }

  // The desktop actor answers synchronously, including the distinction
  // between OLED and Dark that prefers-color-scheme alone cannot express.
  function refresh() {
    let choice = initial;
    const receive = event => {
      const { mode } = JSON.parse(event.detail);
      choice = mode || 'light';
    };
    window.addEventListener('still-dark-answer', receive);
    window.dispatchEvent(new CustomEvent('still-dark-request'));
    window.removeEventListener('still-dark-answer', receive);
    paint(choice);
  }
  window.addEventListener('still-dark-changed', refresh);
  window.addEventListener('pageshow', refresh);
  scheme.addEventListener('change', refresh);
  refresh();
})();

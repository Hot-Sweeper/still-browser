'use strict';
// Firefox follows Still's page colour preference. On Android the bar passes
// its resolved theme because it can differ from the system setting.
const utilityRoot = document.documentElement;
const german = navigator.language.startsWith('de');
utilityRoot.lang = german ? 'de' : 'en';
const utilityScheme = matchMedia('(prefers-color-scheme: light)');
function applyUtilityTheme() {
  const name = new URLSearchParams(location.search).get('theme');
  utilityRoot.dataset.stillTheme = ['light', 'dark', 'oled'].includes(name)
    ? name : utilityScheme.matches ? 'light' : 'dark';
}
applyUtilityTheme();
utilityScheme.addEventListener('change', applyUtilityTheme);

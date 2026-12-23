// Still start page and Still Search.
// Home: brand and search box; typing shows matching history instantly.
// Searching stays on this page: the box glides to the top and results from
// the local SearXNG service arrive in Still's own design, with All, Images,
// Videos, and News. The query and kind live in the URL (?q=&c=), so back,
// reload, and session restore work. Every SearXNG page Firefox would show is
// redirected here by the window layer, so Still Search is the only search UI.
const SEARCH_BASE = 'http://127.0.0.1:48230/';
const DEFAULT_CATEGORIES = ['general', 'images'];
const CATEGORIES = ['general', 'images', 'videos', 'news'];
const root = document.documentElement;
// The page's words. On the desktop build.js adds a dictionary (still-strings.js) and swaps this for it.
let localize = (text, values = {}) => text.replace(/\{(\w+)\}/g, (hole, name) => values[name] ?? hole);
/** A sentence with an element where its one {name} stands. */
const around = (sentence, node) => { const [before, after] = sentence.split(/\{\w+\}/); return [document.createTextNode(before), node, document.createTextNode(after)]; };
// On Android the native shell supplies the chosen mode, including OLED.
if (!globalThis.stillPhone) {
  const scheme = matchMedia('(prefers-color-scheme: dark)');
  const paint = () => { document.documentElement.dataset.stillTheme = scheme.matches ? 'dark' : 'light'; };
  paint();
  scheme.addEventListener('change', paint);
}

const bar = document.querySelector('#bar');
const form = document.querySelector('#search-form');
const searchField = form.querySelector('.st-search');
const input = document.querySelector('#search-input');
const clearButton = document.querySelector('#search-clear');
const panel = document.querySelector('#suggestions');
const tabs = document.querySelector('#tabs');
const layout = document.querySelector('#layout');
const results = document.querySelector('#results');
const infobox = document.querySelector('#infobox');
const brand = document.querySelector('#brand');
const motion = !matchMedia('(prefers-reduced-motion: reduce)').matches;
const EASE = 'cubic-bezier(.16, 1, .3, 1)';

let suggestions = [];
let suggestionsFor = '';
let selected = -1;
let suggestToken = 0;
let searchController = null;
let current = { query: '', category: 'general', page: 1 };
let gallery = [];

// ------------------------------------------------------------- helpers

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.filter(Boolean));
  return node;
}

// Small line icons, built as elements (no markup parsing).
const SVG_NS = 'http://www.w3.org/2000/svg';
function svgIcon(shapes) {
  const span = el('span', { class: 'glyph', 'aria-hidden': 'true' });
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  for (const [name, attributes] of shapes) {
    const node = document.createElementNS(SVG_NS, name);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    svg.append(node);
  }
  span.append(svg);
  return span;
}

const SEARCH_GLYPH = [['circle', { cx: '10.8', cy: '10.8', r: '6.8' }], ['path', { d: 'm16 16 4.2 4.2' }]];
const GO_GLYPH = [['path', { d: 'M5 12h13m-5-5 5 5-5 5' }]];

function utilityPage(query) {
  if (!/^(editor|timer|stopwatch)$/i.test(query)) return '';
  const name = query.toLowerCase();
  const file = name === 'editor' ? 'editor.html' : 'timer.html';
  const theme = document.documentElement.dataset.theme;
  return file + (theme ? '?theme=' + encodeURIComponent(theme) : '') + (name === 'stopwatch' ? '#stopwatch' : '');
}

function asAddress(value) {
  const text = value.trim();
  if (/^(https?|about|file|moz-extension):/i.test(text)) return text;
  if (!text || /\s/.test(text)) return '';
  // Let URL perform IDNA conversion before checking the host, including
  // international suffixes. Never interpret email or credentials as a host.
  const authority = text.split(/[/?#]/, 1)[0];
  if (!authority || /[@\\%]/.test(authority)) return '';
  let host;
  try { host = new URL('https://' + text).hostname; } catch { return ''; }
  if (host === 'localhost' || host === '127.0.0.1') return 'http://' + text;
  if (/^(?:[\w-]+\.)+(?:[a-z]{2,}|xn--[a-z0-9-]+)\.?$/i.test(host) ||
      /^(?:\d+\.){3}\d+(?::\d+)?$/.test(authority) || host.startsWith('[')) return 'https://' + text;
  return '';
}

function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; }
}

function prettyUrl(url) {
  try {
    const parsed = new URL(url);
    const parts = decodeURI(parsed.pathname).split('/').filter(Boolean).slice(0, 3);
    return [parsed.hostname.replace(/^www\./, ''), ...parts].join(' › ');
  } catch {
    return url;
  }
}

// A site letter, not a favicon: extension pages cannot read Firefox's icon
// cache, and a third-party favicon service would leak every result host.
function siteLetter(url) {
  const parts = hostOf(url).split('.').filter(Boolean);
  const name = parts.length > 2 && /^(co|com|org|net|ac|gov)$/.test(parts.at(-2)) ? parts.at(-3) : parts.at(-2) || parts[0] || '';
  return el('span', { class: 'letter', 'aria-hidden': 'true', 'data-icon-for': url, text: (name[0] || '·').toUpperCase() });
}

// Real site icons replace the letters once Still has them (from Firefox's
// icon store or through Still Search); the letter stays when there is none.
const iconsKnown = new Map();
function applyIcons(scope = document) {
  for (const letter of scope.querySelectorAll('.letter[data-icon-for]')) {
    const icon = iconsKnown.get(letter.dataset.iconFor);
    if (!icon) continue;
    const img = el('img', { class: 'site-icon', src: icon, alt: '', width: 16, height: 16 });
    img.addEventListener('load', () => letter.replaceWith(img), { once: true });
  }
}

function requestIcons(scope = document) {
  const urls = [...new Set([...scope.querySelectorAll('.letter[data-icon-for]')].map((node) => node.dataset.iconFor))]
    .filter((url) => !iconsKnown.has(url));
  // Typed addresses and history suggestions use only on-device icons.
  const request = scope === panel && !globalThis.stillPhone ? { local: urls } : urls.slice(0, 80);
  if (urls.length) window.dispatchEvent(new CustomEvent('still-favicons-request', { bubbles: true, detail: JSON.stringify(request) }));
  applyIcons(scope);
}

window.addEventListener('still-favicons', (event) => {
  try {
    for (const [url, icon] of Object.entries(JSON.parse(event.detail || '{}'))) {
      if (typeof icon === 'string' && icon.startsWith('data:image/')) iconsKnown.set(url, icon);
    }
  } catch {}
  applyIcons();
  paintFieldIcon();
});

const relative = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
function when(value) {
  const time = Date.parse(value || '');
  if (!Number.isFinite(time)) return '';
  const seconds = (time - Date.now()) / 1000;
  const units = [['year', 31536000], ['month', 2592000], ['week', 604800], ['day', 86400], ['hour', 3600], ['minute', 60]];
  for (const [unit, size] of units) if (Math.abs(seconds) >= size) return relative.format(Math.round(seconds / size), unit);
  return relative.format(0, 'minute');
}

// Upstream fields are sometimes the literal text "null" or padded; tidy them.
function clean(value) {
  const text = typeof value === 'string' ? value.replace(/\s*\bnull\s*$/i, '').trim() : '';
  return text === 'null' ? '' : text;
}

function safeHttp(url) {
  return /^https:\/\//i.test(url || '') ? url : '';
}

// --------------------------------------------------------- suggestions

// "(24) YouTube" -> "YouTube": unread counts are not part of a page's name.
function tidyTitle(title) {
  return String(title || '').replace(/^\(\d+\+?\)\s*/, '').trim();
}

async function historyMatches(query) {
  const lower = query.toLowerCase();
  // On the phone (android/.../still-ext/search/phone.js) history comes from the app.
  const ask = globalThis.stillPhone?.history || ((text) => browser.runtime.sendMessage({ type: 'history-search', text }));
  const items = await ask(query).catch(() => []);
  const scored = new Map();
  const sites = new Map();
  for (const item of items || []) {
    if (!/^https?:/i.test(item.url)) continue;
    let parsed;
    try { parsed = new URL(item.url); } catch { continue; }
    const host = parsed.hostname.replace(/^www\./, '');
    const stem = host.split('.')[0];
    const title = tidyTitle(item.title);
    const visits = Number(item.visitCount) || 0;
    const typed = Number(item.typedCount) || 0;
    let score = Math.min(160, Math.log2(visits + 1) * 24) + Math.min(120, typed * 20);
    if (host.startsWith(lower)) score += 900;
    else if (host.includes(lower)) score += 500;
    if (title.toLowerCase().startsWith(lower)) score += 400;
    else if (title.toLowerCase().includes(lower)) score += 250;
    score -= Math.min(260, parsed.pathname.length * 4 + parsed.search.length * 2);
    // Typing the start of a site's name suggests the site itself first.
    if (stem.startsWith(lower) || host.startsWith(lower)) {
      const root = `${parsed.origin}/`;
      const site = sites.get(root) || { url: root, host, visits: 0, typed: 0, title: '' };
      site.visits += visits;
      site.typed += typed;
      if (parsed.pathname === '/' && title) site.title = title;
      sites.set(root, site);
    }
    // One entry per page title on a site (the same page under many URLs).
    const key = `${host}|${title.toLowerCase() || parsed.pathname}`;
    const existing = scored.get(key);
    if (!existing || existing.score < score) scored.set(key, { url: item.url, title: title || host, label: prettyUrl(item.url), score });
  }
  for (const site of sites.values()) {
    const name = site.title || site.host.split('.')[0].replace(/^./, (c) => c.toUpperCase());
    const score = 1400 + Math.min(300, Math.log2(site.visits + 1) * 40) + Math.min(200, site.typed * 25);
    scored.set(`${site.host}|site`, { url: site.url, title: name, label: site.host, score });
  }
  const unique = new Map();
  for (const match of [...scored.values()].sort((x, y) => y.score - x.score)) {
    const key = match.url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');
    if (!unique.has(key)) unique.set(key, match);
  }
  return [...unique.values()].slice(0, 5);
}

// "youtube.com/@Cytrena": the part that tells pages on one site apart.
function shortUrl(url) {
  try {
    const parsed = new URL(url);
    const path = decodeURI(parsed.pathname).replace(/\/$/, '');
    return `${parsed.hostname.replace(/^www\./, '')}${path}`;
  } catch {
    return url;
  }
}

const magnifier = form.querySelector('.st-search > svg');
function paintFieldIcon() {
  const url = !panel.hidden && suggestions[selected]?.url;
  const src = url && iconsKnown.get(url);
  const previous = form.querySelector('.st-search > img');
  if (previous && previous.src === src) return;
  previous?.remove();
  magnifier.style.display = src ? 'none' : '';
  if (src) magnifier.after(el('img', { class: 'site-icon', src, alt: '' }));
}

function paintSelection() {
  paintFieldIcon();
  [...panel.children].forEach((node, index) => {
    node.classList.toggle('selected', index === selected);
    node.setAttribute('aria-selected', String(index === selected));
  });
}

function hideSuggestions() {
  panel.hidden = true;
  paintFieldIcon();
  form.classList.remove('open');
  suggestions = [];
  selected = -1;
}

async function renderSuggestions() {
  const query = input.value.trim();
  const token = ++suggestToken;
  if (!query || utilityPage(query) || query === current.query) { hideSuggestions(); return; }
  const address = asAddress(query);
  const direct = address && /^https?:\/\//i.test(address) && !globalThis.stillPhone;
  const matches = address ? [] : await historyMatches(query);
  if (token !== suggestToken) return;
  suggestionsFor = query;
  // Only real matches open the list; Enter already searches or opens an
  // address, so a lone "search for what you typed" row adds nothing.
  if (!matches.length && !direct) { hideSuggestions(); return; }
  suggestions = direct ? [{ kind: 'page', url: address, title: localize('Go to {address}', { address: query }), label: '' }] : [
    ...matches.map((match) => ({ kind: 'page', ...match })),
    { kind: 'search', title: query, label: localize('Search') }
  ];
  // Prefer a strong history hit (typed the start of a site) over searching.
  selected = matches[0]?.score >= 900 ? 0 : suggestions.length - 1;
  panel.replaceChildren(...suggestions.map((item, index) => {
    const glyph = item.kind === 'page' ? siteLetter(item.url) : svgIcon(SEARCH_GLYPH);
    const row = el('button', { type: 'button', role: 'option', class: `suggestion ${item.kind}` },
      glyph,
      el('span', { class: 'title', text: item.title }),
      direct ? null : el('span', { class: 'detail', text: item.kind === 'page' ? shortUrl(item.url) : item.label }));
    row.title = item.kind === 'page' ? `${item.title}\n${item.url}` : localize('Search for {query}', { query: item.title });
    row.addEventListener('mousedown', (event) => event.preventDefault());
    row.addEventListener('mouseenter', () => { selected = index; paintSelection(); });
    row.addEventListener('click', () => choose(item));
    return row;
  }));
  panel.hidden = false;
  form.classList.add('open');
  paintSelection();
  requestIcons(panel);
}

function choose(item) {
  hideSuggestions();
  if (item.kind === 'search') search(input.value.trim(), { category: current.category });
  else location.href = item.url;
}

// ------------------------------------------------------- view changes

// Moves the search bar between its centered and top positions smoothly.
function setView(view, { animate = true } = {}) {
  if (root.dataset.view === view) return;
  const before = bar.getBoundingClientRect();
  root.dataset.view = view;
  tabs.hidden = view !== 'results';
  layout.hidden = view !== 'results';
  if (!animate || !motion) return;
  const after = bar.getBoundingClientRect();
  bar.animate([
    { transform: `translate(${before.left - after.left}px, ${before.top - after.top}px)` },
    { transform: 'none' }
  ], { duration: 440, easing: EASE });
  if (view === 'results') {
    tabs.animate([{ opacity: 0, transform: 'translateY(-6px)' }, { opacity: 1, transform: 'none' }], { duration: 300, delay: 120, easing: EASE, fill: 'backwards' });
  } else {
    brand.animate([{ opacity: 0, transform: 'scale(.96)' }, { opacity: 1, transform: 'none' }], { duration: 320, delay: 60, easing: EASE, fill: 'backwards' });
  }
}

// Keep built DOM panes per category for the active query so switching
// between All and Images never rebuilds the list or re-decodes images.
let paneQuery = '';
const renderedPanes = new Map();

function savePane() {
  if (!current.query || !results.childElementCount || results.querySelector('.skeleton, .notice')) return;
  const frag = document.createDocumentFragment();
  frag.append(...results.childNodes);
  const boxFrag = document.createDocumentFragment();
  boxFrag.append(...infobox.childNodes);
  renderedPanes.set(current.category, {
    results: frag,
    infobox: boxFrag,
    hasInfobox: !infobox.hidden && boxFrag.childNodes.length > 0,
    gallery: current.category === 'images' ? [...gallery] : [],
    masonry: current.category === 'images' ? { ...masonry } : null,
    page: current.page,
    scrollY: window.scrollY,
    busySummary: !!frag.querySelector('.summary[aria-busy="true"]')
  });
}

function visibleCategories() {
  return [...tabs.querySelectorAll('[role="tab"]:not([hidden])')].map((tab) => tab.dataset.category);
}

// The underline glides to the chosen kind of results.
function paintTabs(animate = true) {
  const indicator = tabs.querySelector('.tab-indicator');
  let active = null;
  for (const tab of tabs.querySelectorAll('[role="tab"]')) {
    const kind = tab.dataset.category;
    if (!DEFAULT_CATEGORIES.includes(kind)) tab.hidden = kind !== current.category;
    const on = kind === current.category;
    tab.setAttribute('aria-selected', String(on));
    tab.tabIndex = on ? 0 : -1;
    if (on) active = tab;
  }
  if (!active) return;
  indicator.style.transition = animate && motion ? '' : 'none';
  indicator.style.transform = `translateX(${active.offsetLeft}px) scaleX(${active.offsetWidth / 100})`;
}

function skeleton(category) {
  if (category === 'images') {
    // Same column layout as the real grid, so nothing jumps when images land.
    const count = columnCount(results.clientWidth || Math.min(window.innerWidth - 48, 1600));
    const heights = [150, 210, 170, 240, 160, 200, 230, 150, 190, 220, 170, 160];
    return [el('div', { class: 'image-grid', 'aria-hidden': 'true' },
      ...Array.from({ length: count }, (_, column) => el('div', { class: 'image-column' },
        ...[0, 1, 2].map((row) => el('i', { class: 'skeleton-tile', style: `height:${heights[(column * 3 + row) % heights.length]}px` })))))];
  }
  return Array.from({ length: 6 }, () => el('div', { class: `skeleton${category === 'videos' ? ' with-thumb' : ''}`, 'aria-hidden': 'true' },
    category === 'videos' ? el('i', { class: 'thumb' }) : null,
    el('div', { class: 'lines' }, el('i'), el('i'), el('i'), el('i'))));
}

function notice(title, detail, retry) {
  const box = el('div', { class: 'notice', role: 'status' }, el('strong', { text: title }), document.createTextNode(detail));
  if (retry) {
    const button = el('button', { type: 'button', text: localize('Try again') });
    button.addEventListener('click', retry);
    box.append(el('br'), button);
  }
  return box;
}

// ------------------------------------------------------------- search

async function fetchResults(query, category, page, signal) {
  const url = new URL('search', SEARCH_BASE);
  url.searchParams.set('q', query);
  url.searchParams.set('format', 'json');
  url.searchParams.set('categories', category);
  if (page > 1) url.searchParams.set('pageno', String(page));
  // The service starts with the browser; give it a moment if it is waking.
  const deadline = Date.now() + 9000;
  for (;;) {
    try {
      const response = await fetch(url, { signal, cache: 'no-store' });
      if (!response.ok) throw Object.assign(new Error(`status ${response.status}`), { status: response.status });
      return await response.json();
    } catch (error) {
      if (signal.aborted) throw error;
      if (Date.now() > deadline || error.status) throw error;
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  }
}

// Found results, kept for a while per search and kind, so switching between
// kinds never searches again. One request per search and kind, whoever asks.
const RESULTS_KEEP_MS = 10 * 60 * 1000;
const resultCache = new Map();         // "kind\nquery" -> { at, promise, data }

function knownResults(query, category) {
  const hit = resultCache.get(`${category}\n${query}`);
  return hit && Date.now() - hit.at < RESULTS_KEEP_MS ? hit.data || null : null;
}

function cachedResults(query, category, signal) {
  const key = `${category}\n${query}`;
  let hit = resultCache.get(key);
  if (!hit || Date.now() - hit.at > RESULTS_KEEP_MS) {
    // Its own controller: a search that is replaced does not cancel what another one waits for.
    hit = { at: Date.now(), data: null, promise: null };
    hit.promise = fetchResults(query, category, 1, new AbortController().signal).then((data) => {
      // An answer with nothing in it is not kept, so the next look tries again.
      if (data?.results?.length) hit.data = data; else resultCache.delete(key);
      return data;
    }, (error) => { resultCache.delete(key); throw error; });
    resultCache.set(key, hit);
    if (resultCache.size > 40) resultCache.delete(resultCache.keys().next().value);
  }
  if (!signal) return hit.promise;
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    hit.promise.then(resolve, reject);
  });
}

// Moves [nodes] from where they were to where [change] puts them, on a soft
// spring with a hair of overshoot, instead of a jump.
function glide(nodes, change) {
  const before = nodes.map((node) => node.getBoundingClientRect());
  change();
  if (!motion) return;
  nodes.forEach((node, index) => {
    const after = node.getBoundingClientRect();
    const dx = before[index].left - after.left;
    const dy = before[index].top - after.top;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
    node.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }],
      { duration: 520, easing: 'cubic-bezier(.2, 1.12, .32, 1)' });
  });
}

function arrive(node, index) {
  if (!motion) return node;
  node.classList.add('arrive');
  node.style.setProperty('--delay', `${Math.min(index, 9) * 26}ms`);
  node.addEventListener('animationend', () => node.classList.remove('arrive'), { once: true });
  return node;
}

function webResult(item, index) {
  return arrive(el('a', { class: 'result', href: item.url },
    el('div', { class: 'site' }, siteLetter(item.url), el('span', { text: prettyUrl(item.url) }),
      item.publishedDate ? el('time', { text: when(item.publishedDate) }) : null),
    el('h3', { text: item.title || hostOf(item.url) }),
    clean(item.content) ? el('p', { text: clean(item.content) }) : null), index);
}

function newsResult(item, index) {
  const thumb = safeHttp(item.thumbnail || item.img_src);
  const image = thumb ? el('img', { class: 'thumb', src: thumb, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' }) : null;
  image?.addEventListener('error', () => image.remove(), { once: true });
  return arrive(el('a', { class: `result news${thumb ? ' has-thumb' : ''}`, href: item.url },
    el('div', { class: 'body' },
      el('div', { class: 'site' }, siteLetter(item.url), el('span', { text: item.source || hostOf(item.url) }),
        item.publishedDate ? el('time', { text: when(item.publishedDate) }) : null),
      el('h3', { text: item.title || hostOf(item.url) }),
      item.content ? el('p', { text: item.content }) : null),
    image), index);
}

function videoResult(item, index) {
  const thumb = safeHttp(item.thumbnail || item.img_src);
  const meta = [item.author || item.source || hostOf(item.url), item.length, when(item.publishedDate)].filter(Boolean).join(' · ');
  const frame = el('div', { class: 'video-thumb' });
  if (thumb) {
    const img = el('img', { src: thumb, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' });
    img.addEventListener('error', () => img.remove(), { once: true });
    frame.append(img);
  }
  return arrive(el('a', { class: 'result video', href: item.url }, frame,
    el('div', { class: 'body' },
      el('h3', { text: item.title || hostOf(item.url) }),
      el('div', { class: 'site' }, siteLetter(item.url), el('span', { text: meta })),
      item.content ? el('p', { text: item.content }) : null)), index);
}

// Images keep their real proportions (space reserved from the reported
// resolution), and open in an in-page preview instead of a new tab.
function imageResult(item, index) {
  const src = safeHttp(item.thumbnail_src || item.img_src);
  if (!src) return null;
  const [width, height] = String(item.resolution || '').split(/\D+/).map(Number);
  const aspect = width && height ? Math.min(3, Math.max(0.33, width / height)) : 4 / 3;
  const ratio = `${aspect} / 1`;
  const img = el('img', { src, alt: item.title || '', loading: 'lazy', referrerpolicy: 'no-referrer', style: `aspect-ratio:${ratio}` });
  const tile = el('button', { type: 'button', class: 'image-tile', title: item.title || '', 'aria-label': `${localize('Preview')}: ${item.title || hostOf(item.url)}` },
    img, el('span', { class: 'caption', text: item.source || hostOf(item.url) }));
  tile.dataset.aspect = String(aspect);
  img.addEventListener('error', () => tile.remove(), { once: true });
  const position = gallery.push({ item, tile, img }) - 1;
  tile.addEventListener('click', () => openLightbox(position));
  return arrive(tile, index);
}

// Pinterest-style image layout: every tile goes into the currently shortest
// column, using the image's known proportions. Columns stay level, the whole
// width is used, and loading more never moves tiles already on screen.
const masonry = { grid: null, columns: [], heights: [], tiles: [] };
const TILE_WIDTH = 236;
const TILE_GAP = 12;

function columnCount(width) {
  return Math.max(2, Math.floor((width + TILE_GAP) / (TILE_WIDTH + TILE_GAP)));
}

function createMasonry() {
  masonry.grid = el('div', { class: 'image-grid' });
  masonry.tiles = [];
  layoutMasonry();
  return masonry.grid;
}

function layoutMasonry() {
  const grid = masonry.grid;
  if (!grid) return;
  const width = (grid.isConnected ? grid.clientWidth : 0) || results.clientWidth || Math.min(window.innerWidth - 48, 1600);
  const count = columnCount(width);
  if (masonry.columns.length === count && grid.isConnected) return;
  masonry.columns = Array.from({ length: count }, () => el('div', { class: 'image-column' }));
  masonry.heights = new Array(count).fill(0);
  grid.replaceChildren(...masonry.columns);
  const tiles = masonry.tiles;
  masonry.tiles = [];
  masonryAdd(tiles, { animate: false });
}

function masonryAdd(tiles, { animate = true } = {}) {
  for (const tile of tiles) {
    let shortest = 0;
    for (let i = 1; i < masonry.heights.length; i++) if (masonry.heights[i] < masonry.heights[shortest]) shortest = i;
    masonry.columns[shortest].append(tile);
    masonry.heights[shortest] += 1 / Number(tile.dataset.aspect || 1.33) + TILE_GAP / TILE_WIDTH;
    masonry.tiles.push(tile);
    if (!animate) tile.classList.remove('arrive');
  }
}

let masonryResize = 0;
window.addEventListener('resize', () => {
  clearTimeout(masonryResize);
  masonryResize = setTimeout(() => { if (current.category === 'images') layoutMasonry(); }, 120);
});

// Images load the next batch as you near the bottom, like Pinterest.
const nearBottom = new IntersectionObserver((entries) => {
  for (const entry of entries) {
    if (entry.isIntersecting && current.category === 'images' && !entry.target.disabled) entry.target.click();
  }
}, { rootMargin: '900px 0px' });

// An engine's own summary (an answer or the topic panel) comes as plain text.
// Mark what to look at, as the AI summary does: the topic's name and the
// query's names where they appear capitalised, then dates and figures. Each
// thing is marked once, so the text stays calm.
const MONTH = '(?:Jan(?:uary|uar)?|Feb(?:ruary|ruar)?|M(?:arch|ärz)|Apr(?:il)?|Ma[iy]|June?|Juni|July?|Juli|Aug(?:ust)?|Sep(?:tember)?|O[ck]t(?:ober)?|Nov(?:ember)?|De[cz](?:ember)?)';
const FIGURES = new RegExp([
  `\\b\\d{1,2}\\.?\\s${MONTH}\\s\\d{3,4}\\b`,
  `\\b${MONTH}\\s\\d{1,2},?\\s\\d{3,4}\\b`,
  `\\b\\d[\\d.,]*\\s?(?:%|percent|Prozent|(?:k|c|m)?m\\b|km²|ft\\b|feet\\b|metres?\\b|meters?\\b|kg\\b|tonnes?\\b|°C|°F|(?:million|billion|Millionen|Milliarden)\\b)`,
  '\\b(?:1[0-9]|20)\\d{2}\\b'
].join('|'), 'g');
const PLAIN_WORDS = new Set('the a an of and or in on at to for from by with what when where who whom whose which why how is are was were be been did does do has have had der die das ein eine und oder wie was wer wann wo warum ist sind war waren hat haben von zu mit im am'.split(' '));
function emphasised(text, query, topic) {
  const words = [...new Set(String(query || '').toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || [])].filter((word) => !PLAIN_WORDS.has(word));
  const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const name = words.length ? `(?:${words.map(escape).join('|')})` : '';
  const patterns = [
    topic && topic.length > 2 ? escape(topic) : '',
    name ? `\\b${name}(?:\\s+${name})*\\b` : '',
    FIGURES.source
  ].filter(Boolean);
  const any = new RegExp(patterns.join('|'), 'giu');
  const nodes = [];
  const marked = new Set();
  let last = 0;
  for (const match of text.matchAll(any)) {
    const part = match[0];
    const key = part.toLowerCase();
    // Query words count only as names (capitalised in the text), never "built" or "tall".
    const isFigure = new RegExp(`^(?:${FIGURES.source})$`, 'u').test(part);
    const isTopic = topic && key === topic.toLowerCase();
    const inMarked = [...marked].some((done) => done !== key && ` ${done} `.includes(` ${key} `));
    // A lone query word capitalised only because a sentence starts with it is no name.
    const sentenceStart = !/\s/.test(part) && /(?:^|[.!?]\s+)$/.test(text.slice(0, match.index));
    if (marked.has(key) || inMarked || (!isFigure && !isTopic && sentenceStart) || (!isFigure && !isTopic && !/^\p{Lu}/u.test(part))) continue;
    marked.add(key);
    if (match.index > last) nodes.push(document.createTextNode(text.slice(last, match.index)));
    nodes.push(el('strong', { text: part }));
    last = match.index + part.length;
  }
  if (last < text.length) nodes.push(document.createTextNode(text.slice(last)));
  return nodes;
}

// Does the engine already answer the question itself? Then no AI summary.
function engineSummary(data) {
  const box = clean((data.infoboxes || [])[0]?.content);
  const answers = (data.answers || []).map((answer) => clean(typeof answer === 'string' ? answer : answer?.answer));
  return box.length >= 120 || answers.some((text) => text.length >= 80);
}

function renderInfobox(data) {
  const box = (data.infoboxes || [])[0];
  infobox.replaceChildren();
  infobox.hidden = !box;
  layout.classList.toggle('has-infobox', Boolean(box));
  if (!box) return;
  const image = safeHttp(box.img_src);
  const facts = (box.attributes || []).map((fact) => ({ label: clean(fact.label), value: clean(fact.value) }))
    .filter((fact) => fact.label && fact.value).slice(0, 6);
  const links = (box.urls || []).filter((link) => safeHttp(link.url)).slice(0, 5);
  const picture = image ? el('img', { class: 'infobox-image', src: image, alt: '', referrerpolicy: 'no-referrer' }) : null;
  picture?.addEventListener('error', () => picture.remove(), { once: true });
  // append() would print empty parts as the text "null"; drop them first.
  infobox.append(...[
    picture,
    el('h2', { text: clean(box.infobox) || clean(box.title) }),
    clean(box.content) ? el('p', {}, ...emphasised(clean(box.content), current.query, clean(box.infobox) || clean(box.title))) : null,
    facts.length ? el('dl', {}, ...facts.flatMap((fact) => [el('dt', { text: fact.label }), el('dd', { text: fact.value })])) : null,
    links.length ? el('div', { class: 'infobox-links' }, ...links.map((link) => el('a', { href: link.url, text: link.title || hostOf(link.url) }))) : null
  ].filter(Boolean));
  if (motion) infobox.animate([{ opacity: 0, transform: 'translateX(8px)' }, { opacity: 1, transform: 'none' }], { duration: 320, delay: 80, easing: EASE, fill: 'backwards' });
}

function renderPage(data, query, category, page) {
  const nodes = [];
  if (page === 1) {
    for (const correction of data.corrections || []) {
      const link = el('a', { href: `?q=${encodeURIComponent(correction)}`, text: correction });
      link.addEventListener('click', (event) => { event.preventDefault(); search(correction, { category }); });
      nodes.push(el('div', { class: 'correction' }, ...around(localize('Did you mean {word}?'), link)));
    }
    if (category === 'general') {
      // Skip answers that only repeat the topic panel's summary.
      const summary = clean((data.infoboxes || [])[0]?.content).slice(0, 80);
      for (const answer of data.answers || []) {
        const text = clean(typeof answer === 'string' ? answer : answer.answer);
        if (text && !(summary && text.startsWith(summary.slice(0, 60)))) nodes.push(el('div', { class: 'answer' }, ...emphasised(text, query, clean((data.infoboxes || [])[0]?.infobox))));
      }
    }
  }
  const seen = new Set([...results.querySelectorAll('a[href]')].map((node) => node.href));
  const items = (data.results || []).filter((item) => /^https?:/i.test(item.url) && !seen.has(item.url));
  const make = { general: webResult, news: newsResult, videos: videoResult, images: imageResult }[category];
  const built = items.map((item, index) => make(item, index)).filter(Boolean);
  if (category === 'images') {
    const grid = page > 1 && masonry.grid?.isConnected ? masonry.grid : createMasonry();
    masonryAdd(built);
    if (page === 1) nodes.push(grid);
  } else {
    nodes.push(...built);
  }
  if (page === 1 && !built.length) {
    const refusing = (data.unresponsive_engines || []).map(([name]) => name);
    if (refusing.length) {
      // Engines that rate-limit or demand a CAPTCHA return nothing; say so
      // instead of claiming the web has no results.
      nodes.push(notice(localize('Search engines are not answering right now'),
        localize('{engines} refused this search, usually because of too many requests from this connection. Try again in a few minutes.', { engines: refusing.join(', ') }),
        () => search(query, { category, push: false, animate: false })));
    } else {
      nodes.push(notice(localize('No results'), localize('Still Search found nothing for “{query}”. Try fewer or different words.', { query })));
    }
  }
  return { nodes, count: built.length };
}

function moreButton(query, category, page) {
  const button = el('button', { type: 'button', class: 'more', text: localize('More results') });
  button.addEventListener('click', async () => {
    button.disabled = true;
    button.textContent = localize('Loading…');
    const controller = new AbortController();
    searchController = controller;
    try {
      const data = await fetchResults(query, category, page + 1, controller.signal);
      if (current.query !== query || current.category !== category) return;
      const { nodes, count } = renderPage(data, query, category, page + 1);
      const next = count ? moreButton(query, category, page + 1) : null;
      button.replaceWith(...nodes, ...(next ? [next] : []));
      if (next && category === 'images') nearBottom.observe(next);
      current.page = page + 1;
      requestIcons(results);
    } catch {
      if (current.query !== query) return;
      button.disabled = false;
      button.textContent = localize('More results');
    }
  });
  return button;
}

function stateUrl(query, category) {
  const query_ = new URLSearchParams({ q: query });
  if (category !== 'general') query_.set('c', category);
  return `${location.pathname}?${query_}`;
}

async function search(query, { category = 'general', push = true, animate = true } = {}) {
  query = query.trim();
  if (!query) return;
  const tool = push && utilityPage(query);
  if (tool) { location.href = tool; return; }
  if (!CATEGORIES.includes(category)) category = 'general';
  const address = asAddress(query);
  if (address) { location.href = address; return; }
  // Another engine chosen in Still's settings answers instead of Still Search.
  const { searchUrl } = await localConfig;
  // Only for a search made now: restored or revisited result pages stay.
  if (push && /^https?:\/\//.test(searchUrl || '') && category === 'general') {
    location.href = searchUrl.replace('{q}', encodeURIComponent(query));
    return;
  }
  hideSuggestions();
  input.value = query;
  paintClear();
  // The search is made: the box lets go, so no cursor keeps blinking in it.
  // Typing anywhere on the page still goes straight back to it.
  if (document.activeElement === input) input.blur();
  summaryController?.abort();
  const sameQuery = current.query === query;
  if (sameQuery && current.category !== category) savePane();
  if (paneQuery !== query) { renderedPanes.clear(); paneQuery = query; }
  current = { query, category, page: 1 };
  gallery = [];
  document.title = `${query} · Still Search`;
  const url = stateUrl(query, category);
  if (push && `${location.pathname}${location.search}` !== url) history.pushState({}, '', url);
  searchController?.abort();
  const controller = new AbortController();
  searchController = controller;
  const saved = sameQuery ? renderedPanes.get(category) : null;
  // Respond at once: the bar moves and result shapes appear immediately.
  // Results already found for this search (switching back from Images, say)
  // come straight back, with no shapes and no new search.
  const known = knownResults(query, category);
  if (!saved && !known) results.replaceChildren(...skeleton(category));
  if (!saved) {
    infobox.hidden = true;
    layout.classList.remove('has-infobox');
  }
  const wasResults = root.dataset.view === 'results';
  // Images use the whole width on desktop: the bar and the kinds glide to their new place.
  if (wasResults && !phoneViewer && root.dataset.category !== category) glide([bar, tabs], () => { root.dataset.category = category; });
  else root.dataset.category = category;
  setView('results', { animate });
  paintTabs(wasResults);
  if (saved) {
    renderedPanes.delete(category);
    results.replaceChildren(saved.results);
    infobox.replaceChildren(saved.infobox);
    infobox.hidden = !saved.hasInfobox;
    layout.classList.toggle('has-infobox', saved.hasInfobox);
    if (category === 'images') {
      gallery = saved.gallery;
      Object.assign(masonry, saved.masonry);
      layoutMasonry();
      const more = results.querySelector(':scope > .more');
      if (more) nearBottom.observe(more);
    }
    current.page = saved.page;
    window.scrollTo({ top: saved.scrollY });
    if (category === 'general' && saved.busySummary) {
      results.querySelector('.summary')?.remove();
      if (known) renderSummary(known, query);
    }
    return;
  }
  window.scrollTo({ top: 0 });
  try {
    const data = known || await cachedResults(query, category, controller.signal);
    await localConfig; // the page's words
    if (controller.signal.aborted || current.query !== query || current.category !== category) return;
    const { nodes, count } = renderPage(data, query, category, 1);
    const extra = [];
    const related = category === 'general' ? (data.suggestions || []).slice(0, 6) : [];
    if (related.length) {
      const row = el('div', { class: 'related' }, document.createTextNode(`${localize('Related')}: `));
      for (const text of related) {
        const link = el('a', { href: `?q=${encodeURIComponent(text)}`, text });
        link.addEventListener('click', (event) => { event.preventDefault(); search(text); });
        row.append(link);
      }
      extra.push(row);
    }
    const more = count >= 8 ? moreButton(query, category, 1) : null;
    results.replaceChildren(...nodes, ...(more ? [more] : []), ...extra);
    if (category === 'images') {
      layoutMasonry();
      if (more) nearBottom.observe(more);
    }
    if (category === 'general') { renderInfobox(data); renderSummary(data, query); }
    requestIcons(results);
    // Images are the next thing most often wanted: found quietly, so the
    // switch shows them at once.
    if (category === 'general') setTimeout(() => { if (current.query === query) cachedResults(query, 'images').catch(() => {}); }, 350);
  } catch {
    if (controller.signal.aborted || current.query !== query) return;
    results.replaceChildren(notice(localize('Still Search is not responding'),
      localize('The local search service did not answer. It starts with Still; if this keeps happening, restart Still.'),
      () => search(query, { category, push: false, animate: false })));
  }
}

// ------------------------------------------------------------ summary
// A short answer above the results, written by the user's own GridAPI (a
// local model on their GPU server) from the results on this page. It
// streams in, cites results as [1], [2], and takes follow-up questions.
// Still writes the address into local-config.json on this machine (from
// GridUI's settings or the still.search.ai pref); without one, no summary.

const SUMMARY_SOURCES = 8;
const FOLLOW_GLYPH = [['path', { d: 'M5 7.5h9.5a4.5 4.5 0 0 1 0 9H9M8.5 4 5 7.5 8.5 11' }]];
const COPY_GLYPH = [
  ['rect', { x: 9, y: 9, width: 11, height: 11, rx: 2 }],
  ['path', { d: 'M15 9V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h3' }]
];
const CHECK_GLYPH = [['path', { d: 'M5 12.5 9.5 17 19 7.5' }]];
const ARROW_GLYPH = [['path', { d: 'M5 12h14M13.5 6.5 19 12l-5.5 5.5' }]];
const summaryCache = new Map();        // query -> { messages, turns }
let summaryController = null;
const localConfig = fetch('local-config.json', { cache: 'no-store' })
  .then((response) => (response.ok ? response.json() : {}))
  .catch(() => ({}));
const aiConfig = localConfig.then((config) => (/^https?:\/\//.test(config.aiEndpoint || '') ? config : {}));

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];
const MONTHS = Object.freeze({
  jan: 1, january: 1, januar: 1,
  feb: 2, february: 2, februar: 2,
  mar: 3, march: 3, maerz: 3, 'märz': 3, mrz: 3,
  apr: 4, april: 4,
  may: 5, mai: 5,
  jun: 6, june: 6, juni: 6,
  jul: 7, july: 7, juli: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10, okt: 10, oktober: 10,
  nov: 11, november: 11,
  dec: 12, december: 12, dez: 12, dezember: 12
});
const MONTH_PATTERN = 'jan(?:uary|uar)?|feb(?:ruary|ruar)?|mar(?:ch)?|m(?:ä|ae)rz|mrz|apr(?:il)?|may|mai|jun(?:e|i)?|jul(?:y|i)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|okt(?:ober)?|nov(?:ember)?|dec(?:ember)?|dez(?:ember)?';

function isoDate(value) {
  if (!value) return '';
  if (typeof value === 'string') {
    const m = /^(\d{4}-\d{2}-\d{2})/.exec(value.trim());
    if (m) return m[1];
  }
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function fullYearsSince(year, month, day, now) {
  if (year < 1800 || year > now.getFullYear() || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const check = new Date(year, month - 1, day);
  if (check.getFullYear() !== year || check.getMonth() !== month - 1 || check.getDate() !== day) return null;
  let years = now.getFullYear() - year;
  const m = now.getMonth() + 1;
  const d = now.getDate();
  if (m < month || (m === month && d < day)) years -= 1;
  return years >= 1 ? years : null;
}

// Pre-compute exact elapsed years for full past dates in snippets so small
// models never copy stale ages from older articles or miscalculate them.
function calendarNotes(sources, now) {
  const seen = new Map();
  const add = (year, month, day) => {
    const years = fullYearsSince(year, month, day, now);
    if (years == null) return;
    const key = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    if (!seen.has(key)) seen.set(key, `${MONTH_NAMES[month - 1]} ${day}, ${year} (${key}): ${years} full ${years === 1 ? 'year' : 'years'} ago`);
  };
  const mdy = new RegExp(`\\b(${MONTH_PATTERN})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`, 'gi');
  const dmy = new RegExp(`\\b(\\d{1,2})\\.?\\s+(${MONTH_PATTERN})\\.?\\s+(\\d{4})\\b`, 'gi');
  const iso = /\b(\d{4})-(\d{2})-(\d{2})\b/g;
  const dot = /\b(\d{1,2})\.(\d{1,2})\.(\d{4})\b/g;
  for (const item of sources) {
    const text = `${item.title || ''} ${item.content || ''}`;
    for (const m of text.matchAll(mdy)) add(Number(m[3]), MONTHS[m[1].toLowerCase()], Number(m[2]));
    for (const m of text.matchAll(dmy)) add(Number(m[3]), MONTHS[m[2].toLowerCase()], Number(m[1]));
    for (const m of text.matchAll(iso)) add(Number(m[1]), Number(m[2]), Number(m[3]));
    for (const m of text.matchAll(dot)) add(Number(m[3]), Number(m[2]), Number(m[1]));
    if (seen.size >= 6) break;
  }
  return [...seen.values()].slice(0, 6);
}

function directAnswerQuery(query) {
  const q = String(query || '').trim();
  if (!q) return false;
  if (/^[\d\s()+\-*/^%.,×÷=]+$/.test(q) && /[+\-*/^%×÷]/.test(q) && /\d/.test(q)) return true;
  return /\b(translate|translation|übersetz\w*|how do you say|wie sagt man)\b/i.test(q)
    || /\b(in|to|into|auf)\s+[a-zäöüß]{3,}\s*$/i.test(q);
}

function stripCardMarkup(value) {
  return String(value || '')
    .replace(/\[\d{1,2}\]/g, '')
    .trim()
    .replace(/^\*\*([\s\S]*)\*\*$/, '$1')
    .replace(/^`([^`]*)`$/, '$1')
    .trim();
}

// Structured cards the summary model can opt into with a leading @math or
// @translate directive. Tolerates streaming partials, code fences, and
// alternate field names so small on-device models render cleanly too.
function parseSummaryCard(raw, { streaming = false } = {}) {
  const cleaned = String(raw || '').replace(/^\s*```[a-z]*\s*\n?/i, '').replace(/\n?```\s*$/i, '').trimStart();
  if (!cleaned) return null;
  const nl = cleaned.indexOf('\n');
  if (nl < 0) {
    const lower = cleaned.toLowerCase();
    if (streaming && ('@math'.startsWith(lower) || '@translate'.startsWith(lower))) return { pending: true };
    return null;
  }
  const head = cleaned.slice(0, nl).trim().toLowerCase();
  if (head !== '@math' && head !== '@translate') return null;
  const kind = head.slice(1);
  const fields = Object.create(null);
  const keys = kind === 'math'
    ? new Set(['expr', 'expression', 'result', 'answer', 'steps', 'note'])
    : new Set(['from', 'to', 'source', 'result', 'translation', 'pron', 'pronunciation', 'alt', 'alternatives', 'note']);
  let lastKey = '';
  for (const line of cleaned.slice(nl + 1).split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed === '```') continue;
    const match = /^([a-z]+)\s*:\s*(.*)$/i.exec(trimmed);
    if (match && keys.has(match[1].toLowerCase())) {
      lastKey = match[1].toLowerCase();
      if (lastKey === 'expression') lastKey = 'expr';
      else if (lastKey === 'answer' || lastKey === 'translation') lastKey = 'result';
      else if (lastKey === 'pronunciation') lastKey = 'pron';
      else if (lastKey === 'alternatives') lastKey = 'alt';
      fields[lastKey] = match[2].trim();
    } else if (lastKey) {
      fields[lastKey] = fields[lastKey] ? `${fields[lastKey]}\n${trimmed}` : trimmed;
    }
  }
  if (kind === 'math') {
    const expr = stripCardMarkup(fields.expr || '').replace(/\s*=\s*$/, '');
    const result = stripCardMarkup(fields.result || '');
    const steps = stripCardMarkup(fields.steps || fields.note || '');
    if (!result && !streaming) return null;
    return { kind: 'math', expr, result, steps };
  }
  const from = stripCardMarkup(fields.from || '');
  const to = stripCardMarkup(fields.to || '');
  const source = stripCardMarkup(fields.source || '');
  const result = stripCardMarkup(fields.result || '');
  const pron = stripCardMarkup(fields.pron || '');
  const altRaw = stripCardMarkup(fields.alt || '');
  const alt = altRaw
    ? altRaw.split(altRaw.includes('|') ? '|' : ';')
      .map((item) => stripCardMarkup(item))
      .filter((item) => item && item.toLowerCase() !== result.toLowerCase())
      .slice(0, 5)
    : [];
  const note = (fields.note || '').trim();
  if (!result && !streaming) return null;
  return { kind: 'translate', from, to, source, result, pron, alt, note };
}

function summaryPrompt(query, sources, now = new Date()) {
  const todayIso = isoDate(now);
  const todayLabel = `${MONTH_NAMES[now.getMonth()]} ${now.getDate()}, ${now.getFullYear()}`;
  const notes = calendarNotes(sources, now);
  const list = sources.length
    ? sources.map((item, index) => {
      const published = isoDate(item.publishedDate);
      const head = published ? `[${index + 1}] ${item.title} (Published: ${published})` : `[${index + 1}] ${item.title}`;
      return `${head}\n${item.url}\n${item.content}`;
    }).join('\n\n')
    : '(no web results)';
  const noteBlock = notes.length
    ? `\n\nExact elapsed time as of ${todayLabel} (use these when calculating ages or durations):\n${notes.map((line) => `- ${line}`).join('\n')}`
    : '';
  return [
    { role: 'system', content: `You answer web searches inside a browser. Today is ${todayLabel} (${todayIso}). Use only the numbered search results. `
      + 'Always calculate current ages, durations and recency from today\'s date (and the elapsed-time notes when provided); never copy an outdated age or "years ago" from an older result. '
      + 'Answer in the language of the query, in 2 to 4 short sentences of plain text: no headings, no lists unless the query asks for steps. '
      + 'Wrap the exact fact the query asks for in **double asterisks** (for example **330 meters**, a date, a name or a price), once or twice per answer; make nothing else bold. '
      + 'Put citations like [1] or [2][3] right after the sentence they support. If the results do not answer the query, say so in one sentence. '
      + 'When the query is a math calculation, equation or unit conversion, instead of prose reply with this exact card:\n'
      + '@math\nexpr: <expression>\nresult: <answer>\nsteps: <optional one-line working, omit for simple arithmetic>\n'
      + 'When the query asks to translate a word or phrase between languages, instead of prose reply with this exact card:\n'
      + '@translate\nfrom: <source language>\nto: <target language>\nsource: <source text>\nresult: <main translation>\npron: <optional pronunciation, omit if obvious>\nalt: <optional alternatives separated by |>\nnote: <optional short usage note>\n'
      + 'For @math and @translate cards you may rely on your own knowledge and omit unused optional lines. For all other queries, write normal prose from the search results.' },
    { role: 'user', content: `Today: ${todayLabel} (${todayIso})\nQuery: ${query}${noteBlock}\n\nSearch results:\n\n${list}` }
  ];
}

// A site's short name: "en.wikipedia.org" -> "Wikipedia".
function siteName(url) {
  const parts = hostOf(url).split('.').filter(Boolean);
  const name = parts.length > 2 && /^(co|com|org|net|ac|gov)$/.test(parts.at(-2)) ? parts.at(-3) : parts.at(-2) || parts[0] || '';
  return name ? name[0].toUpperCase() + name.slice(1) : hostOf(url);
}

// A site's icon when Still already has it, else its letter (swapped for the
// icon once it arrives).
function siteIcon(url) {
  const known = iconsKnown.get(url);
  return known ? el('img', { class: 'site-icon', src: known, alt: '', width: 16, height: 16 }) : siteLetter(url);
}

// Citations like [2][5][6] become one chip: the main source's icon with the
// others' tucked behind it, its name, and how many more back the sentence.
function citeChip(numbers, sources) {
  const used = [];
  const hosts = new Set();
  for (const number of numbers) {
    const source = sources[number - 1];
    if (!source || hosts.has(hostOf(source.url))) continue;
    hosts.add(hostOf(source.url));
    used.push(source);
  }
  if (!used.length) return null;
  const [main, ...rest] = used;
  return el('a', { class: 'cite', href: main.url, title: used.map((source) => `${source.title} (${hostOf(source.url)})`).join('\n') },
    el('span', { class: 'cite-icons', 'aria-hidden': 'true' }, ...used.slice(0, 3).map((source) => siteIcon(source.url))),
    el('span', { class: 'cite-name', text: siteName(main.url) }),
    rest.length ? el('span', { class: 'cite-more', text: `+${rest.length}` }) : null);
}

// The model's text: **the asked-for fact** in bold, citations as chips.
// While it streams, an unclosed ** stays bold up to the end.
function citedText(text, sources) {
  const out = document.createDocumentFragment();
  // Sources follow the sentence's own full stop: "tall.[1]" not "tall[1]."
  const plain = text.replace(/__|^#+\s*/gm, '').replace(/\s+(?=\[\d{1,2}\])/g, '')
    .replace(/((?:\[\d{1,2}\])+)([.,;:!?])/g, '$2$1');
  let target = out;
  let last = 0;
  const flush = (end) => { if (end > last) target.append(document.createTextNode(plain.slice(last, end))); };
  for (const match of plain.matchAll(/\*\*|(?:\[\d{1,2}\])+/g)) {
    flush(match.index);
    last = match.index + match[0].length;
    if (match[0] === '**') {
      if (target === out) { target = el('strong'); out.append(target); } else target = out;
      continue;
    }
    const chip = citeChip([...match[0].matchAll(/\d+/g)].map(Number), sources);
    if (chip) out.append(chip);
  }
  flush(plain.length);
  return [out];
}

async function streamChat(endpoint, messages, signal, onText) {
  const response = await fetch(new URL('v1/chat/completions', endpoint), {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json', 'X-GridAPI-Project': 'Still', 'X-GridAPI-Title': 'Search summary' },
    body: JSON.stringify({ messages, stream: true, max_tokens: 400, temperature: 0.3 })
  });
  if (!response.ok || !response.body) throw Object.assign(new Error(`status ${response.status}`), { status: response.status });
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let text = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') return text;
      try {
        const piece = JSON.parse(data).choices?.[0]?.delta?.content;
        if (piece) { text += piece; onText(text); }
      } catch {}
    }
  }
  return text;
}

async function copyCardText(value, button, swapGlyph = true) {
  if (!value) return;
  let copied = false;
  try {
    await navigator.clipboard.writeText(value);
    copied = true;
  } catch {
    try {
      const box = el('textarea', { readonly: '', style: 'position:fixed;opacity:0;pointer-events:none' });
      box.value = value;
      document.body.append(box);
      box.select();
      copied = document.execCommand('copy');
      box.remove();
    } catch {}
  }
  if (!copied || !button) return;
  clearTimeout(button._copiedTimer);
  button.dataset.copied = 'true';
  if (swapGlyph) button.replaceChildren(svgIcon(CHECK_GLYPH));
  button._copiedTimer = setTimeout(() => {
    delete button.dataset.copied;
    if (swapGlyph) button.replaceChildren(svgIcon(COPY_GLYPH));
  }, 1400);
}

function summaryWaitDots() {
  return el('span', { class: 'summary-wait', 'aria-hidden': 'true' }, el('i'), el('i'), el('i'));
}

function renderSummaryBody(text, sources, { streaming = false } = {}) {
  const card = parseSummaryCard(text, { streaming });
  if (card?.pending) return [summaryWaitDots()];
  if (card?.kind === 'math') {
    const copy = card.result
      ? el('button', { type: 'button', class: 'summary-copy', 'aria-label': localize('Copy result'), title: localize('Copy result') }, svgIcon(COPY_GLYPH))
      : null;
    copy?.addEventListener('click', () => copyCardText(card.result, copy, true));
    const head = (card.expr || copy)
      ? el('div', { class: 'summary-card-head' },
        card.expr ? el('div', { class: 'summary-math-expr', text: `${card.expr} =` }) : el('span'),
        copy)
      : null;
    return [el('div', { class: 'summary-card summary-math' },
      head,
      el('div', { class: 'summary-math-result' }, card.result ? document.createTextNode(card.result) : summaryWaitDots()),
      card.steps ? el('div', { class: 'summary-math-steps', text: card.steps }) : null
    )];
  }
  if (card?.kind === 'translate') {
    const copy = card.result
      ? el('button', { type: 'button', class: 'summary-copy', 'aria-label': localize('Copy translation'), title: localize('Copy translation') }, svgIcon(COPY_GLYPH))
      : null;
    copy?.addEventListener('click', () => copyCardText(card.result, copy, true));
    const lang = (card.from || card.to)
      ? el('div', { class: 'summary-lang' },
        card.from ? el('span', { text: card.from }) : null,
        (card.from && card.to) ? svgIcon(ARROW_GLYPH) : null,
        card.to ? el('span', { text: card.to }) : null)
      : el('span');
    const alts = card.alt.length
      ? el('div', { class: 'summary-tr-alts' }, ...card.alt.map((item) => {
        const chip = el('button', { type: 'button', class: 'summary-alt', text: item, title: localize('Copy {text}', { text: item }) });
        chip.addEventListener('click', () => copyCardText(item, chip, false));
        return chip;
      }))
      : null;
    return [el('div', { class: 'summary-card summary-translate' },
      el('div', { class: 'summary-card-head' }, lang, copy),
      card.source ? el('div', { class: 'summary-tr-source', text: card.source }) : null,
      el('div', { class: 'summary-tr-result' }, card.result ? document.createTextNode(card.result) : summaryWaitDots()),
      card.pron ? el('div', { class: 'summary-tr-pron', text: card.pron }) : null,
      alts,
      card.note ? el('div', { class: 'summary-tr-note' }, ...citedText(card.note, sources)) : null
    )];
  }
  const fallback = streaming ? text : text.replace(/^\s*```[a-z]*\s*\n?/i, '').replace(/^@(?:math|translate)\s*\n?/i, '').replace(/\n?```\s*$/i, '');
  return citedText(fallback, sources);
}

function summaryTurn(question) {
  const body = el('div', { class: 'summary-text' }, summaryWaitDots());
  return { node: el('div', { class: 'summary-turn' }, question ? el('p', { class: 'summary-question', text: question }) : null, body), body };
}

// GridAPI shares one GPU, so a request can fail while it is busy or still
// loading the model. Up to three tries, a little apart, before saying so;
// the error names the reason and offers to try again.
const SUMMARY_RETRIES = [0, 1500, 4000];

function failureReason(error) {
  if (error?.status) return localize('No summary: your GridAPI answered with error {code}.', { code: error.status });
  if (error?.message === 'empty') return localize('No summary: your GridAPI sent back an empty answer.');
  return localize('No summary: your GridAPI could not be reached.');
}

async function runTurn(state, turn, endpoint) {
  const { sources } = state;
  let failure = null;
  for (const delay of SUMMARY_RETRIES) {
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    if (state.signal.aborted) return false;
    let streamed = false;
    try {
      const text = await streamChat(endpoint, state.messages, state.signal, (partial) => {
        streamed = true;
        turn.body.replaceChildren(...renderSummaryBody(partial, sources, { streaming: true }));
      });
      if (!text.trim()) throw new Error('empty');
      turn.body.replaceChildren(...renderSummaryBody(text, sources, { streaming: false }));
      requestIcons(turn.body);
      state.messages.push({ role: 'assistant', content: text });
      state.turns.push({ question: turn.question || '', text });
      return true;
    } catch (error) {
      if (state.signal.aborted) { if (turn.question) state.messages.pop(); return false; }
      console.warn('Still Search summary failed', error);
      failure = error;
      if (streamed) break;
    }
  }
  const retry = el('button', { type: 'button', class: 'summary-retry', text: localize('Try again') });
  turn.body.replaceChildren(el('span', { class: 'summary-error', text: `${failureReason(failure)} ` }), retry);
  retry.addEventListener('click', async () => {
    turn.body.replaceChildren(el('span', { class: 'summary-wait', 'aria-hidden': 'true' }, el('i'), el('i'), el('i')));
    const block = turn.node.closest('.summary');
    block?.setAttribute('aria-busy', 'true');
    const ok = await runTurn(state, turn, endpoint);
    block?.setAttribute('aria-busy', 'false');
    if (ok) block?.querySelector('.summary-follow')?.removeAttribute('hidden');
  });
  return false;
}

async function renderSummary(data, query) {
  summaryController?.abort();
  const config = await aiConfig;
  if (!config.aiEndpoint || current.query !== query || current.category !== 'general') return;
  if (engineSummary(data)) return;
  const sources = (data.results || []).filter((item) => safeHttp(item.url) && clean(item.content))
    .slice(0, SUMMARY_SOURCES).map((item) => ({
      title: clean(item.title) || hostOf(item.url),
      url: item.url,
      content: clean(item.content).slice(0, 500),
      publishedDate: item.publishedDate || ''
    }));
  if (sources.length < 2 && !directAnswerQuery(query)) return;
  const controller = new AbortController();
  summaryController = controller;
  const cached = summaryCache.get(query);
  const state = { sources, signal: controller.signal, messages: cached?.messages || summaryPrompt(query, sources), turns: cached?.turns || [] };
  summaryCache.set(query, state);

  const turns = el('div', { class: 'summary-turns' });
  const ask = el('input', { class: 'summary-ask', type: 'text', placeholder: localize('Ask about these results'), 'aria-label': localize('Follow-up question about these results'), autocomplete: 'off', spellcheck: 'false' });
  const form_ = el('form', { class: 'summary-form', hidden: true }, ask);
  const follow = el('button', { type: 'button', class: 'summary-follow', hidden: true }, svgIcon(FOLLOW_GLYPH), document.createTextNode(localize('Follow up')));
  const block = el('section', { class: 'summary', 'aria-label': localize('Summary'), 'aria-busy': 'true' }, turns, follow, form_);
  // Follow up opens a small field in its place; leaving it empty folds it back.
  const fold = () => { form_.hidden = true; follow.hidden = false; };
  follow.addEventListener('click', () => {
    follow.hidden = true;
    form_.hidden = false;
    ask.focus();
    if (motion) form_.animate([{ opacity: 0, transform: 'translateY(-3px)' }, { opacity: 1, transform: 'none' }], { duration: 180, easing: EASE });
  });
  ask.addEventListener('keydown', (event) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); ask.value = ''; fold(); follow.focus(); } });
  ask.addEventListener('blur', () => { if (!ask.value.trim() && block.getAttribute('aria-busy') !== 'true') fold(); });
  results.prepend(block);
  if (motion) block.animate([{ opacity: 0, transform: 'translateY(-4px)' }, { opacity: 1, transform: 'none' }], { duration: 260, easing: EASE });

  if (state.turns.length) {
    for (const past of state.turns) {
      const turn = summaryTurn(past.question);
      turn.body.replaceChildren(...renderSummaryBody(past.text, sources, { streaming: false }));
      turns.append(turn.node);
    }
    requestIcons(turns);
  } else {
    const turn = summaryTurn('');
    turns.append(turn.node);
    if (!(await runTurn(state, turn, config.aiEndpoint))) { block.setAttribute('aria-busy', 'false'); return; }
  }
  block.setAttribute('aria-busy', 'false');
  follow.hidden = false;

  form_.addEventListener('submit', async (event) => {
    event.preventDefault();
    const question = ask.value.trim();
    if (!question || block.getAttribute('aria-busy') === 'true') return;
    ask.value = '';
    block.setAttribute('aria-busy', 'true');
    const turn = summaryTurn(question);
    turn.question = question;
    turns.append(turn.node);
    state.messages.push({ role: 'user', content: question });
    await runTurn(state, turn, config.aiEndpoint);
    block.setAttribute('aria-busy', 'false');
    ask.focus();
  });
}

function goHome({ push = true } = {}) {
  searchController?.abort();
  summaryController?.abort();
  renderedPanes.clear();
  paneQuery = '';
  current = { query: '', category: 'general', page: 1 };
  document.title = 'Still';
  input.value = '';
  paintClear();
  results.replaceChildren();
  infobox.hidden = true;
  if (push) history.pushState({}, '', location.pathname);
  setView('home');
  input.focus({ preventScroll: true });
}

// ------------------------------------------------------------ lightbox

const lightbox = document.querySelector('#lightbox');
const lightboxImage = document.querySelector('#lightbox-image');
const frame = lightbox.querySelector('.lightbox-frame');
const fitButton = document.querySelector('#lightbox-fit');
const smaller = document.querySelector('#lightbox-out');
const larger = document.querySelector('#lightbox-in');
const page = document.querySelector('#page');
const phoneViewer = root.hasAttribute('data-phone');
const MAX_ZOOM = 12;
const TILE_RADIUS = 14;
const TRAVEL = 'cubic-bezier(.32, .72, 0, 1)';
let preview = null;
let returningToGrid = false;
let drag = null;

function limit(value, extent) {
  return Math.min(extent, Math.max(-extent, value));
}

// All offsets are CSS pixels from the centre of the fitted picture. The
// natural size sets only the aspect ratio, even for very small originals.
function fitImage(aspect) {
  const box = frame.getBoundingClientRect();
  const width = Math.min(box.width, box.height * aspect);
  Object.assign(preview, {
    aspect, width, height: width / aspect, cx: box.left + box.width / 2, cy: box.top + box.height / 2
  });
  lightboxImage.style.width = `${width}px`;
  lightboxImage.style.height = `${preview.height}px`;
}

function pose(x, y, scale) {
  return `translate3d(${x}px, ${y}px, 0) scale(${scale})`;
}

function setViewpoint(x, y, scale, animate = false) {
  const v = preview;
  // Keep the original footprint covered, even for narrow portraits.
  v.x = limit(x, Math.max(0, v.width * (scale - 1) / 2));
  v.y = limit(y, Math.max(0, v.height * (scale - 1) / 2));
  v.scale = scale;
  const from = animate && motion ? getComputedStyle(lightboxImage).transform : null;
  const fromRadius = animate && motion && phoneViewer && lightboxImage.style.borderRadius
    ? getComputedStyle(lightboxImage).borderRadius : null;
  v.animation?.cancel();
  const transform = pose(v.x, v.y, scale);
  lightboxImage.style.transform = transform;
  if (phoneViewer) lightboxImage.style.borderRadius = '';
  if (from && from !== 'none') {
    const start = fromRadius ? { transform: from, borderRadius: fromRadius } : { transform: from };
    const end = fromRadius ? { transform, borderRadius: '0px' } : { transform };
    v.animation = lightboxImage.animate([start, end], { duration: 210, easing: EASE });
  }
  lightbox.classList.toggle('zoomed', scale > 1);
  const label = `${Math.round(scale * 100)}%`;
  if (fitButton.textContent !== label) {
    fitButton.textContent = label;
    fitButton.setAttribute('aria-label', localize('Fit to window, currently {size}', { size: label }));
  }
  smaller.disabled = scale <= 1;
  larger.disabled = scale >= MAX_ZOOM;
}

// Accumulate wheel input against the destination, but always start the
// next interpolation at the pixels currently on screen.
function zoomTo(value, x = preview.cx, y = preview.cy) {
  const v = preview;
  if (v.closing || drag) return;
  stopGlide();
  const scale = Math.max(1, Math.min(MAX_ZOOM, value));
  if (scale === v.scale) return;
  const ratio = scale / v.scale;
  setViewpoint(v.x * ratio + (x - v.cx) * (1 - ratio),
    v.y * ratio + (y - v.cy) * (1 - ratio), scale, true);
}

// Match the grid's object-fit: cover crop without stretching the image.
function tilePose(v) {
  const r = v.tile.getBoundingClientRect();
  if (!r.width || !r.height || r.bottom <= 0 || r.top >= innerHeight) return null;
  const scale = Math.max(r.width / v.width, r.height / v.height);
  const dx = Math.max(0, (v.width - r.width / scale) / 2);
  const dy = Math.max(0, (v.height - r.height / scale) / 2);
  // Handed to animate() as it is: a key named `scale` would be the CSS property
  // of that name and shrink the picture a second time.
  return {
    radius: TILE_RADIUS / scale,
    transform: pose(r.left + r.width / 2 - v.cx, r.top + r.height / 2 - v.cy, scale),
    clipPath: `inset(${dy}px ${dx}px round ${TILE_RADIUS / scale}px)`
  };
}

function fadeViewer(opening) {
  if (!motion) return;
  for (const node of lightbox.querySelectorAll('.lightbox-shade, figcaption, .lightbox-step, .lightbox-close')) {
    const opacity = getComputedStyle(node).opacity;
    node.getAnimations().forEach(animation => animation.cancel());
    const shift = node.matches('figcaption') ? 'translateY(12px)' : node.matches('button') ? 'scale(.9)' : 'none';
    const away = { opacity: 0, transform: shift };
    const here = { opacity, transform: 'none' };
    node.animate(opening ? [away, here] : [here, away],
      { duration: opening ? 320 : 240, easing: opening ? EASE : 'ease-in', fill: opening ? 'none' : 'forwards' });
  }
}

function neighbour(index, step) {
  let next = index + step;
  while (gallery[next] && !gallery[next].tile.isConnected) next += step;
  return gallery[next] ? next : -1;
}

// Commons provides JPEG renditions for scans whose TIFF originals Firefox
// cannot display. Keep the same host, file, page number and output format.
function largeRendition(url) {
  if (!/^https:\/\/(?:thumb|upload)\.wikimedia\.org\/[^?#]+\/thumb\//i.test(url)) return '';
  return url.replace(/\d+px-(?=[^/]+$)/, '1920px-');
}

async function loadOriginal(v, item, source) {
  const full = safeHttp(item.img_src);
  const thumb = lightboxImage.src;
  const rendition = largeRendition(thumb);
  const scan = rendition && /\.tiff?(?:$|[?#])/i.test(full);
  const candidates = new Set([scan ? rendition : full, rendition]);
  const meta = document.querySelector('#lightbox-meta');
  const settled = v.animation?.finished.catch(() => {});
  for (const url of candidates) {
    if (!url || url === thumb) continue;
    const loader = new Image();
    loader.referrerPolicy = 'no-referrer';
    loader.fetchPriority = 'high';
    loader.src = url;
    // Never let an earlier decode overwrite a newer selection or interrupt
    // the flight from the grid.
    try { await Promise.all([loader.decode(), settled]); } catch {
      if (preview !== v || v.closing) return;
      continue;
    }
    if (preview !== v || v.closing) return;
    if (loader.naturalWidth < lightboxImage.naturalWidth && loader.naturalHeight < lightboxImage.naturalHeight) continue;
    lightboxImage.src = loader.src;
    meta.textContent = [source, `${loader.naturalWidth} × ${loader.naturalHeight}`].filter(Boolean).join(' · ');
    const aspect = loader.naturalWidth / loader.naturalHeight;
    if (Math.abs(aspect / v.aspect - 1) > .005) {
      fitImage(aspect);
      setViewpoint(v.x, v.y, v.scale);
    }
    return;
  }
  if (full !== thumb) meta.textContent = [source, localize('Preview only')].filter(Boolean).join(' · ');
}

function showInLightbox(index, step = 0, offset = 0) {
  const { item, tile, img } = gallery[index];
  const v = preview = { index, tile };
  tile.classList.add('preview-source');
  lightboxImage.src = img.currentSrc || img.src;
  lightboxImage.alt = item.title || '';
  fitImage(img.naturalWidth / img.naturalHeight || Number(tile.dataset.aspect));
  setViewpoint(0, 0, 1);
  document.querySelector('#lightbox-title').textContent = item.title || hostOf(item.url);
  const source = item.source || hostOf(item.url);
  document.querySelector('#lightbox-meta').textContent = source;
  document.querySelector('#lightbox-open').href = item.url;
  document.querySelector('#lightbox-previous').disabled = neighbour(index, -1) < 0;
  document.querySelector('#lightbox-next').disabled = neighbour(index, 1) < 0;
  if (motion) {
    const start = step ? {
      opacity: offset ? 1 : 0, transform: pose(offset ? offset + step * (innerWidth + 12) : step * 54, 0, 1)
    } : tilePose(v);
    // The phone moves only transform and opacity, which the compositor
    // draws at the screen's full rate whatever the page is doing; a
    // clip-path would repaint on the main thread every frame. The tile
    // crossfades instead of being cropped.
    if (start && phoneViewer) {
      v.opening = !step;
      v.animation = lightboxImage.animate(step ? [start, { opacity: 1, transform: pose(0, 0, 1) }]
        : [{ transform: start.transform, borderRadius: `${start.radius.toFixed(2)}px`, opacity: 0 },
          { opacity: 1, offset: .3 },
          { transform: pose(0, 0, 1), borderRadius: '0px', opacity: 1 }],
      { duration: step ? 280 : 420, easing: TRAVEL });
      if (v.opening) v.animation.finished.finally(() => { v.opening = false; }).catch(() => {});
    } else if (start) v.animation = lightboxImage.animate([start, {
      opacity: 1, transform: pose(0, 0, 1), clipPath: 'inset(0px round 12px)'
    }], { duration: step ? 280 : 420, easing: TRAVEL });
  }
  if (phoneViewer) {
    // Once it is open the results underneath are not drawn at all, so
    // each frame of a gesture only has the picture to draw.
    const settled = v.animation ? v.animation.finished : Promise.resolve();
    settled.then(() => { if (preview === v && !v.closing && gesture?.mode !== 'pull') root.classList.add('viewing'); }, () => {});
  }
  loadOriginal(v, item, source);
}

function openLightbox(index, restoring = false) {
  if (preview) return;
  if (phoneViewer && !restoring) history.pushState({ picture: index }, '');
  root.classList.add('previewing');
  page.inert = true;
  lightbox.hidden = false;
  showInLightbox(index);
  fadeViewer(true);
  document.querySelector('#lightbox-close').focus({ preventScroll: true });
}

async function closeLightbox(fromHistory = false) {
  const v = preview;
  if (!v || v.closing) return;
  v.closing = true;
  if (phoneViewer && !fromHistory && history.state?.picture != null) {
    returningToGrid = true;
    history.back();
  }
  clearViewerTouch();
  stopDrag();
  root.classList.remove('viewing');
  fadeViewer(false);
  if (motion && phoneViewer) {
    // Into its tile on the compositor: it flies to the tile's place while
    // the tile fades back in under it, no crop to repaint.
    const style = getComputedStyle(lightboxImage);
    const end = tilePose(v);
    v.animation?.cancel();
    v.animation = lightboxImage.animate(end
      ? [{ transform: style.transform, opacity: style.opacity, borderRadius: style.borderRadius },
        { opacity: style.opacity, offset: .4 },
        { transform: end.transform, opacity: 0, borderRadius: `${end.radius.toFixed(2)}px` }]
      : [{ opacity: style.opacity }, { opacity: 0 }], { duration: 330, easing: TRAVEL, fill: 'forwards' });
    const tile = v.tile;
    setTimeout(() => tile.classList.remove('preview-source'), end ? 120 : 0);
    await v.animation.finished.catch(() => {});
  } else if (motion) {
    const style = getComputedStyle(lightboxImage);
    const start = { transform: style.transform, opacity: style.opacity,
      clipPath: style.clipPath === 'none' ? 'inset(0px round 12px)' : style.clipPath };
    const end = tilePose(v) || { opacity: 0 };
    v.animation?.cancel();
    v.animation = lightboxImage.animate([start, end], { duration: 330, easing: TRAVEL, fill: 'forwards' });
    await v.animation.finished.catch(() => {});
  }
  lightbox.hidden = true;
  lightbox.classList.remove('controls-away');
  shade.style.opacity = '';
  lightboxImage.style.borderRadius = '';
  lightbox.getAnimations({ subtree: true }).forEach(animation => animation.cancel());
  v.tile.classList.remove('preview-source');
  lightboxImage.removeAttribute('src');
  page.inert = false;
  root.classList.remove('previewing');
  preview = null;
  // Let Firefox clear inertness and finish dispatching the backdrop click.
  requestAnimationFrame(() => {
    if (!preview && v.tile.isConnected) v.tile.focus({ preventScroll: true });
  });
}

function stepLightbox(step, offset = 0) {
  const v = preview;
  if (!v || v.closing) return;
  const next = neighbour(v.index, step);
  if (next < 0) return;
  if (phoneViewer) history.replaceState({ picture: next }, '');
  clearViewerTouch();
  stopDrag();
  if (motion) {
    const old = lightboxImage.cloneNode();
    old.removeAttribute('id');
    old.className = 'lightbox-departing';
    old.setAttribute('aria-hidden', 'true');
    const transform = getComputedStyle(lightboxImage).transform;
    frame.prepend(old);
    const end = offset ? pose(-step * (innerWidth + 12), 0, 1) : `translateX(${-step * 54}px) ${transform}`;
    old.animate([{ transform }, { transform: end, opacity: offset ? 1 : 0 }],
      { duration: offset ? 280 : 180, easing: offset ? TRAVEL : EASE }).finished.finally(() => old.remove()).catch(() => {});
  }
  v.animation?.cancel();
  v.tile.classList.remove('preview-source');
  gallery[next].tile.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  showInLightbox(next, step, offset);
}

// The phone packages this page unchanged. Keep one gesture owner until the
// last finger lifts, including the handoff from pinch to one-finger pan.
const shade = lightbox.querySelector('.lightbox-shade');
let gesture = null;
let tap = null;
let viewFrame = 0;
function clearViewerTouch() {
  stopGlide();
  lightbox.classList.remove('touching');
  gesture?.adjacent?.remove();
  gesture = null;
  clearTimeout(tap?.timer);
  tap = null;
}

function touchGeometry(points) {
  const [a, b] = points;
  if (!b) return { x: a.clientX, y: a.clientY, distance: 0 };
  return {
    x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2,
    distance: Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY))
  };
}

// ---- The picture under your fingers. Whatever point you touched stays
// under them while you pinch and pan, at every frame; past the picture's
// edges (or below fit, or past the largest zoom) it gives like rubber
// instead of stopping, so it never slides out from under a finger. On
// release it keeps your flick's speed, glides out and springs back inside
// its edges. Nothing is eased on top: each touch frame is drawn as it is.

// Past [-extent, extent] a value gives less and less.
function stretchPast(value, extent, reach) {
  const past = Math.abs(value) - extent;
  if (past <= 0) return value;
  return Math.sign(value) * (extent + reach * (1 - 1 / (past * .55 / reach + 1)));
}
// The finger position that `stretchPast` draws at `shown` (to pick up a
// picture that is still stretched).
function unstretch(shown, extent, reach) {
  const past = Math.abs(shown) - extent;
  if (past <= 0) return shown;
  const give = Math.min(past, reach * .98);
  return Math.sign(shown) * (extent + reach / .55 * (1 / (1 - give / reach) - 1));
}
function reachX() { return innerWidth * .22; }
function reachY() { return innerHeight * .18; }
function extentX(scale) { return Math.max(0, preview.width * (scale - 1) / 2); }
function extentY(scale) { return Math.max(0, preview.height * (scale - 1) / 2); }
// Below fit it follows the fingers to half size before giving softly, so
// pinching out to close feels direct; past the largest zoom it barely grows.
function softScale(raw) {
  if (raw < .5) return .5 - .25 * (1 - 1 / ((.5 - raw) / .25 + 1));
  if (raw > MAX_ZOOM) return MAX_ZOOM * (1 + .25 * (1 - 1 / ((raw / MAX_ZOOM - 1) * 1.6 / .25 + 1)));
  return raw;
}

// Blend corners smoothly from 0 px at full screen to the grid tile's 14 px
// as the picture shrinks, compensated for scale so the visual radius matches.
function cornerRadius(progress, scale) {
  const p = Math.max(0, Math.min(1, progress));
  if (p <= .001) return 0;
  const eased = 1 - (1 - p) * (1 - p);
  return TILE_RADIUS * eased / Math.max(.2, scale);
}

function setCorners(progress, scale) {
  if (!phoneViewer) return;
  const r = cornerRadius(progress, scale);
  lightboxImage.style.borderRadius = r > .1 ? `${r.toFixed(2)}px` : '';
}

// Pinching below fit uncovers the grid underneath and fades the shade, like a pull.
function pinchShade(scale) {
  if (scale < .995) {
    root.classList.remove('viewing');
    const progress = Math.max(0, Math.min(1, (1 - scale) / .35));
    shade.style.opacity = String(1 - .8 * progress);
    setCorners(progress, scale);
  } else {
    shade.style.opacity = '';
    setCorners(0, 1);
  }
}

function restoreShade() {
  const opacity = shade.style.opacity;
  shade.style.opacity = '';
  if (opacity && motion) shade.animate([{ opacity }, { opacity: 1 }], { duration: 210, easing: EASE });
}

// Draw a viewpoint as it is: no limits, no labels (those wait for the end).
function paintView(x, y, scale) {
  const v = preview;
  v.x = x;
  v.y = y;
  v.scale = scale;
  lightboxImage.style.transform = pose(x, y, scale);
}

function stopGlide() {
  cancelAnimationFrame(viewFrame);
  viewFrame = 0;
}

// A picture still on its way somewhere (a glide, a spring back, a zoom)
// is caught where it is on screen right now.
function catchView() {
  const v = preview;
  if (!lightboxImage.getAnimations().some((animation) => animation.playState === 'running')) return;
  const m = new DOMMatrixReadOnly(getComputedStyle(lightboxImage).transform);
  lightboxImage.getAnimations().forEach((animation) => animation.cancel());
  if (v.opening) { v.opening = false; return; }
  if (Math.abs(m.b) < 1e-6 && m.a > 0) paintView(m.e, m.f, m.a);
}

// After the fingers lift: keep the flick's speed (px/s), slow it as a
// thrown page does, spring back inside the edges, and return the zoom to
// its range around the last place the fingers were.
function settleView(vx, vy, focusX, focusY) {
  stopGlide();
  const v = preview;
  const target = Math.min(MAX_ZOOM, Math.max(1, v.scale));
  restoreShade();
  const finish = () => {
    if (preview !== v || gesture) return;
    lightbox.classList.remove('touching');
    if (phoneViewer && !v.closing) root.classList.add('viewing');
  };
  if (!motion) { setViewpoint(v.x, v.y, target); finish(); return; }
  // The whole way is worked out now and handed to the compositor as one
  // animation, sampled every 1/120 s: it then runs at the screen's full
  // rate even when the page is busy (a picture decoding, results loading).
  const spring = (pos, vel, to, omega, dt) => {
    const a = -omega * omega * (pos - to) - 2 * omega * vel;
    return [pos + (vel + a * dt) * dt, vel + a * dt];
  };
  let { x, y, scale } = v;
  let vs = 0;
  const rounded = phoneViewer && scale < .995;
  const keyframe = (px, py, s) => (rounded
    ? { transform: pose(px, py, s), borderRadius: `${cornerRadius((1 - s) / .35, s).toFixed(2)}px` }
    : { transform: pose(px, py, s) });
  const frames = [keyframe(x, y, scale)];
  const inside = (pos, extent) => Math.abs(pos) <= extent + .3;
  for (let frame = 0; frame < 240; frame++) {
    for (let sub = 0; sub < 2; sub++) {
      const dt = 1 / 240;
      const before = scale;
      [scale, vs] = spring(scale, vs, target, 24, dt);
      // Zooming back keeps the point under the fingers where it was.
      const k = scale / before;
      x = focusX - v.cx - (focusX - v.cx - x) * k;
      y = focusY - v.cy - (focusY - v.cy - y) * k;
      const axis = (pos, vel, extent) => {
        if (Math.abs(pos) <= extent) return [pos + vel * dt, vel * Math.exp(-dt * 3.2)];
        return spring(pos, vel, Math.sign(pos) * extent, 21, dt);
      };
      [x, vx] = axis(x, vx, extentX(scale));
      [y, vy] = axis(y, vy, extentY(scale));
    }
    frames.push(keyframe(x, y, scale));
    if (Math.abs(scale - target) < .0005 && Math.abs(vs) < .01 && Math.hypot(vx, vy) < 12
      && inside(x, extentX(target)) && inside(y, extentY(target))) break;
  }
  const endX = limit(x, extentX(target)), endY = limit(y, extentY(target));
  frames[frames.length - 1] = keyframe(endX, endY, target);
  setViewpoint(endX, endY, target);
  if (frames.length < 3) { finish(); return; }
  const animation = v.animation = lightboxImage.animate(frames, { duration: (frames.length - 1) * 1000 / 120, easing: 'linear' });
  animation.finished.then(finish, () => {});
}

// Speed of the fingers over the last 100 ms, in px/s.
function fingerSpeed(g, now) {
  const recent = g.samples.filter((sample) => now - sample.t < 100);
  if (recent.length < 2 || now - recent[recent.length - 1].t > 60) return [0, 0];
  const a = recent[0], b = recent[recent.length - 1];
  const dt = Math.max(8, b.t - a.t) / 1000;
  return [(b.x - a.x) / dt, (b.y - a.y) / dt];
}

// Rate of change of scale over the last 120 ms, in scale units per second.
function pinchSpeed(g, now) {
  const recent = g.scaleSamples.filter((sample) => now - sample.t < 120);
  if (recent.length < 2 || now - recent[recent.length - 1].t > 120) return 0;
  const a = recent[0], b = recent[recent.length - 1];
  const dt = Math.max(8, b.t - a.t) / 1000;
  return (b.s - a.s) / dt;
}

// Pinching inward past fit closes the picture: easily from fit (or on a
// quick inward flick), and once clearly shrunk when coming down from zoomed
// in so returning to 100% never closes by accident.
function shouldPinchClose(g, now) {
  if (!g.pinched || preview.scale >= 1) return false;
  if (g.pinchStart <= 1.05) {
    return preview.scale <= .85 || (preview.scale <= .95 && pinchSpeed(g, now) <= -.55);
  }
  return preview.scale <= .72;
}

function beginTouch(event, continuing = false) {
  const v = preview;
  const prev = gesture;
  const point = touchGeometry(event.touches);
  stopGlide();
  catchView();
  if (prev) prev.adjacent?.remove();
  clearTimeout(tap?.timer);
  if (point.distance) clearViewerTouch();
  lightbox.classList.add('touching');
  // A picture caught mid-glide or still stretched is picked up where it is.
  const scale = v.scale;
  const pinched = !!(point.distance || (continuing && prev?.pinched));
  const pinchStart = point.distance
    ? (prev?.mode === 'pinch' ? prev.pinchStart : scale)
    : (continuing && prev?.pinched ? prev.pinchStart : scale);
  const scaleSamples = point.distance
    ? [{ s: scale, t: event.timeStamp }]
    : (continuing && prev?.pinched ? prev.scaleSamples : []);
  pinchShade(pinched ? scale : 1);
  gesture = {
    ...point, time: event.timeStamp, last: point, lastAt: event.timeStamp,
    mode: point.distance ? 'pinch' : continuing ? 'pan' : '',
    scale, pinched, pinchStart, scaleSamples,
    startX: unstretch(v.x, extentX(scale), reachX()), startY: unstretch(v.y, extentY(scale), reachY()),
    velocity: 0, offset: 0, samples: [{ x: point.x, y: point.y, t: event.timeStamp }]
  };
}

function slideWithFinger(g, dx) {
  const step = dx < 0 ? 1 : -1;
  if (g.step !== step) {
    g.adjacent?.remove();
    g.step = step;
    const next = gallery[neighbour(preview.index, step)];
    g.adjacent = null;
    if (next) {
      const image = next.img.cloneNode();
      image.className = 'lightbox-departing';
      image.loading = 'eager';
      image.setAttribute('aria-hidden', 'true');
      image.style.cssText = 'width:100%;height:100%;object-fit:contain';
      frame.prepend(image);
      g.adjacent = image;
    }
  }
  g.offset = g.adjacent ? dx : limit(dx * .2, 60);
  lightboxImage.style.transform = pose(g.offset, 0, 1);
  if (g.adjacent) g.adjacent.style.transform = pose(dx + step * (innerWidth + 12), 0, 1);
}

function panTo(g, dx, dy) {
  paintView(stretchPast(g.startX + dx, extentX(g.scale), reachX()),
    stretchPast(g.startY + dy, extentY(g.scale), reachY()), g.scale);
}

function moveTouch(event) {
  const g = gesture;
  if (!g || !preview || preview.closing) return;
  const p = touchGeometry(event.touches);
  const dx = p.x - g.x, dy = p.y - g.y;
  g.samples.push({ x: p.x, y: p.y, t: event.timeStamp });
  if (g.samples.length > 12) g.samples.shift();
  if (!g.mode) {
    // Zoomed in, the picture follows from the first pixel; the slop only
    // decides whether this is still a tap.
    if (Math.hypot(dx, dy) < 8) {
      if (g.scale > 1.001) { preview.animation?.cancel(); panTo(g, dx, dy); }
      return;
    }
    g.mode = g.scale > 1.001 ? 'pan' : Math.abs(dx) > Math.abs(dy) ? 'slide' : 'pull';
    // Pulling up or down uncovers the results, so they are drawn again.
    if (g.mode === 'pull') root.classList.remove('viewing');
    clearTimeout(tap?.timer);
    tap = null;
  }
  preview.animation?.cancel();
  const dt = event.timeStamp - g.lastAt;
  if (dt > 0) g.velocity = (g.mode === 'slide' ? p.x - g.last.x : p.y - g.last.y) / dt;
  g.last = p;
  g.lastAt = event.timeStamp;
  if (g.mode === 'pinch') {
    // The point first touched stays between the fingers at any zoom.
    const scale = softScale(g.scale * p.distance / g.distance);
    const k = scale / g.scale;
    const x = p.x - preview.cx - (g.x - preview.cx - g.startX) * k;
    const y = p.y - preview.cy - (g.y - preview.cy - g.startY) * k;
    paintView(stretchPast(x, extentX(scale), reachX()), stretchPast(y, extentY(scale), reachY()), scale);
    pinchShade(scale);
    g.scaleSamples.push({ s: scale, t: event.timeStamp });
    if (g.scaleSamples.length > 12) g.scaleSamples.shift();
  } else if (g.mode === 'pan') {
    panTo(g, dx, dy);
  } else if (g.mode === 'slide') {
    slideWithFinger(g, dx);
  } else {
    g.offset = dy;
    const progress = Math.max(0, Math.min(1, Math.abs(dy) / (innerHeight * .48)));
    // It hangs from the finger: the point you hold stays under it as it shrinks.
    const scale = 1 - .25 * progress;
    lightboxImage.style.transform = pose(dx + (g.x - preview.cx) * (1 - scale),
      g.offset + (g.y - preview.cy) * (1 - scale), scale);
    shade.style.opacity = String(1 - .8 * progress);
    setCorners(progress, scale);
  }
}

function tapPicture(g) {
  if (tap && g.time - tap.time < 320 && Math.hypot(g.x - tap.x, g.y - tap.y) < 40) {
    clearViewerTouch();
    zoomTo(preview.scale > 1 ? 1 : 2.5, g.x, g.y);
    return;
  }
  clearTimeout(tap?.timer);
  tap = { ...g, timer: setTimeout(() => {
    tap = null;
    lightbox.classList.toggle('controls-away');
  }, 300) };
}

function endTouch(event) {
  const g = gesture;
  if (!g || !preview || preview.closing) return;
  const cancel = event.type === 'touchcancel';
  // Suppress a delayed compatibility click on the grid after dismissal.
  if (event.cancelable) event.preventDefault();
  if (!cancel && event.touches.length) { beginTouch(event, true); return; }
  gesture = null;
  if (!cancel && shouldPinchClose(g, event.timeStamp)) { closeLightbox(); return; }
  if (g.mode === 'pan' || g.mode === 'pinch' || preview.scale < .999
    || (!g.mode && g.scale > 1.001 && (preview.x !== g.startX || preview.y !== g.startY))) {
    const [vx, vy] = cancel ? [0, 0] : fingerSpeed(g, event.timeStamp);
    settleView(vx, vy, g.last.x, g.last.y);
    if (g.mode || preview.scale < .999) return;
  }
  if (g.mode !== 'pan' && g.mode !== 'pinch' && !viewFrame) lightbox.classList.remove('touching');
  const speed = event.timeStamp - g.lastAt < 80 ? g.velocity : 0;
  if (!cancel && !g.mode && event.timeStamp - g.time < 400) {
    if (event.target === lightbox) closeLightbox();
    else tapPicture(g);
  } else if (g.mode === 'slide' || g.mode === 'pull') {
    const side = g.mode === 'slide';
    const flick = Math.abs(g.offset) > 30 && speed * Math.sign(g.offset) > .65;
    const far = Math.abs(g.offset) > (side ? innerWidth * .25 : Math.min(150, innerHeight * .2));
    if (!cancel && (far || flick)) {
      if (!side) { closeLightbox(); return; }
      if (side && g.adjacent) { g.adjacent.remove(); stepLightbox(g.step, g.offset); return; }
    }
    restoreShade();
    if (!side) setTimeout(() => { if (preview && !preview.closing && !gesture) root.classList.add('viewing'); }, 260);
    if (motion && g.adjacent) {
      const other = g.adjacent;
      other.animate([{ transform: other.style.transform }, { transform: pose(g.step * (innerWidth + 12), 0, 1) }],
        { duration: 210, easing: EASE }).finished.finally(() => other.remove()).catch(() => {});
    } else g.adjacent?.remove();
    setViewpoint(0, 0, 1, true);
  }
}

if (phoneViewer) {
  // The host's page-end stretch and the result-kind switch must not also
  // claim a finger that's already manipulating the picture.
  window.addEventListener('touchstart', (event) => {
    if (!preview || preview.closing || !lightbox.contains(event.target)) return;
    event.stopPropagation();
    if (!gesture && event.touches.length === 1 && event.target.closest('button, a')) return;
    beginTouch(event);
  }, { capture: true, passive: true });
  lightbox.addEventListener('touchmove', moveTouch, { passive: true });
  lightbox.addEventListener('touchend', endTouch, { passive: false });
  lightbox.addEventListener('touchcancel', endTouch);
  lightbox.addEventListener('contextmenu', clearViewerTouch);
  lightbox.addEventListener('focusin', () => lightbox.classList.remove('controls-away'));
}

function stopDrag() {
  if (!drag) return;
  if (lightbox.hasPointerCapture(drag.id)) lightbox.releasePointerCapture(drag.id);
  lightbox.classList.remove('dragging');
  drag = null;
}

lightbox.addEventListener('pointerdown', (event) => {
  if (phoneViewer && event.pointerType === 'touch') return;
  if (preview.closing || drag || event.target.closest('button, a')) return;
  if (event.button !== 1 && (event.button !== 0 || event.target !== lightboxImage)) return;
  event.preventDefault();
  lightbox.setPointerCapture(event.pointerId);
  drag = { id: event.pointerId, button: event.button, x: event.clientX, y: event.clientY, moved: false };
});
lightbox.addEventListener('pointermove', (event) => {
  if (!drag || drag.id !== event.pointerId) return;
  const dx = event.clientX - drag.x;
  const dy = event.clientY - drag.y;
  if (!drag.moved) {
    if (Math.hypot(dx, dy) < 4) return;
    drag.moved = true;
    const matrix = new DOMMatrixReadOnly(getComputedStyle(lightboxImage).transform);
    drag.startX = matrix.e;
    drag.startY = matrix.f;
    drag.scale = Math.max(1, matrix.a);
    lightbox.classList.add('dragging');
  }
  setViewpoint(drag.startX + dx, drag.startY + dy, drag.scale);
});
lightbox.addEventListener('pointerup', (event) => {
  if (!drag || drag.id !== event.pointerId) return;
  const toggle = !drag.moved && drag.button === 0;
  stopDrag();
  if (toggle) zoomTo(preview.scale > 1 ? 1 : 2.5, event.clientX, event.clientY);
});
lightbox.addEventListener('pointercancel', stopDrag);
lightbox.addEventListener('lostpointercapture', stopDrag);
lightbox.addEventListener('mousedown', (event) => { if (event.button === 1) event.preventDefault(); });
lightbox.addEventListener('auxclick', (event) => { if (event.button === 1) event.preventDefault(); });
lightbox.addEventListener('wheel', (event) => {
  event.preventDefault();
  if (!event.deltaY) return;
  const unit = event.deltaMode === 1 ? 32 : event.deltaMode === 2 ? 240 : 1;
  zoomTo(preview.scale * Math.exp(-limit(event.deltaY * unit, 300) * .0025), event.clientX, event.clientY);
}, { passive: false });

smaller.addEventListener('click', () => zoomTo(preview.scale / 1.5));
larger.addEventListener('click', () => zoomTo(preview.scale * 1.5));
fitButton.addEventListener('click', () => zoomTo(1));
document.querySelector('#lightbox-close').addEventListener('click', () => closeLightbox());
document.querySelector('#lightbox-previous').addEventListener('click', () => stepLightbox(-1));
document.querySelector('#lightbox-next').addEventListener('click', () => stepLightbox(1));
// Image presses use pointer capture, so the resulting click also targets
// the overlay. Only a press that began on the backdrop should dismiss it.
let backdropPress = false;
lightbox.addEventListener('pointerdown', (event) => { backdropPress = event.target === lightbox && event.button === 0 && !(phoneViewer && event.pointerType === 'touch'); });
lightbox.addEventListener('click', (event) => {
  if (event.target === lightbox && backdropPress) closeLightbox();
  backdropPress = false;
});
window.addEventListener('resize', () => {
  if (!preview || preview.closing) return;
  clearViewerTouch();
  shade.style.opacity = '';
  lightboxImage.style.borderRadius = '';
  fitImage(preview.aspect);
  setViewpoint(preview.x, preview.y, preview.scale);
});

// --------------------------------------------------------------- events

form.addEventListener('submit', (event) => {
  event.preventDefault();
  // Only trust a suggestion made for exactly what is in the box now; fast
  // typing can press Enter before matches for the last letters arrive.
  const item = suggestions[selected];
  if (item && !panel.hidden && suggestionsFor === input.value.trim()) choose(item);
  else search(input.value, { category: current.category });
});

tabs.addEventListener('click', (event) => {
  const tab = event.target.closest('[role="tab"]');
  if (!tab || !current.query || tab.dataset.category === current.category) return;
  search(current.query, { category: tab.dataset.category, animate: false });
});

tabs.addEventListener('keydown', (event) => {
  if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
  event.preventDefault();
  const list = visibleCategories();
  const index = list.indexOf(current.category) + (event.key === 'ArrowRight' ? 1 : -1);
  const next = list[(index + list.length) % list.length];
  search(current.query, { category: next, animate: false });
  tabs.querySelector(`[data-category="${next}"]`)?.focus();
});

document.querySelector('#home-mark').addEventListener('click', (event) => {
  event.preventDefault();
  goHome();
});

function paintClear() {
  clearButton.hidden = !input.value;
}

searchField.addEventListener('click', (event) => {
  if (!event.target.closest('button')) input.focus({ preventScroll: true });
});
clearButton.addEventListener('mousedown', (event) => event.preventDefault());
clearButton.addEventListener('click', () => {
  input.value = '';
  paintClear();
  hideSuggestions();
  input.focus({ preventScroll: true });
});

input.addEventListener('input', () => { paintClear(); renderSuggestions(); });
input.addEventListener('focus', () => { if (input.value.trim() && input.value.trim() !== current.query) renderSuggestions(); });
input.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== input) hideSuggestions(); }, 100));
input.addEventListener('keydown', (event) => {
  if (event.key === 'ArrowDown') {
    if (!panel.hidden && suggestions.length) {
      event.preventDefault();
      selected = (selected + 1) % suggestions.length;
      paintSelection();
    } else if (root.dataset.view === 'results') {
      const first = results.querySelector('.result, .image-tile');
      if (first) { event.preventDefault(); first.focus(); }
    }
  } else if (event.key === 'ArrowUp' && !panel.hidden && suggestions.length) {
    event.preventDefault();
    selected = (selected - 1 + suggestions.length) % suggestions.length;
    paintSelection();
  } else if (event.key === 'Escape') {
    if (!panel.hidden) { event.preventDefault(); hideSuggestions(); }
    else if (root.dataset.view === 'results') { event.preventDefault(); input.value = current.query; paintClear(); input.select(); }
  }
});

// Arrow keys move between results; Escape returns to the box.
results.addEventListener('keydown', (event) => {
  const items = [...results.querySelectorAll('.result, .image-tile')];
  const index = items.indexOf(document.activeElement);
  if (index < 0) return;
  if ((event.key === 'ArrowDown' || event.key === 'ArrowRight') && items[index + 1]) { event.preventDefault(); items[index + 1].focus(); }
  else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') { event.preventDefault(); (items[index - 1] || input).focus(); }
  else if (event.key === 'Escape') { event.preventDefault(); input.focus(); }
});

document.addEventListener('keydown', (event) => {
  if (!lightbox.hidden) {
    if (event.key === 'Escape') { event.preventDefault(); closeLightbox(); }
    else if (event.key === 'ArrowLeft') { event.preventDefault(); stepLightbox(-1); }
    else if (event.key === 'ArrowRight') { event.preventDefault(); stepLightbox(1); }
    else if (event.key === 'Tab') {
      const controls = [...lightbox.querySelectorAll('button:enabled, a[href]')];
      const index = controls.indexOf(document.activeElement);
      if (index < 0 || (event.shiftKey ? index === 0 : index === controls.length - 1)) {
        event.preventDefault();
        controls[event.shiftKey ? controls.length - 1 : 0].focus();
      }
    } else if (!event.ctrlKey && !event.metaKey && ['+', '=', '-', '0'].includes(event.key)) {
      event.preventDefault();
      zoomTo(event.key === '0' ? 1 : preview.scale * (event.key === '-' ? 1 / 1.5 : 1.5));
    }
    return;
  }
  // Typing anywhere on the page goes to the box.
  if (event.target === input || event.target.closest?.('input, textarea') || event.ctrlKey || event.metaKey || event.altKey || event.key.length !== 1) return;
  input.focus({ preventScroll: true });
});

window.addEventListener('popstate', (event) => {
  // One Back step for the whole gallery. Browsing pictures never rebuilds
  // the results or throws away the user's scroll position.
  if (returningToGrid) { returningToGrid = false; return; }
  if (phoneViewer && preview) { closeLightbox(true); return; }
  const picture = event.state?.picture;
  if (phoneViewer && gallery[picture]?.tile.isConnected) { openLightbox(picture, true); return; }
  closeLightbox(true);
  const state = new URLSearchParams(location.search);
  const query = state.get('q');
  if (query) search(query, { category: state.get('c') || 'general', push: false });
  else goHome({ push: false });
});

window.addEventListener('resize', () => paintTabs(false));

// ---------------------------------------------------------------- start

const startParams = new URLSearchParams(location.search);
const initial = startParams.get('q');
if (initial) {
  search(initial, { category: startParams.get('c') || 'general', push: false, animate: false });
} else if (motion && !globalThis.stillPhone) {
  // A new slot opens with the mark settling and the box widening into place.
  // Purely visual: the box is focused and typing works from the first frame.
  brand.querySelector('.st-search-mark').animate([
    { transform: 'scale(.82) rotate(-6deg)', opacity: 0 },
    { transform: 'none', opacity: 1 }
  ], { duration: 520, easing: 'cubic-bezier(.22, 1.25, .36, 1)', fill: 'backwards' });
  brand.querySelector('span').animate([
    { transform: 'translateX(-10px)', opacity: 0 },
    { transform: 'none', opacity: 1 }
  ], { duration: 420, delay: 70, easing: EASE, fill: 'backwards' });
  form.querySelector('.st-search').animate([
    { transform: 'scaleX(.94)', opacity: 0 },
    { transform: 'none', opacity: 1 }
  ], { duration: 460, delay: 40, easing: EASE, fill: 'backwards' });
}
paintClear();
requestAnimationFrame(() => { if (!initial) input.focus({ preventScroll: true }); });
window.addEventListener('pageshow', () => { paintClear(); if (!current.query) input.focus({ preventScroll: true }); });

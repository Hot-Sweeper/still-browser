const CATALOG_URL = browser.runtime.getURL('channel-catalog.json');
// Live chat (its frame or popout) gets youtube-chat.js only, never the feed UI.
const YOUTUBE_URL = /^https?:\/\/(?:www\.|m\.)?youtube\.com\/(?!live_chat)/i;
const YOUTUBE_FILES = ['youtube-words.js', 'youtube-filter.js', 'youtube-home.js', 'youtube-ui.js'];
// Channel feeds change slowly. They are kept across restarts, shown at once,
// and refreshed in the background only from the YouTube home page.
const FEED_LIFETIME_MS = 15 * 60_000;
const FETCH_LIMIT = 6;
const feedCache = new Map();
const avatarCache = new Map();
// Still writes its language into this file (StillShared.sys.mjs).
const language = fetch('local-config.json', { cache: 'no-store' }).then((response) => response.json()).then((config) => config.language, () => '').then((name) => name || navigator.language);
let catalogPromise;
let cacheSave = 0;
const cacheReady = browser.storage.local.get(['feedCache', 'avatarCache']).then(({ feedCache: feeds, avatarCache: avatars }) => {
  for (const [id, entry] of Object.entries(feeds || {})) feedCache.set(id, entry);
  for (const [id, entry] of Object.entries(avatars || {})) avatarCache.set(id, entry);
}).catch(() => {});

function saveCaches() {
  clearTimeout(cacheSave);
  cacheSave = setTimeout(() => {
    browser.storage.local.set({
      feedCache: Object.fromEntries(feedCache),
      avatarCache: Object.fromEntries([...avatarCache].filter(([, entry]) => entry.url))
    }).catch(() => {});
  }, 2000);
}

// At most FETCH_LIMIT requests at a time, so a refresh never floods the
// network or the CPU.
async function limited(items, work) {
  const results = new Array(items.length);
  let next = 0;
  const run = async () => {
    while (next < items.length) {
      const index = next++;
      try { results[index] = { status: 'fulfilled', value: await work(items[index]) }; }
      catch (reason) { results[index] = { status: 'rejected', reason }; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(FETCH_LIMIT, items.length) }, run));
  return results;
}

function catalog() {
  catalogPromise ||= fetch(CATALOG_URL).then((response) => response.json());
  return catalogPromise;
}

function decodeXml(value) {
  return String(value || '')
    .replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/i, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .trim();
}

function xmlValue(block, tag) {
  const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = String(block || '').match(new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, 'i'));
  return decodeXml(match?.[1]);
}

function channelAvatarFromHtml(html) {
  const source = String(html || '');
  const candidates = [
    source.match(/<meta\s+property="og:image"\s+content="([^"]+)/i)?.[1],
    source.match(/<meta\s+content="([^"]+)"\s+property="og:image"/i)?.[1],
    source.match(/"avatar":\{"thumbnails":\[\{"url":"([^"]+)/)?.[1],
    source.match(/"avatarViewModel":\{"image":\{"sources":\[\{"url":"([^"]+)/)?.[1],
    source.match(/"decoratedAvatarViewModel":\{"avatar":\{"avatarViewModel":\{"image":\{"sources":\[\{"url":"([^"]+)/)?.[1]
  ];
  for (const candidate of candidates) {
    const decoded = String(candidate || '').replace(/\\u0026/g, '&').replace(/\\\//g, '/');
    try {
      const parsed = new URL(decoded);
      if (['yt3.googleusercontent.com', 'yt3.ggpht.com'].includes(parsed.hostname.toLowerCase())) {
        return decoded.replace(/=s\d+(?:-[^/?#"']*)?$/i, '=s176-c-k-c0x00ffffff-no-rj');
      }
    } catch {}
  }
  return '';
}

async function avatarForChannel(channel) {
  const cached = avatarCache.get(channel.id);
  if (cached && Date.now() - cached.time < (cached.url ? 86_400_000 : 60_000)) return cached.url;
  let url = '';
  try {
    const response = await fetch(`https://www.youtube.com/channel/${channel.id}`, {
      headers: { Accept: 'text/html,application/xhtml+xml' },
      signal: AbortSignal.timeout(12_000)
    });
    if (response.ok) url = channelAvatarFromHtml(await response.text());
  } catch {}
  avatarCache.set(channel.id, { time: Date.now(), url });
  saveCaches();
  return url;
}

async function videosForChannel(channel) {
  const cached = feedCache.get(channel.id);
  if (cached && Date.now() - cached.time < FEED_LIFETIME_MS) return cached.videos;
  const avatarPromise = avatarForChannel(channel);
  const response = await fetch(`https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channel.id)}`, {
    headers: { Accept: 'application/atom+xml, application/xml;q=0.9' },
    signal: AbortSignal.timeout(12_000)
  });
  if (!response.ok) throw new Error(`RSS ${response.status}: ${channel.name}`);
  const xml = await response.text();
  if (xml.length > 2_000_000) throw new Error(`Oversized RSS: ${channel.name}`);
  const videos = [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/gi)].map((match) => {
    const entry = match[1];
    const id = xmlValue(entry, 'yt:videoId');
    const published = xmlValue(entry, 'published');
    if (!/^[\w-]{11}$/.test(id) || !Number.isFinite(Date.parse(published))) return null;
    const rawViews = entry.match(/<media:statistics\b[^>]*\bviews="(\d+)"/i)?.[1];
    const views = rawViews === undefined ? NaN : Number(rawViews);
    return {
      id, channelId: channel.id, channel: channel.name,
      title: xmlValue(entry, 'title').slice(0, 500), published,
      meta: Number.isSafeInteger(views) && views >= 0
        ? `${new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(views)} views`
        : '',
      url: `https://www.youtube.com/watch?v=${id}`,
      thumbnail: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`
    };
  }).filter(Boolean).filter((video) => !channel.feedKeywords?.length
    || channel.feedKeywords.some((term) => video.title.toLowerCase().includes(term.toLowerCase())));
  await avatarPromise.catch(() => '');
  feedCache.set(channel.id, { time: Date.now(), videos });
  saveCaches();
  return withAvatars(videos);
}

// Pictures are joined to videos when the feed is read, so a picture found
// later shows at once instead of waiting for the feed's next refresh.
function withAvatars(videos) {
  return videos.map((video) => {
    const avatar = avatarCache.get(video.channelId)?.url || video.avatar || '';
    return avatar ? { ...video, avatar } : video;
  });
}

// Channels whose picture is still missing, asked again even while their
// feed is fresh. avatarForChannel keeps its own short retry window.
async function fillMissingAvatars(channels) {
  const missing = channels.filter((channel) => !avatarCache.get(channel.id)?.url);
  if (!missing.length) return false;
  const found = await limited(missing, avatarForChannel);
  return found.some((result) => result.status === 'fulfilled' && result.value);
}

function rotateVideos(videos, channels) {
  const buckets = new Map(channels.map((channel) => [channel.id, []]));
  for (const video of videos) buckets.get(video.channelId)?.push(video);
  buckets.forEach((bucket) => bucket.sort((a, b) => Date.parse(b.published) - Date.parse(a.published)));
  const active = [...buckets.values()].filter((bucket) => bucket.length)
    .sort((a, b) => Date.parse(b[0].published) - Date.parse(a[0].published));
  const mixed = [];
  for (let round = 0; active.some((bucket) => bucket[round]); round++) {
    for (const bucket of active) if (bucket[round]) mixed.push(bucket[round]);
  }
  return mixed.slice(0, 180);
}

// What is cached right now, without any network request.
function cachedFeed(channels) {
  const videos = [];
  let missing = 0;
  for (const channel of channels) {
    const entry = feedCache.get(channel.id);
    if (entry) videos.push(...withAvatars(entry.videos));
    else missing++;
  }
  return { videos: rotateVideos(videos, channels), failed: [], loading: missing === channels.length && channels.length > 0 };
}

function feedStale(channels) {
  return channels.some((channel) => {
    const entry = feedCache.get(channel.id);
    return !entry || Date.now() - entry.time >= FEED_LIFETIME_MS;
  });
}

async function feedFor(channels) {
  const settled = await limited(channels, videosForChannel);
  const videos = [];
  const failed = [];
  settled.forEach((result, index) => {
    if (result.status === 'fulfilled') videos.push(...result.value);
    else failed.push(channels[index].name);
  });
  return { videos: rotateVideos(videos, channels), failed, loading: false };
}

async function currentChannels() {
  const source = await catalog();
  const { enabledChannelIds } = await browser.storage.local.get('enabledChannelIds');
  const enabled = Array.isArray(enabledChannelIds)
    ? new Set(enabledChannelIds)
    : new Set(source.learningChannels.map((channel) => channel.id));
  return { source, learning: source.learningChannels.filter((channel) => enabled.has(channel.id)) };
}

function channelInfo({ id, name }) {
  return { id, name, avatar: avatarCache.get(id)?.url || '' };
}

async function managerChannels() {
  await cacheReady;
  const { source, learning } = await currentChannels();
  const enabled = new Set(learning.map(({ id }) => id));
  return source.learningChannels.map((channel) => ({
    ...channelInfo(channel), enabled: enabled.has(channel.id)
  }));
}

async function inject(tabId, config) {
  const applied = await browser.scripting.executeScript({
    target: { tabId }, world: 'MAIN',
    func: (nextConfig) => {
      window.__stillLearningFilterConfig = nextConfig;
      window.__stillLearningFilter?.update(nextConfig);
      window.__stillYouTubeHome?.update(nextConfig);
      // Declarative scripts will run as the DOM becomes ready. Only fall
      // back to file injection for pages open before extension registration.
      return document.readyState === 'loading' || Boolean(window.__stillLearningFilter && window.__stillYouTubeHome && window.__stillDownloadUi);
    },
    args: [config]
  });
  if (applied[0]?.result) return;
  for (const file of YOUTUBE_FILES) {
    await browser.scripting.executeScript({ target: { tabId }, world: 'MAIN', files: [file] });
  }
}

let refreshing = null;
let selectionVersion = 0;

async function refreshTab(tabId, url) {
  if (!YOUTUBE_URL.test(url || '')) return;
  await cacheReady;
  const version = selectionVersion;
  const { source, learning } = await currentChannels();
  const speaks = await language;
  if (version !== selectionVersion) return;
  // Refreshes can populate avatars that weren't cached on the first injection.
  const base = () => ({
    enabled: learning.map(channelInfo),
    musicChannels: source.musicChannels.map(channelInfo),
    learnPageUrl: browser.runtime.getURL('manage.html'),
    language: speaks
  });
  // Show what is cached immediately.
  try {
    await inject(tabId, { ...base(), homeFeed: cachedFeed(learning), musicHomeFeed: cachedFeed(source.musicChannels) });
  } catch { return; }
  // Only the home page shows these feeds, so only it refreshes them.
  let path = '';
  try { path = new URL(url).pathname; } catch {}
  if (path !== '/') return;
  if (version !== selectionVersion) return;
  if (!feedStale([...learning, ...source.musicChannels])) {
    if (await fillMissingAvatars([...learning, ...source.musicChannels]) && version === selectionVersion) {
      try { await inject(tabId, { ...base(), homeFeed: cachedFeed(learning), musicHomeFeed: cachedFeed(source.musicChannels) }); } catch {}
    }
    return;
  }
  // Share in-flight requests. Re-evaluate the new selection against the updated
  // cache before issuing requests for any newly enabled channels.
  if (refreshing && refreshing.version !== version) {
    await refreshing.job;
    if (version === selectionVersion) return refreshTab(tabId, url);
    return;
  }
  if (!refreshing) {
    const job = Promise.all([feedFor(learning), feedFor(source.musicChannels)])
      .finally(() => { refreshing = null; });
    refreshing = { version, job };
  }
  const [homeFeed, musicHomeFeed] = await refreshing.job;
  if (version !== selectionVersion) return;
  try { await inject(tabId, { ...base(), homeFeed, musicHomeFeed }); } catch {}
}

browser.tabs.onUpdated.addListener((tabId, change, tab) => {
  if ((change.status === 'loading' || change.status === 'complete') && YOUTUBE_URL.test(tab.url || '')) {
    refreshTab(tabId, tab.url).catch(console.error);
  }
});

browser.storage.onChanged.addListener(async (changes, area) => {
  if (area !== 'local' || !changes.enabledChannelIds) return;
  selectionVersion++;
  const tabs = await browser.tabs.query({ url: ['*://*.youtube.com/*'] });
  tabs.forEach((tab) => refreshTab(tab.id, tab.url).catch(console.error));
});

// Still may reach this computer and the home network without the question
// websites get, so it never fetches from there for one: no address that names
// such a place, unless the page itself is on it, and no redirect, which could
// lead to one.
function mayFetchFor(address, page) {
  const { protocol, hostname } = new URL(address);
  if (!/^https?:$/.test(protocol)) return false;
  if (hostname === new URL(page).hostname) return true;
  const host = hostname.replace(/\.$/, '');
  return host.includes('.') && !/^[\d.]+$|(^fritz\.box|\.(localhost|local|internal|lan|home|home\.arpa|fritz\.box|ts\.net))$/.test(host);
}

browser.action.onClicked.addListener(() => browser.runtime.openOptionsPage());
browser.runtime.onMessage.addListener((message, sender) => {
  if (message?.type === 'youtube-ready' && sender.tab?.id && YOUTUBE_URL.test(sender.url || '')) return refreshTab(sender.tab.id, sender.url);
  if (message?.type === 'open-manager') return browser.runtime.openOptionsPage();
  // Dark pages (dark-pages.js): Dark Reader goes only into pages that need it,
  // into the same frame and isolated world as the script that asked.
  if (message?.type === 'dark-pages-load' && sender.tab?.id !== undefined) {
    return browser.scripting.executeScript({ target: { tabId: sender.tab.id, frameIds: [sender.frameId ?? 0] }, files: ['darkreader.js'] }).then(() => true);
  }
  // Sites whose darkening came out unreadable show as they normally do for
  // the rest of the session.
  if (message?.type === 'dark-pages-broken' && typeof message.host === 'string') {
    const key = `dark-broken:${message.host.slice(0, 200)}`;
    const store = browser.storage.session || browser.storage.local;
    if (message.broken) return store.set({ [key]: true }).then(() => true);
    return store.get(key).then((found) => Boolean(found[key]));
  }
  if (message?.type === 'dark-pages-fetch' && sender.tab && URL.canParse(message.url) && mayFetchFor(message.url, sender.url)) {
    return fetch(message.url, { credentials: 'omit', cache: 'force-cache', redirect: 'error' }).then(async (response) => {
      if (!response.ok) return null;
      const data = await response.arrayBuffer();
      return data.byteLength > 8 * 1024 * 1024 ? null : { type: response.headers.get('content-type') || '', data };
    }).catch(() => null);
  }
  if (message?.type === 'get-catalog' && sender.url === browser.runtime.getURL('manage.html')) return managerChannels();
  // The summary endpoint for Still's SearXNG pages (searxng-summary.js).
  if (message?.type === 'local-config') return fetch('local-config.json', { cache: 'no-store' }).then((response) => (response.ok ? response.json() : {})).catch(() => ({}));
  if (message?.type === 'history-search' && typeof message.text === 'string') {
    return browser.history.search({ text: message.text.slice(0, 200), startTime: 0, maxResults: 60 });
  }
  return undefined;
});

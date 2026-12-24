// Bridge between Still for Android and the cookie jar: GeckoView has no
// cookie API of its own, so the app reads and writes cookies through here.
const port = browser.runtime.connectNative("still");

const sameSiteName = (value) => ({ 0: "no_restriction", 1: "lax", 2: "strict" })[value] || "no_restriction";
const sameSiteValue = (name) => ({ no_restriction: 0, lax: 1, strict: 2 })[name] ?? 0;

function toRecord(cookie) {
  return {
    host: cookie.domain,
    name: cookie.name,
    path: cookie.path,
    value: cookie.value,
    secure: cookie.secure,
    httpOnly: cookie.httpOnly,
    session: cookie.session,
    expiry: cookie.session ? 0 : Math.round(cookie.expirationDate * 1000),
    sameSite: sameSiteValue(cookie.sameSite),
    schemeMap: cookie.secure ? 2 : 1
  };
}

async function setOne(record) {
  const bare = record.host.replace(/^\./, "");
  const details = {
    url: `${record.secure ? "https" : "http"}://${bare}${record.path || "/"}`,
    name: record.name,
    value: record.value ?? "",
    path: record.path || "/",
    secure: !!record.secure,
    httpOnly: !!record.httpOnly,
    sameSite: sameSiteName(record.sameSite)
  };
  if (record.host.startsWith(".")) details.domain = bare;
  if (!record.session && record.expiry) details.expirationDate = record.expiry / 1000;
  await browser.cookies.set(details);
}

async function removeOne(record) {
  const bare = record.host.replace(/^\./, "");
  for (const scheme of ["https", "http"]) {
    await browser.cookies.remove({ url: `${scheme}://${bare}${record.path || "/"}`, name: record.name }).catch(() => {});
  }
}

// Still Search's page (search/phone.js) can ask the app through here as
// well: this port is always open, a page's own native messages may not be.
// Only the extension's own pages are answered.
let asks = 0;
const asking = new Map();
browser.runtime.onMessage.addListener((message, sender) => {
  if (!message?.still || !String(sender.url || "").startsWith(location.origin)) return undefined;
  const id = `page-${++asks}`;
  return new Promise((resolve) => {
    asking.set(id, resolve);
    port.postMessage({ ask: id, message: message.still });
    setTimeout(() => { if (asking.delete(id)) resolve(null); }, 4000);
  });
});

port.onMessage.addListener(async (message) => {
  if (message.answer) {
    asking.get(message.answer)?.(message.result ?? null);
    asking.delete(message.answer);
    return;
  }
  if (message.type === "dark") return; // below
  try {
    let result = null;
    if (message.type === "getAll") {
      result = (await browser.cookies.getAll({})).map(toRecord);
    } else if (message.type === "apply") {
      let failed = 0;
      for (const record of message.cookies || []) {
        try { record.deleted ? await removeOne(record) : await setOne(record); } catch { failed++; }
      }
      result = { failed };
    } else if (message.type === "allowHttp") {
      // "Continue to HTTP site" on Still's HTTPS-only notice (experiments/protection.js).
      result = await browser.stillProtection.allowHttp(message.url);
    }
    port.postMessage({ id: message.id, ok: true, result });
  } catch (error) {
    port.postMessage({ id: message.id, ok: false, error: String(error) });
  }
});

// Still Search on the phone (search/phone-engines.js) asks DuckDuckGo for
// images, videos and news; those lists answer only with DuckDuckGo's own
// page as the referrer, which a page cannot set for another site. Only the
// search page's own requests get it.
browser.webRequest.onBeforeSendHeaders.addListener((details) => {
  const from = String(details.documentUrl || details.originUrl || "");
  if (!from.startsWith(location.origin)) return {};
  const requestHeaders = details.requestHeaders.filter((header) => header.name.toLowerCase() !== "referer");
  requestHeaders.push({ name: "Referer", value: "https://duckduckgo.com/" });
  return { requestHeaders };
}, { urls: ["https://duckduckgo.com/i.js*", "https://duckduckgo.com/v.js*", "https://duckduckgo.com/news.js*"] }, ["blocking", "requestHeaders"]);

// TikTok videos (tiktok-phone.js): Still plays the video from the page's own
// data, so TikTok's scripts never run on these pages. No app prompts, no
// feed, no next video. "?still=page" keeps TikTok's own page.
browser.webRequest.onHeadersReceived.addListener((details) => {
  const url = new URL(details.url);
  if (!/^\/(?:@[^/]*\/(?:video|photo)|v)\/\d{6,}/.test(url.pathname) || url.searchParams.get("still") === "page") return {};
  const responseHeaders = details.responseHeaders || [];
  responseHeaders.push({ name: "Content-Security-Policy", value: "script-src 'none'" });
  return { responseHeaders };
}, { urls: ["*://www.tiktok.com/*", "*://m.tiktok.com/*"], types: ["main_frame"] }, ["blocking", "responseHeaders"]);

// YouTube is always dark in Still (youtube-phone.js), but it picks the colours of its words
// from its own preference, else from the phone's theme: in Light they came dark on black. So
// the page is asked for in YouTube's dark theme; the cookie it keeps stays as it is.
// "f6" in PREF is a hex number of switches: 0x400 is dark, 0x80000 is light.
browser.webRequest.onBeforeSendHeaders.addListener(({ requestHeaders }) => {
  const header = requestHeaders.find(({ name }) => name.toLowerCase() === "cookie");
  const cookies = (header?.value || "").split("; ").filter(Boolean);
  const at = cookies.findIndex((cookie) => cookie.startsWith("PREF="));
  const pref = new URLSearchParams(at < 0 ? "" : cookies[at].slice(5));
  pref.set("f6", (((parseInt(pref.get("f6"), 16) || 0) & ~0x80000) | 0x400).toString(16));
  cookies.splice(at < 0 ? cookies.length : at, 1, `PREF=${pref}`);
  if (header) header.value = cookies.join("; ");
  else requestHeaders.push({ name: "Cookie", value: cookies.join("; ") });
  return { requestHeaders };
}, { urls: ["*://m.youtube.com/*", "*://www.youtube.com/*"], types: ["main_frame"] }, ["blocking", "requestHeaders"]);

// Dark pages (dark-pages.js and Dark Reader, from desktop Still): the app
// says its theme ({ mode: "dark" | "oled" | null, off }), kept here and
// given to every page at its very start, so nothing flashes white.
const DARK_LEAVE = [
  "*://*.youtube.com/*", "*://youtube.com/*", "*://*.tiktok.com/*", "*://docs.google.com/*", "*://*.figma.com/*",
  "*://127.0.0.1/*", "*://localhost/*"
];
let darkScripts = null;
async function darkPages(state) {
  const registering = browser.contentScripts.register({
    matches: ["http://*/*", "https://*/*"],
    excludeMatches: DARK_LEAVE,
    js: [{ code: `globalThis.stillDarkState = ${JSON.stringify(state || null)};` }, { file: "darkreader.js" }, { file: "dark-phone.js" }, { file: "dark-pages.js" }],
    allFrames: true,
    runAt: "document_start"
  });
  const before = darkScripts;
  darkScripts = await registering;
  await before?.unregister();
}
browser.storage.local.get("dark").then(({ dark }) => darkPages(dark)).catch((error) => console.error("Still dark pages", error));
port.onMessage.addListener((message) => {
  if (message?.type !== "dark") return;
  const state = { mode: message.mode || null, off: !!message.off };
  browser.storage.local.get("dark").then(({ dark }) => {
    if (JSON.stringify(dark) === JSON.stringify(state)) return;
    browser.storage.local.set({ dark: state });
    darkPages(state).catch((error) => console.error("Still dark pages", error));
  });
});

/** Whether an address leads to this phone, the home network or the tailnet instead of the web. */
function atHome(url) {
  let host;
  try { host = new URL(url).hostname.toLowerCase().replace(/\.$/, ""); } catch { return true; }
  if (host.startsWith("[")) return !/^\[[23]/.test(host);
  const ip = host.match(/^(\d+)\.(\d+)\.\d+\.\d+$/)?.slice(1).map(Number);
  if (ip) return ip[0] === 0 || ip[0] === 10 || ip[0] === 127 || (ip[0] === 100 && ip[1] >= 64 && ip[1] < 128) || (ip[0] === 169 && ip[1] === 254) ||
    (ip[0] === 172 && ip[1] >= 16 && ip[1] < 32) || (ip[0] === 192 && ip[1] === 168);
  return !host.includes(".") || /(?:^|\.)(?:local|localhost|lan|home|internal|intranet|home\.arpa|fritz\.box|ts\.net)$/.test(host);
}

// Stylesheets and images from other sites come through here for Dark
// Reader, which may read them (the page could not).
browser.runtime.onMessage.addListener((message, sender) => {
  if (message?.type === "dark-pages-load") return Promise.resolve(true);
  if (message?.type !== "dark-pages-fetch" || !sender.tab || !/^https?:/.test(String(message.url))) return undefined;
  // This request does not pass the check that keeps sites off your home network, so it makes its own.
  if (atHome(message.url) && !atHome(sender.url)) return Promise.resolve(null);
  return fetch(message.url, { credentials: "omit", cache: "force-cache" }).then(async (response) => {
    if (!response.ok) return null;
    const data = await response.arrayBuffer();
    return data.byteLength > 8 * 1024 * 1024 ? null : { type: response.headers.get("content-type") || "", data };
  }).catch(() => null);
});

// Still's YouTube on the phone (youtube-phone.js): Selective and Music read
// the same channel lists as the desktop (channel-catalog.json, built from
// src/main.js), and Subscriptions reads the channels you follow, all from
// YouTube's public channel feeds. Feeds change slowly: each is kept 15
// minutes (and across restarts), at most six are read at a time.
const FEED_LIFETIME_MS = 15 * 60_000;
const feedCache = new Map();
const feedsReady = browser.storage.local.get("youtubeFeeds").then(({ youtubeFeeds }) => {
  for (const [id, entry] of Object.entries(youtubeFeeds || {})) feedCache.set(id, entry);
}).catch(() => {});
let feedSave = 0;
function saveFeeds() {
  clearTimeout(feedSave);
  feedSave = setTimeout(() => {
    // Only what is still fresh enough to show is kept.
    const keep = [...feedCache].filter(([, entry]) => Date.now() - entry.time < 7 * 86_400_000);
    browser.storage.local.set({ youtubeFeeds: Object.fromEntries(keep) }).catch(() => {});
  }, 2000);
}
let catalogPromise = null;
const youtubeCatalog = () => catalogPromise ||= fetch(browser.runtime.getURL("channel-catalog.json")).then((r) => r.json())
  .catch(() => ({ learningChannels: [], musicChannels: [] }));

const xmlDecode = (value) => String(value || "").replace(/&(?:#(\d+)|#x([0-9a-f]+)|(amp|lt|gt|quot|apos));/gi, (_, dec, hex, name) =>
  dec ? String.fromCodePoint(Number(dec)) : hex ? String.fromCodePoint(parseInt(hex, 16)) : ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" })[name.toLowerCase()]);
const xmlValue = (block, tag) => xmlDecode(block.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "i"))?.[1]).trim();
const compact = new Intl.NumberFormat(navigator.language, { notation: "compact", maximumFractionDigits: 1 });
const VIEWS = /^de\b/i.test(navigator.language) ? "Aufrufe" : "views";

async function channelVideos(channel) {
  const cached = feedCache.get(channel.id);
  if (cached && Date.now() - cached.time < FEED_LIFETIME_MS) return cached.videos;
  const response = await fetch(`https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channel.id)}`, {
    credentials: "omit", signal: AbortSignal.timeout(12_000)
  });
  if (!response.ok) throw new Error(`feed ${response.status}`);
  const xml = await response.text();
  if (xml.length > 2_000_000) throw new Error("feed too large");
  const videos = [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/gi)].map(([, entry]) => {
    const id = xmlValue(entry, "yt:videoId");
    const published = xmlValue(entry, "published");
    // Shorts come through the same feed; the desktop's feeds leave them out too.
    if (!/^[\w-]{11}$/.test(id) || !Number.isFinite(Date.parse(published)) || /\/shorts\//.test(entry)) return null;
    const views = Number(entry.match(/<media:statistics\b[^>]*\bviews="(\d+)"/i)?.[1]);
    return {
      id, published, channelId: channel.id, channel: xmlValue(entry, "name") || channel.name,
      title: xmlValue(entry, "title").slice(0, 300),
      meta: Number.isSafeInteger(views) ? `${compact.format(views)} ${VIEWS}` : ""
    };
  }).filter(Boolean);
  feedCache.set(channel.id, { time: Date.now(), videos });
  saveFeeds();
  return videos;
}

// Newest first per channel, then one from each channel in turn, so no
// channel floods the list (as on the desktop).
function rotate(videos, channels) {
  const buckets = new Map(channels.map((channel) => [channel.id, []]));
  for (const video of videos) buckets.get(video.channelId)?.push(video);
  const active = [...buckets.values()].filter((bucket) => bucket.length);
  active.forEach((bucket) => bucket.sort((a, b) => Date.parse(b.published) - Date.parse(a.published)));
  active.sort((a, b) => Date.parse(b[0].published) - Date.parse(a[0].published));
  const mixed = [];
  for (let round = 0; active.some((bucket) => bucket[round]); round++) for (const bucket of active) if (bucket[round]) mixed.push(bucket[round]);
  return mixed.slice(0, 180);
}

async function youtubeFeed(channels, cachedOnly) {
  await feedsReady;
  const list = (Array.isArray(channels) ? channels : []).filter((c) => /^UC[\w-]{22}$/.test(c?.id || "")).slice(0, 90)
    .map((c) => ({ id: c.id, name: String(c.name || "").slice(0, 120), avatar: String(c.avatar || "") }));
  if (cachedOnly) return { videos: rotate(list.flatMap((c) => feedCache.get(c.id)?.videos || []), list), failed: [] };
  const videos = [];
  const failed = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(6, list.length) }, async () => {
    while (next < list.length) {
      const channel = list[next++];
      try { videos.push(...(await channelVideos(channel)).map((v) => ({ ...v, avatar: channel.avatar }))); } catch { failed.push(channel.name); }
    }
  }));
  return { videos: rotate(videos, list), failed };
}

browser.runtime.onMessage.addListener((message, sender) => {
  if (!message?.youtube || !/^https:\/\/(?:m|www)\.youtube\.com\//.test(String(sender.url || ""))) return undefined;
  if (message.youtube === "catalog") return youtubeCatalog();
  if (message.youtube === "feed") return youtubeFeed(message.channels, !!message.cached);
  return undefined;
});


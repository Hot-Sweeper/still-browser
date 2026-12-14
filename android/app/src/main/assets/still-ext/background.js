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

// Dark pages (dark-pages.js and Dark Reader, from desktop Still): the app
// says its theme ({ mode: "dark" | "oled" | null, off }), kept here and
// given to every page at its very start, so nothing flashes white.
const DARK_LEAVE = [
  "*://*.youtube.com/*", "*://youtube.com/*", "*://docs.google.com/*", "*://*.figma.com/*",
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

// Stylesheets and images from other sites come through here for Dark
// Reader, which may read them (the page could not).
browser.runtime.onMessage.addListener((message, sender) => {
  if (message?.type === "dark-pages-load") return Promise.resolve(true);
  if (message?.type !== "dark-pages-fetch" || !sender.tab || !/^https?:/.test(String(message.url))) return undefined;
  return fetch(message.url, { credentials: "omit", cache: "force-cache" }).then(async (response) => {
    if (!response.ok) return null;
    const data = await response.arrayBuffer();
    return data.byteLength > 8 * 1024 * 1024 ? null : { type: response.headers.get("content-type") || "", data };
  }).catch(() => null);
});

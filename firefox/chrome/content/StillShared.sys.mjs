// App-wide pieces shared by all Still windows: Still Search, the extension,
// window identity, and the channel from page helpers to each window.
// No system-wide hooks: Ctrl+wheel over pages comes from StillPageChild.
const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  accountChooserURL: "resource://still/StillGoogleChooser.sys.mjs",
  AddonManager: "resource://gre/modules/AddonManager.sys.mjs",
  setInterval: "resource://gre/modules/Timer.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
  SessionStore: "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
  PlacesUtils: "resource://gre/modules/PlacesUtils.sys.mjs",
  SearchService: "moz-src:///toolkit/components/search/SearchService.sys.mjs",
  Subprocess: "resource://gre/modules/Subprocess.sys.mjs",
  StillHost: "resource://still/StillHost.sys.mjs"
});

// Each Still window registers its handlers here. Modules cannot rely on
// properties set on chrome windows by window scripts, so this is the one
// channel from shared code (page messages) to a window.
const windowHandlers = new WeakMap();
const loginLists = new WeakMap();
const passkeySheets = new WeakMap();

// Keyed by document: a window can reach shared code as different proxy
// objects, but its document is always the same object.
function handlersFor(win) {
  return win?.document ? windowHandlers.get(win.document) : null;
}

let extensionStarted = false;
let splashShown = false;
let resolveExtension;
const extensionReady = new Promise((resolve) => { resolveExtension = resolve; });

function stillFile(...parts) {
  const file = Services.dirsvc.get("GreD", Ci.nsIFile);
  file.append("still-chrome");
  for (const part of parts) file.append(part);
  return file;
}

// Settings that belong to this machine, not to the code: the address of the
// GridAPI that writes Still Search's summaries. The still.search.ai pref
// wins ("off" turns summaries off, a URL sets the address); otherwise it is
// the server GridUI Desktop is signed in to. The extension reads the file.
async function gridApiServer() {
  const home = Services.dirsvc.get("Home", Ci.nsIFile).path;
  const candidates = Services.appinfo.OS === "WINNT"
    ? [PathUtils.join(Services.dirsvc.get("AppData", Ci.nsIFile).path, "GridUI Desktop", "data", "settings.json")]
    : [PathUtils.join(home, ".config", "GridUI Desktop", "data", "settings.json")];
  for (const path of candidates) {
    try {
      const server = (await lazy.StillHost.readJSON(path))?.server;
      if (/^https?:\/\//.test(server || "")) return server;
    } catch {}
  }
  return "";
}

// Where searches go. Still Search (the default) is Still's own results page
// over the local SearXNG; the others send the query straight to that
// engine. `builtin` is Firefox's own engine of that name, when it has one.
const SEARCH_ENGINES = [
  { id: "still", name: "Still Search", logo: "resource://still/still-mark.svg" },
  { id: "searxng", name: "SearXNG", logo: "resource://still/logos/searxng.svg", url: `http://127.0.0.1:${48230}/search?q={q}` },
  { id: "google", name: "Google", logo: "resource://still/logos/google.svg", url: "https://www.google.com/search?q={q}", builtin: "Google" },
  { id: "duckduckgo", name: "DuckDuckGo", logo: "resource://still/logos/duckduckgo.svg", url: "https://duckduckgo.com/?q={q}", builtin: "DuckDuckGo" },
  { id: "brave", name: "Brave", logo: "resource://still/logos/brave.svg", url: "https://search.brave.com/search?q={q}" }
];

// Engines you add in Settings: [{ id, name, url }] with {q} where the query
// goes. Their logo is the site's own icon.
function customSearchEngines() {
  let list = [];
  try { list = JSON.parse(Services.prefs.getStringPref("still.search.custom", "[]")); } catch {}
  return (Array.isArray(list) ? list : []).filter((engine) => engine?.id && /^https?:\/\/.+\{q\}/.test(engine.url || ""))
    .map((engine) => {
      let origin = "";
      try { origin = new URL(engine.url.replace("{q}", "")).origin; } catch {}
      return { ...engine, name: engine.name || origin.replace(/^https?:\/\/(www\.)?/, ""), logo: origin ? `${origin}/favicon.ico` : "", custom: true };
    });
}

function allSearchEngines() {
  return [...SEARCH_ENGINES, ...customSearchEngines()];
}

function searchEngine() {
  const id = Services.prefs.getStringPref("still.search.engine", "still");
  return allSearchEngines().find((engine) => engine.id === id) || SEARCH_ENGINES[0];
}

// The address a query goes to with the chosen engine, or "" for Still Search.
function searchUrlFor(query) {
  const engine = searchEngine();
  return engine.url ? engine.url.replace("{q}", encodeURIComponent(query)) : "";
}

async function writeLocalConfig(dir) {
  const choice = Services.prefs.getStringPref("still.search.ai", "").trim();
  const aiEndpoint = choice === "off" ? "" : /^https?:\/\//.test(choice) ? choice : await gridApiServer();
  const file = dir.clone();
  file.append("local-config.json");
  await IOUtils.writeJSON(file.path, {
    aiEndpoint: aiEndpoint ? aiEndpoint.replace(/\/*$/, "/") : "",
    language: Services.prefs.getStringPref("still.language", "") || Services.locale.systemLocale || Services.locale.appLocaleAsBCP47,
    searchUrl: searchEngine().url || ""
  });
}

// Power: plugged in or on battery. On Linux the kernel's power supply list
// is read every 20 seconds (one small file read); a computer without a
// battery always counts as plugged in. On battery, and while the setting
// is on, Still saves where it cannot be felt: background pages run their
// timers less often and fewer hidden slots stay painted (windows also
// sleep slots sooner and poll the cursor less while it is far from the
// bar). Windows learn of changes through the "still-power" topic.
const POWER_DIR = "/sys/class/power_supply";
let powerState = { battery: false, present: false };
let powerTimer = null;

async function readPower() {
  // For tests on a computer without a battery: "battery" or "ac".
  const simulate = Services.prefs.getStringPref("still.power.simulate", "");
  if (simulate) return { battery: simulate === "battery", present: true };
  if (Services.appinfo.OS !== "Linux") return { battery: false, present: false };
  let supplies = [];
  try { supplies = await IOUtils.getChildren(POWER_DIR); } catch { return { battery: false, present: false }; }
  let mains = false;
  let present = false;
  let discharging = false;
  for (const dir of supplies) {
    const read = async (name) => { try { return (await IOUtils.readUTF8(PathUtils.join(dir, name))).trim(); } catch { return ""; } };
    const type = await read("type");
    if (type === "Mains" || type === "USB") { if ((await read("online")) === "1") mains = true; }
    else if (type === "Battery" && (await read("scope")) !== "Device") {
      present = true;
      if ((await read("status")) === "Discharging") discharging = true;
    }
  }
  return { battery: present && !mains && discharging, present };
}

function powerSaving() {
  return powerState.battery && Services.prefs.getBoolPref("still.power.saver", true);
}

function applyPower() {
  const saving = powerSaving();
  const defaults = Services.prefs.getDefaultBranch("");
  // Hidden pages: timers at most every 2 s instead of every second.
  defaults.setIntPref("dom.min_background_timeout_value", saving ? 2000 : 1000);
  // Painted slots: the current one and its neighbours instead of all five.
  defaults.setIntPref("browser.tabs.remote.tabCacheSize", saving ? 3 : 5);
  Services.obs.notifyObservers(null, "still-power", saving ? "saving" : "normal");
}

async function watchPower() {
  if (powerTimer) return;
  const check = async () => {
    const next = await readPower();
    const changed = next.battery !== powerState.battery || next.present !== powerState.present;
    powerState = next;
    if (changed) applyPower();
  };
  await check();
  if (!powerState.present) return; // no battery: nothing to watch
  powerTimer = lazy.setInterval(check, 20 * 1000);
  Services.prefs.addObserver("still.power.saver", applyPower);
}

// Still's page features (start page, YouTube, channel manager) ship as a
// WebExtension next to the runtime. Release Firefox only runs unsigned
// extensions as temporary add-ons, so it is loaded again on every start.
async function startExtension() {
  if (extensionStarted) return;
  extensionStarted = true;
  const dir = stillFile("extension");
  if (!dir.exists()) return;
  try {
    await writeLocalConfig(dir).catch((error) => console.error("Still could not write its local config", error));
    await lazy.AddonManager.installTemporaryAddon(dir);
    allowOwnLocalServices();
    // Alt+Home leads to Still's start page at once (its address is known only
    // now; still.cfg names Firefox's until then).
    const start = WebExtensionPolicy.getByID("still-prototype@tim.local")?.getURL("newtab.html");
    if (start) Services.prefs.getDefaultBranch("").setStringPref("browser.startup.homepage", start);
    await lazy.SessionStore.promiseAllWindowsRestored;
    reopenStartPages();
  } catch (error) {
    console.error("Still could not load its extension", error);
  } finally {
    resolveExtension();
  }
}

// Still's start page gets its search results from Still's own search
// service on 127.0.0.1. Firefox's local network protection would ask about
// that on every search ("Still wants to access other apps and services on
// this device"), so Still's own pages are allowed up front. Websites still
// ask as in Firefox.
function allowOwnLocalServices() {
  try {
    const policy = WebExtensionPolicy.getByID("still-prototype@tim.local");
    if (!policy) return;
    const principal = Services.scriptSecurityManager.createContentPrincipal(Services.io.newURI(policy.getURL()), {});
    for (const type of ["loopback-network", "local-network"]) {
      Services.perms.addFromPrincipal(principal, type, Services.perms.ALLOW_ACTION, Services.perms.EXPIRE_NEVER);
    }
  } catch (error) {
    console.error("Still could not allow its own local services", error);
  }
}

// Tabs that opened before the extension was ready show Firefox's own start
// page, or a failed copy of Still's (session restore runs before the
// extension exists). Load Still's start page or reload Still's own pages.
function reopenStartPages() {
  const policy = WebExtensionPolicy.getByID("still-prototype@tim.local");
  const ownHost = policy?.mozExtensionHostname;
  const principal = Services.scriptSecurityManager.getSystemPrincipal();
  for (const win of lazy.BrowserWindowTracker.orderedWindows) {
    const repair = (tab, tries = 0) => {
      if (tab.closing || win.closed || tab.hasAttribute("pending")) return;
      // One of our own pages that the session brought back before the extension
      // was there failed, and is never reported as restored: the slot in front
      // stayed an empty white page after a restart.
      const lost = ownHost && tab.linkedBrowser.currentURI?.spec.startsWith(`moz-extension://${ownHost}/`);
      if (!lost && lazy.SessionStore.isTabRestoring(tab)) {
        tab.addEventListener("SSTabRestored", () => repair(tab), { once: true });
        return;
      }
      const browser = tab.linkedBrowser;
      let spec = browser.currentURI?.spec || "";
      try { if (browser.documentURI?.spec.startsWith("about:neterror")) spec = browser.documentURI.spec; } catch {}
      const startUrl = win.BROWSER_NEW_TAB_URL;
      // On its way, perhaps to Firefox's own start page (a new slot opened in
      // the first second): look again once it is there.
      if (spec === "about:blank" && tab.hasAttribute("busy") && tries < 20) {
        win.setTimeout(() => repair(tab, tries + 1), 250);
        return;
      }
      if (spec === "about:home" || spec === "about:newtab" || (spec === "about:blank" && !tab.hasAttribute("busy") && !browser.userTypedValue)) {
        if (startUrl?.startsWith("moz-extension:")) browser.fixupAndLoadURIString(startUrl, { triggeringPrincipal: principal });
        return;
      }
      // Only repair our extension pages, never retry unrelated failed sites
      // or interrupt a requested navigation that has not committed yet.
      let failedUrl = "";
      if (spec.startsWith("about:neterror")) {
        try { failedUrl = new URL(spec).searchParams.get("u") || ""; } catch {}
      }
      if (ownHost && [spec, failedUrl].some((url) => url.startsWith(`moz-extension://${ownHost}/`))) browser.reload();
    };
    for (const tab of win.gBrowser.tabs) repair(tab);
  }
}

Services.obs.addObserver(() => {
  try { search?.kill(); } catch {}
  // The service starts a child process of its own before it can be tied to
  // the browser; end every copy of Still's own executable (exact path).
  try { if (Services.appinfo.OS === "WINNT") stopStaleSearch(stillFile("searxng", "searxng-sidecar.exe").path); } catch {}
}, "quit-application");

// Still Search: the bundled local SearXNG service, started with the browser
// so Still opens like an app (no terminal). Same settings as the Electron build.
const SEARCH_PORT = 48230;
let search = null;
let checkSearch = null;

const SEARCH_SETTINGS = (secret) => `# Managed locally by Still Browser.
use_default_settings:
  engines:
    remove:
      - google
      - google images
      - google news
      - google videos
      - google cse
      - google cse images
      - google scholar
      - google play apps
      - google play movies
      - wikidata

general:
  debug: false
  instance_name: "Still Search"
  enable_metrics: false

search:
  safe_search: 0
  autocomplete: ""
  # Site icons for results, fetched by Still Search itself (see faviconsFor).
  favicon_resolver: "duckduckgo"
  formats:
    - html
    - json

server:
  secret_key: "${secret}"
  bind_address: "127.0.0.1"
  limiter: false
  image_proxy: true
  method: "GET"

# More independent engines, so one engine refusing requests does not leave
# a search empty.
engines:
  - name: bing
    disabled: false
  - name: mojeek
    disabled: false
  - name: yahoo
    disabled: false
`;

// Still Search is the only search interface: when Firefox is about to show
// one of SearXNG's own pages in a tab (the "Search for..." menu, a typed
// address, a link inside SearXNG), the tab opens Still's results page for
// the same query instead. JSON requests from Still's page are left alone.
const SEARXNG_CATEGORIES = new Map([["general", "general"], ["images", "images"], ["videos", "videos"], ["news", "news"]]);
let redirectInstalled = false;

function stillSearchUrl(uri) {
  const startPage = lazy.BrowserWindowTracker.getTopWindow()?.BROWSER_NEW_TAB_URL || "";
  if (!/^moz-extension:\/\/[^/]+\/newtab\.html$/.test(startPage)) return "";
  let params;
  try { params = new URL(uri.spec).searchParams; } catch { return startPage; }
  const query = (params.get("q") || "").trim();
  if (!query) return startPage;
  const category = SEARXNG_CATEGORIES.get((params.get("categories") || params.get("category") || "general").split(",")[0]) || "general";
  const out = new URLSearchParams({ q: query });
  if (category !== "general") out.set("c", category);
  return `${startPage}?${out}`;
}

function installNavigationRedirects() {
  if (redirectInstalled) return;
  redirectInstalled = true;
  Services.obs.addObserver((subject) => {
    let channel;
    try { channel = subject.QueryInterface(Ci.nsIHttpChannel); } catch { return; }
    const uri = channel.URI;
    if (uri.host === "accounts.google.com" && channel.requestMethod === "GET" &&
        channel.loadInfo?.externalContentPolicyType === Ci.nsIContentPolicy.TYPE_DOCUMENT) {
      const target = lazy.accountChooserURL(uri.spec);
      if (target) channel.redirectTo(Services.io.newURI(target));
      return;
    }
    if (uri.host !== "127.0.0.1" || uri.port !== SEARCH_PORT) return;
    const info = channel.loadInfo;
    // A results request, including Try again, can beat the next timer tick.
    // Only the built-in start page can request an early health check.
    if (uri.filePath === "/search" && info?.loadingPrincipal?.addonId === "still-prototype@tim.local") {
      checkSearch?.(true);
    }
    if (info?.externalContentPolicyType !== Ci.nsIContentPolicy.TYPE_DOCUMENT) return;
    if (/[?&]format=json\b/.test(uri.spec)) return;
    if (searchEngine().id === "searxng") return; // plain SearXNG was chosen
    const target = stillSearchUrl(uri);
    const browser = info.browsingContext?.top?.embedderElement;
    if (!target || !browser?.fixupAndLoadURIString) return;
    channel.cancel(Cr.NS_BINDING_ABORTED);
    lazy.setTimeout(() => {
      browser.fixupAndLoadURIString(target, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
    }, 0);
  }, "http-on-modify-request");
}

// Site icons for Still Search results. Firefox's own icon store first (sites
// you visited or imported), then Still Search's icon proxy, which fetches the
// icon itself so the page never talks to an icon service. When the proxy has
// no real icon it answers with SearXNG's generic one; that is treated as "no
// icon" and the page keeps its site letter.
const iconCache = new Map(); // host -> data URI or ""
let genericIcon = null;

async function searchSecret() {
  try {
    const settings = PathUtils.join(PathUtils.profileDir, "still-search", "settings.yml");
    return (await IOUtils.readUTF8(settings)).match(/secret_key:\s*"([a-f0-9]{64})"/)?.[1] || "";
  } catch {
    return "";
  }
}

async function hmacHex(win, secret, text) {
  const key = await win.crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await win.crypto.subtle.sign("HMAC", key, new TextEncoder().encode(text));
  return Array.from(new Uint8Array(signature), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function proxiedIcon(win, secret, host) {
  const url = `http://127.0.0.1:${SEARCH_PORT}/favicon_proxy?authority=${encodeURIComponent(host)}&h=${await hmacHex(win, secret, host)}`;
  const response = await win.fetch(url, { signal: win.AbortSignal.timeout(4000) });
  if (!response.ok) return "";
  const type = response.headers.get("content-type") || "image/png";
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (!bytes.length || bytes.length > 200000) return "";
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${type.split(";")[0]};base64,${win.btoa(binary)}`;
}

async function placesIcon(url, fallback = true) {
  const parsed = URL.parse(url);
  if (!parsed || !["http:", "https:"].includes(parsed.protocol)) return "";
  const root = parsed.origin + "/";
  for (const candidate of new Set([parsed.href, root])) {
    try {
      const favicon = await lazy.PlacesUtils.favicons.getFaviconForPage(Services.io.newURI(candidate), 32);
      const data = favicon?.dataURI?.spec;
      if (data?.startsWith("data:")) return data;
    } catch {}
  }
  if (!fallback) return "";
  // Many suggestions can belong to one site. Share the fallback lookup
  // while a list renders, without caching misses after the next visit.
  if (!originLookups.has(parsed.origin)) {
    originLookups.set(parsed.origin, originIcon(parsed).finally(() => originLookups.delete(parsed.origin)));
  }
  return originLookups.get(parsed.origin);
}

const originLookups = new Map();
async function originIcon(parsed) {
  // A suggested homepage may never have been visited. Reuse an icon
  // attached to another page on this exact origin, without contacting it.
  const db = await lazy.PlacesUtils.promiseDBConnection();
  const rows = await db.executeCached(
    "SELECT url FROM moz_places WHERE origin_id = (SELECT id FROM moz_origins WHERE prefix = :prefix AND host = :host) " +
    "AND visit_count > 0 ORDER BY frecency DESC LIMIT 3",
    { prefix: parsed.protocol + "//", host: parsed.host });
  for (const row of rows) {
    const other = row.getResultByName("url");
    if (other === parsed.href || other === parsed.origin + "/") continue;
    const icon = await placesIcon(other, false);
    if (icon) return icon;
  }
  return "";
}

async function faviconsFor(win, urls, local) {
  const result = {};
  if (local) {
    await Promise.all(urls.map(async url => {
      const icon = await placesIcon(url).catch(() => "");
      if (icon) result[url] = icon;
    }));
    return result;
  }
  const secret = await searchSecret();
  if (secret && genericIcon === null) {
    genericIcon = await proxiedIcon(win, secret, "still.invalid").catch(() => "");
  }
  await Promise.all(urls.map(async (url) => {
    let host;
    try { host = new URL(url).host; } catch { return; }
    if (!iconCache.has(host)) {
      iconCache.set(host, (async () => {
        const stored = await placesIcon(url, false);
        if (stored) return stored;
        if (!secret) return "";
        const fetched = await proxiedIcon(win, secret, host).catch(() => "");
        return fetched && fetched !== genericIcon ? fetched : "";
      })());
    }
    const icon = await iconCache.get(host);
    if (icon) result[url] = icon;
  }));
  return result;
}

// Identifies a service started with these exact settings. Not a secret (it
// only runs on this machine); it lets Still tell its current service apart
// from an older copy without sending a search anywhere.
let healthToken = "";
async function settingsToken(win) {
  if (healthToken) return healthToken;
  const bytes = new TextEncoder().encode(`still-search|${SEARCH_SETTINGS("")}`);
  const digest = await win.crypto.subtle.digest("SHA-256", bytes);
  healthToken = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  return healthToken;
}

// "current": Still Search with today's settings answers; "stale": something
// else answers on the port (an older copy); "none": nothing there.
async function searchState(win) {
  const token = await settingsToken(win);
  try {
    const response = await win.fetch(`http://127.0.0.1:${SEARCH_PORT}/__still_searxng_health?token=${token}`,
      { signal: win.AbortSignal.timeout(1500), cache: "no-store" });
    return response.ok && (await response.text()) === "still-searxng-ok" ? "current" : "stale";
  } catch {
    return "none";
  }
}

// Windows job that closes with Firefox: processes in it end when Still ends,
// even if Firefox crashes or is force-closed, so nothing is left behind.
let job = null;
function bindToBrowser(pid) {
  if (Services.appinfo.OS !== "WINNT" || !pid) return;
  try {
    const { ctypes } = ChromeUtils.importESModule("resource://gre/modules/ctypes.sys.mjs");
    const kernel32 = ctypes.open("kernel32.dll");
    const HANDLE = ctypes.voidptr_t;
    const BOOL = ctypes.int32_t;
    if (!job) {
      const CreateJobObjectW = kernel32.declare("CreateJobObjectW", ctypes.winapi_abi, HANDLE, ctypes.voidptr_t, ctypes.char16_t.ptr);
      const SetInformationJobObject = kernel32.declare("SetInformationJobObject", ctypes.winapi_abi, BOOL, HANDLE, ctypes.int32_t, ctypes.voidptr_t, ctypes.uint32_t);
      // JOBOBJECT_EXTENDED_LIMIT_INFORMATION is 144 bytes on x64; LimitFlags sits at offset 16.
      const info = ctypes.uint8_t.array(144)();
      const flags = ctypes.cast(info.addressOfElement(16), ctypes.uint32_t.ptr);
      flags.contents = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
      const handle = CreateJobObjectW(null, null);
      if (handle.isNull() || !SetInformationJobObject(handle, 9, info.address(), 144)) return;
      job = handle;
    }
    const OpenProcess = kernel32.declare("OpenProcess", ctypes.winapi_abi, HANDLE, ctypes.uint32_t, BOOL, ctypes.uint32_t);
    const AssignProcessToJobObject = kernel32.declare("AssignProcessToJobObject", ctypes.winapi_abi, BOOL, HANDLE, HANDLE);
    const CloseHandle = kernel32.declare("CloseHandle", ctypes.winapi_abi, BOOL, HANDLE);
    const process = OpenProcess(0x0101, 0, pid); // PROCESS_SET_QUOTA | PROCESS_TERMINATE
    if (process.isNull()) return;
    AssignProcessToJobObject(job, process);
    CloseHandle(process);
  } catch (error) {
    console.error("Still could not tie a helper to the browser", error);
  }
}

// Ends copies of Still's own search service (matched by exact file path)
// that an earlier run left behind.
function stopStaleSearch(exePath) {
  try {
    const { ctypes } = ChromeUtils.importESModule("resource://gre/modules/ctypes.sys.mjs");
    const kernel32 = ctypes.open("kernel32.dll");
    const HANDLE = ctypes.voidptr_t;
    const BOOL = ctypes.int32_t;
    const PROCESSENTRY32W = new ctypes.StructType("PROCESSENTRY32W", [
      { dwSize: ctypes.uint32_t }, { cntUsage: ctypes.uint32_t }, { th32ProcessID: ctypes.uint32_t },
      { th32DefaultHeapID: ctypes.uintptr_t }, { th32ModuleID: ctypes.uint32_t }, { cntThreads: ctypes.uint32_t },
      { th32ParentProcessID: ctypes.uint32_t }, { pcPriClassBase: ctypes.int32_t }, { dwFlags: ctypes.uint32_t },
      { szExeFile: ctypes.char16_t.array(260) }]);
    const snapshot = kernel32.declare("CreateToolhelp32Snapshot", ctypes.winapi_abi, HANDLE, ctypes.uint32_t, ctypes.uint32_t);
    const first = kernel32.declare("Process32FirstW", ctypes.winapi_abi, BOOL, HANDLE, PROCESSENTRY32W.ptr);
    const next = kernel32.declare("Process32NextW", ctypes.winapi_abi, BOOL, HANDLE, PROCESSENTRY32W.ptr);
    const OpenProcess = kernel32.declare("OpenProcess", ctypes.winapi_abi, HANDLE, ctypes.uint32_t, BOOL, ctypes.uint32_t);
    const QueryName = kernel32.declare("QueryFullProcessImageNameW", ctypes.winapi_abi, BOOL, HANDLE, ctypes.uint32_t, ctypes.char16_t.ptr, ctypes.uint32_t.ptr);
    const Terminate = kernel32.declare("TerminateProcess", ctypes.winapi_abi, BOOL, HANDLE, ctypes.uint32_t);
    const CloseHandle = kernel32.declare("CloseHandle", ctypes.winapi_abi, BOOL, HANDLE);
    const list = snapshot(0x2, 0);
    const entry = new PROCESSENTRY32W();
    entry.dwSize = PROCESSENTRY32W.size;
    const target = exePath.toLowerCase();
    for (let ok = first(list, entry.address()); ok; ok = next(list, entry.address())) {
      if (entry.szExeFile.readString().toLowerCase() !== "searxng-sidecar.exe") continue;
      const process = OpenProcess(0x1001, 0, entry.th32ProcessID); // QUERY_LIMITED_INFORMATION | TERMINATE
      if (process.isNull()) continue;
      const buffer = ctypes.char16_t.array(1024)();
      const size = ctypes.uint32_t(1024);
      if (QueryName(process, 0, buffer, size.address()) && buffer.readString().toLowerCase() === target) Terminate(process, 0);
      CloseHandle(process);
    }
    CloseHandle(list);
  } catch (error) {
    console.error("Still could not stop an old search service", error);
  }
}

// Once the service answers, load its settings and preferences pages. That
// initializes SearXNG (~0.1 s) without contacting any search engine, so the
// first real search takes ~0.3 s instead of ~1.5 s.
async function warmSearch(win, base) {
  for (let attempt = 0; attempt < 80; attempt++) {
    try {
      const config = await win.fetch(`${base}config`, { signal: win.AbortSignal.timeout(3000) });
      if (config.ok) {
        await config.text();
        await (await win.fetch(`${base}preferences`, { signal: win.AbortSignal.timeout(3000) })).text();
        return;
      }
    } catch {}
    await new Promise((resolve) => win.setTimeout(resolve, 120));
  }
}

// A healthy service reused from another window or process has no local
// process handle. Keep checking it even after a long browser session.
function superviseSearch(win) {
  if (checkSearch) return;
  let checking = false;
  let nextProbe = 0;
  let failures = 0;
  checkSearch = async (requested = false) => {
    const current = lazy.BrowserWindowTracker.getTopWindow() || (win.closed ? null : win);
    if (!current || search || checking || Date.now() < nextProbe) return;
    if (failures >= 3 && !requested) return;
    checking = true;
    try {
      const state = await runSearch(current, (uptime) => {
        failures = uptime < 10000 ? failures + 1 : 0;
        nextProbe = failures ? Date.now() + 5000 : 0;
      });
      if (state === "current") failures = 0;
      else if (!state) failures++;
    } catch (error) {
      failures++;
      console.error("Still Search check failed", error);
    } finally {
      // Coalesce the start page's 300ms retries, including a failed launch.
      nextProbe = Date.now() + (failures ? 5000 : 1000);
      checking = false;
    }
  };
  checkSearch();
  lazy.setInterval(() => checkSearch(), 15000);
}

async function runSearch(win, recordExit) {
  const exe = stillFile("searxng", Services.appinfo.OS === "WINNT" ? "searxng-sidecar.exe" : "searxng-sidecar");
  if (!exe.exists()) return;
  if (search) return;
  const existing = await searchState(win);
  if (existing === "current") return existing;
  if (existing === "stale" && Services.appinfo.OS === "WINNT") {
    stopStaleSearch(exe.path);
    await new Promise((resolve) => win.setTimeout(resolve, 400));
  }
  try {
    const dir = PathUtils.join(PathUtils.profileDir, "still-search");
    await IOUtils.makeDirectory(dir, { permissions: 0o700 });
    const settings = PathUtils.join(dir, "settings.yml");
    let secret = "";
    try { secret = (await IOUtils.readUTF8(settings)).match(/secret_key:\s*"([a-f0-9]{64})"/)?.[1] || ""; } catch {}
    if (!secret) {
      secret = Array.from(win.crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join("");
    }
    await IOUtils.writeUTF8(settings, SEARCH_SETTINGS(secret), { tmpPath: `${settings}.tmp` });
    const base = `http://127.0.0.1:${SEARCH_PORT}/`;
    search = await lazy.Subprocess.call({
      command: exe.path,
      arguments: [],
      workdir: exe.parent.path,
      environmentAppend: true,
      environment: {
        SEARXNG_SETTINGS_PATH: settings,
        SEARXNG_BIND_ADDRESS: "127.0.0.1",
        SEARXNG_PORT: String(SEARCH_PORT),
        SEARXNG_BASE_URL: base,
        SEARXNG_LIMITER: "false",
        SEARXNG_IMAGE_PROXY: "true",
        STILL_SEARXNG_PORT: String(SEARCH_PORT),
        STILL_SEARXNG_HEALTH_TOKEN: await settingsToken(win)
      },
      stderr: "stdout"
    });
    const running = search;
    const started = Date.now();
    const exited = () => {
      if (search !== running) return;
      search = null;
      recordExit(Date.now() - started);
    };
    running.wait().then(exited, exited);
    bindToBrowser(search.pid);
    warmSearch(win, base);
    // Keep reading so the service never blocks on a full output pipe; the
    // loop ends when the service exits.
    (async () => {
      try { while (await running.stdout.readString()) { /* discard */ } } catch {}
    })();
    return "started";
  } catch (error) {
    console.error("Still Search did not start", error);
    search = null;
  }
}

// Still Search as Firefox's default engine (context menu "Search for...").
// Set by Still itself, so no extension asks you to approve the change.
// With another engine chosen in Settings, that engine (Firefox's own when it
// has it) becomes the default instead.
async function setSearchEngine() {
  try {
    const service = lazy.SearchService;
    await service.init();
    const chosen = searchEngine();
    let engine = null;
    if (chosen.url && chosen.id !== "searxng") {
      engine = (chosen.builtin && service.getEngineByName(chosen.builtin)) || service.getEngineByName(chosen.name)
        || await service.addUserEngine({ name: chosen.name, url: chosen.url.replace("{q}", "{searchTerms}") });
    } else {
      engine = service.getEngineByName("Still Search")
        || await service.addUserEngine({ name: "Still Search", url: `http://127.0.0.1:${SEARCH_PORT}/search?q={searchTerms}` });
    }
    if (service.defaultEngine?.name !== engine.name) {
      await service.setDefault(engine, service.CHANGE_REASON.USER);
    }
  } catch (error) {
    console.error("Still could not set Still Search as the default engine", error);
  }
}

// Taskbar identity. Windows draws a taskbar button from the program file
// (firefox.exe) unless the window names its own app ID, icon, and display
// name, so every Still window declares them. Shortcuts and the taskbar pin use
// the same app ID (firefox/tools/create-shortcut.js).
export const STILL_APP_ID = "HotSweeper.Still";
let win32 = null;
let iconHandles = null;

function windowsApi() {
  if (win32) return win32;
  const { ctypes } = ChromeUtils.importESModule("resource://gre/modules/ctypes.sys.mjs");
  const user32 = ctypes.open("user32.dll");
  const shell32 = ctypes.open("shell32.dll");
  const GUID = new ctypes.StructType("GUID", [
    { d1: ctypes.uint32_t }, { d2: ctypes.uint16_t }, { d3: ctypes.uint16_t }, { d4: ctypes.uint8_t.array(8) }]);
  const PROPERTYKEY = new ctypes.StructType("PROPERTYKEY", [{ fmtid: GUID }, { pid: ctypes.uint32_t }]);
  const PROPVARIANT = new ctypes.StructType("PROPVARIANT", [
    { vt: ctypes.uint16_t }, { r1: ctypes.uint16_t }, { r2: ctypes.uint16_t }, { r3: ctypes.uint16_t },
    { value: ctypes.voidptr_t }, { extra: ctypes.voidptr_t }]);
  const guid = (text) => {
    const hex = text.replace(/-/g, "");
    const bytes = [];
    for (let i = 16; i < 32; i += 2) bytes.push(parseInt(hex.slice(i, i + 2), 16));
    return new GUID(parseInt(hex.slice(0, 8), 16), parseInt(hex.slice(8, 12), 16), parseInt(hex.slice(12, 16), 16), bytes);
  };
  win32 = {
    ctypes, GUID, PROPERTYKEY, PROPVARIANT, guid,
    LoadImageW: user32.declare("LoadImageW", ctypes.winapi_abi, ctypes.voidptr_t,
      ctypes.voidptr_t, ctypes.char16_t.ptr, ctypes.uint32_t, ctypes.int32_t, ctypes.int32_t, ctypes.uint32_t),
    DwmSetWindowAttribute: ctypes.open("dwmapi.dll").declare("DwmSetWindowAttribute", ctypes.winapi_abi, ctypes.int32_t,
      ctypes.voidptr_t, ctypes.uint32_t, ctypes.voidptr_t, ctypes.uint32_t),
    SendMessageW: user32.declare("SendMessageW", ctypes.winapi_abi, ctypes.intptr_t,
      ctypes.voidptr_t, ctypes.uint32_t, ctypes.uintptr_t, ctypes.intptr_t),
    SHGetPropertyStoreForWindow: shell32.declare("SHGetPropertyStoreForWindow", ctypes.winapi_abi, ctypes.int32_t,
      ctypes.voidptr_t, GUID.ptr, ctypes.voidptr_t.ptr),
    SetValue: ctypes.FunctionType(ctypes.winapi_abi, ctypes.int32_t, [ctypes.voidptr_t, PROPERTYKEY.ptr, PROPVARIANT.ptr]).ptr,
    Simple: ctypes.FunctionType(ctypes.winapi_abi, ctypes.uint32_t, [ctypes.voidptr_t]).ptr
  };
  return win32;
}

function setWindowProperties(hwnd, values) {
  const api = windowsApi();
  const { ctypes } = api;
  const store = ctypes.voidptr_t();
  const iid = api.guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99");
  const opened = api.SHGetPropertyStoreForWindow(hwnd, iid.address(), store.address());
  if (opened < 0 || store.isNull()) return [`open ${opened}`];
  const results = [];
  const vtable = ctypes.cast(store, ctypes.voidptr_t.ptr).contents;
  const slots = ctypes.cast(vtable, ctypes.voidptr_t.array(8).ptr).contents;
  const setValue = ctypes.cast(slots[6], api.SetValue);
  const fmtid = api.guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3");
  const keep = [];
  try {
    for (const [pid, text] of values) {
      const buffer = ctypes.char16_t.array()(text);
      keep.push(buffer);
      const key = new api.PROPERTYKEY(fmtid, pid);
      const value = new api.PROPVARIANT(31, 0, 0, 0, ctypes.cast(buffer.address(), ctypes.voidptr_t), null);
      results.push(setValue(store, key.address(), value.address()));
    }
    results.push(ctypes.cast(slots[7], api.Simple)(store));
  } finally {
    ctypes.cast(slots[2], api.Simple)(store);
  }
  return results;
}

// Cursor position relative to a window, in physical pixels, read straight
// from Windows. Used to reveal the slot bar at the top edge, where the resize
// border swallows normal mouse events.
let cursorApi = null;
function cursorInWindow(win) {
  if (Services.appinfo.OS !== "WINNT") return null;
  try {
    if (!cursorApi) {
      const { ctypes } = ChromeUtils.importESModule("resource://gre/modules/ctypes.sys.mjs");
      const user32 = ctypes.open("user32.dll");
      const POINT = new ctypes.StructType("POINT", [{ x: ctypes.int32_t }, { y: ctypes.int32_t }]);
      const RECT = new ctypes.StructType("RECT", [{ left: ctypes.int32_t }, { top: ctypes.int32_t }, { right: ctypes.int32_t }, { bottom: ctypes.int32_t }]);
      cursorApi = {
        ctypes, POINT, RECT,
        GetCursorPos: user32.declare("GetCursorPos", ctypes.winapi_abi, ctypes.int32_t, POINT.ptr),
        GetClientRect: user32.declare("GetClientRect", ctypes.winapi_abi, ctypes.int32_t, ctypes.voidptr_t, RECT.ptr),
        ClientToScreen: user32.declare("ClientToScreen", ctypes.winapi_abi, ctypes.int32_t, ctypes.voidptr_t, POINT.ptr),
        IsIconic: user32.declare("IsIconic", ctypes.winapi_abi, ctypes.int32_t, ctypes.voidptr_t)
      };
    }
    const api = cursorApi;
    win.__stillHwnd ||= api.ctypes.voidptr_t(api.ctypes.UInt64(win.docShell.treeOwner.QueryInterface(Ci.nsIBaseWindow).nativeHandle));
    const hwnd = win.__stillHwnd;
    if (api.IsIconic(hwnd)) return null;
    const point = new api.POINT();
    const origin = new api.POINT(0, 0);
    const rect = new api.RECT();
    if (!api.GetCursorPos(point.address()) || !api.GetClientRect(hwnd, rect.address()) || !api.ClientToScreen(hwnd, origin.address())) return null;
    return { x: point.x - origin.x, y: point.y - origin.y, width: rect.right - rect.left, height: rect.bottom - rect.top };
  } catch {
    return null;
  }
}

// Hands a window move to Windows, exactly like pressing a title bar, so the
// drag, Aero Snap, and shake behave natively.
let moveApi = null;
function startWindowMove(win) {
  if (Services.appinfo.OS !== "WINNT") return false;
  try {
    if (!moveApi) {
      const { ctypes } = ChromeUtils.importESModule("resource://gre/modules/ctypes.sys.mjs");
      const user32 = ctypes.open("user32.dll");
      moveApi = {
        ctypes,
        ReleaseCapture: user32.declare("ReleaseCapture", ctypes.winapi_abi, ctypes.int32_t),
        PostMessageW: user32.declare("PostMessageW", ctypes.winapi_abi, ctypes.int32_t,
          ctypes.voidptr_t, ctypes.uint32_t, ctypes.uintptr_t, ctypes.intptr_t)
      };
    }
    const handle = win.docShell.treeOwner.QueryInterface(Ci.nsIBaseWindow).nativeHandle;
    const hwnd = moveApi.ctypes.voidptr_t(moveApi.ctypes.UInt64(handle));
    moveApi.ReleaseCapture();
    // WM_NCLBUTTONDOWN on the caption (HTCAPTION = 2).
    return Boolean(moveApi.PostMessageW(hwnd, 0x00A1, 2, 0));
  } catch (error) {
    console.error("Still could not start moving the window", error);
    return false;
  }
}

function applyWindowIcon(win) {
  if (Services.appinfo.OS !== "WINNT") return;
  try {
    const file = stillFile("still.ico");
    if (!file.exists()) return;
    const api = windowsApi();
    const { ctypes } = api;
    const handle = win.docShell.treeOwner.QueryInterface(Ci.nsIBaseWindow).nativeHandle;
    const hwnd = ctypes.voidptr_t(ctypes.UInt64(handle));
    const exe = Services.dirsvc.get("XREExeF", Ci.nsIFile).path;
    const profile = Services.dirsvc.get("ProfD", Ci.nsIFile).path;
    const results = setWindowProperties(hwnd, [
      [5, STILL_APP_ID],
      [2, `"${exe}" -profile "${profile}"`],
      [3, `${file.path},0`],
      [4, "Still"]
    ]);
    if (!iconHandles) {
      iconHandles = {
        big: api.LoadImageW(null, file.path, 1, 256, 256, 0x10),
        small: api.LoadImageW(null, file.path, 1, 32, 32, 0x10)
      };
    }
    for (const [size, icon] of [[1, iconHandles.big], [0, iconHandles.small]]) {

      if (!icon.isNull()) api.SendMessageW(hwnd, 0x80, size, ctypes.cast(icon, ctypes.intptr_t).value);
    }
    // A black window border, so no light frame shows around dark pages.
    const black = ctypes.uint32_t(0);
    api.DwmSetWindowAttribute(hwnd, 34, black.address(), 4);
    return results;
  } catch (error) {
    console.error("Still could not set its taskbar identity", error);
    return [String(error)];
  }
}

// The app icon follows the theme, like the phone's: the dark tile for dark,
// a light tile for light, pure black for OLED ("system" resolves to dark or
// light first). On Linux the launcher, taskbar and window switcher all draw
// the icon of still.desktop (matched by the Wayland app ID), so Still copies
// its three icons next to its data and points the entry at the one in use.
// Each look keeps its own file name, so no icon cache can show a stale one.
let appIconLook = "";
let appIconWork = Promise.resolve();
function applyAppIcon(look) {
  // Test copies of Still (firefox/tools/session.js) leave the real icon alone.
  if (!Services.prefs.getBoolPref("still.appIcon.follow", true)) return appIconWork;
  if (Services.appinfo.OS !== "Linux" || !["dark", "light", "oled"].includes(look) || look === appIconLook) return appIconWork;
  appIconLook = look;
  appIconWork = appIconWork.then(() => writeAppIcon(look)).catch((error) => console.error("Still could not change its app icon", error));
  return appIconWork;
}

async function writeAppIcon(look) {
  const env = Services.env;
  const home = Services.dirsvc.get("Home", Ci.nsIFile).path;
  const data = env.get("XDG_DATA_HOME") || PathUtils.join(home, ".local", "share");
  const entry = PathUtils.join(data, "applications", "still.desktop");
  // Inside the sandbox the entry is out of sight: the icons are copied here,
  // and the launcher's host broker points the entry at the right one.
  const sandboxed = lazy.StillHost.sandboxed;
  if (!sandboxed && !await IOUtils.exists(entry)) return;
  const icons = PathUtils.join(data, "still", "icons");
  await IOUtils.makeDirectory(icons);
  for (const name of ["dark", "light", "oled"]) {
    const source = stillFile(`still-icon-${name}.svg`);
    if (!source.exists()) return;
    const target = PathUtils.join(icons, `still-icon-${name}.svg`);
    const fresh = await IOUtils.read(source.path);
    let old = null;
    try { old = await IOUtils.read(target); } catch {}
    if (!old || old.length !== fresh.length || old.some((byte, i) => byte !== fresh[i])) await IOUtils.write(target, fresh);
  }
  if (sandboxed) { await lazy.StillHost.setAppIcon(look); return; }
  const text = await IOUtils.readUTF8(entry);
  const line = `Icon=${PathUtils.join(icons, `still-icon-${look}.svg`)}`;
  const next = /^Icon=.*$/m.test(text) ? text.replace(/^Icon=.*$/m, line) : text.replace(/^\[Desktop Entry\]$/m, `$&\n${line}`);
  if (next === text) return;
  await IOUtils.writeUTF8(entry, next, { tmpPath: `${entry}.tmp` });
  // Plasma notices the change on its own after a while; rebuilding its
  // application cache makes the taskbar redraw at once.
  for (const tool of ["kbuildsycoca6", "kbuildsycoca5"]) {
    let command;
    try { command = await lazy.Subprocess.pathSearch(tool); } catch { continue; }
    const run = await lazy.Subprocess.call({ command, arguments: [], stderr: "stdout" });
    (async () => { try { while (await run.stdout.readString()) { /* discard */ } } catch {} })();
    await run.wait();
    break;
  }
}

// This profile's compiled scripts are those of this build now: until the note
// says so, every start drops them (staleScripts in install-runtime.js).
let layerNoted = false;
async function noteLayer() {
  if (layerNoted) return;
  layerNoted = true;
  const layer = await IOUtils.readUTF8(PathUtils.join(Services.dirsvc.get("GreD", Ci.nsIFile).path, ".still-layer-version"));
  await IOUtils.writeUTF8(PathUtils.join(PathUtils.profileDir, "still-layer"), layer);
}

export const StillShared = {
  extensionReady,
  applyAppIcon,
  gridApiServer,
  refreshSearchConfig: () => writeLocalConfig(stillFile("extension")),
  get searchEngines() { return allSearchEngines(); },
  power: () => ({ ...powerState, saving: powerSaving() }),
  searchEngine,
  searchUrlFor,
  setSearchEngine,
  placesIcon,
  faviconsFor: (urls, local) => faviconsFor(lazy.BrowserWindowTracker.getTopWindow(), urls, local),
  startWindowMove,
  cursorInWindow,
  applyWindowIcon,
  // The startup animation plays once per app start, in the first window.
  claimSplash() {
    if (splashShown) return false;
    splashShown = true;
    return true;
  },
  // Each window's saved-login list (still-logins.js), for StillLoginParent.
  setLoginList(win, handlers) {
    const doc = win.document;
    loginLists.set(doc, handlers);
    win.addEventListener("unload", () => loginLists.delete(doc), { once: true });
  },
  // The passkey sheet (still-passkeys.js) of each window.
  setPasskeySheet(win, handlers) {
    const doc = win.document;
    passkeySheets.set(doc, handlers);
    win.addEventListener("unload", () => passkeySheets.delete(doc), { once: true });
  },
  passkeySheetFor(browser) {
    const doc = browser?.ownerDocument;
    return doc ? passkeySheets.get(doc) || null : null;
  },
  loginListFor(browser) {
    const doc = browser?.ownerDocument;
    return doc ? loginLists.get(doc) || null : null;
  },
  pageMessage(browser, name, data) {
    const doc = browser?.ownerDocument;
    (doc ? windowHandlers.get(doc) : null)?.onPageMessage(browser, name, data);
  },
  attachWindow(win, handlers) {
    if (handlers) {
      const doc = win.document;
      windowHandlers.set(doc, handlers);
      win.addEventListener("unload", () => windowHandlers.delete(doc), { once: true });
    }
    superviseSearch(win);
    installNavigationRedirects();
    setSearchEngine();
    watchPower().catch(console.error);
    applyWindowIcon(win);
    // Firefox may reset the icon once the window is shown.
    win.addEventListener("load", () => applyWindowIcon(win), { once: true });
    win.setTimeout(() => applyWindowIcon(win), 1500);
    startExtension();
    noteLayer().catch(console.error);
  }
};

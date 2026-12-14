// Brings things over from other browsers into Still on Firefox:
// - Chromium-based browsers (Chrome, Brave, Opera, Vivaldi, Edge...) through
//   Firefox's own importers (MigrationUtils): bookmarks, history, passwords
//   where the system lets them be read, form entries.
// - Firefox and its relatives (LibreWolf, Waterfox, Zen, Floorp): sign-ins,
//   history and bookmarks, read from their profile here.
// - Opera GX on Windows: sign-ins (encrypted with the Windows account key;
//   Opera must be closed, because it locks its cookie file while running)
//   and history with site icons.
// - The Electron build of Still: sign-ins (stored unencrypted).
// Cookies that already exist in Firefox are never overwritten. Nothing is
// written to disk in plain text: a source database is copied to a temp
// file, read, and deleted.
const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  PlacesUtils: "resource://gre/modules/PlacesUtils.sys.mjs",
  Sqlite: "resource://gre/modules/Sqlite.sys.mjs"
});

const CHROME_EPOCH_MS = 11644473600000;

function appData(...parts) {
  return PathUtils.join(Services.dirsvc.get("AppData", Ci.nsIFile).path, ...parts);
}

export const SOURCES = {
  electron: { label: "Still (Electron)", cookies: () => appData("Focus Slots", "Partitions", "focus", "Network", "Cookies") },
  opera: {
    label: "Opera GX",
    cookies: () => appData("Opera Software", "Opera GX Stable", "Default", "Network", "Cookies"),
    localState: () => appData("Opera Software", "Opera GX Stable", "Local State")
  }
};

// Windows DPAPI: unwraps Opera's cookie key with the signed-in user's key.
function unprotect(bytes) {
  const { ctypes } = ChromeUtils.importESModule("resource://gre/modules/ctypes.sys.mjs");
  const crypt32 = ctypes.open("crypt32.dll");
  const kernel32 = ctypes.open("kernel32.dll");
  const BLOB = new ctypes.StructType("DATA_BLOB", [{ cbData: ctypes.uint32_t }, { pbData: ctypes.uint8_t.ptr }]);
  const CryptUnprotectData = crypt32.declare("CryptUnprotectData", ctypes.winapi_abi, ctypes.int32_t,
    BLOB.ptr, ctypes.voidptr_t, BLOB.ptr, ctypes.voidptr_t, ctypes.voidptr_t, ctypes.uint32_t, BLOB.ptr);
  const LocalFree = kernel32.declare("LocalFree", ctypes.winapi_abi, ctypes.voidptr_t, ctypes.voidptr_t);
  const input = ctypes.uint8_t.array(bytes.length)(Array.from(bytes));
  const inBlob = new BLOB(bytes.length, input);
  const outBlob = new BLOB(0, null);
  if (!CryptUnprotectData(inBlob.address(), null, null, null, null, 0, outBlob.address())) {
    throw new Error("Windows could not unlock the Opera GX key for this account.");
  }
  const view = ctypes.cast(outBlob.pbData, ctypes.uint8_t.array(outBlob.cbData).ptr).contents;
  const result = Uint8Array.from(view);
  LocalFree(ctypes.cast(outBlob.pbData, ctypes.voidptr_t));
  return result;
}

async function operaKey(win) {
  const state = JSON.parse(await IOUtils.readUTF8(SOURCES.opera.localState()));
  const wrapped = Uint8Array.from(win.atob(state.os_crypt.encrypted_key), (c) => c.charCodeAt(0));
  const raw = unprotect(wrapped.subarray(5)); // strip "DPAPI"
  return win.crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]);
}

async function decryptValue(win, key, blob, host, schema) {
  const bytes = Uint8Array.from(blob);
  const prefix = String.fromCharCode(...bytes.subarray(0, 3));
  if (prefix !== "v10" && prefix !== "v11") return null; // v20 is bound to Opera itself
  const plain = new Uint8Array(await win.crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.subarray(3, 15) }, key, bytes.subarray(15)));
  let body = plain;
  if (schema >= 24 && plain.length >= 32) {
    const hash = new Uint8Array(await win.crypto.subtle.digest("SHA-256", new TextEncoder().encode(host)));
    if (hash.every((value, index) => value === plain[index])) body = plain.subarray(32);
  }
  return new TextDecoder().decode(body);
}

function sameSite(value) {
  if (value === 0) return Ci.nsICookie.SAMESITE_NONE;
  if (value === 1) return Ci.nsICookie.SAMESITE_LAX;
  if (value === 2) return Ci.nsICookie.SAMESITE_STRICT;
  return Ci.nsICookie.SAMESITE_UNSET ?? Ci.nsICookie.SAMESITE_NONE;
}

// One cookie into Firefox's store, unless it has expired or Firefox already
// has it. `expiry` is in milliseconds since 1970 (0 for session cookies).
function addCookie(report, { host, path, name, value, secure, httpOnly, persistent, expiry, sameSite: same, scheme }) {
  if (persistent && expiry && expiry < Date.now()) { report.skipped++; return; }
  if (Services.cookies.cookieExists(host, path, name, {})) { report.skipped++; return; }
  const result = Services.cookies.add(host, path, name, value, secure, httpOnly,
    !persistent, persistent ? Services.cookies.maybeCapExpiry(expiry) : Number.MAX_SAFE_INTEGER, {},
    same, scheme, false);
  if (result && result.result !== undefined && result.result !== Ci.nsICookieValidation.eOK) report.failed++;
  else report.imported++;
}

// Returns { imported, skipped, failed } or throws with a readable message.
export async function importCookies(win, sourceName) {
  const source = SOURCES[sourceName];
  const file = source.cookies();
  if (!(await IOUtils.exists(file))) throw new Error(`${source.label} has no saved sign-ins on this computer.`);
  const copy = PathUtils.join(PathUtils.tempDir, `still-import-${Date.now()}.sqlite`);
  try {
    await IOUtils.copy(file, copy);
  } catch {
    throw new Error(`Close ${source.label} first: it locks its sign-ins while it runs.`);
  }
  const report = { imported: 0, skipped: 0, failed: 0 };
  let db;
  try {
    db = await lazy.Sqlite.openConnection({ path: copy, readOnly: true });
    const schema = Number((await db.execute("SELECT value FROM meta WHERE key = 'version'"))[0]?.getResultByName("value") || 0);
    const key = sourceName === "opera" ? await operaKey(win) : null;
    const rows = await db.execute(`SELECT host_key, name, value, encrypted_value, path, expires_utc, is_persistent,
      is_secure, is_httponly, samesite, source_scheme, top_frame_site_key FROM cookies`);
    for (const row of rows) {
      const host = row.getResultByName("host_key");
      const name = row.getResultByName("name");
      const path = row.getResultByName("path") || "/";
      try {
        if (row.getResultByName("top_frame_site_key")) { report.skipped++; continue; } // partitioned
        let value = row.getResultByName("value");
        if (!value) {
          const blob = row.getResultByName("encrypted_value");
          value = key && blob?.length ? await decryptValue(win, key, blob, host, schema) : null;
        }
        if (value === null || value === undefined) { report.failed++; continue; }
        const persistent = Boolean(row.getResultByName("is_persistent"));
        const expiresUtc = Number(row.getResultByName("expires_utc") || 0);
        const secure = Boolean(row.getResultByName("is_secure"));
        addCookie(report, {
          host, path, name, value, secure, persistent,
          httpOnly: Boolean(row.getResultByName("is_httponly")),
          expiry: persistent && expiresUtc ? Math.floor(expiresUtc / 1000) - CHROME_EPOCH_MS : 0,
          sameSite: sameSite(row.getResultByName("samesite")),
          scheme: row.getResultByName("source_scheme") === 2 || secure ? Ci.nsICookie.SCHEME_HTTPS : Ci.nsICookie.SCHEME_HTTP
        });
      } catch {
        report.failed++;
      }
    }
  } finally {
    await db?.close();
    await IOUtils.remove(copy, { ignoreAbsent: true });
  }
  return report;
}

// ------------------------------------------------------------- history
// Browsing history (with visit times, so Firefox ranks sites the way you use
// them) and site icons from Chromium-based browsers: the Electron build of
// Still and Opera GX. Pages already in Firefox only gain the older visits.

// The Electron build kept no history database of its own (its pages ran in
// web views), so Opera GX, where that history came from, is the source.
const HISTORY_SOURCES = {
  opera: { label: "Opera GX", dir: () => appData("Opera Software", "Opera GX Stable", "Default") }
};

const CHROME_TRANSITION_TYPED = 1;

// Copies left by an import that was cut short (the browser quit mid-way).
async function sweepCopies() {
  try {
    for (const path of await IOUtils.getChildren(PathUtils.tempDir)) {
      const stamp = Number(PathUtils.filename(path).match(/^still-import-(\d+)/)?.[1]);
      if (stamp && Date.now() - stamp > 600000) await IOUtils.remove(path, { ignoreAbsent: true }).catch(() => {});
    }
  } catch {}
}

async function copyDatabase(file, label) {
  if (!(await IOUtils.exists(file))) return null;
  await sweepCopies();
  const copy = PathUtils.join(PathUtils.tempDir, `still-import-${Date.now()}-${Math.random().toString(36).slice(2)}.sqlite`);
  try {
    await IOUtils.copy(file, copy);
    return copy;
  } catch {
    throw new Error(`Close ${label} first: it locks its history while it runs.`);
  }
}

function chromeTimeToDate(value) {
  const ms = Math.floor(Number(value || 0) / 1000) - CHROME_EPOCH_MS;
  return ms > 0 && ms <= Date.now() ? new Date(ms) : null;
}

function base64(win, bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return win.btoa(binary);
}

// Returns { pages, visits, icons }.
export async function importHistory(win, sourceName, { maxPages = 25000 } = {}) {
  const source = HISTORY_SOURCES[sourceName];
  const historyCopy = await copyDatabase(PathUtils.join(source.dir(), "History"), source.label);
  if (!historyCopy) throw new Error(`${source.label} has no browsing history on this computer.`);
  const report = { pages: 0, visits: 0, icons: 0 };
  const pages = new Map();
  let db;
  try {
    db = await lazy.Sqlite.openConnection({ path: historyCopy, readOnly: true });
    // Every page, with how often it was visited and typed.
    const urls = await db.execute(`SELECT url, title, visit_count, typed_count, last_visit_time FROM urls
      WHERE hidden = 0 AND substr(url, 1, 4) = 'http' AND length(url) < 2000 AND visit_count > 0
      ORDER BY last_visit_time DESC LIMIT :limit`, { limit: maxPages });
    for (const row of urls) {
      pages.set(row.getResultByName("url"), {
        url: row.getResultByName("url"),
        title: row.getResultByName("title") || undefined,
        count: Math.min(12, Number(row.getResultByName("visit_count")) || 1),
        typed: Number(row.getResultByName("typed_count")) || 0,
        last: chromeTimeToDate(row.getResultByName("last_visit_time")),
        visits: []
      });
    }
    // The visit times Opera still keeps (it prunes old ones).
    const visits = await db.execute(`SELECT u.url AS url, v.visit_time AS time, v.transition AS transition
      FROM visits v JOIN urls u ON u.id = v.url
      WHERE u.hidden = 0 AND substr(u.url, 1, 4) = 'http'
      ORDER BY v.visit_time DESC LIMIT 200000`);
    for (const row of visits) {
      const page = pages.get(row.getResultByName("url"));
      if (!page || page.visits.length >= page.count) continue;
      const date = chromeTimeToDate(row.getResultByName("time"));
      if (!date) continue;
      const typed = (Number(row.getResultByName("transition")) & 0xff) === CHROME_TRANSITION_TYPED;
      page.visits.push({ date, transition: typed ? lazy.PlacesUtils.history.TRANSITIONS.TYPED : lazy.PlacesUtils.history.TRANSITIONS.LINK });
    }
    // Firefox ranks by visits, so a page Opera counted 40 times but whose
    // old visit records were pruned gets visits spaced a day apart before its
    // last visit (up to 12), and typed visits where Opera counted typing.
    for (const page of pages.values()) {
      let previous = page.visits.at(-1)?.date || page.last;
      if (!previous) continue;
      let typedLeft = Math.max(0, Math.min(page.typed, page.count) - page.visits.filter((v) => v.transition === lazy.PlacesUtils.history.TRANSITIONS.TYPED).length);
      while (page.visits.length < page.count) {
        const date = page.visits.length ? new Date(previous.getTime() - 86400000) : previous;
        previous = date;
        const typed = typedLeft > 0;
        if (typed) typedLeft--;
        page.visits.push({ date, transition: typed ? lazy.PlacesUtils.history.TRANSITIONS.TYPED : lazy.PlacesUtils.history.TRANSITIONS.LINK });
      }
      for (const key of ["count", "typed", "last"]) delete page[key];
    }
  } finally {
    await db?.close();
    await IOUtils.remove(historyCopy, { ignoreAbsent: true });
  }

  const infos = [...pages.values()].filter((page) => page.visits.length);
  await insertPages(win, infos, report);

  // Site icons for the most recent pages and their sites' home pages.
  try {
    report.icons = await importIcons(win, source, infos.slice(0, 4000).map((page) => page.url));
  } catch (error) {
    console.error("Still could not bring over site icons", error);
  }
  return report;
}

// Pages with their visits into Firefox's history, in small batches so the
// browser stays responsive. Counts into report.pages and report.visits.
async function insertPages(win, infos, report) {
  // Firefox reports each stored visit; a page counts once.
  const stored = new Set();
  for (let start = 0; start < infos.length; start += 400) {
    if (start) await new Promise((resolve) => win.setTimeout(resolve, 30));
    const batch = infos.slice(start, start + 400);
    try {
      await lazy.PlacesUtils.history.insertMany(batch, (info) => { stored.add(String(info?.url?.href || info?.url || stored.size)); }, () => {});
    } catch {
      // A batch with no valid entries rejects; the others still count.
    }
  }
  report.pages = stored.size;
  report.visits = infos.reduce((sum, page) => sum + page.visits.length, 0);
}

async function importIcons(win, source, urls) {
  const iconsCopy = await copyDatabase(PathUtils.join(source.dir(), "Favicons"), source.label).catch(() => null);
  if (!iconsCopy) return 0;
  let count = 0;
  let db;
  try {
    db = await lazy.Sqlite.openConnection({ path: iconsCopy });
    await db.execute("CREATE TEMP TABLE still_wanted (url TEXT PRIMARY KEY)");
    const wanted = new Set(urls);
    for (const url of urls) {
      try { wanted.add(`${new URL(url).origin}/`); } catch {}
    }
    await db.executeTransaction(async () => {
      for (const url of wanted) await db.executeCached("INSERT OR IGNORE INTO still_wanted (url) VALUES (:url)", { url });
    });
    const rows = await db.execute(`SELECT m.page_url AS page, f.url AS icon, b.image_data AS data, b.width AS width
      FROM icon_mapping m
      JOIN still_wanted w ON w.url = m.page_url
      JOIN favicons f ON f.id = m.icon_id
      JOIN favicon_bitmaps b ON b.icon_id = m.icon_id
      WHERE b.width <= 64 AND length(b.image_data) > 0
      ORDER BY b.width DESC`);
    const seen = new Set();
    let handled = 0;
    for (const row of rows) {
      // Give the browser room between small chunks so it stays responsive.
      if (++handled % 40 === 0) await new Promise((resolve) => win.setTimeout(resolve, 8));
      const page = row.getResultByName("page");
      if (seen.has(page)) continue;
      seen.add(page);
      const data = row.getResultByName("data");
      const icon = row.getResultByName("icon");
      if (!data?.length || !/^https?:/i.test(icon || "")) continue;
      try {
        const dataUri = Services.io.newURI(`data:image/png;base64,${base64(win, Uint8Array.from(data))}`);
        await lazy.PlacesUtils.favicons.setFaviconForPage(Services.io.newURI(page), Services.io.newURI(icon), dataUri);
        count++;
      } catch {
        // Pages that are not in history (or odd icon data) are skipped.
      }
    }
  } finally {
    await db?.close();
    await IOUtils.remove(iconsCopy, { ignoreAbsent: true });
  }
  return count;
}



// ------------------------------------------------------------ browsers
// Which browsers on this computer have something to bring over, and what.
// A browser counts as installed here when its profile holds data: a
// program without a profile has nothing to import, and a leftover folder
// without databases is skipped.

const IS_WINDOWS = Services.appinfo.OS === "WINNT";
const LOGOS = "resource://still/logos/";

// What can come over, in the order it is offered.
export const KINDS = {
  signins: "Sign-ins",
  bookmarks: "Bookmarks",
  history: "History",
  passwords: "Passwords",
  forms: "Form entries",
  cards: "Payment cards"
};

// Firefox moved its importers between releases.
function migrationUtils() {
  for (const url of ["moz-src:///browser/components/migration/MigrationUtils.sys.mjs", "resource:///modules/MigrationUtils.sys.mjs"]) {
    try { return ChromeUtils.importESModule(url).MigrationUtils; } catch {}
  }
  return null;
}

// Opens Firefox's own import window (other browsers, a passwords or
// bookmarks file).
export function showImportWindow(win) {
  const utils = migrationUtils();
  if (!utils) throw new Error("Firefox's import window is not part of this build.");
  utils.showMigrationWizard(win, {});
}

function home(...parts) {
  return PathUtils.join(Services.dirsvc.get("Home", Ci.nsIFile).path, ...parts);
}

function configHome(...parts) {
  const xdg = Services.env.get("XDG_CONFIG_HOME");
  return xdg ? PathUtils.join(xdg, ...parts) : home(".config", ...parts);
}

function stamp(path) {
  return IOUtils.stat(path).then((info) => info.lastModified || 0, () => 0);
}

// Firefox and browsers built on it keep the same profile layout.
const GECKO = [
  { id: "firefox", name: "Firefox", logo: "firefox.svg",
    linux: () => [configHome("mozilla", "firefox"), home(".mozilla", "firefox"), home("snap", "firefox", "common", ".mozilla", "firefox"),
      home(".var", "app", "org.mozilla.firefox", "config", "mozilla", "firefox"), home(".var", "app", "org.mozilla.firefox", ".mozilla", "firefox")],
    windows: () => [appData("Mozilla", "Firefox")] },
  { id: "librewolf", name: "LibreWolf", logo: "librewolf.svg",
    linux: () => [configHome("librewolf", "librewolf"), home(".librewolf"), home(".var", "app", "io.gitlab.librewolf-community", ".librewolf")],
    windows: () => [appData("librewolf")] },
  { id: "waterfox", name: "Waterfox",
    linux: () => [home(".waterfox"), home(".var", "app", "net.waterfox.waterfox", ".waterfox")],
    windows: () => [appData("Waterfox")] },
  { id: "zen", name: "Zen", logo: "zen.svg",
    linux: () => [configHome("zen"), home(".zen"), home(".var", "app", "app.zen_browser.zen", ".zen")],
    windows: () => [appData("zen")] },
  { id: "floorp", name: "Floorp", logo: "floorp.svg",
    linux: () => [home(".floorp"), home(".var", "app", "one.ablaze.floorp", ".floorp")],
    windows: () => [appData("Floorp")] }
];

// Chromium-based browsers Firefox's importers know, by their key there.
const CHROMIUM = {
  chrome: { name: "Chrome", logo: "chrome.svg" },
  "chrome-beta": { name: "Chrome Beta", logo: "chrome.svg" },
  "chrome-dev": { name: "Chrome Dev", logo: "chrome.svg" },
  canary: { name: "Chrome Canary", logo: "chrome.svg" },
  chromium: { name: "Chromium" },
  brave: { name: "Brave", logo: "brave.svg" },
  "chromium-edge": { name: "Edge" },
  "chromium-edge-beta": { name: "Edge Beta" },
  opera: { name: "Opera", logo: "opera.svg" },
  "opera-gx": { name: "Opera GX", logo: "operagx.svg" },
  vivaldi: { name: "Vivaldi", logo: "vivaldi.svg" },
  "chromium-360se": { name: "360 Secure Browser" }
};

// The most recently used profile listed in a profiles.ini, never Still's own.
async function geckoProfile(root) {
  let text;
  try { text = await IOUtils.readUTF8(PathUtils.join(root, "profiles.ini")); } catch { return null; }
  const own = Services.dirsvc.get("ProfD", Ci.nsIFile).path;
  const entries = [];
  let entry = null;
  for (const line of text.split(/\r?\n/)) {
    const head = line.match(/^\s*\[(.+)\]\s*$/);
    if (head) { entry = /^Profile\d+$/i.test(head[1]) ? {} : null; if (entry) entries.push(entry); continue; }
    const pair = line.match(/^\s*([^=]+?)\s*=\s*(.*?)\s*$/);
    if (entry && pair) entry[pair[1]] = pair[2];
  }
  let best = null;
  for (const item of entries) {
    if (!item.Path) continue;
    const dir = item.IsRelative === "0" ? item.Path : PathUtils.join(root, ...item.Path.split(/[\\/]/));
    if (dir === own) continue;
    const [places, cookies] = await Promise.all([stamp(PathUtils.join(dir, "places.sqlite")), stamp(PathUtils.join(dir, "cookies.sqlite"))]);
    const used = Math.max(places, cookies);
    if (used && (!best || used > best.used)) best = { dir, name: item.Name || PathUtils.filename(dir), used, places: places > 0, cookies: cookies > 0 };
  }
  return best ? { ...best, count: entries.length } : null;
}

async function findGecko() {
  const found = [];
  for (const browser of GECKO) {
    let roots = [];
    try { roots = IS_WINDOWS ? browser.windows() : browser.linux(); } catch {}
    let best = null;
    for (const root of roots) {
      const profile = await geckoProfile(root);
      if (profile && (!best || profile.used > best.used)) best = profile;
    }
    if (!best) continue;
    found.push({
      id: browser.id, name: browser.name, logo: browser.logo ? LOGOS + browser.logo : "", via: "gecko", profile: best,
      profileName: best.count > 1 ? best.name : "", used: best.used,
      kinds: [best.cookies && "signins", best.places && "bookmarks", best.places && "history"].filter(Boolean)
    });
  }
  return found;
}

async function findChromium() {
  const utils = migrationUtils();
  if (!utils) return [];
  const R = utils.resourceTypes;
  const found = [];
  for (const key of utils.availableMigratorKeys) {
    const known = CHROMIUM[key];
    if (!known) continue;
    let migrator = null;
    try { migrator = await utils.getMigrator(key); } catch {}
    if (!migrator) continue;
    try {
      const profiles = (await migrator.getSourceProfiles()) || [];
      // The profile used last: its History or Bookmarks changed most recently.
      const base = await Promise.resolve(migrator._getChromeUserDataPathIfExists?.()).catch(() => null);
      let profile = profiles[0] || null;
      let used = 0;
      for (const candidate of profiles) {
        const when = base ? Math.max(...(await Promise.all(["History", "Bookmarks", "Cookies"].map((file) => stamp(PathUtils.join(base, candidate.id, file)))))) : 0;
        if (when > used) { used = when; profile = candidate; }
      }
      const data = await migrator.getMigrateData(profile);
      const kinds = [
        data & R.BOOKMARKS && "bookmarks", data & R.HISTORY && "history", data & R.PASSWORDS && "passwords",
        data & R.FORMDATA && "forms", data & R.PAYMENT_METHODS && "cards"
      ].filter(Boolean);
      // Opera GX's sign-ins and history (with site icons) come through
      // Still's own reader on Windows.
      if (key === "opera-gx" && IS_WINDOWS && (await IOUtils.exists(SOURCES.opera.cookies()))) kinds.unshift("signins");
      if (!kinds.length) continue;
      found.push({
        id: key, name: known.name, logo: known.logo ? LOGOS + known.logo : migrator.constructor.brandImage || "", via: "migrator",
        migrator, migratorProfile: profile, profileName: profiles.length > 1 ? profile?.name || "" : "", used, kinds
      });
    } catch (error) {
      console.error(`Still could not look into ${known.name}`, error);
    }
  }
  return found;
}

// Every browser with something to bring over, the one used last first.
export async function findBrowsers() {
  const [gecko, chromium] = await Promise.all([findGecko(), findChromium()]);
  const found = [...gecko, ...chromium];
  if (IS_WINDOWS) {
    try {
      // Opera GX's sign-ins even when Firefox's importer does not list it.
      if (!found.some((browser) => browser.id === "opera-gx") && (await IOUtils.exists(SOURCES.opera.cookies()))) {
        found.push({ id: "opera-gx", name: "Opera GX", logo: LOGOS + "operagx.svg", via: "still", kinds: ["signins", "history"], used: await stamp(SOURCES.opera.cookies()) });
      }
      if (await IOUtils.exists(SOURCES.electron.cookies())) {
        found.push({ id: "electron", name: "Still (Electron)", logo: "resource://still/still-mark.svg", via: "still", kinds: ["signins"], used: await stamp(SOURCES.electron.cookies()) });
      }
    } catch {}
  }
  return found.sort((a, b) => (b.used || 0) - (a.used || 0));
}

// Copies a database (and its write-ahead log, which holds recent changes)
// so the browser may keep running; null when it does not exist.
async function copyWithLog(file, label) {
  const copy = await copyDatabase(file, label);
  if (!copy) return null;
  try { await IOUtils.copy(`${file}-wal`, `${copy}-wal`); } catch {}
  return copy;
}

async function dropCopy(copy) {
  if (!copy) return;
  await IOUtils.remove(copy, { ignoreAbsent: true });
  await IOUtils.remove(`${copy}-wal`, { ignoreAbsent: true });
  await IOUtils.remove(`${copy}-shm`, { ignoreAbsent: true });
}

function value(row, name, fallback = null) {
  try { return row.getResultByName(name) ?? fallback; } catch { return fallback; }
}

async function geckoCookies(browser) {
  const copy = await copyWithLog(PathUtils.join(browser.profile.dir, "cookies.sqlite"), browser.name);
  if (!copy) throw new Error(`${browser.name} has no saved sign-ins.`);
  const report = { imported: 0, skipped: 0, failed: 0 };
  let db;
  try {
    db = await lazy.Sqlite.openConnection({ path: copy, readOnly: true });
    for (const row of await db.execute("SELECT * FROM moz_cookies")) {
      try {
        // Container and partitioned cookies belong to their own jars.
        if (value(row, "originAttributes", "")) { report.skipped++; continue; }
        let expiry = Number(value(row, "expiry", 0));
        if (expiry && expiry < 1e12) expiry *= 1000; // older profiles count seconds
        const secure = Boolean(value(row, "isSecure", 0));
        const same = Number(value(row, "sameSite", 0));
        const scheme = Number(value(row, "schemeMap", 0));
        addCookie(report, {
          host: value(row, "host"), path: value(row, "path") || "/", name: value(row, "name"), value: value(row, "value", ""),
          secure, httpOnly: Boolean(value(row, "isHttpOnly", 0)), persistent: true, expiry,
          sameSite: [0, 1, 2].includes(same) ? same : (Ci.nsICookie.SAMESITE_UNSET ?? Ci.nsICookie.SAMESITE_NONE),
          scheme: scheme || (secure ? Ci.nsICookie.SCHEME_HTTPS : Ci.nsICookie.SCHEME_HTTP)
        });
      } catch {
        report.failed++;
      }
    }
  } finally {
    await db?.close();
    await dropCopy(copy);
  }
  return report;
}

async function openPlaces(browser) {
  const copy = await copyWithLog(PathUtils.join(browser.profile.dir, "places.sqlite"), browser.name);
  if (!copy) throw new Error(`${browser.name} has no history or bookmarks.`);
  try {
    return { copy, db: await lazy.Sqlite.openConnection({ path: copy, readOnly: true }) };
  } catch (error) {
    await dropCopy(copy);
    throw new Error(`Close ${browser.name} first: its history could not be read while it runs.`);
  }
}

async function geckoHistory(win, browser, { maxPages = 25000 } = {}) {
  const report = { pages: 0, visits: 0 };
  const { copy, db } = await openPlaces(browser);
  const T = lazy.PlacesUtils.history.TRANSITIONS;
  const pages = new Map();
  try {
    for (const row of await db.execute(`SELECT id, url, title, visit_count FROM moz_places
      WHERE hidden = 0 AND substr(url, 1, 4) = 'http' AND length(url) < 2000 AND visit_count > 0 AND last_visit_date IS NOT NULL
      ORDER BY last_visit_date DESC LIMIT :limit`, { limit: maxPages })) {
      pages.set(row.getResultByName("id"), { url: row.getResultByName("url"), title: row.getResultByName("title") || undefined,
        count: Math.min(12, Number(row.getResultByName("visit_count")) || 1), visits: [] });
    }
    for (const row of await db.execute(`SELECT place_id, visit_date, visit_type FROM moz_historyvisits
      ORDER BY visit_date DESC LIMIT 200000`)) {
      const page = pages.get(row.getResultByName("place_id"));
      if (!page || page.visits.length >= page.count) continue;
      const ms = Math.floor(Number(row.getResultByName("visit_date") || 0) / 1000);
      if (ms <= 0 || ms > Date.now()) continue;
      const type = Number(row.getResultByName("visit_type"));
      page.visits.push({ date: new Date(ms), transition: type === T.TYPED ? T.TYPED : type === T.BOOKMARK ? T.BOOKMARK : T.LINK });
    }
  } finally {
    await db.close();
    await dropCopy(copy);
  }
  const infos = [...pages.values()].filter((page) => page.visits.length).map(({ url, title, visits }) => ({ url, title, visits }));
  await insertPages(win, infos, report);
  return report;
}

// Bookmarks go into one folder, "From <browser>", with the toolbar, menu
// and other bookmarks as folders inside, each with its original date.
async function geckoBookmarks(browser) {
  const { copy, db } = await openPlaces(browser);
  const B = lazy.PlacesUtils.bookmarks;
  const byParent = new Map();
  const roots = new Map();
  try {
    for (const row of await db.execute(`SELECT b.id AS id, b.type AS type, b.parent AS parent, b.title AS title,
      b.dateAdded AS added, b.guid AS guid, p.url AS url
      FROM moz_bookmarks b LEFT JOIN moz_places p ON p.id = b.fk ORDER BY b.parent, b.position`)) {
      const item = { id: row.getResultByName("id"), type: row.getResultByName("type"), title: row.getResultByName("title") || "",
        added: Number(row.getResultByName("added") || 0), url: row.getResultByName("url") };
      roots.set(row.getResultByName("guid"), item.id);
      const list = byParent.get(row.getResultByName("parent")) || [];
      list.push(item);
      byParent.set(row.getResultByName("parent"), list);
    }
  } finally {
    await db.close();
    await dropCopy(copy);
  }
  let count = 0;
  const build = (id) => (byParent.get(id) || []).map((item) => {
    const dateAdded = item.added > 0 ? new Date(Math.min(Date.now(), Math.floor(item.added / 1000))) : undefined;
    if (item.type === 2) return { type: B.TYPE_FOLDER, title: item.title, dateAdded, children: build(item.id) };
    if (item.type === 3) return { type: B.TYPE_SEPARATOR };
    if (!item.url || !/^(https?|ftp|file):/i.test(item.url)) return null;
    count++;
    return { url: item.url, title: item.title, dateAdded };
  }).filter(Boolean);
  const children = [["toolbar_____", "Bookmarks toolbar"], ["menu________", "Bookmarks menu"], ["unfiled_____", "Other bookmarks"], ["mobile______", "Mobile bookmarks"]]
    .map(([guid, title]) => ({ type: B.TYPE_FOLDER, title, children: roots.has(guid) ? build(roots.get(guid)) : [] }))
    .filter((folder) => folder.children.length);
  if (!count) return { bookmarks: 0 };
  const folder = await B.insert({ parentGuid: B.unfiledGuid, type: B.TYPE_FOLDER, title: `From ${browser.name}` });
  await B.insertTree({ guid: folder.guid, children });
  return { bookmarks: count };
}

// Brings the chosen kinds over from one browser found by findBrowsers.
// Returns { counts: { signins, bookmarks, pages, passwords, cards, icons },
// done: [kinds that came over], problems: [readable messages] }.
export async function importFrom(win, browser, kinds) {
  const counts = {};
  const done = [];
  const problems = [];
  const run = async (kind, task) => {
    try {
      const report = await task();
      for (const [key, number] of Object.entries(report || {})) counts[key] = (counts[key] || 0) + (Number(number) || 0);
      done.push(kind);
    } catch (error) {
      console.error(`Still could not bring over ${kind} from ${browser.name}`, error);
      problems.push(error.message || `${KINDS[kind]} could not be read.`);
    }
  };
  const wanted = kinds.filter((kind) => browser.kinds.includes(kind));
  const own = browser.via === "still" || browser.id === "opera-gx" && IS_WINDOWS;
  if (wanted.includes("signins")) {
    await run("signins", async () => {
      const report = browser.via === "gecko" ? await geckoCookies(browser) : await importCookies(win, browser.id === "electron" ? "electron" : "opera");
      if (!report.imported && report.failed) throw new Error(`${browser.name}'s sign-ins are locked to ${browser.name} itself.`);
      return { signins: report.imported };
    });
  }
  if (browser.via === "gecko") {
    if (wanted.includes("bookmarks")) await run("bookmarks", () => geckoBookmarks(browser));
    if (wanted.includes("history")) await run("history", async () => ({ pages: (await geckoHistory(win, browser)).pages }));
  } else if (own && wanted.includes("history")) {
    await run("history", async () => {
      const report = await importHistory(win, "opera");
      return { pages: report.pages, icons: report.icons };
    });
  }
  if (browser.via === "migrator") {
    const utils = migrationUtils();
    const R = utils.resourceTypes;
    const bits = { bookmarks: R.BOOKMARKS, history: R.HISTORY, passwords: R.PASSWORDS, forms: R.FORMDATA, cards: R.PAYMENT_METHODS };
    const names = Object.fromEntries(Object.entries(bits).map(([kind, bit]) => [bit, kind]));
    let types = 0;
    for (const kind of wanted) if (bits[kind] && !(kind === "history" && own)) types |= bits[kind];
    if (types) {
      try {
        await browser.migrator.migrate(types, false, browser.migratorProfile, (type, success) => {
          const kind = names[type];
          if (!kind) return;
          if (success) done.push(kind);
          else problems.push(`${KINDS[kind]} could not be read from ${browser.name}.`);
        });
        const quantities = utils._importQuantities || {};
        const add = (key, number) => { if (number) counts[key] = (counts[key] || 0) + number; };
        add("bookmarks", quantities.bookmarks);
        add("pages", quantities.history);
        add("passwords", quantities.logins);
        add("cards", quantities.cards);
      } catch (error) {
        console.error(`Still could not import from ${browser.name}`, error);
        problems.push(`Close ${browser.name} first, then try again.`);
      }
    }
  }
  return { counts, done, problems };
}

export const StillImport = { importCookies, importHistory, findBrowsers, importFrom, showImportWindow, KINDS, SOURCES };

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
// Inside Still's sandbox none of their folders are there: the person hands over
// one bookmarks file or one profile folder in the system's own dialog (pick).
// Cookies that already exist in Firefox are never overwritten. Nothing is
// written to disk in plain text: a source database is copied to a temp
// file, read, and deleted.
import { localize } from "resource://still/StillWords.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  BookmarkHTMLUtils: "resource://gre/modules/BookmarkHTMLUtils.sys.mjs",
  PlacesUtils: "resource://gre/modules/PlacesUtils.sys.mjs",
  Sqlite: "resource://gre/modules/Sqlite.sys.mjs"
});

const CHROME_EPOCH_MS = 11644473600000;

/** An error a person can read as it is. Any other is Firefox's own English, and stays in the console. */
const plain = (text) => Object.assign(new Error(text), { plain: true });

// Checks look into a home they made up (tools/session.js), whose "drives" stand
// for mounted Windows drives, and never into the person's own browsers.
const madeUpHome = () => Services.prefs.getStringPref("still.import.testHome", "");

function appData(...parts) {
  return PathUtils.join(madeUpHome() ? home("AppData", "Roaming") : Services.dirsvc.get("AppData", Ci.nsIFile).path, ...parts);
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
    throw plain(localize("Windows could not unlock the Opera GX key for this account."));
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
  if (!(await IOUtils.exists(file))) throw plain(localize("{browser} has no saved sign-ins.", { browser: source.label }));
  const copy = PathUtils.join(PathUtils.tempDir, `still-import-${Date.now()}.sqlite`);
  try {
    await IOUtils.copy(file, copy);
  } catch {
    throw plain(localize("Close {browser} first: it locks its sign-ins while it runs.", { browser: source.label }));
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
    throw plain(localize("Close {browser} first: it locks its history while it runs.", { browser: label }));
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
  // A known source by name, or { label, dir() } for any Chromium profile.
  const source = typeof sourceName === "string" ? HISTORY_SOURCES[sourceName] : sourceName;
  const historyCopy = await copyDatabase(PathUtils.join(source.dir(), "History"), source.label);
  if (!historyCopy) throw plain(localize("{browser} has no history.", { browser: source.label }));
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
// Which browsers have something to bring over, and what. Detection is
// generic: any folder holding a Chromium "Local State" with browser
// profiles, or a Firefox-style profiles.ini, counts, so a browser installed
// later shows up without changes here. A browser counts when its profile
// holds data: a program without a profile has nothing to import.
// On Linux, the user folders of mounted Windows drives are searched too;
// their browsers are labelled "on Windows".

const IS_WINDOWS = Services.appinfo.OS === "WINNT";

// What can come over, in the order it is offered.
export const KINDS = {
  signins: localize("Sign-ins"),
  bookmarks: localize("Bookmarks"),
  history: localize("History"),
  passwords: localize("Passwords"),
  forms: localize("Form entries"),
  cards: localize("Payment cards")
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
  if (!utils) throw plain(localize("Firefox's import window is not part of this build."));
  utils.showMigrationWizard(win, {});
}

function home(...parts) {
  return PathUtils.join(madeUpHome() || Services.dirsvc.get("Home", Ci.nsIFile).path, ...parts);
}

function configHome(...parts) {
  const xdg = madeUpHome() ? "" : Services.env.get("XDG_CONFIG_HOME");
  return xdg ? PathUtils.join(xdg, ...parts) : home(".config", ...parts);
}

function stamp(path) {
  return IOUtils.stat(path).then((info) => info.lastModified || 0, () => 0);
}

async function children(dir) {
  try { return await IOUtils.getChildren(dir, { ignoreAbsent: true }); } catch { return []; }
}

// The real place of a folder, so a link to another browser's folder (Opera
// keeps one) is not listed twice.
function realPath(path) {
  try {
    const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
    file.initWithPath(path);
    file.normalize();
    return file.path;
  } catch { return path; }
}

// Lower-case letters and digits only: "Opera GX Stable" -> "operagxstable".
const squash = (text) => String(text || "").toLowerCase().replace(/[^a-z0-9]/g, "");

// A display name from a data folder: ".../Google/Chrome/User Data" ->
// "Chrome", ".../Opera Software/Opera GX Stable" -> "Opera GX",
// "~/.config/BraveSoftware/Brave-Browser" -> "Brave",
// "~/.config/mozilla/firefox" -> "Firefox".
const NAME_FIXES = { librewolf: "LibreWolf", googlechrome: "Google Chrome", microsoftedge: "Microsoft Edge", operagx: "Opera GX" };
function nameFrom(dir) {
  const parts = dir.split(/[\\/]/).filter(Boolean);
  let leaf = parts.at(-1);
  if (/^user data$/i.test(leaf)) leaf = parts.at(-2);
  let name = leaf.replace(/^\./, "").replace(/[-_]+/g, " ").replace(/\s+(stable|release)$/i, "").trim();
  if (/\s+browser$/i.test(name) && name.split(/\s+/).length > 1) name = name.replace(/\s+browser$/i, "");
  name = name.replace(/\b[a-z]/g, (c) => c.toUpperCase());
  return NAME_FIXES[squash(name)] || name;
}

function vendorFrom(dir) {
  const parts = dir.split(/[\\/]/).filter(Boolean);
  const at = /^user data$/i.test(parts.at(-1)) ? parts.length - 3 : parts.length - 2;
  return parts[at] || "";
}

// Folders that never hold a browser profile, or hold far too much.
const SKIP = new Set([".cache", ".local", ".npm", ".cargo", ".rustup", ".nvm", ".git", "node_modules", ".steam", ".wine", ".var",
  "snap", "Cache", "Code Cache", "GPUCache", "Crashpad", "Packages", "Temp", "CrashDumps", "D3DSCache", "NVIDIA", "Steam", "pip"]);

// Names that are plainly files, so the walk does not spend its budget
// listing them (AppData holds tens of thousands).
const FILE_LIKE = /\.(dll|exe|json|log|txt|png|jpe?g|ico|gif|webp|svg|db|dat|xml|ini|lock|tmp|bin|pak|js|cfg|sqlite|ldb|etl|pma|mp3|wav|mp4|zip|cab|msi|lnk|html?|css|ttf|otf|pdb|sys|bak|old|journal|wal|shm|config|ya?ml|toml|md|cache|crdownload|blob|node|so|pyc|py)$/i;

// Every folder up to `depth` below `base` that holds a "Local State" or a
// profiles.ini. Does not descend into what it finds.
async function scanFor(base, depth, hits = [], budget = { left: 20000 }) {
  const walk = async (dir, level) => {
    if (budget.left-- <= 0) return;
    const entries = await children(dir);
    const names = new Set(entries.map((entry) => PathUtils.filename(entry)));
    if (names.has("Local State")) { hits.push({ dir, kind: "chromium" }); return; }
    if (names.has("profiles.ini")) { hits.push({ dir, kind: "gecko" }); return; }
    if (level >= depth) return;
    await Promise.all(entries.filter((entry) => { const name = PathUtils.filename(entry); return !SKIP.has(name) && !FILE_LIKE.test(name); }).map((entry) => walk(entry, level + 1)));
  };
  await walk(base, 0);
  return hits;
}

async function windowsDrives() {
  if (madeUpHome()) return children(home("drives"));
  let mounts = "";
  try { mounts = await IOUtils.readUTF8("/proc/mounts"); } catch {}
  const points = new Set();
  for (const line of mounts.split("\n")) {
    const [, point, type] = line.split(" ");
    if (!point || !/^(ntfs3?|fuseblk|autofs|exfat|vfat)$/.test(type)) continue;
    const path = point.replace(/\\(\d{3})/g, (_, octal) => String.fromCharCode(parseInt(octal, 8)));
    if (/^\/(mnt|media|run\/media)\//.test(path)) points.add(path);
  }
  // /proc/mounts often reads as empty here (it reports no size), so also
  // look one and two levels down the usual mount places.
  for (const root of ["/mnt", "/media", "/run/media"]) {
    for (const first of await children(root)) {
      points.add(first);
      for (const second of await children(first)) points.add(second);
    }
  }
  return points;
}

// Users on mounted Windows drives: { drive, user, local, roaming }.
async function windowsUsers() {
  if (IS_WINDOWS) return [];
  const users = [];
  const seen = new Set();
  for (const drive of await windowsDrives()) {
    for (const user of await children(PathUtils.join(drive, "Users"))) {
      if (/^(public|default|default user|all users|defaultuser\d*)$/i.test(PathUtils.filename(user))) continue;
      const local = PathUtils.join(user, "AppData", "Local");
      if (!(await IOUtils.exists(local))) continue;
      // The same drive mounted twice (read-only and not) counts once.
      const key = `${PathUtils.filename(user)}:${await stamp(PathUtils.join(user, "NTUSER.DAT"))}`;
      if (seen.has(key)) continue;
      seen.add(key);
      users.push({ drive, user, local, roaming: PathUtils.join(user, "AppData", "Roaming") });
    }
  }
  return users;
}

// ---- logos: each browser's own art, as installed

// Linux: the browser's .desktop entry, and its Icon from the icon theme
// (hicolor first, then the others; scalable SVG, else the largest PNG).
let desktopCache = null;
async function desktopEntries() {
  if (desktopCache) return desktopCache;
  const dirs = [home(".local", "share", "applications"), "/usr/local/share/applications", "/usr/share/applications",
    home(".local", "share", "flatpak", "exports", "share", "applications"), "/var/lib/flatpak/exports/share/applications", "/var/lib/snapd/desktop/applications"];
  const entries = [];
  for (const dir of dirs) {
    for (const file of await children(dir)) {
      if (!file.endsWith(".desktop")) continue;
      let text = "";
      try { text = await IOUtils.readUTF8(file); } catch { continue; }
      const main = text.split(/^\[(?!Desktop Entry\])/m)[0];
      const field = (key) => main.match(new RegExp(`^${key}=(.*)$`, "m"))?.[1]?.trim() || "";
      const exec = field("Exec").split(/\s+/).find((word) => word && !word.includes("=") && word !== "env") || "";
      entries.push({ id: PathUtils.filename(file).replace(/\.desktop$/, ""), name: field("Name"), icon: field("Icon"),
        exec: exec.replace(/^"|"$/g, "").split("/").pop(), wmclass: field("StartupWMClass"), web: /WebBrowser/.test(field("Categories")) });
    }
  }
  desktopCache = entries;
  return entries;
}

async function themeIcon(name) {
  if (!name) return "";
  if (name.startsWith("/")) return (await IOUtils.exists(name)) ? name : "";
  const roots = [home(".local", "share", "icons"), home(".icons"), "/usr/local/share/icons", "/usr/share/icons",
    home(".local", "share", "flatpak", "exports", "share", "icons"), "/var/lib/flatpak/exports/share/icons"];
  for (const root of roots) {
    const themes = (await children(root)).sort((a, b) => (PathUtils.filename(b) === "hicolor") - (PathUtils.filename(a) === "hicolor"));
    for (const theme of themes) {
      const svg = PathUtils.join(theme, "scalable", "apps", `${name}.svg`);
      if (await IOUtils.exists(svg)) return svg;
      let best = null;
      for (const size of await children(theme)) {
        const px = Number(PathUtils.filename(size).match(/^(\d+)x\1/)?.[1]);
        if (!px) continue;
        const png = PathUtils.join(size, "apps", `${name}.png`);
        if ((!best || px > best.px) && (await IOUtils.exists(png))) best = { px, png };
      }
      if (best) return best.png;
    }
  }
  for (const ext of ["svg", "png"]) {
    const pixmap = PathUtils.join("/usr/share/pixmaps", `${name}.${ext}`);
    if (await IOUtils.exists(pixmap)) return pixmap;
  }
  return "";
}

// The installed browser whose desktop entry matches one of these keys.
async function linuxArt(keys) {
  const wanted = keys.map(squash).filter((key) => key.length >= 4);
  const matches = (value) => { const key = squash(value); return key && wanted.some((want) => key === want || key.endsWith(want)); };
  const entries = (await desktopEntries()).filter((entry) => [entry.id, entry.exec, entry.icon, entry.wmclass].some(matches));
  entries.sort((a, b) => b.web - a.web);
  for (const entry of entries) {
    const icon = await themeIcon(entry.icon);
    if (icon) return { icon, web: entry.web };
  }
  return { icon: "", web: false };
}

// Windows: the tile art a browser ships (its VisualElementsManifest's
// Square150x150Logo), found in Program Files or the user's own programs.
async function resolveScaled(file) {
  if (await IOUtils.exists(file)) return file;
  // Windows picks among name.scale-100.png, name.scale-180.png...
  const dir = PathUtils.parent(file);
  const base = PathUtils.filename(file).replace(/\.png$/i, "").toLowerCase();
  let best = null;
  for (const entry of await children(dir)) {
    const scale = Number(PathUtils.filename(entry).toLowerCase().match(new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.scale-(\\d+)\\.png$`))?.[1]);
    if (scale && (!best || scale > best.scale)) best = { scale, entry };
  }
  return best?.entry || "";
}

async function windowsArt(products, vendor, roots) {
  const names = products.map(squash).filter((key) => key.length >= 4);
  const product = names[0];
  if (!product) return "";
  const wanted = [...names, squash(vendor)].filter((key) => key.length >= 4);
  const manifests = [];
  let budget = 1500;
  const walk = async (dir, level) => {
    for (const entry of await children(dir)) {
      if (/\.visualelementsmanifest\.xml$/i.test(entry)) manifests.push(entry);
      else if (level < 3 && budget-- > 0 && !SKIP.has(PathUtils.filename(entry)) && !/^user data$/i.test(PathUtils.filename(entry))) await walk(entry, level + 1);
    }
  };
  for (const root of roots) {
    for (const entry of await children(root)) {
      const key = squash(PathUtils.filename(entry));
      if (key.length >= 4 && wanted.some((want) => key.includes(want) || want.includes(key))) await walk(entry, 1);
    }
  }
  // "Opera GX" is not "Opera": a folder named for a longer product than
  // this one belongs to that product.
  const fitting = manifests.filter((path) => {
    const keys = path.split(/[\\/]/).map(squash);
    return squash(path).includes(product) && (keys.includes(product) || !keys.some((key) => key.startsWith(product)));
  })
    .sort((a, b) => a.split(/[\\/]/).length - b.split(/[\\/]/).length);
  for (const manifest of fitting) {
    let text = "";
    try { text = await IOUtils.readUTF8(manifest); } catch { continue; }
    const logo = text.match(/(?<![A-Za-z])Square150x150Logo\s*=\s*["']([^"']+)["']/i)?.[1];
    if (!logo) continue;
    const art = await resolveScaled(PathUtils.join(PathUtils.parent(manifest), ...logo.split(/[\\/]/)));
    if (art) return art;
  }
  return "";
}

// The brand images Firefox's importer ships (browser/components/migration).
const BRANDS = new Set(["brave", "chrome", "chromium", "edge", "opera", "operagx", "vivaldi"]);

// Logo candidates, best first: the browser's own installed art, the same
// browser's art from this Linux system, then the brand image Firefox's
// importer ships. The window falls back to the name's first letter.
// `known` says whether anything marks this as a web browser: Windows tile
// art (browsers ship it, Electron apps do not), a Linux desktop entry in
// the WebBrowser category, or a brand Firefox knows.
async function logosFor({ name, dir, system, user }) {
  const keys = [name, PathUtils.filename(/^user data$/i.test(PathUtils.filename(dir)) ? PathUtils.parent(dir) : dir), vendorFrom(dir)];
  const found = [];
  let known = false;
  if (system === "windows" && user) {
    const drive = user.drive;
    const art = await windowsArt([name, keys[1]], keys[2], [PathUtils.join(drive, "Program Files"), PathUtils.join(drive, "Program Files (x86)"),
      PathUtils.join(user.local, "Programs"), user.local]);
    if (art) { found.push(art); known = true; }
  }
  if (!IS_WINDOWS) {
    const { icon, web } = await linuxArt(keys.slice(0, 2));
    if (icon) found.push(icon);
    if (web) known = true;
  }
  const urls = found.map((path) => PathUtils.toFileURI(path));
  const brand = squash(name).replace(/^google|^microsoft/, "");
  if (BRANDS.has(brand)) known = true;
  urls.push(`chrome://browser/content/migration/brands/${brand}.png`);
  return { logos: [...new Set(urls)], known };
}

// ---- profiles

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
    // Absolute paths from another system (D:\...) do not resolve here.
    const dir = item.IsRelative === "0" ? item.Path : PathUtils.join(root, ...item.Path.split(/[\\/]/));
    if (dir === own || (IS_WINDOWS ? !/^[a-z]:[\\/]|^\\\\/i.test(dir) : !dir.startsWith("/"))) continue;
    const [places, cookies] = await Promise.all([stamp(PathUtils.join(dir, "places.sqlite")), stamp(PathUtils.join(dir, "cookies.sqlite"))]);
    const used = Math.max(places, cookies);
    if (used && (!best || used > best.used)) best = { dir, name: item.Name || PathUtils.filename(dir), used, places: places > 0, cookies: cookies > 0 };
  }
  return best ? { ...best, count: entries.length } : null;
}

// Web views built into other programs (Steam, NVIDIA, Outlook, WebView2
// hosts), and private copies a tool keeps ("browser-profile").
const EMBEDDED = /[\\/](htmlcache|cefcache|cef|ebwebview|webview2?)([\\/]|$)|profile[^\\/]*$/i;

// A Chromium user-data folder with browser profiles. Electron apps keep a
// "Local State" too, but without the "browser" settings a browser writes.
async function chromiumProfile(dir) {
  if (EMBEDDED.test(dir)) return null;
  let state;
  try { state = await IOUtils.readJSON(PathUtils.join(dir, "Local State")); } catch { return null; }
  const cache = state?.profile?.info_cache;
  if (!cache || typeof cache !== "object" || !state.browser) return null;
  const ids = Object.keys(cache).length ? Object.keys(cache) : ["Default"];
  let best = null;
  for (const id of ids) {
    const profileDir = PathUtils.join(dir, id);
    const [history, bookmarks] = await Promise.all([stamp(PathUtils.join(profileDir, "History")), stamp(PathUtils.join(profileDir, "Bookmarks"))]);
    const used = Math.max(history, bookmarks);
    if (used && (!best || used > best.used)) {
      const [cookies, cookiesOld, logins] = await Promise.all(["Network/Cookies", "Cookies", "Login Data"].map((file) => IOUtils.exists(PathUtils.join(profileDir, ...file.split("/")))));
      best = { dir: profileDir, name: cache[id]?.name || id, used, history: history > 0, bookmarks: bookmarks > 0, cookies: cookies || cookiesOld, logins };
    }
  }
  return best ? { ...best, count: ids.length } : null;
}

// Every place to look: { base, depth, system, user }.
async function searchPlaces() {
  if (IS_WINDOWS && !madeUpHome()) {
    const local = Services.env.get("LOCALAPPDATA") || PathUtils.join(Services.dirsvc.get("Home", Ci.nsIFile).path, "AppData", "Local");
    return [{ base: appData(), depth: 2, system: "windows" }, { base: local, depth: 3, system: "windows" }];
  }
  const places = [
    { base: configHome(), depth: 2, system: "linux" },
    { base: home(), depth: 2, system: "linux" },
    { base: home(".var", "app"), depth: 4, system: "linux" },
    { base: home("snap"), depth: 5, system: "linux" }
  ];
  for (const user of await windowsUsers()) {
    places.push({ base: user.roaming, depth: 2, system: "windows", user }, { base: user.local, depth: 3, system: "windows", user });
  }
  return places;
}

// Native Windows keeps Firefox's own importers for Chromium browsers: they
// unlock passwords with the Windows account key.
const MIGRATOR_KEYS = new Set(["chrome", "chrome-beta", "chrome-dev", "canary", "chromium", "brave", "chromium-edge", "chromium-edge-beta",
  "opera", "opera-gx", "vivaldi", "chromium-360se"]);

async function findWithMigrators() {
  const utils = migrationUtils();
  if (!utils || madeUpHome()) return [];
  const R = utils.resourceTypes;
  const found = [];
  for (const key of utils.availableMigratorKeys) {
    if (!MIGRATOR_KEYS.has(key)) continue;
    let migrator = null;
    try { migrator = await utils.getMigrator(key); } catch {}
    if (!migrator) continue;
    try {
      const profiles = (await migrator.getSourceProfiles()) || [];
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
      if (key === "opera-gx" && (await IOUtils.exists(SOURCES.opera.cookies()))) kinds.unshift("signins");
      if (!kinds.length) continue;
      const name = base ? nameFrom(base) : key;
      found.push({ id: key, name, label: name, logos: [migrator.constructor.brandImage].filter(Boolean), via: "migrator",
        migrator, migratorProfile: profile, profileName: profiles.length > 1 ? profile?.name || "" : "", used, kinds, locked: {} });
    } catch (error) {
      console.error(`Still could not look into ${key}`, error);
    }
  }
  return found;
}

// What a profile has to bring over, and what stays locked with the reason.
function offered(kind, profile, onWindows = false) {
  if (kind === "gecko") {
    return { kinds: [profile.cookies && "signins", profile.places && "bookmarks", profile.places && "history"].filter(Boolean), locked: {} };
  }
  // Chromium encrypts sign-ins and passwords with a key of the system
  // that wrote them; Still does not pretend to read them.
  const reason = onWindows ? localize("Windows encrypts these for its own account, so only Windows can read them.")
    : localize("Encrypted with this computer's keyring, which Still does not unlock.");
  return { kinds: [profile.bookmarks && "bookmarks", profile.history && "history"].filter(Boolean),
    locked: { ...(profile.cookies && { signins: reason }), ...(profile.logins && { passwords: reason }) } };
}

// Every browser with something to bring over, the one used last first.
// Each: { id, name, label, logos, kinds, locked: { kind: reason }, ... }.
export async function findBrowsers() {
  const places = await searchPlaces();
  const hits = [];
  await Promise.all(places.map(async (place) => {
    for (const hit of await scanFor(place.base, place.depth)) hits.push({ ...hit, place });
  }));
  // A folder that is a link to another browser's (Opera keeps one) comes
  // after the real one, so the real name wins.
  for (const hit of hits) hit.link = realPath(hit.dir) !== hit.dir;
  hits.sort((a, b) => a.link - b.link);
  const found = [];
  const seen = new Set();
  for (const { dir, kind, place } of hits) {
    if (kind === "chromium" && IS_WINDOWS) continue; // the migrators cover these
    if (kind === "gecko" && /thunderbird|betterbird|icedove|interlink/i.test(dir)) continue; // mail, not browsers
    const profile = kind === "gecko" ? await geckoProfile(dir) : await chromiumProfile(dir);
    if (!profile) continue;
    const real = realPath(profile.dir);
    if (seen.has(real)) continue;
    const name = nameFrom(dir);
    const onWindows = place.system === "windows" && !IS_WINDOWS;
    const { logos, known } = await logosFor({ name, dir, system: place.system, user: place.user });
    // A Chromium folder counts only when something marks it as a browser;
    // programs built on Chromium keep the same files.
    if (kind === "chromium" && !known) continue;
    seen.add(real);
    const browser = {
      id: `${place.system}-${squash(name)}-${found.length}`, name, label: onWindows ? localize("{name} on Windows", { name }) : name,
      via: kind, profile, profileName: profile.count > 1 ? profile.name : "", used: profile.used, ...offered(kind, profile, onWindows), logos,
      account: onWindows && place.user ? PathUtils.filename(place.user.user) : ""
    };
    if (browser.kinds.length) found.push(browser);
  }
  // With browsers of several Windows accounts, say whose each is.
  const accounts = new Set(found.map((browser) => browser.account).filter(Boolean));
  if (accounts.size > 1) for (const browser of found) if (browser.account) browser.label += ` (${browser.account})`;
  if (IS_WINDOWS) {
    found.push(...(await findWithMigrators()));
    try {
      if (!found.some((browser) => browser.id === "opera-gx") && (await IOUtils.exists(SOURCES.opera.cookies()))) {
        found.push({ id: "opera-gx", name: "Opera GX", label: "Opera GX", logos: ["chrome://browser/content/migration/brands/operagx.png"], via: "still",
          kinds: ["signins", "history"], locked: {}, used: await stamp(SOURCES.opera.cookies()) });
      }
      if (await IOUtils.exists(SOURCES.electron.cookies())) {
        found.push({ id: "electron", name: "Still (Electron)", label: "Still (Electron)", logos: ["resource://still/still-mark.svg"], via: "still",
          kinds: ["signins"], locked: {}, used: await stamp(SOURCES.electron.cookies()) });
      }
    } catch {}
  }
  return found.sort((a, b) => (b.used || 0) - (a.used || 0));
}

// A file or a folder the person chooses in the system's own dialog, or "".
// Through the sandbox nothing else of the computer comes with it.
async function pick(win, { folder = false } = {}) {
  const picker = Cc["@mozilla.org/filepicker;1"].createInstance(Ci.nsIFilePicker);
  picker.init(win.browsingContext, folder ? localize("Choose a profile folder") : localize("Open a bookmarks file"), folder ? picker.modeGetFolder : picker.modeOpen);
  if (!folder) picker.appendFilters(picker.filterHTML);
  const answer = await new Promise((resolve) => picker.open(resolve));
  return answer === picker.returnOK ? picker.file.path : "";
}

// The browser in a chosen folder, as findBrowsers gives them: the folder is a
// profile, or one with profiles in it. null when it is neither.
async function browserIn(dir) {
  let kind = "gecko";
  let profile = await geckoProfile(dir);
  if (!profile && (profile = await chromiumProfile(dir))) kind = "chromium";
  if (!profile) {
    const [places, cookies, bookmarks, history, network, old, logins] = await Promise.all(["places.sqlite", "cookies.sqlite", "Bookmarks", "History", "Network/Cookies", "Cookies", "Login Data"]
      .map((file) => IOUtils.exists(PathUtils.join(dir, ...file.split("/")))));
    if (places || cookies) profile = { dir, places, cookies };
    else if (bookmarks || history) { kind = "chromium"; profile = { dir, bookmarks, history, cookies: network || old, logins }; }
    else return null;
  }
  const name = profile.dir === dir ? PathUtils.filename(dir) : nameFrom(dir);
  return { id: "chosen", name, label: name, via: kind, profile, profileName: profile.count > 1 ? profile.name : "", ...offered(kind, profile) };
}

// Every browser saves its bookmarks as the same kind of file (HTML).
async function importBookmarksFile(path) {
  return { bookmarks: await lazy.BookmarkHTMLUtils.importFromFile(path) };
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
  if (!copy) throw plain(localize("{browser} has no saved sign-ins.", { browser: browser.name }));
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
  if (!copy) throw plain(localize("{browser} has no history or bookmarks.", { browser: browser.name }));
  try {
    return { copy, db: await lazy.Sqlite.openConnection({ path: copy, readOnly: true }) };
  } catch (error) {
    await dropCopy(copy);
    throw plain(localize("Close {browser} first: it locks its history while it runs.", { browser: browser.name }));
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
  const children = [["toolbar_____", localize("Bookmarks toolbar")], ["menu________", localize("Bookmarks menu")], ["unfiled_____", localize("Other bookmarks")], ["mobile______", localize("Mobile bookmarks")]]
    .map(([guid, title]) => ({ type: B.TYPE_FOLDER, title, children: roots.has(guid) ? build(roots.get(guid)) : [] }))
    .filter((folder) => folder.children.length);
  if (!count) return { bookmarks: 0 };
  const folder = await B.insert({ parentGuid: B.unfiledGuid, type: B.TYPE_FOLDER, title: localize("From {browser}", { browser: browser.label || browser.name }) });
  await B.insertTree({ guid: folder.guid, children });
  return { bookmarks: count };
}

// A Chromium profile's Bookmarks file (JSON, read as it is) into one folder,
// "From <browser>", with the bar, other and mobile bookmarks inside.
async function chromiumBookmarks(browser) {
  const B = lazy.PlacesUtils.bookmarks;
  let data;
  try { data = await IOUtils.readJSON(PathUtils.join(browser.profile.dir, "Bookmarks")); } catch { throw plain(localize("{browser} has no bookmarks.", { browser: browser.label })); }
  let count = 0;
  const build = (nodes) => (Array.isArray(nodes) ? nodes : []).map((node) => {
    const dateAdded = chromeTimeToDate(node.date_added) || undefined;
    if (node.type === "folder") return { type: B.TYPE_FOLDER, title: node.name || "", dateAdded, children: build(node.children) };
    if (node.type !== "url" || !/^(https?|ftp|file):/i.test(node.url || "")) return null;
    count++;
    return { url: node.url, title: node.name || "", dateAdded };
  }).filter(Boolean);
  const roots = data?.roots || {};
  const children = [["bookmark_bar", localize("Bookmarks bar")], ["other", localize("Other bookmarks")], ["synced", localize("Mobile bookmarks")]]
    .map(([key, title]) => ({ type: B.TYPE_FOLDER, title, children: build(roots[key]?.children) }))
    .filter((folder) => folder.children.length);
  if (!count) return { bookmarks: 0 };
  const folder = await B.insert({ parentGuid: B.unfiledGuid, type: B.TYPE_FOLDER, title: localize("From {browser}", { browser: browser.label }) });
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
      problems.push(error.plain ? error.message : localize("{thing} could not be read.", { thing: KINDS[kind] }));
    }
  };
  const wanted = kinds.filter((kind) => browser.kinds.includes(kind) && !browser.locked?.[kind]);
  const own = browser.via === "still" || browser.id === "opera-gx" && IS_WINDOWS;
  if (browser.via === "chromium") {
    if (wanted.includes("bookmarks")) await run("bookmarks", () => chromiumBookmarks(browser));
    if (wanted.includes("history")) {
      await run("history", async () => {
        const report = await importHistory(win, { label: browser.label, dir: () => browser.profile.dir });
        return { pages: report.pages, icons: report.icons };
      });
    }
    return { counts, done, problems };
  }
  if (wanted.includes("signins")) {
    await run("signins", async () => {
      const report = browser.via === "gecko" ? await geckoCookies(browser) : await importCookies(win, browser.id === "electron" ? "electron" : "opera");
      if (!report.imported && report.failed) throw plain(localize("Only {browser} itself can open its sign-ins.", { browser: browser.name }));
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
          else problems.push(localize("{thing} could not be read from {browser}.", { thing: KINDS[kind], browser: browser.name }));
        });
        const quantities = utils._importQuantities || {};
        const add = (key, number) => { if (number) counts[key] = (counts[key] || 0) + number; };
        add("bookmarks", quantities.bookmarks);
        add("pages", quantities.history);
        add("passwords", quantities.logins);
        add("cards", quantities.cards);
      } catch (error) {
        console.error(`Still could not import from ${browser.name}`, error);
        problems.push(localize("Close {browser} first, then try again.", { browser: browser.name }));
      }
    }
  }
  return { counts, done, problems };
}

export const StillImport = { importCookies, importHistory, findBrowsers, importFrom, pick, browserIn, importBookmarksFile, showImportWindow, KINDS, SOURCES };

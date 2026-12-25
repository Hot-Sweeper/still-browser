// Still's sync hub. Still for Android pairs with this browser by scanning a
// QR code in Settings, then shares bookmarks, saved logins, site sign-ins
// (cookies) and history with it, both ways. Tabs never sync.
//
// Reachability: a small HTTP server on a loopback port, published to the
// tailnet only through `tailscale serve` (HTTPS with this machine's ts.net
// certificate). A request must come through serve from the owner's own
// tailnet login (the Tailscale-User-Login header serve adds) and, after
// pairing, carry the device's secret. Logins and cookies travel sealed end to
// end with a key only this browser and that phone hold (X25519, HKDF-SHA256,
// AES-GCM), so even the proxy in between never sees them.
//
// Merging: for each device the hub remembers the hash of every record both
// sides last agreed on. A record whose hash differs here changed here; the
// phone sends what changed there. When both changed, the newer edit wins
// (bookmarks, logins) or this browser does (cookies). Agreements are stored
// only once the phone confirms it applied the answer (/v1/ack), so a lost
// reply is simply sent again. History is an append-only feed with a cursor,
// plus a list of removed pages.

import { setTimeout, clearTimeout } from "resource://gre/modules/Timer.sys.mjs";
const COMPUTER = "Still Desktop";
const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  PlacesUtils: "resource://gre/modules/PlacesUtils.sys.mjs",
  StillShared: "resource://still/StillShared.sys.mjs",
  Sqlite: "resource://gre/modules/Sqlite.sys.mjs",
  Subprocess: "resource://gre/modules/Subprocess.sys.mjs",
  StillHost: "resource://still/StillHost.sys.mjs"
});

const PROTOCOL = 1;
const PREF_PORT = "still.sync.port";
const PREF_PUBLIC_PORT = "still.sync.publicPort";
const PREF_NAME = "still.sync.name";
// Checks only: the tailnet login to expect instead of asking tailscale, and
// whether to leave `tailscale serve` alone.
const PREF_TEST_LOGIN = "still.sync.testLogin";
const PREF_NO_SERVE = "still.sync.noServe";
const PAIR_MS = 2 * 60 * 1000;
const ACK_MS = 10 * 60 * 1000;
const MAX_BODY = 64 * 1024 * 1024;
const HISTORY_DAYS = 90;
const HISTORY_BATCH = 1000;
const ROOTS = ["menu________", "toolbar_____", "unfiled_____", "mobile______"];
const encoder = new TextEncoder();
const decoder = new TextDecoder();

// ------------------------------------------------------------- helpers

function b64url(bytes) {
  const view = bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : bytes;
  let text = "";
  for (let i = 0; i < view.length; i += 0x8000) text += String.fromCharCode(...view.subarray(i, i + 0x8000));
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64url(text) {
  const plain = atob(String(text).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(plain.length);
  for (let i = 0; i < plain.length; i++) out[i] = plain.charCodeAt(i);
  return out;
}

const randomToken = (bytes) => b64url(crypto.getRandomValues(new Uint8Array(bytes)));

async function sha256(text) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(text)));
  return [...digest].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function sameText(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// Canonical JSON (sorted keys), so equal records always hash the same.
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().filter((k) => value[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

function binaryString(bytes) {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return text;
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function runTailscale(args) {
  const command = lazy.StillHost.sandboxed ? "tailscale" : await lazy.Subprocess.pathSearch("tailscale");
  const proc = await lazy.StillHost.call({ command, arguments: args, stderr: "stdout" });
  let out = "";
  for (let chunk; (chunk = await proc.stdout.readString());) out += chunk;
  const { exitCode } = await proc.wait();
  return { exitCode, out };
}

// --------------------------------------------------------- HTTP server

class HttpConnection {
  constructor(hub, transport) {
    this.hub = hub;
    this.transport = transport;
    this.input = transport.openInputStream(0, 0, 0).QueryInterface(Ci.nsIAsyncInputStream);
    this.output = transport.openOutputStream(0, 0, 0).QueryInterface(Ci.nsIAsyncOutputStream);
    this.reader = Cc["@mozilla.org/binaryinputstream;1"].createInstance(Ci.nsIBinaryInputStream);
    this.reader.setInputStream(this.input);
    this.buffer = new Uint8Array(0);
    this.request = null;
    this.closed = false;
    this.pendingOut = null;
    this.QueryInterface = ChromeUtils.generateQI(["nsIInputStreamCallback", "nsIOutputStreamCallback"]);
    this.input.asyncWait(this, 0, 0, Services.tm.mainThread);
  }

  onInputStreamReady() {
    if (this.closed || this.answered) return;
    let available = 0;
    try { available = this.input.available(); } catch { this.close(); return; }
    if (!available) { this.close(); return; }
    const bytes = new Uint8Array(this.reader.readByteArray(available));
    const joined = new Uint8Array(this.buffer.length + bytes.length);
    joined.set(this.buffer);
    joined.set(bytes, this.buffer.length);
    this.buffer = joined;
    if (!this.request) {
      let end = -1;
      for (let i = 3; i < this.buffer.length; i++) {
        if (this.buffer[i] === 10 && this.buffer[i - 1] === 13 && this.buffer[i - 2] === 10 && this.buffer[i - 3] === 13) { end = i + 1; break; }
      }
      if (end < 0) {
        if (this.buffer.length > 64 * 1024) { this.answer({ status: 431, body: { error: "Headers too large" } }); return; }
        this.input.asyncWait(this, 0, 0, Services.tm.mainThread);
        return;
      }
      const lines = binaryString(this.buffer.subarray(0, end - 4)).split("\r\n");
      const [method, target] = lines.shift().split(" ");
      const headers = {};
      for (const line of lines) {
        const colon = line.indexOf(":");
        if (colon > 0) headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
      }
      const length = Number(headers["content-length"] || 0);
      if (!(length >= 0) || length > MAX_BODY) { this.answer({ status: 413, body: { error: "Too much at once" } }); return; }
      this.request = { method, target, headers, length };
      this.buffer = this.buffer.subarray(end);
    }
    if (this.buffer.length < this.request.length) {
      this.input.asyncWait(this, 0, 0, Services.tm.mainThread);
      return;
    }
    this.request.body = decoder.decode(this.buffer.subarray(0, this.request.length));
    this.answered = true;
    this.hub.handle(this.request).then((response) => this.answer(response), (error) => {
      if (!(error instanceof HttpError)) console.error("Still sync:", error);
      this.answer({ status: error.status || 500, body: { error: error instanceof HttpError ? error.message : "Something went wrong in Still on the computer." } });
    });
  }

  answer({ status, body, file }) {
    if (this.closed) return;
    if (file) {
      // A file (the phone app) goes out in pieces as the socket takes them.
      this.file = { path: file.path, offset: 0, size: file.size };
      this.pendingOut = encoder.encode(`HTTP/1.1 200 OK\r\nContent-Type: ${file.type}\r\nContent-Length: ${file.size}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n`);
      this.flush();
      return;
    }
    const payload = encoder.encode(JSON.stringify(body));
    const reason = { 200: "OK", 400: "Bad Request", 401: "Unauthorized", 403: "Forbidden", 404: "Not Found", 409: "Conflict", 410: "Gone", 413: "Payload Too Large", 431: "Request Header Fields Too Large", 500: "Internal Server Error" }[status] || "Status";
    const head = encoder.encode(`HTTP/1.1 ${status} ${reason}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: ${payload.length}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n`);
    const all = new Uint8Array(head.length + payload.length);
    all.set(head);
    all.set(payload, head.length);
    this.pendingOut = all;
    this.flush();
  }

  flush() {
    while (this.pendingOut?.length && !this.closed) {
      const piece = this.pendingOut.subarray(0, 0x10000);
      let written;
      try {
        written = this.output.write(binaryString(piece), piece.length);
      } catch (error) {
        if (error.result === Cr.NS_BASE_STREAM_WOULD_BLOCK) { this.output.asyncWait(this, 0, 0, Services.tm.mainThread); return; }
        this.close();
        return;
      }
      this.pendingOut = this.pendingOut.subarray(written);
    }
    if (this.pendingOut?.length || this.closed) return;
    if (this.file && this.file.offset < this.file.size) { this.refill(); return; }
    this.close();
  }

  async refill() {
    if (this.reading) return;
    this.reading = true;
    try {
      const chunk = await IOUtils.read(this.file.path, { offset: this.file.offset, maxBytes: Math.min(1 << 20, this.file.size - this.file.offset) });
      if (!chunk.length) { this.close(); return; }
      this.file.offset += chunk.length;
      this.pendingOut = chunk;
    } catch (error) {
      console.error("Still sync: sending a file", error);
      this.close();
      return;
    } finally {
      this.reading = false;
    }
    this.flush();
  }

  onOutputStreamReady() { this.flush(); }

  close() {
    if (this.closed) return;
    this.closed = true;
    // Closing the streams (as httpd.js does) lets the socket send what is
    // still buffered; closing the transport itself would cut the answer off.
    try { this.input.close(); } catch {}
    try { this.output.close(); } catch {}
  }
}

// -------------------------------------------------------- collections

const bookmarks = {
  name: "bookmarks",
  sealed: false,
  key: (record) => record.guid,

  async read() {
    const P = lazy.PlacesUtils;
    const tree = await P.promiseBookmarksTree(P.bookmarks.rootGuid);
    const map = new Map();
    const walk = (node) => {
      for (const child of node.children || []) {
        if (child.guid === P.bookmarks.tagsGuid) continue;
        const kind = child.type === P.TYPE_X_MOZ_PLACE_CONTAINER ? "folder" : child.type === P.TYPE_X_MOZ_PLACE_SEPARATOR ? "separator" : "bookmark";
        const record = {
          guid: child.guid,
          kind,
          parent: node.guid,
          title: child.title || "",
          modified: Math.floor((child.lastModified || 0) / 1000),
          added: Math.floor((child.dateAdded || 0) / 1000)
        };
        if (kind === "bookmark") record.url = child.uri;
        if (kind === "folder") record.children = (child.children || []).filter((c) => c.guid !== P.bookmarks.tagsGuid).map((c) => c.guid);
        map.set(record.guid, record);
        if (kind === "folder") walk(child);
      }
    };
    walk(tree);
    return map;
  },

  shape: ({ kind, parent, title, url, children }) => ({ kind, parent, title, url, children }),

  incomingWins: (incoming, local) => (incoming.modified || 0) > (local?.modified || 0),

  async apply(changes, local) {
    const B = lazy.PlacesUtils.bookmarks;
    const types = { bookmark: B.TYPE_BOOKMARK, folder: B.TYPE_FOLDER, separator: B.TYPE_SEPARATOR };
    const byGuid = new Map(changes.map((c) => [c.guid, c]));
    const depth = (record, seen = new Set()) => {
      const parent = byGuid.get(record.parent);
      if (!parent || seen.has(parent.guid)) return 0;
      seen.add(parent.guid);
      return 1 + depth(parent, seen);
    };
    const live = changes.filter((c) => !c.deleted).sort((a, b) => depth(a) - depth(b));
    const exists = (guid) => local.has(guid) || ROOTS.includes(guid);
    const failed = [];
    for (const record of live) {
      try {
        if (ROOTS.includes(record.guid)) continue;
        const parentGuid = exists(record.parent) ? record.parent : B.mobileGuid;
        if (local.has(record.guid)) {
          const before = local.get(record.guid);
          const update = { guid: record.guid };
          if (record.kind !== "separator" && before.title !== record.title) update.title = record.title;
          if (record.kind === "bookmark" && before.url !== record.url) update.url = record.url;
          if (before.parent !== parentGuid) Object.assign(update, { parentGuid, index: B.DEFAULT_INDEX });
          if (Object.keys(update).length > 1) await B.update(update);
        } else {
          const item = { guid: record.guid, parentGuid, type: types[record.kind] ?? B.TYPE_BOOKMARK, index: B.DEFAULT_INDEX };
          if (record.added) item.dateAdded = new Date(record.added);
          if (record.kind !== "separator") item.title = record.title || "";
          if (record.kind === "bookmark") item.url = record.url;
          await B.insert(item);
        }
        local.set(record.guid, record);
      } catch (error) {
        failed.push(record.guid);
        console.error("Still sync: bookmark", record.guid, error);
      }
    }
    for (const record of live) {
      if (record.kind !== "folder" || !Array.isArray(record.children)) continue;
      try {
        const kids = record.children.filter((guid) => local.has(guid));
        if (kids.length) await B.reorder(record.guid, kids);
      } catch (error) { console.error("Still sync: order of", record.guid, error); }
    }
    for (const record of changes.filter((c) => c.deleted && !ROOTS.includes(c.guid))) {
      try {
        if (local.has(record.guid)) await B.remove(record.guid);
        local.delete(record.guid);
      } catch (error) { console.error("Still sync: removing bookmark", record.guid, error); }
    }
    return failed;
  }
};

function loginRecord(login) {
  login.QueryInterface(Ci.nsILoginMetaInfo);
  return {
    guid: login.guid,
    origin: login.origin,
    formActionOrigin: login.formActionOrigin || null,
    httpRealm: login.httpRealm || null,
    username: login.username || "",
    password: login.password || "",
    usernameField: login.usernameField || "",
    passwordField: login.passwordField || "",
    created: login.timeCreated,
    modified: login.timePasswordChanged
  };
}

const logins = {
  name: "logins",
  sealed: true,
  key: (record) => record.guid,

  async read() {
    const map = new Map();
    for (const login of await Services.logins.getAllLogins()) {
      if (!/^https?:/.test(login.origin)) continue;
      const record = loginRecord(login);
      map.set(record.guid, Object.assign(record, { native: login }));
    }
    return map;
  },

  shape: ({ origin, formActionOrigin, httpRealm, username, password, usernameField, passwordField }) =>
    ({ origin, formActionOrigin, httpRealm, username, password, usernameField, passwordField }),

  incomingWins: (incoming, local) => (incoming.modified || 0) > (local?.modified || 0),

  async apply(changes, local) {
    const failed = [];
    for (const record of changes) {
      try {
        const before = local.get(record.guid);
        if (record.deleted) {
          if (before) await Services.logins.removeLoginAsync(before.native);
          local.delete(record.guid);
          continue;
        }
        if (!/^https?:/.test(record.origin || "")) throw new Error("not a web login");
        if (before) {
          const bag = Cc["@mozilla.org/hash-property-bag;1"].createInstance(Ci.nsIWritablePropertyBag);
          for (const [key, value] of Object.entries(logins.shape(record))) bag.setProperty(key, value);
          if (record.modified) bag.setProperty("timePasswordChanged", record.modified);
          await Services.logins.modifyLoginAsync(before.native, bag);
        } else {
          const info = Cc["@mozilla.org/login-manager/loginInfo;1"].createInstance(Ci.nsILoginInfo);
          info.init(record.origin, record.formActionOrigin, record.httpRealm, record.username || "", record.password || "", record.usernameField || "", record.passwordField || "");
          info.QueryInterface(Ci.nsILoginMetaInfo);
          info.guid = record.guid;
          if (record.created) info.timeCreated = record.created;
          if (record.modified) info.timePasswordChanged = record.modified;
          await Services.logins.addLoginAsync(info);
        }
        local.set(record.guid, record);
      } catch (error) {
        failed.push(record.guid);
        console.error("Still sync: login", record.guid, error);
      }
    }
    return failed;
  }
};

const cookies = {
  name: "cookies",
  sealed: true,
  key: (record) => `${record.host}\t${record.name}\t${record.path}`,

  async read() {
    const map = new Map();
    const now = Date.now();
    for (const cookie of Services.cookies.cookies) {
      const oa = cookie.originAttributes;
      // The phone has one plain cookie jar: no private windows, containers,
      // first-party isolation or third-party partitions.
      if (oa.privateBrowsingId || oa.userContextId || oa.firstPartyDomain || oa.partitionKey) continue;
      if (!cookie.isSession && cookie.expiry && cookie.expiry < now) continue;
      const record = {
        host: cookie.host,
        name: cookie.name,
        path: cookie.path,
        value: cookie.value,
        secure: cookie.isSecure,
        httpOnly: cookie.isHttpOnly,
        session: cookie.isSession,
        expiry: cookie.isSession ? 0 : cookie.expiry,
        sameSite: cookie.sameSite,
        schemeMap: cookie.schemeMap,
        created: Math.floor(cookie.creationTime / 1000)
      };
      map.set(cookies.key(record), record);
    }
    return map;
  },

  shape: ({ host, name, path, value, secure, httpOnly, session, expiry, sameSite, schemeMap }) =>
    ({ host, name, path, value, secure, httpOnly, session, expiry, sameSite, schemeMap }),

  // A sign-in changed on both sides: this browser's stays.
  incomingWins: () => false,

  async apply(changes, local) {
    const failed = [];
    for (const record of changes) {
      const key = cookies.key(record);
      try {
        if (record.deleted) {
          Services.cookies.remove(record.host, record.name, record.path, {});
          local.delete(key);
          continue;
        }
        const expiry = record.session ? Date.now() + 365 * 86400000 : Number(record.expiry);
        const result = Services.cookies.add(record.host, record.path || "/", record.name, record.value ?? "", !!record.secure, !!record.httpOnly,
          !!record.session, expiry, {}, Number(record.sameSite) || 0, Number(record.schemeMap) || 0, false);
        if (result?.result !== undefined && result.result !== Ci.nsICookieValidation.eOK) throw new Error(`rejected (${result.result})`);
        local.set(key, record);
      } catch (error) {
        failed.push(key);
        console.error("Still sync: cookie", record.host, record.name, error);
      }
    }
    return failed;
  }
};

const COLLECTIONS = [bookmarks, logins, cookies];
// What is kept of a device, its id first.
const DEVICE_TABLES = {
  devices: ["id", "name", "model", "public_key", "secret_hash", "created", "last_seen", "app"],
  agreed: ["device", "collection", "key", "hash"],
  cursors: ["device", "name", "value"]
};

// ---------------------------------------------------------------- hub

class Hub {
  constructor() {
    this.started = null;
    this.server = null;
    this.port = 0;
    this.pairings = new Map();
    this.pendingAcks = new Map();
    this.recording = Promise.resolve();
    this.keys = new Map();
    this.listeners = new Set();
    this.queue = Promise.resolve();
    this.serving = false;
  }

  // ---- lifecycle

  start() {
    this.started ||= this.#start().catch((error) => { this.started = null; throw error; });
    return this.started;
  }

  async #start() {
    this.dir = PathUtils.join(PathUtils.profileDir, "still-sync");
    await IOUtils.makeDirectory(this.dir, { createAncestors: true, permissions: 0o700 });
    this.db = await lazy.Sqlite.openConnection({ path: PathUtils.join(this.dir, "sync.sqlite") });
    await this.db.executeTransaction(async () => {
      await this.db.execute("CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY, name TEXT, model TEXT, public_key TEXT, secret_hash TEXT, created INTEGER, last_seen INTEGER)");
      await this.db.execute("CREATE TABLE IF NOT EXISTS agreed (device TEXT, collection TEXT, key TEXT, hash TEXT, PRIMARY KEY (device, collection, key)) WITHOUT ROWID");
      await this.db.execute("CREATE TABLE IF NOT EXISTS cursors (device TEXT, name TEXT, value INTEGER, PRIMARY KEY (device, name)) WITHOUT ROWID");
      await this.db.execute("CREATE TABLE IF NOT EXISTS visit_device (url TEXT, visit_date INTEGER, device TEXT, PRIMARY KEY (url, visit_date)) WITHOUT ROWID");
      await this.db.execute("CREATE INDEX IF NOT EXISTS visit_device_date ON visit_device (visit_date)");
      await this.db.execute("CREATE TABLE IF NOT EXISTS history_removed (id INTEGER PRIMARY KEY AUTOINCREMENT, url TEXT, at INTEGER)");
    });
    // Which Still each phone runs (added later, so older databases gain the column).
    const columns = await this.db.execute("PRAGMA table_info(devices)");
    if (!columns.some((row) => row.getResultByName("name") === "app")) await this.db.execute("ALTER TABLE devices ADD COLUMN app TEXT");
    lazy.Sqlite.shutdown.addBlocker("Still sync: closing its database", () => this.db.close());
    this.identity = await this.#loadIdentity();
    if (await IOUtils.exists(this.homeFile)) {
      const home = await IOUtils.readJSON(this.homeFile);
      if (home.leaving) this.leaving = home;
      else this.home = home;
      // Still closed before a Disconnect was over: Home is told now.
      this.homeTimer = setTimeout(() => home.leaving ? this.finishLeaving() : this.syncHome(), 15000);
    }
    this.onHistoryRemoved = (events) => { this.recording = this.recording.then(() => this.#recordRemovals(events)).catch(console.error); };
    PlacesObservers.addListener(["page-removed", "history-cleared"], this.onHistoryRemoved);
    Services.obs.addObserver(this, "quit-application-granted");
    if ((await this.#devices()).length) await this.#listen();
  }

  observe(subject, topic) {
    if (topic === "quit-application-granted") {
      this.quitting = true;
      clearTimeout(this.homeTimer);
      try { this.server?.close(); } catch {}
      this.server = null;
    }
  }

  async #loadIdentity() {
    const file = PathUtils.join(this.dir, "identity.json");
    try {
      return await IOUtils.readJSON(file);
    } catch {}
    const pair = await crypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"]);
    const identity = {
      created: Date.now(),
      publicKey: b64url(await crypto.subtle.exportKey("raw", pair.publicKey)),
      privateKey: await crypto.subtle.exportKey("jwk", pair.privateKey)
    };
    await IOUtils.writeJSON(file, identity, { mode: "create" });
    try { await IOUtils.setPermissions(file, 0o600); } catch {}
    return identity;
  }

  async #listen() {
    if (this.server) return;
    const server = Cc["@mozilla.org/network/server-socket;1"].createInstance(Ci.nsIServerSocket);
    let port = Services.prefs.getIntPref(PREF_PORT, 0);
    try {
      server.initSpecialConnection(port || -1, Ci.nsIServerSocket.LoopbackOnly, -1);
    } catch {
      server.initSpecialConnection(-1, Ci.nsIServerSocket.LoopbackOnly, -1);
    }
    if (server.port !== port) Services.prefs.setIntPref(PREF_PORT, server.port);
    server.asyncListen({
      QueryInterface: ChromeUtils.generateQI(["nsIServerSocketListener"]),
      onSocketAccepted: (socket, transport) => new HttpConnection(this, transport),
      onStopListening: () => {}
    });
    this.server = server;
    this.port = server.port;
    await this.#serve(true);
  }

  async #stopListening() {
    try { this.server?.close(); } catch {}
    this.server = null;
    await this.#serve(false);
  }

  get publicPort() { return Services.prefs.getIntPref(PREF_PUBLIC_PORT, 7443); }

  // Publishes the loopback port to the tailnet (and only the tailnet).
  async #serve(on) {
    if (Services.prefs.getBoolPref(PREF_NO_SERVE, false)) { this.serving = on; return; }
    const target = `http://127.0.0.1:${this.port}`;
    const { exitCode, out } = on
      ? await runTailscale(["serve", "--bg", `--https=${this.publicPort}`, target])
      : await runTailscale(["serve", `--https=${this.publicPort}`, "off"]);
    if (exitCode !== 0 && on) throw new Error(`tailscale serve failed: ${out.trim()}`);
    this.serving = on && exitCode === 0;
  }

  async #tailnet() {
    if (this.tailnetInfo && Date.now() - this.tailnetInfo.at < 60000) return this.tailnetInfo;
    const testLogin = Services.prefs.getStringPref(PREF_TEST_LOGIN, "");
    if (testLogin) return (this.tailnetInfo = { at: Date.now(), login: testLogin, host: "localhost" });
    const { exitCode, out } = await runTailscale(["status", "--json"]);
    if (exitCode !== 0) throw new HttpError(503, "Tailscale is not running on the computer.");
    const status = JSON.parse(out);
    const self = status.Self || {};
    const login = status.User?.[self.UserID]?.LoginName;
    const host = String(self.DNSName || "").replace(/\.$/, "");
    if (!login || !host) throw new HttpError(503, "Tailscale on the computer is not signed in.");
    const peers = Object.values(status.Peer || {}).filter((peer) => peer.UserID === self.UserID)
      .map((peer) => String(peer.DNSName || "").replace(/\.$/, "").toLowerCase());
    return (this.tailnetInfo = { at: Date.now(), login, host, peers });
  }

  get name() {
    const fallback = (() => { try { return Services.dns.myHostName; } catch { return "Computer"; } })();
    return Services.prefs.getStringPref(PREF_NAME, "") || fallback;
  }

  // A second computer joins the same home as the phone. One home per
  // profile, no chains of hubs, no browser sessions in the desktop feed.
  get homeFile() { return PathUtils.join(this.dir, "home.json"); }

  homeRequest(url, options) { return fetch(url, options); }

  async postHome(peer, path, body) {
    const headers = { "Content-Type": "application/json" };
    if (peer.token) {
      const token = Cc["@mozilla.org/security/sdr;1"].getService(Ci.nsISecretDecoderRing).decryptString(peer.token);
      headers.Authorization = `Bearer ${peer.id}.${token}`;
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 60000);
    try {
      const response = await this.homeRequest(`https://${peer.host}:${peer.port}/v1/${path}`, {
        method: "POST", credentials: "omit", redirect: "error", cache: "no-store",
        headers, body: JSON.stringify(body), signal: controller.signal
      });
      if (!response.ok) throw new HttpError(response.status, "Home could not complete the request");
      return await response.json();
    } finally { clearTimeout(timeout); }
  }

  async joinHome(address, code) {
    await this.start();
    this.#tellHome(await this.#forgetHome());
    for (const [key, p] of this.pairings) if (p.expires <= Date.now()) this.pairings.delete(key);
    if ((await this.#devices()).length || this.joining || this.home || this.pairings.size) throw new Error("Already paired");
    const { host: own, peers } = await this.#tailnet();
    const [host, rawPort] = address.trim().toLowerCase().split(":");
    const port = Number(rawPort || 7443);
    if (!/^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net(:\d+)?$/.test(address.trim().toLowerCase()) ||
        host === own || !peers?.includes(host) || !Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error("Choose another computer on your own tailnet");
    }
    if (!/^[A-Z2-9]{4}-?[A-Z2-9]{4}$/i.test(code)) throw new Error("Check the connection code");
    if (this.joining || this.home) throw new Error("Already paired");
    this.joining = true;
    try {
      const answer = await this.postHome({ host, port }, "pair", {
        code, name: this.name, model: COMPUTER, publicKey: this.identity.publicKey
      });
      if (!answer.computer || answer.protocol !== PROTOCOL || fromB64url(answer.desktop.publicKey).length !== 32) {
        throw new Error("Update Still at Home first");
      }
      const peer = { host, port, name: answer.desktop.name, id: answer.device, publicKey: answer.desktop.publicKey,
        token: Cc["@mozilla.org/security/sdr;1"].getService(Ci.nsISecretDecoderRing).encryptString(answer.secret) };
      await this.#beginHistory(peer.id);
      await IOUtils.writeJSON(this.homeFile, peer, { mode: "create", permissions: 0o600 });
      this.home = peer;
    } finally { this.joining = false; }
    await this.syncHome();
  }

  // Disconnected here at once. Home forgets its side as soon as it is told, so
  // it hears of it when Undo is over (finishLeaving), and until then
  // returnHome takes the same pairing up again.
  async leaveHome() {
    await this.start();
    const peer = this.home;
    if (!peer || this.syncing) return false;
    clearTimeout(this.homeTimer);
    this.home = null;
    this.leaving = peer;
    this.homeProblem = "";
    await this.#writeHome({ ...peer, leaving: true });
    this.#notify({ type: "home" });
    return true;
  }

  async returnHome() {
    const peer = this.leaving;
    if (!peer) return false;
    this.leaving = null;
    const { leaving, ...home } = peer;
    this.home = home;
    await this.#writeHome(home);
    this.syncHome();
    return true;
  }

  // false: Home could not be told and still lists this computer.
  async finishLeaving() { return this.#tellHome(await this.#forgetHome()); }

  async #forgetHome() {
    const peer = this.leaving;
    if (!peer) return null;
    this.leaving = null;
    await IOUtils.remove(this.homeFile, { ignoreAbsent: true });
    this.keys.delete(peer.id);
    for (const table of ["agreed", "cursors"]) await this.db.execute(`DELETE FROM ${table} WHERE device = :id`, { id: peer.id });
    return peer;
  }

  async #tellHome(peer) {
    try { if (peer) await this.postHome(peer, "unpair", {}); } catch { return false; }
    return true;
  }

  #writeHome(peer) { return IOUtils.writeJSON(this.homeFile, peer, { tmpPath: this.homeFile + ".tmp", permissions: 0o600 }); }

  async syncHome() {
    await this.start();
    const peer = this.home;
    if (!peer || this.syncing) return;
    clearTimeout(this.homeTimer);
    this.syncing = true;
    this.#notify({ type: "home" });
    let more = false;
    try {
      more = await this.#exchange(peer);
      peer.lastSeen = Date.now();
      await this.#writeHome(peer);
      this.homeProblem = "";
    } catch (error) {
      this.homeProblem = error.status === 401 ? "Pair again to reconnect" :
        error.status === 409 ? "Some changes need another sync" : "Could not sync. Check that Still and Tailscale are running on both computers.";
    } finally {
      this.syncing = false;
      this.#notify({ type: "home" });
      if (this.home && !this.quitting && !this.homeProblem?.startsWith("Pair again")) {
        this.homeTimer = setTimeout(() => this.syncHome(), more ? 1500 : 120000);
      }
    }
  }

  async #exchange(peer) {
    const body = { protocol: PROTOCOL };
    const snapshots = [];
    for (const collection of [bookmarks, logins]) {
      const name = collection.name;
      const local = await collection.read();
      const agreed = await this.#agreed(peer.id, name);
      const hashes = new Map();
      const changes = [];
      for (const [guid, record] of local) {
        const hash = await sha256(canonical(collection.shape(record)));
        hashes.set(guid, hash);
        if (hash !== agreed.get(guid)) {
          const { native, ...plain } = record;
          changes.push(plain);
        }
      }
      for (const guid of agreed.keys()) if (!local.has(guid)) changes.push({ guid, deleted: true });
      body[name] = collection.sealed ? { sealed: await this.#seal(peer, name, { changes }) } : { changes };
      snapshots.push({ collection, hashes, agreed });
    }
    const history = await this.#syncHistory(peer, {});
    body.history = history.answer;
    const answer = await this.postHome(peer, "sync", body);
    if (answer.protocol !== PROTOCOL || !answer.syncId || answer.cookies) throw new Error("Unexpected sync response");
    const updates = [];
    for (const { collection, hashes, agreed } of snapshots) {
      const name = collection.name;
      const part = answer[name];
      const { changes } = collection.sealed ? await this.#open(peer, name, part.sealed) : part;
      if (answer.failures?.[name]) throw new HttpError(409, "Remote conflict");
      if (!changes.length) { updates.push([name, hashes, agreed]); continue; }
      const current = await collection.read();
      // Never overwrite an edit made while the network request was in flight.
      for (const { guid } of changes) {
        const value = current.get(guid);
        if ((value && await sha256(canonical(collection.shape(value)))) !== hashes.get(guid)) throw new HttpError(409, "Edited locally");
      }
      if ((await collection.apply(changes, current)).length) throw new HttpError(409, "Local conflict");
      const fresh = await collection.read();
      for (const { guid } of changes) {
        if (fresh.has(guid)) hashes.set(guid, await sha256(canonical(collection.shape(fresh.get(guid)))));
        else hashes.delete(guid);
      }
      updates.push([name, hashes, agreed]);
    }
    await this.#receiveHistory(peer, answer.history);
    await this.postHome(peer, "ack", { syncId: answer.syncId });
    await this.db.executeTransaction(async () => {
      for (const [collection, hashes, agreed] of updates) {
        for (const key of agreed.keys()) if (!hashes.has(key)) {
          await this.db.executeCached("DELETE FROM agreed WHERE device = :id AND collection = :collection AND key = :key", { id: peer.id, collection, key });
        }
        for (const [key, hash] of hashes) if (hash !== agreed.get(key)) {
          await this.db.executeCached("INSERT OR REPLACE INTO agreed VALUES (:id,:collection,:key,:hash)", { id: peer.id, collection, key, hash });
        }
      }
      for (const [name, value] of Object.entries(history.cursors)) {
        await this.db.executeCached("INSERT OR REPLACE INTO cursors VALUES (:id,:name,:value)", { id: peer.id, name, value });
      }
    });
    return body.history.more || answer.history.more;
  }

  async #beginHistory(id) {
    // Deletions from before pairing must never erase the other profile.
    await this.db.execute("INSERT OR REPLACE INTO cursors SELECT :id, 'historyRemoved', COALESCE(MAX(id),0) FROM history_removed", { id });
  }

  // ---- settings API

  addListener(listener) { this.listeners.add(listener); return () => this.listeners.delete(listener); }

  #notify(event) {
    for (const listener of [...this.listeners]) {
      try { listener(event); } catch (error) { console.error(error); }
    }
  }

  async status() {
    await this.start();
    const devices = await this.#devices();
    return {
      serving: this.serving,
      home: this.home ? { name: this.home.name, lastSeen: this.home.lastSeen, syncing: Boolean(this.syncing), problem: this.homeProblem || "" } : null,
      devices: devices.map(({ id, name, model, created, lastSeen, app }) => ({ id, name, model, created, lastSeen, app }))
    };
  }

  // A one-time code in a QR code, valid two minutes. A code handed over by an
  // agent may live up to ten, since someone has to read it and type it.
  async beginPairing({ lifetime = PAIR_MS } = {}) {
    await this.start();
    if (this.home || this.joining) throw new Error("Connect a device at Home");
    this.#tellHome(await this.#forgetHome());
    const { host } = await this.#tailnet();
    await this.#listen();
    for (const [code, entry] of this.pairings) if (entry.expires < Date.now()) this.pairings.delete(code);
    const code = randomToken(16);
    const expires = Date.now() + Math.min(Math.max(lifetime, PAIR_MS), 10 * 60 * 1000);
    // A short code to type instead of scanning: 8 letters and digits that
    // cannot be mistaken for each other (40 bits, two minutes, once).
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    const short = [...crypto.getRandomValues(new Uint8Array(8))].map((b) => alphabet[b % 32]).join("");
    this.pairings.set(code, { expires, short });
    const params = new URLSearchParams({ h: host, p: String(this.publicPort), c: code, k: this.identity.publicKey, n: this.name, v: String(PROTOCOL) });
    return { uri: `still-pair:?${params}`, code, short: `${short.slice(0, 4)}-${short.slice(4)}`, expires, host, port: this.publicPort, name: this.name };
  }

  async endPairing(code) {
    this.pairings.delete(code);
    if (!this.pairings.size && !(await this.#devices()).length) await this.#stopListening();
  }

  // Refused from this moment on, as a lost phone must be. Answers what restore
  // needs to take it back: its key and what both sides had agreed on.
  async revoke(id) {
    await this.start();
    const kept = {};
    await this.db.executeTransaction(async () => {
      for (const [table, columns] of Object.entries(DEVICE_TABLES)) {
        const rows = await this.db.execute(`SELECT * FROM ${table} WHERE ${columns[0]} = :id`, { id });
        kept[table] = rows.map((row) => Object.fromEntries(columns.map((name) => [name, row.getResultByName(name)])));
        await this.db.execute(`DELETE FROM ${table} WHERE ${columns[0]} = :id`, { id });
      }
    });
    this.keys.delete(id);
    if (!(await this.#devices()).length && !this.pairings.size) await this.#stopListening();
    this.#notify({ type: "revoked", id });
    return kept;
  }

  async restore(kept) {
    // One home per profile: a computer that joined one meanwhile has no devices.
    if (this.home || this.joining) return false;
    await this.db.executeTransaction(async () => {
      for (const [table, columns] of Object.entries(DEVICE_TABLES)) for (const row of kept[table])
        await this.db.executeCached(`INSERT OR REPLACE INTO ${table} (${columns}) VALUES (${columns.map((name) => ":" + name)})`, row);
    });
    this.#notify({ type: "restored" });
    await this.#listen();
    return true;
  }

  // Which device each history entry was last opened on, for the History
  // panel's glyphs: url -> { name, model } for entries from a phone.
  async visitDevices(entries) {
    await this.start();
    const out = new Map();
    if (!entries.length) return out;
    const devices = new Map((await this.#devices()).map((d) => [d.id, d]));
    if (this.home) devices.set(this.home.id, { name: this.home.name, model: COMPUTER });
    for (const { url, date } of entries) {
      const rows = await this.db.executeCached("SELECT device FROM visit_device WHERE url = :url AND visit_date = :date", { url, date });
      const device = rows.length ? rows[0].getResultByName("device") : null;
      if (device) out.set(url, devices.get(device) ? { name: devices.get(device).name, model: devices.get(device).model } : { name: "Phone", model: "" });
    }
    return out;
  }

  // ---- requests

  async handle(request) {
    await this.start();
    const url = new URL(request.target, "http://still.invalid");
    const { login } = await this.#tailnet();
    // Every request comes through `tailscale serve`, which names the tailnet
    // user it came from. Anything else (another program on this computer
    // talking to the loopback port directly, or someone else's device) stops.
    if (!sameText(request.headers["tailscale-user-login"] || "", login)) {
      throw new HttpError(403, "Only your own devices on your tailnet can reach Still.");
    }
    const json = () => {
      try { return JSON.parse(request.body || "{}"); } catch { throw new HttpError(400, "Not JSON"); }
    };
    if (request.method === "GET" && url.pathname === "/v1/hello") return { status: 200, body: { still: true, protocol: PROTOCOL, name: this.name } };
    if (request.method === "POST" && url.pathname === "/v1/pair") return { status: 200, body: await this.#pair(json()) };
    const device = await this.#authenticate(request.headers.authorization, request.headers["still-app"]);
    if (request.method === "POST" && url.pathname === "/v1/sync") return { status: 200, body: await this.#serial(() => this.#sync(device, json())) };
    if (request.method === "POST" && url.pathname === "/v1/ack") return { status: 200, body: await this.#serial(() => this.#ack(device, json())) };
    if (request.method === "GET" && url.pathname === "/v1/app") {
      const { path, ...release } = await this.#release();
      // The way back, when `publish --rollback` prepared one above this build.
      const back = await this.#release("still-back");
      if (back.available && release.available && back.versionCode > release.versionCode) {
        const { path: backPath, available, ...rest } = back;
        release.back = rest;
      }
      return { status: 200, body: release };
    }
    // What's new for the published build (whatsnew.json and its pictures, from publish).
    if (request.method === "GET" && url.pathname === "/v1/app/whatsnew") {
      try {
        return { status: 200, body: JSON.parse(await IOUtils.readUTF8(PathUtils.join(this.#appDir(), "whatsnew", "whatsnew.json"))) };
      } catch {
        throw new HttpError(404, "No What's new for this build.");
      }
    }
    if (request.method === "GET" && url.pathname.startsWith("/v1/app/whatsnew/")) {
      const name = decodeURIComponent(url.pathname.slice("/v1/app/whatsnew/".length));
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) || name === "whatsnew.json") throw new HttpError(404, "Not here.");
      const path = PathUtils.join(this.#appDir(), "whatsnew", name);
      let size;
      try { ({ size } = await IOUtils.stat(path)); } catch { throw new HttpError(404, "Not here."); }
      const types = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", mp4: "video/mp4", webm: "video/webm" };
      return { status: 200, file: { path, size, type: types[name.split(".").pop().toLowerCase()] || "application/octet-stream" } };
    }
    if (request.method === "GET" && url.pathname === "/v1/app-back.apk") {
      const back = await this.#release("still-back");
      if (!back.available) throw new HttpError(404, "No way back prepared.");
      return { status: 200, file: { path: back.path, size: back.size, type: "application/vnd.android.package-archive" } };
    }
    if (request.method === "GET" && url.pathname === "/v1/app.apk") {
      const release = await this.#release();
      if (!release.available) throw new HttpError(404, "No phone app here yet.");
      return { status: 200, file: { path: release.path, size: release.size, type: "application/vnd.android.package-archive" } };
    }
    if (request.method === "POST" && url.pathname === "/v1/report") return { status: 200, body: await this.#report(device, json()) };
    if (request.method === "POST" && url.pathname === "/v1/icons") return { status: 200, body: await this.#icons(json()) };
    if (request.method === "GET" && url.pathname === "/v1/search/config") return { status: 200, body: await this.#searchConfig() };
    if (request.method === "POST" && url.pathname === "/v1/unpair") {
      await this.revoke(device.id);
      return { status: 200, body: { ok: true } };
    }
    throw new HttpError(404, "Unknown request");
  }

  // The newest phone app this computer has (put there by `npm run
  // android:publish`), so paired phones update over the tailnet.
  #appDir() {
    return Services.prefs.getStringPref("still.sync.appDir", "") || PathUtils.join(PathUtils.parent(PathUtils.profileDir), "android");
  }

  async #release(name = "still") {
    const dir = this.#appDir();
    try {
      const manifest = JSON.parse(await IOUtils.readUTF8(PathUtils.join(dir, `${name}.json`)));
      const path = PathUtils.join(dir, `${name}.apk`);
      const { size } = await IOUtils.stat(path);
      return { available: true, versionCode: manifest.versionCode, versionName: manifest.versionName, sha256: manifest.sha256, whatsNew: manifest.whatsNew || "", size, path };
    } catch {
      return { available: false };
    }
  }

  // Crash and freeze reports from a phone, kept as text files next to the
  // sync database so they can be read and fixed (the latest 40 stay).
  async #report(device, { reports = [] }) {
    const dir = PathUtils.join(this.dir, "reports");
    await IOUtils.makeDirectory(dir, { createAncestors: true, permissions: 0o700 });
    let saved = 0;
    for (const report of (Array.isArray(reports) ? reports : []).slice(0, 20)) {
      const name = String(report?.name || Date.now()).replace(/[^\w.-]/g, "_").slice(0, 80);
      const who = String(device.name || "phone").replace(/[^\w.-]/g, "_").slice(0, 40);
      await IOUtils.writeUTF8(PathUtils.join(dir, `${who}-${name}`), String(report?.text || "").slice(0, 100000));
      saved++;
    }
    const children = (await IOUtils.getChildren(dir)).sort();
    for (const old of children.slice(0, Math.max(0, children.length - 40))) await IOUtils.remove(old).catch(() => {});
    return { saved };
  }

  // Site icons the computer already has, so the phone shows the same ones.
  // Pages it never saw fall back to the site's root; SVG icons stay out
  // (the phone draws its letter instead).
  async #icons({ urls = [], size = 64 }) {
    const icons = {};
    const want = Math.min(Math.max(Number(size) | 0, 16), 256);
    for (const url of (Array.isArray(urls) ? urls : []).slice(0, 60)) {
      if (typeof url !== "string" || !/^https?:/i.test(url)) continue;
      let favicon = null;
      for (const page of new Set([url, URL.parse(url)?.origin + "/"])) {
        try { favicon = await lazy.PlacesUtils.favicons.getFaviconForPage(Services.io.newURI(page), want); } catch {}
        if (favicon?.rawData?.length) break;
      }
      if (!favicon?.rawData?.length || /svg/i.test(favicon.mimeType || "")) continue;
      icons[url] = { type: favicon.mimeType, data: b64url(new Uint8Array(favicon.rawData)) };
    }
    return { icons };
  }

  // The phone searches by itself; from here it takes only the engines added
  // in Settings and the address of the model that writes summaries
  // (GridAPI, or the one set here), and keeps them for when this computer is off.
  async #searchConfig() {
    const shared = lazy.StillShared;
    const choice = Services.prefs.getStringPref("still.search.ai", "").trim();
    let aiEndpoint = "";
    if (choice !== "off") aiEndpoint = /^https?:\/\//.test(choice) ? choice : await shared.gridApiServer().catch(() => "");
    const engines = (shared.searchEngines || [])
      .filter((engine) => engine.id !== "searxng")
      .map(({ id, name, url, custom }) => ({ id, name, url: url || "", custom: Boolean(custom) }));
    return { engine: shared.searchEngine?.().id || "still", aiEndpoint: aiEndpoint ? aiEndpoint.replace(/\/*$/, "/") : "", engines };
  }

  #serial(task) {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => {});
    return run;
  }

  async #devices() {
    const rows = await this.db.execute("SELECT * FROM devices ORDER BY created");
    return rows.map((row) => ({
      id: row.getResultByName("id"),
      name: row.getResultByName("name"),
      model: row.getResultByName("model"),
      publicKey: row.getResultByName("public_key"),
      secretHash: row.getResultByName("secret_hash"),
      created: row.getResultByName("created"),
      lastSeen: row.getResultByName("last_seen"),
      app: row.getResultByName("app")
    }));
  }

  async #pair(body) {
    let code = typeof body.code === "string" ? body.code : "";
    let entry = this.pairings.get(code);
    if (!entry && code) {
      const typed = code.toUpperCase().replace(/[^A-Z0-9]/g, "");
      for (const [key, value] of this.pairings) if (value.short && sameText(value.short, typed)) { code = key; entry = value; break; }
    }
    if (!entry || entry.expires < Date.now()) {
      if (entry) this.pairings.delete(code);
      // Guessing short codes gets nowhere: a few wrong tries end them all.
      this.failedPairs = (this.failedPairs || 0) + 1;
      if (this.failedPairs >= 8) { this.pairings.clear(); this.failedPairs = 0; }
      throw new HttpError(410, "That code is wrong or has run out. Show a new one in Still's Settings on the computer.");
    }
    body.code = code;
    this.failedPairs = 0;
    let publicKey;
    try { publicKey = fromB64url(body.publicKey); } catch {}
    if (!publicKey || publicKey.length !== 32) throw new HttpError(400, "The phone's key is missing");
    this.pairings.delete(body.code);
    const id = randomToken(12);
    const secret = randomToken(32);
    const device = {
      id,
      name: String(body.name || "Phone").slice(0, 80),
      model: String(body.model || "").slice(0, 80),
      publicKey: b64url(publicKey),
      created: Date.now()
    };
    await this.db.execute(
      "INSERT INTO devices (id, name, model, public_key, secret_hash, created, last_seen) VALUES (:id, :name, :model, :publicKey, :hash, :created, :created)",
      { ...device, hash: await sha256(secret) });
    if (device.model === COMPUTER) await this.#beginHistory(id);
    this.#notify({ type: "paired", device: { id, name: device.name, model: device.model } });
    return { device: id, secret, computer: device.model === COMPUTER, protocol: PROTOCOL, desktop: { name: this.name, publicKey: this.identity.publicKey } };
  }

  async #authenticate(header, app = null) {
    const match = /^Bearer ([\w-]+)\.([\w-]+)$/.exec(header || "");
    if (!match) throw new HttpError(401, "This phone is not paired.");
    const device = (await this.#devices()).find((d) => d.id === match[1]);
    if (!device || !sameText(await sha256(match[2]), device.secretHash)) throw new HttpError(401, "This phone is no longer paired. Pair it again in Still's Settings.");
    const version = typeof app === "string" && /^[\w .()-]{1,40}$/.test(app) ? app : null;
    await this.db.execute("UPDATE devices SET last_seen = :now, app = COALESCE(:app, app) WHERE id = :id", { now: Date.now(), app: version, id: device.id });
    return device;
  }

  // ---- end-to-end sealing

  async #key(device) {
    if (this.keys.has(device.id)) return this.keys.get(device.id);
    const own = await crypto.subtle.importKey("jwk", this.identity.privateKey, { name: "X25519" }, false, ["deriveBits"]);
    const theirs = await crypto.subtle.importKey("raw", fromB64url(device.publicKey), { name: "X25519" }, false, []);
    const shared = await crypto.subtle.deriveBits({ name: "X25519", public: theirs }, own, 256);
    const base = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
    const key = await crypto.subtle.deriveKey(
      { name: "HKDF", hash: "SHA-256", salt: encoder.encode("still-sync-v1"), info: encoder.encode(device.id) },
      base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    this.keys.set(device.id, key);
    return key;
  }

  async #seal(device, collection, value) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: encoder.encode(collection) }, await this.#key(device), encoder.encode(JSON.stringify(value)));
    return `${b64url(iv)}.${b64url(data)}`;
  }

  async #open(device, collection, sealed) {
    const [iv, data] = String(sealed).split(".");
    try {
      const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64url(iv), additionalData: encoder.encode(collection) }, await this.#key(device), fromB64url(data));
      return JSON.parse(decoder.decode(plain));
    } catch {
      throw new HttpError(400, `Could not open the phone's ${collection}. Pair the phone again.`);
    }
  }

  // ---- sync

  async #agreed(deviceId, collection) {
    const rows = await this.db.execute("SELECT key, hash FROM agreed WHERE device = :deviceId AND collection = :collection", { deviceId, collection });
    return new Map(rows.map((row) => [row.getResultByName("key"), row.getResultByName("hash")]));
  }

  async #cursor(deviceId, name) {
    const rows = await this.db.execute("SELECT value FROM cursors WHERE device = :deviceId AND name = :name", { deviceId, name });
    return rows.length ? rows[0].getResultByName("value") : 0;
  }

  async #sync(device, body) {
    if (body.protocol !== PROTOCOL) throw new HttpError(409, "Still on the phone and on the computer need the same version. Update the older one.");
    const answer = { protocol: PROTOCOL, name: this.name };
    const updates = [];
    const failures = {};
    for (const collection of COLLECTIONS) {
      if (device.model === COMPUTER && collection === cookies) continue;
      const part = body[collection.name] || {};
      const incoming = collection.sealed
        ? (part.sealed ? (await this.#open(device, collection.name, part.sealed)).changes : [])
        : part.changes || [];
      if (!Array.isArray(incoming)) throw new HttpError(400, `${collection.name} must be a list`);
      const local = await collection.read();
      const agreed = await this.#agreed(device.id, collection.name);
      const hashOf = async (record) => (record ? sha256(canonical(collection.shape(record))) : null);

      // The same login saved independently has a different Firefox GUID.
      // Keep native IDs intact. Only translate IDs on this device's wire.
      const aliases = new Map();
      if (device.model === COMPUTER && collection === logins) {
        const ids = await this.#agreed(device.id, "login-ids");
        for (const [theirs, ours] of ids) aliases.set(ours, theirs);
        const identity = (r) => JSON.stringify([r.origin, r.httpRealm || null, r.formActionOrigin || null, r.username]);
        const known = new Map([...local.values()].map((record) => [identity(record), record.guid]));
        for (const record of incoming) {
          const theirs = record.guid;
          if (!ids.has(theirs) && !record.deleted && !local.has(theirs)) {
            const ours = known.get(identity(record));
            if (ours && !aliases.has(ours)) {
              ids.set(theirs, ours);
              aliases.set(ours, theirs);
              updates.push(["login-ids", theirs, ours]);
            }
          }
          if (ids.has(theirs)) record.guid = ids.get(theirs);
        }
      }

      // Their changes, unless this side changed the same record and wins.
      const accepted = [];
      const settled = new Map();
      for (const record of incoming) {
        const key = collection.key(record);
        const current = local.get(key);
        const currentHash = await hashOf(current);
        const theirHash = record.deleted ? null : await hashOf(record);
        if (currentHash === theirHash) { settled.set(key, theirHash); continue; }
        const changedHere = currentHash !== (agreed.get(key) ?? null);
        if (changedHere && !(record.deleted ? false : collection.incomingWins(record, current))) continue;
        accepted.push(record);
        settled.set(key, theirHash);
      }
      const failed = accepted.length ? await collection.apply(accepted, local) : [];
      for (const key of failed) settled.delete(key);
      if (failed.length) failures[collection.name] = failed.length;

      // Ours: everything whose hash differs from what was agreed.
      const fresh = accepted.length ? await collection.read() : local;
      const outgoing = [];
      for (const key of new Set([...fresh.keys(), ...agreed.keys()])) {
        if (settled.has(key)) { updates.push([collection.name, key, settled.get(key)]); continue; }
        const record = fresh.get(key);
        const hash = await hashOf(record);
        if (hash === (agreed.get(key) ?? null)) continue;
        if (record) {
          const { native, ...plain } = record;
          outgoing.push(plain);
        } else {
          outgoing.push(collection.name === "cookies" ? { ...Object.fromEntries(key.split("\t").map((v, i) => [["host", "name", "path"][i], v])), deleted: true } : { guid: key, deleted: true });
        }
        updates.push([collection.name, key, hash]);
      }
      for (const record of outgoing) if (aliases.has(record.guid)) record.guid = aliases.get(record.guid);
      answer[collection.name] = collection.sealed ? { sealed: await this.#seal(device, collection.name, { changes: outgoing }) } : { changes: outgoing };
    }

    const history = await this.#syncHistory(device, body.history || {});
    answer.history = history.answer;
    if (Object.keys(failures).length) answer.failures = failures;
    const syncId = randomToken(12);
    for (const [id, entry] of this.pendingAcks) if (entry.at < Date.now() - ACK_MS) this.pendingAcks.delete(id);
    this.pendingAcks.set(syncId, { device: device.id, at: Date.now(), updates, cursors: history.cursors });
    answer.syncId = syncId;
    return answer;
  }

  async #ack(device, body) {
    const entry = this.pendingAcks.get(body.syncId);
    if (!entry || entry.device !== device.id) throw new HttpError(410, "That sync is no longer waiting. Sync again.");
    this.pendingAcks.delete(body.syncId);
    await this.db.executeTransaction(async () => {
      for (const [collection, key, hash] of entry.updates) {
        if (hash === null) await this.db.executeCached("DELETE FROM agreed WHERE device = :device AND collection = :collection AND key = :key", { device: device.id, collection, key });
        else await this.db.executeCached("INSERT OR REPLACE INTO agreed (device, collection, key, hash) VALUES (:device, :collection, :key, :hash)", { device: device.id, collection, key, hash });
      }
      for (const [name, value] of Object.entries(entry.cursors)) {
        await this.db.executeCached("INSERT OR REPLACE INTO cursors (device, name, value) VALUES (:device, :name, :value)", { device: device.id, name, value });
      }
    });
    this.#notify({ type: "synced", id: device.id });
    return { ok: true };
  }

  /** Undo of a removal: your other devices are not told of it, and get its visits again. */
  async keepHistory(urls) {
    await this.start();
    await this.recording;
    for (const url of urls) await this.db.execute("DELETE FROM history_removed WHERE url = :url", { url });
  }

  async #recordRemovals(events) {
    await this.start();
    const at = Date.now();
    for (const event of events) {
      if (event.type === "history-cleared") await this.db.execute("INSERT INTO history_removed (url, at) VALUES ('*', :at)", { at });
      // A bookmarked page stays in the store, but its history went all the same.
      else if (event.isRemovedFromStore || (event.reason === event.REASON_DELETED && !event.isPartialVisistsRemoval)) await this.db.execute("INSERT INTO history_removed (url, at) VALUES (:url, :at)", { url: event.url, at });
    }
    if (events.some((e) => e.type === "history-cleared")) {
      await this.db.execute("DELETE FROM visit_device");
      await this.db.execute("DELETE FROM cursors WHERE name IN ('visitId','history')");
    }
  }

  async #receiveHistory(device, part) {
    const P = lazy.PlacesUtils;
    // Theirs: visits and removed pages.
    const visits = (Array.isArray(part.changes) ? part.changes : [])
      .filter((v) => typeof v.url === "string" && /^https?:/.test(v.url) && Number(v.at) > 0)
      .slice(0, 5000);
    if (visits.length) {
      const pages = new Map();
      const dates = visits.map((v) => Number(v.at) * 1000);
      const seen = new Set((await this.db.execute("SELECT url, visit_date FROM visit_device WHERE visit_date BETWEEN :first AND :last",
        { first: Math.min(...dates), last: Math.max(...dates) })).map((r) => r.getResultByName("url") + "\n" + r.getResultByName("visit_date")));
      for (const visit of visits) {
        const key = visit.url + "\n" + Number(visit.at) * 1000;
        if (seen.has(key)) continue;
        seen.add(key);
        const page = pages.get(visit.url) || { url: visit.url, title: visit.title || undefined, visits: [] };
        page.visits.push({ date: new Date(Number(visit.at)), transition: P.history.TRANSITIONS.LINK });
        pages.set(visit.url, page);
      }
      if (pages.size) await P.history.insertMany([...pages.values()]);
      await this.db.executeTransaction(async () => {
        for (const visit of visits) {
          await this.db.executeCached("INSERT OR REPLACE INTO visit_device (url, visit_date, device) VALUES (:url, :date, :device)",
            { url: visit.url, date: Number(visit.at) * 1000, device: device.id });
        }
      });
    }
    const removed = (Array.isArray(part.removed) ? part.removed : []).filter((u) => typeof u === "string");
    // Clearing all history on one computer is a local action. Do not send
    // it on to another computer, or echo it back on the next exchange.
    if (removed.includes("*") && device.model !== COMPUTER && device !== this.home) await P.history.clear();
    else if (removed.length) await P.history.remove(removed.filter((u) => /^https?:/.test(u))).catch(() => {});

  }

  async #syncHistory(device, part) {
    await this.#receiveHistory(device, part);
    const P = lazy.PlacesUtils;
    // Ours: visits since the cursor (at most 90 days back), from here or
    // from other phones, each with the device it happened on.
    // Visit dates can predate the last exchange when another computer
    // comes back online. Page by insertion order, not the visit timestamp.
    const cursor = await this.#cursor(device.id, "visitId");
    const previousDate = cursor ? 0 : await this.#cursor(device.id, "history");
    const since = Math.max(previousDate, (Date.now() - HISTORY_DAYS * 86400000) * 1000);
    const db = await P.promiseDBConnection();
    const rows = await db.executeCached(
      `SELECT v.id AS visit_id, p.url AS url, p.title AS title, v.visit_date AS visit_date FROM moz_historyvisits v JOIN moz_places p ON p.id = v.place_id
        WHERE v.id > :cursor AND v.visit_date > :since AND p.hidden = 0 AND substr(p.url, 1, 4) = 'http'
        ORDER BY v.id LIMIT ${HISTORY_BATCH}`, { cursor, since });
    const origins = new Map();
    if (rows.length) {
      const dates = rows.map((row) => row.getResultByName("visit_date"));
      const first = Math.min(...dates);
      const last = Math.max(...dates);
      const known = await this.db.execute("SELECT url, visit_date, device FROM visit_device WHERE visit_date BETWEEN :first AND :last", { first, last });
      for (const row of known) origins.set(`${row.getResultByName("url")}\n${row.getResultByName("visit_date")}`, row.getResultByName("device"));
    }
    const names = new Map((await this.#devices()).map((d) => [d.id, d]));
    const changes = [];
    for (const row of rows) {
      const url = row.getResultByName("url");
      const date = row.getResultByName("visit_date");
      const from = origins.get(`${url}\n${date}`);
      if (from === device.id) continue;
      const other = from ? names.get(from) : null;
      changes.push({
        url,
        title: row.getResultByName("title") || "",
        at: Math.floor(date / 1000),
        device: other ? { kind: other.model === COMPUTER ? "desktop" : "phone", name: other.name } : from ? { kind: "phone", name: "Phone" } : { kind: "desktop", name: this.name }
      });
    }
    const removedCursor = await this.#cursor(device.id, "historyRemoved");
    const removedRows = await this.db.execute("SELECT id, url FROM history_removed WHERE id > :removedCursor ORDER BY id LIMIT 5000", { removedCursor });
    const answer = {
      changes,
      removed: removedRows.map((row) => row.getResultByName("url"))
        .filter((url) => url !== "*" || (device.model !== COMPUTER && device !== this.home)),
      more: rows.length === HISTORY_BATCH
    };
    return {
      answer,
      cursors: {
        visitId: rows.length ? rows[rows.length - 1].getResultByName("visit_id") : cursor,
        historyRemoved: removedRows.length ? removedRows[removedRows.length - 1].getResultByName("id") : removedCursor
      }
    };
  }
}

export const StillSync = new Hub();

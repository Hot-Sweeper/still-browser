// Fast JavaScript only for sites you know (firefox/SECURITY.md, "JIT").
//
// Most browser attacks go through the JavaScript JIT compiler, so Vanadium
// turns it off for every site unless you turn it on. Firefox can do the same
// per site: before it picks a process for a page it asks the enterprise policy
// service whether "jit" is allowed there, and a "no" puts the page in its own
// kind of process that runs without any JIT (scripts are interpreted, no
// WebAssembly). Still answers that question:
//
//   - Sites you know keep the full engine: visited on two different days,
//     typed into the address bar, bookmarked, or with a saved sign-in.
//   - Every other site, and every frame from another site inside a page,
//     runs without the JIT. A frame is judged by its own site.
//   - The site panel turns it on or off for one site; that choice wins.
//
// The system policy file (/etc/firefox/policies) still decides first: if it
// turns the JIT off for a site, Still never turns it back on.
// still.security.jit: "familiar" (default), "off" (only sites you turned on,
// like Vanadium), or "on" (Firefox's default, JIT everywhere).

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  PlacesUtils: "resource://gre/modules/PlacesUtils.sys.mjs",
  FileUtils: "resource://gre/modules/FileUtils.sys.mjs",
  NetUtil: "resource://gre/modules/NetUtil.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  setInterval: "resource://gre/modules/Timer.sys.mjs"
});

const PREF_MODE = "still.security.jit";
const PERMISSION = "still-jit";
const CACHE_NAME = "still-familiar-sites.json";
const DAY_US = 86400000000;
const LOOKBACK_DAYS = 365;
const REFRESH_MS = 60 * 60 * 1000;
// Sign-in checks that other sites embed (CAPTCHAs, Google sign-in). They
// need WebAssembly and would otherwise block signing in to a new site.
const BUILT_IN = new Set(["google.com", "gstatic.com", "recaptcha.net", "hcaptcha.com", "cloudflare.com", "arkoselabs.com"]);
// Firefox's TYPE_OBJECT and TYPE_SUBDOCUMENT: loads that can get a process.
const FRAME_TYPES = new Set([5, 7]);
const TOPICS = ["http-on-examine-response", "http-on-examine-cached-response", "http-on-examine-merged-response"];

function siteOfHost(host) {
  host = String(host || "").toLowerCase().replace(/\.+$/, "");
  if (!host) return "";
  try { return Services.eTLD.getBaseDomainFromHost(host); } catch { return host; }
}

function siteOfURI(uri) {
  try { return /^https?$/.test(uri.scheme) ? siteOfHost(uri.host) : ""; } catch { return ""; }
}

function siteOfPrincipal(principal) {
  try { return principal?.isContentPrincipal ? siteOfURI(principal.URI) : ""; } catch { return ""; }
}

function mode() {
  const value = Services.prefs.getStringPref(PREF_MODE, "familiar");
  return value === "on" || value === "off" ? value : "familiar";
}

// The site's own choice from the site panel: true, false or null (none).
function override(site) {
  if (!site) return null;
  try {
    const principal = Services.scriptSecurityManager.createContentPrincipalFromOrigin(`https://${site}`);
    const value = Services.perms.testExactPermissionFromPrincipal(principal, PERMISSION);
    if (value === Services.perms.ALLOW_ACTION) return true;
    if (value === Services.perms.DENY_ACTION) return false;
  } catch {}
  return null;
}

function setOverride(site, value) {
  const principal = Services.scriptSecurityManager.createContentPrincipalFromOrigin(`https://${site}`);
  if (value === null) Services.perms.removeFromPrincipal(principal, PERMISSION);
  else Services.perms.addFromPrincipal(principal, PERMISSION, value ? Services.perms.ALLOW_ACTION : Services.perms.DENY_ACTION);
}

function cachePath() {
  return PathUtils.join(PathUtils.profileDir, CACHE_NAME);
}

// Synchronous: Firefox asks while it picks a process, before any await.
function readCache() {
  try {
    const file = new lazy.FileUtils.File(cachePath());
    if (!file.exists()) return null;
    const stream = Cc["@mozilla.org/network/file-input-stream;1"].createInstance(Ci.nsIFileInputStream);
    stream.init(file, -1, 0, 0);
    try {
      const data = JSON.parse(lazy.NetUtil.readInputStreamToString(stream, stream.available(), { charset: "UTF-8" }));
      return Array.isArray(data?.sites) ? new Set(data.sites) : null;
    } finally { stream.close(); }
  } catch (error) {
    console.error("Still JIT: familiar sites cache unreadable", error);
    return null;
  }
}

const hostOfRev = (rev) => rev.split("").reverse().join("").replace(/^\./, "");

async function familiarFromProfile() {
  const sites = new Set();
  const db = await lazy.PlacesUtils.promiseDBConnection();
  // Visits you made yourself: links, typed addresses, bookmarks (not
  // redirects, embedded frames or downloads).
  const rows = await db.executeCached(
    `SELECT h.rev_host AS rev, v.visit_date / ${DAY_US} AS day, MAX(v.visit_type = 2) AS typed
     FROM moz_historyvisits v JOIN moz_places h ON h.id = v.place_id
     WHERE v.visit_date > :cutoff AND v.visit_type IN (1, 2, 3) AND h.rev_host <> ''
     GROUP BY rev, day`,
    { cutoff: (Date.now() - LOOKBACK_DAYS * 86400000) * 1000 });
  const days = new Map();
  for (const row of rows) {
    const site = siteOfHost(hostOfRev(row.getResultByName("rev")));
    if (!site) continue;
    if (row.getResultByName("typed")) sites.add(site);
    if (!days.has(site)) days.set(site, new Set());
    days.get(site).add(row.getResultByName("day"));
  }
  for (const [site, seen] of days) if (seen.size >= 2) sites.add(site);
  const marks = await db.executeCached(
    `SELECT DISTINCT h.rev_host AS rev FROM moz_bookmarks b JOIN moz_places h ON h.id = b.fk WHERE h.rev_host <> ''`);
  for (const row of marks) sites.add(siteOfHost(hostOfRev(row.getResultByName("rev"))));
  // Saved sign-ins, unless a primary password is locked (never prompt).
  try {
    if (Services.logins.isLoggedIn) {
      for (const login of await Services.logins.getAllLogins()) {
        sites.add(siteOfURI(Services.io.newURI(login.origin)));
      }
    }
  } catch {}
  sites.delete("");
  return sites;
}

export const StillJit = {
  sites: null,
  started: false,
  // Set while Firefox picks a process for a frame from another site.
  frameSite: null,

  init() {
    if (this.started) return;
    const service = Cc["@mozilla.org/enterprisepolicies;1"]?.getService(Ci.nsIEnterprisePolicies);
    const impl = service?.wrappedJSObject;
    if (!impl || typeof impl.isAllowedForURI !== "function") {
      console.error("Still JIT: Firefox's policy service changed; JIT stays Firefox's default");
      return;
    }
    this.started = true;
    const original = impl.isAllowedForURI;
    impl.isAllowedForURI = function stillIsAllowedForURI(feature, uri) {
      const allowed = original.call(this, feature, uri);
      if (feature !== "jit" || !allowed) return allowed;
      try { return StillJit.allows(uri); } catch (error) {
        console.error("Still JIT", error);
        return false;
      }
    };
    for (const topic of TOPICS) Services.obs.addObserver(this, topic);
  },

  // Firefox asks with the page's site, or the top page's site for a frame.
  allows(uri) {
    const current = mode();
    if (current === "on") return true;
    const top = siteOfURI(uri);
    if (this.frameSite !== null) {
      return this.familiar(this.frameSite, current) || override(top) === true;
    }
    return this.familiar(top, current);
  },

  familiar(site, current = mode()) {
    if (!site) return false;
    const choice = override(site);
    if (choice !== null) return choice;
    if (current === "off") return false;
    return this.automatic(site);
  },

  // Without the site panel's choice.
  automatic(site) {
    if (mode() === "on") return true;
    if (mode() === "off") return false;
    if (BUILT_IN.has(site)) return true;
    return this.load().has(site);
  },

  load() {
    if (!this.sites) {
      this.sites = readCache();
      if (!this.sites) {
        // First start: nothing known yet. Work it out now; pages that open
        // before that run without the JIT and reload once if they are known.
        this.sites = new Set();
        this.refresh({ reloadKnown: true });
      }
    }
    return this.sites;
  },

  // Firefox judges a frame by its top page. When the frame's own site
  // would get a different answer, tell Firefox the frame's site while it
  // picks the process (the choice happens inside onStartRequest).
  observe(subject) {
    let channel;
    try { channel = subject.QueryInterface(Ci.nsIHttpChannel); } catch { return; }
    const info = channel.loadInfo;
    if (!info || !FRAME_TYPES.has(info.externalContentPolicyType) || mode() === "on") return;
    const frame = siteOfURI(channel.URI);
    const top = siteOfPrincipal(info.browsingContext?.top?.currentWindowGlobal?.documentPrincipal);
    if (!frame || !top || frame === top) return;
    const current = mode();
    if ((this.familiar(frame, current) || override(top) === true) === this.familiar(top, current)) return;
    try {
      const listener = { original: null,
        onStartRequest(request) {
          StillJit.frameSite = frame;
          try { this.original.onStartRequest(request); } finally { StillJit.frameSite = null; }
        },
        onDataAvailable(...args) { this.original.onDataAvailable(...args); },
        onStopRequest(...args) { this.original.onStopRequest(...args); },
        QueryInterface: ChromeUtils.generateQI(["nsIStreamListener", "nsIRequestObserver"]) };
      listener.original = channel.QueryInterface(Ci.nsITraceableChannel).setNewListener(listener);
    } catch (error) { console.error("Still JIT: frame", error); }
  },

  async refresh({ reloadKnown = false } = {}) {
    if (this.refreshing) return this.refreshing;
    this.refreshing = (async () => {
      try {
        const sites = await familiarFromProfile();
        const before = this.sites || new Set();
        this.sites = sites;
        await IOUtils.writeJSON(cachePath(), { sites: [...sites].sort() }, { tmpPath: `${cachePath()}.tmp` });
        if (reloadKnown) for (const site of sites) if (!before.has(site)) this.reloadSite(site, { onlyWithoutJit: true });
      } catch (error) {
        console.error("Still JIT: familiar sites", error);
      } finally { this.refreshing = null; }
    })();
    return this.refreshing;
  },

  // Hourly, so a site visited again on a new day becomes known.
  schedule() {
    if (this.scheduled) return;
    this.scheduled = true;
    lazy.setTimeout(() => {
      if (this.sites) this.refresh(); else this.load();
      lazy.setInterval(() => this.refresh(), REFRESH_MS);
    }, 15000);
  },

  // ---------------------------------------------------- site panel

  // What the selected page actually runs with, and why.
  stateFor(browser) {
    const site = siteOfPrincipal(browser?.contentPrincipal);
    if (!site || !this.started) return null;
    const remoteType = browser.browsingContext?.currentWindowGlobal?.domProcess?.remoteType || "";
    const running = !remoteType.includes("disableJit=1");
    const choice = override(site);
    const reason = choice !== null ? "yours" : mode() !== "familiar" ? mode() : BUILT_IN.has(site) || this.sites?.has(site) ? "known" : "new";
    return { site, on: this.familiar(site), running, reason };
  },

  toggle(browser) {
    const state = this.stateFor(browser);
    if (!state) return;
    const wanted = !state.on;
    if (mode() === "on") Services.prefs.setStringPref(PREF_MODE, "familiar");
    setOverride(state.site, wanted === this.automatic(state.site) ? null : wanted);
    this.reloadSite(state.site);
  },

  // A reload, or a new load of the same address, keeps the page in the
  // process of its own site's documents. A blank page in between lets
  // Firefox pick the process kind again; both loads replace the history
  // entry, so Back still goes where it went.
  reloadInNewProcess(browser) {
    const url = browser.currentURI;
    const options = { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(), loadFlags: Ci.nsIWebNavigation.LOAD_FLAGS_REPLACE_HISTORY };
    browser.loadURI(Services.io.newURI("about:blank"), options);
    const end = Date.now() + 3000;
    const next = () => {
      const blank = browser.currentURI?.spec === "about:blank" && !browser.webProgress?.isLoadingDocument;
      if (blank || Date.now() > end) browser.loadURI(url, options);
      else lazy.setTimeout(next, 50);
    };
    lazy.setTimeout(next, 50);
  },

  reloadSite(site, { onlyWithoutJit = false } = {}) {
    for (const win of Services.wm.getEnumerator("navigator:browser")) {
      for (const browser of win.gBrowser?.browsers || []) {
        try {
          const contexts = browser.browsingContext?.getAllBrowsingContextsInSubtree() || [];
          const hit = contexts.some((context) => {
            const global = context.currentWindowGlobal;
            if (siteOfPrincipal(global?.documentPrincipal) !== site) return false;
            return !onlyWithoutJit || (global.domProcess?.remoteType || "").includes("disableJit=1");
          });
          if (hit) this.reloadInNewProcess(browser);
        } catch {}
      }
    }
  }
};

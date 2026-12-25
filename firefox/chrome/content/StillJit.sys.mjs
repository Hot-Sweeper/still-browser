// Fast JavaScript for what you open yourself (firefox/SECURITY.md, "JIT").
//
// Most browser attacks go through the JavaScript JIT compiler, so Vanadium
// turns it off for every site unless you turn it on. Firefox can do the same
// per site: before it picks a process for a page it asks the enterprise policy
// service whether "jit" is allowed there, and a "no" puts the page in its own
// kind of process that runs without any JIT (scripts are interpreted, no
// WebAssembly). Still answers that question:
//
//   - The page you open has the full engine, so games and apps just work.
//   - A frame from another site inside it (an ad, an embed) is judged by its
//     own site. It has the full engine if you know that site: visited on two
//     different days, typed into the address bar, bookmarked, or with a saved
//     sign-in. Or if your own click started it (a game's Run button), which
//     then holds for that site in that page's site until Still closes.
//   - Every other frame, which nobody asked for, runs without the JIT.
//   - The site panel turns it on or off for one site; that choice wins.
//
// The system policy file (/etc/firefox/policies) still decides first: if it
// turns the JIT off for a site, Still never turns it back on.
// still.security.jit: "opened" (default), "familiar" (pages you open need to
// be known sites too, and a click changes nothing), "off" (only sites you
// turned on, like Vanadium), or "on" (Firefox's default, JIT everywhere).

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
// A frame that starts loading this soon after a press in its page was started by you.
const PRESS_MS = 3000;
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
  const value = Services.prefs.getStringPref(PREF_MODE, "opened");
  return ["on", "off", "familiar"].includes(value) ? value : "opened";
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
  // The answer for a frame from another site, while Firefox picks its process.
  frameAnswer: null,
  // "page's site frame's site": frames a click of yours started.
  clicked: new Set(),
  // When you last pressed the mouse or a key, by the page (its innerWindowId):
  // a press on a link says nothing about what the next page brings along.
  presses: new Map(),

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
    if (this.frameAnswer !== null) return this.frameAnswer;
    // Your own files (a page saved on this computer) are opened by you too.
    if (current === "opened" && uri?.schemeIs?.("file")) return true;
    return this.page(siteOfURI(uri), current);
  },

  // From Still's window (still-window.js), which sees a press before the page
  // does: no page can pretend one.
  pressed(browser) {
    const id = browser?.browsingContext?.currentWindowGlobal?.innerWindowId;
    if (!id) return;
    const now = Date.now();
    for (const [other, at] of this.presses) if (now - at > 60000) this.presses.delete(other);
    this.presses.set(id, now);
  },

  startedByPress(channel, info) {
    const at = this.presses.get(info.browsingContext?.top?.currentWindowGlobal?.innerWindowId);
    if (!at) return false;
    // The load's own start (microseconds), however long the site took to answer.
    const start = channel.QueryInterface(Ci.nsITimedChannel).asyncOpenTime / 1000;
    return start >= at && start - at <= PRESS_MS;
  },

  // A page in a slot of its own.
  page(site, current = mode()) {
    if (!site) return false;
    return override(site) ?? (current === "opened" || this.familiar(site, current));
  },

  // A frame from another site inside a page.
  frame(site, top, clicked, current = mode()) {
    const choice = override(site);
    if (choice !== null) return choice;
    if (override(top) === true || this.familiar(site, current)) return true;
    if (current !== "opened") return false;
    const key = `${top} ${site}`;
    if (clicked) this.clicked.add(key);
    return this.clicked.has(key);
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
    const answer = this.frame(frame, top, this.startedByPress(channel, info), current);
    if (answer === this.page(top, current)) return;
    try {
      const listener = { original: null,
        onStartRequest(request) {
          StillJit.frameAnswer = answer;
          try { this.original.onStartRequest(request); } finally { StillJit.frameAnswer = null; }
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
    const on = this.page(site);
    // Frames in it that nobody asked for: an explicit yes covers them too.
    const slowed = on && running && choice !== true && browser.browsingContext.getAllBrowsingContextsInSubtree()
      .some((context) => (context.currentWindowGlobal?.domProcess?.remoteType || "").includes("disableJit=1"));
    return { site, on, running, reason, slowed };
  },

  // The full engine for this page and everything in it.
  allowAll(browser) {
    const site = this.stateFor(browser)?.site;
    if (!site) return;
    setOverride(site, true);
    this.reloadSite(site);
  },

  toggle(browser) {
    const state = this.stateFor(browser);
    if (!state) return;
    const wanted = !state.on;
    if (mode() === "on") Services.prefs.setStringPref(PREF_MODE, "familiar");
    setOverride(state.site, wanted === (mode() === "opened" || this.automatic(state.site)) ? null : wanted);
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

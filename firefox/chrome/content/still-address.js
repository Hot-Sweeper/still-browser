"use strict";

// The address bar that stays (top or bottom), as Base and packs may ask for.
// What it says about a site comes from Firefox alone: the page that is really
// shown (never one still loading or one a page claims) and its real
// connection. It keeps Still's own colours whatever pack is on
// (still-packs.js, OWN), and no pack can hide or cover it.
window.installStillAddress = function ({ h, icon, localize, tabUrl, savedTabUrl, displayUrl, isHomeUrl, edit, permissions }) {
  const lock = h("button", { class: "site-lock", type: "button", "aria-haspopup": "dialog" });
  const text = h("button", { class: "site-address", type: "button" });
  const site = h("div", { class: "site" }, lock, text);
  const nav = h("div", { class: "address-nav" });
  const mark = h("span", { class: "base-brand", "aria-hidden": "true" }, h("span", { class: "base-mark" }), h("strong", { text: "Still" }));
  const element = h("div", { id: "still-address", role: "toolbar", "aria-label": localize("Address bar") }, nav, mark, site);
  site.stillText = text;

  const { STATE_IS_SECURE } = Ci.nsIWebProgressListener;
  /** The host in two parts: what may be cut (left) and what never is (its end,
      the name that says whose site it is). */
  function hostParts(uri) {
    const host = uri.displayHost, port = uri.port > 0 ? `:${uri.port}` : "";
    let count = 0;
    try { count = Services.eTLD.getBaseDomain(uri).split(".").length; } catch {}
    const labels = host.split(".");
    if (!count || labels.length <= count) return { sub: "", base: host + port };
    return { sub: `${labels.slice(0, -count).join(".")}.`, base: labels.slice(-count).join(".") + port };
  }
  /** What the bar says: { icon, word, sub, base, rest, plain }. */
  function read(tab) {
    const browser = tab.linkedBrowser, uri = browser.currentURI, spec = uri?.spec || "about:blank";
    const shown = browser.documentURI?.spec || "";
    if (spec === "about:blank") {
      if (browser.browsingContext?.opener) return { icon: "globe", plain: "about:blank" };
      // A slot that sleeps or loads first: its saved page, nothing said about it.
      return { icon: "search", plain: displayUrl(savedTabUrl(tab)) };
    }
    const extension = uri.schemeIs("moz-extension") ? WebExtensionPolicy.getByHostname(uri.host) : null;
    if (extension && extension.id !== "still-prototype@tim.local") return { icon: "globe", plain: extension.name };
    if (isHomeUrl(spec)) return { icon: "search", plain: "" };
    const own = displayUrl(spec);
    if (own !== spec) return { icon: "search", plain: own };
    if (extension) return { icon: "globe", plain: extension.name };
    if (uri.schemeIs("http") || uri.schemeIs("https")) {
      const broken = /^about:(certerror|httpsonlyerror|blocked)/.test(shown);
      const secure = !broken && uri.schemeIs("https") && Boolean((browser.securityUI?.state || 0) & STATE_IS_SECURE);
      // This computer itself, and a page that did not load: nothing to claim.
      const quiet = !broken && !secure && (/^about:neterror/.test(shown) || Boolean(browser.contentPrincipal?.isOriginPotentiallyTrustworthy && uri.schemeIs("http")));
      return { ...hostParts(uri), rest: uri.pathQueryRef === "/" ? "" : uri.pathQueryRef,
        icon: secure ? "lock" : quiet ? "globe" : "alert", word: secure || quiet ? "" : localize("Not secure") };
    }
    return { icon: "globe", plain: uri.displaySpec };
  }

  let drawn = "";
  function sync() {
    const tab = gBrowser.selectedTab;
    let now;
    try { now = read(tab); } catch (error) { console.error(error); now = { icon: "globe", plain: tabUrl(tab) }; }
    const key = JSON.stringify(now);
    if (key === drawn) return;
    drawn = key;
    const part = (name, value) => value ? h("bdi", { class: `site-${name}`, dir: "ltr", text: value }) : null;
    lock.replaceChildren(icon(now.icon), ...(now.word ? [h("span", { text: now.word })] : []));
    lock.dataset.state = now.icon === "lock" ? "secure" : now.word ? "insecure" : "plain";
    const about = now.icon === "lock" ? localize("Secure connection") : now.word || localize("About this page");
    lock.title = about;
    lock.setAttribute("aria-label", `${about}. ${localize("Site permissions")}`);
    const full = now.plain ?? now.sub + now.base + now.rest;
    if (!full) text.replaceChildren(h("span", { class: "site-hint", text: localize("Search or enter an address") }));
    else if (now.plain) text.replaceChildren(part("rest", now.plain));
    else text.replaceChildren(...[h("span", { class: "site-host" }, now.sub ? h("span", { class: "site-sub", dir: "rtl" }, h("bdi", { dir: "ltr", text: now.sub })) : null, part("base", now.base)), part("rest", now.rest)].filter(Boolean));
    text.title = full;
    text.setAttribute("aria-label", full ? `${localize("Address")}: ${full}` : localize("Search or enter an address"));
  }

  lock.addEventListener("click", () => permissions({ at: "site" }));
  text.addEventListener("click", () => edit(gBrowser.selectedTab));
  site.addEventListener("click", (event) => { if (event.target === site) edit(gBrowser.selectedTab); });
  const listener = { onLocationChange: sync, onSecurityChange: sync, onStateChange: sync,
    QueryInterface: ChromeUtils.generateQI(["nsIWebProgressListener", "nsISupportsWeakReference"]) };
  gBrowser.addProgressListener(listener);
  window.addEventListener("unload", () => gBrowser.removeProgressListener(listener), { once: true });
  return { element, nav, site, mark, sync };
};

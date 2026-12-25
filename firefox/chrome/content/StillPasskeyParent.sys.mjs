// The browser side of Still's passkeys (StillPasskeyChild is the page side).
// Requests come from website processes, so this side decides everything
// that matters: the page's real origin (from Firefox, never from the page),
// whether the site may use the passkey's site name (rpId), and whether the
// page is the one in front. The sheet in the window (still-passkeys.js) asks
// you; StillPasskeys keeps and uses the keys.
const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  StillPasskeys: "resource://still/StillPasskeys.sys.mjs",
  StillShared: "resource://still/StillShared.sys.mjs"
});

const bytes = (value, max = 1024) => {
  if (!Array.isArray(value) || value.length > max || !value.every((n) => Number.isInteger(n) && n >= 0 && n < 256)) return null;
  return Uint8Array.from(value);
};

function localHost(host) {
  return host === "localhost" || host.endsWith(".localhost") || host === "127.0.0.1" || host === "[::1]";
}

export class StillPasskeyParent extends JSWindowActorParent {
  get browser() {
    return this.browsingContext?.top?.embedderElement || null;
  }

  // The page's origin and host, as Firefox loaded it.
  site() {
    const principal = this.manager?.documentPrincipal;
    if (!principal?.isContentPrincipal) return null;
    let uri;
    try { uri = principal.URI; } catch { return null; }
    const host = uri.host;
    const secure = uri.scheme === "https" || (uri.scheme === "http" && localHost(host));
    if (!secure || !host) return null;
    // Frames only when they are the same site as the page (WebAuthn in
    // cross-origin frames goes to Firefox's own handling).
    const top = this.browsingContext?.top?.currentWindowGlobal?.documentPrincipal;
    if (this.browsingContext !== this.browsingContext?.top && (!top || !top.equals(principal))) return null;
    return { origin: principal.originNoSuffix, host };
  }

  // The site may claim its own host or a parent domain of it, never a
  // public suffix such as "co.uk" (WebAuthn's rule for rp.id).
  rpIdFor(site, requested) {
    if (requested == null || requested === "") return site.host;
    const rpId = String(requested).toLowerCase();
    if (rpId === site.host) return rpId;
    if (!site.host.endsWith("." + rpId)) return null;
    try { if (Services.eTLD.getPublicSuffixFromHost(rpId) === rpId) return null; } catch { return null; }
    return rpId;
  }

  ui() {
    const browser = this.browser;
    const ui = lazy.StillShared.passkeySheetFor(browser);
    if (!ui || !browser) return null;
    // Only the page in front may ask (as with Firefox's own prompts).
    const gBrowser = browser.ownerDocument?.defaultView?.gBrowser;
    const shown = gBrowser?.selectedBrowser === browser
      || (gBrowser?.selectedTab?.splitview && gBrowser.getTabForBrowser(browser)?.splitview === gBrowser.selectedTab.splitview);
    return shown ? ui : null;
  }

  async receiveMessage(message) {
    const { name, data } = message;
    if (name === "StillPasskey:Cancel") {
      this.ui()?.cancel(this.browser, data?.request);
      return null;
    }
    if (name !== "StillPasskey:Create" && name !== "StillPasskey:Get") return null;
    try {
      return await (name === "StillPasskey:Create" ? this.create(data) : this.get(data));
    } catch (error) {
      console.error("Still passkey request failed", error);
      return { error: "NotAllowedError" };
    }
  }

  // The saved passkeys for a site, or null when they cannot be read. The
  // site is never told "none" then: the sheet says it (unreadable()).
  async saved(rpId) {
    try { return await lazy.StillPasskeys.list(rpId); }
    catch (error) { console.error("Still could not read the saved passkeys", error); return null; }
  }

  async unreadable(data, rpId) {
    const answer = await this.ui()?.ask(this.browser, { request: data.request, kind: "unreadable", rpId });
    return answer?.action === "fallback" ? { fallback: true } : { error: "NotAllowedError" };
  }

  async create(data) {
    const site = this.site();
    if (!site) return { fallback: true };
    const rpId = this.rpIdFor(site, data?.rpId);
    if (!rpId) return { error: "SecurityError" };
    const challenge = bytes(data?.challenge);
    const userId = bytes(data?.user?.id, 64);
    if (!challenge || challenge.length < 1 || !userId || !userId.length) return { error: "TypeError" };
    // Still makes ES256 keys; a site that wants only other kinds goes to
    // Firefox's own handling (a security key).
    const algs = Array.isArray(data?.algs) ? data.algs : [];
    if (algs.length && !algs.includes(lazy.StillPasskeys.ES256)) return { fallback: true };
    // A site asking for a security key specifically gets Firefox's flow.
    if (data?.attachment === "cross-platform") return { fallback: true };
    const ui = this.ui();
    if (!ui) return { error: "NotAllowedError" };

    const exclude = (Array.isArray(data?.exclude) ? data.exclude : []).filter((id) => typeof id === "string");
    const existing = await this.saved(rpId);
    if (!existing) return this.unreadable(data, rpId);
    const user = { id: userId, name: String(data?.user?.name || ""), displayName: String(data?.user?.displayName || "") };
    if (existing.some((p) => exclude.includes(p.id))) {
      await ui.ask(this.browser, { request: data.request, kind: "exists", rpId, userName: user.name || user.displayName });
      return { error: "InvalidStateError" };
    }
    const verify = data?.userVerification !== "discouraged";
    const answer = await ui.ask(this.browser, {
      request: data.request, kind: "create", rpId, verify,
      userName: user.name || user.displayName,
      replaces: existing.some((p) => p.userName === user.name)
    });
    if (answer?.action === "fallback") return { fallback: true };
    if (answer?.action !== "confirm") return { error: "NotAllowedError" };
    const made = await lazy.StillPasskeys.create({ rpId, origin: site.origin, challenge, user, verified: !!answer.verified });
    return {
      result: {
        id: made.id,
        clientData: [...made.clientData],
        authData: [...made.authData],
        attestation: [...made.attestation],
        spki: [...made.spki],
        algorithm: made.algorithm,
        credProps: !!data?.credProps
      }
    };
  }

  async get(data) {
    const site = this.site();
    if (!site) return { fallback: true };
    const rpId = this.rpIdFor(site, data?.rpId);
    if (!rpId) return { error: "SecurityError" };
    const challenge = bytes(data?.challenge);
    if (!challenge || challenge.length < 1) return { error: "TypeError" };
    const allow = (Array.isArray(data?.allow) ? data.allow : []).filter((id) => typeof id === "string");
    let passkeys = await this.saved(rpId);
    if (!passkeys) return this.unreadable(data, rpId);
    if (allow.length) passkeys = passkeys.filter((p) => allow.includes(p.id));
    // The site only knows keys Still does not have (a security key, say):
    // Firefox's own flow handles it.
    if (allow.length && !passkeys.length) return { fallback: true };
    const ui = this.ui();
    if (!ui) return { error: "NotAllowedError" };
    const verify = data?.userVerification !== "discouraged";
    const answer = await ui.ask(this.browser, { request: data.request, kind: passkeys.length ? "get" : "none", rpId, verify, passkeys });
    if (answer?.action === "fallback") return { fallback: true };
    if (answer?.action !== "confirm" || !passkeys.some((p) => p.id === answer.id)) return { error: "NotAllowedError" };
    const signed = await lazy.StillPasskeys.sign({ id: answer.id, rpId, origin: site.origin, challenge, verified: !!answer.verified });
    return {
      result: {
        id: signed.id,
        clientData: [...signed.clientData],
        authData: [...signed.authData],
        signature: [...signed.signature],
        userHandle: [...signed.userHandle]
      }
    };
  }
}

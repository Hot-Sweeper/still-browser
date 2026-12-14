// Forwards sign-in field messages to the window's saved-login list
// (still-logins.js) and fills a chosen login through Firefox's own login
// manager. Messages come from website processes, so only known shapes pass.
// The page's origin is taken from this side, never from the page.
const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LoginHelper: "resource://gre/modules/LoginHelper.sys.mjs",
  StillShared: "resource://still/StillShared.sys.mjs"
});

const KEYS = ["ArrowDown", "ArrowUp", "PageDown", "PageUp", "Enter", "Escape"];
const finite = (value) => typeof value === "number" && Number.isFinite(value);

export class StillLoginParent extends JSWindowActorParent {
  get browser() {
    return this.browsingContext?.top?.embedderElement || null;
  }

  // Where logins are saved for this frame, as Firefox writes it
  // ("https://login.example.com").
  get loginOrigin() {
    try { return lazy.LoginHelper.getLoginOrigin(this.manager.documentURI.spec) || ""; } catch { return ""; }
  }

  receiveMessage(message) {
    const { name, data } = message;
    const browser = this.browser;
    const logins = lazy.StillShared.loginListFor(browser);
    if (!logins) return;
    if (name === "StillLogin:Field") {
      const rect = data?.rect;
      if (!["focus", "click", "input", "key"].includes(data?.reason) || !["username", "password"].includes(data?.kind)
          || !rect || ![rect.left, rect.top, rect.width, rect.height].every(finite) || !data.id || !data.fillFrom
          || typeof data.value !== "string") return;
      const origin = this.loginOrigin;
      if (!/^https?:\/\//.test(origin)) return;
      logins.onField(this, { reason: data.reason, kind: data.kind, id: data.id, fillFrom: data.fillFrom, rect, value: data.value.slice(0, 200), origin });
    } else if (name === "StillLogin:Key") {
      if (KEYS.includes(data?.key)) logins.onKey(this, data.key, !!data.shift);
    } else if (name === "StillLogin:Dismiss") {
      logins.onDismiss(this);
    } else if (name === "StillLogin:Blur") {
      logins.onBlur(this);
    }
  }

  setOpen(open) {
    try { this.sendAsyncMessage("StillLogin:State", { open }); } catch {}
  }

  // `login` is the stored nsILoginInfo; Firefox's login manager sends it to
  // the page's own login code, which fills the form.
  fill(login, inputElementIdentifier) {
    const manager = this.manager?.getActor("LoginManager");
    const browser = this.browser;
    if (!manager || !browser) return false;
    manager.fillForm({ browser, loginFormOrigin: this.loginOrigin, login, inputElementIdentifier, style: "generic" });
    return true;
  }
}

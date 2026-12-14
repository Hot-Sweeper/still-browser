// Sign-in fields: tells Still when one is focused, clicked, typed in or
// navigated with the arrow keys, so Still can show its saved-login list
// (still-logins.js). It sends where the field is and, for username fields
// only, what you typed (to filter the list). It never reads a password
// field's value; filling goes through Firefox's own login manager.
const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  ContentDOMReference: "resource://gre/modules/ContentDOMReference.sys.mjs",
  LoginManagerChild: "resource://gre/modules/LoginManagerChild.sys.mjs"
});

// Words sites use for the account name field, in English and German.
const USERNAME_HINT = /user|login|log-in|e-?mail|account|konto|benutzer|nutzer|kunde|customer|anmeld|ident/i;
const LIST_KEYS = new Set(["ArrowDown", "ArrowUp", "PageDown", "PageUp", "Enter", "Escape"]);

export class StillLoginChild extends JSWindowActorChild {
  // "password", "username" or null.
  kindOf(input) {
    if (!this.contentWindow || !HTMLInputElement.isInstance(input) || input.disabled || input.readOnly) return null;
    const ac = (input.getAttribute("autocomplete") || "").toLowerCase();
    // New accounts and new passwords keep Firefox's own list: it offers a
    // generated password there.
    if (/new-password|one-time-code/.test(ac)) return null;
    if (input.hasBeenTypePassword) return "password";
    if (!["text", "email", "tel"].includes(input.type)) return null;
    try {
      if (lazy.LoginManagerChild.forWindow(this.contentWindow)?.isLoginManagerField(input)) return "username";
    } catch {}
    if (/\busername\b/.test(ac)) return "username";
    const hint = `${input.name} ${input.id} ${ac} ${input.getAttribute("placeholder") || ""} ${input.getAttribute("aria-label") || ""}`;
    const root = input.form || input.ownerDocument;
    if (USERNAME_HINT.test(hint) && root?.querySelector?.("input[type=password]")) return "username";
    return null;
  }

  // The username field before a password field: filling from there fills
  // both (Firefox fills only the password when started from the password).
  usernameFor(input) {
    const fields = [...(input.form || input.ownerDocument).querySelectorAll("input")];
    return fields.slice(0, fields.indexOf(input)).reverse().find((field) => this.kindOf(field) === "username") || null;
  }

  describe(input, kind, reason) {
    let rect;
    try { rect = this.contentWindow.windowUtils.getElementBoundingScreenRect(input); } catch { return null; }
    return {
      reason,
      kind,
      id: lazy.ContentDOMReference.get(input),
      fillFrom: lazy.ContentDOMReference.get((kind === "password" && this.usernameFor(input)) || input),
      rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
      // Username fields only: the list filters by what you type.
      value: kind === "username" ? String(input.value || "").slice(0, 200) : ""
    };
  }

  report(input, reason) {
    const kind = this.kindOf(input);
    if (!kind) return false;
    const data = this.describe(input, kind, reason);
    if (!data) return false;
    this.field = input;
    this.navigating = reason === "key";
    this.dismissed = false;
    this.sendAsyncMessage("StillLogin:Field", data);
    return true;
  }

  close() {
    if (!this.field) return;
    this.field = null;
    this.open = false;
    this.navigating = false;
    this.sendAsyncMessage("StillLogin:Blur", {});
  }

  // Keep the focused field for an explicit click or ArrowDown. Dismiss even
  // if the list is still loading, without reporting password keystrokes.
  dismiss() {
    if (this.dismissed) return;
    this.dismissed = true;
    this.navigating = false;
    this.open = false;
    this.sendAsyncMessage("StillLogin:Dismiss", {});
  }

  receiveMessage(message) {
    if (message.name === "StillLogin:State") {
      this.open = !!message.data?.open && !this.dismissed;
      if (!this.open) this.navigating = false;
    }
    return null;
  }

  handleEvent(event) {
    const target = event.composedTarget || event.target;
    switch (event.type) {
      case "focusin":
        if (target !== this.field) {
          if (this.field) this.close();
          this.report(target, "focus");
        }
        break;
      case "focusout":
        if (target === this.field) this.close();
        break;
      case "mousedown":
        // Clicking the focused field again brings the list back.
        if (event.button === 0 && target === this.field && !this.open) this.report(target, "click");
        break;
      case "input":
        if (target !== this.field) break;
        if (target.hasBeenTypePassword) this.dismiss();
        else if (!event.isComposing) this.report(target, "input");
        break;
      case "keydown": {
        if (target !== this.field || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) break;
        if (event.key === "Tab") { if (this.open) this.close(); break; }
        if (!LIST_KEYS.has(event.key)) break;
        // A visible list alone must never take Return away from the form.
        // Decide here, before Firefox's native submit action and any IPC.
        if (event.key === "Enter" && !this.navigating) {
          this.dismiss();
          break;
        }
        if (!this.open) {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            event.stopPropagation();
            this.report(target, "key");
          }
          break;
        }
        // The list is open: these keys move through it instead of the page.
        event.preventDefault();
        event.stopPropagation();
        this.navigating = event.key !== "Escape" && event.key !== "Enter";
        this.sendAsyncMessage("StillLogin:Key", { key: event.key, shift: event.shiftKey });
        break;
      }
      case "scroll":
        if (this.open) this.close();
        break;
      case "pagehide":
        this.close();
        break;
    }
  }

  didDestroy() {
    this.field = null;
  }
}

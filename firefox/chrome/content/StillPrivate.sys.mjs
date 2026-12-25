// Still has no private windows yet, and nothing may look as if it had: Still
// folds every new window into its own, so a page asked for in a private window
// would land in the normal session, with your sign-ins and in your history.
//
// Firefox's own switch (the one behind its DisablePrivateBrowsing policy) takes
// the entries out of every menu and the shortcut away. "Private" on the command
// line is answered here, before Firefox reads it. A private window that arrives
// some other way is closed. Its address is never opened, and Still says so.
//
// A Firefox set to remember nothing at all (browser.privatebrowsing.autostart)
// stays as it is: every window is private there, so nothing lands elsewhere.
const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs"
});

const CONTRACT = "@still/private-command-line;1";
let asked = false;
let ready = false;

const always = () => lazy.PrivateBrowsingUtils.permanentPrivateBrowsing;
const stillWindow = () => [...Services.wm.getEnumerator("navigator:browser")].find((win) => !win.closed && win.StillChrome);
const say = (win) => win?.StillChrome?.showToast("Still has no private windows yet. Nothing was opened");

// A flag and what stands behind it, taken off the command line.
function take(line, flag) {
  try { return line.handleFlagWithParam(flag, false) !== null; } catch { return line.handleFlag(flag, false); }
}

const commandLine = {
  QueryInterface: ChromeUtils.generateQI(["nsICommandLineHandler"]),
  helpInfo: "",
  handle(line) {
    if (always()) return;
    const flags = [take(line, "private-window"), line.handleFlag("private", false)];
    if (!flags.some(Boolean)) return;
    // Every address given with it was meant to be private too.
    for (const flag of ["url", "new-tab", "new-window"]) take(line, flag);
    for (let i = line.length - 1; i >= 0; i--) if (!/^-|^\d+$/.test(line.getArgument(i))) line.removeArguments(i, i);
    const win = stillWindow();
    if (win) say(win);
    else asked = true;
  }
};

export const StillPrivate = {
  // Before Firefox reads its command line.
  init() {
    Components.manager.QueryInterface(Ci.nsIComponentRegistrar).registerFactory(
      Services.uuid.generateUUID(), "still-private-command-line", CONTRACT,
      { QueryInterface: ChromeUtils.generateQI(["nsIFactory"]), createInstance: (iid) => commandLine.QueryInterface(iid) });
    // Handlers are asked in the order of these names; Firefox's is m-browser.
    Services.catMan.addCategoryEntry("command-line-handler", "a-still-private", CONTRACT, false, true);
  },

  // Whether this new window is a private one: it is closed, unread.
  refuses(win) {
    if (always()) return false;
    if (!ready) {
      ready = true;
      const policies = Services.policies.wrappedJSObject;
      if (typeof policies?.disallowFeature === "function") policies.disallowFeature("privatebrowsing");
      else console.error("Still: Firefox's policy service changed; its private window entries are still shown");
    }
    if (!lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return false;
    win.setTimeout(() => win.close(), 0);
    const open = stillWindow();
    say(open);
    open?.focus();
    return true;
  },

  // Still's own window is there: what was asked at the start is answered now.
  opened(win) {
    if (!asked) return;
    asked = false;
    (win.SessionStore?.promiseAllWindowsRestored || Promise.resolve()).then(() => win.setTimeout(() => say(win), 1200));
  }
};

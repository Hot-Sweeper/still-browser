"use strict";
// Runs in Gecko's parent process, for Still's own extension only (it is
// built into the app, so it is privileged). The app asks for this only after
// a tap on "Continue to HTTP site" on Still's HTTPS-only notice for that
// exact page (web/Slots.kt).
/* global ExtensionAPI, Services, Ci */
this.stillProtection = class extends ExtensionAPI {
  getAPI() {
    return {
      stillProtection: {
        async allowHttp(url) {
          const uri = Services.io.newURI(url);
          if (uri.scheme !== "http" && uri.scheme !== "https") throw new Error("Only web pages");
          // The same exception Firefox's own notice stores: the site's HTTP
          // origin may load insecurely from now on.
          const insecure = uri.mutate().setScheme("http").finalize();
          const principal = Services.scriptSecurityManager.createContentPrincipal(insecure, {});
          Services.perms.addFromPrincipal(principal, "https-only-load-insecure",
            Ci.nsIHttpsOnlyModePermission.LOAD_INSECURE_ALLOW, Ci.nsIPermissionManager.EXPIRE_NEVER);
          return insecure.spec;
        }
      }
    };
  }
};

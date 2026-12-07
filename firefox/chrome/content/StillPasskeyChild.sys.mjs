// The page side of Still's passkeys (see StillPasskeyParent). Before a
// page's own scripts run, navigator.credentials.create() and .get() for
// passkeys go to Still instead of Firefox's security-key-only handling on
// Linux. When Still has nothing to offer, or you choose a security key, the
// request continues in Firefox's own code unchanged.
//
// The page gets real PublicKeyCredential objects as far as scripts can tell
// (instanceof, toJSON, getPublicKey and the other helpers sites use).

const b64url = (bytes) => {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

let nextRequest = 1;

export class StillPasskeyChild extends JSWindowActorChild {
  handleEvent(event) {
    if (event.type !== "DOMWindowCreated") return;
    const win = this.contentWindow;
    if (!win || !win.isSecureContext) return;
    try { this.install(win); } catch (error) { console.error("Still passkeys could not start in this page", error); }
  }

  install(win) {
    const page = Cu.waiveXrays(win);
    const container = page.navigator?.credentials;
    const PKC = page.PublicKeyCredential;
    if (!container || !PKC) return;
    const nativeCreate = container.create;
    const nativeGet = container.get;
    const actor = this;

    const clone = (value) => Cu.cloneInto(value, win, { cloneFunctions: true });
    // The page's BufferSource (an ArrayBuffer or a typed array or DataView
    // made by the page) as plain bytes. Read in the page's own compartment:
    // seen through Firefox's security wrappers they are not recognised.
    const toArray = (source) => {
      if (!source || typeof source !== "object") return null;
      try {
        const raw = Cu.waiveXrays(source);
        let view = null;
        if (page.ArrayBuffer.isView(raw)) view = new page.Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
        else if (page.Object.prototype.toString.call(raw) === "[object ArrayBuffer]") view = new page.Uint8Array(raw);
        if (!view || view.length > 65536) return null;
        return Array.from(Cu.waiveXrays(view));
      } catch {
        return null;
      }
    };
    const fn = (f) => Cu.exportFunction(f, win);
    const buffer = (array) => {
      const out = new page.ArrayBuffer(array.length);
      new page.Uint8Array(out).set(Cu.cloneInto(Array.from(array), win));
      return out;
    };
    // Descriptors are made in the page so objects keep their identity
    // (a structured clone would flatten the response objects).
    const define = (target, props) => {
      for (const [key, value] of Object.entries(props)) {
        const descriptor = new page.Object();
        descriptor.value = value;
        descriptor.enumerable = typeof value !== "function";
        descriptor.configurable = true;
        page.Object.defineProperty(target, key, descriptor);
      }
      return target;
    };
    const domError = (name, message) => new page.DOMException(message, name);
    const promise = (executor) => new page.Promise(fn(executor));

    const credential = (result, response, kind) => {
      const cred = page.Object.create(PKC.prototype);
      const rawId = buffer(Uint8Array.from(atob(result.id.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((result.id.length + 3) % 4)), (c) => c.charCodeAt(0)));
      const json = kind === "create"
        ? {
          id: result.id, rawId: result.id, type: "public-key", authenticatorAttachment: "platform", clientExtensionResults: result.credProps ? { credProps: { rk: true } } : {},
          response: {
            clientDataJSON: b64url(result.clientData), attestationObject: b64url(result.attestation), authenticatorData: b64url(result.authData),
            publicKey: b64url(result.spki), publicKeyAlgorithm: result.algorithm, transports: ["internal"]
          }
        }
        : {
          id: result.id, rawId: result.id, type: "public-key", authenticatorAttachment: "platform", clientExtensionResults: {},
          response: { clientDataJSON: b64url(result.clientData), authenticatorData: b64url(result.authData), signature: b64url(result.signature), userHandle: b64url(result.userHandle) }
        };
      define(cred, {
        id: result.id,
        rawId,
        type: "public-key",
        authenticatorAttachment: "platform",
        response,
        getClientExtensionResults: fn(() => clone(json.clientExtensionResults)),
        toJSON: fn(() => clone(json))
      });
      return cred;
    };

    const attestationResponse = (result) => {
      const PageResponse = page.AuthenticatorAttestationResponse;
      const response = page.Object.create(PageResponse ? PageResponse.prototype : page.Object.prototype);
      return define(response, {
        clientDataJSON: buffer(result.clientData),
        attestationObject: buffer(result.attestation),
        getTransports: fn(() => clone(["internal"])),
        getAuthenticatorData: fn(() => buffer(result.authData)),
        getPublicKey: fn(() => buffer(result.spki)),
        getPublicKeyAlgorithm: fn(() => result.algorithm)
      });
    };

    const assertionResponse = (result) => {
      const PageResponse = page.AuthenticatorAssertionResponse;
      const response = page.Object.create(PageResponse ? PageResponse.prototype : page.Object.prototype);
      return define(response, {
        clientDataJSON: buffer(result.clientData),
        authenticatorData: buffer(result.authData),
        signature: buffer(result.signature),
        userHandle: buffer(result.userHandle)
      });
    };

    // Sends the request to Still and settles the page's promise.
    const run = (kind, options, request, fallback) => promise((resolve, reject) => {
      const signal = options?.signal;
      if (signal?.aborted) { reject(Cu.waiveXrays(signal).reason ?? domError("AbortError", "The operation was aborted.")); return; }
      let settled = false;
      const onAbort = () => {
        if (settled) return;
        settled = true;
        let reason = null;
        try { reason = Cu.waiveXrays(signal).reason; } catch {}
        reject(reason ?? domError("AbortError", "The operation was aborted."));
        try { actor.sendAsyncMessage("StillPasskey:Cancel", { request: request.request }); } catch {}
      };
      signal?.addEventListener("abort", fn(onAbort));
      actor.sendQuery(kind === "create" ? "StillPasskey:Create" : "StillPasskey:Get", request).then((answer) => {
        if (settled) return;
        settled = true;
        if (answer?.fallback) { resolve(fallback()); return; }
        if (answer?.result) {
          try {
            resolve(kind === "create" ? credential(answer.result, attestationResponse(answer.result), "create")
              : credential(answer.result, assertionResponse(answer.result), "get"));
          } catch (error) {
            console.error("Still could not hand the passkey to the page", error);
            reject(domError("UnknownError", "The passkey could not be returned."));
          }
          return;
        }
        const name = answer?.error || "NotAllowedError";
        if (name === "TypeError") reject(new page.TypeError("Invalid passkey request."));
        else reject(domError(name, name === "InvalidStateError" ? "A passkey for this account is already saved." : "The request was not allowed."));
      }, () => {
        if (settled) return;
        settled = true;
        resolve(fallback());
      });
    });

    const ids = (list) => (Array.isArray(list) || list?.length !== undefined ? [...list] : [])
      .map((item) => toArray(item?.id)).filter(Boolean).map(b64url);

    const create = function (options) {
      const publicKey = options?.publicKey;
      if (!publicKey) return nativeCreate.call(this, options);
      const challenge = toArray(publicKey.challenge);
      const userId = toArray(publicKey.user?.id);
      if (!challenge || !userId) return nativeCreate.call(this, options);
      const request = {
        request: nextRequest++,
        rpId: publicKey.rp?.id ?? null,
        challenge,
        user: { id: userId, name: String(publicKey.user?.name ?? ""), displayName: String(publicKey.user?.displayName ?? "") },
        algs: (publicKey.pubKeyCredParams ? [...publicKey.pubKeyCredParams] : []).map((p) => p?.alg).filter(Number.isInteger),
        exclude: ids(publicKey.excludeCredentials),
        attachment: publicKey.authenticatorSelection?.authenticatorAttachment ?? null,
        userVerification: publicKey.authenticatorSelection?.userVerification ?? "preferred",
        credProps: !!publicKey.extensions?.credProps
      };
      return run("create", options, request, () => nativeCreate.call(container, options));
    };

    const get = function (options) {
      const publicKey = options?.publicKey;
      // Autofill-style requests (mediation "conditional") stay with Firefox;
      // Still reports that it does not offer them, so sites show a button.
      if (!publicKey || options?.mediation === "conditional") return nativeGet.call(this, options);
      const challenge = toArray(publicKey.challenge);
      if (!challenge) return nativeGet.call(this, options);
      const request = {
        request: nextRequest++,
        rpId: publicKey.rpId ?? null,
        challenge,
        allow: ids(publicKey.allowCredentials),
        userVerification: publicKey.userVerification ?? "preferred"
      };
      return run("get", options, request, () => nativeGet.call(container, options));
    };

    Cu.exportFunction(create, container, { defineAs: "create" });
    Cu.exportFunction(get, container, { defineAs: "get" });

    // Still is a platform authenticator that verifies you.
    Cu.exportFunction(() => page.Promise.resolve(true), PKC, { defineAs: "isUserVerifyingPlatformAuthenticatorAvailable" });
    Cu.exportFunction(() => page.Promise.resolve(false), PKC, { defineAs: "isConditionalMediationAvailable" });
    const nativeCapabilities = PKC.getClientCapabilities;
    if (nativeCapabilities) {
      Cu.exportFunction(() => promise((resolve) => {
        const extra = { userVerifyingPlatformAuthenticator: true, passkeyPlatformAuthenticator: true, conditionalGet: false, conditionalCreate: false };
        nativeCapabilities.call(PKC).then(fn((caps) => resolve(clone({ ...Cu.waiveXrays(caps), ...extra }))), fn(() => resolve(clone(extra))));
      }), PKC, { defineAs: "getClientCapabilities" });
    }
  }
}

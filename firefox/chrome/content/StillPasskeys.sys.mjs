// Still's own passkeys: Linux has no passkey store of its own (Windows Hello
// and the macOS keychain are what Firefox uses elsewhere), so Still keeps
// them, the way Chrome keeps them in its password manager.
//
// Each passkey is a P-256 key pair made with WebCrypto. The private key is
// encrypted with Firefox's OS key store (on Linux the system keyring through
// libsecret) and the encrypted copy is saved in the profile
// (still-passkeys.json, with the version before it in still-passkeys.json.bak).
// Nothing leaves this machine.
//
// Verifying it is you uses your Linux account password, checked by the
// system's own helper (unix_chkpwd, the one the lock screen uses).
//
// The WebAuthn formats here follow the Level 3 spec: authenticator data,
// a "none" attestation, ES256 signatures in DER, COSE public keys in CBOR.
const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  OSKeyStore: "resource://gre/modules/OSKeyStore.sys.mjs",
  StillHost: "resource://still/StillHost.sys.mjs"
});

const FILE = "still-passkeys.json";
const ES256 = -7;
// Still's authenticator id (AAGUID). Random, fixed, so sites can tell Still's
// passkeys apart from others in their own lists.
const AAGUID = new Uint8Array([0x5a, 0x7e, 0x11, 0x0b, 0x2c, 0x4d, 0x4e, 0x8f, 0x9a, 0x61, 0x3c, 0x27, 0xd0, 0x15, 0x88, 0xe2]);

const subtle = () => globalThis.crypto?.subtle || Services.wm.getMostRecentWindow("navigator:browser")?.crypto?.subtle;
const random = (n) => {
  const bytes = new Uint8Array(n);
  (globalThis.crypto || Services.wm.getMostRecentWindow("navigator:browser").crypto).getRandomValues(bytes);
  return bytes;
};

export function b64url(bytes) {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromB64url(text) {
  const plain = atob(String(text).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(plain, (c) => c.charCodeAt(0));
}

function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
}

async function sha256(bytes) {
  return new Uint8Array(await subtle().digest("SHA-256", bytes));
}

// ------------------------------------------------------------------ CBOR
// Just what attestation needs: unsigned and negative integers, byte and text
// strings, and maps.

function cborHead(major, value) {
  if (value < 24) return Uint8Array.of((major << 5) | value);
  if (value < 0x100) return Uint8Array.of((major << 5) | 24, value);
  if (value < 0x10000) return Uint8Array.of((major << 5) | 25, value >> 8, value & 0xff);
  return Uint8Array.of((major << 5) | 26, (value >>> 24) & 0xff, (value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff);
}

function cbor(value) {
  if (typeof value === "number") return value >= 0 ? cborHead(0, value) : cborHead(1, -1 - value);
  if (value instanceof Uint8Array) return concat(cborHead(2, value.length), value);
  if (typeof value === "string") { const text = new TextEncoder().encode(value); return concat(cborHead(3, text.length), text); }
  if (value instanceof Map) {
    const parts = [cborHead(5, value.size)];
    for (const [key, item] of value) parts.push(cbor(key), cbor(item));
    return concat(...parts);
  }
  throw new Error("Unsupported CBOR value");
}

// ES256 signatures are DER sequences of two integers; WebCrypto gives r || s.
function derSignature(raw) {
  const int = (bytes) => {
    let start = 0;
    while (start < bytes.length - 1 && bytes[start] === 0) start++;
    let body = bytes.slice(start);
    if (body[0] & 0x80) body = concat(Uint8Array.of(0), body);
    return concat(Uint8Array.of(0x02, body.length), body);
  };
  const seq = concat(int(raw.slice(0, 32)), int(raw.slice(32)));
  return concat(Uint8Array.of(0x30, seq.length), seq);
}

// ----------------------------------------------------------------- store

// Passkeys exist nowhere else, so a file that cannot be read is never taken
// for an empty one: everything here fails then, and nothing is written.
let cache = null;
// The file was damaged and the list came from the copy before it.
let damaged = false;
let changing = Promise.resolve();

function storePath() {
  return PathUtils.join(PathUtils.profileDir, FILE);
}

async function read(path) {
  const data = JSON.parse(new TextDecoder().decode(await IOUtils.read(path)));
  if (!Array.isArray(data?.passkeys)) throw new SyntaxError(`${path} holds no passkeys`);
  return data.passkeys.filter((p) => p && typeof p.id === "string" && typeof p.rpId === "string");
}

async function load() {
  if (cache) return cache;
  const path = storePath();
  try {
    cache = await read(path);
  } catch (error) {
    // Missing or damaged: the copy. Any other error may pass, and the copy is older.
    const missing = error.name === "NotFoundError";
    if (!missing && error.name !== "SyntaxError") throw error;
    try {
      cache = await read(path + ".bak");
    } catch (copyError) {
      if (!missing || copyError.name !== "NotFoundError") throw error;
      cache = [];
    }
    damaged = !missing;
  }
  return cache;
}

// One change at a time, each on top of the last saved list. The good copy
// stays when the file it would be made from is damaged.
function change(edit) {
  const done = changing.then(async () => {
    const passkeys = edit(await load());
    const path = storePath();
    await IOUtils.writeJSON(path, { version: 1, passkeys }, { tmpPath: path + ".tmp", backupFile: path + (damaged ? ".damaged" : ".bak"), flush: true });
    damaged = false;
    cache = passkeys;
  });
  changing = done.catch(() => {});
  return done;
}

// What the sheets show; never the key.
function summary(passkey) {
  return { id: passkey.id, rpId: passkey.rpId, userName: passkey.userName, displayName: passkey.displayName, created: passkey.created, lastUsed: passkey.lastUsed || 0 };
}

export const StillPasskeys = {
  ES256,

  async list(rpId = null) {
    const all = await load();
    return (rpId ? all.filter((p) => p.rpId === rpId) : all).map(summary);
  },

  async remove(id) {
    await change((all) => all.filter((p) => p.id !== id));
  },

  // The Linux account password, checked by the system (as the lock screen
  // does). The helper waits a moment after a wrong password.
  async verifyPassword(password) {
    if (typeof password !== "string" || !password) return false;
    const user = Services.env.get("USER") || Services.env.get("LOGNAME");
    if (!user) return false;
    for (const helper of ["/usr/bin/unix_chkpwd", "/usr/sbin/unix_chkpwd", "/sbin/unix_chkpwd"]) {
      if (!(await IOUtils.exists(helper))) continue;
      try {
        const proc = await lazy.StillHost.call({ command: helper, arguments: [user, "nonull"], stderr: "pipe" });
        await proc.stdin.write(password + "\0");
        await proc.stdin.close();
        const { exitCode } = await proc.wait();
        return exitCode === 0;
      } catch (error) {
        console.error("Still could not check the account password", error);
        return false;
      }
    }
    return false;
  },

  // A new passkey for `rpId` and the given account. Returns what the page's
  // PublicKeyCredential needs.
  async create({ rpId, origin, challenge, user, verified }) {
    const keys = await subtle().generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const jwk = await subtle().exportKey("jwk", keys.privateKey);
    const spki = new Uint8Array(await subtle().exportKey("spki", keys.publicKey));
    const pub = await subtle().exportKey("jwk", keys.publicKey);
    const credentialId = random(32);
    const cose = cbor(new Map([[1, 2], [3, ES256], [-1, 1], [-2, fromB64url(pub.x)], [-3, fromB64url(pub.y)]]));

    const clientData = new TextEncoder().encode(JSON.stringify({ type: "webauthn.create", challenge: b64url(challenge), origin, crossOrigin: false }));
    // Flags: user present, user verified when checked, attested credential data.
    const flags = 0x01 | (verified ? 0x04 : 0) | 0x40;
    const authData = concat(await sha256(new TextEncoder().encode(rpId)), Uint8Array.of(flags), new Uint8Array(4),
      AAGUID, Uint8Array.of(credentialId.length >> 8, credentialId.length & 0xff), credentialId, cose);
    const attestation = cbor(new Map([["fmt", "none"], ["attStmt", new Map()], ["authData", authData]]));

    const id = b64url(credentialId);
    const userHandle = b64url(user.id);
    const passkey = {
      id,
      rpId,
      userHandle,
      userName: String(user.name || "").slice(0, 256),
      displayName: String(user.displayName || "").slice(0, 256),
      created: Date.now(),
      lastUsed: 0,
      key: await lazy.OSKeyStore.encrypt(JSON.stringify(jwk))
    };
    // One passkey per account and site, as other password managers keep it.
    await change((all) => [...all.filter((p) => !(p.rpId === rpId && p.userHandle === userHandle)), passkey]);

    return { id, clientData, authData, attestation, spki, algorithm: ES256 };
  },

  // Signs in with the passkey `id` for `rpId`.
  async sign({ id, rpId, origin, challenge, verified }) {
    const all = await load();
    const passkey = all.find((p) => p.id === id && p.rpId === rpId);
    if (!passkey) throw new Error("Passkey not found");
    const jwk = JSON.parse(await lazy.OSKeyStore.decrypt(passkey.key, "still-passkey"));
    const key = await subtle().importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
    const clientData = new TextEncoder().encode(JSON.stringify({ type: "webauthn.get", challenge: b64url(challenge), origin, crossOrigin: false }));
    const flags = 0x01 | (verified ? 0x04 : 0);
    const authData = concat(await sha256(new TextEncoder().encode(rpId)), Uint8Array.of(flags), new Uint8Array(4));
    const raw = new Uint8Array(await subtle().sign({ name: "ECDSA", hash: "SHA-256" }, key, concat(authData, await sha256(clientData))));
    const lastUsed = Date.now();
    change((all) => all.map((p) => (p.id === id ? { ...p, lastUsed } : p))).catch((error) => console.error(error));
    return { id, clientData, authData, signature: derSignature(raw), userHandle: fromB64url(passkey.userHandle) };
  }
};

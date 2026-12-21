// Still sync: the crypto of a peer (plans/HOME-SYNC.md), Node's own crypto only.
//
// - Noise_KK_25519_AESGCM_SHA256, exactly as the Noise spec (revision 34)
//   writes it: HandshakeState, SymmetricState, CipherState. Checked against
//   the public test vectors (ui/sync/fixtures/noise-kk.json). The Kotlin twin
//   is android-kit app.still.kit.sync.NoiseKK, on the same vectors.
// - A device's identity: an X25519 key (Noise's static key) and an Ed25519
//   key that signs every field change, so a relayed change still says, and
//   proves, which device made it. The device id covers both keys.
import crypto from 'node:crypto';

export const SUITE = 'Noise_KK_25519_AESGCM_SHA256';
const HASHLEN = 32;
const DHLEN = 32;

export const b64 = (b) => Buffer.from(b).toString('base64url');
export const unb64 = (s) => Buffer.from(String(s || ''), 'base64url');
export const sha256 = (b) => crypto.createHash('sha256').update(b).digest();
const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();

/* ------------------------------------------------------------------ keys */

const X_PKCS8 = Buffer.from('302e020100300506032b656e04220420', 'hex');
const X_SPKI = Buffer.from('302a300506032b656e032100', 'hex');
const ED_PKCS8 = Buffer.from('302e020100300506032b657004220420', 'hex');
const ED_SPKI = Buffer.from('302a300506032b6570032100', 'hex');

const rawPublic = (pub) => pub.export({ format: 'der', type: 'spki' }).subarray(-32);
const rawPrivate = (priv) => priv.export({ format: 'der', type: 'pkcs8' }).subarray(-32);

/** An X25519 key pair from 32 private bytes (test vectors), or a fresh one. */
export function x25519(priv) {
  const key = priv
    ? crypto.createPrivateKey({ key: Buffer.concat([X_PKCS8, Buffer.from(priv)]), format: 'der', type: 'pkcs8' })
    : crypto.generateKeyPairSync('x25519').privateKey;
  return { priv: key, pub: rawPublic(crypto.createPublicKey(key)) };
}
const xPublic = (raw) => crypto.createPublicKey({ key: Buffer.concat([X_SPKI, raw]), format: 'der', type: 'spki' });
/** DH(key pair, raw public): 32 bytes. An all-zero result (a low-order key) is refused. */
export function dh(pair, rawPub) {
  if (!Buffer.isBuffer(rawPub) || rawPub.length !== DHLEN) throw new Error('bad-key');
  const out = crypto.diffieHellman({ privateKey: pair.priv, publicKey: xPublic(rawPub) });
  if (out.every((x) => x === 0)) throw new Error('bad-key');
  return out;
}

export function ed25519(seed) {
  const key = seed
    ? crypto.createPrivateKey({ key: Buffer.concat([ED_PKCS8, Buffer.from(seed)]), format: 'der', type: 'pkcs8' })
    : crypto.generateKeyPairSync('ed25519').privateKey;
  return { priv: key, pub: rawPublic(crypto.createPublicKey(key)) };
}
export const sign = (pair, message) => crypto.sign(null, Buffer.from(message), pair.priv);
export function verify(rawPub, message, sig) {
  try {
    if (!Buffer.isBuffer(rawPub) || rawPub.length !== 32 || !Buffer.isBuffer(sig) || sig.length !== 64) return false;
    const key = crypto.createPublicKey({ key: Buffer.concat([ED_SPKI, rawPub]), format: 'der', type: 'spki' });
    return crypto.verify(null, Buffer.from(message), key, sig);
  } catch { return false; }
}

/** A device id: 16 hex letters, the first 8 bytes of sha256(X25519 public || Ed25519 public). */
export function deviceIdOf(x, s) {
  const xr = Buffer.isBuffer(x) ? x : unb64(x);
  const sr = Buffer.isBuffer(s) ? s : unb64(s);
  if (xr.length !== 32 || sr.length !== 32) return null;
  return sha256(Buffer.concat([xr, sr])).subarray(0, 8).toString('hex');
}

/** A device's keys, kept in device.json (mode 0600). */
export function newIdentity() {
  const x = x25519();
  const s = ed25519();
  return { x: b64(x.pub), s: b64(s.pub), xSecret: b64(rawPrivate(x.priv)), sSecret: b64(rawPrivate(s.priv)) };
}
export function loadIdentity(d) {
  const x = x25519(unb64(d.xSecret));
  const s = ed25519(unb64(d.sSecret));
  if (b64(x.pub) !== d.x || b64(s.pub) !== d.s) throw new Error('device.json does not match its keys');
  return { x, s, id: deviceIdOf(x.pub, s.pub) };
}

/* ------------------------------------------------------------------ Noise */

function hkdf2(ck, ikm) {
  const temp = hmac(ck, ikm);
  const o1 = hmac(temp, Buffer.from([1]));
  const o2 = hmac(temp, Buffer.concat([o1, Buffer.from([2])]));
  return [o1, o2];
}

/** AESGCM's nonce in Noise: 32 bits of zeros, then n as 64 bits big-endian. */
export function nonce(n) {
  const iv = Buffer.alloc(12);
  iv.writeBigUInt64BE(BigInt(n), 4);
  return iv;
}
export function encrypt(k, n, ad, plain) {
  const c = crypto.createCipheriv('aes-256-gcm', k, nonce(n));
  c.setAAD(ad);
  return Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]);
}
export function decrypt(k, n, ad, sealed) {
  if (!Buffer.isBuffer(sealed) || sealed.length < 16) throw new Error('short');
  const d = crypto.createDecipheriv('aes-256-gcm', k, nonce(n));
  d.setAAD(ad);
  d.setAuthTag(sealed.subarray(sealed.length - 16));
  return Buffer.concat([d.update(sealed.subarray(0, sealed.length - 16)), d.final()]);
}

/** CipherState: a key and a counter that only grows. */
export class CipherState {
  constructor(k = null) { this.k = k; this.n = 0n; }
  get hasKey() { return this.k !== null; }
  encryptWithAd(ad, plain) {
    if (!this.k) return Buffer.from(plain);
    if (this.n >= 0xffffffffffffffffn) throw new Error('nonce');
    const out = encrypt(this.k, this.n, ad, plain);
    this.n += 1n;
    return out;
  }
  decryptWithAd(ad, sealed) {
    if (!this.k) return Buffer.from(sealed);
    if (this.n >= 0xffffffffffffffffn) throw new Error('nonce');
    const out = decrypt(this.k, this.n, ad, sealed);
    this.n += 1n;
    return out;
  }
}

class SymmetricState {
  constructor(name) {
    const n = Buffer.from(name);
    this.h = n.length <= HASHLEN ? Buffer.concat([n, Buffer.alloc(HASHLEN - n.length)]) : sha256(n);
    this.ck = Buffer.from(this.h);
    this.cs = new CipherState();
  }
  mixKey(ikm) { const [ck, k] = hkdf2(this.ck, ikm); this.ck = ck; this.cs = new CipherState(k); }
  mixHash(data) { this.h = sha256(Buffer.concat([this.h, data])); }
  encryptAndHash(plain) { const c = this.cs.encryptWithAd(this.h, plain); this.mixHash(c); return c; }
  decryptAndHash(c) { const p = this.cs.decryptWithAd(this.h, c); this.mixHash(c); return p; }
  split() { const [k1, k2] = hkdf2(this.ck, Buffer.alloc(0)); return [new CipherState(k1), new CipherState(k2)]; }
}

/**
 * Noise KK: both sides know each other's static key before they start.
 *   -> s
 *   <- s
 *   ...
 *   -> e, es, ss
 *   <- e, ee, se
 * s: this side's static key pair ({ priv, pub }); rs: the other side's raw
 * static public key; e: an ephemeral pair (only the test vectors pass one).
 * After the second message, split() gives { send, receive, hash }.
 */
export class HandshakeKK {
  constructor({ initiator, prologue = Buffer.alloc(0), s, rs, e = null }) {
    this.initiator = initiator;
    this.s = s;
    this.rs = Buffer.from(rs);
    this.e = e;
    this.re = null;
    this.ss = new SymmetricState(SUITE);
    this.ss.mixHash(Buffer.from(prologue));
    // Pre-messages: the initiator's static key, then the responder's.
    this.ss.mixHash(initiator ? s.pub : this.rs);
    this.ss.mixHash(initiator ? this.rs : s.pub);
    this.step = 0;
  }

  /** The next message this side sends, with its payload. */
  write(payload = Buffer.alloc(0)) {
    const ss = this.ss;
    if (this.initiator && this.step === 0) {
      this.e ||= x25519();
      ss.mixHash(this.e.pub);
      ss.mixKey(dh(this.e, this.rs)); // es
      ss.mixKey(dh(this.s, this.rs)); // ss
      const out = Buffer.concat([this.e.pub, ss.encryptAndHash(Buffer.from(payload))]);
      this.step = 1;
      return out;
    }
    if (!this.initiator && this.step === 1) {
      this.e ||= x25519();
      ss.mixHash(this.e.pub);
      ss.mixKey(dh(this.e, this.re)); // ee
      ss.mixKey(dh(this.e, this.rs)); // se (the responder's half)
      const out = Buffer.concat([this.e.pub, ss.encryptAndHash(Buffer.from(payload))]);
      this.step = 2;
      return out;
    }
    throw new Error('not-my-turn');
  }

  /** Read the other side's message; returns its payload, or throws. */
  read(message) {
    const ss = this.ss;
    const m = Buffer.from(message);
    if (m.length < DHLEN + 16) throw new Error('short');
    if (!this.initiator && this.step === 0) {
      this.re = m.subarray(0, DHLEN);
      ss.mixHash(this.re);
      ss.mixKey(dh(this.s, this.re)); // es (the responder's half)
      ss.mixKey(dh(this.s, this.rs)); // ss
      const p = ss.decryptAndHash(m.subarray(DHLEN));
      this.step = 1;
      return p;
    }
    if (this.initiator && this.step === 1) {
      this.re = m.subarray(0, DHLEN);
      ss.mixHash(this.re);
      ss.mixKey(dh(this.e, this.re)); // ee
      ss.mixKey(dh(this.s, this.re)); // se
      const p = ss.decryptAndHash(m.subarray(DHLEN));
      this.step = 2;
      return p;
    }
    throw new Error('not-their-turn');
  }

  /** The two transport keys: initiator to responder, responder to initiator. */
  split() {
    if (this.step !== 2) throw new Error('not-done');
    const [c1, c2] = this.ss.split();
    return { send: this.initiator ? c1 : c2, receive: this.initiator ? c2 : c1, hash: Buffer.from(this.ss.h) };
  }
}

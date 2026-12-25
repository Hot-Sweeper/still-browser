// The browser's side of Still packs (still-ecosystem plans/PACK-FORMAT.md):
//
//   packsHost(P)   the shared packs folder of every Still app here, read and
//                  written with the kit's compare and swap under packs/.lock
//   safePicture()  a pack's picture as plain pixels: the file is opened and
//                  drawn in a sandboxed content process
//                  (StillDecodeChild.sys.mjs), never here
//   safeSound()    a pack's sound as plain samples, from the same process
//   joinSettings(), mirrorSettings()  the few settings the packs know of, and
//                  your own choice for each, kept with them
//   setStartLook() what the new tab page shows of a pack, handed only to
//                  Still's own page (StillStartParent.sys.mjs)
//
//   approvalsHost(P)  which packs may run code of their own on this computer
//
// Nothing of a pack goes to websites. Its code runs only in sealed pages
// (ui/slot-guard-firefox.sys.mjs), never here.
import { plainFaces } from "resource://still/StillFont.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  HiddenFrame: "resource://gre/modules/HiddenFrame.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs"
});

/* ------------------------------------------------------------- the folder */

const dataHome = Services.env.get("XDG_DATA_HOME") || PathUtils.join(Services.dirsvc.get("Home", Ci.nsIFile).path, ".local", "share");
const dir = Services.prefs.getStringPref("still.packs.testDir", "") || PathUtils.join(dataHome, "still", "packs");
const statePath = PathUtils.join(dir, "state.json");
const ownPath = PathUtils.join(dir, "apps", "still.json");
const lockPath = PathUtils.join(dir, ".lock");
const approvalsPath = PathUtils.join(dir, "approvals.json");
const PRINT = /^[0-9a-f]{64}$/;
const STALE_MS = 10000; // a lock older than this was left behind (PACK-FORMAT.md)
const WAIT_MS = 2000;
const pause = (ms) => new Promise((resolve) => lazy.setTimeout(resolve, ms));

const archive = (print) => PathUtils.join(dir, "files", `${print}.stillpack`);
const bytesOf = async (path) => await IOUtils.exists(path) ? IOUtils.read(path) : new Uint8Array();
const textOf = (bytes) => bytes.length ? new TextDecoder().decode(bytes) : null;
async function sha(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
const hashOf = async (state, app) => `${await sha(state)}\n${await sha(app)}`;
const stampOf = async (path) => {
  try { const { lastModified, size } = await IOUtils.stat(path); return `${lastModified}:${size}`; } catch { return ""; }
};

async function writeAtomic(path, data) {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  await IOUtils.write(path, bytes, { tmpPath: `${path}.${Services.appinfo.processID}.${Math.random().toString(36).slice(2)}.tmp`, flush: true });
}

// packs/.lock, shared with every Still app: made only when it is not there.
async function takeLock() {
  const until = Date.now() + WAIT_MS;
  for (;;) {
    try {
      await IOUtils.writeUTF8(lockPath, String(Services.appinfo.processID), { mode: "create" });
      return () => IOUtils.remove(lockPath, { ignoreAbsent: true });
    } catch (error) {
      if (!await IOUtils.exists(lockPath)) {
        if (Date.now() > until) throw error;
        continue;
      }
      try {
        if (Date.now() - (await IOUtils.stat(lockPath)).lastModified > STALE_MS) { await IOUtils.remove(lockPath, { ignoreAbsent: true }); continue; }
      } catch { continue; }
      if (Date.now() > until) return null;
      await pause(15);
    }
  }
}

/** Two lists that say the same; the order of their keys does not count. */
function sameList(one, other) {
  const flat = (value) => Array.isArray(value) ? value.map(flat)
    : value && typeof value === "object" ? Object.keys(value).sort().map((key) => [key, flat(value[key])]) : value;
  try {
    const lists = [one, other].map((text) => JSON.parse(text));
    if (lists.some((list) => !list || typeof list !== "object" || Array.isArray(list))) return false;
    return JSON.stringify(flat(lists[0])) === JSON.stringify(flat(lists[1]));
  } catch { return false; }
}

function namedIn(stateBytes) {
  let disk = null;
  try { disk = JSON.parse(textOf(stateBytes)); } catch {}
  const found = new Set();
  for (const record of Object.values(disk?.installed || {})) if (PRINT.test(record?.fingerprint || "")) found.add(record.fingerprint);
  for (const record of Array.isArray(disk?.removed) ? disk.removed : []) {
    const print = record?.installed?.fingerprint || record?.fingerprint;
    if (PRINT.test(print || "")) found.add(print);
  }
  return found;
}

/** host for the kit's sharedStore. P is the page's StillUI.packs, win its window. */
export function packsHost(P, win) {
  let seen = null;
  const stamp = async () => (await Promise.all([statePath, ownPath].map(stampOf))).join("/");
  return {
    async read() {
      seen = await stamp();
      const [state, app] = await Promise.all([statePath, ownPath].map(bytesOf));
      const files = {};
      for (const print of namedIn(state)) {
        try {
          const path = archive(print);
          if ((await IOUtils.stat(path)).size <= P.LIMITS.total) files[print] = new win.Uint8Array(await IOUtils.read(path));
        } catch {}
      }
      return { state: await P.packsFolder.read({ state: textOf(state), app: textOf(app), files }, { app: "still" }), hash: await hashOf(state, app) };
    },
    async write(state, hash) {
      await IOUtils.makeDirectory(PathUtils.join(dir, "files"), { createAncestors: true });
      await IOUtils.makeDirectory(PathUtils.join(dir, "apps"), { createAncestors: true });
      // The lock before any look at the folder: the sync service takes away
      // pack files nobody names, so what was there a moment ago may be gone.
      const release = await takeLock();
      if (!release) return { conflict: true };
      try {
        const there = await Promise.all([statePath, ownPath].map(bytesOf));
        if (await hashOf(...there) !== hash) return { conflict: true };
        const have = new win.Set((await IOUtils.getChildren(PathUtils.join(dir, "files")))
          .map((path) => PathUtils.filename(path).replace(/\.stillpack$/, "")).filter((print) => PRINT.test(print)));
        const out = P.packsFolder.write(state, { app: "still", have });
        for (const [print, bytes] of Object.entries(out.files)) if (PRINT.test(print)) await writeAtomic(archive(print), bytes);
        // A list that says the same stays as it is, however it is laid out:
        // when a file was written is the time sync gives what changed in it.
        const now = [];
        for (const [index, [path, text]] of [[statePath, out.state], [ownPath, out.app]].entries()) {
          if (sameList(text, textOf(there[index]))) { now.push(there[index]); continue; }
          await writeAtomic(path, text);
          now.push(new TextEncoder().encode(text));
        }
        seen = await stamp();
        return { ok: true, hash: await hashOf(...now) };
      } finally { await release(); }
    },
    /** Another Still app wrote the lists since the last read or write. */
    changed: async () => seen !== null && await stamp() !== seen
  };
}

/**
 * packs/approvals.json: which packs may run code here, one file every Still app
 * on this computer shares, never synced. host for the kit's hostApprovals. Only
 * whole, exact records are read or written; a file that cannot be read is
 * nobody approved.
 */
export function approvalsHost(P) {
  let seen = null;
  const read = async () => {
    const out = { v: 1, packs: {} };
    try {
      if ((await IOUtils.stat(approvalsPath)).size > 4 * 1024 * 1024) return out;
      for (const [id, record] of Object.entries(JSON.parse(await IOUtils.readUTF8(approvalsPath))?.packs || {})) {
        const good = P.approvalRecord(id, record);
        if (good) out.packs[id] = good;
      }
    } catch { /* no file yet */ }
    return out;
  };
  return {
    async read() { seen = await stampOf(approvalsPath); return read(); },
    async write(changes) {
      await IOUtils.makeDirectory(dir, { createAncestors: true });
      const release = await takeLock();
      if (!release) throw new Error("the packs folder is busy");
      try {
        const now = await read();
        for (const [id, record] of Object.entries(changes || {})) {
          const good = record === null ? null : P.approvalRecord(id, record);
          if (record !== null && !good) continue;
          // A record names the one it was made from (was): a no that another
          // window wrote meanwhile stays (P.approvalAfter).
          const change = good && "was" in record ? { ...good, was: P.approvalRecord(id, record.was) } : good;
          const after = P.approvalAfter(now.packs[id] ?? null, change);
          if (after) now.packs[id] = after; else delete now.packs[id];
        }
        await writeAtomic(approvalsPath, `${JSON.stringify(now, null, 1)}\n`);
        await IOUtils.setPermissions(approvalsPath, 0o600, false);
        seen = await stampOf(approvalsPath);
        return now;
      } finally { await release(); }
    },
    changed: async () => seen !== null && await stampOf(approvalsPath) !== seen
  };
}

/* --------------------------------------------------- pictures and sounds */

const MB = 1024 * 1024;
const PICTURES = ["image/png", "image/webp", "image/svg+xml"];
const SITE_PICTURES = [...PICTURES, "image/x-icon", "image/vnd.microsoft.icon", "image/jpeg", "image/gif"];
const EDGE = 3840, ANSWER_MS = 10000, REST_MS = 15000;

// One hidden, empty page in a sandboxed content process does the decoding. It
// is made when a pack needs it and goes away again when there is no more to do.
let room = null, resting = 0, decoding = Promise.resolve();
function closeRoom() {
  lazy.clearTimeout(resting);
  room?.hidden.destroy();
  room = null;
}
async function openRoom() {
  const hidden = new lazy.HiddenFrame();
  room = { hidden };
  const frame = await hidden.get();
  const browser = frame.document.createXULElement("browser");
  for (const [name, value] of Object.entries({ type: "content", remote: "true", remoteType: "web", messagemanagergroup: "still-decode",
    disableglobalhistory: "true", nodefaultsrc: "true" })) browser.setAttribute(name, value);
  frame.document.documentElement.append(browser);
  await new Promise((resolve) => {
    room.listener = {
      QueryInterface: ChromeUtils.generateQI(["nsIWebProgressListener", "nsISupportsWeakReference"]),
      onStateChange(progress, request, flags) {
        if (progress.isTopLevel && flags & Ci.nsIWebProgressListener.STATE_STOP && flags & Ci.nsIWebProgressListener.STATE_IS_WINDOW) resolve();
      }
    };
    browser.addProgressListener(room.listener, Ci.nsIWebProgress.NOTIFY_STATE_WINDOW);
    browser.loadURI(Services.io.newURI("about:blank"), { triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({}) });
  });
  room.browser = browser;
}
/** One question at a time. An answer that is late or no answer closes the page. */
function decode(name, data) {
  const run = decoding.then(async () => {
    lazy.clearTimeout(resting);
    let timer = 0;
    const late = new Promise((_, reject) => { timer = lazy.setTimeout(() => reject(new Error("The file took too long")), ANSWER_MS); });
    try {
      return await Promise.race([late, (async () => {
        if (!room) await openRoom();
        return room.browser.browsingContext.currentWindowGlobal.getActor("StillDecode").sendQuery(name, data);
      })()]);
    } catch (error) {
      closeRoom();
      throw error;
    } finally {
      lazy.clearTimeout(timer);
      if (room) resting = lazy.setTimeout(closeRoom, REST_MS);
    }
  });
  decoding = run.catch(() => {});
  return run;
}

/** { width, height, canvas } of a picture file, drawn in a content process.
    size: whole, inside a square of that many pixels. */
export async function safePicture(bytes, type, size = 0, { site = false } = {}) {
  if (!(site ? SITE_PICTURES : PICTURES).includes(type) || !bytes?.length || bytes.length > 4 * MB) throw new Error("Not a picture Still takes");
  const answer = await decode("Still:Picture", { bytes: new Uint8Array(bytes), type, size, edge: EDGE });
  // What came back is pixels and nothing else.
  const { width, height, pixels } = answer || {};
  if (![width, height].every((one) => Number.isInteger(one) && one > 0 && one <= EDGE)
    || ChromeUtils.getClassName(pixels) !== "Uint8ClampedArray" || pixels.length !== width * height * 4) throw new Error("The picture could not be read");
  const canvas = new OffscreenCanvas(width, height);
  canvas.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(pixels), width, height), 0, 0);
  return { width, height, canvas };
}
/** The drawn picture as a data address: exact for icons, light for photos. */
export async function pictureUrl({ canvas }, photo = false) {
  const blob = await canvas.convertToBlob(photo ? { type: "image/webp", quality: 0.92 } : { type: "image/png" });
  return `data:${blob.type};base64,${base64(new Uint8Array(await blob.arrayBuffer()))}`;
}
const base64 = (bytes) => {
  let text = "";
  for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(text);
};

const SOUND_BYTES = 200 * 1024, SOUND_SECONDS = 2.1, RATE = 48000;
/** { rate, channels: [Float32Array] } of a short Ogg sound, or an error. */
export async function safeSound(bytes) {
  if (!bytes?.length || bytes.length > SOUND_BYTES) throw new Error("The sound is too large");
  const answer = await decode("Still:Sound", { bytes: new Uint8Array(bytes), rate: RATE });
  // What came back is samples and nothing else, and no more than two seconds.
  const channels = Array.isArray(answer?.channels) ? answer.channels.slice(0, 2) : [];
  if (!channels.length || channels.some((one) => ChromeUtils.getClassName(one) !== "Float32Array" || !one.length || one.length > RATE * SOUND_SECONDS || one.length !== channels[0].length)) throw new Error("The sound could not be read");
  return { rate: RATE, channels: channels.map((one) => Float32Array.from(one, (v) => Number.isFinite(v) ? Math.max(-1, Math.min(1, v)) : 0)) };
}

/* --------------------------------------------- settings the packs know of */

// The settings in contracts/settings.json live with the packs: a pack may give
// them a new default, your own choice wins, and that choice goes along to
// Still on your other devices (HOME-SYNC.md, Your own in each app). The
// preferences are what the rest of Still reads, content processes too: each
// one mirrors its setting, and a preference changed anywhere in Still (the
// tool button, an agent asked to, a page of settings) is your own choice.
const PREFS = { pages_follow_theme: "still.darkPages", reading_progress: "still.slots.progress", peek_links: "still.peek.enabled",
  dock_slide: "still.tabdock.slide", tool_button: "still.utility.modes" };
const JOINED_PREF = "still.packs.joined"; // what you had set before joined the packs' settings
const isList = (key) => key === "tool_button";
const readPref = (key) => isList(key) ? Services.prefs.getStringPref(PREFS[key], "downloads,agents,history,bookmarks,settings").split(",").filter(Boolean) : Services.prefs.getBoolPref(PREFS[key], true);
const engines = new Set(); // one for each window; the first alive keeps a choice
const waiting = new Map(); // a choice made before the first engine was ready
let mirroring = false;
const choose = (key, value) => {
  const [engine] = engines;
  if (!engine) waiting.set(key, value);
  else if (JSON.stringify(engine.setting(key)) !== JSON.stringify(value)) engine.setUserSetting(key, value);
};
const choices = { observe(subject, topic, pref) {
  if (!mirroring) for (const key of Object.keys(PREFS)) if (PREFS[key] === pref) choose(key, readPref(key));
} };
for (const pref of Object.values(PREFS)) Services.prefs.addObserver(pref, choices);

/** A window's engine is ready: what was set before it joins. Returns what lets go of it. */
export function joinSettings(engine) {
  engines.add(engine);
  if (!Services.prefs.getBoolPref(JOINED_PREF, false)) {
    for (const key of Object.keys(PREFS)) if (Services.prefs.prefHasUserValue(PREFS[key])) waiting.set(key, readPref(key));
    Services.prefs.setBoolPref(JOINED_PREF, true);
  }
  for (const [key, value] of [...waiting]) { waiting.delete(key); choose(key, value); }
  return () => engines.delete(engine);
}

/** The preferences follow what the settings say now. */
export function mirrorSettings(engine) {
  mirroring = true;
  try {
    for (const [key, pref] of Object.entries(PREFS)) {
      const value = engine.setting(key);
      if (isList(key) ? !Array.isArray(value) : typeof value !== "boolean") continue;
      if (JSON.stringify(readPref(key)) === JSON.stringify(value)) continue;
      if (isList(key)) Services.prefs.setStringPref(pref, value.join(",")); else Services.prefs.setBoolPref(pref, value);
    }
  } finally { mirroring = false; }
}

/* ----------------------------------------------------------- the new tab */

let start = { look: { vars: {}, sections: ["brand", "search"], logo: "", picture: "", veil: 0, font: [] }, version: 0 };
const pages = new Set();
/** Only plain values: names of Still's own tokens, colours and numbers. */
const VALUE = /^[#a-z0-9(),.%\s-]{1,120}$/i;
/** A look in words, to see whether it is another one. A font is a new list only when it is another font (StillFont.sys.mjs). */
const words = ({ font, ...look }) => JSON.stringify(look);
// What the next start has to know before the packs are read: nothing for Still's own look, or the
// theme and, where a pack changes it, the canvas in it ("dark #1b1512"). See firstLook and groundOf.
const FIRST_PREF = "still.packs.firstLook";
const plain = words(start.look);
let known;
const lookKnown = new Promise((resolve) => { known = resolve; });
export function setStartLook({ vars = {}, sections, logo = "", picture = "", veil = 0, theme = "", font = [] }) {
  const clean = {};
  for (const [name, value] of Object.entries(vars)) if (/^--still-[a-z0-9-]+$/.test(name) && VALUE.test(value) && !/url\s*\(/i.test(value)) clean[name] = value;
  const image = (url) => /^data:image\/(png|webp);base64,[a-z0-9+/=]*$/i.test(url) ? url : "";
  const look = { vars: clean, sections: sections.filter((name) => ["brand", "search", "sites", "bookmarks"].includes(name)),
    logo: image(logo), picture: image(picture), veil: Math.max(0, Math.min(1, Number(veil) || 0)), font: plainFaces(font) };
  const first = words(look) === plain && !font.length ? "" : `${theme} ${clean["--still-canvas"] || ""}`.trim();
  if (first !== Services.prefs.getStringPref(FIRST_PREF, "")) Services.prefs.setStringPref(FIRST_PREF, first);
  known();
  const same = look.font.length === start.look.font.length && look.font.every((face, i) => face.bytes === start.look.font[i].bytes);
  if (same && words(look) === words(start.look)) return;
  start = { look, version: start.version + 1 };
  for (const page of pages) page.look();
}
export const startLook = () => start.look;
/** The look for a page about to be drawn. Right after a start with a pack it waits for the pack, a moment at most. */
export async function firstLook() {
  if (Services.prefs.getStringPref(FIRST_PREF, "")) await Promise.race([lookKnown, new Promise((resolve) => lazy.setTimeout(resolve, 2000))]);
  return start.look;
}
/** The pack's canvas as it was last seen in this theme, "" for Still's own. */
export function groundOf(theme) {
  const [was, ...canvas] = Services.prefs.getStringPref(FIRST_PREF, "").split(" ");
  return was === theme && theme !== "oled" ? canvas.join(" ") : "";
}
export const startPages = pages;

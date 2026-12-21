// The same state.json and apps/<id>.json as Still Music. Keep the engine's
// unpacked bytes in memory only. Only a verified digest becomes a file name.
const dataHome = Services.env.get("XDG_DATA_HOME") || PathUtils.join(Services.dirsvc.get("Home", Ci.nsIFile).path, ".local", "share");
const dir = Services.prefs.getStringPref("still.packs.testDir", "") || PathUtils.join(dataHome, "still", "packs");
const statePath = PathUtils.join(dir, "state.json");
const ownPath = PathUtils.join(dir, "apps", "still.json");
const archive = fp => {
  if (typeof fp !== "string" || !/^[a-f0-9]{64}$/.test(fp)) throw new Error("Invalid pack fingerprint");
  return PathUtils.join(dir, "files", fp + ".stillpack");
};
const read = async path => await IOUtils.exists(path) ? IOUtils.readJSON(path) : null;
const stamp = async path => {
  try {
    const s = await IOUtils.stat(path);
    return s.lastModified + ":" + s.size;
  } catch { return ""; }
};
const revision = async () => (await Promise.all([statePath, ownPath].map(stamp))).join("/");
let writing = Promise.resolve();

export async function folder(P, win) {
  let last, busy = false, pending = 0;
  const known = new Set();
  const originals = new Map();
  const encode = bytes => {
    let s = "";
    for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768));
    return win.btoa(s);
  };
  async function unpack(rec) {
    const files = await P.readZip(new win.Uint8Array(await IOUtils.read(archive(rec.fingerprint))));
    if (await P.fingerprint(files) !== rec.fingerprint) throw new Error("Still pack changed on disk");
    known.add(rec.fingerprint);
    const manifest = JSON.parse(new TextDecoder().decode(files.get("still-pack.json")));
    return { ...rec, manifest, files: Object.fromEntries([...files].map(([key, bytes]) => [key, encode(bytes)])) };
  }
  async function load() {
    await writing;
    last = await revision();
    const state = await read(statePath) || {};
    const own = await read(ownPath);
    state.apps = { still: own?.list || { follow: true } };
    state.user = own?.user;
    for (const [id, rec] of Object.entries(state.installed || {})) {
      try {
        const full = await unpack(rec);
        if (full.manifest.id !== id) throw new Error("Wrong pack id");
        state.installed[id] = full;
      } catch (error) { console.warn(error); delete state.installed[id]; }
    }
    const removed = [];
    for (const r of state.removed || []) {
      try { removed.push({ ...r, installed: await unpack(r.installed) }); } catch (error) { console.warn(error); }
    }
    state.removed = removed;
    return state;
  }
  const initial = await load();
  const save = data => {
    const files = new Map();
    function slim({ fingerprint, source, added, files: encoded }) {
      if (!known.has(fingerprint)) {
        const bytes = Object.fromEntries(Object.entries(encoded).map(([k, v]) =>
          [k, win.Uint8Array.from(win.atob(v), c => c.charCodeAt(0))]));
        files.set(fingerprint, originals.get(fingerprint) || P.writeZip(bytes));
      }
      return { fingerprint, source, added };
    }
    const shared = JSON.stringify({ v: 1, shared: data.shared,
      installed: Object.fromEntries(Object.entries(data.installed).map(([id, r]) => [id, slim(r)])),
      removed: data.removed.map(r => ({ ...r, installed: slim(r.installed) })) });
    const own = JSON.stringify({ list: data.apps.still, user: data.user });
    pending++;
    writing = writing.then(async () => {
      await IOUtils.makeDirectory(PathUtils.parent(ownPath), { createAncestors: true });
      await IOUtils.makeDirectory(PathUtils.join(dir, "files"), { createAncestors: true });
      const tmp = path => ({ tmpPath: path + "." + Services.appinfo.processID + ".tmp" });
      for (const [fp, bytes] of files) {
        const path = archive(fp);
        await IOUtils.write(path, bytes, tmp(path));
        known.add(fp);
      }
      await IOUtils.writeUTF8(ownPath, own, tmp(ownPath));
      await IOUtils.writeUTF8(statePath, shared, tmp(statePath));
      last = await revision();
    }).catch(error => {
      console.error(error);
      win.parent.StillChrome?.showToast("Could not save packs");
    }).finally(() => pending--);
  };
  return {
    load: () => initial, save,
    async add(engine, input, options) {
      // Preserve the original archive when it uses canonical entry names.
      // Let the kit handle JSON, folder imports and invalid files normally.
      if (!(input instanceof win.Blob) || /\.json$/i.test(input.name) || input.size > P.LIMITS.total)
        return engine.add(input, options);
      const bytes = new win.Uint8Array(await input.arrayBuffer());
      let fp;
      try { fp = await P.fingerprint(await P.readZip(bytes)); } catch { return engine.add(bytes, options); }
      originals.set(fp, bytes);
      try { return await engine.add(bytes, options); } finally { originals.delete(fp); }
    },
    async changed() {
      if (busy || pending) return false;
      busy = true;
      try { return (await revision()) !== last && !pending; } finally { busy = false; }
    },
    flushed: () => writing
  };
}

// A process-wide sheet scoped to this extension's own origin. Never style
// unrelated websites, and never send a pack manifest or its files to them.
let sheet, previous = "";
export function stylePages(origin, vars, logo) {
  if (!/^moz-extension:\/\/[a-f0-9-]+\/$/.test(origin)) return;
  const aliases = { "--background": "--still-canvas", "--text": "--still-text", "--muted": "--still-muted",
    "--link": "--still-accent", "--focus": "--still-accent", "--field": "--still-pill" };
  const page = { ...vars };
  for (const [key, name] of Object.entries(aliases)) if (vars[name]) page[key] = vars[name];
  const body = Object.entries(page).map(([k, v]) => k + ":" + v + " !important;").join("");
  const css = body || logo ? `@-moz-document url-prefix("${origin}") {
    :root { ${body} }
    ${page["--text"] ? ":root, body { color:var(--text) !important }" : ""}
    ${page["--background"] ? ":root, body { background-color:var(--background) !important }" : ""}
    ${logo ? `.st-search-mark { mask: url("${logo}") center/contain no-repeat !important; background:currentColor !important } .st-search-mark > * { display:none !important }` : ""}
  }` : "";
  if (css === previous) return;
  const service = Cc["@mozilla.org/content/style-sheet-service;1"].getService(Ci.nsIStyleSheetService);
  if (sheet) service.unregisterSheet(sheet, service.USER_SHEET);
  sheet = css ? Services.io.newURI("data:text/css;charset=utf-8," + encodeURIComponent(css)) : null;
  if (sheet) service.loadAndRegisterSheet(sheet, service.USER_SHEET);
  previous = css;
}

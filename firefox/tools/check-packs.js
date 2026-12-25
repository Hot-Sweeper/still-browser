const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { launch } = require('./session');
const { packBytes, addPack, checkPacksPage, wideFont } = require('./fixture-pack');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const demo = {
  format: 1, id: 'org.example.tide', name: 'Tide', version: '1.0.0', author: 'Browser tests',
  options: [{ key: 'accent', type: 'color', title: 'Water', default: '#5be5d2' }],
  look: [{ colors: { dark: { 'still-canvas': '#0a252c', 'still-text': '#dcfff9', 'still-muted': '#9bc4c8',
    'still-pill': '#183d45', 'still-accent': { option: 'accent' } } } }],
  settings: [{ values: { peek_links: false } }],
  images: [{ files: { logo: 'images/tide.svg' } }]
};
const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M2 9Q7 3 12 9T22 9M2 15Q7 9 12 15T22 15"/></svg>';

(async () => {
  const session = await launch({ headless: true, extension: true, args: ['--width','1200','--height','760'], prefs: { 'still.language': 'en' } });
  const m = session.marionette;
  const run = script => m.run(`const f=document.getElementById("still-pages"), w=f?.contentWindow, e=w?.engine, root=document.documentElement; ${script}`);
  const shot = async name => {
    await wait(550);
    if (process.argv[2]) fs.writeFileSync(path.join(process.argv[2], name+'.png'), Buffer.from(await m.screenshot(), 'base64'));
  };
  // Out of Packs, back in Settings, and out of there.
  const leave = async () => {
    await run('w.document.querySelector(".st-settings-close").click()');
    await wait(700);
    assert(await run('return !!w.document.querySelector("[data-row=packs]")'), 'Packs closes to Settings');
    await run('w.document.querySelector(".st-settings-close").click()');
    await wait(300);
  };
  try {
    await m.chrome();
    await wait(2000);
    assert.equal(await run('return f.dataset.error || ""'), "");
    await run(`const url=WebExtensionPolicy.getByID('still-prototype@tim.local').getURL('newtab.html');
      gBrowser.selectedBrowser.fixupAndLoadURIString(url,{triggeringPrincipal:Services.scriptSecurityManager.getSystemPrincipal()});`);
    await wait(1300);
    assert.equal(await run('return e.layout().name'), 'still');
    await run('document.querySelector("#still-chrome").classList.add("open")');
    await shot('default');
    await run('StillChrome.showSettings()');
    await wait(1500);
    await run('w.document.querySelector("[data-row=packs]").click()');
    await shot('packs');
    assert(await run('return !!w.document.querySelector(".st-packs input[type=file]")'));
    await run(`w.document.querySelector('[data-id="app.still.base"] .st-pack-head').click();
      `); await leave();
    await shot('base');
    assert(await run('return root.hasAttribute("still-base") && f.parentNode.hidden && gBrowser.selectedBrowser.getBoundingClientRect().top >= 98'));
    await run('StillChrome.beginEdit(gBrowser.selectedTab)');
    assert(await run('return document.activeElement.matches("#still-address .site input")'));
    await run(`const field=document.activeElement;
      field.value=WebExtensionPolicy.getByID("still-prototype@tim.local").getURL("newtab.html#base");
      field.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}))`);
    await wait(800);
    assert(await run('return gBrowser.selectedBrowser.currentURI.spec.endsWith("newtab.html#base")'));
    await run('gBrowser.selectedBrowser.focus(); StillChrome.applyTheme("dark"); StillChrome.showSettings()');
    await wait(1200);
    await run(`w.document.querySelector("[data-row=packs]").click();
      const zip=w.StillUI.packs.writeZip({"still-pack.json": ${JSON.stringify(JSON.stringify(demo))}, "images/tide.svg": ${JSON.stringify(svg)}});
      const dt=new w.DataTransfer();
      dt.items.add(new w.File([zip],"tide.stillpack",{type:"application/zip"}));
      const input=w.document.querySelector("input[type=file]");
      input.files=dt.files;
      input.dispatchEvent(new w.Event("change"));`);
    await wait(950);
    await shot('options');
    await leave();
    await shot('demo');
    assert.equal(await run('return getComputedStyle(document.getElementById("still-chrome")).getPropertyValue("--still-canvas").trim()'), '#0a252c');
    // The window itself, and with it every prompt, keeps Still's own colours.
    assert.notEqual(await run('return getComputedStyle(root).getPropertyValue("--still-canvas").trim()'), '#0a252c');
    await m.content();
    assert.equal(await m.run('return getComputedStyle(document.documentElement).getPropertyValue("--still-canvas").trim()'), '#0a252c');
    await m.chrome();
    assert.equal(await run('return Services.prefs.getBoolPref("still.peek.enabled",true)'), false);
    await run('return w.flushed()');
    const dir = path.join(session.profileDir, 'still-packs');
    const state = JSON.parse(fs.readFileSync(path.join(dir,'state.json')));
    const archive = path.join(dir,'files',state.installed[demo.id].fingerprint+'.stillpack');
    assert(fs.existsSync(archive));
    if (process.argv[2]) fs.copyFileSync(archive, path.join(process.argv[2], 'Tide-1.0.0.stillpack'));
    await run('e.setPart("org.example.tide","settings",false); e.move("org.example.tide",1); e.setOption("org.example.tide","accent","#99ffff")');
    assert.equal(await run('return Services.prefs.getBoolPref("still.peek.enabled",true)'), true);
    await run(`w.openPacks(); const row='[data-id="org.example.tide"]';
      if(!w.document.querySelector(row+' [data-act="remove"]')) w.document.querySelector(row+' .st-pack-head').click();
      w.document.querySelector(row+' [data-act="remove"]').click()`);
    assert(await run('return !e.resolved.images.logo'));
    await run('w.document.querySelector(".st-toast-action").click(); return w.flushed()');
    assert(await run('return !!e.resolved.images.logo'));
    state.shared.packs['app.still.base'].on = false;
    fs.writeFileSync(path.join(dir,'state.json'),JSON.stringify(state,null,2));
    await wait(2700);
    assert(await run('return !root.hasAttribute("still-base") && !!e.resolved.images.logo'));
    // The new tab page: a pack's picture, its logo, and the sections in its
    // order, with real pages in them.
    await m.runAsync(`const done = arguments[arguments.length - 1];
      const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs");
      Services.prefs.setStringPref("still.language", "de");
      Promise.all([PlacesUtils.history.insert({ url: "https://often.example/", title: "Often", visits: [{ date: new Date() }] }),
        PlacesUtils.bookmarks.insert({ parentGuid: PlacesUtils.bookmarks.unfiledGuid, url: "https://marked.example/", title: "Marked" })]).then(() => done(1), (error) => done(String(error)));`);
    await run('e.remove("org.example.tide"); StillChrome.applyTheme("oled")');
    assert.equal((await addPack(m, await packBytes())).ok, true);
    await wait(1500);
    await run('gBrowser.selectedBrowser.reload()');
    await wait(1500);
    await m.content();
    const start = await m.run(`return { order: [...document.getElementById("page").children].filter((n) => !n.hidden && getComputedStyle(n).display !== "none" && (n.dataset.section || n.id === "brand" || n.id === "bar")).sort((a, b) => a.style.order - b.style.order).map((n) => n.dataset.section || n.id),
      picture: getComputedStyle(document.documentElement).backgroundImage.includes("data:image/webp"), body: getComputedStyle(document.body).backgroundColor,
      titles: [...document.querySelectorAll(".start-section h2")].map((n) => n.textContent), links: [...document.querySelectorAll(".start-pages a")].map((n) => n.href) }`);
    await m.chrome();
    assert.deepEqual(start.order, ['bookmarks', 'bar', 'brand', 'sites']);
    assert.deepEqual([start.picture, start.body], [true, 'rgba(0, 0, 0, 0)'], 'the picture shows, in OLED too');
    assert.deepEqual(start.titles.sort(), ['Lesezeichen', 'Oft besucht']);
    assert(start.links.includes('https://often.example/') && start.links.includes('https://marked.example/'));
    // A pack with an option of every type: all of them on the page, and the
    // slider moves what it says (corners 0 are 0, in the window and the page).
    await run('StillChrome.showSettings()');
    await wait(900);
    await checkPacksPage(m);
    await run(`const input = w.document.querySelector('[data-option="round"] input'); input.value = "0"; input.dispatchEvent(new w.Event("input", { bubbles: true }));`);
    await wait(700);
    await shot('every-option');
    assert.deepEqual(await run(`const main = w.document.querySelector('[data-option="round"]'); return [e.row("org.still-test.carnival").options.find((o) => o.key === "round").value, /^0\\D|^0$/.test(main.querySelector(".st-slide-value").textContent.trim()),
      ...["#still-address .site", "#still-address .site-lock", "#still-address .nav-control", "#still-chrome .top-control", "#still-chrome .slot-close", "#still-chrome .slot"].map((name) => parseFloat(getComputedStyle(document.querySelector(name)).borderTopLeftRadius))]`), [0, true, 0, 0, 0, 0, 0, 0]);
    await m.content();
    assert.deepEqual(await m.run('return [".st-search", ".start-pages a"].map((name) => parseFloat(getComputedStyle(document.querySelector(name)).borderTopLeftRadius))'), [0, 0]);
    await m.chrome();
    // In a column the window's buttons stand together at the end of the first
    // row, wherever the pack put them; a toast's Undo is clear of the bar below.
    for (const side of ['left', 'right']) {
      await run(`e.setUserLayout("base", { "tabs.position": "${side}", "address.position": "bottom" })`);
      await wait(500);
      const at = await run(`const box = (name) => { const r = document.querySelector("#still-chrome " + name).getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.right)]; };
        return [box(".close-control"), box(".maximize-control:not([hidden]), .minimize-control"), box(".minimize-control"), Math.round(document.getElementById("still-chrome").getBoundingClientRect().right), Math.min(...[...document.querySelectorAll("#still-chrome .top-control")].filter((n) => n.getClientRects().length).map((n) => Math.round(n.getBoundingClientRect().top)))]`);
      assert.deepEqual([at[1][1], at[2][1], at[4]], [at[0][1], at[0][1], at[0][1]], `${side}: one row, the first (${JSON.stringify(at)})`);
      assert(at[0][0] > at[2][0] && at[3] - at[0][2] < 24, `${side}: Close is the last of it (${JSON.stringify(at)})`);
    }
    await run('w.StillUI.toast("Removed", { action: "Undo", onAction() {} })');
    await wait(700);
    const clear = await run('const b = w.document.querySelector(".st-toast button").getBoundingClientRect(); return document.getElementById("still-address").getBoundingClientRect().top - f.getBoundingClientRect().top - b.bottom');
    assert(clear >= 8, `Undo stands above the address bar (${clear} px)`);
    // A pack's font, written new (StillFont.sys.mjs): on the bar, in Settings and on the new tab page.
    const FAMILY = 'Still Pack org.still-test.letters', lettersPack = async (font) => addPack(m, await packBytes('carnival', (manifest) => { manifest.id = 'org.still-test.letters'; manifest.look[0].type.font = font; return manifest; }, { 'fonts/wide.ttf': await wideFont(), 'fonts/letters.woff2': new Uint8Array(fs.readFileSync(path.join(__dirname, '../chrome/content/fonts/InterVariable.woff2'))) }));
    // Are the pack's words much wider than Inter's (Inter itself is narrower in large sizes), and which font the parts ask for.
    const TELL = `const tell = (win, nodes) => { const pen = win.document.createElement("canvas").getContext("2d"), wide = (font) => { pen.font = "40px " + font; return pen.measureText("Schöne Wörter").width; };
      return [[...win.document.fonts].filter((face) => face.family.includes("Still Pack")).map((face) => face.status), wide('"${FAMILY}", monospace') / wide('"Still Inter", Inter') > 1.8, nodes.map((node) => win.getComputedStyle(node).fontFamily.includes("${FAMILY}"))]; };`;
    const everywhere = async () => {
      await run('StillChrome.showSettings()');
      await wait(1300);
      const own = await run(`${TELL} return [tell(window, ["#still-chrome .slot", "#still-address", "#still-address .site", "#notification-popup"].map((one) => document.querySelector(one))),
        tell(w, [w.document.querySelector(".st-settings-row strong"), Object.assign(w.document.querySelector(".st-settings").appendChild(w.document.createElement("p")), { className: "st-trusted" })])]`);
      await shot('font-settings');
      await run('StillChrome.hideSettings()');
      await m.content();
      const start = await m.run(`${TELL} return tell(window, [document.body, document.querySelector(".st-search input")])`);
      await m.chrome();
      return [...own, start];
    };
    await leave();
    const letters = await lettersPack('fonts/wide.ttf');
    assert.deepEqual([letters.ok, letters.left.filter((where) => where.includes('type.font'))], [true, []], 'a .ttf is taken');
    await wait(900);
    await shot('font');
    assert.deepEqual(await everywhere(), [[['loaded'], true, [true, true, false, false]], [['loaded'], true, [true, false]], [['loaded'], true, [true, true]]], 'its words are everywhere but in the address, a question and a part no pack may touch');
    await run('return e.setOn("org.still-test.letters", false)');
    await wait(700);
    for (const [faces, , worn] of await everywhere()) assert.deepEqual([faces, worn.includes(true)], [[], false], 'off again, no page keeps it');
    // Another kind of font file is never opened, and the Packs page says so.
    await run('return e.remove("org.still-test.letters")');
    const odd = await lettersPack('fonts/letters.woff2');
    assert.deepEqual([odd.ok, odd.left.some((where) => where.endsWith('type.font'))], [true, true]);
    assert.match(await run('return JSON.stringify(e.row("org.still-test.letters"))'), /cannot read this font file/);
    // The looks that come along with Still: a tile puts one on, letters and all, and Still's own takes it off.
    await run('e.remove("org.still-test.letters"); e.remove("org.still-test.carnival"); StillChrome.showSettings()');
    await wait(1200);
    await run('w.document.querySelector("[data-row=packs]").click()');
    for (let i = 0; i < 40 && !await run('return !!w.document.querySelector(\'[data-look="still.theme.velvet"]\')'); i++) await wait(150);
    await run(`w.document.querySelector(".st-looks").scrollIntoView()`);
    await shot('looks');
    const worn = () => run(`return [e.list().filter((p) => p.on && p.id.startsWith("still.theme.")).map((p) => p.id), [...document.fonts].filter((face) => face.family.includes("Still Pack still.theme.velvet")).map((face) => face.status), getComputedStyle(document.getElementById("still-chrome")).fontFamily.includes("Still Pack still.theme.velvet")]`);
    await run(`w.document.querySelector('[data-look="still.theme.velvet"]').click()`);
    await wait(2500);
    await shot('look-velvet');
    assert.deepEqual(await worn(), [['still.theme.velvet'], ['loaded', 'loaded'], true], 'Velvet is on, in both its weights');
    await run(`w.document.querySelector('[data-look=""]').click()`);
    await wait(700);
    assert.deepEqual(await worn(), [[], [], false], 'and Still again');
    console.log('PASS desktop packs');
  } finally { await session.stop(); }
})().catch(error => { console.error(error); process.exitCode = 1; });

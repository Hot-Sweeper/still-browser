const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { launch } = require('./session');
const { packBytes, addPack } = require('./fixture-pack');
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
    console.log('PASS desktop packs');
  } finally { await session.stop(); }
})().catch(error => { console.error(error); process.exitCode = 1; });

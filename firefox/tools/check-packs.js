const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { launch } = require('./session');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const demo = {
  format: 1, id: 'org.example.tide', name: 'Tide', version: '1.0.0', author: 'Still',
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
    console.log('PASS desktop packs');
  } finally { await session.stop(); }
})().catch(error => { console.error(error); process.exitCode = 1; });

// Test both desktop locales in disposable profiles. Optional screenshot folder.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { launch } = require('./session');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function check(language) {
  const de = language === 'de';
  const session = await launch({ headless: true, prefs: { 'still.language': language, 'still.agent.enabled': false },
    args: ['--width', '1100', '--height', '850'] });
  const m = session.marionette;
  const shot = async name => {
    if (process.argv[2]) fs.writeFileSync(path.join(process.argv[2], language + '-' + name + '.png'), Buffer.from(await m.screenshot(), 'base64'));
  };
  try {
    await m.chrome();
    await wait(1600);
    await m.run(`Services.prefs.setStringPref("still.search.custom", JSON.stringify([
      { id: "custom-test", name: "Test", url: "http://127.0.0.1:1/?q={q}" }
    ])); StillChrome.showSettings()`);
    await wait(1500);
    const groups = await m.run('return [...document.querySelectorAll("#still-settings h3")].map(n => n.textContent)');
    console.log(language, groups);
    assert.equal(groups.at(-1), 'Updates');
    assert(groups.includes(de ? 'Zuhause' : 'Home'));
    assert.equal(await m.run('return document.documentElement.getAttribute("still-theme")'), 'oled');
    await m.run('document.querySelector("#still-settings .theme-swatch").scrollIntoView({block:"start"})');
    await wait(450);
    await shot('settings');
    const track = await m.run(`const knob = document.querySelector('#still-settings [aria-checked=true] .st-switch');
      return [knob.offsetWidth, knob.offsetHeight, getComputedStyle(knob).backgroundColor, getComputedStyle(knob).getPropertyValue('--st-k')]`);
    console.log(track);
    assert.deepEqual(track.slice(0, 2), [34, 20]);
    assert.equal(Number(track[3]), 1);
    await m.run(`document.querySelector('[data-id="custom-test"]').click();
      document.querySelector("#still-settings .logo-remove").click();`);
    assert.equal(await m.run('return Services.prefs.getStringPref("still.search.custom")'), '[]');
    await m.run('document.querySelector("#still-toast button").click()');
    assert.equal(await m.run('return Services.prefs.getStringPref("still.search.engine")'), 'custom-test');
    assert.equal(await m.run('return JSON.parse(Services.prefs.getStringPref("still.search.custom"))[0].id'), 'custom-test');
    const toggle = 'document.querySelector("#still-settings [data-section=agents] [role=switch]")';
    await m.run(toggle + '.click()');
    await wait(400);
    assert.equal(await m.run('return !document.querySelector(".agent-consent").hidden && !Services.prefs.getBoolPref("still.agent.enabled")'), true);
    await m.run('document.querySelector(".agent-consent").scrollIntoView({block:"center"})');
    await wait(400);
    await shot('consent');
    await m.run('document.querySelector(".agent-consent button").click(); document.querySelector("#still-settings .agent-gallery-close").click()');
    await wait(450);
    await m.run(`[...document.querySelectorAll(".slot")].find(n => n.stillTab).dispatchEvent(new MouseEvent("contextmenu", {bubbles:true, cancelable:true, clientX:innerWidth-3,clientY:innerHeight-3}))`);
    await wait(250);
    const menu = await m.run(`const el = document.querySelector(".st-menu"); const r = el.getBoundingClientRect();
      return [el.lastElementChild.textContent, r.right <= innerWidth && r.bottom <= innerHeight, getComputedStyle(el).animationDuration]`);
    console.log(menu);
    assert.equal(menu[0], de ? 'Slot schließen' : 'Close slot');
    assert.equal(menu[1], true);
    assert.equal(menu[2], '0.19s');
    await shot('menu');
    await m.run('window.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape"}))');
    assert.equal(await m.run('return !!document.querySelector(".st-menu")'), false);
  } finally { await session.stop(); }
}

(async () => { for (const language of ['de', 'en']) await check(language); })()
  .catch(error => { console.error(error); process.exitCode = 1; });

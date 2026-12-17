// A visited subpage supplies the icon for a suggested site and its bare domain.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { launch } = require('./session');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const out = process.argv[2];
const host = new URL('https://agentfähig.de').hostname;
const mark = 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><circle cx="16" cy="16" r="16" fill="#2872df"/><path d="M8 23L16 7L24 23M12 18H20" fill="none" stroke="white" stroke-width="3"/></svg>').toString('base64');

async function main() {
  const session = await launch({ headless: true, args: ['--width','1100','--height','760'],
    prefs: { 'network.dns.localDomains': host, 'still.theme': 'oled' } });
  const m = session.marionette;
  const shot = async name => {
    if (out) fs.writeFileSync(path.join(out, name + '.png'), Buffer.from(await m.screenshot(), 'base64'));
  };
  try {
    await m.chrome();
    await wait(1800);
    assert.equal(await m.runAsync(`const done = arguments[arguments.length - 1];
      const url = "https://" + arguments[0] + "/docs";
      (async () => {
        await PlacesUtils.history.insert({url, title: "Agentfähig Docs", visits: [{date: new Date()}]});
        await PlacesUtils.favicons.setFaviconForPage(Services.io.newURI(url), Services.io.newURI(url + "/logo.svg"), Services.io.newURI(arguments[1]), 0, false);
        gBrowser.selectedBrowser.fixupAndLoadURIString(window.BROWSER_NEW_TAB_URL, {triggeringPrincipal:Services.scriptSecurityManager.getSystemPrincipal()});
        done(true);
      })().catch(e => done(String(e)))`, [host, mark]), true);
    await wait(1500);
    await m.content();
    const type = (selector, value) => m.run(`const input = document.querySelector(arguments[0]);
      input.focus(); input.value = arguments[1]; input.dispatchEvent(new Event('input',{bubbles:true}));`, [selector, value]);
    await type('#search-input', 'agentfähig.de');
    await wait(1100);
    const icons = await m.run('return document.querySelectorAll("#search-form img.site-icon").length');
    await m.chrome();
    await shot('pill');
    console.log('Start page icons', icons);
    assert.equal(icons, 2);
    await m.content();
    await m.run('document.querySelector("#search-form").requestSubmit()');
    await wait(1300);
    await m.chrome();
    assert.equal(await m.run('return gBrowser.selectedBrowser.currentURI.host'), host);
    await m.run('StillChrome.beginEdit(gBrowser.selectedTab)');
    await wait(350);
    await type('.slot-inline input', 'agent');
    await wait(900);
    await shot('slot');
    assert.ok(await m.run('return document.querySelector(".address-row.page img")?.naturalWidth > 0'));
    assert.ok(await m.run('return document.querySelector(".slot-inline img")?.naturalWidth > 0'));
    await type('.slot-inline input', 'agentfähig.de#start');
    await wait(600);
    assert.match(await m.run('return document.querySelector(".address-row.selected").textContent'), /Go to agentfähig.de#start/);
    console.log('Address, navigation and both icon lists passed.');
  } finally { await session.stop(); }
}
main().catch(e => { console.error(e); process.exitCode = 1; });

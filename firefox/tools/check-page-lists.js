// Exercise large lists and bookmark transactions in a disposable profile.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { launch } = require('./session');
const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));

async function main() {
  const session = await launch({ headless: true, args: ['--width', '1280', '--height', '900'] });
  const m = session.marionette;
  const mark = 'data:image/svg+xml;base64,' + fs.readFileSync(path.join(__dirname, '../chrome/content/still-mark.svg')).toString('base64');
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end(`<title>First saved page</title><link rel="icon" href="${mark}">`);
  });
  const until = async (condition) => {
    for (let i = 0; i < 80; i++) {
      if (await m.run('return ' + condition)) return;
      await wait(75);
    }
    throw new Error('Timed out waiting for ' + condition + ': ' + await m.run('return document.querySelector(".utility-panel").textContent.slice(0,160) + " / " + document.querySelector("#still-toast").textContent'));
  };
  const button = 'document.querySelector(".utility-button").click()';
  const open = async mode => {
    await m.run('StillChrome.state.utilityMode = arguments[0];' + button, [mode]);
    await until('document.querySelectorAll(".history-row").length === 16');
  };
  const type = value => m.run('const s = document.querySelector(".history-search"); s.value = arguments[0]; s.dispatchEvent(new Event("input"));', [value]);
  const key = value => m.send('WebDriver:PerformActions', { actions: [{ type: 'key', id: 'keys', actions: [{ type: 'keyDown', value }, { type: 'keyUp', value }] }] });
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const url = 'http://127.0.0.1:' + server.address().port + '/first';
    await m.chrome();
    await wait(1500);
    assert.equal(await m.runAsync(`const [url, mark, done] = arguments;
      (async () => {
        StillChrome.applyTheme("oled");
        const b = PlacesUtils.bookmarks;
        await b.insert({parentGuid:b.toolbarGuid, url, title:"First saved page", dateAdded:new Date(1000000000000)});
        const pages = Array.from({length:240}, (_,i) => ({url:"https://example.org/page/" + i, title:"Guide " + i, visits:[{date:new Date(Date.now()-1000*i)}]}));
        await PlacesUtils.history.insertMany(pages);
        await b.insertTree({guid:b.unfiledGuid, children:pages.slice(0,24).map(({url,title})=>({url,title}))});
        for (const page of pages.slice(0,5)) {
          await PlacesUtils.favicons.setFaviconForPage(Services.io.newURI(page.url), Services.io.newURI(page.url + "/icon.svg"), Services.io.newURI(mark), 0, false);
        }
        done(true);
      })().catch(e=>done(String(e)));`, [url, mark]), true);
    await open('history');
    await m.run('const l=document.querySelector(".history-list"); l.scrollTop=l.scrollHeight;');
    await until('document.querySelectorAll(".history-row").length === 32');
    await m.run(button);
    await open('bookmarks');
    await type('guide');
    await until('document.querySelectorAll(".history-row mark").length === 16');
    await m.run('const l=document.querySelector(".history-list"); l.scrollTop=l.scrollHeight;');
    await until('document.querySelectorAll(".history-row").length === 24');
    await until('document.querySelectorAll(".history-icon img").length >= 5');
    await type('guide 23');
    assert.equal(await m.run('return document.querySelectorAll(".history-row").length'), 1);
    await key('\uE015');
    await key('\uE00C');
    await until('document.querySelector(".history-search")?.value === ""');
    assert.equal(await m.run('return document.activeElement.className'), 'history-search');
    await type('mozilla');
    await wait(500);
    if (process.argv[2]) fs.writeFileSync(path.join(process.argv[2], 'search.png'), Buffer.from(await m.screenshot(), 'base64'));
    await type('[');
    assert.equal(await m.run('return document.querySelectorAll(".history-row").length'), 0);
    await m.run('document.querySelector(".page-search-clear").click()');
    await type('first saved');
    await key('\uE015');
    assert.equal(await m.run('return document.activeElement.title'), url);
    await key('\uE013');
    await key('\uE007');
    await until('gBrowser.selectedBrowser.currentURI.spec === ' + JSON.stringify(url));
    await open('bookmarks');
    await until('document.querySelector(".utility-list-item.action").textContent === "Remove bookmark"');
    await m.run('document.querySelector(".utility-list-item.action").click()');
    await until('document.querySelector("#still-toast.show")?.textContent.includes("Bookmark removed")');
    await until('document.querySelector(".utility-list-item.action")?.textContent === "Bookmark this page"');
    await m.run('document.querySelector("#still-toast button").click()');
    await until('document.querySelector(".utility-list-item.action")?.textContent === "Remove bookmark"');
    assert.equal(await m.runAsync(`const [url,done]=arguments;
      PlacesUtils.bookmarks.fetch({url}).then(b=>done(b?.parentGuid===PlacesUtils.bookmarks.toolbarGuid && b.title==="First saved page"));`, [url]), true);
    await m.run(button);
    await m.run(`for (let i=1; i<5; i++) gBrowser.addTab(arguments[0] + i, {
      triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(), inBackground: true
    });`, [url]);
    await until('StillChrome.slotTabs().filter(tab => tab.getAttribute("image")).length === 5');
    await m.run('StillChrome.showDock()');
    await until('document.querySelectorAll(".tab-dock-item img").length === 5');
    await wait(600);
    await m.run(`const item=document.querySelectorAll(".tab-dock-item")[2];
      item.dispatchEvent(new MouseEvent("pointermove",{bubbles:true,clientX:item.getBoundingClientRect().left+39}));`);
    await until('document.querySelectorAll(".tab-dock-item")[2].classList.contains("selected")');
    console.log('PASS history batching, full bookmark search, five icons, keyboard, removal Undo and dock hover');
  } finally {
    server.close();
    await session.stop();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

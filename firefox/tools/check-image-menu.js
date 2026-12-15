// Exercise Still's actual Firefox image context menu on a disposable profile.
const assert = require('node:assert/strict');
const { launch } = require('./session');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const headed = process.argv.includes('--headed');
async function main() {
  const session = await launch({ headless: !headed, extension: true, args: ['--width','1100','--height','760'] });
  const m = session.marionette;
  const click = async (x,y,button) => {
    await m.send('WebDriver:PerformActions', { actions: [{type:'pointer', id:'mouse', parameters:{pointerType:'mouse'},actions:[
      {type:'pointerMove',origin:'viewport',x:Math.round(x),y:Math.round(y),duration:60},
      {type:'pointerDown',button},{type:'pointerUp',button}
    ]}] });
    await wait(550);
  };
  const menu = async (x,y) => {
    await m.content();
    await click(x,y,2);
    await m.chrome();
    const seen = await m.run(`const p=document.querySelector('#contentAreaContextMenu');
      return {state:p.state,opacity:getComputedStyle(p).opacity, rect:p.getBoundingClientRect().toJSON(),
        rows:[...p.children].filter(c=>c.getBoundingClientRect().height>0).map(c=>[c.id,c.label,c.disabled])};`);
    console.log(JSON.stringify(seen));
    return seen;
  };
  try {
    await m.chrome();
    await m.run(`StillChrome.applyTheme("oled");const url=WebExtensionPolicy.getByID('still-prototype@tim.local').getURL('newtab.html');
      gBrowser.selectedBrowser.fixupAndLoadURIString(url+'?q=alpine+lake+mountains&c=images',{triggeringPrincipal:Services.scriptSecurityManager.getSystemPrincipal()});`);
    await m.content();
    let tile;
    for (let i=0;i<100 && !tile;i++) {
      await wait(200);
      tile = await m.run(`const img=[...document.querySelectorAll('.image-tile img')].find(i=>i.naturalWidth && i.getBoundingClientRect().bottom < innerHeight-50);
        if (!img) return null;const r=img.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2];`);
    }
    assert.ok(tile);
    await wait(700);
    await click(...tile,0);
    await wait(1200);
    const center = await m.run('return [innerWidth/2,innerHeight/2-30]');
    const viewer = await menu(...center);
    if (headed) await wait(32000);
    assert.deepEqual(viewer.rows.map(r=>r[1]),['Open image in new tab','Copy image','Save image…']);
    assert.ok(viewer.rows.every(r=>!r[2]));
    if (headed) {
      await m.run('document.querySelector("#contentAreaContextMenu").activateItem(document.querySelectorAll(".still-image-action")[2])');
      await wait(12000);
    } else {
      assert.ok(await m.run(`const original=window.internalSave;
        let saved;
        try {
          window.internalSave = url => { saved = url; };
          document.querySelectorAll(".still-image-action")[2].doCommand();
          return Boolean(saved) && saved === gContextMenu.mediaURL;
        } finally { window.internalSave = original; }`), 'Save passes the image URL to Firefox');
      await m.run('document.querySelectorAll(".still-image-action")[1].doCommand()');
      await wait(500);
      assert.ok(await m.run('return Services.clipboard.hasDataMatchingFlavors(["image/png","image/jpeg","application/x-moz-nativeimage"],Ci.nsIClipboard.kGlobalClipboard)'));
      await m.run('document.querySelector("#contentAreaContextMenu").hidePopup()');
      await wait(300);
      await m.content();
      await m.run('document.querySelector("#lightbox-close").click()');
      await wait(500);
      const grid = await menu(...tile);
      assert.deepEqual(grid.rows,viewer.rows);
      const before = await m.run('return gBrowser.tabs.length');
      await m.run('document.querySelectorAll(".still-image-action")[0].doCommand()');
      await wait(800);
      assert.equal(await m.run('return gBrowser.tabs.length'),before+1);
    }
    console.log('PASS image menu');
  } finally { await session.stop(); }
}
main().catch(error=>{console.error(error);process.exitCode=1;});

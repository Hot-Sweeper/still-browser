// Run against Still Search with an isolated Firefox profile.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { launch } = require('./session');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const out = process.argv.slice(2).find(arg => !arg.startsWith('--'));
if (out) fs.mkdirSync(out, { recursive: true });
const reduced = process.argv.includes('--reduced');
const scan = process.argv.includes('--scan');
async function main() {
  const session = await launch({ headless: true, extension: true, prefs: { 'ui.prefersReducedMotion': Number(reduced) },
    args: ['--width', reduced ? '680' : '1280', '--height', '850'] });
  const m = session.marionette;
  const shot = async name => {
    if (out) fs.writeFileSync(path.join(out, (reduced ? 'narrow-' : '') + name + '.png'), Buffer.from(await m.screenshot(), 'base64'));
  };
  const pointer = actions => m.send('WebDriver:PerformActions', { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions }] });
  const move = (x, y) => ({ type: 'pointerMove', origin: 'viewport', x: Math.round(x), y: Math.round(y), duration: 40 });
  const click = (x, y) => pointer([move(x, y), { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }]);
  const look = () => m.run(`const image=document.querySelector('#lightbox-image'), r=image.getBoundingClientRect();
    return {width:r.width,height:r.height,x:r.x,y:r.y,zoom:document.querySelector('#lightbox-fit').textContent,
      hidden:document.querySelector('#lightbox').hidden, active:document.activeElement.id, source:!!document.querySelector('.preview-source'),
      w:innerWidth,h:innerHeight,top:scrollY,natural:image.naturalWidth,animating:image.getAnimations().length};`);
  try {
    await m.chrome();
    await m.run(`const url=WebExtensionPolicy.getByID('still-prototype@tim.local').getURL('newtab.html');
      gBrowser.selectedBrowser.fixupAndLoadURIString(url+'?q=alpine+lake+mountains&c=images', {triggeringPrincipal:Services.scriptSecurityManager.getSystemPrincipal()});`);
    await m.content();
    let tile;
    for (let i=0;i<100 && !tile;i++) {
      await wait(200);
      tile = await m.run(`const img=[...document.querySelectorAll('.image-tile img')].find(i=>i.naturalWidth && (!arguments[0] || i.src.includes('.tiff')) && i.getBoundingClientRect().bottom < innerHeight-50);
        if (!img) return null;const r=img.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,width:r.width,height:r.height};`, [scan]);
    }
    await shot('grid');
    assert.ok(tile, await m.run('return location.href+" "+document.body.innerText.slice(0,200)'));
    await wait(600);
    await click(tile.x,tile.y);
    const opening = await look();
    assert.equal(await m.run('return window.matchMedia("(prefers-reduced-motion: reduce)").matches'), reduced);
    assert.equal(opening.animating > 0, !reduced);
    assert.ok(opening.source);
    if (!reduced) {
      const start = await m.run(`const image=document.querySelector('#lightbox-image');
        const animation=image.getAnimations()[0];
        animation.pause(); animation.currentTime=0;
        const r=image.getBoundingClientRect();
        animation.play();
        return [r.x+r.width/2,r.y+r.height/2,r.width,r.height];`);
      assert.ok(Math.hypot(start[0]-tile.x,start[1]-tile.y)<5, 'opens at the clicked tile');
      const covers = (r) => r[2] >= tile.width - 1 && r[3] >= tile.height - 1 && Math.min(r[2]-tile.width, r[3]-tile.height) < 2;
      assert.ok(covers(start), `opens at the size of the clicked tile: ${start.slice(2)} for ${tile.width},${tile.height}`);
      await wait(85);
      await shot('opening');
    }
    await wait(650);
    for (let i=0;i<32;i++) {
      if (await m.run('return /×|Preview only/.test(document.querySelector("#lightbox-meta").textContent)')) break;
      await wait(250);
    }
    console.log('source', await m.run('return document.querySelector("#lightbox-meta").textContent'));
    const fit=await look();
    console.log('fitted',fit);
    assert.ok(!fit.hidden && fit.source && fit.width>tile.width);
    if (scan) assert.ok(fit.natural >= 1920, 'Commons rendition replaces a tiny scan');
    assert.ok(await m.run(`return [...document.querySelectorAll('.lightbox-step,.lightbox-close')].every(button=>parseFloat(getComputedStyle(button).borderRadius)>=button.offsetWidth/2)`));
    assert.ok(fit.height <= fit.h && fit.width <= fit.w);
    await shot('fit');

    const x=fit.x+fit.width*.58, y=fit.y+fit.height*.53;
    await click(x,y);
    await wait(300);
    const zoom=await look();
    assert.equal(zoom.zoom,'250%');
    await m.send('WebDriver:PerformActions',{actions:[{type:'wheel',id:'wheel',actions:[{type:'scroll',origin:'viewport',x:Math.round(x),y:Math.round(y),deltaX:0,deltaY:-140,duration:50}]}]});
    await wait(350);
    const wheeled=await look();
    assert.ok(wheeled.width > zoom.width);
    assert.equal(wheeled.top, fit.top);
    assert.ok(Math.abs((x-wheeled.x)/wheeled.width-.58)<.01, 'pointer anchor');
    await pointer([move(x,y),{type:'pointerDown',button:1},move(x+90,y+45),{type:'pointerUp',button:1}]);
    const pan=await look();
    assert.ok(Math.abs(pan.x-wheeled.x-90)<2 && Math.abs(pan.y-wheeled.y-45)<2);
    await shot('pan');
    await pointer([move(x,y),{type:'pointerDown',button:0},move(x-38,y-30),{type:'pointerUp',button:0}]);
    const primaryPan = await look();
    assert.ok(Math.abs(primaryPan.x-pan.x+38)<2 && !primaryPan.hidden, 'primary drag pans without closing');
    await m.run('document.querySelector("#lightbox-fit").click()');
    await wait(300);
    assert.equal((await look()).zoom,'100%');
    await click(4,118);
    const closing=await look();
    if (!reduced) {
      assert.ok(closing.animating);
      const end = await m.run(`const image=document.querySelector('#lightbox-image');
        const animation=image.getAnimations()[0], now=animation.currentTime;
        animation.pause(); animation.currentTime=animation.effect.getComputedTiming().endTime-.01;
        const r=image.getBoundingClientRect();
        animation.currentTime=now; animation.play();
        return [r.x+r.width/2,r.y+r.height/2,r.width,r.height];`);
      assert.ok(Math.hypot(end[0]-tile.x,end[1]-tile.y)<5 && end[2] < tile.width*1.5, 'goes back to its tile');
      await wait(95);
      await shot('return');
    }
    await wait(460);
    const closed=await look();
    assert.ok(closed.hidden && !closed.source && closed.top === fit.top);
    assert.ok(await m.run('return document.activeElement.matches(".image-tile")'));
    await click(tile.x,tile.y);
    await m.run('document.querySelector("#lightbox-next").click()');
    await wait(450);
    assert.equal((await look()).zoom,'100%');
    await m.run('document.querySelector("#lightbox-in").click(); document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))');
    await wait(400);
    assert.ok((await look()).hidden);
    console.log('PASS image viewer');
  } finally { await session.stop(); }
}
main().catch(error=>{console.error(error);process.exitCode=1;});

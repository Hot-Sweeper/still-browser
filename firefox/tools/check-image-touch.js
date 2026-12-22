// Exercise the Android search page in Gecko with widget-level touch input.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { launch } = require('./session');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const out = process.argv.slice(2).find(arg => !arg.startsWith('--'));

// Mirror StillSearchPage in android/app/build.gradle.kts inside the test profile.
function phoneExtension(profile) {
  const dir = path.join(profile, 'phone-test');
  const src = path.resolve(__dirname, '../../android/app/src');
  fs.cpSync(path.resolve(__dirname, '../build'), dir, { recursive: true });
  fs.cpSync(path.join(src, 'phone-search'), dir, { recursive: true });
  fs.copyFileSync(path.join(src, 'main/assets/still-ext/ends.js'), path.join(dir, 'ends.js'));
  fs.copyFileSync(path.resolve(__dirname, '../chrome/content/ui/still-ui.global.js'), path.join(dir, 'ui/still-ui.global.js'));
  const html = path.join(dir, 'newtab.html');
  fs.writeFileSync(html, fs.readFileSync(html, 'utf8')
    .replace('</head>', '<link rel="stylesheet" href="phone.css"></head>')
    .replace('<script src="newtab.js">', '<script src="ui/still-ui.global.js"></script><script src="phone-engines.js"></script><script src="phone.js"></script><script src="ends.js"></script><script src="newtab.js">'));
  return dir;
}

// The longest a finger step came later than asked. Beyond 80 ms the gesture
// was not the one meant (two taps are no double tap any more).
let late = 0;

async function main() {
  late = 0;
  const session = await launch({ headless: true, extension: true, args: ['--width','390','--height','844'],
    prefs: { 'dom.w3c_touch_events.enabled': 1, 'apz.allow_zooming': true, 'dom.meta-viewport.enabled': true, 'ui.prefersReducedMotion': Number(process.argv.includes('--reduced')) } });
  const m = session.marionette;
  const shot = async name => {
    if (!out) return;
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, 'phone-' + name + '.png'), Buffer.from(await m.screenshot(), 'base64'));
  };
  const state = () => m.run(`const r=document.querySelector('#lightbox-image').getBoundingClientRect();
    const box=document.querySelector('#lightbox');
    return {x:r.x,w:r.width,y:r.y,h:r.height,hidden:box.hidden,away:box.classList.contains('controls-away'),
      index:history.state?.picture,grid:!!document.querySelector('[data-original-grid]'),width:innerWidth,height:innerHeight};`);
  // On a busy computer a picture is still on its way when a fixed wait ends.
  // What is asked for stays the same: where it comes to rest.
  const atRest = async () => {
    let last = '';
    for (let i = 0, still = 0; i < 60 && still < 3; i++) {
      const now = JSON.stringify([await state(), await m.run(`return document.getAnimations().filter(a => a.playState === 'running' && a.effect?.getComputedTiming().endTime !== Infinity).length;`)]);
      still = now === last && now.endsWith(',0]') ? still + 1 : 0;
      last = now;
      await wait(60);
    }
  };
  // Each point is [finger, x, y, lift, optional delay].
  const touch = async (...points) => {
    await m.chrome();
    late = Math.max(late, await m.runAsync(`const done=arguments[arguments.length-1], points=arguments[0];
      const u=window.windowUtils, r=gBrowser.selectedBrowser.getBoundingClientRect();
      let due=performance.now(), late=0;
      function step() {
        late=Math.max(late, performance.now()-due);
        const [id,x,y,lift,delay]=points.shift();
        u.sendNativeTouchPoint(id,lift?u.TOUCH_REMOVE:u.TOUCH_CONTACT,
          Math.round((window.mozInnerScreenX+r.x+x)*devicePixelRatio),
          Math.round((window.mozInnerScreenY+r.y+y)*devicePixelRatio),1,90,null);
        due=performance.now()+(delay||35);
        setTimeout(points.length?step:()=>done(late),delay||35);
      }
      step();`, [points]));
    await m.content();
    await wait(480);
    await atRest();
  };
  try {
    await m.send('Addon:Install',{path:phoneExtension(session.profileDir),temporary:true});
    await m.chrome();
    await m.run(`const url=WebExtensionPolicy.getByID('still-prototype@tim.local').getURL('newtab.html');
      gBrowser.selectedBrowser.style.setProperty('max-width','390px','important');
      gBrowser.selectedBrowser.fixupAndLoadURIString(url+'?q=alpine+lake+mountains&c=images',{triggeringPrincipal:Services.scriptSecurityManager.getSystemPrincipal()});`);
    await m.content();
    let ready;
    for (let i=0;i<120 && !ready;i++) {
      await wait(200);
      ready=await m.run("return !!document.documentElement.dataset.phone && [...document.querySelectorAll('.image-tile img')].slice(0,2).filter(i=>i.naturalWidth).length===2");
    }
    assert.ok(ready,await m.run('return location.href+" "+document.body.innerText.slice(0,200)'));
    const field = await m.run(`
      const pill = document.querySelector('#search-form .st-search');
      const icon = pill.querySelector('.st-ic');
      const input = pill.querySelector('#search-input');
      const clear = pill.querySelector('#search-clear');
      const rect = pill.getBoundingClientRect();
      const cr = clear.getBoundingClientRect();
      return [rect.height, icon.getBoundingClientRect().width, input.getBoundingClientRect().left - rect.left,
        getComputedStyle(input, '::placeholder').fontSize, document.fonts.check('16px "Still Inter"'),
        clear.hidden, Math.round(cr.width), Math.round(cr.height), Math.round(rect.right - cr.right)];`);
    assert.deepEqual(field, [52, 20, 50, '16px', true, false, 36, 36, 8], 'phone search uses the Still Home field with concentric clear button');
    // Tapping the clear X clears the query, hides itself, and focuses the input for immediate typing.
    const [clearX, clearY] = await m.run(`const r = document.querySelector('#search-clear').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2];`);
    await touch([1, clearX, clearY], [1, clearX, clearY, true]);
    const cleared = await m.run(`const i = document.querySelector('#search-input');
      return [i.value, document.querySelector('#search-clear').hidden, document.activeElement === i];`);
    assert.deepEqual(cleared, ['', true, true], 'tapping clear empties search and keeps input focused');
    const restored = await m.run(`const i = document.querySelector('#search-input');
      i.value = 'alpine lake mountains'; i.dispatchEvent(new Event('input', { bubbles: true })); i.blur();
      return document.querySelector('#search-clear').hidden;`);
    assert.equal(restored, false, 'typing brings clear button back');
    // Only All and Images tabs show by default; swiping between them preserves the built DOM pane.
    const visibleTabs = await m.run(`return [...document.querySelectorAll('#tabs [role="tab"]:not([hidden])')].map(b => b.dataset.category);`);
    assert.deepEqual(visibleTabs, ['general', 'images'], 'only All and Images show by default');
    await m.run(`document.querySelector('.image-tile').dataset.keptPane = '1';`);
    await touch([1, 40, 260], [1, 180, 260], [1, 310, 260], [1, 310, 260, true]);
    await wait(250);
    assert.equal(await m.run("return document.documentElement.dataset.category"), 'general', 'swipe right switches from Images to All');
    await touch([1, 340, 260], [1, 200, 260], [1, 70, 260], [1, 70, 260, true]);
    await wait(250);
    assert.equal(await m.run("return document.documentElement.dataset.category"), 'images', 'swipe left switches back to Images');
    assert.equal(await m.run("return !!document.querySelector('[data-kept-pane]')"), true, 'returning to Images reuses the kept DOM pane');
    // Results that arrive under the finger replace what it touched. The swipe
    // goes on all the same, and nothing stays pushed aside.
    const replaceTouched = () => m.run(`document.addEventListener('touchstart', (event) =>
      setTimeout(() => event.target.replaceWith(event.target.cloneNode(true)), 45), { once: true, passive: true });`);
    for (const [kind, xs] of [['general', [40, 180, 310]], ['images', [340, 200, 70]]]) {
      await replaceTouched();
      await touch(...xs.map(x => [1, x, 260]), [1, xs[2], 260, true]);
      await wait(250);
      assert.deepEqual(await m.run("return [document.documentElement.dataset.category, document.querySelector('#layout').style.transform]"),
        [kind, ''], `a swipe goes on when its picture is replaced (${kind})`);
    }
    // Pull down at the top of results to focus search (short pull stays unfocused, past threshold focuses + selects).
    await touch([1, 195, 220], [1, 195, 260, false, 120], [1, 195, 260, true]);
    assert.equal(await m.run("return document.activeElement?.id === 'search-input'"), false, 'short pull down does not focus search');
    await touch([1, 195, 200], [1, 195, 260], [1, 195, 320, false, 80]);
    assert.equal(await m.run("return document.documentElement.hasAttribute('data-pull-armed')"), true, 'pull past threshold arms search');
    await touch([1, 195, 320, true]);
    const pulled = await m.run(`const i = document.querySelector('#search-input');
      const ok = document.activeElement === i && i.selectionStart === 0 && i.selectionEnd === i.value.length;
      i.blur();
      return ok;`);
    assert.equal(pulled, true, 'releasing armed pull focuses search and selects query');
    // Free pinch-to-zoom directly on the Images feed (including staggered 2-finger pinch)
    // and 2D panning without triggering a tab switch while zoomed in.
    await touch([1, 155, 360], [2, 235, 360], [1, 110, 360], [2, 280, 360], [1, 70, 360], [2, 320, 360], [1, 70, 360, true], [2, 320, 360, true]);
    const zoomedFeed = await m.run("return { scale: visualViewport.scale, transform: document.querySelector('#layout').style.transform };");
    assert.ok(zoomedFeed.scale > 1.5, `pinch on Images feed zooms (${zoomedFeed.scale})`);
    assert.equal(zoomedFeed.transform, '', 'layout transform stays clean after feed pinch');
    // Swiping sideways while zoomed in pans the feed instead of switching to All.
    await touch([1, 60, 360], [1, 200, 360], [1, 320, 360], [1, 320, 360, true]);
    assert.equal(await m.run("return document.documentElement.dataset.category"), 'images', 'panning sideways while zoomed keeps Images tab');
    // Pinch back to 1x, then verify a staggered pinch does not leave #layout stuck shifted.
    await touch([1, 50, 360], [2, 340, 360], [1, 165, 360], [2, 225, 360], [1, 165, 360, true], [2, 225, 360, true]);
    await wait(250);
    assert.ok((await m.run("return visualViewport.scale")) < 1.05, 'pinching back in returns feed to 1x');
    await touch([1, 160, 360], [1, 140, 360], [2, 235, 360], [1, 90, 360], [2, 285, 360], [1, 90, 360, true], [2, 285, 360, true]);
    const staggered = await m.run("return { scale: visualViewport.scale, transform: document.querySelector('#layout').style.transform };");
    assert.equal(staggered.transform, '', 'staggered 2-finger pinch clears any partial swipe transform');
    if (staggered.scale > 1.05) {
      await touch([1, 50, 360], [2, 340, 360], [1, 170, 360], [2, 220, 360], [1, 170, 360, true], [2, 220, 360, true]);
      await wait(250);
    }
    const open = async () => {
      const [x,y]=await m.run(`const tile=document.querySelector('.image-tile');
        tile.dataset.originalGrid=''; const r=tile.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]`);
      await touch([1,x,y],[1,x,y,true]);
      await wait(900);
      await atRest();
    };
    await open();
    const fit=await state();
    console.log('fit',fit);
    assert.equal(fit.index,0);
    assert.equal(await m.run("return getComputedStyle(document.querySelector('#page')).visibility"),'hidden','results are not drawn behind an open picture');
    assert.equal(fit.width,390);
    await shot('fit');
    const x=fit.width/2,y=fit.y+fit.h/2;
    const tap=[[1,x,y],[1,x,y,true,65]];
    await touch(...tap);
    assert.ok((await state()).away,'single tap hides controls');
    await touch(...tap,...tap);
    const zoom=await state();
    console.log('double tap',zoom);
    assert.ok(zoom.w>fit.w*2);
    await shot('zoom');
    await touch([1,x,y],[1,x+80,y],[1,x+90,y,true]);
    assert.ok((await state()).x>zoom.x+40,'pan');
    await touch(...tap,...tap);
    assert.ok(Math.abs((await state()).w-fit.w)<2);
    await touch([1,x-40,y],[2,x+40,y],[1,x-100,y],[2,x+100,y],[2,x+100,y,true],[1,x-45,y],[1,x-45,y,true]);
    const pinch=await state();
    console.log('pinch',pinch);
    assert.ok(pinch.w>fit.w*2 && pinch.x>zoom.x+25,'pinch to pan');
    // The point between the fingers stays under them, held mid-pinch.
    await touch(...tap,...tap);
    const at=await state(), cy=at.y+at.h/2;
    await touch([1,x-30,cy+40],[2,x+50,cy+40],[1,x-70,cy+40],[2,x+90,cy+40]);
    const held=await state();
    console.log('held',held);
    assert.ok(Math.abs(held.w-at.w*2)<3,`pinch doubles (${held.w} vs ${at.w})`);
    assert.ok(Math.abs(held.x+held.w/2-(x-10))<3 && Math.abs(held.y+held.h/2-(cy-40))<3,'the pinched point stays under the fingers');
    await touch([1,x-40,cy+40],[2,x+120,cy+40]);
    const moved=await state();
    assert.ok(Math.abs(moved.x-held.x-30)<3,'both fingers moving carry it 1:1');
    await touch([1,x-40,cy+40,true],[2,x+120,cy+40,true]);
    // Pulled past its edge it gives, then springs back inside.
    await touch([1,x,cy],[1,x+150,cy],[1,x+300,cy]);
    const stretched=await state();
    assert.ok(stretched.x>2 && stretched.x<150,`it stretches past the edge (${stretched.x})`);
    await touch([1,x+300,cy,true]);
    await wait(700);
    const settled=await state();
    assert.ok(settled.x<=0.5 && settled.x>-3,`and springs back to the edge (${settled.x})`);
    await touch(...tap,...tap);
    await touch(...tap);
    assert.ok(!(await state()).away);
    await touch([1,x+90,y],[1,x+20,y],[1,x-85,y],[1,x-85,y,true]);
    assert.equal((await state()).index,1,'swipe forward');
    await wait(800);
    await shot('next');
    await touch([1,x-80,y],[1,x,y],[1,x+90,y],[1,x+90,y,true]);
    assert.equal((await state()).index,0,'swipe back');
    await touch([1,x-80,y],[1,x+90,y],[1,x+90,y,true]);
    assert.equal((await state()).index,0,'resist at first image');
    await touch([1,x,y],[1,x,y+22,false,130]);
    assert.equal(await m.run("return getComputedStyle(document.querySelector('#page')).visibility"),'visible','a pull uncovers the results');
    assert.ok(parseFloat(await m.run("return getComputedStyle(document.querySelector('#lightbox-image')).borderRadius")) > 1, 'pulling blends rounded corners in');
    await touch([1,x,y+22,true]);
    assert.equal((await state()).index,0,'short pull springs back');
    assert.equal(parseFloat(await m.run("return getComputedStyle(document.querySelector('#lightbox-image')).borderRadius")), 0, 'settled picture returns to square full-screen corners');
    await touch([1,x,y],[1,x,y+90],[1,x,y+190],[1,x,y+190,true]);
    const closed=await state();
    assert.ok(closed.hidden && closed.grid,'dismiss returns to existing grid');
    await open();
    await touch([1,x,y],[1,x,y-22,false,130]);
    assert.equal(await m.run("return getComputedStyle(document.querySelector('#page')).visibility"),'visible','pulling up uncovers the results');
    await touch([1,x,y-22,true]);
    assert.equal((await state()).index,0,'short pull up springs back');
    await touch([1,x,y],[1,x,y-90],[1,x,y-190],[1,x,y-190,true]);
    const closedUp=await state();
    assert.ok(closedUp.hidden && closedUp.grid,'swipe up dismisses back to existing grid');
    await open();
    const [nx,ny]=await m.run("const r=document.querySelector('#lightbox-next').getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]");
    await touch([1,nx,ny],[1,nx,ny,true]);
    assert.equal((await state()).index,1,'tap next');
    await m.run('history.back()');
    await wait(500);
    const back=await state();
    assert.ok(back.hidden && back.grid,'Back keeps grid');
    await open();
    await touch([1,x,105],[1,x,105,true]);
    assert.ok((await state()).hidden,'tap backdrop');
    // Pinch inward from fit: uncovers the grid, fades the shade, and closes even with staggered finger lift.
    await open();
    const fitPinch = await state(), pcy = fitPinch.y + fitPinch.h / 2;
    await touch([1,x-100,pcy],[2,x+100,pcy],[1,x-75,pcy],[2,x+75,pcy]);
    const shrunk = await state();
    assert.ok(Math.abs(shrunk.w - fitPinch.w * 0.75) < 4, `pinch below fit tracks 1:1 (${shrunk.w} vs ${fitPinch.w})`);
    assert.equal(await m.run("return getComputedStyle(document.querySelector('#page')).visibility"), 'visible', 'pinch below fit uncovers results');
    assert.ok(parseFloat(await m.run("return getComputedStyle(document.querySelector('.lightbox-shade')).opacity")) < 0.7, 'pinch below fit fades shade');
    assert.ok(parseFloat(await m.run("return getComputedStyle(document.querySelector('#lightbox-image')).borderRadius")) > 8, 'pinch below fit rounds corners toward tile');
    await touch([2,x+75,pcy,true,45],[1,x-75,pcy,true]);
    const pinchClosed = await state();
    assert.ok(pinchClosed.hidden && pinchClosed.grid, 'pinch inward from fit closes back to grid');
    // Tiny slow pinch inward from fit springs back to fit instead of closing.
    await open();
    await touch([1,x-100,pcy],[2,x+100,pcy],[1,x-94,pcy],[2,x+94,pcy,false,160],[2,x+94,pcy,true,40],[1,x-94,pcy,true]);
    await wait(500);
    const tinyPinch = await state();
    assert.ok(!tinyPinch.hidden && Math.abs(tinyPinch.w - fitPinch.w) < 2, `tiny pinch stays at fit (${tinyPinch.w})`);
    assert.equal(await m.run("return getComputedStyle(document.querySelector('#page')).visibility"), 'hidden', 'settled pinch hides results again');
    // Quick inward pinch flick from fit closes reliably.
    await touch([1,x-100,pcy,false,20],[2,x+100,pcy,false,20],[1,x-90,pcy,false,20],[2,x+90,pcy,false,20],[2,x+90,pcy,true,30],[1,x-90,pcy,true]);
    const flickClosed = await state();
    assert.ok(flickClosed.hidden && flickClosed.grid, 'quick inward pinch flick closes');
    // Pinching inward below fit then spreading back out keeps the picture open and zoomed.
    await open();
    await touch([1,x-100,pcy],[2,x+100,pcy],[1,x-75,pcy],[2,x+75,pcy],[1,x-140,pcy],[2,x+140,pcy],[2,x+140,pcy,true,35],[1,x-140,pcy,true]);
    const reversed = await state();
    assert.ok(!reversed.hidden && reversed.w > fitPinch.w * 1.25, `reversed pinch stays open zoomed (${reversed.w})`);
    // Zoomed in (2.5x): overshooting slightly below fit springs back to 100% without closing.
    await touch(...tap,...tap);
    assert.ok(Math.abs((await state()).w - fitPinch.w) < 2, 'reset to fit');
    await touch(...tap,...tap);
    assert.ok((await state()).w > fitPinch.w * 2, 'zoomed in to 2.5x');
    await touch([1,x-150,pcy],[2,x+150,pcy],[1,x-52,pcy],[2,x+52,pcy],[2,x+52,pcy,true,35],[1,x-52,pcy,true]);
    await wait(500);
    const overshoot = await state();
    assert.ok(!overshoot.hidden && Math.abs(overshoot.w - fitPinch.w) < 2, `overshoot from zoomed in returns to fit (${overshoot.w})`);
    // Zoomed in (2.5x): pinching all the way down past 0.72x closes in one continuous gesture.
    await touch(...tap,...tap);
    assert.ok((await state()).w > fitPinch.w * 2, 'zoomed in again');
    await touch([1,x-150,pcy],[2,x+150,pcy],[1,x-36,pcy],[2,x+36,pcy],[2,x+36,pcy,true,35],[1,x-36,pcy,true]);
    const deepClosed = await state();
    assert.ok(deepClosed.hidden && deepClosed.grid, 'continuous pinch out from zoomed in closes');
    console.log('PASS image touch');
  } finally { await session.stop(); }
}
// Only a run whose fingers were held up by a busy computer is made again, from
// the start; a run that was on time and fails has failed.
(async () => {
  for (let attempt = 1; ; attempt++) {
    try { return await main(); } catch (error) {
      if (late <= 80 || attempt === 3) throw error;
      console.log(`Run ${attempt}: a finger came ${Math.round(late)} ms late (${error.message.split('\n')[0]}). Once more.`);
    }
  }
})().catch(error=>{console.error(error);process.exitCode=1;});

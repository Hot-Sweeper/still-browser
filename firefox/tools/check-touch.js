// Touch screens and touchpads, with touches synthesized through the widget
// (as a real touch screen delivers them): pulling the bar down from the top
// edge follows the finger and opens it past 28 %; a short pull does not; a
// tap on the page puts it away; sliding along the bar moves the pages 1:1
// and lands on the next slot past 28 % or with a flick; a slow short slide
// stays; past the first slot the page stretches and springs back; a long
// press on a slot opens its menu; two fingers on a touchpad over the bar
// slide the pages too. Screenshots go to the folder given (or a temp one).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { launch } = require('./session');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const out = process.argv[2] || path.join(require('node:os').tmpdir(), 'still-touch');

function page(color, label) {
  const row = label === 'THREE' ? '<div style="position:fixed;bottom:0;left:0;width:100vw;overflow-x:auto"><div style="width:300vw;height:200px">Carousel</div></div>' : '';
  return 'data:text/html,' + encodeURIComponent(`<title>${label}</title><body style="margin:0;background:${color};color:white;font:700 64px sans-serif;display:grid;place-items:center;height:100vh"><div>${label}</div>${row}</body>`);
}

async function main() {
  fs.mkdirSync(out, { recursive: true });
  const session = await launch({ headless: true, args: ['--width', '1280', '--height', '800'] });
  const m = session.marionette;
  const capture = async (name) => {
    const shot = await m.send('WebDriver:TakeScreenshot', { full: false, hash: false });
    fs.writeFileSync(path.join(out, `${name}.png`), Buffer.from(shot.value || shot, 'base64'));
  };
  // points: [[x, y, holdMs?], ...]; the last point lifts the finger.
  const touch = (points, gap = 16) => m.runAsync(`const done = arguments[arguments.length - 1];
    const [points, gap] = arguments;
    const u = window.windowUtils;
    const at = (x, y) => [(window.mozInnerScreenX + x) * devicePixelRatio, (window.mozInnerScreenY + y) * devicePixelRatio];
    let i = 0;
    const step = () => {
      const [x, y, hold = 0] = points[i];
      const lift = i === points.length - 1;
      u.sendNativeTouchPoint(3, lift ? u.TOUCH_REMOVE : u.TOUCH_CONTACT, ...at(x, y), 1, 90, null);
      i++;
      if (lift) return setTimeout(() => done(true), 50);
      setTimeout(step, hold || gap);
    };
    step();`, [points, gap]);
  const bar = () => m.run(`const c = document.getElementById("still-chrome");
    return { open: c.classList.contains("open"), pulling: c.hasAttribute("still-pull"), pull: Number(c.style.getPropertyValue("--pull") || 0),
      byTouch: StillChrome.touch.opened, slot: StillChrome.slotTabs().indexOf(gBrowser.selectedTab) };`);
  const slotCenter = (index) => m.run(`const s = document.querySelectorAll("#still-chrome .slot")[arguments[0]].getBoundingClientRect();
    return [Math.round(s.left + s.width / 2), Math.round(s.top + s.height / 2)];`, [index]);
  const closeBar = async () => {
    await m.run('document.getElementById("still-chrome").classList.remove("open"); StillChrome.touch.opened = false;');
    await wait(400);
  };
  const pullOpen = async () => {
    await touch([[640, 4], [640, 20], [640, 50], [640, 90], [640, 120], [640, 140]]);
    await wait(500);
  };

  try {
    await m.chrome();
    await wait(2500);
    await m.run(`const urls = arguments[0];
      gBrowser.selectedBrowser.fixupAndLoadURIString(urls[0], { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
      for (const url of urls.slice(1)) gBrowser.addTrustedTab(url);
      gBrowser.selectedTab = gBrowser.tabs[0];`, [[page('#b4462c', 'ONE'), page('#2c6cb4', 'TWO'), page('#2c8f55', 'THREE')]]);
    await wait(2000);
    assert.equal(await m.run('return StillChrome.slotTabs().length;'), 3);

    // ---- pull down from the top edge: the bar follows, then opens
    await touch([[640, 4], [640, 20], [640, 50], [640, 80]]);
    let seen = await bar();
    assert.equal(seen.open, true, 'a pull past 28 % opens the bar');
    assert.equal(seen.byTouch, true);
    assert.equal(seen.pulling, false, 'letting go hands the bar back to its transitions');
    await wait(400);
    await capture('pulled-open');

    // A tap on the page puts it away.
    await touch([[640, 500], [640, 500]]);
    await wait(500);
    seen = await bar();
    assert.equal(seen.open, false, 'a tap on the page puts a bar opened by touch away');

    // A short pull springs back up.
    await touch([[640, 4], [640, 14], [640, 22], [640, 26]], 60);
    await wait(500);
    assert.equal((await bar()).open, false, 'a short slow pull does not open the bar');

    // Mid-pull the bar sits where the finger is (checked with a held finger).
    const midPull = m.runAsync(`const done = arguments[arguments.length - 1];
      const u = window.windowUtils;
      const at = (x, y) => [(window.mozInnerScreenX + x) * devicePixelRatio, (window.mozInnerScreenY + y) * devicePixelRatio];
      u.sendNativeTouchPoint(4, u.TOUCH_CONTACT, ...at(640, 4), 1, 90, null);
      setTimeout(() => u.sendNativeTouchPoint(4, u.TOUCH_CONTACT, ...at(640, 30), 1, 90, null), 30);
      setTimeout(() => u.sendNativeTouchPoint(4, u.TOUCH_CONTACT, ...at(640, 60), 1, 90, null), 60);
      setTimeout(() => {
        const c = document.getElementById("still-chrome");
        const result = { pulling: c.hasAttribute("still-pull"), pull: Number(c.style.getPropertyValue("--pull")), opacity: getComputedStyle(c.querySelector(".slot")).opacity };
        u.sendNativeTouchPoint(4, u.TOUCH_REMOVE, ...at(640, 60), 1, 90, null);
        done(result);
      }, 200);`);
    const mid = await midPull;
    assert.equal(mid.pulling, true, 'while the finger holds, the bar follows it');
    assert.ok(mid.pull > 0.4 && mid.pull < 0.6, `about half pulled at 56 px (${mid.pull})`);
    assert.ok(Number(mid.opacity) > 0.8, 'the places are visible while pulled');
    await wait(500);
    await closeBar();

    // ---- slide along the bar: the pages follow and land on the next slot
    await pullOpen();
    let [x, y] = await slotCenter(1);
    await touch([[x, y], [x - 20, y], [x - 120, y], [x - 260, y], [x - 420, y, 120], [x - 420, y]]);
    await wait(900);
    seen = await bar();
    assert.equal(seen.slot, 1, 'a slide of a third of the width lands on the next slot');
    assert.equal(await m.run('return [...gBrowser.tabpanels.children].filter((p) => p.style.transform).length;'), 0, 'no page keeps a hand-set position');

    // A slow short slide stays where it was.
    await touch([[x, y], [x - 20, y], [x - 60, y], [x - 120, y, 200], [x - 120, y]], 40);
    await wait(900);
    assert.equal((await bar()).slot, 1, 'a slow slide of a tenth stays');

    // A flick goes on even when short.
    await touch([[x, y], [x - 30, y], [x - 70, y], [x - 120, y]], 12);
    await wait(900);
    assert.equal((await bar()).slot, 2, 'a quick flick moves on');

    // Sliding right brings the slot before.
    await touch([[x, y], [x + 30, y], [x + 200, y], [x + 480, y, 120], [x + 480, y]]);
    await wait(900);
    assert.equal((await bar()).slot, 1, 'sliding right brings the slot before');

    // Mid-slide the pages sit under the finger.
    const held = await m.runAsync(`const done = arguments[arguments.length - 1];
      const [x, y] = arguments;
      const u = window.windowUtils;
      const at = (x, y) => [(window.mozInnerScreenX + x) * devicePixelRatio, (window.mozInnerScreenY + y) * devicePixelRatio];
      u.sendNativeTouchPoint(5, u.TOUCH_CONTACT, ...at(x, y), 1, 90, null);
      setTimeout(() => u.sendNativeTouchPoint(5, u.TOUCH_CONTACT, ...at(x - 20, y), 1, 90, null), 20);
      setTimeout(() => u.sendNativeTouchPoint(5, u.TOUCH_CONTACT, ...at(x - 200, y), 1, 90, null), 40);
      setTimeout(() => {
        const panel = gBrowser.tabpanels.querySelector(":scope > .deck-selected");
        const result = { transform: panel.style.transform, width: gBrowser.tabpanels.getBoundingClientRect().width };
        u.sendNativeTouchPoint(5, u.TOUCH_CONTACT, ...at(x, y), 1, 90, null);
        setTimeout(() => { u.sendNativeTouchPoint(5, u.TOUCH_REMOVE, ...at(x, y), 1, 90, null); done(result); }, 200);
      }, 200);`, [x, y]);
    const shift = Number(/translate3d\((-?[\d.]+)px/.exec(held.transform)?.[1]);
    // 200 px of finger, less the 8 px of slop before the axis locks.
    assert.ok(Math.abs(shift + 192) < 2, `the page is 192 px left under the finger (${held.transform})`);
    await wait(900);
    assert.equal((await bar()).slot, 1, 'brought back by the finger, it stays');

    // ---- past the first slot the page stretches, then springs back
    await m.run('gBrowser.selectedTab = StillChrome.slotTabs()[0];');
    await wait(600);
    [x, y] = await slotCenter(0);
    const stretch = await m.runAsync(`const done = arguments[arguments.length - 1];
      const [x, y] = arguments;
      const u = window.windowUtils;
      const at = (x, y) => [(window.mozInnerScreenX + x) * devicePixelRatio, (window.mozInnerScreenY + y) * devicePixelRatio];
      u.sendNativeTouchPoint(6, u.TOUCH_CONTACT, ...at(x, y), 1, 90, null);
      setTimeout(() => u.sendNativeTouchPoint(6, u.TOUCH_CONTACT, ...at(x + 20, y), 1, 90, null), 20);
      setTimeout(() => u.sendNativeTouchPoint(6, u.TOUCH_CONTACT, ...at(x + 400, y), 1, 90, null), 40);
      setTimeout(() => {
        const panel = gBrowser.tabpanels.querySelector(":scope > .deck-selected");
        const during = panel.style.scale;
        u.sendNativeTouchPoint(6, u.TOUCH_REMOVE, ...at(x + 400, y), 1, 90, null);
        setTimeout(() => done({ during, after: panel.style.scale, animating: panel.getAnimations().length }), 900);
      }, 200);`, [x, y]);
    const scaleX = Number(stretch.during.split(' ')[0]);
    assert.ok(scaleX > 1.02 && scaleX < 1.076, `the first page stretches toward the finger (${stretch.during})`);
    assert.equal(stretch.after, '', 'and springs back');
    assert.equal((await bar()).slot, 0);

    // ---- a long press on a slot opens its menu
    [x, y] = await slotCenter(1);
    await touch([[x, y], [x, y, 700], [x, y]]);
    await wait(300);
    const menu = await m.run('return document.querySelector(".st-menu")?.dataset.slot;');
    assert.equal(menu, '1', 'a long press opens the second slot menu');
    await capture('long-press-menu');
    await m.run('window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));');
    await wait(300);
    assert.equal((await bar()).slot, 0, 'the long press did not also switch slots');

    // ---- two fingers on a touchpad over the open bar
    await m.run(`StillChrome.activate(StillChrome.slotTabs()[0]); document.getElementById("still-chrome").classList.add("open");`);
    await wait(600);
    [x, y] = await slotCenter(1);
    // A touchpad reports about every 10 ms, and 140 ms of silence ends a
    // stroke. On a busy computer this window's timers can pause that long, and
    // one stroke turns into two. The fingers did not do that, so the stroke is
    // taken back and made again.
    const stroke = async (x, y, dx, dy, count, every, ctrl) => {
      for (let attempt = 0; ; attempt++) {
        const longest = await m.runAsync(`const done = arguments[arguments.length - 1];
          const [x, y, dx, dy, count, every, ctrl] = arguments;
          window.strokeFrom = { tab: gBrowser.selectedTab, page: gBrowser.selectedBrowser.browsingContext.sessionHistory?.index };
          let n = 0, last = performance.now(), longest = 0;
          const send = () => {
            const now = performance.now();
            longest = Math.max(longest, now - last);
            last = now;
            window.windowUtils.sendWheelEvent(x, y, dx, dy, 0, WheelEvent.DOM_DELTA_PIXEL, ctrl ? Ci.nsIDOMWindowUtils.MODIFIER_CONTROL : 0, 0, 0, 0);
            if (++n < count) setTimeout(send, every); else done(longest);
          };
          send();`, [x, y, dx, dy, count, every, ctrl]);
        await wait(900);
        if (longest < 110) return;
        if (attempt === 7) throw new Error(`This computer is too busy for a touchpad stroke (a pause of ${Math.round(longest)} ms)`);
        console.log(`stroke made again, a pause of ${Math.round(longest)} ms cut it`);
        await m.run(`const { tab, page } = window.strokeFrom;
          const browser = tab.linkedBrowser, history = browser.browsingContext.sessionHistory;
          if (gBrowser.selectedTab !== tab) StillChrome.activate(tab);
          if (history && history.index !== page) browser.gotoIndex(page);`);
        await wait(1200);
      }
    };
    await stroke(x, y, 40, 0, 14, 12, false);
    assert.equal((await bar()).slot, 1, 'a two-finger slide over the bar moves to the next slot');

    await capture('after-touchpad');
    await closeBar();
    const pad = (dx, dy = 0, count = 14, y = 430, ctrl = false) => stroke(640, y, dx, dy, count, 14, ctrl);
    await pad(-40);
    assert.equal((await bar()).slot, 0, 'touchpad over a page, bar closed');
    await touch([[960,430],[920,433],[830,435],[700,440],[490,440],[400,440]], 35);
    await wait(850);
    assert.equal((await bar()).slot, 1, 'swipe left on the page');
    await touch([[650,430],[640,430],[570,430,200],[570,430]], 45);
    await wait(650);
    assert.equal((await bar()).slot, 1, 'a slow short swipe stays');
    await pad(4, 38);
    assert.equal((await bar()).slot, 1, 'vertical scrolling keeps the tab');
    await pad(96, 0, 22);
    assert.equal((await bar()).slot, 2, 'a long stroke moves just once');
    await pad(60);
    assert.equal(await m.run('return StillChrome.slotTabs().length'), 3, 'no extra tab from inertia');
    await touch([[300,700],[350,700],[540,700],[760,700],[815,700]], 35);
    await wait(800);
    assert.equal((await bar()).slot, 2, 'touchscreen over a carousel stays on the page');
    await pad(-45, 0, 14, 700);
    assert.equal((await bar()).slot, 2, 'horizontal scroller keeps the swipe');
    await pad(-14, 3, 12, 700, true);
    assert.equal((await bar()).slot, 1, 'Ctrl explicitly switches tabs over a carousel');
    await pad(14, -3, 12, 430, true);
    assert.equal((await bar()).slot, 2, 'Ctrl with horizontal drift moves only one tab');
    await pad(-12, 0, 12, 430, true);
    assert.equal((await bar()).slot, 1, 'Ctrl with purely horizontal movement');
    await m.run(`gBrowser.selectedBrowser.fixupAndLoadURIString(arguments[0], {triggeringPrincipal:Services.scriptSecurityManager.getSystemPrincipal()});`, [page('#6c5599', 'FOUR')]);
    await wait(1200);
    const title = () => m.run('return gBrowser.selectedBrowser.contentTitle');
    assert.equal(await title(), 'FOUR');
    await pad(1, -6, 6, 430, true);
    assert.equal(await title(), 'FOUR', 'short vertical stroke cancels');
    await pad(3, -18, 19, 430, true);
    assert.equal(await title(), 'TWO', 'Ctrl up goes back once');
    await pad(0, 18, 19, 430, true);
    assert.equal(await title(), 'FOUR', 'Ctrl down goes forward once');
    const fingers = async (direction, pinch = false) => {
      await m.runAsync(`const done = arguments[arguments.length - 1], [direction,pinch] = arguments;
        const u=window.windowUtils;
        let n=0;
        function send() {
          for (let i=0;i<2;i++) {
            const x=540+i*130+(pinch?(i?1:-1)*n*16:0), y=450+direction*n*18;
            u.sendNativeTouchPoint(7+i,n===8?u.TOUCH_REMOVE:u.TOUCH_CONTACT,
              (window.mozInnerScreenX+x)*devicePixelRatio,(window.mozInnerScreenY+y)*devicePixelRatio,1,90,null);
          }
          if (++n<=8) setTimeout(send,32); else done(true);
        }
        send();`,[direction,pinch]);
      await wait(950);
    };
    await fingers(-1);
    assert.equal(await title(), 'TWO', 'two fingers up go back');
    await fingers(1);
    assert.equal(await title(), 'FOUR', 'two fingers down go forward');
    await fingers(-1,true);
    assert.equal(await title(), 'FOUR', 'pinching remains zoom');
    assert.equal((await bar()).slot,1,'history gestures stay in the same slot');
    console.log('PASS page swipes, Ctrl touchpad, two-finger history and pinch');
    console.log(`PASS touch: pull the bar, tap it away, slide and flick between slots, edge stretch, long press menu, touchpad slide (${out})`);
  } finally {
    await session.stop();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

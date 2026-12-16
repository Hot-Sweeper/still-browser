// Look at positions between the first delta and landing. A final tab
// assertion alone can't detect a strip parked halfway during the handoff.
const assert = require('node:assert/strict');
const { launch } = require('./session');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function main() {
  const session = await launch({ headless: true, args: ['--width','1280','--height','800'],
    prefs: { 'ui.prefersReducedMotion': 0 } });
  const m = session.marionette;
  try {
    await m.chrome();
    await wait(2500);
    await m.run(`for (const name of ["second", "third"]) gBrowser.addTrustedTab("data:text/html," + name);
      gBrowser.selectedTab = gBrowser.tabs[0];`);
    await wait(1500);
    const results = [];
    for (const [kind, dx, count, expected] of [['ctrl',18,12,1], ['page',-30,12,0], ['bar',50,12,1], ['flick',-15,5,0], ['nudge',10,3,0]]) {
      await m.run('document.getElementById("still-chrome").classList.toggle("open", arguments[0])', [kind === 'bar']);
      await wait(450);
      const trace = await m.runAsync(`const [kind, dx, count, done] = arguments;
        const panel = gBrowser.tabpanels.querySelector(":scope > .deck-selected");
        const frames = [];
        const start = performance.now();
        const ctrl = kind !== "bar" && kind !== "page";
        let n = 0;
        function send() {
          window.windowUtils.sendWheelEvent(640, kind === "bar" ? 30 : 430, dx, 0, 0,
            WheelEvent.DOM_DELTA_PIXEL, ctrl ? Ci.nsIDOMWindowUtils.MODIFIER_CONTROL : 0, 0, 0, 0);
          if (++n < count) setTimeout(send, 14);
        }
        function sample() {
          const t = performance.now() - start;
          const x = Math.abs(new DOMMatrixReadOnly(getComputedStyle(panel).transform).m41);
          frames.push([Math.round(t), Math.round(x)]);
          if (t < 950) requestAnimationFrame(sample);
          else done({ frames, slot: StillChrome.slotTabs().indexOf(gBrowser.selectedTab) });
        }
        send(); requestAnimationFrame(sample);`, [kind, dx, count]);
      let idle = 0, last = null;
      const moving = trace.frames.filter(([,x]) => x > 10 && x < 1100);
      for (const frame of moving) {
        if (!last || frame[1] !== last[1]) last = frame;
        else idle = Math.max(idle, frame[0] - last[0]);
      }
      console.log(kind, 'longest stationary interval (ms)', idle, 'slot', trace.slot, 'samples', moving.length);
      results.push({kind,idle,slot:trace.slot,expected, samples:moving.length});
    }
    for (const r of results) {
      assert.equal(r.slot,r.expected,r.kind);
      assert.ok(r.samples >= 3 && r.idle < (r.kind === "nudge" ? 55 : 34), JSON.stringify(r));
    }
    console.log('PASS touchpad handoff');
  } finally { await session.stop(); }
}
main().catch(error=>{console.error(error);process.exitCode=1;});

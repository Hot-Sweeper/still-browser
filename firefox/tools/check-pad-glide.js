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
    await m.run(`gBrowser.selectedBrowser.fixupAndLoadURIString("data:text/html,first", {triggeringPrincipal:Services.scriptSecurityManager.getSystemPrincipal()});
      for (const name of ["second", "third"]) gBrowser.addTrustedTab("data:text/html," + name);
      gBrowser.selectedTab = gBrowser.tabs[0];`);
    await wait(1500);
    const results = [];
    for (const [kind, dx, count, expected] of [['ctrl',18,12,1], ['page',-30,12,0], ['bar',50,12,1], ['flick',-15,5,0], ['nudge',10,3,0], ['slow',10,12,1], ['repeat',-18,8,0]]) {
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
          if (++n < count) setTimeout(send, kind === "slow" ? 51 : 14);
        }
        function sample() {
          const t = performance.now() - start;
          const transform = getComputedStyle(panel).transform;
          const x = transform === "none" ? 0 : Math.abs(new DOMMatrixReadOnly(transform).m41);
          frames.push([Math.round(t), Math.round(x)]);
          if (t < 950) requestAnimationFrame(sample);
          else done({ frames, slot: StillChrome.slotTabs().indexOf(gBrowser.selectedTab) });
        }
        send(); requestAnimationFrame(sample);`, [kind, dx, count]);
      let idle = 0, last = null;
      const moving = trace.frames.filter(([,x]) => x > 10 && x < 1100);
      for (let i = 1; i < moving.length; i++) {
        const [time, x] = moving[i];
        const [prevTime, prevX] = moving[i - 1];
        assert.ok(x >= prevX, kind + ' moved backwards mid-slide');
        assert.ok(time - prevTime < 65, kind + ' stalled between animation frames');
      }
      for (const frame of moving) {
        if (!last || frame[1] !== last[1]) last = frame;
        else idle = Math.max(idle, frame[0] - last[0]);
      }
      console.log(kind, 'longest stationary interval (ms)', idle, 'slot', trace.slot, 'samples', moving.length);
      results.push({kind,idle,slot:trace.slot,expected, samples:moving.length});
    }
    for (const r of results) {
      assert.equal(r.slot,r.expected,r.kind);
      if (r.kind === 'nudge') assert.equal(r.samples, 0, 'tiny movement leaves the page completely still');
      else assert.ok(r.samples >= 3 && r.idle < 34, JSON.stringify(r));
    }
    const slot = () => m.run('return StillChrome.slotTabs().indexOf(gBrowser.selectedTab)');
    const pad = async dx => m.run(`window.windowUtils.sendWheelEvent(640, 430, arguments[0], 0, 0,
      WheelEvent.DOM_DELTA_PIXEL, Ci.nsIDOMWindowUtils.MODIFIER_CONTROL, 0, 0, 0);`, [dx]);
    await pad(60);
    await wait(95);
    assert.equal(await slot(), 1, 'first flick');
    await pad(-60);
    await wait(400);
    assert.equal(await slot(), 0, 'reverse during the slide');
    await pad(60);
    await wait(220);
    await pad(60);
    await wait(400);
    assert.equal(await slot(), 2, 'two distinct quick flicks');
    console.log('PASS touchpad handoff, reversal and repeat');
    const arrow = async (value, expected) => {
      await m.chrome();
      const current = await slot();
      await m.content();
      // Marionette can still target the previous tab after a gesture.
      const handles = await m.send('WebDriver:GetWindowHandles');
      await m.send('WebDriver:SwitchToWindow', {handle: (handles.value || handles)[current]});
      await m.send('WebDriver:PerformActions', { actions: [{ type: 'key', id: 'keys', actions: [
        {type:'keyDown',value:'\uE009'}, {type:'keyDown',value}, {type:'keyUp',value}, {type:'keyUp',value:'\uE009'}
      ] }] });
      await m.chrome();
      await wait(400);
      assert.equal(await slot(), expected, 'Ctrl arrow destination');
    };
    const left = '\uE012', right = '\uE014';
    await arrow(right, 2);
    assert.equal(await m.run('return StillChrome.slotTabs().length'), 3, 'no new tab at edge');
    await arrow(left, 1);
    await arrow(right, 2);
    await m.content();
    const tabs = await m.send('WebDriver:GetWindowHandles');
    await m.send('WebDriver:SwitchToWindow', {handle: (tabs.value || tabs)[2]});
    await m.run(`const input = document.body.appendChild(document.createElement('input'));
      input.value = 'hello world'; input.focus(); input.setSelectionRange(11,11);`);
    await arrow(left, 2);
    await m.content();
    assert.ok(await m.run('return document.activeElement.selectionStart < 11'), 'word navigation in a field');
    console.log('PASS Ctrl arrows, edge and editing');
  } finally { await session.stop(); }
}
main().catch(error=>{console.error(error);process.exitCode=1;});

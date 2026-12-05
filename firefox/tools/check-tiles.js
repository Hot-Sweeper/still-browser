// Split view tiles, in an isolated profile: dropping slots on a window's
// zones, a slot from another window, leaving a split, and switching away.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { launch } = require('./session');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const out = path.join(__dirname, '..', '.local', 'checks');
const page = (color, label) => `data:text/html,<title>${label}</title><body style="margin:0;background:${color};color:white;font:700 60px sans-serif;display:grid;place-items:center;height:100vh">${label}</body>`;

async function main() {
  fs.mkdirSync(out, { recursive: true });
  const session = await launch({ headless: true, args: ['--width', '1400', '--height', '900'] });
  const m = session.marionette;
  const shot = async (name) => fs.writeFileSync(path.join(out, `${name}.png`), Buffer.from(await m.screenshot(), 'base64'));
  const state = () => m.run(`return { selected: gBrowser.selectedTab.label, tiled: gBrowser.tabpanels.hasAttribute("still-tiles"),
    slots: Object.fromEntries(StillChrome.slotTabs().map((t) => [t.label, t.splitview ? t.stillTile : null])) };`);
  const tab = (label) => `gBrowser.tabs.find((t) => t.label === "${label}")`;
  try {
    await m.chrome();
    await wait(1500);
    await m.run(`const u = arguments[0]; gBrowser.selectedBrowser.fixupAndLoadURIString(u[0], { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
      for (const x of u.slice(1)) gBrowser.addTrustedTab(x); gBrowser.selectedTab = gBrowser.tabs[0];`,
    [[page('%23224', 'ONE'), page('%23242', 'TWO'), page('%23422', 'THREE'), page('%23442', 'FOUR')]]);
    await wait(2000);

    assert.equal(await m.run('const b = gBrowser.tabpanels.getBoundingClientRect(); return StillChrome.tiles.zoneAt(b.right - 20, b.top + b.height / 2);'), 'right');
    assert.equal(await m.run('const b = gBrowser.tabpanels.getBoundingClientRect(); return StillChrome.tiles.zoneAt(b.left + 20, b.top + 100);'), 'tl');
    assert.equal(await m.run('const b = gBrowser.tabpanels.getBoundingClientRect(); return StillChrome.tiles.zoneAt(b.left + b.width / 2, b.top + b.height / 2);'), 'page');
    assert.equal(await m.run('const b = gBrowser.tabpanels.getBoundingClientRect(); return StillChrome.tiles.zoneAt(b.left + 20, b.top + 20);'), null, 'over the bar there is no zone');

    await m.run(`StillChrome.tiles.drop("right", ${tab('TWO')});`);
    await wait(800);
    let now = await state();
    assert.deepEqual([now.slots.ONE, now.slots.TWO, now.tiled], ['left', 'right', true], 'TWO takes the right half beside ONE');

    await m.run(`StillChrome.tiles.drop("br", ${tab('THREE')});`);
    await wait(800);
    now = await state();
    assert.deepEqual([now.slots.ONE, now.slots.TWO, now.slots.THREE], ['left', 'tr', 'br'], 'THREE takes the bottom right; TWO makes room');
    const rects = await m.run(`return ["ONE", "TWO", "THREE"].map((l) => { const r = document.getElementById(gBrowser.tabs.find((t) => t.label === l).linkedPanel).getBoundingClientRect(); return [r.width > 300, r.height > 300]; });`);
    assert.deepEqual(rects, [[true, true], [true, true], [true, true]], 'all three tiles are on screen');
    await shot('tiles-three');

    // Grab the seams: the column one, then the row one on the right.
    const seam = (cls) => m.run(`const s = document.querySelector(".still-seam." + arguments[0]); if (s.hidden) return null; const r = s.getBoundingClientRect(); return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2), Math.round(r.width), Math.round(r.height)];`, [cls]);
    const col = await seam('col');
    const row = await seam('row');
    assert.ok(col && row, 'both seams are there');
    assert.ok(row[2] < 800, 'the row seam spans only the right column');
    // Pointer events as a hand would make them: down on the seam, moves, up.
    const pull = (from, to) => m.run(`const [a, b] = arguments;
      const fire = (target, type, x, y) => target.dispatchEvent(new PointerEvent(type, { pointerId: 1, pointerType: "mouse", isPrimary: true, button: 0, buttons: type === "pointerup" ? 0 : 1, clientX: x, clientY: y, bubbles: true, cancelable: true, composed: true }));
      const seam = document.elementFromPoint(a[0], a[1]);
      fire(seam, "pointerdown", a[0], a[1]);
      for (let i = 1; i <= 8; i++) fire(window, "pointermove", a[0] + (b[0] - a[0]) * i / 8, a[1] + (b[1] - a[1]) * i / 8);
      fire(window, "pointerup", b[0], b[1]);`, [from, to]).then(() => wait(150));
    // Away from where the two seams cross (there the row seam is on top).
    await pull([col[0], col[1] - 200], [col[0] - 280, col[1] - 200]);
    const rowNow = await seam('row');
    await pull(rowNow, [rowNow[0], rowNow[1] + 200]);
    await wait(300);
    const size = await m.run('return StillChrome.tiles.size();');
    assert.ok(Math.abs(size.col - (700 - 280) / 1400) < 0.02, `column share follows the seam (${size.col})`);
    assert.ok(Math.abs(size.row - (450 + 200) / 900) < 0.03, `row share follows the seam (${size.row})`);
    const widths = await m.run(`return ["ONE", "TWO"].map((l) => Math.round(document.getElementById(gBrowser.tabs.find((t) => t.label === l).linkedPanel).getBoundingClientRect().width));`);
    assert.ok(widths[0] < widths[1], `ONE got narrower (${widths})`);
    await shot('tiles-resized');
    // Switching away and back keeps the sizes.
    await m.run(`gBrowser.selectedTab = ${tab('FOUR')};`);
    await wait(400);
    await m.run(`gBrowser.selectedTab = ${tab('ONE')};`);
    await wait(400);
    assert.ok(Math.abs((await m.run('return StillChrome.tiles.size();')).col - size.col) < 0.001, 'sizes are kept');

    await m.run(`gBrowser.selectedTab = ${tab('FOUR')};`);
    await wait(600);
    assert.equal((await state()).tiled, false, 'a slot outside the split shows on its own');
    await m.run(`gBrowser.selectedTab = ${tab('TWO')};`);
    await wait(600);
    assert.equal((await state()).tiled, true, 'going back shows the split again');

    await m.run(`StillChrome.tiles.drop("page", ${tab('TWO')});`);
    await wait(800);
    now = await state();
    assert.deepEqual([now.selected, now.tiled, now.slots.TWO, now.slots.ONE, now.slots.THREE], ['TWO', false, null, 'left', 'right'], 'TWO leaves; ONE and THREE stay split');
    assert.equal(await m.run(`return document.getElementById(${tab('ONE')}.linkedPanel).getBoundingClientRect().width;`), 0, 'the split rests while TWO shows');

    // A slot from another window, let go on the right half.
    await m.run(`gBrowser.selectedTab = ${tab('FOUR')};`);
    await wait(400);
    await m.run(`StillChrome.detachSlot(${tab('TWO')});`);
    await wait(2500);
    const drag = (x, y, drop) => m.run(`
      const B = [...Services.wm.getEnumerator("navigator:browser")].find((w) => w !== window);
      const moving = B.gBrowser.tabs[0];
      B.StillChrome.state.draggedTab = moving; moving.stillDragging = true;
      const dt = new DataTransfer(); dt.setData("application/x-still-slot", "1");
      const fire = (type) => window.dispatchEvent(new DragEvent(type, { dataTransfer: dt, clientX: arguments[0], clientY: arguments[1], bubbles: true, cancelable: true }));
      fire("dragenter"); fire("dragover");
      const label = document.querySelector(".zone-label").textContent;
      if (arguments[2]) fire("drop");
      return label;`, [x, y, drop]);
    assert.equal(await drag(1380, 450, false), 'Right half');
    await drag(1380, 450, true);
    await wait(1200);
    now = await state();
    assert.equal(await m.run('return [...Services.wm.getEnumerator("navigator:browser")].length;'), 1, 'the other window closed with its slot');
    assert.deepEqual([now.slots.FOUR, now.slots.TWO, now.selected], ['left', 'right', 'TWO'], 'it joins the page that was showing');
    await shot('tiles-from-window');

    // A third column: let go at the right edge of a two column split.
    const zoneLabel = (zone, label) => m.run(`StillChrome.tiles.showZones(arguments[0], gBrowser.tabs.find((t) => t.label === arguments[1])); const text = document.querySelector(".zone-label").textContent; StillChrome.tiles.hideZones(); return text;`, [zone, label]);
    assert.equal(await zoneLabel('right', 'ONE'), 'Right third', 'the preview shows a third column');
    await m.run(`StillChrome.tiles.drop("right", ${tab('ONE')});`);
    await wait(800);
    now = await state();
    assert.deepEqual([now.slots.FOUR, now.slots.TWO, now.slots.ONE, now.slots.THREE, now.selected], ['0,1,0,2', '1,1,0,2', '2,1,0,2', null, 'ONE'], 'three columns side by side; THREE left its old split');
    const panelBoxes = (labels) => m.run(`return arguments[0].map((l) => { const r = document.getElementById(gBrowser.tabs.find((t) => t.label === l).linkedPanel).getBoundingClientRect(); return [Math.round(r.left), Math.round(r.width), Math.round(r.height)]; });`, [labels]);
    let boxes = await panelBoxes(['FOUR', 'TWO', 'ONE']);
    assert.ok(boxes.every(([, w, hgt]) => Math.abs(w - 1400 / 3) < 20 && hgt > 700), `three even columns (${JSON.stringify(boxes)})`);
    assert.ok(boxes[0][0] < boxes[1][0] && boxes[1][0] < boxes[2][0], 'in order left to right');
    const visibleSeams = () => m.run(`return [...document.querySelectorAll(".still-seam")].filter((s) => !s.hidden).map((s) => s.classList.contains("col") ? "col" : "row");`);
    assert.deepEqual(await visibleSeams(), ['col', 'col'], 'a seam on each column line');
    await shot('tiles-three-columns');

    // The second column line moves on its own; the first column keeps its width.
    const lines = await m.run(`return [...document.querySelectorAll(".still-seam.col")].filter((s) => !s.hidden).map((s) => { const r = s.getBoundingClientRect(); return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)]; });`);
    await pull(lines[1], [lines[1][0] + 150, lines[1][1]]);
    await wait(300);
    const three = await m.run('return StillChrome.tiles.size();');
    assert.equal(three.cols.length, 3);
    assert.ok(Math.abs(three.cols[0] - 1 / 3) < 0.01 && three.cols[1] > 0.4 && three.cols[2] < 0.25, `the middle column widened (${three.cols})`);

    // With three columns there is no room on a line; the right edge takes the column over.
    const midLine = await m.run('const b = gBrowser.tabpanels.getBoundingClientRect(); return Math.round(b.left + b.width / 3);');
    assert.notEqual(await m.run(`const b = gBrowser.tabpanels.getBoundingClientRect(); return StillChrome.tiles.zoneAt(arguments[0], b.top + b.height / 2, ${tab('THREE')});`, [midLine]), 'gap:1');
    await m.run(`StillChrome.tiles.drop("br", ${tab('THREE')});`);
    await wait(800);
    now = await state();
    assert.deepEqual([now.slots.FOUR, now.slots.TWO, now.slots.ONE, now.slots.THREE], ['0,1,0,2', '1,1,0,2', '2,1,0,1', '2,1,1,1'], 'a corner splits the right column');

    // The middle page leaves: back to two columns, with names again.
    await m.run(`StillChrome.tiles.drop("page", ${tab('TWO')});`);
    await wait(800);
    now = await state();
    assert.deepEqual([now.slots.FOUR, now.slots.ONE, now.slots.THREE], ['left', 'tr', 'br'], 'two columns once the middle one leaves');

    // On the line between two columns: a new column between them.
    await m.run(`gBrowser.selectedTab = ${tab('ONE')};`);
    // The strip slides to the split first; its seams come once it rests.
    await wait(2500);
    const line = await m.run('const s = [...document.querySelectorAll(".still-seam.col")].find((s) => !s.hidden).getBoundingClientRect(); return Math.round(s.left + s.width / 2);');
    const gapZone = await m.run(`const b = gBrowser.tabpanels.getBoundingClientRect(); return StillChrome.tiles.zoneAt(arguments[0] + 30, b.top + b.height / 2, ${tab('TWO')});`, [line]);
    assert.equal(gapZone, 'gap:1', 'the line between the columns is a zone');
    assert.equal(await zoneLabel('gap:1', 'TWO'), 'Middle third');
    await m.run(`StillChrome.tiles.drop("gap:1", ${tab('TWO')});`);
    await wait(800);
    now = await state();
    assert.deepEqual([now.slots.FOUR, now.slots.TWO, now.slots.ONE, now.slots.THREE], ['0,1,0,2', '1,1,0,2', '2,1,0,1', '2,1,1,1'], 'TWO goes in between');
    boxes = await panelBoxes(['FOUR', 'TWO', 'ONE', 'THREE']);
    assert.ok(boxes.every(([, w, hgt]) => w > 250 && hgt > 300), `every tile is on screen (${JSON.stringify(boxes)})`);
    assert.deepEqual(await visibleSeams(), ['col', 'col', 'row'], 'two column seams and a row seam in the right column');
    await shot('tiles-three-columns-gap');
  } finally {
    await session.stop();
  }
}

main().then(() => console.log('Tiles check passed.'), (error) => { console.error(error); process.exitCode = 1; });

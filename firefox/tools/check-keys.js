// The keyboard lands where the eye is, in a disposable headless profile:
// after Ctrl+T the new slot's page has the focus (the hidden address field
// cannot take it, and typing went nowhere), Ctrl+E opens the side chat on
// every system, the side chat opens without an agent installed, and Ctrl+comma
// opens and closes Settings unless the page wants the key itself.
const assert = require('node:assert/strict');
const { launch } = require('./session');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  const session = await launch({ headless: true, extension: true, prefs: { 'still.theme': 'oled' } });
  const m = session.marionette;
  const key = async (value, ctrl = true) => {
    const press = (type, v) => ({ type, value: v });
    await m.send('WebDriver:PerformActions', { actions: [{ type: 'key', id: 'keys', actions: [
      ...(ctrl ? [press('keyDown', '')] : []), press('keyDown', value), press('keyUp', value), ...(ctrl ? [press('keyUp', '')] : [])] }] });
  };
  try {
    await m.chrome();
    await wait(2500);
    // The focus is read from inside the window: a new Marionette call could
    // itself give it back.
    for (const pause of [0, 400, 1500]) {
      const got = await m.runAsync(`const [pause, done] = arguments;
        const read = () => { const at = document.activeElement; return at === gBrowser.selectedBrowser ? "page" : at?.id || at?.localName || "nothing"; };
        gBrowser.selectedBrowser.focus();
        setTimeout(() => { BrowserCommands.openTab(); setTimeout(() => done(read()), 1200); }, pause);`, [pause]);
      assert.equal(got, 'page', `after Ctrl+T the focus is on ${got}`);
    }
    console.log('Ctrl+T: the new page has the keyboard');

    const open = () => m.run('return StillChat.isOpen();');
    await key('e');
    await wait(900);
    assert.equal(await open(), true, 'Ctrl+E opens the side chat');
    await key('e');
    await wait(900);
    assert.equal(await open(), false, 'Ctrl+E closes it');
    console.log('Ctrl+E: the side chat opens and closes');

    // No agent installed: it says so instead of failing half open.
    const bare = await m.runAsync(`const done = arguments[arguments.length - 1];
      const { StillChat: module } = ChromeUtils.importESModule("resource://still/StillChat.sys.mjs");
      const real = module.chatAgents, errors = [];
      const heard = (event) => errors.push(event.message);
      window.addEventListener("error", heard);
      module.chatAgents = () => [];
      try { StillChat.open(); } catch (error) { errors.push(String(error)); }
      setTimeout(() => {
        const panel = document.getElementById("still-chat");
        const input = panel.querySelector(".chat-input");
        input.value = "hello";
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
        const said = panel.querySelector(".chat-empty-title")?.textContent;
        const focus = panel.contains(document.activeElement);
        const bubbles = panel.querySelectorAll(".chat-user").length;
        input.value = "";
        StillChat.close();
        module.chatAgents = real;
        window.removeEventListener("error", heard);
        done({ errors, said, focus, bubbles });
      }, 900);`);
    assert.deepEqual(bare, { errors: [], said: 'No agent on this computer yet', focus: true, bubbles: 0 });
    console.log('No agent: the side chat opens and says so');

    // An address bar that stays is in reach while Settings is open. Whatever
    // a person asks for comes to the front, and Escape always leaves.
    await m.run('document.getElementById("still-pages").contentWindow.engine.setOn("app.still.base", true);');
    await wait(900);
    const shown = () => m.run('return !document.getElementById("still-settings").hidden;');
    const settings = async (section) => {
      await m.run('StillChrome.showSettings(); setTimeout(() => gBrowser.selectedBrowser.focus(), 300);');
      await wait(900);
      assert.equal(await shown(), true, `Settings opens (${section})`);
    };
    await settings('Escape');
    await key('\uE00C', false);
    await wait(500);
    assert.equal(await shown(), false, 'Escape closes Settings while the page behind has the keyboard');
    await settings('address');
    await m.run(`StillChrome.beginEdit(gBrowser.selectedTab);
      const field = document.querySelector("#still-address .site input");
      field.value = WebExtensionPolicy.getByID("still-prototype@tim.local").getURL("newtab.html#there");
      field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));`);
    await wait(900);
    assert.equal(await shown(), false, 'an address typed over Settings shows its page');
    assert.match(await m.run('return gBrowser.selectedBrowser.currentURI.spec;'), /#there$/);
    await settings('slot');
    await m.run('gBrowser.selectedTab = gBrowser.tabs.find((tab) => !tab.hidden && tab !== gBrowser.selectedTab);');
    await wait(500);
    assert.equal(await shown(), false, 'another slot shows its page');
    await settings('back');
    const back = await m.run('const at = document.querySelector("#still-address .nav-control, #still-chrome .nav-control").getBoundingClientRect(); return [at.x + at.width / 2, at.y + at.height / 2].map(Math.round);');
    await m.send('WebDriver:PerformActions', { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [
      { type: 'pointerMove', x: back[0], y: back[1], origin: 'viewport' }, { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }] }] });
    await wait(500);
    assert.equal(await shown(), false, 'a button of the address bar shows the page it acts on');
    console.log('Settings: gives way to the page asked for, and Escape leaves it from anywhere');

    // Ctrl+comma: over a page, with the keyboard in Settings itself, and in a web app that has the key.
    const page = async (body) => {
      await m.run('gBrowser.selectedBrowser.fixupAndLoadURIString(arguments[0], { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });', [`data:text/html,${encodeURIComponent(body)}`]);
      await wait(1200);
      await m.run('gBrowser.selectedBrowser.focus();');
    };
    await page('<title>Plain</title>');
    await key(',');
    await wait(900);
    assert.equal(await shown(), true, 'Ctrl+comma opens Settings');
    assert.equal(await m.run('return document.activeElement?.closest("#still-settings") !== null;'), true, 'with the keyboard in it');
    await key(',');
    await wait(600);
    assert.equal(await shown(), false, 'and closes it');
    await page('<title>App</title><script>addEventListener("keydown", (event) => { if (event.ctrlKey && event.key === ",") { event.preventDefault(); document.title = "Its own settings"; } })</script>');
    await key(',');
    await wait(900);
    assert.deepEqual([await shown(), await m.run('return gBrowser.selectedBrowser.contentTitle;')], [false, 'Its own settings'], 'a web app that uses it keeps it');
    console.log('Ctrl+comma: opens and closes Settings, after the page had its say');

    // The list under Packs, Gestures and keys: it is there, and what it promises is so.
    await page('<title>Other</title>');
    await m.run('while (StillChrome.slotTabs().length < 3) gBrowser.addTrustedTab("about:blank");');
    await wait(500);
    const at = () => m.run('return StillChrome.slotTabs().indexOf(gBrowser.selectedTab) + 1;');
    for (const n of [3, 1, 2]) {
      await key(String(n));
      await wait(700);
      assert.equal(await at(), n, `Ctrl+${n} goes to slot ${n}`);
    }
    await key('5');
    await wait(400);
    assert.equal(await at(), 2, 'a slot that is not there changes nothing');
    const list = await m.runAsync(`const done = arguments[arguments.length - 1];
      StillChrome.showSettings();
      (async () => {
        const doc = document.getElementById("still-pages").contentDocument, wait = (ms) => new Promise((r) => setTimeout(r, ms));
        let door; for (let i = 0; i < 60 && !(door = doc.querySelector("[data-row=packs]")); i++) await wait(100);
        door.click();
        let rows = []; for (let i = 0; i < 60 && !rows.length; i++) { await wait(100); rows = [...doc.querySelectorAll(".st-arrange .st-info")].map((row) => row.textContent).filter((text) => text.includes("Ctrl+")); }
        const has = (key, modifiers = "") => [...document.querySelectorAll("key")].some((item) => item.getAttribute("disabled") !== "true"
          && [item.getAttribute("key"), item.getAttribute("keycode")].some((at) => at?.toLowerCase() === key.toLowerCase()) && (item.getAttribute("modifiers") || "").split(/[ ,]+/).filter(Boolean).sort().join() === modifiers);
        done({ rows, missing: [["t", "accel"], ["w", "accel"], ["t", "accel,shift"], ["l", "accel"], ["VK_LEFT", "alt"], ["VK_RIGHT", "alt"], ["+", "accel"], ["-", "accel"], ["0", "accel"], ["e", "accel"], [",", "accel"], ["VK_F11", ""], ["q", "accel"]]
          .filter(([key, modifiers]) => !has(key, modifiers)).map((one) => one.join(" ")) });
      })().catch((error) => done(String(error)));`);
    assert.deepEqual(list.missing, [], 'every key of the list is one of this window');
    assert.equal(list.rows.length, 3, JSON.stringify(list));
    assert.match(list.rows.join(' '), /Ctrl\+1 to Ctrl\+5.*Ctrl\+L.*F11/);
    console.log('Ctrl+1 to 5 go to a slot, and Packs lists the keys that always do the same');
  } finally { await session.stop(); }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });

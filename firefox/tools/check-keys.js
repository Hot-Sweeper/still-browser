// The keyboard lands where the eye is, in a disposable headless profile:
// after Ctrl+T the new slot's page has the focus (the hidden address field
// cannot take it, and typing went nowhere), Ctrl+E opens the side chat on
// every system, and the side chat opens without an agent installed.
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
  } finally { await session.stop(); }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });

// Still in German, in a real browser: the window, its panels, the menus, Settings, the side chat,
// the saved logins, the passkey line and the results page are read out as they stand, with every
// tooltip and every name a screen reader hears. A line that is a key of still-strings.js, or that
// talks English, fails. check-words.js reads the code; this sees what comes out of it.
//   node firefox/tools/check-german.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { launch } = require('./session');

const words = (() => {
  const context = {};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../chrome/content/still-strings.js'), 'utf8'), context);
  return context.stillTranslator.words;
})();
const out = path.join(__dirname, '..', '.local', 'checks');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** Keys that are other words in German: seen as they are, they were not translated. */
const keys = new Set(Object.keys(words).filter((key) => words[key] !== key && !Object.values(words).includes(key)));
const ENGLISH = /\b(the|your|with|this|these|and|from|has|have|when|open|close|show|hide|search|could|not|without|again|page|next|turn|every)\b/i;
/** Names, an address Firefox puts into the bookmarks, and what the test agent says. */
const THEIRS = /^(https?:|data:)|^still mcp$|^Still Search$|^support\.mozilla\.org|^Looking at the page first\.$/;

const OPTIONS = { 'still.language': 'de', 'still.chat.agent': 'fake',
  'still.chat.agents': JSON.stringify([{ id: 'fake', name: 'Testagent', command: process.execPath, args: [path.join(__dirname, 'fake-acp-agent.js')] }]) };

(async () => {
  const session = await launch({ prefs: OPTIONS });
  const m = session.marionette;
  const wrong = new Set(), read = new Set();
  try {
    await m.chrome();
    const look = async (where) => {
      const lines = await m.run(`
        const lines = [];
        const walk = (root) => {
          for (const node of root.querySelectorAll("*")) {
            if (/^(script|style|title)$/i.test(node.localName)) continue;
            for (const name of ["title", "aria-label", "aria-description", "aria-roledescription", "placeholder", "tooltiptext", "alt"]) if (node.getAttribute(name)) lines.push(node.getAttribute(name));
            for (const child of node.childNodes) if (child.nodeType === 3 && child.data.trim()) lines.push(child.data.trim());
            if (node.shadowRoot) walk(node.shadowRoot);
            if (node.localName === "iframe" && node.contentDocument) walk(node.contentDocument);
          }
        };
        for (const id of ["still-chrome", "still-layer", "still-chat"]) { const at = document.getElementById(id); if (at) walk(at); }
        return lines;`);
      assert.ok(lines.length, `${where}: nothing to read`);
      for (const line of new Set(lines)) {
        if (read.has(line)) continue;
        read.add(line);
        if (!THEIRS.test(line) && (keys.has(line) || ENGLISH.test(line))) wrong.add(`${where}: ${line}`);
      }
      fs.mkdirSync(out, { recursive: true });
      fs.writeFileSync(path.join(out, `german-${where.replaceAll(' ', '-')}.png`), Buffer.from(await m.screenshot(), 'base64'));
    };
    await m.run('window.resizeTo(1400, 860);');
    await wait(1500);
    await m.runAsync(`const done = arguments[arguments.length - 1];
      const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs");
      gBrowser.selectedBrowser.fixupAndLoadURIString("data:text/html,<title>Eins</title>Eins", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
      Promise.all([PlacesUtils.history.insert({ url: "https://beispiel.example/", title: "Beispiel", visits: [{}] }),
        PlacesUtils.bookmarks.insert({ parentGuid: PlacesUtils.bookmarks.unfiledGuid, url: "https://beispiel.example/", title: "Beispiel" })]).then(() => done(), (error) => done(String(error)));`);
    await wait(900);
    await look('window');
    const press = async (mode) => { await m.run('StillChrome.state.utilityMode = arguments[0]; document.querySelector(".utility-button").click();', [mode]); await wait(1000); };
    for (const mode of ['downloads', 'history', 'bookmarks', 'permissions', 'browser', 'agents']) { await press(mode); await look(mode); }
    for (const mode of ['tabdock', 'original', 'theme', 'theme', 'theme', 'theme']) { await press(mode); await look(`toast ${mode}`); }
    for (const kind of ['create', 'get', 'none', 'exists']) {
      await m.run(`void StillPasskeyUI.ask(gBrowser.selectedBrowser, { request: "test", kind: arguments[0], rpId: "beispiel.example", userName: "ich", verify: true,
        passkeys: arguments[0] === "get" ? [{ id: "a", userName: "ich" }, { id: "b", userName: "du" }] : [] });`, [kind]);
      await wait(300);
      await look(`passkey ${kind}`);
      await m.run('StillPasskeyUI.cancel(gBrowser.selectedBrowser, "test");');
      await wait(300);
    }
    await m.run('StillChrome.agent.ask({ id: 1, name: "Testagent" }); return null;').catch((error) => console.log(`agent: ${error.message.split('\n')[0]}`));
    await wait(500);
    await look('agent asks');
    await m.run('const slot = document.querySelector("#still-chrome .slot"); const box = slot.getBoundingClientRect(); slot.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: box.left + 40, clientY: box.top + 10 }));');
    await wait(400);
    await look('slot menu');
    await m.run('document.body?.click(); StillChrome.showSettings();');
    await wait(2500);
    await m.run('for (const fold of document.getElementById("still-pages").contentDocument.querySelectorAll(".st-more[aria-expanded=false], .import-toggle[aria-expanded=false]")) fold.click();');
    await wait(2500);
    await look('settings');
    await m.run('StillChrome.hideSettings(); StillChat.toggle();');
    await wait(1500);
    await look('chat');
    await m.run(`const input = document.querySelector("#still-chat .chat-input"); input.value = "Hallo"; input.dispatchEvent(new Event("input", { bubbles: true })); document.querySelector("#still-chat .chat-send").click();`);
    await wait(4000);
    await look('chat answers');
  } finally { await session.stop(); }
  assert.deepEqual([...wrong], []);
  console.log(`German: ${read.size} lines read, none in English`);
})().catch((error) => { console.error(error.message); process.exitCode = 1; });

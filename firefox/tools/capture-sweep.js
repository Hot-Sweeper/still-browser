// Screenshots of Still's main surfaces in OLED, dark and light, for a
// visual sweep against the shared Still design: the open bar with slots,
// the tool panel, a toast, a slot's menu, Settings (top and Agents) and the
// side chat. Usage: node firefox/tools/capture-sweep.js <folder> [label]
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { launch } = require('./session');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const out = process.argv[2] || path.join(require('node:os').tmpdir(), 'still-sweep');
const label = process.argv[3] || 'now';

const page = (title, color, text) => `<!doctype html><title>${title}</title><body style="margin:0;font:16px system-ui;background:${color};color:#888;display:grid;place-items:center;height:100vh">${text}</body>`;

async function main() {
  fs.mkdirSync(out, { recursive: true });
  const server = http.createServer((req, res) => {
    const name = req.url.slice(1) || 'one';
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(page(name[0].toUpperCase() + name.slice(1), '#fafaf7', `${name} page`));
  }).listen(8771, '127.0.0.1');
  const session = await launch({ headless: true, args: ['--width', '1280', '--height', '800'], prefs: { 'still.agent.enabled': false } });
  const m = session.marionette;
  const shot = async (name) => {
    const file = path.join(out, `${label}-${name}.png`);
    fs.writeFileSync(file, Buffer.from(await m.screenshot(), 'base64'));
  };
  const openBar = () => m.run('document.querySelector("#still-reveal").dispatchEvent(new MouseEvent("mouseenter", { clientX: 400 }));');
  try {
    await m.chrome();
    await wait(2000);
    await m.run(`const urls = arguments[0]; const p = Services.scriptSecurityManager.getSystemPrincipal();
      gBrowser.selectedBrowser.fixupAndLoadURIString(urls[0], { triggeringPrincipal: p });
      for (const u of urls.slice(1)) gBrowser.addTrustedTab(u); gBrowser.selectedTab = gBrowser.tabs[0];`,
    [['http://127.0.0.1:8771/mail', 'http://127.0.0.1:8771/docs', 'http://127.0.0.1:8771/music']]);
    await wait(2500);
    for (const look of ['oled', 'dark', 'light']) {
      await m.run('StillChrome.applyTheme(arguments[0]);', [look]);
      await wait(500);
      await openBar();
      await wait(700);
      await shot(`${look}-bar`);
      // The tool panel (History) and a toast.
      await m.run('StillChrome.state.utilityMode = "history"; document.querySelector(".utility-button").click();');
      await wait(700);
      await m.run('StillChrome.showToast("Bookmark saved", { label: "Undo", run() {} });');
      await wait(400);
      await shot(`${look}-panel-toast`);
      await m.run('document.querySelector(".utility-button").click();');
      // A slot's menu.
      await openBar();
      await wait(400);
      await m.run(`const pill = document.querySelectorAll("#still-chrome .slot")[1]; const r = pill.getBoundingClientRect();
        pill.dispatchEvent(new MouseEvent("contextmenu", { clientX: r.left + 30, clientY: r.top + 15, bubbles: true, cancelable: true }));`);
      await wait(500);
      await shot(`${look}-slot-menu`);
      await m.run('document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); document.querySelector(".slot-menu, #still-slot-menu")?.hidePopup?.();');
      await wait(300);
      // Settings, top and Agents.
      await m.run('StillChrome.showSettings(); document.getElementById("still-pages").contentDocument.querySelector("main").scrollTop = 0;');
      await wait(900);
      await shot(`${look}-settings-top`);
      await m.run('StillChrome.showSettings({ section: "agents" });');
      await wait(900);
      await m.run('[...document.getElementById("still-pages").contentDocument.querySelectorAll(".st-settings-row")].find((r) => /Let agents use Still/.test(r.textContent)).click();');
      await wait(500);
      await shot(`${look}-settings-agents`);
      await m.run('document.getElementById("still-pages").contentDocument.querySelector(".st-settings-close").click();');
      await wait(400);
      // The side chat.
      await m.run('window.StillChat?.toggle();');
      await wait(900);
      await shot(`${look}-chat`);
      await m.run('window.StillChat?.toggle();');
      await wait(400);
    }
    console.log('captured', out);
  } finally {
    await session.stop();
    server.close();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });

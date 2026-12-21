// Agents are off by default and let in only by the person: while off every
// call is refused (and Still says one asked); turning on shows the warning
// first; then each agent asks once by name, Allow is remembered, Not now
// turns it away, and Remove takes it back. Screenshots go to the folder given.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { launch } = require('./session');
const { StillClient } = require('../agent/client');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const out = process.argv[2] || path.join(require('node:os').tmpdir(), 'still-agent-consent');

async function main() {
  fs.mkdirSync(out, { recursive: true });
  // A normal profile: agents at their default, no debug shortcut.
  const session = await launch({ headless: true, args: ['--width', '1280', '--height', '900'],
    prefs: { 'still.agent.enabled': false, 'still.agent.debug': false } });
  const m = session.marionette;
  const shot = async (name) => {
    const file = path.join(out, `consent-${name}.png`);
    fs.writeFileSync(file, Buffer.from(await m.screenshot(), 'base64'));
    console.log('shot', file);
  };
  const agent = async (name) => {
    for (let i = 0; i < 60 && !fs.existsSync(path.join(session.agentDir, 'agent.json')); i++) await wait(250);
    const client = new StillClient({ dir: session.agentDir, client: name });
    await client.connect();
    return client;
  };
  const code = (promise) => promise.then(() => 'ok', (error) => error.code || error.message);
  try {
    await m.chrome();
    await wait(2000);
    assert.equal(await m.run('return Services.prefs.getDefaultBranch("").getPrefType("still.agent.enabled") === 0 || !Services.prefs.getBoolPref("still.agent.enabled", false);'), true);

    // Off: refused, and Still says so with a way to Settings.
    const claude = await agent('Claude Code');
    assert.equal(await code(claude.call('tabs.list')), 'disabled');
    await wait(300);
    assert.match(await m.run('return document.querySelector("#still-toast").textContent;'), /Claude Code asked to use Still\. Agents are off/);
    assert.equal(await m.run('return document.querySelector("#still-agent-narration").matches(".connecting, .visible");'), false, 'no "Connected" for an agent kept out');
    await shot('off-toast');

    // The side chat is you asking: its agent works while agents are off.
    // An agent Still starts carries the pass...
    const module = 'ChromeUtils.importESModule("resource://still/StillAgent.sys.mjs").StillAgent';
    process.env.STILL_AGENT_CHAT = await m.run(`return ${module}.sideChat.pass();`);
    const chat = await agent('Codex (side chat)');
    delete process.env.STILL_AGENT_CHAT;
    assert.equal(await code(chat.call('tabs.list')), 'ok', 'the side chat pass works while off');
    chat.close?.();
    process.env.STILL_AGENT_CHAT = 'not-the-pass';
    const forged = await agent('Codex (side chat)');
    delete process.env.STILL_AGENT_CHAT;
    assert.equal(await code(forged.call('tabs.list')), 'disabled', 'a wrong pass is still refused');
    forged.close?.();
    // ...and a T3 chat is known by its thread's scratch folder.
    const home = await m.run('return Services.dirsvc.get("Home", Ci.nsIFile).path;');
    const token = JSON.parse(fs.readFileSync(path.join(session.agentDir, 'agent.json'), 'utf8')).token;
    const t3 = await agent('Claude Code');
    const folder = path.join(home, '.t3', 'scratch', '2026-12-15-go-back-to-all-vids-0a1b2c3d');
    await t3.call('hello', { client: 'Claude Code', token, cwd: folder });
    assert.equal(await code(t3.call('tabs.list')), 'disabled', 'an unknown T3 thread is refused');
    await m.run(`${module}.sideChat.addThread("mcp:12345678-1234-1234-1234-12340a1b2c3d");`);
    assert.equal(await code(t3.call('tabs.list')), 'ok', 'the side chat\'s T3 thread works while off');
    assert.match(await m.run(`return ${module}.status().clients.join("|");`), /Claude Code \(side chat\)/);
    t3.close?.();

    // The toast's Settings opens the Agents section; the switch asks first.
    await m.run('document.querySelector("#still-toast button").click();');
    await wait(900);
    await m.run('[...document.getElementById("still-pages").contentDocument.querySelectorAll(".st-settings-row")].find((r) => /^AgentsLet AI agents/.test(r.textContent)).click();');
    await wait(400);
    const pending = await m.run(`const row = [...document.getElementById("still-pages").contentDocument.querySelectorAll(".st-settings-row")].find((r) => /^AgentsLet AI agents/.test(r.textContent));
      return { checked: row.getAttribute("aria-checked"), consent: !!document.getElementById("still-pages").contentDocument.querySelector('.st-review-foot [data-act="on"]'), pref: Services.prefs.getBoolPref("still.agent.enabled", false) };`);
    assert.deepEqual(pending, { checked: 'true', consent: true, pref: false }, 'nothing changes before Turn on');
    await wait(300);
    await shot('warning');
    // Cancel closes it, still off.
    await m.run('[...document.getElementById("still-pages").contentDocument.querySelectorAll(".st-review-foot button")].find((b) => b.textContent === "Cancel").click();');
    await wait(500);
    assert.equal(await m.run('return !document.getElementById("still-pages").contentDocument.querySelector(".st-review-foot") && !Services.prefs.getBoolPref("still.agent.enabled", false);'), true);
    // Turn on turns agents on.
    await m.run('[...document.getElementById("still-pages").contentDocument.querySelectorAll(".st-settings-row")].find((r) => /^AgentsLet AI agents/.test(r.textContent)).click();');
    await wait(400);
    await m.run('document.getElementById("still-pages").contentDocument.querySelector(".st-review-foot [data-act=on]").click();');
    await wait(300);
    assert.equal(await m.run('return Services.prefs.getBoolPref("still.agent.enabled", false);'), true);
    await m.run('document.getElementById("still-pages").contentDocument.querySelector(".st-settings-close").click();');
    await wait(400);

    // On: a new agent asks; its call waits for the answer. Allow lets it in.
    const call = code(claude.call('tabs.list'));
    await wait(500);
    assert.equal(await m.run('const a = document.querySelector("#still-agent-ask"); return a.classList.contains("show") && a.textContent;'), 'Claude Code wants to use Still as youNot nowAllow');
    await shot('ask');
    await m.run('document.querySelector("#still-agent-ask .primary").click();');
    assert.equal(await call, 'ok');
    assert.deepEqual(JSON.parse(await m.run('return Services.prefs.getStringPref("still.agent.allowed", "[]");')), ['Claude Code']);
    claude.close?.();
    // Remembered: the same agent again does not ask.
    const again = await agent('Claude Code');
    assert.equal(await code(again.call('tabs.list')), 'ok');

    // Another agent: Not now turns it away this time.
    const other = await agent('Codex');
    const refused = code(other.call('tabs.list'));
    await wait(500);
    await m.run('[...document.querySelectorAll("#still-agent-ask button")].find((b) => b.textContent === "Not now").click();');
    assert.equal(await refused, 'not_allowed');
    assert.equal(await m.run('return document.querySelector("#still-agent-ask").classList.contains("show");'), false);

    // Settings lists the allowed one; Remove takes it back.
    await m.run('StillChrome.showSettings({ section: "agents" });');
    await wait(900);
    await shot('allowed');
    assert.equal(await m.run('return [...document.getElementById("still-pages").contentDocument.querySelectorAll(".st-settings-row")].find((r) => /^Connected/.test(r.textContent)).textContent;'), 'ConnectedClaude Code', 'an agent turned away is not listed as connected');
    await m.run('document.getElementById("still-pages").contentDocument.querySelector(\'button[aria-label="Remove Claude Code"]\').click();');
    await wait(300);
    assert.deepEqual(JSON.parse(await m.run('return Services.prefs.getStringPref("still.agent.allowed", "[]");')), []);
    // Switching off ends it for everyone.
    await m.run('[...document.getElementById("still-pages").contentDocument.querySelectorAll(".st-settings-row")].find((r) => /^AgentsLet AI agents/.test(r.textContent)).click();');
    assert.equal(await m.run('return Services.prefs.getBoolPref("still.agent.enabled", true);'), false);
    console.log('PASS agent consent');
  } finally {
    await session.stop();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });

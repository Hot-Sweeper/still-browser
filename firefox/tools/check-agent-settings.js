// Agents change Still's settings through the MCP tools settings and
// change_settings, with the same effects as the Settings page; a wrong
// change changes nothing. The tool button's Original page shows one site in
// its own colours and themes it again on the next press.
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { launch } = require('./session');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function mcpClient(agentDir) {
  const { Client } = require('../agent/node_modules/@modelcontextprotocol/sdk/dist/cjs/client/index.js');
  const { StdioClientTransport } = require('../agent/node_modules/@modelcontextprotocol/sdk/dist/cjs/client/stdio.js');
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(__dirname, '..', 'launcher.js'), 'mcp'],
    env: { ...process.env, STILL_AGENT_DIR: agentDir, STILL_AGENT_CLIENT: 'Settings check' }
  });
  const client = new Client({ name: 'check', version: '1' });
  await client.connect(transport);
  return client;
}

async function main() {
  const page = http.createServer((request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html' });
    response.end('<!doctype html><title>Bright</title><body style="background:#fff">A bright page</body>');
  });
  await new Promise((resolve) => page.listen(0, '127.0.0.1', resolve));
  const url = `http://localhost:${page.address().port}/`;
  const session = await launch({ headless: true, args: ['--width', '1280', '--height', '900'] });
  const m = session.marionette;
  let client = null;
  try {
    await m.chrome();
    await wait(1500);
    client = await mcpClient(session.agentDir);
    const call = async (name, args = {}) => {
      const result = await client.callTool({ name, arguments: args });
      return { error: Boolean(result.isError), text: result.content.map((part) => part.text || '').join('\n') };
    };

    // The list says what each setting is and takes.
    const listed = await call('settings');
    assert.equal(listed.error, false, listed.text);
    for (const id of ['theme', 'pages_follow_theme', 'original_sites', 'search_engine', 'tool_button_modes', 'tool_button_mode']) {
      assert.match(listed.text, new RegExp(`^- ${id} \\(`, 'm'), `${id} is listed`);
    }
    assert.match(listed.text, /- theme \(choice: system, light, dark, oled\)/);
    assert.doesNotMatch(listed.text, /^- \S*agent/im, 'agent access is not an agent\'s to change');

    // A change takes effect as in Settings.
    const changed = await call('change_settings', { changes: { theme: 'oled', tool_button_modes: ['original', 'settings', 'chat'] } });
    assert.equal(changed.error, false, changed.text);
    assert.deepEqual(await m.run('return [Services.prefs.getStringPref("still.theme"), document.documentElement.getAttribute("still-theme"), Services.prefs.getStringPref("still.utility.modes")];'),
      ['oled', 'oled', 'original,settings,chat']);

    // One wrong change in a batch changes nothing at all.
    const wrong = await call('change_settings', { changes: { theme: 'light', reading_progress: 'yes' } });
    assert.equal(wrong.error, true);
    assert.match(wrong.text, /reading_progress takes true or false/);
    assert.equal(await m.run('return Services.prefs.getStringPref("still.theme");'), 'oled');
    const unknown = await call('change_settings', { changes: { 'still.agent.enabled': true } });
    assert.equal(unknown.error, true);
    assert.match(unknown.text, /There is no setting still\.agent\.enabled/);

    // Original page on the tool button: own colours, then the theme again.
    await m.run('gBrowser.selectedBrowser.fixupAndLoadURIString(arguments[0], { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });', [url]);
    await wait(1500);
    await m.run('StillChrome.settings.change({ tool_button_mode: "original" });');
    await m.run('document.querySelector(".utility-button").click();');
    await wait(300);
    assert.deepEqual(await m.run('return [Services.prefs.getStringPref("still.darkPages.off", ""), document.querySelector("#still-toast > span:not(.toast-bookmark)").textContent];'),
      ['localhost', 'localhost shows its own colours']);
    const listedSites = await call('settings');
    assert.match(listedSites.text, /- original_sites \(list\) = localhost/);
    await m.run('document.querySelector(".utility-button").click();');
    await wait(300);
    assert.deepEqual(await m.run('return [Services.prefs.getStringPref("still.darkPages.off", ""), document.querySelector("#still-toast > span:not(.toast-bookmark)").textContent];'),
      ['', 'localhost follows your theme again']);

    // Agents give sites as hosts or addresses; both land as hosts.
    assert.equal((await call('change_settings', { changes: { original_sites: ['https://www.Example.com/path', 'news.site'] } })).error, false);
    assert.equal(await m.run('return Services.prefs.getStringPref("still.darkPages.off", "");'), 'example.com,news.site');

    // Light: pages already show as they are, and the button says so.
    await m.run('StillChrome.settings.change({ theme: "light" });');
    await wait(300);
    await m.run('document.querySelector(".utility-button").click();');
    await wait(300);
    assert.equal(await m.run('return document.querySelector("#still-toast > span:not(.toast-bookmark)").textContent;'), 'Pages show as they are while Still is light');
    console.log('PASS agent settings');
  } finally {
    await client?.close().catch(() => {});
    await session.stop();
    page.close();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });

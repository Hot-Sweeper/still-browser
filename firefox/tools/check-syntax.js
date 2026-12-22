// Syntax check for Still's Firefox layer (chrome scripts are not CommonJS,
// and still.cfg has no .js extension).
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const dir = path.join(__dirname, '..', 'chrome');
for (const file of ['still.cfg', 'still-autoconfig.js', 'content/pages-kit.js', 'content/pages.js', 'content/still-address.js', 'content/still-contract.js', 'content/still-packs.js', 'content/still-settings.js', 'content/still-strings.js', 'content/still-window.js', 'content/still-chat.js', 'content/still-logins.js']) {
  new vm.Script(fs.readFileSync(path.join(dir, file), 'utf8'), { filename: file });
}
for (const file of fs.readdirSync(path.join(dir, 'content')).filter((name) => name.endsWith('.mjs'))) {
  execFileSync(process.execPath, ['--check', path.join(dir, 'content', file)], { stdio: 'inherit' });
}
for (const file of ['launcher.js', 'build.js', 'tools/check-build.js', 'devices.js', 'quiet.js', 'identity.js', 'install-runtime.js', 'tools/create-shortcut.js', 'tools/session.js', 'tools/desktop.js', 'tools/marionette.js', 'tools/check-own-screen.js', 'tools/check-ui.js', 'tools/check-linux-launch.js', 'tools/check-scrolling.js', 'tools/check-refresh.js', 'tools/check-watch-refresh.js', 'tools/check-youtube-startup.js', 'tools/check-youtube-chat.js', 'tools/check-security.js', 'tools/check-contract.js', 'tools/check-pack-safety.js', 'tools/check-pack-parts.js', 'tools/check-own-settings.js', 'tools/fixture-pack.js', 'tools/check-jit.js', 'tools/check-sandbox.js', 'sandbox.js', 'tools/check-arrange.js', 'tools/capture-slots.js', 'agent/client.js', 'agent/mcp.js', 'agent/view.js', 'agent/cli.js', 'tools/bench-agent.js']) {
  execFileSync(process.execPath, ['--check', path.join(__dirname, '..', file)], { stdio: 'inherit' });
}
console.log('Still Firefox layer: syntax OK');

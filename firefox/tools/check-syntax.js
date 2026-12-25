// Syntax check for Still's Firefox layer (chrome scripts are not CommonJS,
// and still.cfg has no .js extension).
const assert = require('node:assert/strict');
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
// What Still changes in Playwright's page script (patchPlaywright) finds every line it means, and
// says so when one is gone: without these an agent would read passwords. Then the result still parses.
{
  const module = fs.readFileSync(path.join(dir, 'content/StillAgent.sys.mjs'), 'utf8');
  const start = module.indexOf('function patchPlaywright(');
  const patch = vm.runInNewContext(`(${module.slice(start, module.indexOf('\n}\n', start) + 3)})`, { HIDDEN: '••••••••', fail: (message) => new Error(message) });
  const script = fs.readFileSync(path.join(dir, 'content/still-agent-playwright.js'), 'utf8');
  const patched = patch(script);
  new vm.Script(patched, { filename: 'still-agent-playwright.js, patched' });
  assert.ok(!/[[(]element\.value[\],]/.test(patched), "no field's value is taken as it is");
  for (const line of ['result.children = [element.value];', 'return compositeString(element.value, element']) assert.throws(() => patch(script.replaceAll(line, '')), /has changed/);
}
// One ring for the keyboard's place (Focus in firefox/DESIGN.md): the accent, never white, and
// no second fill under it but in a menu, where the lit row is the ring, and on the bar's own glass.
{
  const own = ['window', 'settings', 'chat', 'dialog', 'errors', 'effort'].map((name) => `chrome/content/still-${name}.css`).concat(['newtab.css', 'newtab-sections.css', 'manage.css'].map((name) => `extension/${name}`));
  const wrong = [];
  for (const file of own) {
    const css = fs.readFileSync(path.join(__dirname, '..', file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (!/:focus/.test(selector)) continue;
      const ring = /outline:\s*\d\S* solid ([^;]+)/.exec(body)?.[1], name = `${file}: ${selector.trim().replace(/\s+/g, ' ')}`;
      if (ring && !/still-accent\) 70%|--st-ring|--focus\)|#c5cac6 70%/.test(ring)) wrong.push(`${name}: another ring, ${ring}`);
      if (/(^|[;\s])background(-color)?:/.test(body) && !/menu|select-more|top-control|\.slot\b|tile-close/.test(selector)) wrong.push(`${name}: a second fill`);
    }
  }
  assert.deepEqual(wrong, []);
}
console.log('Still Firefox layer: syntax OK');

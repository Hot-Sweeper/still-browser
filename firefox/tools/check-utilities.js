// Exercise the actual address resolvers without launching a browser or loading a profile.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const commands = { editor: 'editor.html', timer: 'timer.html', stopwatch: 'timer.html#stopwatch' };
function resolvers(file, names, context) {
  const source = read(file);
  const functions = names.map(name => {
    const start = source.indexOf('function ' + name + '(');
    assert.ok(start >= 0, name);
    const indent = source.slice(source.lastIndexOf('\n', start) + 1, start);
    const end = source.indexOf('\n' + indent + '}', start);
    return source.slice(start, end + indent.length + 2);
  });
  return vm.runInNewContext(functions.join('\n') + '\n({' + names.join(',') + '})', { URL, ...context });
}
const base = 'moz-extension://still-test/';
const win = 'file:///Still/src/';
const searchBaseUrl = 'http://127.0.0.1:48230/';
const desktop = resolvers('firefox/chrome/content/still-window.js', ['utilityUrl', 'asAddress', 'normalizeInput', 'displayUrl'], {
  EXTENSION_ID: 'still', WebExtensionPolicy: { getByID: () => ({ getURL: page => base + page }) },
  isHomeUrl: () => false, SEARCH_BASE: searchBaseUrl, BROWSER_NEW_TAB_URL: base + 'newtab.html',
  lazy: { StillShared: { searchUrlFor: text => searchBaseUrl + 'search?q=' + encodeURIComponent(text) } }
});
const start = resolvers('firefox/extension/newtab.js', ['utilityPage', 'asAddress'], { document: { documentElement: { dataset: {} } } });
const electron = ['src/renderer.js', 'src/start.js'].map(file => resolvers(file,
  ['normalizeInput', file.endsWith('start.js') ? 'defaultSearchUrl' : 'displayUrl'],
  { editorPageUrl: win + 'editor.html', searchBaseUrl }));
for (const [command, page] of Object.entries(commands)) {
  const input = '  ' + command.toUpperCase() + ' ';
  assert.equal(desktop.normalizeInput(input), base + page);
  assert.equal(desktop.displayUrl(base + page), command);
  assert.equal(start.utilityPage(input.trim()), page);
  for (const app of electron) assert.equal(app.normalizeInput(input), win + page);
  assert.equal(electron[0].displayUrl(win + page), command);
  const html = read('firefox/build/' + page.split('#')[0]);
  for (const [, asset] of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
    assert.ok(!asset.includes('..') && fs.existsSync(path.join(root, 'firefox/build', asset)), asset);
  }
  for (const app of [desktop, ...electron]) {
    assert.ok(app.normalizeInput(command + ' for work').startsWith(searchBaseUrl));
    assert.equal(app.normalizeInput(command + '.example'), 'https://' + command + '.example');
  }
  assert.equal(start.utilityPage(command + ' for work'), '');
}
console.log('Utility commands, normal searches, addresses and packaged resources passed.');

for (const value of ['agentfähig.de', 'xn--agentfhig-02a.de', '例子.测试', 'example.org?q=1', 'example.net#top', '192.168.1.1:8080', '[::1]:8000']) {
  assert.equal(desktop.normalizeInput(value), 'https://' + value);
  assert.equal(start.asAddress(value), 'https://' + value);
}
for (const value of ['agentfähig', 'agentfähig.de info', 'name@example.com', 'version 3.14', 'a..de', '3.14']) {
  assert.equal(start.asAddress(value), '');
  assert.ok(desktop.normalizeInput(value).startsWith(searchBaseUrl));
}

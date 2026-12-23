// What Still offers packs (contracts/) against the code and against the loud
// pack that uses all of it (firefox/tools/fixtures/carnival): every id listed
// is read by the window, nothing about safety is listed, and the kit takes the
// loud pack whole. Needs no browser.
//   node firefox/tools/check-contract.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { contract } = require('./build-contract');
const { kit, readPack } = require('./fixture-pack');

const content = path.join(__dirname, '../chrome/content');
const code = Object.fromEntries(['still-window.js', 'still-packs.js', 'still-slots.js', 'StillPacks.sys.mjs', 'pages.js', 'still-chat.js', 'still-address.js', 'still-settings.js', 'still-window.css']
  .map((name) => [name, fs.readFileSync(path.join(content, name), 'utf8')]));
const sections = fs.readFileSync(path.join(__dirname, '../extension/newtab-sections.js'), 'utf8');
const all = Object.values(code).join('\n');
const values = (list) => list.map((one) => one?.value ?? one);

// Words that may never be the name of anything a pack or another device sets.
const SAFETY = /secur|protect|safe|privac|permission|cookie|track|block|filter|adult|content|https|cert|lock|shield|password|passkey|sign|login|jit|dns|proxy|home|agent|update|engine|search\.|site_/i;

(async () => {
  const C = contract();
  const P = await kit();
  // Slots: exactly these two. What each says is no more than numbers, and its line says so.
  const { slots } = P.normaliseContract(C);
  assert.deepEqual([...slots.keys()], ['still.newtab', 'still.strip']);
  assert.deepEqual(Object.keys(slots.get('still.newtab').state.props || {}), [], 'the new tab section is told nothing');
  assert.deepEqual(C.slots.find((one) => one.id === 'still.strip').state.props, { slots: { type: 'integer', min: 0, max: 12 }, open: { type: 'integer', min: 0, max: 12 }, loading: 'boolean' }, 'the strip is told numbers only');
  for (const { id, title, sees, shows, actions } of C.slots) {
    for (const line of [title, sees, shows]) assert.ok(line.en && line.de, `${id} speaks English and German`);
    assert.ok(code['still-slots.js'].includes(`"${id}"`), `${id} has a place`);
    for (const name of Object.keys(actions)) assert.match(code['still-slots.js'], new RegExp(`\\b${name}: afterPress\\(`), `${name} needs a press`);
  }

  // Settings: exactly these five, each with its preference, none about safety.
  const prefs = Object.fromEntries([...code['StillPacks.sys.mjs'].match(/const PREFS = \{([^}]+)\}/)[1].matchAll(/(\w+): "([\w.]+)"/g)].map((m) => [m[1], m[2]]));
  assert.deepEqual(prefs, { pages_follow_theme: 'still.darkPages', reading_progress: 'still.slots.progress', peek_links: 'still.peek.enabled',
    dock_slide: 'still.tabdock.slide', tool_button: 'still.utility.modes' }, 'a pack reaches these preferences and no other');
  assert.deepEqual(C.settings.map((one) => one.key).sort(), Object.keys(prefs).sort());
  for (const { key } of C.settings) assert.doesNotMatch(key, SAFETY, `${key} sounds like safety`);
  for (const { required, key } of C.settings.filter((one) => one.type === 'list')) assert.ok(required.includes('settings'), `${key} always keeps Settings`);

  // Layouts: options, their values, and what can never be taken away.
  for (const layout of C.layouts) for (const option of layout.options) {
    if (!layout.forms.includes('desktop')) continue;
    assert.ok(code['still-packs.js'].includes(`"${option.key}"`), `${option.key} is read`);
    for (const value of values(option.choices || [])) if (value !== 'slides') {
      const attribute = { 'tabs.position': 'still-tabs', 'address.position': 'still-address' }[option.key];
      assert.ok(code['still-window.css'].includes(`[${attribute}="${value}"]`), `${option.key} ${value} has a place`);
    }
    if (option.key === 'bar.buttons') {
      assert.deepEqual(option.required, ['tool', 'close'], 'the way to Settings and Close cannot be left out');
      for (const name of values(option.members)) assert.match(code['still-packs.js'] + all, new RegExp(`\\b${name}: `), `the ${name} button exists`);
    }
    if (option.key === 'newtab.sections') for (const name of values(option.members)) assert.ok(sections.includes(`'${name}'`) || sections.includes(`${name}:`), `the ${name} section exists`);
  }

  // Gestures: each trigger is listened for, each action exists, no reserved key.
  const actions = code['still-window.js'].match(/const barActions = \{([\s\S]*?)\n  \};/)[1];
  const phone = new Set();
  for (const { trigger, forms, actions: may } of C.gestures) {
    if (forms.includes('phone')) { phone.add(trigger); continue; }
    if (trigger.startsWith('key.')) assert.match(trigger, /^key\.([a-z]|delete)$/, `${trigger} is one plain key`);
    else assert.ok(code['still-packs.js'].includes(`"${trigger}"`), `${trigger} is listened for`);
    for (const name of may) if (name !== 'switchTabs') assert.match(actions, new RegExp(`\\b${name}\\b`), `${name} does something`);
  }
  assert.deepEqual([...phone], ['bar.swipeLeft', 'bar.swipeRight', 'bar.swipeUp', 'page.swipeUp', 'page.swipeDown'], 'the phone reads these (android/)');

  // Pictures: the window draws every icon listed, and none that says how safe a site is.
  for (const name of C.iconNames) {
    assert.doesNotMatch(name, /^(lock|shield|key|camera|mic|location|bell|alert|warning|eye|globe|fingerprint|screen|devices|unlock|info)/, `${name} belongs to Still alone`);
    assert.ok(all.includes(`"${name}"`) || code['still-packs.js'].includes(`"${name}"`), `${name} is drawn somewhere`);
  }
  for (const name of C.sounds) assert.ok(all.includes(`"${name}"`), `${name} is played`);

  // The loud pack uses every single thing, and the kit takes all of it.
  const { manifest, files } = readPack();
  const map = new Map(Object.entries(files));
  for (const form of ['desktop', 'phone']) {
    const { dropped } = P.validatePack(manifest, map, { app: 'still', appName: 'Still', form, contract: C });
    assert.deepEqual(dropped.map((one) => `${one.where}: ${one.reason}`), [], 'nothing of the loud pack is left out');
  }
  const uses = (list, pick) => new Set(list.flatMap((part) => Object.keys(pick(part) || {})));
  assert.deepEqual([...uses(manifest.settings, (one) => one.values)].sort(), Object.keys(prefs).sort(), 'it changes every setting');
  assert.deepEqual([...uses(manifest.gestures, (one) => one.values)].sort(), C.gestures.map((one) => one.trigger).sort(), 'it changes every gesture');
  assert.deepEqual([...uses(manifest.layouts, (one) => one.options)].sort(), [...new Set(C.layouts.flatMap((one) => one.options.map((o) => o.key)))].sort(), 'it changes every option');
  assert.deepEqual([...uses(manifest.images, (one) => one.files)].sort(), ['background/newtab', 'logo', ...C.iconNames.map((name) => `icons/${name}`)].sort(), 'it brings every picture');
  assert.deepEqual([...uses(manifest.sounds, (one) => one.files)].sort(), [...C.sounds].sort(), 'it brings every sound');

  // A pack that tries for more gets nothing of it.
  const greedy = structuredClone(manifest);
  greedy.settings = [{ values: { 'security.jit': 'familiar', permissions: true, search_engine: 'x', peek_links: 'yes', 'agent.enabled': true } }];
  greedy.gestures = [{ values: { 'key.ctrl+w': 'settings', 'key.l': 'closeTab', 'key.escape': 'closeTab', 'key.b': 'allowAgents', 'bar.wheel': 'closeTab' } }];
  greedy.images = [{ files: { 'icons/lock': 'images/icons/check.svg', 'icons/shield-check': 'images/icons/check.svg' } }];
  greedy.layouts = [{ layout: 'base', options: { 'address.position': 'hidden', 'bar.buttons': ['back'] } }];
  const map2 = new Map(map).set('still-pack.json', new TextEncoder().encode(JSON.stringify(greedy)));
  const { pack } = P.validatePack(greedy, map2, { app: 'still', appName: 'Still', contract: C });
  const kept = (list, key) => Object.assign({}, ...(list || []).map((one) => one[key] || {}));
  assert.deepEqual(kept(pack.settings, 'values'), {});
  assert.deepEqual(kept(pack.gestures, 'values'), {});
  assert.deepEqual(Object.keys(kept(pack.images, 'files')), []);
  assert.ok(!('address.position' in kept(pack.layouts, 'options')), 'the address bar cannot be hidden');
  console.log('PASS contracts');
})().catch((error) => { console.error(error); process.exitCode = 1; });

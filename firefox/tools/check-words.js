// Still speaks the person's language: every word of the window that somebody can read, hover or
// hear from a screen reader goes through localize, and has German (still-strings.js). This reads
// the code itself, so a new English line fails here before anybody sees it. Needs no browser.
//   node firefox/tools/check-words.js
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');

const root = path.resolve(__dirname, '../..');
const content = 'firefox/chrome/content/';
const acorn = (() => {
  // A second worktree has no node_modules of its own.
  const main = path.resolve(root, require('node:child_process').execFileSync('git', ['rev-parse', '--git-common-dir'], { cwd: root, encoding: 'utf8' }).trim(), '..');
  for (const at of [root, main]) try { return createRequire(path.join(at, 'package.json'))('acorn'); } catch {}
  throw new Error('acorn is missing: run npm ci');
})();

const FILES = [...['still-window.js', 'still-settings.js', 'still-chat.js', 'still-logins.js', 'still-passkeys.js', 'still-packs.js', 'still-address.js', 'still-slots.js', 'pages.js', 'pages-kit.js',
  'whatsnew-page.js', 'StillUpdateRow.sys.mjs', 'StillChat.sys.mjs', 'StillImport.sys.mjs', 'StillPageChild.sys.mjs', 'StillAgent.sys.mjs', 'StillPrivate.sys.mjs'].map((name) => content + name),
  'firefox/extension/newtab.js', 'firefox/extension/searxng-summary.js', 'firefox/extension/manage.js',
  'firefox/extension/youtube-early.js', 'src/youtube-home.js', 'src/youtube-ui.js'];
/** Pages whose own text and labels are put into the person's language after they load (build.js). */
const PAGES = ['firefox/extension/newtab.html', 'firefox/extension/manage.html'];
/** Modules whose errors the window shows as they are. */
const SPOKEN = /still-chat|StillChat|StillImport/;
/** What it says is for agents; only the steps the window tells of are read (stepText). */
const STEPS = /StillAgent\.sys/;
/** In them most texts are files, commands and fields: only errors and what stands in a shown field count. */
const SPOKEN_MODULE = (file) => /(StillChat|StillImport)\.sys/.test(file);

/** Calls that translate what they are given: localize itself, and helpers that call it on these arguments. */
const TRANSLATES = Object.assign(Object.create(null), { localize: [0], translate: [0], t: [0], speak: [0], showToast: [0], showError: [0], toast: [0], failed: [0], openMenu: [2], menu: [2], emptyNote: [0], downloadButton: [0], kept: [1, 2], shownWords: [0], touch: [1], aim: [2], n: [1, 2] });
/** What a person sees: these fields and attributes. */
const SHOWN = new Set(['text', 'title', 'aria-label', 'ariaLabel', 'aria-description', 'aria-roledescription', 'placeholder', 'alt', 'label', 'detail', 'note', 'hint', 'textContent', 'innerText', 'tooltipText', 'tooltiptext']);
/** Names, and keys of the keyboard: the same in every language. */
const NAMES = new Set(fs.readFileSync(path.join(__dirname, 'check-words.names.txt'), 'utf8').split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith('#')));

const strings = (() => {
  const context = {};
  require('node:vm').runInNewContext(fs.readFileSync(path.join(root, content, 'still-strings.js'), 'utf8'), context);
  // Still's YouTube has a table of its own (youtube-words.js).
  const window = {};
  require('node:vm').runInNewContext(fs.readFileSync(path.join(root, 'src/youtube-words.js'), 'utf8'), { window, navigator: {}, localStorage: { getItem: () => null } });
  return { ...window.__stillYouTubeWords.words, ...context.stillTranslator.words };
})();

const name = (node) => node?.type === 'Identifier' ? node.name : node?.type === 'MemberExpression' ? name(node.property) : node?.type === 'ChainExpression' ? name(node.expression) : node?.type === 'Literal' ? String(node.value) : '';
/** With the holes of a put-together text left out. */
const named = (text) => NAMES.has(text.replaceAll('{}', '').trim());
const words = (text) => /\p{L}{2}/u.test(text);
/** Looks like a sentence, or like a word on a button. */
const prose = (text) => {
  const line = text.trim();
  if (!words(line) || /[_=<{;#]|::|\/\/|--|\bvar\(/.test(line)) return false;
  return /^\p{Lu}\p{Ll}+([ …,.!?'’:()]|$)/u.test(line) || /^[\p{L}'’]+( [\p{L}\d'’(),.+:]+)+[.…?!:]?$/u.test(line);
};
/** Where a literal is only compared, sent, thrown or looked up, nobody reads it. */
const QUIET = /^(querySelector|querySelectorAll|closest|matches|addEventListener|getService|QueryInterface|sendAsyncMessage|sendQuery|includes|startsWith|endsWith|indexOf|has|get|set|getBoolPref|setBoolPref|getStringPref|setStringPref|createElement|importESModule|error|warn|log|test|split|join|match|matchAll|replace|replaceAll|reportFrames|localeCompare|getPropertyValue|setProperty|animate|fetch|createBundle|GetStringFromName|formatStringFromName|execute|run|sound|toggleAttribute|removeAttribute|hasAttribute|getAttribute|addBlocker|getResultByName|faviconFor|logo|part)$/;

const problems = [], used = new Set();
for (const file of FILES) {
  const source = fs.readFileSync(path.join(root, file), 'utf8');
  const tree = acorn.parse(source, { ecmaVersion: 'latest', sourceType: file.endsWith('.mjs') ? 'module' : 'script', locations: true });
  const say = (node, what, text) => problems.push(`${file}:${node.loc.start.line}: ${what}: ${JSON.stringify(text)}`);
  const visit = (node, place) => {
    if (!node || typeof node.type !== 'string') return;
    // What only an agent or a model reads, words looked for in results, and the download button of the old Windows build.
    if (/^(VariableDeclarator|FunctionDeclaration)$/.test(node.type) && /^(createUi|handleProgress|selectFormat|agentSettings|agentToggle|GUIDE|promptBlocks|summaryPrompt|messages|MONTH_NAMES|PLAIN_WORDS)$/.test(name(node.id))) return;
    let text = null;
    if (node.type === 'Literal' && typeof node.value === 'string') text = node.value;
    if (node.type === 'TemplateLiteral') text = node.quasis.map((part) => part.value.cooked).join('{}');
    if (text !== null && words(text)) {
      if (place === 'key') {
        used.add(text);
        if (node.type === 'TemplateLiteral' && node.expressions.length) say(node, 'a sentence put together, give localize a whole one with {name} in it', text);
        else if (!Object.hasOwn(strings, text) && !named(text)) say(node, 'no German', text);
      } else if (STEPS.test(file)) return; else if (place === 'shown' ? !/^https?:/.test(text) && !named(text) : place !== 'quiet' && !SPOKEN_MODULE(file) && prose(text) && !named(text)) say(node, 'plain English', text);
    }
    if (node.type === 'CallExpression') {
      const called = name(node.callee);
      visit(node.callee, 'quiet');
      node.arguments.forEach((one, index) => {
        const first = node.arguments[0]?.value;
        visit(one, place === 'key' && called !== 'localize' ? 'key' : TRANSLATES[called]?.includes(index) ? 'key' : called === 'setAttribute' ? index === 1 && SHOWN.has(first) ? 'shown' : 'quiet'
          : called === 'createTextNode' ? 'shown' : called === 'h' && index > 1 ? 'shown' : QUIET.test(called) ? 'quiet' : place === 'shown' && !/^(icon|h)$/.test(called) ? 'shown' : undefined);
      });
      return;
    }
    if (node.type === 'NewExpression') { node.arguments.forEach((one) => visit(one, /Error$/.test(name(node.callee)) ? SPOKEN.test(file) ? 'shown' : 'quiet' : undefined)); return; }
    if (node.type === 'Property') { if (node.computed) visit(node.key, 'quiet'); visit(node.value, /^(class|className|id|icon)$/.test(name(node.key)) ? 'quiet' : place === 'key' || place === 'quiet' ? place : SHOWN.has(name(node.key)) ? 'shown' : undefined); return; }
    if (node.type === 'AssignmentExpression') { visit(node.left, 'quiet'); visit(node.right, node.left.type !== 'MemberExpression' ? place : name(node.left.object) === 'style' ? 'quiet' : SHOWN.has(name(node.left)) ? 'shown' : place); return; }
    if (node.type === 'BinaryExpression' && /^([!=]==?|in|instanceof|[<>]=?)$/.test(node.operator)) { visit(node.left, 'quiet'); visit(node.right, 'quiet'); return; }
    if (node.type === 'SwitchCase') { visit(node.test, 'quiet'); node.consequent.forEach((one) => visit(one)); return; }
    if (node.type === 'MemberExpression') { visit(node.object, place === 'shown' && node.computed ? 'shown' : place === 'key' ? 'key' : undefined); if (node.computed) visit(node.property, 'quiet'); return; }
    if (node.type === 'ConditionalExpression') { visit(node.test, 'quiet'); visit(node.consequent, place); visit(node.alternate, place); return; }
    if (/Function/.test(node.type)) { node.params.forEach((one) => visit(one)); visit(node.body, node.body.type === 'BlockStatement' ? undefined : place); return; }
    if (node.type === 'ThrowStatement' && !SPOKEN.test(file) || node.type === 'ExpressionStatement' && node.directive) return;
    for (const key of Object.keys(node)) {
      if (key === 'loc') continue;
      const value = node[key];
      if (Array.isArray(value)) value.forEach((one) => visit(one, place)); else if (value?.type) visit(value, place);
    }
  };
  visit(tree);
}
for (const file of PAGES) {
  const page = fs.readFileSync(path.join(root, file), 'utf8').replace(/<(head|svg|script|h1)\b[\s\S]*?<\/\1>/g, (whole) => whole.replace(/[^\n]/g, ' '));
  for (const found of page.matchAll(/(?:aria-label|title|placeholder)="([^"]+)"|>([^<>]*\p{L}{2}[^<>]*)</gu)) {
    const text = (found[1] || found[2]).trim();
    if (Object.hasOwn(strings, text)) used.add(text);
    else if (!NAMES.has(text)) problems.push(`${file}:${page.slice(0, found.index).split('\n').length}: no German: ${JSON.stringify(text)}`);
  }
}
// The same {name} in both languages.
for (const [key, german] of Object.entries(strings)) {
  const holes = (text) => [...text.matchAll(/\{\w+\}/g)].map(String).sort().join();
  if (holes(key) !== holes(german)) problems.push(`still-strings.js: other {names} in German: ${JSON.stringify(key)}`);
  // One word per thing (the kit's DESIGN.md, and Words in firefox/DESIGN.md).
  for (const [other, word] of [[/GridAPI/, 'home (Zuhause)'], [/^No (results|matches)$/, 'Nothing found'], [/erneut/, 'nochmal'], [/Zulassen/, 'Erlauben'], [/Tracking-?schutz/i, 'Schutz vor Trackern']])
    if (other.test(key) || other.test(german)) problems.push(`still-strings.js: Still says ${word}: ${JSON.stringify(key)}`);
  if (/[–—]/.test(key + german)) problems.push(`still-strings.js: a long dash: ${JSON.stringify(key)}`);
}
if (problems.length) { console.error(problems.join('\n')); console.error(`${problems.length} words a person would read in the wrong language`); process.exitCode = 1; } else console.log(`Words: ${used.size} lines, all with German`);

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

require('node:child_process').execFileSync(process.execPath, [path.join(__dirname, 'tools/sync-icons.js'), '--check'], { stdio: 'inherit' });

require('node:child_process').execFileSync(process.execPath, [path.join(__dirname, 'tools/sync-ui.js'), '--build'], { stdio: 'inherit' });

require('node:child_process').execFileSync(process.execPath, [path.join(__dirname, 'tools/build-contract.js'), '--check'], { stdio: 'inherit' });

const root = path.resolve(__dirname, '..');
const source = path.join(__dirname, 'extension');
const output = path.join(__dirname, 'build');
const main = fs.readFileSync(path.join(root, 'src', 'main.js'), 'utf8');

function catalog(name) {
  const match = main.match(new RegExp(`const ${name} = Object\\.freeze\\((\\[[\\s\\S]*?\\])\\);`));
  if (!match) throw new Error(`Could not find ${name} in the Electron source.`);
  const value = vm.runInNewContext(`(${match[1]})`, Object.create(null), { timeout: 1000 });
  if (!Array.isArray(value) || !value.length) throw new Error(`${name} is empty.`);
  return value;
}

fs.mkdirSync(output, { recursive: true });
for (const name of fs.readdirSync(source)) {
  fs.copyFileSync(path.join(source, name), path.join(output, name));
}
// The Android start page has its own localization. Bundle the desktop
// dictionary into the extension only on Linux.
const start = path.join(output, 'newtab.js');
const dictionary = fs.readFileSync(path.join(__dirname, 'chrome/content/still-strings.js'), 'utf8');
fs.appendFileSync(start, '\n' + dictionary + `
localConfig.then(({ language }) => {
  const translate = globalThis.stillTranslator(language || navigator.language);
  document.documentElement.lang = language || navigator.language;
  const field = document.getElementById('search-input');
  field.placeholder = translate('Search or enter an address');
  field.setAttribute('aria-label', field.placeholder);
  document.getElementById('tabs').setAttribute('aria-label', translate('Kind of results'));
  for (const tab of document.querySelectorAll('#tabs [data-category]')) tab.textContent = translate(tab.textContent);
});
`);
// Which sections the start page shows is a desktop choice so far: Android
// copies newtab.html as it is.
const startPage = path.join(output, 'newtab.html');
let markup = fs.readFileSync(startPage, 'utf8');
for (const [line, extra] of [
  ['<link rel="stylesheet" href="newtab.css">', '<link rel="stylesheet" href="newtab-sections.css">'],
  ['<script src="newtab.js"></script>', '<script src="newtab-sections.js"></script>']
]) {
  if (!markup.includes(line)) throw new Error(`newtab.html has no ${line}`);
  markup = markup.replace(line, `${line}\n  ${extra}`);
}
fs.writeFileSync(startPage, markup);
for (const name of ['youtube-filter.js', 'youtube-home.js', 'youtube-ui.js']) {
  fs.copyFileSync(path.join(root, 'src', name), path.join(output, name));
}
fs.copyFileSync(path.join(root, 'src', 'start.css'), path.join(output, 'start.css'));
// The same offline tools run in the Windows shell and both Gecko builds. The
// Windows shell reads its own copy of the kit; here it is the one in ui/.
for (const name of ['editor.html', 'editor.css', 'editor.js', 'timer.html', 'timer.css', 'timer.js', 'utility.js', 'utility.css']) {
  const page = fs.readFileSync(path.join(root, 'src', name), 'utf8');
  fs.writeFileSync(path.join(output, name), page.replaceAll('../firefox/chrome/content/', '').replaceAll('vendor/still/', 'ui/'));
}
for (const name of ['ui/still-ui.css', 'ui/still-tokens.css', 'fonts/InterVariable.woff2', 'ui/fonts/InterVariable.woff2']) {
  fs.mkdirSync(path.dirname(path.join(output, name)), { recursive: true });
  fs.copyFileSync(path.join(__dirname, 'chrome/content', name), path.join(output, name));
}
fs.mkdirSync(path.join(output, 'assets'), { recursive: true });
fs.copyFileSync(path.join(root, 'src', 'assets', 'still-icon.png'), path.join(output, 'assets', 'still-icon.png'));
fs.writeFileSync(path.join(output, 'channel-catalog.json'), JSON.stringify({
  learningChannels: catalog('learningChannels'),
  musicChannels: catalog('musicChannels')
}, null, 2));
console.log(`Built Still Firefox prototype in ${output}`);

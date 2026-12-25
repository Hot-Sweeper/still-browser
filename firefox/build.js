// Builds Still's extension (the new tab page, sites, the offline tools) into
// firefox/build. It is made in a folder of its own and put in place whole, so
// nobody ever starts with half of one. The launcher of a checkout asks
// stale() on every start and builds only when a source changed.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const source = path.join(__dirname, 'extension');
const output = path.join(__dirname, 'build');
// Not kept by git: what the build in place was made from, and builds on their way.
const local = path.join(__dirname, '.local');
const stamp = path.join(local, 'build-sources.json');
const SCRIPTS = ['youtube-words.js', 'youtube-filter.js', 'youtube-home.js', 'youtube-ui.js'];
const TOOLS = ['editor.html', 'editor.css', 'editor.js', 'timer.html', 'timer.css', 'timer.js', 'utility.js', 'utility.css'];
const SHARED = ['ui/still-ui.css', 'ui/still-tokens.css', 'fonts/InterVariable.woff2', 'ui/fonts/InterVariable.woff2'];
const STRINGS = 'chrome/content/still-strings.js';

/** Every file the build is made from, with its size and time: a look at the files, none is read. */
function sources() {
  const files = [__filename, path.join(__dirname, STRINGS),
    ...fs.readdirSync(source).sort().map((name) => path.join(source, name)),
    ...['main.js', 'start.css', 'assets/still-icon.png', ...SCRIPTS, ...TOOLS].map((name) => path.join(root, 'src', name)),
    ...SHARED.map((name) => path.join(__dirname, 'chrome/content', name))];
  return JSON.stringify(files.map((file) => {
    const { size, mtimeMs } = fs.statSync(file);
    return [path.relative(root, file), size, mtimeMs];
  }));
}
/** Is there no build, or did a source change since it was made? */
function stale() {
  if (!fs.existsSync(path.join(output, 'manifest.json'))) return true;
  try { return fs.readFileSync(stamp, 'utf8') !== sources(); } catch { return true; }
}

function catalog(name) {
  const main = fs.readFileSync(path.join(root, 'src', 'main.js'), 'utf8');
  const match = main.match(new RegExp(`const ${name} = Object\\.freeze\\((\\[[\\s\\S]*?\\])\\);`));
  if (!match) throw new Error(`Could not find ${name} in the Electron source.`);
  const value = vm.runInNewContext(`(${match[1]})`, Object.create(null), { timeout: 1000 });
  if (!Array.isArray(value) || !value.length) throw new Error(`${name} is empty.`);
  return value;
}

function write(folder) {
  for (const name of fs.readdirSync(source)) {
    fs.copyFileSync(path.join(source, name), path.join(folder, name));
  }
  // The Android start page has its own localization. Bundle the desktop
  // dictionary into the extension only on Linux.
  const start = path.join(folder, 'newtab.js');
  const dictionary = fs.readFileSync(path.join(__dirname, STRINGS), 'utf8');
  fs.appendFileSync(start, '\n' + dictionary + `
  localConfig.then(({ language }) => {
    localize = globalThis.stillTranslator(language || navigator.language);
    document.documentElement.lang = language || navigator.language;
    for (const node of document.querySelectorAll('[aria-label], [title], [placeholder]')) {
      for (const name of ['aria-label', 'title', 'placeholder']) if (node.hasAttribute(name)) node.setAttribute(name, localize(node.getAttribute(name)));
    }
    for (const node of document.querySelectorAll('#tabs [data-category], #lightbox-open')) node.textContent = localize(node.textContent);
  });
  `);
  fs.copyFileSync(path.join(__dirname, STRINGS), path.join(folder, path.basename(STRINGS)));
  // Which sections the start page shows is a desktop choice so far: Android
  // copies newtab.html as it is.
  const startPage = path.join(folder, 'newtab.html');
  let markup = fs.readFileSync(startPage, 'utf8');
  for (const [line, extra] of [
    ['<link rel="stylesheet" href="newtab.css">', '<link rel="stylesheet" href="newtab-sections.css">'],
    ['<script src="newtab.js"></script>', '<script src="newtab-sections.js"></script>']
  ]) {
    if (!markup.includes(line)) throw new Error(`newtab.html has no ${line}`);
    markup = markup.replace(line, `${line}\n  ${extra}`);
  }
  fs.writeFileSync(startPage, markup);
  for (const name of SCRIPTS) {
    fs.copyFileSync(path.join(root, 'src', name), path.join(folder, name));
  }
  fs.copyFileSync(path.join(root, 'src', 'start.css'), path.join(folder, 'start.css'));
  // The same offline tools run in the Windows shell and both Gecko builds. The
  // Windows shell reads its own copy of the kit; here it is the one in ui/.
  for (const name of TOOLS) {
    const page = fs.readFileSync(path.join(root, 'src', name), 'utf8');
    fs.writeFileSync(path.join(folder, name), page.replaceAll('../firefox/chrome/content/', '').replaceAll('vendor/still/', 'ui/'));
  }
  for (const name of SHARED) {
    fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
    fs.copyFileSync(path.join(__dirname, 'chrome/content', name), path.join(folder, name));
  }
  fs.mkdirSync(path.join(folder, 'assets'), { recursive: true });
  fs.copyFileSync(path.join(root, 'src', 'assets', 'still-icon.png'), path.join(folder, 'assets', 'still-icon.png'));
  fs.writeFileSync(path.join(folder, 'channel-catalog.json'), JSON.stringify({
    learningChannels: catalog('learningChannels'),
    musicChannels: catalog('musicChannels')
  }, null, 2));
}

/** Builds that a process left behind when it was stopped in the middle. */
function sweep() {
  for (const name of fs.readdirSync(local)) {
    const pid = Number(/^build-(?:new|old)-(\d+)$/.exec(name)?.[1]);
    if (!pid) continue;
    if (pid !== process.pid) try { process.kill(pid, 0); continue; } catch (error) { if (error.code === 'EPERM') continue; }
    fs.rmSync(path.join(local, name), { recursive: true, force: true });
  }
}

function build() {
  for (const [tool, mode] of [['sync-icons.js', '--check'], ['sync-ui.js', '--build'], ['build-contract.js', '--check']]) {
    execFileSync(process.execPath, [path.join(__dirname, 'tools', tool), mode], { stdio: 'inherit' });
  }
  fs.mkdirSync(local, { recursive: true });
  sweep();
  const next = path.join(local, `build-new-${process.pid}`), old = path.join(local, `build-old-${process.pid}`);
  // Taken first: a source saved while this runs makes the build stale again.
  const from = sources();
  try {
    fs.mkdirSync(next);
    write(next);
    if (fs.existsSync(output)) fs.renameSync(output, old);
    try {
      fs.renameSync(next, output);
    } catch (error) {
      // Another build got there first: a whole one too.
      if (!fs.existsSync(path.join(output, 'manifest.json'))) {
        if (fs.existsSync(old)) fs.renameSync(old, output);
        throw error;
      }
    }
    fs.writeFileSync(stamp, from);
  } finally {
    for (const folder of [next, old]) fs.rmSync(folder, { recursive: true, force: true });
  }
  console.log(`Built Still Firefox prototype in ${output}`);
}

module.exports = { build, stale };
if (require.main === module) build();

// Still's extension is built when a source changed and only then, always whole,
// and a build that fails leaves the last one in place. In a copy of the
// checkout, so nothing of this one is touched. Opens no window.
//   node firefox/tools/check-build.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');

const root = path.resolve(__dirname, '../..');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'still-build-'));
const at = (...parts) => path.join(work, ...parts);
// As on a computer without the shared kit's folder: only the copies kept here.
const env = { ...process.env, HOME: work };
delete env.STILL_ECOSYSTEM;
const node = (code) => {
  const { status, stdout, stderr } = spawnSync(process.execPath, ['-e', code], { cwd: at('firefox'), env, encoding: 'utf8' });
  return { status, out: stdout.trim(), err: stderr };
};
const stale = () => node("process.stdout.write(String(require('./build.js').stale()))").out === 'true';
const build = () => spawnSync(process.execPath, [at('firefox/build.js')], { env, encoding: 'utf8' });
// The last file the build writes, and one of the first.
const whole = () => ['manifest.json', 'newtab.css', 'editor.html', 'ui/still-ui.css', 'channel-catalog.json'].every((name) => fs.existsSync(at('firefox/build', name)));

(async () => {
  try {
    for (const name of ['contracts', 'src', 'package.json', 'design', 'firefox/build.js', 'firefox/extension', 'firefox/chrome', 'firefox/tools']) {
      if (fs.existsSync(path.join(root, name))) fs.cpSync(path.join(root, name), at(name), { recursive: true, filter: (from) => !/fixtures|node_modules/.test(path.relative(root, from)) });
    }
    assert.equal(stale(), true, 'never built');
    let made = build();
    assert.equal(made.status, 0, made.stderr);
    assert.ok(whole());
    assert.equal(stale(), false, 'just built');

    // One changed, added or removed source, or one that is older than before.
    const css = at('firefox/extension/newtab.css');
    fs.appendFileSync(css, '\n/* changed */\n');
    assert.equal(stale(), true, 'a source changed');
    build();
    assert.equal(stale(), false);
    assert.match(fs.readFileSync(at('firefox/build/newtab.css'), 'utf8'), /changed/);
    fs.writeFileSync(at('firefox/extension/extra.js'), '');
    assert.equal(stale(), true, 'a new source');
    build();
    fs.rmSync(at('firefox/extension/extra.js'));
    assert.equal(stale(), true, 'a source went away');
    build();
    assert.equal(fs.existsSync(at('firefox/build/extra.js')), false, 'and is gone from the build');
    fs.utimesSync(css, 1.6e9, 1.6e9);
    assert.equal(stale(), true, 'an older version came back');

    // A build stopped in the middle left its folder: it is never the one in place, and goes.
    fs.mkdirSync(at('firefox/.local/build-new-4194999/ui'), { recursive: true });
    build();
    assert.equal(stale(), false);
    assert.deepEqual(fs.readdirSync(at('firefox/.local')), ['build-sources.json']);

    // Several at once: whoever looks sees a whole build or none.
    const many = Array.from({ length: 4 }, () => spawn(process.execPath, [at('firefox/build.js')], { env, stdio: 'ignore' }));
    let left = many.length, looks = 0;
    for (const child of many) once(child, 'exit').then(() => { left--; });
    while (left) {
      if (fs.existsSync(at('firefox/build/manifest.json'))) { looks++; if (!whole()) assert.ok(!fs.existsSync(at('firefox/build/manifest.json')) || whole(), 'half a build was in place'); }
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    assert.ok(looks > 5);
    assert.ok(many.every((child) => child.exitCode === 0));
    assert.ok(whole());
    assert.equal(stale(), false);
    assert.deepEqual(fs.readdirSync(at('firefox/.local')), ['build-sources.json']);

    // It fails: the last one stays, and it is tried again next time.
    const before = fs.readFileSync(at('firefox/build/newtab.html'), 'utf8');
    fs.writeFileSync(at('firefox/extension/newtab.html'), '<!doctype html>');
    assert.notEqual(build().status, 0);
    assert.equal(fs.readFileSync(at('firefox/build/newtab.html'), 'utf8'), before);
    assert.ok(whole());
    assert.equal(stale(), true);
    console.log('PASS the extension is built when a source changed, and always whole');
  } finally { fs.rmSync(work, { recursive: true, force: true }); }
})().catch((error) => { console.error(error); process.exitCode = 1; });

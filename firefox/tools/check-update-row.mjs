// Exercise the shared desktop presentation without touching a running browser.
import assert from 'node:assert/strict';
import { desktopUpdate } from '../chrome/content/StillUpdateRow.sys.mjs';

const check = () => {};
const restart = () => {};
const base = { current: { version: '0.9.9', build: 9 }, auto: true };
const release = { version: '0.9.10', build: 10, notes: ['One', 'Two', 'Three', 'Four'] };
const newer = { ...base, available: release };
const view = (status, options) => desktopUpdate(status, { check, restart, ...options });
assert.equal(view(null).note, 'Checking');
assert.equal(view(base).title, 'Still 0.9.9, up to date');
assert.equal(view(base).onCheck, check);
assert.equal(view(newer, { checking: true }).note, 'Checking');
assert.equal(view({ current: { ...base.current, source: true } }).onCheck, undefined);
for (const progress of [0, .38, 1]) {
  const row = view({ ...newer, downloading: progress });
  assert.equal(row.title, 'Update ready, 0.9.10');
  assert.equal(row.note, `Downloading, ${progress * 100} %`);
  assert.equal(row.progress, progress);
  assert.equal(row.label, 'Restart to update');
  assert.equal(row.onAction, undefined);
}
assert.equal(view(newer).note, 'One\nTwo\nThree\nInstalls when you close Still');
assert.equal(view({ ...newer, ready: release }).onAction, restart);
assert.equal(view(newer, { restarting: true }).onAction, undefined);
assert.equal(view({ ...base, problem: 'offline' }).label, 'Try again');
assert.equal(view({ ...base, problem: 'offline' }).onAction, check);
assert.equal(view({ ...newer, problem: 'damaged' }).onAction, restart);
assert.equal(view({ ...base, ready: { version: '0.9.8', build: 8 } }).label, 'Restart now');
console.log('PASS desktop update states and actions');

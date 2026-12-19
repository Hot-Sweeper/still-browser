'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Extract and test the actual date and prompt functions from newtab.js.
const source = fs.readFileSync(path.join(__dirname, '..', 'extension', 'newtab.js'), 'utf8');
const start = source.indexOf('const MONTH_NAMES = [');
const end = source.indexOf('\n// A site\'s short name:', start);
assert.ok(start > 0 && end > start, 'summaryPrompt block found in newtab.js');

const helpers = {};
vm.runInNewContext(
  `${source.slice(start, end)}\nObject.assign(exports, { isoDate, fullYearsSince, calendarNotes, summaryPrompt });`,
  { exports: helpers }
);

const { isoDate, fullYearsSince, calendarNotes, summaryPrompt } = helpers;

// Exact Rihanna case from phone screenshot: born Feb 20, 1988, stale 2024 article says 36.
const dec2026 = new Date(2026, 11, 19);
const rihannaSources = [
  {
    title: 'Rihanna - Wikipedia',
    url: 'https://en.wikipedia.org/wiki/Rihanna',
    content: 'Robyn Rihanna Fenty was born on February 20, 1988 in Saint Michael, Barbados.'
  },
  {
    title: 'Rihanna Height, Weight, Age, Boyfriend, Husband, Family, Biography',
    url: 'https://starsunfolded.com/rihanna',
    publishedDate: '2024-03-06T00:00:00Z',
    content: 'Mar 6, 2024 · Rihanna is a Barbadian singer born on February 20, 1988. She is 36 years old.'
  }
];
const [system, user] = summaryPrompt('rihana age', rihannaSources, dec2026);
assert.match(system.content, /Today is December 19, 2026 \(2026-12-19\)/);
assert.match(system.content, /never copy an outdated age/i);
assert.match(user.content, /Today: December 19, 2026 \(2026-12-19\)/);
assert.match(user.content, /February 20, 1988 \(1988-02-20\): 38 full years ago/);
assert.match(user.content, /March 6, 2024 \(2024-03-06\): 2 full years ago/);
assert.match(user.content, /\[2\] Rihanna Height.*\(Published: 2024-03-06\)/);

// Birthday boundary: day before vs day of birthday.
assert.equal(fullYearsSince(1988, 2, 20, new Date(2026, 1, 19)), 37);
assert.equal(fullYearsSince(1988, 2, 20, new Date(2026, 1, 20)), 38);
assert.equal(fullYearsSince(1988, 2, 30, dec2026), null);
assert.equal(fullYearsSince(2026, 5, 1, dec2026), null);
assert.equal(fullYearsSince(2027, 1, 1, dec2026), null);

// German, ordinal, space-separated, dotted numeric, and ISO date formats.
const multi = calendarNotes([
  { title: 'Bio', content: 'Geboren am 20. Februar 1988 (20.02.1988), Debüt am 3. März 2005, Update 2025-12-19.' },
  { title: 'More', content: 'Born Feb. 20th, 1988 and released July 4 2020.' }
], dec2026);
assert.deepEqual([...multi], [
  'February 20, 1988 (1988-02-20): 38 full years ago',
  'March 3, 2005 (2005-03-03): 21 full years ago',
  'December 19, 2025 (2025-12-19): 1 full year ago',
  'July 4, 2020 (2020-07-04): 6 full years ago'
]);

// ISO date strings keep their calendar day regardless of local timezone.
assert.equal(isoDate('2024-03-06T00:00:00Z'), '2024-03-06');

// Queries without full past dates include Today but no elapsed-time block.
const [, noDateUser] = summaryPrompt('how tall is the eiffel tower', [
  { title: 'Eiffel Tower', url: 'https://en.wikipedia.org/wiki/Eiffel_Tower', content: 'Built from 1887 to 1889, 330 metres tall.' },
  { title: 'Facts', url: 'https://example.org/eiffel', content: 'The tower is 330 m tall.' }
], dec2026);
assert.match(noDateUser.content, /Today: December 19, 2026 \(2026-12-19\)/);
assert.doesNotMatch(noDateUser.content, /Exact elapsed time/);

// SearXNG summary content script has the same date context.
const searx = fs.readFileSync(path.join(__dirname, '..', 'extension', 'searxng-summary.js'), 'utf8');
assert.match(searx, /Today is \$\{todayLabel\} \(\$\{todayIso\}\)/);
assert.match(searx, /Exact elapsed time as of/);

console.log('PASS summary prompt');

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
  `${source.slice(start, end)}\nObject.assign(exports, { isoDate, fullYearsSince, calendarNotes, directAnswerQuery, stripCardMarkup, parseSummaryCard, summaryPrompt });`,
  { exports: helpers }
);

const { isoDate, fullYearsSince, calendarNotes, directAnswerQuery, parseSummaryCard, summaryPrompt } = helpers;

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

// SearXNG summary content script has the same date context and card directives.
const searx = fs.readFileSync(path.join(__dirname, '..', 'extension', 'searxng-summary.js'), 'utf8');
assert.match(searx, /Today is \$\{todayLabel\} \(\$\{todayIso\}\)/);
assert.match(searx, /Exact elapsed time as of/);
assert.match(searx, /@math/);
assert.match(searx, /@translate/);

// Prompt teaches @math and @translate cards while keeping prose default for normal queries.
assert.match(system.content, /@math\nexpr:/);
assert.match(system.content, /@translate\nfrom:/);

const plain = (value) => (value == null ? value : JSON.parse(JSON.stringify(value)));

// Streaming partials hide the directive prefix until a full card header arrives.
assert.deepEqual(plain(parseSummaryCard('@', { streaming: true })), { pending: true });
assert.deepEqual(plain(parseSummaryCard('@ma', { streaming: true })), { pending: true });
assert.deepEqual(plain(parseSummaryCard('@translat', { streaming: true })), { pending: true });
assert.equal(parseSummaryCard('@', { streaming: false }), null);
assert.equal(parseSummaryCard('The Eiffel Tower is **330 meters** tall.[1]', { streaming: true }), null);

// Math card: simple arithmetic, trailing "=", bold stripping, code fences, and steps.
assert.deepEqual(plain(parseSummaryCard('@math\nexpr: 5 + 5 =\nresult: **10**')), {
  kind: 'math',
  expr: '5 + 5',
  result: '10',
  steps: ''
});
assert.deepEqual(plain(parseSummaryCard('```\n@math\nexpression: 18% of 240\nanswer: 43.2\nsteps: 0.18 × 240 = 43.2\n```')), {
  kind: 'math',
  expr: '18% of 240',
  result: '43.2',
  steps: '0.18 × 240 = 43.2'
});
// Mid-stream math card renders expression before result arrives.
assert.deepEqual(plain(parseSummaryCard('@math\nexpr: 5 + 5', { streaming: true })), {
  kind: 'math',
  expr: '5 + 5',
  result: '',
  steps: ''
});
// Finished math card without result falls back cleanly to prose.
assert.equal(parseSummaryCard('@math\nexpr: 5 + 5', { streaming: false }), null);

// Translation card: languages, source, result, pronunciation, deduped alts, note.
assert.deepEqual(plain(parseSummaryCard(
  '@translate\nfrom: English\nto: German\nsource: rain\nresult: **Regen**[1]\nalt: Regen | der Regen | regnen (verb)\nnote: As a verb ("to rain"), use **regnen**.[2]'
)), {
  kind: 'translate',
  from: 'English',
  to: 'German',
  source: 'rain',
  result: 'Regen',
  pron: '',
  alt: ['der Regen', 'regnen (verb)'],
  note: 'As a verb ("to rain"), use **regnen**.[2]'
});
assert.deepEqual(plain(parseSummaryCard(
  '@translate\nfrom: English\nto: Japanese\nsource: hello\nresult: こんにちは\npronunciation: konnichiwa'
)), {
  kind: 'translate',
  from: 'English',
  to: 'Japanese',
  source: 'hello',
  result: 'こんにちは',
  pron: 'konnichiwa',
  alt: [],
  note: ''
});

// Direct-answer query check allows math/translation even if web search has < 2 results.
assert.equal(directAnswerQuery('5+5'), true);
assert.equal(directAnswerQuery('48291 * 73'), true);
assert.equal(directAnswerQuery('rain in german'), true);
assert.equal(directAnswerQuery('translate hello to spanish'), true);
assert.equal(directAnswerQuery('rihana age'), false);
assert.equal(directAnswerQuery('how tall is the eiffel tower'), false);

console.log('PASS summary prompt');

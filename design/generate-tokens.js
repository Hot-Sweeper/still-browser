#!/usr/bin/env node
// Still's shared design tokens (design/tokens.json).
//   node design/generate-tokens.js          checks desktop against tokens.json
//   node design/generate-tokens.js --check  the same (kept for scripts that pass it)
// Android reads these values from the shared kit (android/still-kit, app.still.kit.StillTokens),
// which still-ecosystem's ui/build-tokens.mjs generates from this same tokens.json.
// Desktop keeps its values in still-window.css / still-window.js (where they
// are read and tuned); this checks those still equal tokens.json, so a change
// on one side cannot silently leave the other behind.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const tokens = JSON.parse(fs.readFileSync(path.join(__dirname, 'tokens.json'), 'utf8'));
const cssFile = path.join(root, 'firefox/chrome/content/still-window.css');
const jsFile = path.join(root, 'firefox/chrome/content/still-window.js');
const checkOnly = process.argv.includes('--check');
const problems = [];

// ---- desktop CSS: last declaration of each variable per theme context
function cssDeclarations(css) {
  css = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const found = { light: {}, dark: {}, oled: {} };
  const stack = [];
  let i = 0;
  let start = 0;
  while (i < css.length) {
    const ch = css[i];
    if (ch === '{') {
      stack.push(css.slice(start, i).trim());
      start = i + 1;
    } else if (ch === '}') {
      stack.pop();
      start = i + 1;
    } else if (ch === ';') {
      const decl = css.slice(start, i).trim();
      start = i + 1;
      const match = /^(--[\w-]+)\s*:\s*([\s\S]+)$/.exec(decl);
      if (match) {
        const ctx = stack.join(' | ').replace(/\s+/g, ' ');
        let theme = null;
        if (ctx === ':root[still]') theme = 'light';
        else if (ctx === '@media (prefers-color-scheme: dark) | :root[still]') theme = 'dark';
        else if (ctx === ':root[still][still-theme="oled"]') theme = 'oled';
        if (theme) found[theme][match[1].slice(2)] = match[2].replace(/\s*!important\s*$/, '').replace(/\s+/g, ' ').trim();
      }
    }
    i++;
  }
  return found;
}

const norm = (value) => String(value).replace(/\s+/g, ' ').trim();
const css = fs.readFileSync(cssFile, 'utf8');
const declared = cssDeclarations(css);
for (const theme of Object.keys(tokens.colors)) {
  for (const [name, value] of Object.entries(tokens.colors[theme])) {
    const actual = declared[theme][name];
    if (actual === undefined) problems.push(`still-window.css (${theme}): --${name} is missing`);
    else if (norm(actual) !== norm(value)) problems.push(`still-window.css (${theme}): --${name} is "${actual}", tokens.json says "${value}"`);
  }
}
for (const [name, curve] of Object.entries(tokens.easings)) {
  if (name === 'drawer') continue;
  const actual = declared.light[name];
  const expected = `cubic-bezier(${curve.map((n) => String(n).replace(/^0\./, '.')).join(', ')})`;
  if (norm(actual) !== expected) problems.push(`still-window.css: --${name} is "${actual}", tokens.json says "${expected}"`);
}

// ---- desktop JS: spring and timing constants
const js = fs.readFileSync(jsFile, 'utf8');
for (const [name, spring] of Object.entries(tokens.springs)) {
  const match = new RegExp(`const ${name} = \\{ omega: ([\\d.]+)(?:, zeta: ([\\d.]+))? \\}`).exec(js);
  if (!match) problems.push(`still-window.js: ${name} not found`);
  else if (Number(match[1]) !== spring.omega || Number(match[2] ?? 1) !== spring.zeta) {
    problems.push(`still-window.js: ${name} is ω ${match[1]} ζ ${match[2]}, tokens.json says ω ${spring.omega} ζ ${spring.zeta}`);
  }
}
const slide = /const SLIDE_MS = (\d+);/.exec(js);
if (!slide || Number(slide[1]) !== tokens.durations.SLIDE_MS) problems.push(`still-window.js: SLIDE_MS is ${slide?.[1]}, tokens.json says ${tokens.durations.SLIDE_MS}`);

if (problems.length) {
  console.error(`Design tokens drifted:\n- ${problems.join('\n- ')}`);
  process.exit(1);
}
console.log('Design tokens: desktop agrees with tokens.json.');

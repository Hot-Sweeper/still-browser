#!/usr/bin/env node
// Still's shared design tokens (design/tokens.json).
//   node design/generate-tokens.js          writes the Android tokens and checks desktop
//   node design/generate-tokens.js --check  only checks; fails when anything drifted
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
const ktFile = path.join(root, 'android/app/src/main/java/app/still/browser/ui/StillTokens.kt');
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

// ---- Android: Kotlin tokens with every theme fully resolved
function resolveTheme(theme) {
  const chain = theme === 'light' ? ['light'] : theme === 'dark' ? ['light', 'dark'] : ['light', 'dark', 'oled'];
  const out = {};
  for (const step of chain) Object.assign(out, tokens.colors[step]);
  for (const [name, value] of Object.entries(out)) {
    const ref = /^var\(--([\w-]+)\)$/.exec(value);
    if (ref) out[name] = out[ref[1]];
  }
  return out;
}

function argb(value) {
  value = value.trim();
  if (value === 'transparent') return '0x00000000';
  let r, g, b, a = 1;
  let m;
  if ((m = /^#([0-9a-f]{3})$/i.exec(value))) [r, g, b] = [...m[1]].map((c) => parseInt(c + c, 16));
  else if ((m = /^#([0-9a-f]{6})$/i.exec(value))) [r, g, b] = [0, 2, 4].map((k) => parseInt(m[1].slice(k, k + 2), 16));
  else if ((m = /^rgba?\(([^)]+)\)$/.exec(value))) {
    const parts = m[1].split(',').map((s) => Number(s.trim()));
    [r, g, b] = parts;
    if (parts.length > 3) a = parts[3];
  } else if ((m = /^(\d+),\s*(\d+),\s*(\d+)$/.exec(value))) [r, g, b] = m.slice(1).map(Number);
  else throw new Error(`Cannot read colour "${value}"`);
  const hex = (n) => Math.round(n).toString(16).padStart(2, '0').toUpperCase();
  return `0x${hex(a * 255)}${hex(r)}${hex(g)}${hex(b)}`;
}

function shadows(value) {
  if (/^0 0 0 transparent$/.test(value.trim())) return 'emptyList()';
  const list = value.split(/,(?![^(]*\))/).map((part) => {
    const m = /^\s*(-?[\d.]+)(?:px)?\s+(-?[\d.]+)(?:px)?\s+([\d.]+)(?:px)?\s+(.+)$/.exec(part);
    if (!m) throw new Error(`Cannot read shadow "${part}"`);
    return `StillShadow(${m[1]}f, ${m[2]}f, ${m[3]}f, Color(${argb(m[4])}))`;
  });
  return `listOf(${list.join(', ')})`;
}

const camel = (name) => name.replace(/^still-/, '').replace(/-(\w)/g, (_, c) => c.toUpperCase());
const num = (n) => (Number.isInteger(n) ? `${n}f` : `${n}f`);

function kotlin() {
  const themes = ['light', 'dark', 'oled'].map((theme) => [theme, resolveTheme(theme)]);
  const names = Object.keys(themes[0][1]);
  const isShadow = (name) => /shadow$/.test(name);
  const isRgb = (name) => /-rgb$/.test(name);
  const fieldName = (name) => (isRgb(name) ? camel(name.replace(/-rgb$/, '')) : camel(name));
  const lines = [];
  lines.push('// Generated by design/generate-tokens.js from design/tokens.json. Do not edit.');
  lines.push('package app.still.browser.ui');
  lines.push('');
  lines.push('import androidx.compose.animation.core.CubicBezierEasing');
  lines.push('import androidx.compose.ui.graphics.Color');
  lines.push('');
  lines.push('data class StillShadow(val x: Float, val y: Float, val blur: Float, val color: Color)');
  lines.push('');
  lines.push('data class StillSpring(val omega: Float, val zeta: Float) {');
  lines.push('    /** Compose stiffness for unit mass: ω². */');
  lines.push('    val stiffness: Float get() = omega * omega');
  lines.push('    val dampingRatio: Float get() = zeta');
  lines.push('');
  lines.push('    fun spec(): androidx.compose.animation.core.SpringSpec<Float> = androidx.compose.animation.core.spring(zeta, omega * omega)');
  lines.push('}');
  lines.push('');
  lines.push('data class StillColors(');
  for (const name of names) lines.push(`    val ${fieldName(name)}: ${isShadow(name) ? 'List<StillShadow>' : 'Color'},`);
  lines.push(')');
  lines.push('');
  lines.push('object StillTokens {');
  for (const [theme, values] of themes) {
    lines.push(`    val ${theme} = StillColors(`);
    for (const name of names) lines.push(`        ${fieldName(name)} = ${isShadow(name) ? shadows(values[name]) : `Color(${argb(values[name])})`},`);
    lines.push('    )');
  }
  lines.push('');
  for (const [name, c] of Object.entries(tokens.easings)) {
    lines.push(`    val ${camel(name === 'drawer' ? 'ease-drawer' : name)} = CubicBezierEasing(${c.map(num).join(', ')})`);
  }
  lines.push('');
  for (const [name, s] of Object.entries(tokens.springs)) {
    const id = name.toLowerCase().replace(/_(\w)/g, (_, ch) => ch.toUpperCase());
    lines.push(`    val ${id} = StillSpring(${num(s.omega)}, ${num(s.zeta)})`);
  }
  lines.push('');
  for (const [name, ms] of Object.entries(tokens.durations)) {
    const id = name === 'SLIDE_MS' ? 'slideMs' : `${name}Ms`;
    lines.push(`    const val ${id} = ${ms}`);
  }
  lines.push('');
  for (const [name, value] of Object.entries(tokens.shape)) lines.push(`    const val ${name} = ${num(value)}`);
  lines.push('}');
  return `${lines.join('\n')}\n`;
}

const generated = kotlin();
const current = fs.existsSync(ktFile) ? fs.readFileSync(ktFile, 'utf8') : null;
if (current !== generated) {
  if (checkOnly) problems.push(`${path.relative(root, ktFile)} is out of date; run npm run tokens`);
  else {
    fs.mkdirSync(path.dirname(ktFile), { recursive: true });
    fs.writeFileSync(ktFile, generated);
    console.log(`Wrote ${path.relative(root, ktFile)}`);
  }
}

if (problems.length) {
  console.error(`Design tokens drifted:\n- ${problems.join('\n- ')}`);
  process.exit(1);
}
console.log('Design tokens: desktop and Android agree.');

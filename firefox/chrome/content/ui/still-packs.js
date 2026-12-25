/* Still packs: the engine every web Still app reads packs with
   (plans/PACK-FORMAT.md; phase 1 values, phase 2 modules through
   still-modules.js).

   It reads a .stillpack (a zip), an unpacked folder (a map of files) or a
   manifest object, checks every value against its type and range, keeps
   the colour guards and the contrast floor, stacks the packs (your own
   changes, then packs top to bottom, then the built-in Still pack) and
   hands the app the result: the Look as CSS variables per theme context,
   the layout, settings defaults, images, sounds and each pack's options,
   with a change event.

   Nothing from a pack runs here. A pack's modules run only in a sealed
   frame (StillUI.slot), after this device approved them. A bad value is left out with a reason
   and the next pack down supplies it; only a broken file is refused, with
   one plain line. No DOM is needed to validate or resolve (node tests and
   `node ui/packs/check.mjs` use the same code). */
import { TOKENS } from './still-tokens.js';
import { STILL_PACK, BASE_PACK, STILL_ICONS, MARKET_OPEN } from './packs/builtin.js';
import * as StillModules from './still-modules.js';
import * as StillArrange from './still-arrange.js';

export const PACK_FORMAT = 1;
export const LOOK_CONTRACT = 1;
export const STILL_ID = 'app.still.still';
export const BASE_ID = 'app.still.base';
/** What the looks Still brings along are called by (ui/packs/themes): still.theme.paper. One at a time, in every list. */
export const THEME_ID = 'still.theme.';
export const CONTEXTS = ['oled', 'dark', 'light'];
export const PARTS = ['look', 'layouts', 'settings', 'gestures', 'images', 'sounds', 'modules'];
const PART_ON = { look: true, layouts: true, settings: true, gestures: true, images: true, sounds: false, modules: false };
const MB = 1024 * 1024;
export const LIMITS = Object.freeze({ total: 25 * MB, files: 400, image: 4 * MB, imagePx: 4096, sound: 200 * 1024, soundSeconds: 2, font: 2 * MB });
const KINDS = { json: 'json', svg: 'image', png: 'image', webp: 'image', woff2: 'font', ttf: 'font', otf: 'font', ogg: 'sound', opus: 'sound' };
const FOLDER = { image: 'images/', font: 'fonts/', sound: 'sounds/' };
export const SOUND_MOMENTS = ['tick', 'toggle-on', 'toggle-off', 'confirm', 'toast', 'error'];
const NEVER_PACKABLE = ['block', 'blocking', 'agent', 'agents', 'plugin', 'plugins', 'home', 'update', 'updates', 'permission', 'permissions', 'trust', 'protection', 'security', 'privacy', 'module', 'modules', 'approve', 'approval', 'approvals'];
const DENSITY = { compact: 0.86, regular: 1, roomy: 1.16 };
const HAPTICS = ['light', 'normal', 'firm'];
const UNDO_MS = 10 * 60 * 1000;
const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const clone = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

/* ------------------------------------------------------------- colours */

/** [r, g, b, a] with r, g, b 0 to 255 and a 0 to 1, or null. Only the forms
    the spec allows: #rgb, #rrggbb, rgb(), rgba(), and transparent. */
export function parseColor(input) {
  if (typeof input !== 'string') return null;
  const s = input.trim().toLowerCase();
  if (s === 'transparent') return [0, 0, 0, 0];
  let m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(s);
  if (m) {
    const x = m[1].length === 3 ? m[1].replace(/./g, '$&$&') : m[1];
    return [0, 2, 4].map((i) => parseInt(x.slice(i, i + 2), 16)).concat(1);
  }
  const n = '(\\d{1,3}(?:\\.\\d+)?|\\.\\d+)';
  m = new RegExp(`^rgba?\\(\\s*${n}\\s*,\\s*${n}\\s*,\\s*${n}\\s*(?:,\\s*${n}\\s*)?\\)$`).exec(s);
  if (!m) return null;
  const c = m.slice(1, 4).map(Number);
  const a = m[4] == null ? 1 : Number(m[4]);
  if (c.some((v) => v > 255) || a > 1) return null;
  return [...c, a];
}
const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
const luminance = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
/** A colour laid over an opaque one. */
export const over = (fg, bg) => [0, 1, 2].map((i) => fg[i] * fg[3] + bg[i] * (1 - fg[3])).concat(1);
/** WCAG contrast of a (possibly see-through) colour on an opaque background. */
export function contrast(fg, bg) {
  const a = luminance(over(fg, bg)), b = luminance(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}
function hueChroma([r, g, b]) {
  const max = Math.max(r, g, b) / 255, min = Math.min(r, g, b) / 255, c = max - min;
  if (!c) return { hue: 0, chroma: 0 };
  const R = r / 255, G = g / 255, B = b / 255;
  let h = max === R ? ((G - B) / c) % 6 : max === G ? (B - R) / c + 2 : (R - G) / c + 4;
  h *= 60;
  return { hue: (h + 360) % 360, chroma: c };
}
/** On and danger stay apart: both clearly coloured, 60 degrees of hue between them. */
export function huesApart(a, b) {
  const x = hueChroma(a), y = hueChroma(b);
  if (x.chroma < 0.2 || y.chroma < 0.2) return false;
  const d = Math.abs(x.hue - y.hue);
  return Math.min(d, 360 - d) >= 60;
}

/** Splits a CSS list at top level commas. */
const topSplit = (s) => {
  const out = []; let depth = 0, cur = '';
  for (const ch of s) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && !depth) { out.push(cur.trim()); cur = ''; } else cur += ch;
  }
  out.push(cur.trim());
  return out;
};
/** A box shadow as layers of { x, y, blur, spread, color }, or null. */
export function parseShadow(s) {
  if (typeof s !== 'string' || /url\(|var\(|gradient|inset/i.test(s)) return null;
  const layers = [];
  for (const part of topSplit(s)) {
    const m = /(rgba?\([^)]*\)|#[0-9a-f]{3,6}\b|transparent)/i.exec(part);
    if (!m) return null;
    const color = parseColor(m[1]);
    const lens = part.replace(m[1], ' ').trim().split(/\s+/).filter(Boolean);
    if (!color || lens.length < 2 || lens.length > 4) return null;
    const px = lens.map((l) => (/^-?(\d+(\.\d+)?|\.\d+)(px)?$/.test(l) && (l === '0' || l.endsWith('px') || /^-?0$/.test(l)) ? parseFloat(l) : NaN));
    if (px.some(Number.isNaN)) return null;
    layers.push({ x: px[0], y: px[1], blur: px[2] ?? 0, spread: px[3] ?? 0, color });
  }
  return layers;
}

/* ------------------------------------------------------- look contract
   Built from the Still pack, which build-tokens.mjs makes from tokens.json:
   every colour, duration, spring, curve and shape key keeps its tokens.json
   name, so a pack and the tokens speak the same words. */
const STILL_LOOK = STILL_PACK.look[0];
const STILL_COLORS = { dark: STILL_LOOK.colors.dark, light: STILL_LOOK.colors.light, oled: { ...STILL_LOOK.colors.dark, ...STILL_LOOK.colors.oled } };
const COLOR_KEYS = Object.keys(STILL_COLORS.light);
const NOT_A_COLOR = new Set(['still-agent-rgb']);
const GUARDED = new Set(['still-switch-on', 'still-danger', 'still-danger-press']);
const FLOOR_KEYS = ['still-text', 'still-muted', 'still-accent'];
const springKeys = new Set(Object.keys(TOKENS.springs).map((k) => `${k}_SPRING`));
const easingNames = { drawer: 'still-ease-drawer' };
const MOTION_KIND = {};
for (const [k, v] of Object.entries(STILL_LOOK.motion)) MOTION_KIND[k] = Array.isArray(v) ? 'easing' : isObj(v) ? 'spring' : 'duration';
const SHAPE_RANGES = { radius: [0, 1.5], pressScale: [0.88, 1], rowPressScale: [0.94, 1], liftScale: [1, 1.08] };
export const LOOK = Object.freeze({
  version: LOOK_CONTRACT,
  colors: COLOR_KEYS.filter((k) => !NOT_A_COLOR.has(k)),
  guarded: [...GUARDED, 'still-canvas (OLED)'],
  motion: Object.keys(MOTION_KIND),
  shape: [...Object.keys(SHAPE_RANGES), 'density'],
  type: ['font', 'fontBold', 'scale'],
  feel: ['haptics'],
});

/* ------------------------------------------------------------- values
   check(spec, value) -> { ok: value } or { why }; names: how many of the
   reasons are only a name this app lacks. A spec says what a place
   takes: { type: 'color' | 'number' | 'choice' | 'switch' | ..., min, max,
   choices }. Options are checked against the place they stand for. */
const fits = (spec, v, W = EN) => {
  switch (spec.type) {
    case 'color': return parseColor(v) ? { ok: v } : { why: W.notColor(v) };
    case 'number':
      if (!isNum(v)) return { why: W.notNumber(v) };
      if (v < spec.min || v > spec.max) return { why: W.outside(v, spec.min, spec.max) };
      return { ok: v };
    case 'choice': return spec.choices.includes(v) ? { ok: v } : { why: W.notOneOf(v, spec.choices), names: typeof v === 'string' ? 1 : 0 };
    case 'switch': return typeof v === 'boolean' ? { ok: v } : { why: W.notSwitch(v) };
    // An ordered list: what the app lacks goes, what must stay comes back (still-arrange.js).
    case 'list': {
      if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) return { why: W.notList };
      const a = StillArrange.arrange(spec, v);
      return { ok: a.list, names: a.unknown.length, fixed: [...a.unknown.map((m) => W.notMember(m)), ...a.added.map((m) => W.mustStay(m)), ...a.cut.map((m) => W.listMax(m, spec.max))] };
    }
    case 'text': return typeof v === 'string' && v.length <= 200 ? { ok: v } : { why: W.notShortText };
    default: return { why: W.notSettable };
  }
};
/** Does an option's whole range fit a place? */
function optionFits(opt, spec, W = EN) {
  if (spec.type === 'shadow' || spec.type === 'easing' || spec.type === 'font') return W.optionCannot(spec.label);
  if (opt.type !== spec.type) return W.optionType(opt.key, opt.type, spec.label, spec.type);
  if (spec.type === 'number' && (opt.min < spec.min || opt.max > spec.max)) return W.optionRange(opt.key, opt.min, opt.max, spec.label, spec.min, spec.max);
  if (spec.type === 'choice') {
    const bad = opt.choices.map((c) => c.value).filter((v) => !spec.choices.includes(v));
    if (bad.length) return W.optionChoices(opt.key, bad, spec.label);
  }
  if (spec.type === 'list') {
    const bad = opt.members.map((c) => c.value).filter((v) => !spec.members.includes(v));
    if (bad.length) return W.optionChoices(opt.key, bad, spec.label);
  }
  return null;
}
/** The spec an option's own values are checked against. */
const specOfOption = (o) => ({ type: o.type, min: o.min, max: o.max, choices: o.choices?.map((c) => c.value), ...(o.type === 'list' ? { members: o.members.map((c) => c.value), required: o.keep, default: o.default, max: undefined } : {}) });
/** The value a person gave a pack's option, as it shows: a list also has the parts a newer version of the pack brought. */
const givenOption = (o, v) => (o.type === 'list' ? StillArrange.arrange(specOfOption(o), v, StillArrange.newToPerson(specOfOption(o), v)).list : v);
/** Their value as it is kept: a list with what they hid (still-arrange.js), 24 names at most, as every kit takes one. */
const keptOption = (o, v, was) => (o.type === 'list' ? StillArrange.keepList(specOfOption(o), v, was).slice(0, 24) : v);

/* --------------------------------------------------------------- words */
const ID = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/;
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9a-z.-]+)?(?:\+[0-9a-z.-]+)?$/i;
const OPTION_KEY = /^[a-z0-9]+(?:\.[a-z0-9]+)*$/;
const APP_ID = /^still(?:-[a-z0-9]+)*$/;
const PATH = /^[a-z0-9._\-/]+$/;
/** A string or { en, de, ... } in the person's language. */
export function text(v, lang = 'en') {
  if (typeof v === 'string') return v;
  if (isObj(v)) return v[lang] ?? v.en ?? Object.values(v).find((x) => typeof x === 'string') ?? '';
  return '';
}
const textOk = (v, max) => (typeof v === 'string' ? v.length > 0 && v.length <= max
  : isObj(v) && Object.keys(v).length > 0 && Object.entries(v).every(([k, s]) => /^[a-z]{2}(-[a-z]{2})?$/i.test(k) && typeof s === 'string' && s.length > 0 && s.length <= max));
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const andList = (xs, and = 'and') => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} ${and} ${xs[xs.length - 1]}`);

/* The engine's own sentences: refusals, values left out, the add summary
   and the colour notes, in English and German (DESIGN.md, Words). The
   language is createPacks' `lang`; an app changes any line with
   createPacks({ labels }) or brings another language the same way. What a
   pack says about itself comes from the pack. */
const q = JSON.stringify;
const deNum = (n) => String(n).replace('.', ',');
const KIND_DE = { image: 'Bilder', font: 'Schriften', sound: 'Klänge' };
export const PACK_TEXT = Object.freeze({
  en: {
    and: 'and', thisApp: 'this app', nothing: 'Nothing for this app', off: (part) => `${part} (off)`,
    part: { look: 'Look', layouts: 'Layouts', settings: 'Settings', gestures: 'Gestures', images: 'Images', sounds: 'Sounds', modules: 'Modules' },
    context: { oled: 'OLED', dark: 'dark', light: 'light' }, // de: whole phrases ("im dunklen Design")
    options: (n) => plural(n, 'option', 'options'),
    leftOut: (n) => `${plural(n, 'value', 'values')} left out`,
    baseLike: (apps) => `The layout you know from other ${apps}, in Still's look`,
    // A value left out, for whoever uses the pack: what it is and one short why (leftOutWords).
    plain: {
      value: 'The pack\'s value does not fit here', none: 'This app does not have it', never: 'Packs may not change this', unknown: 'Still does not know this',
      file: 'Its file is missing or cannot be read', long: 'It is longer than 2 seconds', big: 'The picture is too large', letters: 'It lacks some letters', read: 'This device cannot read this font file', fonts: 'This app keeps its own fonts',
      oled: 'OLED always stays black', code: 'Its code does not follow the rules',
      desktop: 'Only on the desktop', phone: 'Only on the phone',
    },
    thing: {
      color: { canvas: 'Background colour', text: 'Text colour', muted: 'Quiet text colour', accent: 'Accent colour', line: 'Line colour', danger: 'Warning colour', switch: 'Switch colour', changed: 'Colour of what changed', pill: 'Button colour', slot: 'Card colour', soul: 'Glow colour', title: 'Title colour', shadow: 'Shadow', '': 'Colour' },
      context: { oled: 'OLED', dark: 'dark', light: 'light' },
      look: { radius: 'Corners', density: 'Spacing', liftScale: 'Lifted cards', pressScale: 'Pressed buttons', rowPressScale: 'Pressed rows', font: 'Font', fontBold: 'Bold font', scale: 'Text size', haptics: 'Vibration', motion: 'Motion' },
      image: { logo: 'App mark', cover: 'Default cover', background: 'Background picture', icon: 'Icon', '': 'Picture' },
      sound: { tick: 'Tick sound', 'toggle-on': 'Switch-on sound', 'toggle-off': 'Switch-off sound', confirm: 'Confirm sound', toast: 'Message sound', error: 'Error sound', '': 'Sound' },
      about: { description: 'Description', homepage: 'Website', updates: 'Update address', license: 'Licence' },
      layout: 'Layout', setting: 'Setting', gesture: 'Gesture', option: 'Option', module: 'Part with code', quote: (s) => `"${s}"`,
    },
    // Refused, one plain line.
    notZip: 'This is not a .stillpack file',
    zip64: 'Large zip files (zip64) are not used for packs',
    tooManyFiles: (max) => `The pack has more than ${max} files`,
    zipDamaged: 'The zip directory is damaged',
    encrypted: (name) => `${name}: encrypted files are not read`,
    link: (name) => `${name}: links are not allowed in a pack`,
    zipInside: (name) => `${name}: zips inside a pack are not allowed`,
    packedOdd: (name) => `${name}: packed in a way Still does not read`,
    unpacksBig: (mb) => `The pack unpacks to more than ${mb} MB`,
    damaged: (name) => `${name}: damaged`,
    noManifest: 'still-pack.json is missing',
    fileCount: (n, max) => `The pack has ${n} files, ${max} at most`,
    fileName: (name) => `${name}: file names use a to z, 0 to 9, dots, dashes and folders only`,
    fileType: (name, ext) => `${name}: .${ext} files are not allowed in a pack`,
    folder: (name, kind, dir) => `${name}: ${kind}s belong in ${dir}`,
    imageBig: (name, mb) => `${name}: an image may be ${mb} MB at most`,
    fontBig: (name, mb) => `${name}: a font may be ${mb} MB at most`,
    soundBig: (name, kb) => `${name}: a sound may be ${kb} KB at most`,
    packBig: (mb) => `The pack is larger than ${mb} MB`,
    notPack: 'Not a pack',
    badJson: 'still-pack.json is not valid JSON',
    notJsonObject: 'still-pack.json is not a JSON object',
    format: 'still-pack.json: "format" must be a whole number, 1 now',
    newerApp: (app) => `Needs a newer ${app}`,
    id: 'still-pack.json: "id" must be 3 to 64 lower case letters and digits, joined by dots or dashes',
    reservedId: 'still-pack.json: ids starting with app.still. belong to Still\'s own packs',
    name: 'still-pack.json: "name" must be 1 to 40 letters',
    version: 'still-pack.json: "version" must look like 1.2.0',
    author: 'still-pack.json: "author" must be the maker\'s name: 1 to 40 letters on one line, no sentence and no symbols',
    hiddenLetters: (field) => `still-pack.json: "${field}" has letters nobody can see or tell apart`,
    claims: (field) => `still-pack.json: "${field}" may not say Still, official, verified or checked, nor sound like a message of the app. Only Still\'s own packs do`,
    noName: 'Unnamed pack', noAuthor: 'unknown',
    // Notes on the pack.
    someNewer: (app) => `Some parts need a newer ${app}`,
    older: (app) => `Made for an older ${app}`,
    // Values left out: shown after where they were, in lower case.
    notColor: (v) => `${q(v)} is not a colour Still reads (#rgb, #rrggbb, rgb(), rgba())`,
    notNumber: (v) => `${q(v)} is not a number`,
    outside: (v, min, max) => `${v} is outside ${min} to ${max}`,
    notOneOf: (v, list) => `${q(v)} is not one of ${list.join(', ')}`,
    notSwitch: (v) => `${q(v)} is not on or off`,
    notList: 'is not a list of names',
    notMember: (m) => `"${m}" is not a part this app has there`,
    mustStay: (m) => `"${m}" always stays, so it was put back`,
    listMax: (m, max) => `"${m}" does not fit, ${max} at most`,
    notShortText: 'not a short text',
    notSettable: 'not a value packs may set',
    optionCannot: (label) => `${label} cannot come from an option`,
    optionType: (key, type, label, need) => `option "${key}" is a ${type}, ${label} needs a ${need}`,
    optionRange: (key, omin, omax, label, min, max) => `option "${key}" goes from ${omin} to ${omax}, ${label} takes ${min} to ${max}`,
    optionChoices: (key, bad, label) => `option "${key}" offers ${bad.join(', ')}, which ${label} does not take`,
    description: 'must be one line of up to 140 letters',
    https: 'must be an https address',
    spdx: 'is not an SPDX name',
    optionKey: 'needs a key of lower case letters, digits and dots',
    optionTwice: 'is declared twice',
    optionKind: (t) => `type ${q(t)} is not color, number, choice, list or switch`,
    optionTitle: 'needs a title of up to 32 letters',
    optionLine: 'its line may be up to 80 letters',
    optionMinMax: 'needs min below max',
    optionStep: 'step must be above 0',
    optionList: 'needs 2 to 6 choices with unique values and titles',
    optionMembers: 'needs 2 to 24 members with unique values and titles, and keep names some of them',
    optionDefault: (why) => `its default: ${why}`,
    optionNoDefault: 'needs a default, so the pack works untouched',
    undeclared: (key) => `uses option "${key}", which the pack does not declare`,
    forBad: '"for" names apps (still-*) and forms (phone, desktop)',
    whenBad: '"when" needs an option the pack declares',
    whenNever: (key) => `"when" compares option "${key}" with a value it can never have`,
    notObject: 'is not an object',
    notPackColor: 'is not a colour packs may set',
    tokenRef: 'only Still\'s own packs refer to other tokens',
    notShadow: 'is not a shadow Still reads',
    shadowShape: 'must keep the shape of Still\'s shadow: change only its colour and blur',
    blur: 'blur goes from 0 to 40 px',
    canvasSolid: 'the canvas must be solid',
    oledBlack: 'OLED keeps a true black canvas; a pack wanting another canvas ships it as its dark context',
    spring: 'needs { omega, zeta }',
    curve: 'a curve is four numbers: x from 0 to 1, y from -0.5 to 1.6',
    fontFile: 'names a file in fonts/ that is not in the pack, or "inter"',
    fontBoldAlone: 'stands beside a "font" from fonts/, in the same entry',
    fontUnread: 'the font file cannot be read here, so Inter stays',
    fontLetters: (file) => `${file || 'the font'} lacks some Latin or German letters (äöüß), so Inter stays`,
    keepsFonts: (app) => `${app} keeps its own fonts`,
    layoutOf: (app) => `the layout of ${app}`,
    layoutOption: (key) => `layout option ${key}`,
    noLayoutOption: (app, key) => `${app} has no layout option "${key}"`,
    setting: (key) => `setting ${key}`,
    typeScale: 'type scale',
    needsValues: 'needs "values"',
    unsafe: 'a pack can change how an app looks and feels, never how safe it is',
    noSetting: (app, key) => `${app} has no packable setting "${key}"`,
    gesture: (t) => `gesture ${t}`,
    notTrigger: (t) => `"${t}" is not a gesture or key Still knows`,
    neverTrigger: 'Back, Escape and the system\'s own gestures and keys always do what they do',
    noGesture: (app, t) => `${app} has nothing to choose for "${t}"`,
    contextsBad: '"contexts" names oled, dark and light',
    needsFiles: 'needs "files"',
    imageName: (name) => `"${name}" is not an image name packs may set`,
    notShown: (app, name) => `${app} does not show "${name}"`,
    notInPack: (path) => `${path} is not in the pack`,
    takes: (name, types) => `"${name}" takes ${types.join(' or ')}`,
    notPicture: (path, ext) => `${path} is not a ${ext.toUpperCase()} picture`,
    pixels: (path, px, max) => `${path} is ${px} px on its long side, ${max} at most`,
    noIcon: (name) => `there is no icon "${name}" in Still\'s set`,
    soundMoment: (m) => `"${m}" is not a moment Still plays a sound for`,
    soundFile: (path) => `${path} is not an .ogg or .opus file in the pack`,
    soundLong: (path, s) => `${path} is longer than ${s} s`,
    soundBad: (path) => `${path} is not a sound Still can play (Opus or Vorbis in an Ogg file)`,
    refused: (why) => `refused: ${why}`,
    noOption: 'No such option',
    // A cleaned SVG: after its file name.
    svgEntities: 'defines its own entities',
    svgBroken: 'is not well formed',
    svgStart: 'does not start with <svg>',
    svgColour: (val) => `uses ${val}; this image is drawn in the text colour (currentColor)`,
    svgGrid: (grid) => `needs viewBox="0 0 ${grid} ${grid}"`,
    svgOutside: 'points outside itself',
    // The colour guards and the contrast floor (`where` is a context word).
    faint: (where, low, floor) => `too faint on ${where} (${low.toFixed(1)}:1, needs ${floor.toFixed(1)}:1)`,
    textFaint: (where) => `Still's text would be too faint on it on ${where}`,
    nearOn: 'too close to the on colour; on and danger must stay apart',
    nearDanger: 'too close to Still\'s danger red; on and danger must stay apart',
    // An option's colour that fell through. who: { still } or { name } or {}.
    fell: (n, who) => `${n.why[0].toUpperCase()}${n.why.slice(1).replace(/ \(.*\)$/, '')}, using ${who.still ? 'Still\'s' : `${who.name || 'the next pack'}'s`} colour`,
    readable: (n) => `${plural(n, 'colour', 'colours')} from Still or the next pack, to stay readable`,
  },
  de: {
    and: 'und', thisApp: 'diese App', nothing: 'Nichts für diese App', off: (part) => `${part} (aus)`,
    part: { look: 'Aussehen', layouts: 'Anordnung', settings: 'Einstellungen', gestures: 'Gesten', images: 'Bilder', sounds: 'Klänge', modules: 'Module' },
    context: { oled: 'im OLED-Design', dark: 'im dunklen Design', light: 'im hellen Design' },
    options: (n) => plural(n, 'Option', 'Optionen'),
    leftOut: (n) => `${plural(n, 'Wert', 'Werte')} ausgelassen`,
    baseLike: (apps) => `Die Anordnung, die du von anderen ${apps} kennst, in Stills Aussehen`,
    plain: {
      value: 'Der Wert aus dem Pack passt hier nicht', none: 'Das gibt es in dieser App nicht', never: 'Das dürfen Packs nicht ändern', unknown: 'Das kennt Still nicht',
      file: 'Die Datei fehlt oder ist nicht lesbar', long: 'Länger als 2 Sekunden', big: 'Das Bild ist zu groß', letters: 'Es fehlen Buchstaben', read: 'Dieses Gerät kann diese Schriftdatei nicht lesen', fonts: 'Diese App behält ihre eigenen Schriften',
      oled: 'OLED bleibt immer schwarz', code: 'Der Code hält sich nicht an die Regeln',
      desktop: 'Nur am Desktop', phone: 'Nur am Handy',
    },
    thing: {
      color: { canvas: 'Hintergrundfarbe', text: 'Textfarbe', muted: 'Farbe für leisen Text', accent: 'Akzentfarbe', line: 'Linienfarbe', danger: 'Warnfarbe', switch: 'Schalterfarbe', changed: 'Farbe für Geändertes', pill: 'Knopffarbe', slot: 'Kartenfarbe', soul: 'Leuchtfarbe', title: 'Titelfarbe', shadow: 'Schatten', '': 'Farbe' },
      context: { oled: 'OLED', dark: 'dunkel', light: 'hell' },
      look: { radius: 'Ecken', density: 'Abstände', liftScale: 'Angehobene Karten', pressScale: 'Gedrückte Knöpfe', rowPressScale: 'Gedrückte Zeilen', font: 'Schrift', fontBold: 'Fette Schrift', scale: 'Textgröße', haptics: 'Vibration', motion: 'Bewegung' },
      image: { logo: 'App-Zeichen', cover: 'Standard-Cover', background: 'Hintergrundbild', icon: 'Symbol', '': 'Bild' },
      sound: { tick: 'Tick-Klang', 'toggle-on': 'Klang beim Einschalten', 'toggle-off': 'Klang beim Ausschalten', confirm: 'Klang beim Bestätigen', toast: 'Klang bei Meldungen', error: 'Klang bei Fehlern', '': 'Klang' },
      about: { description: 'Beschreibung', homepage: 'Website', updates: 'Update-Adresse', license: 'Lizenz' },
      layout: 'Anordnung', setting: 'Einstellung', gesture: 'Geste', option: 'Option', module: 'Teil mit Code', quote: (s) => `„${s}“`,
    },
    notZip: 'Das ist keine .stillpack-Datei',
    zip64: 'Große Zip-Dateien (zip64) werden für Packs nicht genutzt',
    tooManyFiles: (max) => `Das Pack hat mehr als ${max} Dateien`,
    zipDamaged: 'Das Zip-Verzeichnis ist beschädigt',
    encrypted: (name) => `${name}: verschlüsselte Dateien werden nicht gelesen`,
    link: (name) => `${name}: Verknüpfungen sind in einem Pack nicht erlaubt`,
    zipInside: (name) => `${name}: Zips in einem Pack sind nicht erlaubt`,
    packedOdd: (name) => `${name}: so gepackt, dass Still es nicht lesen kann`,
    unpacksBig: (mb) => `Das Pack ist entpackt größer als ${mb} MB`,
    damaged: (name) => `${name}: beschädigt`,
    noManifest: 'still-pack.json fehlt',
    fileCount: (n, max) => `Das Pack hat ${n} Dateien, höchstens ${max} gehen`,
    fileName: (name) => `${name}: Dateinamen nutzen nur a bis z, 0 bis 9, Punkte, Bindestriche und Ordner`,
    fileType: (name, ext) => `${name}: .${ext}-Dateien sind in einem Pack nicht erlaubt`,
    folder: (name, kind, dir) => `${name}: ${KIND_DE[kind] || kind} gehören nach ${dir}`,
    imageBig: (name, mb) => `${name}: ein Bild darf höchstens ${deNum(mb)} MB groß sein`,
    fontBig: (name, mb) => `${name}: eine Schrift darf höchstens ${deNum(mb)} MB groß sein`,
    soundBig: (name, kb) => `${name}: ein Klang darf höchstens ${deNum(kb)} KB groß sein`,
    packBig: (mb) => `Das Pack ist größer als ${deNum(mb)} MB`,
    notPack: 'Das ist kein Pack',
    badJson: 'still-pack.json ist kein gültiges JSON',
    notJsonObject: 'still-pack.json ist kein JSON-Objekt',
    format: 'still-pack.json: "format" muss eine ganze Zahl sein, derzeit 1',
    newerApp: (app) => `Braucht eine neuere Version von ${app}`,
    id: 'still-pack.json: "id" muss aus 3 bis 64 Kleinbuchstaben und Ziffern bestehen, verbunden mit Punkten oder Bindestrichen',
    reservedId: 'still-pack.json: IDs, die mit app.still. beginnen, gehören zu Stills eigenen Packs',
    name: 'still-pack.json: "name" muss 1 bis 40 Zeichen lang sein',
    version: 'still-pack.json: "version" muss wie 1.2.0 aussehen',
    author: 'still-pack.json: "author" muss der Name des Autors sein: 1 bis 40 Zeichen in einer Zeile, kein Satz und keine Symbole',
    hiddenLetters: (field) => `still-pack.json: "${field}" hat Zeichen, die man nicht sieht oder verwechselt`,
    claims: (field) => `still-pack.json: "${field}" darf nicht Still, offiziell, verifiziert oder geprüft sagen, und nicht wie eine Meldung der App klingen. Das tun nur Stills eigene Packs`,
    noName: 'Pack ohne Namen', noAuthor: 'unbekannt',
    someNewer: (app) => `Manche Teile brauchen eine neuere Version von ${app}`,
    older: (app) => `Für eine ältere Version von ${app} gemacht`,
    notColor: (v) => `${q(v)} ist keine Farbe, die Still liest (#rgb, #rrggbb, rgb(), rgba())`,
    notNumber: (v) => `${q(v)} ist keine Zahl`,
    outside: (v, min, max) => `${deNum(v)} liegt nicht zwischen ${deNum(min)} und ${deNum(max)}`,
    notOneOf: (v, list) => `${q(v)} ist keine dieser Möglichkeiten: ${list.join(', ')}`,
    notSwitch: (v) => `${q(v)} ist weder an noch aus`,
    notList: 'ist keine Liste von Namen',
    notMember: (m) => `"${m}" ist kein Teil, den diese App dort hat`,
    mustStay: (m) => `"${m}" bleibt immer, also ist es wieder da`,
    listMax: (m, max) => `"${m}" passt nicht mehr, höchstens ${max} gehen`,
    notShortText: 'kein kurzer Text',
    notSettable: 'kein Wert, den Packs setzen dürfen',
    optionCannot: (label) => `${label} kann nicht aus einer Option kommen`,
    optionType: (key, type, label, need) => `Option "${key}" ist vom Typ ${type}, ${label} braucht ${need}`,
    optionRange: (key, omin, omax, label, min, max) => `Option "${key}" reicht von ${deNum(omin)} bis ${deNum(omax)}, ${label} nimmt ${deNum(min)} bis ${deNum(max)}`,
    optionChoices: (key, bad, label) => `Option "${key}" bietet ${bad.join(', ')}, was ${label} nicht nimmt`,
    description: 'muss eine Zeile mit höchstens 140 Zeichen sein',
    https: 'muss eine https-Adresse sein',
    spdx: 'ist kein SPDX-Name',
    optionKey: 'braucht einen Schlüssel aus Kleinbuchstaben, Ziffern und Punkten',
    optionTwice: 'ist zweimal angegeben',
    optionKind: (t) => `Typ ${q(t)} ist nicht color, number, choice, list oder switch`,
    optionTitle: 'braucht einen Titel mit höchstens 32 Zeichen',
    optionLine: 'seine Zeile darf höchstens 80 Zeichen haben',
    optionMinMax: 'braucht min unter max',
    optionStep: 'step muss über 0 liegen',
    optionList: 'braucht 2 bis 6 Möglichkeiten mit eigenen Werten und Titeln',
    optionMembers: 'braucht 2 bis 24 Teile (members) mit eigenen Werten und Titeln, und keep nennt einige davon',
    optionDefault: (why) => `sein Standardwert: ${why}`,
    optionNoDefault: 'braucht einen Standardwert, damit das Pack ohne Zutun funktioniert',
    undeclared: (key) => `nutzt die Option "${key}", die das Pack nicht angibt`,
    forBad: '"for" nennt Apps (still-*) und Formen (phone, desktop)',
    whenBad: '"when" braucht eine Option, die das Pack angibt',
    whenNever: (key) => `"when" vergleicht die Option "${key}" mit einem Wert, den sie nie haben kann`,
    notObject: 'ist kein Objekt',
    notPackColor: 'ist keine Farbe, die Packs setzen dürfen',
    tokenRef: 'nur Stills eigene Packs verweisen auf andere Tokens',
    notShadow: 'ist kein Schatten, den Still liest',
    shadowShape: 'muss die Form von Stills Schatten behalten: nur Farbe und Unschärfe ändern',
    blur: 'die Unschärfe reicht von 0 bis 40 px',
    canvasSolid: 'der Hintergrund muss deckend sein',
    oledBlack: 'OLED behält einen echt schwarzen Hintergrund; ein Pack mit anderem Hintergrund bringt ihn für Dunkel mit',
    spring: 'braucht { omega, zeta }',
    curve: 'eine Kurve sind vier Zahlen: x von 0 bis 1, y von -0,5 bis 1,6',
    fontFile: 'nennt weder eine Datei in fonts/ dieses Packs noch "inter"',
    fontBoldAlone: 'steht neben einer "font" aus fonts/, im selben Eintrag',
    fontUnread: 'die Schriftdatei lässt sich hier nicht lesen, also bleibt Inter',
    fontLetters: (file) => `${file ? `${file} fehlen` : 'der Schrift fehlen'} einige lateinische oder deutsche Buchstaben (äöüß), also bleibt Inter`,
    keepsFonts: (app) => `${app} behält die eigenen Schriften`,
    layoutOf: (app) => `die Anordnung von ${app}`,
    layoutOption: (key) => `die Anordnungsoption ${key}`,
    noLayoutOption: (app, key) => `${app} hat keine Anordnungsoption "${key}"`,
    setting: (key) => `die Einstellung ${key}`,
    typeScale: 'die Schriftgröße',
    needsValues: 'braucht "values"',
    unsafe: 'ein Pack kann ändern, wie eine App aussieht und sich anfühlt, nie wie sicher sie ist',
    noSetting: (app, key) => `${app} hat keine Einstellung "${key}", die Packs ändern dürfen`,
    gesture: (t) => `die Geste ${t}`,
    notTrigger: (t) => `"${t}" ist keine Geste oder Taste, die Still kennt`,
    neverTrigger: 'Zurück, Escape und die Gesten und Tasten des Systems tun immer, was sie tun',
    noGesture: (app, t) => `Bei ${app} gibt es für "${t}" nichts zu wählen`,
    contextsBad: '"contexts" nennt oled, dark und light',
    needsFiles: 'braucht "files"',
    imageName: (name) => `"${name}" ist kein Bildname, den Packs setzen dürfen`,
    notShown: (app, name) => `${app} zeigt "${name}" nicht`,
    notInPack: (path) => `${path} ist nicht im Pack`,
    takes: (name, types) => `"${name}" nimmt ${types.join(' oder ')}`,
    notPicture: (path, ext) => `${path} ist kein ${ext.toUpperCase()}-Bild`,
    pixels: (path, px, max) => `${path} hat ${px} px an der langen Seite, höchstens ${max} gehen`,
    noIcon: (name) => `in Stills Symbolen gibt es kein "${name}"`,
    soundMoment: (m) => `"${m}" ist kein Moment, für den Still einen Klang spielt`,
    soundFile: (path) => `${path} ist keine .ogg- oder .opus-Datei im Pack`,
    soundLong: (path, s) => `${path} ist länger als ${deNum(s)} s`,
    soundBad: (path) => `${path} ist kein Klang, den Still spielen kann (Opus oder Vorbis in einer Ogg-Datei)`,
    refused: (why) => `abgelehnt: ${why}`,
    noOption: 'Diese Option gibt es nicht',
    svgEntities: 'legt eigene Entities fest',
    svgBroken: 'ist nicht sauber aufgebaut',
    svgStart: 'beginnt nicht mit <svg>',
    svgColour: (val) => `nutzt ${val}; dieses Bild wird in der Textfarbe gezeichnet (currentColor)`,
    svgGrid: (grid) => `braucht viewBox="0 0 ${grid} ${grid}"`,
    svgOutside: 'verweist auf etwas außerhalb',
    faint: (where, low, floor) => `zu blass ${where} (${deNum(low.toFixed(1))}:1, braucht ${deNum(floor.toFixed(1))}:1)`,
    textFaint: (where) => `Stills Text wäre darauf ${where} zu blass`,
    nearOn: 'zu nah an der Farbe für An; An und Gefahr müssen sich klar unterscheiden',
    nearDanger: 'zu nah an Stills Rot für Gefahr; An und Gefahr müssen sich klar unterscheiden',
    fell: (n, who) => {
      const von = who.still ? 'von Still' : who.name ? `von ${who.name}` : 'vom nächsten Pack';
      if (n.kind === 'nearOn') return `Zu nah an der Farbe für An, nimmt die Farbe ${von}`;
      if (n.kind === 'nearDanger') return `Zu nah am Rot für Gefahr, nimmt die Farbe ${von}`;
      return `Zu blass zum Lesen, nimmt die Farbe ${von}`;
    },
    readable: (n) => `${plural(n, 'Farbe', 'Farben')} von Still oder dem nächsten Pack, damit alles lesbar bleibt`,
  },
});
/** The engine's words in a language, with an app's own lines on top. */
export function packWords(lang = 'en', labels = {}) {
  const base = PACK_TEXT[lang] || {};
  return { ...PACK_TEXT.en, ...StillModules.MODULE_TEXT.en, ...base, ...StillModules.MODULE_TEXT[lang], ...labels, part: { ...PACK_TEXT.en.part, ...base.part, ...labels.part }, context: { ...PACK_TEXT.en.context, ...base.context, ...labels.context } };
}
const EN = packWords('en');
const say = (W, key, args = []) => { const v = W[key] ?? PACK_TEXT.en[key] ?? StillModules.MODULE_TEXT.en[key]; return typeof v === 'function' ? v(...args) : v ?? key; };

/* ----------------------------------------------------------------- zip
   Reads stored and deflated entries. Refuses encrypted entries, links,
   zips inside and anything that would unpack past the limits. */
const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
/** One entry unpacked, or null when it is broken or holds anything but the `size` bytes the zip says.
    Read piece by piece and ended at the first byte too many, so a small file cannot fill the memory. It
    goes in piece by piece too: a big piece may be unpacked whole before the first byte can be counted. */
async function inflateRaw(bytes, size) {
  let at = 0, n = 0;
  const pieces = new ReadableStream({ pull(c) { if (at < bytes.length) c.enqueue(bytes.slice(at, at += 16 * 1024)); else c.close(); } }, { highWaterMark: 0 });
  const reader = pieces.pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const out = new Uint8Array(size);
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return n === size ? out : null;
      if (n + value.length > size) { reader.cancel().catch(() => {}); return null; }
      out.set(value, n);
      n += value.length;
    }
  } catch { return null; }
}
/** A refusal: one plain line. `key` and `args` say it again in the
    person's language (PACK_TEXT); the message is the English line. */
export class PackError extends Error {
  constructor(key, args = []) { super(say(EN, key, args)); this.key = key; this.args = args; }
  /** The line in words from packWords(). */
  say(W) { return this.key ? say(W, this.key, this.args) : this.message; }
}
const refuse = (key, ...args) => { throw new PackError(key, args); };

export async function readZip(input) {
  const b = input instanceof Uint8Array ? input : new Uint8Array(input);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) if (u32(b, i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) refuse('notZip');
  const count = u16(b, eocd + 10), cdOff = u32(b, eocd + 16);
  if (count === 0xffff || cdOff === 0xffffffff) refuse('zip64');
  if (count > LIMITS.files + 64) refuse('tooManyFiles', LIMITS.files);
  const files = new Map();
  let total = 0, p = cdOff;
  for (let n = 0; n < count; n++) {
    if (u32(b, p) !== 0x02014b50) refuse('zipDamaged');
    const flags = u16(b, p + 8), method = u16(b, p + 10);
    const csize = u32(b, p + 20), usize = u32(b, p + 24);
    const nlen = u16(b, p + 28), xlen = u16(b, p + 30), clen = u16(b, p + 32);
    const ext = u32(b, p + 38), local = u32(b, p + 42);
    const name = new TextDecoder().decode(b.subarray(p + 46, p + 46 + nlen));
    p += 46 + nlen + xlen + clen;
    if (name.endsWith('/')) continue;
    if (flags & 1) refuse('encrypted', name);
    if (((ext >>> 16) & 0o170000) === 0o120000) refuse('link', name);
    if (/\.(zip|stillpack|stillplugin|jar|apk)$/i.test(name)) refuse('zipInside', name);
    if (method !== 0 && method !== 8) refuse('packedOdd', name);
    total += usize;
    if (total > LIMITS.total) refuse('unpacksBig', LIMITS.total / MB);
    if (u32(b, local) !== 0x04034b50) refuse('damaged', name);
    const start = local + 30 + u16(b, local + 26) + u16(b, local + 28);
    const raw = b.subarray(start, start + csize);
    const data = method === 0 ? raw.slice() : await inflateRaw(raw, usize);
    if (data?.length !== usize) refuse('damaged', name);
    files.set(name, data);
  }
  return files;
}
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (d) => { let c = 0xffffffff; for (let i = 0; i < d.length; i++) c = CRC[(c ^ d[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
/** A stored (uncompressed) zip of { path: bytes }: Share, and the tests. */
export function writeZip(files) {
  const enc = new TextEncoder(), parts = [], dir = [];
  let off = 0;
  const le = (n, size) => { const a = new Uint8Array(size); for (let i = 0; i < size; i++) a[i] = (n >>> (8 * i)) & 255; return a; };
  for (const [name, body] of Object.entries(files)) {
    const data = typeof body === 'string' ? enc.encode(body) : body;
    const nm = enc.encode(name), crc = crc32(data);
    const head = [le(0x04034b50, 4), le(20, 2), le(0, 2), le(0, 2), le(0, 4), le(crc, 4), le(data.length, 4), le(data.length, 4), le(nm.length, 2), le(0, 2), nm];
    dir.push([le(0x02014b50, 4), le(20, 2), le(20, 2), le(0, 2), le(0, 2), le(0, 4), le(crc, 4), le(data.length, 4), le(data.length, 4), le(nm.length, 2), le(0, 2), le(0, 2), le(0, 2), le(0, 2), le(0, 4), le(off, 4), nm]);
    parts.push(...head, data);
    off += head.reduce((s, a) => s + a.length, 0) + data.length;
  }
  const cd = dir.flat(), cdSize = cd.reduce((s, a) => s + a.length, 0);
  const end = [le(0x06054b50, 4), le(0, 2), le(0, 2), le(dir.length, 2), le(dir.length, 2), le(cdSize, 4), le(off, 4), le(0, 2)];
  const all = [...parts, ...cd, ...end], out = new Uint8Array(all.reduce((s, a) => s + a.length, 0));
  let i = 0; for (const a of all) { out.set(a, i); i += a.length; }
  return out;
}

/* -------------------------------------------------------- fingerprint
   sha256 over every file's path and its own sha256, paths sorted, as for
   home plugins: a zip and an unpacked copy of the same pack match. */
const hex = (buf) => [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, '0')).join('');
const sha256 = async (bytes) => hex(await crypto.subtle.digest('SHA-256', bytes));
export async function fingerprint(files) {
  const lines = [];
  for (const p of [...files.keys()].sort()) lines.push(`${p}\0${await sha256(files.get(p))}\n`);
  return sha256(new TextEncoder().encode(lines.join('')));
}
/* What a yes to a pack's code stands for (PACK-FORMAT.md, Safety): who the pack
   says it is (id, name, author), its `modules` as written (places, hosts, files)
   and every file its frame is given or could name: all of modules/ and the pack's
   fonts/. Another colour, picture, layout, version or description is the same
   code, so nobody is asked again. Kotlin works out the same (PackZip.codePrint,
   fixtures/code-print.json). */
const canonical = (v) => (Array.isArray(v) ? `[${v.map(canonical).join(',')}]`
  : isObj(v) ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`
  : JSON.stringify(v));
export async function codePrint(manifest, files) {
  const { id, name, author, modules } = manifest;
  const lines = [`still-pack code 1\0${canonical({ id, name, author, modules })}\n`];
  for (const p of [...files.keys()].filter((x) => /^(modules|fonts)\//.test(x)).sort()) lines.push(`${p}\0${await sha256(files.get(p))}\n`);
  return sha256(new TextEncoder().encode(lines.join('')));
}
/** "3f2a 9c1b 77e0 41d8", the way plugins show theirs. */
export const shortPrint = (fp) => (fp || '').slice(0, 16).replace(/(.{4})(?!$)/g, '$1 ');

/* ---------------------------------------------------------- the files */
/** The files of a pack as every app takes them: at the top of the zip, names, folders and sizes checked. Refuses (PackError). */
export function normaliseFiles(raw) {
  // One top folder inside is fine, as with .stillplugin.
  let names = [...raw.keys()];
  if (!names.includes('still-pack.json')) {
    const tops = new Set(names.map((n) => n.split('/')[0]));
    if (tops.size === 1 && names.every((n) => n.includes('/'))) {
      const top = `${[...tops][0]}/`;
      raw = new Map([...raw].map(([n, d]) => [n.slice(top.length), d]));
      names = [...raw.keys()];
    }
  }
  if (!names.includes('still-pack.json')) refuse('noManifest');
  if (names.length > LIMITS.files) refuse('fileCount', names.length, LIMITS.files);
  let total = 0, inModules = 0;
  for (const [name, data] of raw) {
    total += data.length;
    if (!PATH.test(name) || name.startsWith('/') || name.split('/').some((s) => s === '' || s === '..' || s === '.')) refuse('fileName', name);
    if (name.startsWith('modules/')) {
      // Phase 2: module code and its own pictures, checked in still-modules.js.
      const why = StillModules.moduleFileProblem(name, data);
      if (why) refuse(...why);
      inModules += data.length;
      if (inModules > StillModules.MODULE_LIMITS.total) refuse('modulesBig', StillModules.MODULE_LIMITS.total / MB);
      continue;
    }
    const ext = name.split('.').pop();
    const kind = own(KINDS, ext) ? KINDS[ext] : null;
    if (!kind) refuse('fileType', name, ext);
    if (FOLDER[kind] && !name.startsWith(FOLDER[kind])) refuse('folder', name, kind, FOLDER[kind]);
    if (kind === 'image' && data.length > LIMITS.image) refuse('imageBig', name, LIMITS.image / MB);
    if (kind === 'font' && data.length > LIMITS.font) refuse('fontBig', name, LIMITS.font / MB);
    if (kind === 'sound' && data.length > LIMITS.sound) refuse('soundBig', name, LIMITS.sound / 1024);
  }
  if (total > LIMITS.total) refuse('packBig', LIMITS.total / MB);
  return raw;
}
/** Before a file is read or unpacked: one that is over the limit as it is. */
const fitsLimit = (size) => { if (size > LIMITS.total) refuse('packBig', LIMITS.total / MB); };
/** A pack's files and manifest as the engine reads them, from zip bytes or a
    Map of files: { files, manifest }. Refuses (PackError) as add() does. */
export async function readPack(input) {
  if (!(input instanceof Map)) fitsLimit(input?.byteLength);
  const files = normaliseFiles(input instanceof Map ? input : await readZip(input));
  try { return { files, manifest: JSON.parse(new TextDecoder().decode(files.get('still-pack.json'))) }; } catch { return refuse('badJson'); }
}

/* ---------------------------------------------------------------- SVG
   Cleaned on install: shapes, paths, groups and gradients only, rebuilt
   from scratch, so nothing the file carried can survive except those. */
const SVG_TAGS = new Set(['svg', 'g', 'path', 'circle', 'ellipse', 'rect', 'line', 'polyline', 'polygon', 'defs', 'lineargradient', 'radialgradient', 'stop']);
const SVG_ATTRS = new Set(['viewbox', 'width', 'height', 'd', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'fx', 'fy', 'points', 'transform', 'fill', 'fill-rule', 'fill-opacity', 'clip-rule', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit', 'stroke-dasharray', 'stroke-dashoffset', 'stroke-opacity', 'opacity', 'id', 'offset', 'stop-color', 'stop-opacity', 'gradientunits', 'gradienttransform', 'spreadmethod', 'vector-effect']);
const CASE = { viewbox: 'viewBox', lineargradient: 'linearGradient', radialgradient: 'radialGradient', gradientunits: 'gradientUnits', gradienttransform: 'gradientTransform', spreadmethod: 'spreadMethod' };
/** { svg } (clean markup) or { why }. `mono`: drawn in currentColor only. */
export function cleanSvg(source, { mono = false, grid = null } = {}, W = EN) {
  const s = typeof source === 'string' ? source : new TextDecoder().decode(source);
  if (/<!ENTITY|<!DOCTYPE[^>]*\[/i.test(s)) return { why: W.svgEntities };
  const body = s.replace(/<\?xml[^>]*\?>/i, '').replace(/<!--[\s\S]*?-->/g, '').replace(/<!DOCTYPE[^>]*>/i, '');
  const out = [], stack = [], ids = new Set(), refs = [];
  let root = false, why = null;
  const tagRe = /<\s*(\/)?\s*([a-zA-Z][\w:.-]*)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/)?\s*>|([^<]+)|(<)/g;
  let m;
  while ((m = tagRe.exec(body)) && !why) {
    if (m[6]) { why = W.svgBroken; break; }
    if (m[5] != null) { if (m[5].trim() && stack.length) { /* text inside shapes is dropped */ } continue; }
    const close = !!m[1], tag = m[2].toLowerCase(), self = !!m[4];
    if (close) {
      const top = stack.pop();
      if (!top || top.tag !== tag) { why = W.svgBroken; break; }
      if (top.keep) out.push(`</${CASE[tag] || tag}>`);
      continue;
    }
    const keep = SVG_TAGS.has(tag) && stack.every((x) => x.keep);
    if (!root) { if (tag !== 'svg') { why = W.svgStart; break; } root = true; }
    if (keep) {
      const attrs = [];
      const attrRe = /([^\s=>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
      let a;
      while ((a = attrRe.exec(m[3] || ''))) {
        const name = a[1].toLowerCase(), val = (a[2] ?? a[3] ?? a[4] ?? '').trim();
        if (!SVG_ATTRS.has(name)) continue;
        if (/[<>]|javascript:|data:|expression|@import/i.test(val)) continue;
        if (/url\(/i.test(val)) {
          const r = /^url\(\s*#([\w-]+)\s*\)$/.exec(val);
          if (!r || !['fill', 'stroke'].includes(name)) continue;
          refs.push(r[1]);
        }
        if (name === 'id') ids.add(val);
        if (mono && ['fill', 'stroke', 'stop-color'].includes(name) && !['none', 'currentcolor'].includes(val.toLowerCase())) { why = W.svgColour(val); break; }
        attrs.push(`${CASE[name] || name}="${val.replace(/&(?!(amp|lt|gt|quot|#\d+);)/g, '&amp;').replace(/"/g, '&quot;')}"`);
      }
      if (tag === 'svg' && !stack.length) {
        const vb = /viewBox="([^"]*)"/.exec(attrs.join(' '));
        if (grid && (!vb || vb[1].trim().split(/[\s,]+/).map(Number).join(' ') !== `0 0 ${grid} ${grid}`)) { why = W.svgGrid(grid); break; }
        attrs.unshift('xmlns="http://www.w3.org/2000/svg"');
      }
      out.push(`<${CASE[tag] || tag}${attrs.length ? ` ${attrs.join(' ')}` : ''}${self ? '/>' : '>'}`);
      if (!self) stack.push({ tag, keep: true });
    } else if (!self) stack.push({ tag, keep: false });
  }
  if (!why && stack.length) why = W.svgBroken;
  if (!why && refs.some((r) => !ids.has(r))) why = W.svgOutside;
  return why ? { why } : { svg: out.join('') };
}

/* ------------------------------------------------------ pictures, fonts */
/** Width and height from a PNG or WebP header, without decoding. */
export function pictureSize(b) {
  if (u32(b, 0) === 0x474e5089) return { w: (b[16] << 24 | b[17] << 16 | b[18] << 8 | b[19]) >>> 0, h: (b[20] << 24 | b[21] << 16 | b[22] << 8 | b[23]) >>> 0, type: 'png' };
  if (u32(b, 0) === 0x46464952 && u32(b, 8) === 0x50424557) {
    const chunk = String.fromCharCode(b[12], b[13], b[14], b[15]);
    if (chunk === 'VP8 ') return { w: u16(b, 26) & 0x3fff, h: u16(b, 28) & 0x3fff, type: 'webp' };
    if (chunk === 'VP8L') { const v = u32(b, 21); return { w: (v & 0x3fff) + 1, h: ((v >>> 14) & 0x3fff) + 1, type: 'webp' }; }
    if (chunk === 'VP8X') return { w: 1 + (b[24] | b[25] << 8 | b[26] << 16), h: 1 + (b[27] | b[28] << 8 | b[29] << 16), type: 'webp' };
  }
  return null;
}
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyzäöüßÄÖÜ';
/** For .ttf and .otf: does the cmap hold every Latin and German letter?
    null when the file cannot be read here (woff2 is checked in the page). */
export function fontCovers(b) {
  const be16 = (o) => (b[o] << 8) | b[o + 1], be32 = (o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
  const tag = be32(0);
  if (tag !== 0x00010000 && tag !== 0x4f54544f && tag !== 0x74727565) return null;
  const n = be16(4);
  let cmap = -1;
  for (let i = 0; i < n; i++) if (be32(12 + i * 16) === 0x636d6170) cmap = be32(12 + i * 16 + 8);
  if (cmap < 0) return false;
  const has = new Set();
  const subtables = be16(cmap + 2);
  for (let i = 0; i < subtables; i++) {
    const off = cmap + be32(cmap + 4 + i * 8 + 4), fmt = be16(off);
    if (fmt === 4) {
      const segs = be16(off + 6) / 2, ends = off + 14, starts = ends + segs * 2 + 2;
      for (let s = 0; s < segs; s++) for (let c = be16(starts + s * 2); c <= be16(ends + s * 2) && c < 0x10000; c++) if (LETTERS.includes(String.fromCharCode(c))) has.add(c);
    } else if (fmt === 12) {
      const groups = be32(off + 12);
      for (let g = 0; g < groups; g++) { const a = be32(off + 16 + g * 12), z = be32(off + 20 + g * 12); for (const ch of LETTERS) { const c = ch.charCodeAt(0); if (c >= a && c <= z) has.add(c); } }
    }
  }
  return [...LETTERS].every((ch) => has.has(ch.charCodeAt(0)));
}

/* ------------------------------------------------------------ contracts
   What an app lets packs change besides the Look (its contracts/*.json):
   { version, layouts: [{ name, forms, options: [spec], like }],
     settings: [{ key, type, choices?, min?, max?, default, packable }],
     actions: [{ name, title }], gestures: [{ trigger, forms, actions: [name], default }],
     images: ['logo', 'cover', 'background/home', 'icons/*'] }
   An option or a setting may be a list: { type: 'list', members: [{ value,
   title, since }], required: [value], max, default: [value], since }. since:
   the day a member (or the whole list) came to the app, so a list from before
   does not hide it. title and line are
   { en, de } (kit/build-ui.mjs turns strings keys into them); an option of a
   layout with a title is a row the person can change (arrangement()). like, on
   the layout base: the apps people know it from, { en, de }, such as "music
   apps" (German as after "von anderen"), for Base's line on the Packs page. */
const IMAGE_FORMATS = {
  logo: { types: ['svg'], mono: true },
  cover: { types: ['png', 'webp', 'svg'] },
};
// background/<place>: any page the app names in its contract.
const BACKGROUND = /^background\/[a-z0-9]+(?:-[a-z0-9]+)*$/;
const imageFormat = (name) => (name.startsWith('icons/') ? { types: ['svg'], mono: true, grid: 24 }
  : BACKGROUND.test(name) ? { types: ['png', 'webp'] } : own(IMAGE_FORMATS, name) ? IMAGE_FORMATS[name] : undefined);
const BOTH = ['desktop', 'phone'];
const HOME_PAGE = ['home.sections', 'home.order', 'home.shown', 'home.columns', 'home.rows', 'home.style', 'home.size'];
/** Whether a setting, a layout option or an action is about safety: one word of its name is enough (update-check, autoUpdate, module.approve).
    "home" is the person's own server, except where it can only be the Home page: the action `home` (go there) and these layout options of that page (HOME_PAGE).
    @param {'option'|'action'} [kind] a layout option or an action; left out for a setting */
export const isNever = (key, kind) => ((kind === 'action' && key === 'home') || (kind === 'option' && HOME_PAGE.includes(key)) ? '' : String(key)).replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z])([A-Z][a-z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/).some((w) => NEVER_PACKABLE.includes(w));
export function normaliseContract(contract = {}) {
  const specOf = (o) => {
    if (o.type === 'choice') return { type: 'choice', choices: (o.choices || []).map((c) => (isObj(c) ? c.value : c)), default: o.default };
    if (o.type === 'number') return { type: 'number', min: o.min, max: o.max, default: o.default };
    if (o.type === 'list') {
      const members = (o.members || []).map((c) => (isObj(c) ? c.value : c));
      const since = Object.fromEntries((o.members || []).map((c) => [isObj(c) ? c.value : c, (isObj(c) && c.since) || o.since]).filter(([, d]) => StillArrange.isDay(d)));
      const spec = { type: 'list', members, required: (o.required || []).filter((m) => members.includes(m)), max: o.max, ...(Object.keys(since).length ? { since } : {}) };
      return { ...spec, default: StillArrange.arrange({ ...spec, default: o.default || members }, o.default || members).list };
    }
    if (o.type === 'switch' || o.type === 'color' || o.type === 'text') return { type: o.type, default: o.default };
    return { type: 'none' };
  };
  // What a row says: the app's words, or the shared names of the usual positions.
  const wordsOf = (o) => ({
    title: o.title ?? null, line: o.line ?? null,
    names: Object.fromEntries((o.choices || o.members || []).map((c) => { const v = isObj(c) ? c.value : c; return [v, (isObj(c) && c.title) || StillArrange.PLACES[v] || String(v)]; })),
  });
  const layouts = (contract.layouts || [{ name: 'still', forms: ['desktop', 'phone'] }]).map((l) => ({
    name: l.name, forms: l.forms || ['desktop', 'phone'], like: l.like ?? null,
    options: Object.fromEntries((l.options || []).map((o) => [o.key, { ...specOf(o), ...wordsOf(o), key: o.key }])),
  }));
  const settings = Object.fromEntries((contract.settings || []).map((s) => [s.key, { ...specOf(s), key: s.key, title: s.title ?? null, packable: s.packable !== false && !isNever(s.key) }]));
  // Gestures and keys: what the app lets a trigger do. An action about safety
  // is never one a pack can put on a gesture, and "none" always is.
  const actions = new Map((contract.actions || []).filter((a) => isObj(a) && typeof a.name === 'string').map((a) => [a.name, { title: a.title ?? a.name, line: a.line ?? null, packable: a.packable !== false && !isNever(a.name, 'action') }]));
  const gestures = (contract.gestures || []).filter((g) => isObj(g) && ['gesture', 'key'].includes(StillArrange.triggerKind(g.trigger))).map((g) => {
    const names = [...new Set([...(g.actions || [...actions.keys()]), 'none'])].filter((a) => a === 'none' || actions.has(a));
    return { trigger: g.trigger, forms: g.forms || BOTH, choices: names, packable: names.filter((a) => a === 'none' || actions.get(a).packable), default: names.includes(g.default) ? g.default : 'none', title: g.title ?? null };
  });
  let slots;
  try { slots = StillModules.normaliseSlots(contract.slots || [], contract.app || null); } catch (e) { console.warn(`packs: contracts/slots.json: ${e.message}`); slots = new Map(); }
  return { version: contract.version ?? 1, layouts, settings, images: contract.images || ['logo', 'cover', 'icons/*'], iconNames: contract.iconNames || null, fonts: contract.fonts !== false, slots, actions, gestures };
}

/* ------------------------------------------------- your own, on other devices
   What of a person's own choices ({ settings, layout, arrange, gestures })
   goes to their other devices: only what the app's contract offers, and only
   values it takes. Never what the contract marks local: true (volume, window
   size), and never what is about safety (isNever): each device keeps
   those. Sync (ui/still-sync.js, diffOwn and applyOwn) asks this before a
   value goes out and again before one comes in. Kotlin: packs/Own.kt. */

/** An app's contract with only that in it: no words, nothing that stays on the device. */
export function declaredContract(contract = {}) {
  const c = isObj(contract) ? contract : {};
  const list = (v) => (Array.isArray(v) ? v : []).filter((x) => isObj(x) && x.local !== true);
  const value = (v) => (isObj(v) ? v.value : v);
  const bare = (o) => ({
    key: String(o.key), type: o.type,
    ...(isNum(o.min) ? { min: o.min } : {}), ...(isNum(o.max) ? { max: o.max } : {}),
    ...(Array.isArray(o.choices) ? { choices: o.choices.map(value) } : {}),
    ...(Array.isArray(o.members) ? { members: o.members.map(value) } : {}),
    ...(Array.isArray(o.required) ? { required: o.required } : {}),
    ...(o.type === 'list' && Array.isArray(o.default) ? { default: o.default } : {}),
  });
  // A key the contract names twice (an option of two layouts) is local when one of them is.
  const here = (v) => new Set((Array.isArray(v) ? v : []).filter((x) => isObj(x) && x.local === true).map((x) => String(x.key)));
  const mine = here(c.settings);
  const placed = here((Array.isArray(c.layouts) ? c.layouts : []).flatMap((l) => (isObj(l) && Array.isArray(l.options) ? l.options : [])));
  const forms = (o) => (Array.isArray(o.forms) ? { forms: o.forms } : {});
  return {
    ...(Array.isArray(c.layouts) ? { layouts: list(c.layouts).map((l) => ({ name: l.name, ...forms(l), ...(Array.isArray(l.options) ? { options: list(l.options).filter((o) => !isNever(o.key, 'option') && !placed.has(String(o.key))).map(bare) } : {}) })) } : {}),
    settings: list(c.settings).filter((s) => !isNever(s.key) && !mine.has(String(s.key))).map(bare),
    actions: list(c.actions).filter((a) => typeof a.name === 'string' && !isNever(a.name, 'action')).map((a) => ({ name: a.name })),
    gestures: list(c.gestures).map((g) => ({ trigger: g.trigger, ...forms(g), ...(Array.isArray(g.actions) ? { actions: g.actions } : {}) })),
  };
}

/**
 * What takes part, from a contract: { paths, check(path, value) }. A path is
 * setting/<key>, layout/<form>, arrange/<form>/<option> or gesture/<trigger>.
 * check gives { ok: the value as this app takes it } or { why }. null when
 * the contract cannot be read.
 */
export function ownOf(contract) {
  let C;
  try { C = normaliseContract(declaredContract(contract)); } catch { return null; }
  const at = new Map(); // path -> the specs it may fit
  const add = (path, spec) => { if (!at.has(path)) at.set(path, []); at.get(path).push(spec); };
  for (const [k, spec] of Object.entries(C.settings)) if (spec.type !== 'none') add(`setting/${k}`, spec);
  for (const form of BOTH) {
    const offered = C.layouts.filter((l) => Array.isArray(l.forms) && l.forms.includes(form));
    if (offered.length) add(`layout/${form}`, { layouts: offered });
    for (const l of offered) for (const [k, spec] of Object.entries(l.options)) if (spec.type !== 'none') add(`arrange/${form}/${k}`, spec);
  }
  for (const g of C.gestures) add(`gesture/${g.trigger}`, { type: 'choice', choices: g.choices });
  // A list goes as the person's app keeps it: what a newer app knows and this one does not is no reason to drop it.
  const as = (spec, v) => { const r = fits(spec, v); return r.why || spec.type !== 'list' ? r : { ok: v }; };
  const one = (spec, v) => {
    if (!spec.layouts) return as(spec, v);
    const l = isObj(v) ? spec.layouts.find((x) => x.name === v.layout) : null;
    if (!l) return { why: EN.notSettable };
    const options = {};
    for (const [k, raw] of Object.entries(isObj(v.options) ? v.options : {})) {
      const r = own(l.options, k) ? as(l.options[k], raw) : { why: EN.notSettable };
      if (!r.why) options[k] = r.ok;
    }
    return { ok: { layout: l.name, ...(isObj(v.options) ? { options } : {}) } };
  };
  return {
    paths: [...at.keys()].sort(),
    check(path, v) {
      let last = { why: EN.notSettable };
      for (const spec of at.get(path) || []) { last = one(spec, v); if (!last.why) return { ok: last.ok }; }
      return { why: last.why };
    },
  };
}

/* ------------------------------------------------------------ left out
   What a value left out is called and why, for whoever uses the pack: no
   path, no key where the app or the pack has a name for it. The path and the
   exact reason stay with it (`where`, `reason`) for whoever makes the pack.
   Kotlin does the same (LeftOutWords.kt); ui/packs/fixtures/why.json holds both to it. */
const COLOR_GROUP = /^still-(canvas|text|muted|accent|line|danger|switch|changed|pill|slot|soul|title)/;
const spaced = (key) => String(key).replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[._/-]+/g, ' ').trim().toLowerCase().slice(0, 40);
export function leftOutWords(where, kind, { C, W, lang = 'en', titles = new Map() } = {}) {
  const T = W.thing, named = (title) => (title ? text(title, lang) : null);
  const quoted = (word, key) => `${word} ${T.quote(spaced(key))}`;
  const [, part = '', sub = '', key = ''] = /^(\w+)(?:\[\d+\])?(?:\.(\w+)(?:\.(.+))?)?/.exec(where) || [];
  const option = /^option "(.+)"$/.exec(where)?.[1];
  let thing = null;
  if (option != null) thing = titles.get(option) || quoted(T.option, option);
  else if (own(T.about, where)) thing = T.about[where];
  else if (part === 'options') thing = T.option;
  else if (part === 'modules') { const slot = /\(([\w.-]+)\)/.exec(where)?.[1]; thing = named(slot && C.slots.get(slot)?.title) || T.module; }
  else if (part === 'look' && sub === 'colors') {
    const [cx, name = ''] = key.split('.');
    const group = name.endsWith('-shadow') ? 'shadow' : COLOR_GROUP.exec(name)?.[1] || '';
    thing = `${T.color[group]}${own(T.context, cx) ? ` (${T.context[cx]})` : ''}`;
  } else if (part === 'look' && sub) thing = sub === 'motion' ? T.look.motion : T.look[key];
  else if (part === 'layouts') thing = sub === 'options' ? named(C.layouts.map((l) => l.options[key]?.title).find(Boolean)) || quoted(T.layout, key) : T.layout;
  else if (part === 'settings' && key) thing = named(C.settings[key]?.title) || quoted(T.setting, key);
  else if (part === 'gestures' && key) {
    thing = named(C.gestures.find((g) => g.trigger === key)?.title)
      || (['gesture', 'key'].includes(StillArrange.triggerKind(key)) ? StillArrange.triggerTitle(key, lang) : quoted(T.gesture, key));
  } else if (part === 'images' && sub === 'files') {
    const [head, ...rest] = key.split('/'), kindOf = { background: 'background', icons: 'icon' }[head];
    thing = kindOf && rest.length ? quoted(T.image[kindOf], rest.join(' ')) : key === 'logo' || key === 'cover' ? T.image[key] : quoted(T.image[''], key);
  } else if (part === 'sounds' && sub === 'files') thing = key && own(T.sound, key) ? T.sound[key] : quoted(T.sound[''], key);
  return { thing: thing || W.part[part] || W.part.look, why: W.plain[kind] || W.plain.value };
}

/* --------------------------------------------------------------- names
   nameProblem(text, 'name' | 'author') -> null, 'empty', 'hidden', 'marks' or 'claim'

   Both stand in the review sheet beside what Still itself says there, so
   neither may sound like Still: no claim to be Still, official, verified or
   checked (English and German), also not in letters that only look alike, and
   nothing invisible or turning the reading direction. An author is a plain
   name besides: no sentence, no symbol. A word that only holds "still"
   (Stillman, Bestill) and "still" as a plain word or a family name (Be Still,
   Clyfford Still) are fine. Nor may a name be made of the app's own words
   alone (Browser security, Password). Kotlin: packs/Names.kt; both are held to
   ui/packs/fixtures/names.json. */
// Letters that look like others, after NFKD: the plain one, then its lookalikes. "|" is an i or an l.
const LOOKALIKES = ['aаαɑᴀꓮᎪΑА', 'bЬьƅʙꓐᏴΒВвɓ', 'cсϲᴄꓚᏟСϹⲥ', 'dԁᴅꓓᎠɗđԀ', 'eеεєҽᴇꓰᎬΕЕɛ', 'fƒꜰꓝϝϜ', 'gɡԍɢցꓖᏀǥɠԌ', 'hһнʜꓧᎻհħΗНҺ',
  'iіιıɩɪꓲᎥɨΙІ', 'kкκᴋꓗᏦΚКƙ', 'lʟꓡᏞłƚɫɭɬⳑ', 'mмᴍꓟᎷΜМ', 'nпηɴꓠΝոƞɲ', 'oоοօᴏꓳΟОøⲟ', 'pрρᴘꓑᏢΡРƥ', 'rгʀᴦꓣᎡɾɍ', 'sѕꜱꓢᏚЅʂȿ', 'tтτᴛꓔᎢΤТŧƭʈ', 'uυսᴜꓴʉ', 'vνѵᴠꓦᏙѴ', 'wԝᴡꓪᎳԜω', 'xхχꓫΧХ', 'yуүʏꓬΥУҮγ', 'zᴢꓜᏃΖƶ',
  '|ӏӀǀ∣│ǃ1', '0', '3', '4', '5$', '7', '8'];
const PLAIN = new Map(LOOKALIKES.flatMap((s) => { const [to, ...from] = s; const a = { 0: 'o', 3: 'e', 4: 'a', 5: 's', 7: 't', 8: 'b' }[to] || to; return [to, ...from].map((c) => [c, a]); }));
// Letters in a circle, a square or as half a flag.
const RINGED = [0x1f150, 0x1f170, 0x1f1e6];
const plainLetter = (c) => {
  const at = c.codePointAt(0), ring = RINGED.find((r) => at >= r && at < r + 26);
  return ring ? String.fromCharCode(97 + at - ring) : PLAIN.get(c) ?? c;
};
const IL = (words) => words.replace(/[il]/g, (c) => `[${c}|]`);
const TRUST_STEM = IL('official|offiziel|verif|checked|gecheckt|pruft|prueft|approved|certified|zertifizi|trusted|vertrauensw|bestatigt|bestaetigt');
const TRUST = new RegExp(TRUST_STEM), NO_TRUST = new RegExp(IL(`^(un|in|non)(ge|uber|ueber)?(${TRUST_STEM.replace(/\[(.)\|\]/g, '$1')})`));
const STILL_WORD = new RegExp(`^${IL('still')}[|]*$`);
const STILL_PARTS = IL('teams?|apps?|project|projekt|music|player|browser|storage|health|maps|manager|packs?|gallery|store|market|marketplace|support|developers?|foundation|ecosystem|software');
const STILL_GLUED = new RegExp(`^(the|team|project|projekt)?${IL('still')}(${STILL_PARTS})?$`);
const STILL_AFTER = new RegExp(`^(${STILL_PARTS})$`);
// Before "still" these make it a sender or a place of Still's: by Still, Team Still, the real Still, sign in to Still, unlock Still.
const STILL_BEFORE = new RegExp(`^(${IL('the|der|die|das|by|von|vom|from|for|fur|fuer|with|mit|of|at|bei|and|und|aus|durch|via|to|into|onto|in|inside|within|on|zu|zum|zur|im|ins|auf|your|our|my|dein|euer|unser|mein|accounts?|konto|passwords?|passwort|passworter|passwoerter|login|logon|signin|anmeldung|security|sicherheit|session|sitzung|settings?|einstellungen|unlock|update|upgrade|restart|reset|team|project|projekt|apps?|packs?|real|true|original|genuine|echte?[rs]?')})$`);
// After a word like "on" or "my" it is an ordinary word all the same before these: My Still Life, On Still Waters.
const STILL_SMALL = new RegExp(`^(${IL('by|von|vom|from|for|fur|fuer|with|mit|of|at|bei|and|und|aus|durch|via|to|into|onto|in|inside|within|on|zu|zum|zur|im|ins|auf|your|our|my|dein|euer|unser|mein')})$`), STILL_THINGS = new RegExp(`^(${IL('life|lifes|lives|waters?|nights?|air|moments?|minds?|mornings?|evenings?|days?|lakes?|seas?|hearts?|hours?|frames?|images?|winds?|winters?')})$`);
// A name made of nothing but the app's own words reads like the app: Browser security, Session expired. One word more is a name.
const APP_SAYS = new RegExp(`^(${IL('security|sicherheit|passwords?|passwort|passworter|passwoerter|accounts?|konto|login|logon|signin|anmeldung|anmelden|expired|abgelaufen|permissions?|berechtigung|berechtigungen|updates?|aktualisierung|aktualisierungen')})$`), APP_WORDS = new RegExp(`^(${IL('sign|log|signed|logged|in|on|out|into|to|for|the|an?|your|my|is|are|has|have|new|again|now|please|required|needed|needs|ended|locked|unlock|enter|confirm|check|center|centre|browser|system|app|window|settings?|tabs?|bar|address|device|computer|notice|notification|message|error|warning|alert|session|saved|important|urgent|available|der|die|das|dein|deine|ist|erneut|jetzt|bitte|notig|noetig|erforderlich|gesperrt|fenster|einstellungen|gerat|geraet|meldung|hinweis|warnung|fehler|neue?|sitzung|wichtig|verfugbar|verfuegbar')})$`);
const likeTheApp = (words) => words.every(({ word }) => APP_SAYS.test(word) || APP_WORDS.test(word))
  && words.some(({ word }, i) => APP_SAYS.test(word) || (/^(s[i|]gn|[l|]og)$/.test(word) && /^([i|]n|on|[i|]nto)$/.test(words[i + 1]?.word)));
const STILL_PHRASE = /^(be|stand|sit|stay|keep|hold|sei|bleib|steh)$/;

/** The words of a text in plain small letters: [{ word, gap }], gap being what stands before it. */
function plainWords(text, { camel, joined }) {
  const look = (s) => [...s].map((c) => (/[0-9$]/.test(c) ? c : plainLetter(c))).join('');
  const letters = look(look(text).normalize('NFKD').replace(/\p{M}/gu, ''))
    .replace(/[\p{L}\p{N}$|]+/gu, (w) => {
      if (!/\p{L}/u.test(w)) return w.replace(/\|/g, '/');
      // A capital I between small letters, or nearly alone, may be an l.
      const i = /[a-z]/.test(w) || w.length < 3 ? w.replace(/I/g, '|') : w;
      const plain = [...i].map(plainLetter).join('');
      return camel ? plain.replace(/([a-z|])(?=[A-Z])/g, '$1 ') : plain;
    }).toLowerCase();
  const out = [];
  let end = 0;
  for (const m of letters.matchAll(/[\p{L}\p{N}|]+/gu)) { out.push({ word: m[0], gap: letters.slice(end, m.index) }); end = m.index + m[0].length; }
  if (!joined) return out;
  // S t i l l: three or more bits of one or two letters in a row are read as one word.
  const runs = [];
  for (let i = 0; i < out.length; i++) {
    let j = i;
    while (j < out.length && [...out[j].word].length <= 2) j++;
    if (j - i >= 3) { runs.push({ word: out.slice(i, j).map((x) => x.word).join(''), gap: out[i].gap }); i = j - 1; } else runs.push(out[i]);
  }
  return runs;
}
function claims(words) {
  return likeTheApp(words) || words.some(({ word, gap }, i) => {
    if (TRUST.test(word) && !NO_TRUST.test(word)) return true;
    if (!STILL_WORD.test(word)) return STILL_GLUED.test(word);
    const before = words[i - 1]?.word;
    if (before && /^ $/.test(gap) && STILL_SMALL.test(before) && words[i + 1]?.gap === ' ' && STILL_THINGS.test(words[i + 1].word)) return false;
    if (before == null || !(/^[ _-]$/.test(gap) || (gap === '. ' && before.length < 4)) || STILL_BEFORE.test(before)) return true;
    return !STILL_PHRASE.test(before) && !!words[i + 1] && STILL_AFTER.test(words[i + 1].word);
  });
}
// Nobody sees these, or they turn what stands beside them: controls, formats, private and lone
// halves, other line ends and spaces, fillers, rings around a letter and heaps of marks.
const HIDDEN = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Zl}\p{Zp}\p{Me}\u034f\u115f\u1160\u17b4\u17b5\u180b-\u180f\u2800\u3164\ufe00-\ufe0f\uffa0\u{e0100}-\u{e01ef}]|(?![ \u00a0\u3000])\p{Zs}|\p{M}{4}/u;
// Persian, Hindi and their neighbours need the joiners inside a word; an emoji needs them between its parts.
const JOINS = '\\p{Script=Arabic}\\p{Script=Syriac}\\p{Script=Mongolian}\\p{Script=Devanagari}\\p{Script=Bengali}\\p{Script=Gurmukhi}\\p{Script=Gujarati}\\p{Script=Oriya}\\p{Script=Tamil}\\p{Script=Telugu}\\p{Script=Kannada}\\p{Script=Malayalam}\\p{Script=Sinhala}\\p{Script=Khmer}\\p{Script=Myanmar}';
const JOINER = new RegExp(`(?<=[${JOINS}])[\\u200c\\u200d](?=[${JOINS}])`, 'gu');
const EMOJI_JOINER = /(?<=[\p{So}\p{Sk}\ufe0f])[\u200d\ufe0f]/gu;
// One word in two alphabets that look alike is a disguise, never a name.
const TWO_ALPHABETS = /(?=[\p{L}\p{M}]*\p{Script=Latin})(?=[\p{L}\p{M}]*[\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Cherokee}\p{Script=Armenian}\p{Script=Coptic}\p{Script=Lisu}])[\p{L}\p{M}]+/u;
const CHECK_MARK = /[\u221a\u2611\u2705\u2713\u2714\u{1f5f8}\u{1f5f9}\u{1f6e1}]/u;
const NOT_A_NAME = /[^\p{L}\p{M}\p{N} \u00a0\u3000'\u2019\u02bc.&+_/@#()\u00b7\u30fb\u2010-]/u;
// A full stop after a longer word ends a sentence (Dr. and Inc. do not); a hyphen between spaces is a dash.
const SENTENCE = /(?:^|[^\p{L}\p{M}\p{N}]|[\p{L}\p{M}\p{N}]{4})\.(?= |$)|[ \u00a0\u3000][-\u2010](?=[ \u00a0\u3000])|[ \u00a0\u3000]{2}|(?<!\p{L})[\u00b7\u30fb]|[\u00b7\u30fb](?!\p{L})/u;
const NAME_REFUSALS = { hidden: 'hiddenLetters', claim: 'claims' };
export function nameProblem(v, what) {
  if (typeof v !== 'string' || !v.trim() || v.length > 40) return 'empty';
  const t = v.trim(), joined = t.replace(JOINER, '');
  if (HIDDEN.test(what === 'name' ? joined.replace(EMOJI_JOINER, '') : joined) || TWO_ALPHABETS.test(t)) return 'hidden';
  if (what === 'author' && (NOT_A_NAME.test(joined) || SENTENCE.test(t) || !/[\p{L}\p{N}]/u.test(t))) return 'marks';
  if (CHECK_MARK.test(t)) return 'claim';
  return [[false, false], [true, false], [false, true]].some(([camel, joined]) => claims(plainWords(t, { camel, joined }))) ? 'claim' : null;
}

/* ------------------------------------------------------------ validate
   validatePack(manifest, files, ctx) -> { pack, dropped, summary } or throws
   PackError with one plain line. ctx: { app, appName, contract, builtin,
   installed (it is here already: a name Still no longer takes is left out),
   lang, labels } (lang and labels: the words, see packWords).
   `dropped` lists every value left out: { where, reason, thing, why }, the
   last two in plain words (leftOutWords).
   `elsewhere` lists what an entry for every app (no for.apps) names and this
   app lacks: { where, reason }. Another app may well have it, and no app
   knows the others' names, so nobody using the pack is told. Whoever makes
   it is (kit/pack.mjs check, which has every app's list). */
export function validatePack(manifest, files = new Map(), ctx = {}) {
  const C = normaliseContract(ctx.contract);
  const W = ctx.words || packWords(ctx.lang, ctx.labels);
  const appName = ctx.appName || W.thisApp;
  const builtin = !!ctx.builtin;
  const dropped = [], elsewhere = [], notes = [];
  let open = false; // the entry at hand is for every app: a name this one lacks may be another's
  if (!isObj(manifest)) refuse('notJsonObject');
  const m = manifest;
  const titles = new Map((Array.isArray(m.options) ? m.options : []).filter((o) => isObj(o) && textOk(o.title, 32)).map((o) => [o.key, o.title]));
  const say = { C, W, lang: ctx.lang || 'en', titles };
  const drop = (where, reason, kind = 'value') => { dropped.push({ where, reason, ...leftOutWords(where, kind, say) }); };
  const lack = (where, reason, kind = 'none') => { if (open && !BOTH.includes(kind)) elsewhere.push({ where, reason }); else drop(where, reason, kind); };
  if (!Number.isInteger(m.format) || m.format < 1) refuse('format');
  if (m.format > PACK_FORMAT) refuse('newerApp', appName);
  if (typeof m.id !== 'string' || !ID.test(m.id) || m.id.length < 3 || m.id.length > 64) refuse('id');
  if (m.id.startsWith('app.still.') && !builtin) refuse('reservedId');
  // What a pack calls itself and its maker. A pack that is here already never goes for it: it stays, without the name.
  const said = Object.fromEntries(['name', 'author'].map((k) => [k, builtin ? null : nameProblem(m[k], k)]));
  if (said.name && !(ctx.installed && said.name !== 'empty')) refuse(NAME_REFUSALS[said.name] || 'name', 'name');
  if (typeof m.version !== 'string' || !SEMVER.test(m.version)) refuse('version');
  if (m.description != null && !textOk(m.description, 140)) drop('description', W.description);
  if (said.author && !(ctx.installed && typeof m.author === 'string')) refuse(NAME_REFUSALS[said.author] || 'author', 'author');
  for (const f of ['homepage', 'updates']) if (m[f] != null && !(typeof m[f] === 'string' && /^https:\/\/[^\s]+$/.test(m[f]))) drop(f, W.https);
  if (m.license != null && !(typeof m.license === 'string' && /^[A-Za-z0-9.+\-() ]{1,64}$/.test(m.license))) drop('license', W.spdx);

  // Contract versions the pack was made for.
  const needs = isObj(m.needs) ? m.needs : {};
  const app = ctx.app;
  for (const [k, v] of Object.entries(needs)) {
    if (!Number.isInteger(v)) continue;
    const have = k === 'look' ? LOOK_CONTRACT : k === app ? C.version : null;
    if (have == null) continue;
    if (v > have) notes.push(W.someNewer(appName));
    else if (v < have) notes.push(W.older(appName));
  }
  // Older in one place and newer in another: what is missing here is what counts.
  if (notes.includes(W.someNewer(appName))) notes.splice(0, notes.length, W.someNewer(appName));

  // Options first: parts refer to them.
  const options = [];
  const optionByKey = new Map();
  for (const [i, o] of (Array.isArray(m.options) ? m.options : []).entries()) {
    const where = `options[${i}]`;
    if (!isObj(o) || typeof o.key !== 'string' || !OPTION_KEY.test(o.key)) { drop(where, W.optionKey); continue; }
    if (optionByKey.has(o.key)) { drop(`option "${o.key}"`, W.optionTwice); continue; }
    if (!['color', 'number', 'choice', 'switch', 'list'].includes(o.type)) { drop(`option "${o.key}"`, W.optionKind(o.type)); continue; }
    if (!textOk(o.title, 32)) { drop(`option "${o.key}"`, W.optionTitle); continue; }
    if (o.line != null && !textOk(o.line, 80)) { drop(`option "${o.key}"`, W.optionLine); continue; }
    const opt = { key: o.key, type: o.type, title: o.title, line: o.line ?? '', required: o.required === true, more: o.more === true, for: o.for };
    if (o.type === 'number') {
      if (![o.min, o.max].every(isNum) || o.min >= o.max) { drop(`option "${o.key}"`, W.optionMinMax); continue; }
      if (o.step != null && !(isNum(o.step) && o.step > 0)) { drop(`option "${o.key}"`, W.optionStep); continue; }
      Object.assign(opt, { min: o.min, max: o.max, step: o.step ?? null, unit: ['px', 'ms', '%'].includes(o.unit) ? o.unit : null });
    }
    if (o.type === 'choice') {
      const cs = Array.isArray(o.choices) ? o.choices : [];
      const vals = cs.map((c) => c?.value);
      if (cs.length < 2 || cs.length > 6 || vals.some((v) => typeof v !== 'string' || !v) || new Set(vals).size !== vals.length || cs.some((c) => !textOk(c.title, 32))) { drop(`option "${o.key}"`, W.optionList); continue; }
      opt.choices = cs.map((c) => ({ value: c.value, title: c.title }));
    }
    if (o.type === 'list') {
      const ms = Array.isArray(o.members) ? o.members : [];
      const vals = ms.map((c) => c?.value), keep = o.keep ?? [];
      if (ms.length < 2 || ms.length > 24 || vals.some((v) => typeof v !== 'string' || !v) || new Set(vals).size !== vals.length || ms.some((c) => !textOk(c.title, 32)) || !Array.isArray(keep) || keep.some((k) => !vals.includes(k))) { drop(`option "${o.key}"`, W.optionMembers); continue; }
      Object.assign(opt, { members: ms.map((c) => ({ value: c.value, title: c.title })), keep: [...keep] });
    }
    const ok = fits(specOfOption(opt), o.default, W);
    if (!own(o, 'default') || ok.why || ok.fixed?.length) { drop(`option "${o.key}"`, own(o, 'default') ? W.optionDefault(ok.why || ok.fixed[0]) : W.optionNoDefault); continue; }
    opt.default = o.default;
    options.push(opt);
    optionByKey.set(o.key, opt);
  }

  // A value or { option } at a place with a spec. Returns the clean value,
  // or undefined when it was left out.
  const badOptions = new Map();
  const place = (where, raw, spec, kind = 'value') => {
    if (isObj(raw) && own(raw, 'option')) {
      const opt = optionByKey.get(raw.option);
      if (!opt) { drop(where, W.undeclared(raw.option)); return undefined; }
      const why = optionFits(opt, spec, W);
      if (why) { badOptions.set(opt.key, why); drop(where, why); return undefined; }
      return { option: opt.key };
    }
    const r = spec.check ? spec.check(raw) : fits(spec, raw, W);
    if (r.why) { (r.names ? lack : drop)(where, r.why, kind); return undefined; }
    for (const [i, f] of (r.fixed || []).entries()) (i < r.names ? lack : drop)(where, f, kind);
    return r.ok;
  };
  const applies = (entry, where) => {
    // for and when: kept as they are after a check; unknown apps are fine.
    const e = {};
    open = /^(layouts|settings|gestures|images)/.test(where) && !(isObj(entry.for) && entry.for.apps);
    if (entry.for != null) {
      const f = entry.for;
      if (!isObj(f) || (f.apps != null && !(Array.isArray(f.apps) && f.apps.every((a) => typeof a === 'string' && APP_ID.test(a)))) || (f.forms != null && !(Array.isArray(f.forms) && f.forms.every((x) => x === 'phone' || x === 'desktop')))) { drop(where, W.forBad); return null; }
      e.for = { apps: f.apps ?? null, forms: f.forms ?? null };
    }
    if (entry.when != null) {
      const w = entry.when, opt = isObj(w) && optionByKey.get(w.option);
      if (!opt) { drop(where, W.whenBad); return null; }
      if (opt.type === 'list' || fits(specOfOption(opt), w.is, W).why) { drop(where, W.whenNever(opt.key)); return null; }
      e.when = { option: opt.key, is: w.is };
    }
    return e;
  };
  // Why something is not there: only the other form has it ('desktop', 'phone'), or nothing does.
  const lacking = (forms, has) => BOTH.find((f) => !forms.includes(f) && has(f)) || 'none';
  const meantHere = (e) => !e.for || !e.for.apps || !app || e.for.apps.includes(app);

  // Look and sounds: the same names in every app, so whatever is wrong there is wrong everywhere.
  const look = [];
  const stillShadow = (ctxName, key) => parseShadow(STILL_COLORS[ctxName][key]);
  for (const [i, entry] of (Array.isArray(m.look) ? m.look : []).entries()) {
    const where = `look[${i}]`;
    if (!isObj(entry)) { drop(where, W.notObject); continue; }
    const e = applies(entry, where);
    if (!e) continue;
    if (isObj(entry.colors)) {
      e.colors = {};
      for (const [cx, values] of Object.entries(entry.colors)) {
        if (!CONTEXTS.includes(cx)) continue;
        if (!isObj(values)) { drop(`${where}.colors.${cx}`, W.notObject); continue; }
        e.colors[cx] = {};
        for (const [key, raw] of Object.entries(values)) {
          const at = `${where}.colors.${cx}.${key}`;
          if (!COLOR_KEYS.includes(key)) continue; // unknown names are skipped quietly
          if (NOT_A_COLOR.has(key) && !builtin) { drop(at, W.notPackColor, 'never'); continue; }
          if (typeof raw === 'string' && /^\{[\w-]+\}$/.test(raw)) {
            if (!builtin) { drop(at, W.tokenRef, 'never'); continue; }
            e.colors[cx][key] = raw;
            continue;
          }
          if (key.endsWith('-shadow')) {
            const want = stillShadow(cx, key);
            const v = place(at, raw, { type: 'shadow', label: key, check: (s) => {
              const got = parseShadow(s);
              if (!got) return { why: W.notShadow };
              if (builtin) return { ok: s };
              if (!want || got.length !== want.length || got.some((l, j) => l.x !== want[j].x || l.y !== want[j].y || l.spread !== want[j].spread)) return { why: W.shadowShape };
              if (got.some((l) => l.blur < 0 || l.blur > 40)) return { why: W.blur };
              return { ok: s };
            } });
            if (v !== undefined) e.colors[cx][key] = v;
            continue;
          }
          if (NOT_A_COLOR.has(key)) { e.colors[cx][key] = raw; continue; }
          const v = place(at, raw, { type: 'color', label: key });
          if (v === undefined) continue;
          if (key === 'still-canvas' && typeof v === 'string' && parseColor(v)[3] !== 1) { drop(at, W.canvasSolid); continue; }
          if (key === 'still-canvas' && cx === 'oled' && typeof v === 'string' && !isBlack(v)) { drop(at, W.oledBlack, 'oled'); continue; }
          e.colors[cx][key] = v;
        }
      }
    }
    if (isObj(entry.motion)) {
      e.motion = {};
      for (const [key, raw] of Object.entries(entry.motion)) {
        const kind = MOTION_KIND[key], at = `${where}.motion.${key}`;
        if (!kind) continue;
        const still = STILL_LOOK.motion[key];
        if (kind === 'duration') {
          const v = place(at, raw, builtin ? { type: 'number', min: 0, max: 1e6, label: key } : { type: 'number', min: still * 0.5, max: still * 2, label: `${key} (ms)` });
          if (v !== undefined) e.motion[key] = v;
        } else if (kind === 'spring') {
          if (!isObj(raw)) { drop(at, W.spring); continue; }
          const sp = {};
          const om = place(`${at}.omega`, raw.omega ?? still.omega, builtin ? { type: 'number', min: 0, max: 1e3, label: 'omega' } : { type: 'number', min: Math.min(8, still.omega), max: Math.max(40, still.omega), label: `${key} omega` });
          const ze = place(`${at}.zeta`, raw.zeta ?? still.zeta, builtin ? { type: 'number', min: 0, max: 10, label: 'zeta' } : { type: 'number', min: Math.min(0.6, still.zeta), max: Math.max(1.2, still.zeta), label: `${key} zeta` });
          if (om === undefined || ze === undefined) continue;
          sp.omega = om; sp.zeta = ze;
          e.motion[key] = sp;
        } else {
          const v = place(at, raw, { type: 'easing', label: key, check: (c) => (Array.isArray(c) && c.length === 4 && c.every(isNum) && c[0] >= 0 && c[0] <= 1 && c[2] >= 0 && c[2] <= 1 && (builtin || (c[1] >= -0.5 && c[1] <= 1.6 && c[3] >= -0.5 && c[3] <= 1.6)) ? { ok: c } : { why: W.curve }) });
          if (v !== undefined) e.motion[key] = v;
        }
      }
    }
    if (isObj(entry.shape)) {
      e.shape = {};
      for (const [key, raw] of Object.entries(entry.shape)) {
        const at = `${where}.shape.${key}`;
        if (key === 'density') { const v = place(at, raw, { type: 'choice', choices: Object.keys(DENSITY), label: 'density' }); if (v !== undefined) e.shape.density = v; continue; }
        const r = SHAPE_RANGES[key];
        if (!r) { if (builtin && isNum(raw)) e.shape[key] = raw; continue; }
        const v = place(at, raw, { type: 'number', min: r[0], max: r[1], label: key });
        if (v !== undefined) e.shape[key] = v;
      }
    }
    if (isObj(entry.type)) {
      e.type = {};
      if (own(entry.type, 'scale')) { const v = place(`${where}.type.scale`, entry.type.scale, { type: 'number', min: 0.9, max: 1.2, label: W.typeScale }); if (v !== undefined) e.type.scale = v; }
      // The bold one belongs to the font beside it: without that it is nothing.
      for (const k of ['font', 'fontBold']) if (own(entry.type, k)) {
        const f = entry.type[k];
        if (f === 'inter' && k === 'font') e.type.font = 'inter';
        else if (!C.fonts) { if (meantHere(e)) drop(`${where}.type.${k}`, W.keepsFonts(appName), 'fonts'); }
        else if (typeof f !== 'string' || !f.startsWith('fonts/') || !files.has(f)) drop(`${where}.type.${k}`, W.fontFile, 'file');
        else if (k === 'fontBold' && !e.type.font?.startsWith('fonts/')) drop(`${where}.type.${k}`, W.fontBoldAlone, 'file');
        else {
          const covers = fontCovers(files.get(f));
          if (covers === false) drop(`${where}.type.${k}`, W.fontLetters(f), 'letters');
          else e.type[k] = f;
          if (covers === null) (e.type.unchecked ||= []).push(k);
        }
      }
    }
    if (isObj(entry.feel) && own(entry.feel, 'haptics')) {
      e.feel = {};
      const v = place(`${where}.feel.haptics`, entry.feel.haptics, { type: 'choice', choices: HAPTICS, label: 'haptics' });
      if (v !== undefined) e.feel.haptics = v;
    }
    look.push(e);
  }

  // Layouts, settings, images, sounds: only the entries meant for this app
  // are checked against its contract; the rest wait for their own app.
  const layouts = [];
  for (const [i, entry] of (Array.isArray(m.layouts) ? m.layouts : []).entries()) {
    const where = `layouts[${i}]`;
    if (!isObj(entry)) { drop(where, W.notObject); continue; }
    const e = applies(entry, where);
    if (!e) continue;
    if (!meantHere(e)) { e.elsewhere = true; layouts.push(e); continue; }
    const forms = e.for?.forms || ['desktop', 'phone'];
    const offered = C.layouts.filter((l) => forms.some((f) => l.forms.includes(f)));
    const names = [...new Set(offered.map((l) => l.name))];
    const name = place(`${where}.layout`, entry.layout, { type: 'choice', choices: names, label: W.layoutOf(appName) }, lacking(forms, (f) => C.layouts.some((l) => l.name === entry.layout && l.forms.includes(f))));
    if (name === undefined) continue;
    e.layout = name;
    e.options = {};
    // The same layout may offer other options per form: a key is taken when one of the entry's
    // forms has it, and counts only there (resolveStack).
    const named = (l) => typeof name !== 'string' || l.name === name, Ls = offered.filter(named);
    for (const [key, raw] of Object.entries(isObj(entry.options) ? entry.options : {})) {
      const specs = Ls.map((l) => l.options[key]).filter(Boolean);
      const takes = (s) => (isObj(raw) && own(raw, 'option') ? optionByKey.has(raw.option) && !optionFits(optionByKey.get(raw.option), s, W) : !fits(s, raw, W).why);
      const spec = specs.find(takes) || specs[0];
      if (isNever(key, 'option')) { drop(`${where}.options.${key}`, W.unsafe, 'never'); continue; }
      if (!spec) { lack(`${where}.options.${key}`, W.noLayoutOption(appName, key), lacking(forms, (f) => C.layouts.some((l) => named(l) && l.forms.includes(f) && l.options[key]))); continue; }
      const v = place(`${where}.options.${key}`, raw, { ...spec, label: W.layoutOption(key) });
      if (v !== undefined) e.options[key] = v;
    }
    layouts.push(e);
  }
  const settings = [];
  for (const [i, entry] of (Array.isArray(m.settings) ? m.settings : []).entries()) {
    const where = `settings[${i}]`;
    if (!isObj(entry) || !isObj(entry.values)) { drop(where, W.needsValues); continue; }
    const e = applies(entry, where);
    if (!e) continue;
    if (!meantHere(e)) { e.elsewhere = true; settings.push(e); continue; }
    e.values = {};
    for (const [key, raw] of Object.entries(entry.values)) {
      const spec = C.settings[key], at = `${where}.values.${key}`;
      if (isNever(key) || (spec && !spec.packable)) { drop(at, W.unsafe, 'never'); continue; }
      if (!spec) { lack(at, W.noSetting(appName, key)); continue; }
      const v = place(at, raw, { ...spec, label: W.setting(key) });
      if (v !== undefined) e.values[key] = v;
    }
    settings.push(e);
  }
  const gestures = [];
  for (const [i, entry] of (Array.isArray(m.gestures) ? m.gestures : []).entries()) {
    const where = `gestures[${i}]`;
    if (!isObj(entry) || !isObj(entry.values)) { drop(where, W.needsValues); continue; }
    const e = applies(entry, where);
    if (!e) continue;
    e.values = {};
    const here = meantHere(e), forms = e.for?.forms || BOTH;
    for (const [trigger, raw] of Object.entries(entry.values)) {
      const at = `${where}.values.${trigger}`, kind = StillArrange.triggerKind(trigger);
      // Back, Escape and the system's own: refused whatever app it is for.
      if (kind === 'never') { drop(at, W.neverTrigger, 'never'); continue; }
      if (!here) continue;
      if (!kind) { drop(at, W.notTrigger(trigger), 'unknown'); continue; }
      const offered = C.gestures.filter((g) => g.trigger === trigger && g.forms.some((f) => forms.includes(f)));
      if (!offered.length) { lack(at, W.noGesture(appName, trigger), lacking(forms, (f) => C.gestures.some((g) => g.trigger === trigger && g.forms.includes(f)))); continue; }
      if (typeof raw === 'string' && isNever(raw, 'action')) { drop(at, W.unsafe, 'never'); continue; }
      const v = place(at, raw, { type: 'choice', choices: offered[0].packable.filter((a) => offered.every((g) => g.packable.includes(a))), label: W.gesture(trigger) }, 'none');
      if (v !== undefined) e.values[trigger] = v;
    }
    if (!here) e.elsewhere = true;
    gestures.push(e);
  }
  const images = [], sounds = [];
  const offersImage = (name) => C.images.includes(name) || (name.startsWith('icons/') && C.images.includes('icons/*') && (!C.iconNames || C.iconNames.includes(name.slice(6))));
  const isIcon = (name) => name.startsWith('icons/'); // Still's own set (icons/icons.json), and what this app adds to it
  const cleaned = new Map();
  for (const [i, entry] of (Array.isArray(m.images) ? m.images : []).entries()) {
    const where = `images[${i}]`;
    if (!isObj(entry) || !isObj(entry.files)) { drop(where, W.needsFiles); continue; }
    const e = applies(entry, where);
    if (!e) continue;
    e.files = {};
    // Which themes its backgrounds are for. OLED only when it says so: black stays black otherwise.
    if (entry.contexts != null) {
      if (Array.isArray(entry.contexts) && entry.contexts.length && entry.contexts.every((c) => CONTEXTS.includes(c))) e.contexts = [...entry.contexts];
      else drop(`${where}.contexts`, W.contextsBad);
    }
    const here = meantHere(e);
    for (const [name, path] of Object.entries(entry.files)) {
      const at = `${where}.files.${name}`, fmt = imageFormat(name);
      if (!fmt) { drop(at, W.imageName(name), 'unknown'); continue; }
      if (here && isIcon(name) && !STILL_ICONS.includes(name.slice(6)) && !C.iconNames?.includes(name.slice(6))) { drop(at, W.noIcon(name.slice(6)), 'unknown'); continue; }
      if (here && !offersImage(name)) { lack(at, W.notShown(appName, name)); continue; }
      if (typeof path !== 'string' || !files.has(path)) { drop(at, W.notInPack(path), 'file'); continue; }
      const ext = path.split('.').pop();
      if (!fmt.types.includes(ext)) { drop(at, W.takes(name, fmt.types), 'file'); continue; }
      if (ext === 'svg') {
        const key = `${path}|${!!fmt.mono}|${fmt.grid}`;
        const c = cleaned.get(key) || cleanSvg(files.get(path), fmt, W);
        cleaned.set(key, c);
        if (c.why) { drop(at, `${path} ${c.why}`, 'file'); continue; }
        e.files[name] = { path, svg: c.svg };
      } else {
        const size = pictureSize(files.get(path));
        if (!size || size.type !== ext) { drop(at, W.notPicture(path, ext), 'file'); continue; }
        if (Math.max(size.w, size.h) > LIMITS.imagePx) { drop(at, W.pixels(path, Math.max(size.w, size.h), LIMITS.imagePx), 'big'); continue; }
        e.files[name] = { path, picture: ext, w: size.w, h: size.h };
      }
    }
    images.push(e);
  }
  for (const [i, entry] of (Array.isArray(m.sounds) ? m.sounds : []).entries()) {
    const where = `sounds[${i}]`;
    if (!isObj(entry) || !isObj(entry.files)) { drop(where, W.needsFiles); continue; }
    const e = applies(entry, where);
    if (!e) continue;
    e.files = {};
    for (const [moment, path] of Object.entries(entry.files)) {
      const at = `${where}.files.${moment}`;
      if (!SOUND_MOMENTS.includes(moment)) { drop(at, W.soundMoment(moment), 'unknown'); continue; }
      if (typeof path !== 'string' || !files.has(path) || !/\.(ogg|opus)$/.test(path)) { drop(at, W.soundFile(path), 'file'); continue; }
      const secs = soundSeconds(files.get(path));
      if (secs === null) { drop(at, W.soundBad(path), 'file'); continue; }
      if (secs > LIMITS.soundSeconds + 0.05) { drop(at, W.soundLong(path, LIMITS.soundSeconds), 'long'); continue; }
      e.files[moment] = { path };
    }
    sounds.push(e);
  }
  // Modules (phase 2): checked here, run only in a sealed frame after this
  // device approved them. A module that breaks a rule is left out.
  const wasm = StillModules.undeclaredWasm(m.modules, files);
  if (wasm) refuse('wasmUndeclared', wasm);
  const mods = StillModules.checkModules(m.modules, files, W);
  const modules = mods.modules;
  for (const d of mods.dropped) drop(d.where, d.reason, 'code');

  // An option whose range does not fit a place it stands for is refused,
  // and with it every use of it.
  const refused = [...badOptions.keys()];
  const keepOptions = options.filter((o) => !refused.includes(o.key));
  for (const k of refused) drop(`option "${k}"`, W.refused(badOptions.get(k)));
  const preview = (Array.isArray(m.preview) ? m.preview : []).filter((p) => typeof p === 'string' && files.has(p) && /\.(png|webp|svg)$/.test(p));

  const pack = {
    format: m.format, id: m.id, name: said.name ? W.noName : m.name.trim(), version: m.version,
    description: textOk(m.description, 140) ? m.description : '', author: said.author ? W.noAuthor : m.author.trim(),
    homepage: typeof m.homepage === 'string' && /^https:\/\//.test(m.homepage) ? m.homepage : null,
    license: typeof m.license === 'string' ? m.license : null, updates: typeof m.updates === 'string' && /^https:\/\//.test(m.updates) ? m.updates : null,
    needs, preview, options: keepOptions,
    made: StillArrange.isDay(m.made) ? m.made : null, // until when its maker knew the apps (newToPack)
    look, layouts, settings, gestures, images, sounds, modules, builtin,
  };
  // Unusable option uses disappear with the option. A refused option stays at
  // its default, so a "when" on it is settled now: the entry applies when the
  // default matches, and is dropped otherwise; never made unconditional by accident.
  if (refused.length) {
    const fixed = new Map(options.filter((o) => refused.includes(o.key)).map((o) => [o.key, o.default]));
    for (const part of PARTS) {
      if (!Array.isArray(pack[part])) continue;
      pack[part] = pack[part].filter((e) => !(e.when && fixed.has(e.when.option)) || fixed.get(e.when.option) === e.when.is);
      for (const e of pack[part]) if (e.when && fixed.has(e.when.option)) delete e.when;
    }
    const unuse = (o) => { if (!isObj(o)) return o; for (const [k, v] of Object.entries(o)) { if (isObj(v) && refused.includes(v.option)) delete o[k]; else if (isObj(v)) unuse(v); } return o; };
    for (const part of ['look', 'layouts', 'settings', 'gestures']) pack[part].forEach(unuse);
  }
  return { pack, dropped, elsewhere, notes: [...new Set(notes)], summary: summarise(pack, dropped, app, W) };
}
const isBlack = (v) => { const c = parseColor(v); return !!c && c[0] === 0 && c[1] === 0 && c[2] === 0 && c[3] === 1; };

/** Which parts a pack has for this app: [part names]. */
/* A sound's length in seconds, read from its Ogg pages (Opus or Vorbis), so
   every app, the check and the marketplace say the same; null when it is not
   such a file. */
export function soundSeconds(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let at = 0, end = 0, rate = 0, skip = 0;
  while (at + 27 <= b.length) {
    if (v.getUint32(at) !== 0x4f676753) return null; // OggS
    const segs = b[at + 26], head = at + 27 + segs;
    if (head > b.length) return null;
    let size = 0;
    for (let i = 0; i < segs; i++) size += b[at + 27 + i];
    if (head + size > b.length) return null;
    if (!rate) {
      const name = String.fromCharCode(...b.subarray(head, head + 8));
      if (size >= 19 && name === 'OpusHead') { rate = 48000; skip = v.getUint16(head + 10, true); }
      else if (size >= 30 && name.startsWith('\x01vorbis')) rate = v.getUint32(head + 12, true);
      if (!rate) return null;
    }
    // -1: no packet ends on this page.
    const lo = v.getUint32(at + 6, true), hi = v.getUint32(at + 10, true);
    if (hi !== 0xffffffff) end = hi * 2 ** 32 + lo;
    at = head + size;
  }
  return rate && end > skip ? (end - skip) / rate : null;
}
export function partsHere(pack, app, form, input) {
  const here = (e, p) => (!e.for || ((!e.for.apps || !app || e.for.apps.includes(app)) && (!e.for.forms || !form || e.for.forms.includes(form) || (p === 'gestures' && !!input && e.for.forms.includes(input))))) && !e.elsewhere;
  return PARTS.filter((p) => (p === 'modules' ? pack.modules.some((m) => (!app || m.slot.split('.')[0] === app) && here(m)) : pack[p].some((e) => here(e, p) && hasValues(p, e))));
}
function hasValues(part, e) {
  if (part === 'look') return ['colors', 'motion', 'shape', 'type', 'feel'].some((k) => isObj(e[k]) && Object.keys(e[k]).length);
  if (part === 'layouts') return e.layout !== undefined;
  if (part === 'settings' || part === 'gestures') return isObj(e.values) && Object.keys(e.values).length > 0;
  return isObj(e.files) && Object.keys(e.files).length > 0;
}
/** Whether an option is one of this app's, in this form (null: any). */
const optionHere = (o, app, form) => !o.for || ((!app || !o.for.apps || o.for.apps.includes(app)) && (!form || !o.for.forms || o.for.forms.includes(form)));
/** code: false leaves its modules out, for a pack whose code was not allowed; null when nothing else is in it. */
function summarise(pack, dropped, app, W = EN, code = true, form = null, sounds = true) {
  // Only the options this app shows, in the form it has now.
  const options = pack.options.filter((o) => optionHere(o, app, form)).length;
  const bits = partsHere(pack, app).filter((p) => code || p !== 'modules').map((p) => (p === 'sounds' && !sounds ? W.off(W.part[p]) : W.part[p]));
  if (options) bits.push(W.options(options));
  if (!code && !bits.length && !dropped.length) return null;
  let s = bits.length ? andList(bits, W.and) : W.nothing;
  if (dropped.length) s += `. ${W.leftOut(dropped.length)}`;
  return s;
}

/* ------------------------------------------------------------- resolve
   The stack, top first: [{ pack, on, parts: { look: bool, ... },
   options: { key: value }, user?: true }], Still last. */
const optionValue = (layer, key) => {
  const o = layer.pack.options.find((x) => x.key === key);
  if (!o) return undefined;
  const v = layer.options?.[key];
  if (v === undefined) return o.default;
  const ok = fits(specOfOption(o), v);
  return ok.why ? o.default : givenOption(o, o.type === 'list' ? v : ok.ok);
};
const deref = (layer, v) => (isObj(v) && own(v, 'option') ? optionValue(layer, v.option) : v);
const entryHolds = (layer, e, app, form) => {
  if (e.elsewhere) return false;
  if (e.for?.apps && app && !e.for.apps.includes(app)) return false;
  if (e.for?.forms && form && !e.for.forms.includes(form)) return false;
  if (e.when && optionValue(layer, e.when.option) !== e.when.is) return false;
  return true;
};

/* form: how the page is laid out. input: what the person holds, when it is not the form's own: a
   desktop app in a narrow window has the phone's layout and still a mouse and keys, so gestures
   for either hold there, the form's own first. */
const inputForms = (form, input) => [...new Set([form, input].filter(Boolean))];
const gesturesHere = (C, forms) => forms.flatMap((f, i) => C.gestures.filter((g) => g.forms.includes(f) && !forms.slice(0, i).some((x) => g.forms.includes(x))))
  .filter((g, i, all) => all.findIndex((x) => x.trigger === g.trigger) === i);

export function resolveStack(stack, { app, form = 'desktop', input = null, contract, words = EN } = {}) {
  const C = normaliseContract(contract);
  const live = stack.filter((l) => l.on !== false);
  const notes = new Map();
  const note = (layer, n) => { const id = layer.pack.id; if (!notes.has(id)) notes.set(id, []); notes.get(id).push(n); };
  const partOn = (l, p) => l.user || l.pack.builtin && l.pack.id === STILL_ID || (l.parts?.[p] ?? PART_ON[p]);
  // A list as it shows here: what must stay, whoever wrote it, and the parts its writer could not know.
  // Where a pack's option stands for it, the option's own parts are known.
  const shown = (l, spec, raw) => {
    const v = deref(l, raw);
    if (spec?.type !== 'list' || !Array.isArray(v)) return v;
    if (l.user) return StillArrange.arrange(spec, v, StillArrange.newToPerson(spec, v)).list;
    const isNew = StillArrange.newToPack(spec, l.pack.made), offered = isObj(raw) ? l.pack.options.find((o) => o.key === raw.option).members.map((m) => m.value) : [];
    return StillArrange.arrange(spec, v, (m) => isNew(m) && !offered.includes(m)).list;
  };
  // The first one here that says something counts: packs from the top down, and inside a pack its entries from
  // the last up, so a later entry changes what an earlier one said.
  const entries = (part, forms = [form]) => {
    const out = [];
    for (const l of live) if (partOn(l, part)) for (const e of [...(l.pack[part] || [])].reverse()) if (forms.some((f) => entryHolds(l, e, app, f))) out.push([l, e]);
    return out;
  };

  // Look: colours per context, then motion, shape, type and feel.
  const lookEntries = entries('look');
  const colors = {};
  for (const cx of CONTEXTS) {
    const cand = {};
    const push = (key, layer, raw, from) => { (cand[key] ||= []).push({ layer, raw, from, value: deref(layer, raw) }); };
    for (const l of live) {
      if (!partOn(l, 'look')) continue;
      const mine = lookEntries.filter(([x]) => x === l).map(([, e]) => e);
      const seen = new Set();
      // Inside one pack, OLED takes what it leaves out from the same pack's dark.
      const order = cx === 'oled' ? ['oled', 'dark'] : [cx];
      for (const from of order) for (const e of mine) for (const [k, raw] of Object.entries(e.colors?.[from] || {})) {
        if (seen.has(k)) continue;
        seen.add(k);
        push(k, l, raw, from);
      }
    }
    colors[cx] = pickColors(cx, cand, note, words);
  }
  const firstOf = (group, key) => {
    for (const [l, e] of lookEntries) if (e[group] && own(e[group], key)) {
      const v = deref(l, e[group][key]);
      if (v !== undefined) return { value: group === 'motion' && isObj(v) ? { omega: deref(l, v.omega), zeta: deref(l, v.zeta) } : v, from: l.pack.id };
    }
    return null;
  };
  const motion = {}, shape = {}, type = {}, feel = {};
  for (const k of Object.keys(MOTION_KIND)) motion[k] = firstOf('motion', k);
  for (const k of Object.keys(STILL_LOOK.shape)) shape[k] = firstOf('shape', k);
  for (const k of ['font', 'scale']) type[k] = firstOf('type', k);
  // The bold one of the very entry the font came from.
  if (type.font && type.font.value !== 'inter') {
    const bold = lookEntries.find(([, e]) => e.type && own(e.type, 'font'))[1].type.fontBold;
    if (bold) type.fontBold = { value: bold, from: type.font.from };
  }
  feel.haptics = firstOf('feel', 'haptics');

  // Layout: one per app and form.
  let layout = null;
  const layoutOptions = {};
  for (const [l, e] of entries('layouts')) {
    const name = deref(l, e.layout);
    const offered = C.layouts.find((x) => x.name === name && x.forms.includes(form));
    if (!offered) continue;
    if (!layout) layout = { name, from: l.pack.id };
    if (layout.name !== name) continue;
    // One entry may be for both forms: what this form lacks, or takes otherwise, stays out here.
    for (const [k, raw] of Object.entries(e.options || {})) {
      const spec = offered.options[k];
      if (!own(layoutOptions, k) && spec && !fits(spec, deref(l, raw)).why) layoutOptions[k] = { value: shown(l, spec, raw), from: l.pack.id };
    }
    // Base is the app's own arrangement whole: nothing from a pack below it shines through.
    if (l.pack.id === BASE_ID && l.pack.builtin) for (const [k, spec] of Object.entries(offered.options)) if (!own(layoutOptions, k) && spec.default !== undefined) layoutOptions[k] = { value: spec.default, from: BASE_ID };
  }
  if (!layout) layout = { name: C.layouts.find((x) => x.forms.includes(form))?.name || 'still', from: STILL_ID };
  const L = C.layouts.find((x) => x.name === layout.name && x.forms.includes(form));
  // The person's own arrangement beats every pack, whichever pack picked the layout.
  for (const l of live) for (const [k, v] of Object.entries((l.user && l.arrange) || {})) {
    const spec = L?.options[k];
    if (spec && !fits(spec, v).why) layoutOptions[k] = { value: shown(l, spec, v), from: 'user' };
  }
  for (const [k, spec] of Object.entries(L?.options || {})) if (!own(layoutOptions, k) && spec.default !== undefined) layoutOptions[k] = { value: spec.default, from: STILL_ID };

  // Settings defaults; a setting the person changed keeps their value.
  const settings = {};
  for (const [l, e] of entries('settings')) for (const [k, raw] of Object.entries(e.values || {})) if (!own(settings, k)) settings[k] = { value: shown(l, C.settings[k], raw), from: l.user ? 'user' : l.pack.id };
  for (const [k, spec] of Object.entries(C.settings)) if (!own(settings, k) && spec.default !== undefined) settings[k] = { value: spec.default, from: STILL_ID };

  // Gestures and keys: the person's, then the packs', then the app's own.
  const gestures = {};
  const forms = inputForms(form, input);
  for (const g of gesturesHere(C, forms)) {
    const take = (value, from, among) => { if (!own(gestures, g.trigger) && among.includes(value)) gestures[g.trigger] = { value, from }; };
    for (const l of live) if (l.user && l.gestures) take(l.gestures[g.trigger], 'user', g.choices);
    for (const [l, e] of entries('gestures', forms.filter((f) => g.forms.includes(f)))) if (own(e.values || {}, g.trigger)) take(deref(l, e.values[g.trigger]), l.pack.id, g.packable);
    take(g.default, STILL_ID, g.choices);
  }

  const images = {}, sounds = {};
  // A background per theme: dark and light, and OLED when the pack asks for it.
  const backgrounds = Object.fromEntries(C.images.filter((n) => BACKGROUND.test(n)).map((n) => [n.slice(11), Object.fromEntries(CONTEXTS.map((cx) => [cx, null]))]));
  for (const [l, e] of entries('images')) for (const [k, f] of Object.entries(e.files)) {
    if (!BACKGROUND.test(k) || !backgrounds[k.slice(11)]) continue;
    for (const cx of e.contexts || ['dark', 'light']) backgrounds[k.slice(11)][cx] ||= { ...f, from: l.pack.id };
  }
  for (const [l, e] of entries('images')) for (const [k, f] of Object.entries(e.files)) if (!own(images, k)) images[k] = { ...f, from: l.pack.id };
  for (const [l, e] of entries('sounds')) for (const [k, f] of Object.entries(e.files)) if (!own(sounds, k)) sounds[k] = { ...f, from: l.pack.id };

  return { look: { colors, motion, shape, type, feel }, layout: { ...layout, options: layoutOptions }, settings, gestures, images, backgrounds, sounds, notes: Object.fromEntries(notes) };
}

/* The colour guards and the contrast floor, on the stacked result.
   Candidates run top to bottom and end with Still's own value, which is
   always taken: the floor is 4.5:1 (on and danger 3:1), or Still's own
   contrast where Still itself sits lower, so no pack is held to more
   than Still is. */
function pickColors(cx, cand, report, W = EN) {
  const out = {};
  const log = [];
  const note = (layer, n) => log.push([layer, n]);
  const still = STILL_COLORS[cx];
  const where = W.context[cx];
  const isStill = (c) => c.layer.pack.id === STILL_ID;
  const take = (key, ok = () => null, list = cand[key] || []) => {
    for (const c of list) {
      if (isStill(c)) return { css: c.raw, value: c.value, from: STILL_ID };
      const why = ok(c.value);
      if (!why) return { css: c.value, value: c.value, from: c.layer.pack.id };
      note(c.layer, { key, context: cx, value: c.value, kind: 'faint', why, ...(typeof why === 'object' ? why : {}) });
    }
    return { css: still[key], value: still[key], from: STILL_ID };
  };
  const real = (v, seen = new Set()) => {
    const r = /^\{([\w-]+)\}$/.exec(v || '');
    if (!r) return parseColor(v);
    if (seen.has(r[1])) return null;
    seen.add(r[1]);
    return real(out[r[1]]?.value ?? still[r[1]], seen);
  };
  // OLED stays true black: a pack's dark canvas never reaches OLED.
  if (cx === 'oled' && cand['still-canvas']) cand['still-canvas'] = cand['still-canvas'].filter((c) => isStill(c) || (c.from === 'oled' && isBlack(c.value)));
  for (const key of Object.keys(cand)) if (!['still-canvas', 'still-pill', ...FLOOR_KEYS, ...GUARDED].includes(key)) out[key] = take(key);
  const stillCanvas = parseColor(still['still-canvas']);
  const stillPill = over(parseColor(still['still-pill']), stillCanvas);
  const lowest = (c, bgs) => Math.min(...bgs.map((b) => contrast(c, b)));
  // Backgrounds, then what sits on them. When Still's own text would be too
  // faint on a pack's canvas or pill, those backgrounds step down instead.
  for (let skip = 0; ; skip++) {
    const mark = log.length;
    for (const key of ['still-canvas', 'still-pill']) {
      const list = (cand[key] || []).filter((c) => isStill(c) || parseColor(c.value));
      out[key] = take(key, () => null, list.slice(Math.min(skip, Math.max(0, list.length - 1))));
    }
    const canvas = real(out['still-canvas'].value);
    const pill = over(real(out['still-pill'].value), canvas);
    let fine = true;
    for (const key of FLOOR_KEYS) {
      const floor = Math.min(4.5, lowest(parseColor(still[key]), [stillCanvas, stillPill]));
      out[key] = take(key, (v) => {
        const low = lowest(parseColor(v), [canvas, pill]);
        return low + 1e-9 >= floor ? null : W.faint(where, low, floor);
      });
      if (out[key].from === STILL_ID && lowest(parseColor(still[key]), [canvas, pill]) + 1e-9 < floor) fine = false;
    }
    if (fine || (out['still-canvas'].from === STILL_ID && out['still-pill'].from === STILL_ID)) break;
    log.length = mark;
    for (const key of ['still-canvas', 'still-pill']) {
      const c = (cand[key] || []).find((x) => x.layer.pack.id === out[key].from && !isStill(x));
      if (c) note(c.layer, { key, context: cx, value: c.value, kind: 'text', why: W.textFaint(where) });
    }
  }
  // On and danger: visible (3:1 on the canvas) and apart (a hue gap). When
  // Still's danger would clash with a pack's on, that on steps down.
  const canvas = real(out['still-canvas'].value);
  const visible = (key) => (v) => {
    const floor = Math.min(3, contrast(parseColor(still[key]), stillCanvas));
    const k = contrast(parseColor(v), canvas);
    return k + 1e-9 >= floor ? null : W.faint(where, k, floor);
  };
  const onList = cand['still-switch-on'] || [];
  for (let skip = 0; ; ) {
    const mark = log.length;
    out['still-switch-on'] = take('still-switch-on', visible('still-switch-on'), onList.slice(skip));
    const on = parseColor(out['still-switch-on'].value);
    let clash = false;
    for (const key of ['still-danger', 'still-danger-press']) {
      out[key] = take(key, (v) => visible(key)(v) || (huesApart(parseColor(v), on) ? null : { kind: 'nearOn', why: W.nearOn }));
      if (out[key].from === STILL_ID && !huesApart(parseColor(still[key]), on)) clash = true;
    }
    if (!clash || out['still-switch-on'].from === STILL_ID) break;
    log.length = mark;
    const at = onList.findIndex((x) => x.layer.pack.id === out['still-switch-on'].from);
    note(onList[at].layer, { key: 'still-switch-on', context: cx, value: onList[at].value, kind: 'nearDanger', why: W.nearDanger });
    skip = at + 1;
  }
  const seen = new Set();
  for (const [layer, n] of log) {
    const k = `${layer.pack.id}|${n.key}|${n.value}`;
    if (!seen.has(k)) { seen.add(k); report(layer, n); }
  }
  return out;
}

/* A background (images, background/<place>): the picture, then as much of the
   canvas over it as Still's text needs. Muted text steps halfway to the text
   colour there, since a picture is never as even as a canvas. */
const lookColor = (look, cx, key) => {
  let v = look.colors[cx][key]?.value;
  for (let n = 0, m; n < 8 && (m = /^\{([\w-]+)\}$/.exec(v || '')); n++) v = look.colors[cx][m[1]]?.value;
  return parseColor(v);
};
/** Muted text on a picture, as rgb(). */
export function mutedOnPicture(look, cx) {
  const canvas = lookColor(look, cx, 'still-canvas');
  const m = over(lookColor(look, cx, 'still-muted'), canvas), t = over(lookColor(look, cx, 'still-text'), canvas);
  return `rgb(${[0, 1, 2].map((i) => Math.round((m[i] + t[i]) / 2)).join(', ')})`;
}
/** How much of the canvas goes over a picture so every text stays readable on it
    and on a pill lying on it: 0 (none) to 1, in steps of .05. pixels: [[r, g, b],
    ...] of the picture made small; look: the resolved look; cx: the theme. The
    floor is 4.5:1, or the colour's own contrast on the canvas where that is lower. */
export function scrimFor(look, cx, pixels) {
  const canvas = lookColor(look, cx, 'still-canvas'), pill = lookColor(look, cx, 'still-pill');
  const texts = [lookColor(look, cx, 'still-text'), parseColor(mutedOnPicture(look, cx)), lookColor(look, cx, 'still-accent')]
    .map((c) => [c, Math.min(4.5, contrast(c, canvas), contrast(c, over(pill, canvas)))]);
  for (let i = 0; i < 20; i++) {
    const a = i / 20;
    if (pixels.every((p) => {
      const bg = over([canvas[0], canvas[1], canvas[2], a], [p[0], p[1], p[2], 1]);
      return texts.every(([c, floor]) => contrast(c, bg) + 1e-9 >= floor && contrast(c, over(pill, bg)) + 1e-9 >= floor);
    })) return a;
  }
  return 1;
}

/* ------------------------------------------------------- CSS variables
   The same names and formats as still-tokens.css, so the Still pack alone
   writes exactly today's values (build-tokens.mjs --check proves it). */
const kebab = (s) => s.replace(/_MS$/, '').replace(/_SPRING$/, '').replace(/([a-z0-9])([A-Z])/g, '$1-$2').replace(/_/g, '-').toLowerCase();
const num = (n) => String(n).replace(/^0\./, '.').replace(/^-0\./, '-.');
const cssColor = (v) => { const r = /^\{([\w-]+)\}$/.exec(v); return r ? `var(--${r[1]})` : v; };
/** { light: { '--still-text': '#252625', ... }, dark, oled, root } */
export function lookVars(look) {
  const blocks = {};
  for (const cx of CONTEXTS) blocks[cx] = Object.fromEntries(Object.entries(look.colors[cx]).map(([k, v]) => [`--${k}`, cssColor(v.css)]));
  const root = {};
  const val = (x) => x?.value;
  for (const [k, kind] of Object.entries(MOTION_KIND)) {
    const v = val(look.motion[k]);
    if (v == null) continue;
    if (kind === 'easing') root[`--${easingNames[k] || k}`] = `cubic-bezier(${v.map(num).join(', ')})`;
  }
  for (const [k, kind] of Object.entries(MOTION_KIND)) {
    const v = val(look.motion[k]);
    if (v != null && kind === 'duration') root[`--still-dur-${kebab(k)}`] = `${v}ms`;
  }
  for (const [k, x] of Object.entries(look.shape)) {
    if (x == null) continue;
    if (k === 'density') root['--still-density-scale'] = num(DENSITY[x.value]);
    else root[`--still-${kebab(k)}`] = num(x.value);
  }
  for (const [k, kind] of Object.entries(MOTION_KIND)) {
    const v = val(look.motion[k]);
    if (v == null || kind !== 'spring') continue;
    root[`--still-spring-${kebab(k)}-omega`] = num(v.omega);
    root[`--still-spring-${kebab(k)}-zeta`] = num(v.zeta);
  }
  root['--still-type-scale'] = num(val(look.type.scale) ?? 1);
  blocks.root = root;
  return blocks;
}
const SELECTOR = { light: ':root,\n[data-still-theme="light"]', dark: '[data-still-theme="dark"]', oled: '[data-still-theme="oled"]', root: ':root' };
export function lookCss(look, { font } = {}) {
  const v = lookVars(look);
  if (font) {
    v.root['--st-font'] = `"Still Hyphen", "${font}", "Still Inter", Inter, system-ui, sans-serif`;
    v.root['--st-font-plain'] = `"${font}", "Still Inter", sans-serif`;
  }
  const trusted = trustedVars(look);
  for (const cx of CONTEXTS) Object.assign(v[cx], trusted[cx]);
  return `${['light', 'dark', 'oled', 'root'].map((b) => `${SELECTOR[b]} {\n${cssLines(v[b])}\n}`).join('\n\n')}\n\n${trusted.rules}`;
}
const cssLines = (vars) => Object.entries(vars).map(([k, x]) => `  ${k}: ${x};`).join('\n');

/* ------------------------------------------------------- trusted parts
   What a pack never changes (PACK-FORMAT.md, Trusted parts): the review sheet,
   Connect, permission and update rows, every warning. The page marks them:
     .st-trusted                    a row or a line on the page's own ground: Still's
                                    icons, font and the colours that mean something
     .st-trusted.st-trusted-sheet   a surface of its own: Still's whole look
   Each theme block carries Still's own values under --own-*, so the right
   theme's values arrive wherever the part stands. */
const MEANING = ['still-switch-on', 'still-danger', 'still-danger-press', 'still-changed'];
// Still alone, in resolveStack's shape.
const STILL_ONLY = {
  colors: Object.fromEntries(CONTEXTS.map((cx) => [cx, Object.fromEntries(Object.entries(STILL_COLORS[cx]).map(([k, v]) => [k, { css: v }]))])),
  ...Object.fromEntries(['motion', 'shape', 'type'].map((g) => [g, Object.fromEntries(Object.entries(STILL_LOOK[g]).map(([k, value]) => [k, { value }]))])),
};
const STILL_FONTS = { '--st-font': '"Still Hyphen", "Still Inter", Inter, system-ui, sans-serif', '--st-font-plain': '"Still Inter", sans-serif' };
/** The colours that mean something, for a row on a pack's canvas: Still's own, moved
    towards black or white only as far as this canvas needs (4.5:1, or the colour's own
    contrast on Still's canvas where that is lower). */
export function trustedColors(look, cx) {
  const ground = lookColor(look, cx, 'still-canvas'), home = parseColor(STILL_COLORS[cx]['still-canvas']);
  const end = contrast([255, 255, 255, 1], ground) >= contrast([0, 0, 0, 1], ground) ? 255 : 0;
  return Object.fromEntries(MEANING.map((key) => {
    const own = parseColor(STILL_COLORS[cx][key]), floor = Math.min(4.5, contrast(own, home));
    for (let i = 0; i <= 20; i++) {
      const c = [0, 1, 2].map((n) => Math.round(own[n] + (end - own[n]) * (i / 20))).concat(1);
      if (contrast(c, ground) + 1e-9 >= floor) return [key, i ? `#${c.slice(0, 3).map((n) => n.toString(16).padStart(2, '0')).join('')}` : STILL_COLORS[cx][key]];
    }
    return [key, end ? '#ffffff' : '#000000'];
  }));
}
function trustedVars(look) {
  const own = lookVars(STILL_ONLY), out = {};
  const alias = (k) => k.replace(/^--still-/, '--own-');
  for (const cx of CONTEXTS) {
    out[cx] = Object.fromEntries(Object.entries(own[cx]).map(([k, x]) => [alias(k), x.replace(/var\(--still-/g, 'var(--own-')]));
    for (const [k, x] of Object.entries(trustedColors(look, cx))) out[cx][`--sure-${k.slice(6)}`] = x;
  }
  const row = { ...STILL_FONTS, ...Object.fromEntries(MEANING.map((k) => [`--${k}`, `var(--sure-${k.slice(6)})`])) };
  const sheet = { ...Object.fromEntries(Object.keys(own.light).map((k) => [k, `var(${alias(k)})`])), ...own.root, '--st-r': 1, '--st-density': 1, '--st-type': 1,
    // A trusted row inside it stands on Still's canvas, not the pack's.
    ...Object.fromEntries(MEANING.map((k) => [`--sure-${k.slice(6)}`, `var(--own-${k.slice(6)})`])) };
  const scale = look.type.scale?.value ?? 1;
  out.rules = `.st-trusted {\n${cssLines(row)}\n  font-family: var(--st-font);\n}\n\n`
    // Text without a size of its own takes the page's, which the pack scaled.
    + `.st-trusted.st-trusted-sheet {\n${cssLines(sheet)}\n${scale === 1 ? '' : `  font-size: calc(1em / ${num(scale)});\n`}}`;
  return out;
}
/** The motion values JavaScript animates with, in TOKENS' own names. */
export function lookForScript(look) {
  const durations = {}, springs = {}, easings = {};
  for (const [k, kind] of Object.entries(MOTION_KIND)) {
    const v = look.motion[k]?.value;
    if (v == null) continue;
    if (kind === 'duration') durations[k === 'SLIDE_MS' ? 'slide' : k] = v;
    if (kind === 'easing') easings[easingNames[k] || k] = v;
    if (kind === 'spring') springs[k.replace(/_SPRING$/, '')] = { omega: v.omega, zeta: v.zeta };
  }
  const shape = Object.fromEntries(Object.entries(look.shape).filter(([, x]) => x).map(([k, x]) => [k, x.value]));
  return { durations, springs, easings, shape, haptics: look.feel.haptics?.value || 'normal', typeScale: look.type.scale?.value ?? 1 };
}

/* --------------------------------------------------------------- stores
   Where the list and the packs are kept: { load(), save(state) }. Apps
   with a packs folder (PACK-FORMAT.md Where packs live) bring their own. */
export function memoryStore(initial = null) {
  let s = clone(initial);
  return { load: () => clone(s), save: (x) => { s = clone(x); } };
}
export function localStore(key = 'still-packs') {
  return {
    load() { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } },
    save(x) { try { localStorage.setItem(key, JSON.stringify(x)); } catch {} },
  };
}
/* ---------------------------------------------------------- approvals
   packs/approvals.json: this device's module approvals (PACK-FORMAT.md,
   Safety), one file every Still app on the computer shares, never synced:
   { v: 1, packs: { <id>: { fingerprint, code, at, slots, hosts, off, revoked } } }
   (what each says: approvalsOf in still-modules.js).

   hostApprovals(host, first) keeps it through the app's shell, like the
   lists: host.read() -> the file as an object (or null), host.write(changes)
   -> the file after the write. changes is { <id>: record | null } with only
   what this app changed, so two apps never undo each other: the host applies
   them to the file as it is now under packs/.lock (temp file, fsync, rename),
   each with approvalAfter. A record has one more field on its way, was: the
   record this app had read when it made this one.
   Approvals an older kit kept in this page's localStorage move into the file
   once, then leave the page. The engine takes it as createPacks({ approvals }),
   and the app calls refresh() when the folder changed. */
export const APPROVALS_FILE = 'approvals.json';
const LEGACY_APPROVALS = 'still-packs-approvals';
const APPROVAL_ID = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/;
/** One record as a host keeps it, or null: a pack id, an exact fingerprint and the code print. */
export function approvalRecord(id, rec) {
  if (typeof id !== 'string' || id.length < 3 || id.length > 64 || !APPROVAL_ID.test(id)) return null;
  if (!isObj(rec) || typeof rec.fingerprint !== 'string' || !/^[0-9a-f]{64}$/.test(rec.fingerprint)) return null;
  const out = { fingerprint: rec.fingerprint, at: Number.isFinite(rec.at) ? rec.at : 0 };
  if (typeof rec.code === 'string' && /^[0-9a-f]{64}$/.test(rec.code)) out.code = rec.code;
  const strs = (a, max) => (Array.isArray(a) ? a.filter((x) => typeof x === 'string' && x.length <= max).slice(0, 64) : []);
  out.slots = strs(rec.slots, 80);
  out.hosts = strs(rec.hosts, 253);
  if (rec.off === true) out.off = true;
  if (Number.isFinite(rec.revoked)) out.revoked = rec.revoked;
  return out;
}
/** What the file says of a pack after a change ({ ...record, was } or null), now being the record there or null.
    A host calls it under packs/.lock. A record made from another one than is there now does not count: somebody
    said something else meanwhile. A person's no does: taken back is gone, switched off is off whatever came between. */
export function approvalAfter(now, change) {
  if (!change) return null;
  const { was, ...record } = change;
  if (was === undefined || sameValue(now, was)) return record; // no was: an older page
  return now && record.off && !was?.off ? { ...now, off: true } : now;
}
export function hostApprovals(host, first = null, { legacyKey = LEGACY_APPROVALS, tell = (e) => saveFailed(e) } = {}) {
  const tidy = (raw) => {
    const a = StillModules.approvalsOf(raw);
    const packs = {};
    for (const [id, r] of Object.entries(a.packs)) { const ok = approvalRecord(id, r); if (ok) packs[id] = ok; }
    return { v: 1, packs };
  };
  let disk = tidy(first);
  const queue = []; // changes not yet written, oldest first
  const listeners = new Set();
  let running = null;
  let saves = 0, reading = Promise.resolve();
  // What the engine sees: the file, then what is still on its way.
  const view = () => {
    const v = clone(disk);
    for (const c of queue) for (const [id, r] of Object.entries(c)) { if (r) { v.packs[id] = clone(r); delete v.packs[id].was; } else delete v.packs[id]; }
    return v;
  };
  let seen = null;
  const tellAll = () => {
    const v = view();
    if (seen && sameValue(v, seen)) return;
    seen = v;
    for (const fn of listeners) { try { fn(clone(v)); } catch (e) { console.error(e); } }
  };
  async function flush() {
    while (queue.length) {
      const c = queue[0];
      try {
        const after = await host.write(clone(c));
        if (!isObj(after)) throw new Error('the shell did not write approvals.json');
        disk = tidy(after);
        queue.shift();
      } catch (e) { tell(e); queue.length = 0; disk = tidy(await Promise.resolve(host.read()).catch(() => disk)); }
      tellAll();
    }
    running = null;
  }
  const kick = () => { running ||= Promise.resolve().then(flush); return running; };
  // Once: approvals an older kit kept in this page move into the file, then leave.
  let legacy = null;
  try { legacy = typeof localStorage !== 'undefined' ? JSON.parse(localStorage.getItem(legacyKey)) : null; } catch {}
  const moved = {};
  for (const [id, r] of Object.entries(StillModules.approvalsOf(legacy).packs)) {
    const ok = approvalRecord(id, r);
    if (ok && !disk.packs[id]) moved[id] = { ...ok, was: null };
  }
  const ready = (async () => {
    if (legacy == null) return;
    if (Object.keys(moved).length) {
      queue.push(moved);
      await kick();
      if (Object.entries(moved).some(([id, r]) => disk.packs[id]?.fingerprint !== r.fingerprint)) return; // not written: kept for next time
    }
    try { localStorage.removeItem(legacyKey); } catch {}
  })();
  seen = view();
  return {
    load: () => (seen = view(), clone(seen)),
    /** The engine's whole object: only what differs from what it last saw is written. */
    save(next) {
      const n = tidy(next), was = seen || view();
      const changes = {};
      for (const id of new Set([...Object.keys(was.packs), ...Object.keys(n.packs)])) {
        if (!sameValue(was.packs[id] ?? null, n.packs[id] ?? null)) changes[id] = n.packs[id] ? { ...n.packs[id], was: was.packs[id] ?? null } : null;
      }
      seen = n;
      if (!Object.keys(changes).length) return running || Promise.resolve();
      saves++;
      queue.push(changes);
      return kick();
    },
    /** fn(approvals) whenever the file changed under the engine (another app, a write that came back different). */
    changed(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    /** Read the file again (the shell saw the packs folder change). */
    refresh() {
      // One reading at a time, and again when something was saved meanwhile: an old
      // reading would bring back a module just turned off, or drop an approval.
      const again = async () => {
        for (;;) {
          while (running) await running;
          const at = saves, raw = await host.read();
          if (at !== saves) continue;
          disk = tidy(raw);
          return tellAll();
        }
      };
      reading = reading.then(again, again);
      return reading;
    },
    /** Settles once the localStorage approvals are in the file (or none were there). */
    ready,
    /** Waits for every write so far. */
    settled: () => running || Promise.resolve(),
  };
}
const b64 = {
  from(bytes) { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); },
  to(str) { const s = atob(str); const out = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i); return out; },
};

/* ------------------------------------------------- the shared folder
   Every desktop Still app reads and writes one packs folder (PACK-FORMAT.md,
   Where packs live), so two apps may change the list at nearly the same
   time. Saving is one path for all of them:

   1. sharedStore keeps the state it last read (base) and its hash.
   2. To save, it asks the host for the folder as it is now (theirs), and
      merges per field: only I changed it, mine; only they did, theirs; both,
      mine. Lists of ids merge by what each side added, removed or moved.
      Entries an app cannot read stay as they are.
   3. The host writes only when the folder's hash still equals what the merge
      read (compare and swap: temp file, fsync, rename, under the folder's
      lock); otherwise it answers conflict and the store tries again.

   The host: { read() -> { state, hash }, write(state, hash) -> { ok, hash }
   or { conflict: true } }, sync or async. state is the engine's (packs with
   their files inside); packsFolder below turns the folder's files into it and
   back for hosts in JavaScript. */

/** Equal as JSON values, whatever the order of keys. */
export function sameValue(a, b) {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => sameValue(x, b[i]));
  if (isObj(a) && isObj(b)) {
    const ka = Object.keys(a).filter((k) => a[k] !== undefined), kb = Object.keys(b).filter((k) => b[k] !== undefined);
    return ka.length === kb.length && ka.every((k) => own(b, k) && sameValue(a[k], b[k]));
  }
  return false;
}
/** Two packs' files, byte for byte the same. */
const sameFiles = (a, b) => a.size === b.size && [...a].every(([name, bytes]) => { const c = b.get(name); return c?.length === bytes.length && bytes.every((x, i) => x === c[i]); });

// A list of ids: the side that moved ids leads; the other side's additions go
// after the id they followed there, its removals go.
function mergeIds(base = [], mine = [], theirs = []) {
  const B = new Set(base), M = new Set(mine), T = new Set(theirs);
  const moved = (side, S) => {
    const kept = base.filter((id) => S.has(id));
    const now = side.filter((id) => B.has(id));
    return !sameValue(kept, now);
  };
  const [lead, other, O] = moved(mine, M) ? [mine, theirs, T] : [theirs, mine, M];
  const out = lead.filter((id, i, a) => a.indexOf(id) === i && !(B.has(id) && !O.has(id)));
  let at = -1;
  for (const id of other) {
    const i = out.indexOf(id);
    if (i >= 0) { at = i; continue; }
    if (B.has(id)) continue; // removed by the leading side
    out.splice(at + 1, 0, id);
    at += 1;
  }
  return out;
}

const removedKey = (r) => `${r?.id}@${r?.at}`;
const removedMap = (list) => Object.fromEntries((Array.isArray(list) ? list : []).map((r) => [removedKey(r), r]));

function merge3(base, mine, theirs, at) {
  if (sameValue(mine, base)) return clone(theirs);
  if (sameValue(theirs, base) || sameValue(mine, theirs)) return clone(mine);
  const key = at[at.length - 1];
  // A pack as it is installed, or one removed for Undo, is one thing: never half of each.
  if (at[0] === 'installed' && at.length === 2) return clone(mine);
  if (at.length === 1 && key === 'removed') {
    const out = merge3(removedMap(base), removedMap(mine), removedMap(theirs), ['removed:map']);
    return Object.values(out || {}).sort((a, b) => (a.at || 0) - (b.at || 0));
  }
  if (at[0] === 'removed:map' && at.length === 2) return clone(mine);
  if (at[0] === 'user' && at[1] === 'contract') return clone(mine);
  if (key === 'order' && Array.isArray(mine) && Array.isArray(theirs)) return mergeIds(Array.isArray(base) ? base : [], mine, theirs);
  if (isObj(mine) && isObj(theirs)) {
    const b = isObj(base) ? base : {};
    const out = {};
    for (const k of new Set([...Object.keys(mine), ...Object.keys(theirs)])) {
      const v = merge3(b[k], mine[k], theirs[k], [...at, k]);
      if (v !== undefined) out[k] = v;
    }
    return out;
  }
  return clone(mine);
}

/** The three-way merge of two engine states that grew from base. */
export function mergeState(base, mine, theirs) {
  const out = merge3(base || {}, mine || {}, theirs || {}, []);
  // A pack someone removed leaves no place or values behind in any list.
  const had = new Set([base, mine, theirs].flatMap((s) => Object.keys(s?.installed || {})));
  const gone = [...had].filter((id) => !own(out.installed || {}, id) && id !== BASE_ID && id !== STILL_ID);
  if (gone.length) {
    for (const L of [out.shared, ...Object.values(out.apps || {})]) {
      if (!isObj(L)) continue;
      if (Array.isArray(L.order)) L.order = L.order.filter((id) => !gone.includes(id));
      if (isObj(L.packs)) for (const id of gone) delete L.packs[id];
    }
  }
  return out;
}

/** Who hears of a save that never got through, where the app gives no tell of its own (the kit's pages
    say it in a toast, still-ui.js). One word for one trouble: not again until a save has worked. */
let saveFailed = (e) => console.warn('packs: not saved', e);
export const onSaveFailed = (fn) => { saveFailed = fn; };
const AGAIN_MS = [5000, 15000, 60000];

/** The store for the shared folder: createPacks({ store: sharedStore(host, first) }).
    first is the host's read() made before start. tell(error) hears a save
    that never got through; it is tried again by itself, after 5 s, 15 s and then every minute.
    idle() settles when every save has been tried. */
export function sharedStore(host, first = {}, { tries = 6, tell = (e) => saveFailed(e), again = AGAIN_MS } = {}) {
  let base = clone(first.state ?? null), hash = first.hash ?? null;
  let engine = null, given = null, want = false, running = null, outside = false, failed = 0, later = 0;
  const now = () => (engine ? engine.state() : given);

  async function once() {
    const sent = clone(now());
    for (let i = 0; i < tries; i++) {
      const theirs = await host.read();
      const merged = theirs.hash === hash ? sent : mergeState(base, sent, theirs.state);
      const r = await host.write(merged, theirs.hash);
      if (!r?.ok) continue;
      base = clone(merged);
      hash = r.hash;
      // Their changes came in: the engine takes them, and keeps what it changed since.
      const cur = now();
      if (engine && !sameValue(cur, sent)) engine.reload(mergeState(sent, cur, merged));
      else if (engine && !sameValue(merged, sent)) engine.reload(merged);
      return true;
    }
    throw new Error(`the packs folder kept changing (${tries} tries)`);
  }
  async function run() {
    while (want || outside) {
      if (want) {
        want = false;
        clearTimeout(later);
        try { await once(); failed = 0; } catch (e) {
          // Not part of running: who waits for idle() does not wait for a full disk to get room.
          later = setTimeout(() => { want = true; kick(); }, again[Math.min(failed, again.length - 1)]);
          later?.unref?.();
          if (!failed++) tell(e);
        }
      } else {
        outside = false;
        // A folder that cannot be read just now: the next change says so again.
        try { const theirs = await host.read(); if (theirs.hash !== hash) take(theirs); } catch (e) { console.warn('packs: not read', e); }
      }
    }
    running = null;
  }
  const kick = () => { running ||= Promise.resolve().then(run); return running; };
  function take(theirs) {
    const cur = now();
    const next = sameValue(cur, base) ? theirs.state : mergeState(base, cur, theirs.state);
    base = clone(theirs.state);
    hash = theirs.hash;
    if (engine) engine.reload(next); else given = clone(next);
    if (!sameValue(next, theirs.state)) want = true;
  }
  return {
    // A new engine on the same store (the language changed) starts where the last one was.
    load: () => clone(engine ? engine.state() : given ?? base),
    attach(e) { engine = e; },
    save(state) { if (!engine) given = clone(state); want = true; kick(); },
    /** Another app changed the folder: read it again and take its changes. */
    changed(read = null) {
      if (read && !running && !want) { if (read.hash !== hash) take(read); if (want) kick(); return Promise.resolve(); }
      outside = true;
      return kick();
    },
    idle: () => running || Promise.resolve(),
    get hash() { return hash; },
  };
}

/* The folder's two lists as files (PACK-FORMAT.md, Where packs live):

   state.json        { v: 1, made, shared: { order, packs }, installed: { id: { fingerprint,
                     source, added } }, removed: [{ id, at, name, lists,
                     installed: { fingerprint, source, added } }] }
   apps/<app>.json   { v: 1, list: { follow, order, packs }, user: { settings, layout,
                     arrange, gestures, made, contract } } (for the sync service. made:
                     a mark written once, when the file is new, as in state.json. contract: what the app
                     takes of them, declaredContract)

   A pack whose file is missing, unreadable or not what its fingerprint says
   stays in the state as the folder has it (no manifest, no files), so it is
   written back untouched. Older shapes are read too: order and packs at the
   top of state.json, removed packs with their fingerprint at the top, an app
   file that is the list itself. */
/** The parts of an apps/<app>.json: { list, user, rest }. rest: the keys the kit does not know, which go
    back as they came. The older shape is the list itself, so its own keys (LIST_KEYS) stand at the top. */
const LIST_KEYS = ['follow', 'order', 'packs'];
export function appFileParts(file) {
  const flat = !isObj(file.list);
  const list = flat ? Object.fromEntries(LIST_KEYS.filter((k) => own(file, k)).map((k) => [k, file[k]])) : file.list;
  const known = ['v', 'list', 'user', 'format', '$comment', ...(flat ? LIST_KEYS : [])];
  return { list, user: file.user, rest: Object.fromEntries(Object.entries(file).filter(([k]) => !known.includes(k))) };
}
export const packsFolder = Object.freeze({
  /** The engine's state from { state, app (JSON texts or null), files: { fingerprint: bytes } }. */
  async read({ state: stateText, app: appText, files = {} } = {}, { app = 'still' } = {}) {
    const parse = (t) => { if (isObj(t)) return clone(t); try { const v = t ? JSON.parse(typeof t === 'string' ? t : new TextDecoder().decode(t)) : null; return isObj(v) ? v : null; } catch { return null; } };
    const disk = parse(stateText) || {};
    const mineFile = parse(appText) || {};
    const body = async (rec) => {
      const fp = rec?.fingerprint;
      const bytes = typeof fp === 'string' && files[fp];
      if (!bytes) return null;
      try {
        const raw = await readZip(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
        if (await fingerprint(raw) !== fp) return null; // changed since it was added
        const manifest = JSON.parse(new TextDecoder().decode(raw.get('still-pack.json')));
        return { manifest, files: Object.fromEntries([...raw].map(([p, d]) => [p, b64.from(d)])) };
      } catch { return null; }
    };
    const out = {};
    for (const [k, v] of Object.entries(disk)) if (!['order', 'packs', 'format', '$comment'].includes(k)) out[k] = v;
    out.v = 1;
    if (!isObj(out.shared)) {
      out.shared = { order: Array.isArray(disk.order) ? disk.order : [BASE_ID], packs: isObj(disk.packs) ? disk.packs : {} };
      // That shape had one list, and a pack in it was on unless it said otherwise.
      for (const id of out.shared.order) if (id !== BASE_ID && typeof id === 'string' && typeof out.shared.packs[id]?.on !== 'boolean') out.shared.packs[id] = { ...(isObj(out.shared.packs[id]) ? out.shared.packs[id] : {}), on: true };
    }
    out.installed = {};
    for (const [id, rec] of Object.entries(isObj(disk.installed) ? disk.installed : {})) {
      if (!isObj(rec)) continue;
      const b = await body(rec);
      out.installed[id] = b ? { ...rec, ...b } : rec;
    }
    out.removed = [];
    for (const r of Array.isArray(disk.removed) ? disk.removed : []) {
      if (!isObj(r)) continue;
      const slim = isObj(r.installed) ? r.installed : { fingerprint: r.fingerprint, source: r.source, added: r.added };
      const rest = Object.fromEntries(Object.entries(r).filter(([k]) => !['fingerprint', 'source', 'added', 'installed'].includes(k)));
      const b = await body(slim);
      out.removed.push({ ...rest, installed: b ? { ...slim, ...b } : slim });
    }
    const { list, user, rest } = appFileParts(mineFile);
    out.apps = Object.keys(list).length ? { [app]: list } : {};
    out.user = isObj(user) ? user : { settings: {}, layout: {} };
    delete out.appRest;
    if (Object.keys(rest).length) out.appRest = rest;
    return out;
  },
  /** What to write: { state, app (JSON texts), files: { fingerprint: zip bytes } the folder
      lacks, keep: [every fingerprint the lists name] }. have: fingerprints already there;
      arrived: { fingerprint: bytes } packs as they arrived, written as they are, and given each time: a file
      nobody named for a while may be gone from the folder since. */
  write(state, { app = 'still', have = new Set(), arrived = {} } = {}) {
    const files = {}, keep = new Set();
    const slim = (rec) => {
      if (!isObj(rec)) return null;
      const fp = rec.fingerprint;
      if (typeof fp === 'string') keep.add(fp);
      if (isObj(rec.files) && typeof fp === 'string' && (!have.has(fp) || arrived[fp]) && !files[fp]) {
        files[fp] = arrived[fp] || writeZip(Object.fromEntries(Object.entries(rec.files).map(([p, s]) => [p, b64.to(s)])));
      }
      return Object.fromEntries(Object.entries(rec).filter(([k]) => k !== 'manifest' && k !== 'files'));
    };
    const shared = {};
    for (const [k, v] of Object.entries(state || {})) if (!['apps', 'user', 'installed', 'removed', 'appRest'].includes(k)) shared[k] = v;
    shared.v = 1;
    shared.installed = Object.fromEntries(Object.entries(state?.installed || {}).map(([id, r]) => [id, slim(r)]).filter(([, r]) => r));
    shared.removed = (state?.removed || []).filter(isObj).map((r) => ({ ...r, installed: slim(r.installed) || {} }));
    const mineFile = { ...(isObj(state?.appRest) ? state.appRest : {}), v: 1, list: state?.apps?.[app] || { follow: true }, user: state?.user || { settings: {}, layout: {} } };
    return { state: `${JSON.stringify(shared, null, 1)}\n`, app: `${JSON.stringify(mineFile, null, 1)}\n`, files, keep: [...keep] };
  },
});

/* --------------------------------------------------------------- engine
   createPacks({ app, appName, form, input, contract, store, root, lang, labels })
   input: 'desktop' in a desktop app whose window may take the phone's layout: its mouse and
   keys keep the gestures the contract offers for the desktop.
   The one object an app talks to. See COMPONENTS.md, Packs. lang picks
   the engine's words (PACK_TEXT); labels changes any of them. */
export function createPacks({
  app = 'still', appName = 'this app', form = 'desktop', input = null, contract = {}, store = memoryStore(),
  root = typeof document !== 'undefined' ? document : null, lang = 'en', labels = {}, autoApply = true,
  approvals: approvalStore = typeof localStorage !== 'undefined' ? localStore('still-packs-approvals') : memoryStore(),
} = {}) {
  const C = normaliseContract(contract);
  const W = packWords(lang, labels);
  const ctx = { app, appName, contract, words: W, lang };
  const here = { ...ctx, installed: true }; // for packs this computer has already
  const still = validatePack(STILL_PACK, new Map(), { ...ctx, builtin: true }).pack;
  const base = validatePack(BASE_PACK, new Map(), { ...ctx, builtin: true }).pack;
  const listeners = new Set();
  let state = null;
  let bodies = new Map(); // id -> { pack, files: Map, dropped, notes, fingerprint, code (codePrint, once checked) }
  // Packs this engine cannot read or check (a file gone, a newer format):
  // kept in the list exactly as they are, never shown, never dropped.
  let unread = new Set();
  const gone = new Map(); // id -> the body Undo brings back
  function take(next) {
    state = next || {};
    state.v = 1;
    state.shared ||= { order: [BASE_ID], packs: {} };
    state.apps ||= {};
    state.installed ||= {};
    state.removed ||= [];
    const before = bodies;
    state.user ||= {};
    state.user.settings ||= {};
    state.user.layout ||= {};
    bodies = new Map();
    unread = new Set();
    for (const [id, rec] of Object.entries(state.installed)) {
      try {
        const files = new Map(Object.entries(rec.files || {}).map(([p, s]) => [p, b64.to(s)]));
        // The very bytes this page has checked already: nothing to prove again. Else every
        // word another app writes in the list would stop a running module for a moment.
        const was = before.get(id);
        if (was?.checked && was.fingerprint === rec.fingerprint && sameFiles(was.files, files)) { bodies.set(id, was); continue; }
        const v = validatePack(rec.manifest, files, here);
        const body = { ...v, files, fingerprint: rec.fingerprint, code: null, checked: false };
        bodies.set(id, body);
        verify(id, body, rec.manifest);
      } catch { unread.add(id); }
    }
  }
  // A stored fingerprint is only a claim: modules stay off until the files
  // themselves hash to it. Files that do not are treated as changed code.
  function verify(id, body, manifest) {
    // The page's own checks ran when it was added; after a start they run again.
    const n = body.dropped.length;
    deepChecks(body, body.files).then(() => { if (bodies.get(id) === body && body.dropped.length > n) emit('checked', id); });
    Promise.all([fingerprint(body.files), codePrint(manifest, body.files)]).then(([fp, code]) => {
      if (bodies.get(id) !== body) return;
      body.checked = true;
      body.code = code;
      if (fp !== body.fingerprint) body.fingerprint = fp;
      codes.set(fp, code);
      if (body.pack.modules?.length) emit('modules', id);
      keepYes(id);
    }, () => { if (bodies.get(id) === body) body.checked = false; });
  }
  // A yes holds for one code print. Where it holds, its record is kept up to date (the whole pack's
  // fingerprint, and no mark of an older kit), so older apps on this computer find their yes in it too.
  // Where it does not, the record stays as it is: the next sheet shows what is new against it, and no
  // app takes a yes back because it does not know the files another one said it for.
  const codes = new Map(); // whole fingerprint -> code print, of every pack seen in this session
  const kept = new Map(); // id -> how often its record was written anew: a shell that drops a field is not asked for ever
  const recordOld = (id) => { const r = approvals.packs[id], b = bodies.get(id); return approvedHere(id) && (r.fingerprint !== b.fingerprint || r.code !== b.code || !!r.revoked) && (kept.get(id) || 0) < 8; };
  function recordAnew(id) {
    if (!recordOld(id)) return;
    const r = approvals.packs[id], b = bodies.get(id);
    kept.set(id, (kept.get(id) || 0) + 1);
    const { revoked, ...rest } = r;
    approvals.packs[id] = { ...rest, fingerprint: b.fingerprint, code: b.code };
    saveApprovals();
  }
  // By itself the engine looks at the file first: a yes somebody just took back in another app must not come back.
  function keepYes(id) {
    if (!recordOld(id)) return;
    if (approvalStore.refresh) Promise.resolve(approvalStore.refresh()).catch(() => {}).then(() => recordAnew(id));
    else recordAnew(id);
  }
  take(store.load());
  // Modules (phase 2): this device's approvals (packs/approvals.json, never
  // synced), modules that stopped in this session.
  let approvals = StillModules.approvalsOf(approvalStore.load());
  const stopped = new Map(); // id -> Map(slot -> why)
  const saveApprovals = () => { approvalStore.save(approvals); };
  const modulesOn = (id) => bodies.get(id)?.checked === true && StillModules.approvedFor(approvals, id, bodies.get(id), (fp) => codes.get(fp));
  // Approved here for this very code, whether or not the modules part is on.
  const approvedHere = (id) => bodies.get(id)?.checked === true && StillModules.yesFor(approvals.packs[id], bodies.get(id), (fp) => codes.get(fp));
  // There is a yes here, but for other code than the pack has now.
  const otherCode = (id) => !!approvals.packs[id] && bodies.get(id)?.checked === true && !approvedHere(id);
  // Another app on this computer changed approvals.json.
  const heard = (raw) => { approvals = StillModules.approvalsOf(raw); emit('modules'); for (const id of Object.keys(approvals.packs)) recordAnew(id); };
  approvalStore.changed?.(heard);
  let resolved = null, form_ = form, fontFamily = null, fontFaces = [], fontText = { now: [], list: [] }, styleEl = null;
  const save = () => store.save(state);
  const mine = () => state.apps[app] ||= { follow: true };
  const list = () => (mine().follow ? state.shared : mine());
  const known = (id) => id === BASE_ID || bodies.has(id);
  // A list has only the packs it was told about: switched on or off in it.
  // Every other pack on this computer (another app's own list, another device)
  // is available() here, never on by itself.
  const told = (id) => id === BASE_ID || typeof list().packs?.[id]?.on === 'boolean';
  // The list as kept (unread packs hold their places) and as shown.
  const stored = () => {
    const out = (list().order || []).filter((id, i, a) => ((known(id) && told(id)) || unread.has(id)) && a.indexOf(id) === i);
    for (const id of [...bodies.keys(), BASE_ID]) if (told(id) && !out.includes(id)) out.push(id);
    return out;
  };
  const order = () => stored().filter(known);
  const toTop = (id) => { list().order = [id, ...stored().filter((x) => x !== id)]; };
  // Only what was set is kept; the rest reads as its default. A default
  // written down would count as a change and win over another app's real
  // one when the two merge.
  const entry = (id) => {
    const e = list().packs?.[id] || {};
    return { ...e, on: e.on === true, parts: e.parts || {}, options: e.options || {} };
  };
  const entryW = (id) => {
    const L = list();
    L.packs ||= {};
    const e = L.packs[id] ||= {};
    e.parts ||= {};
    e.options ||= {};
    return e;
  };
  /* ----- the looks Still brings along are one at a time, like the theme: one that comes on takes the place of the one
     before. Two devices, or two apps in the same breath, may each have put one on: then the top one counts, the others
     rest until somebody chooses, and nothing is written for that. */
  const isTheme = (id) => id.startsWith(THEME_ID);
  const themesOn = () => order().filter((id) => isTheme(id) && entry(id).on);
  const isOn = (id) => entry(id).on && (!isTheme(id) || themesOn()[0] === id);
  /** Every other look in a list goes off; gives back which. */
  const alone = (id, L = list()) => {
    const others = isTheme(id) ? Object.entries(L.packs || {}).filter(([x, e]) => x !== id && isTheme(x) && e?.on === true) : [];
    for (const [, e] of others) e.on = false;
    return others.map(([x]) => x);
  };
  /** A look comes on: where the one that was on is, at the top when none was. Gives back which went off, null when it was on already, alone. */
  function wear(id) {
    const on = themesOn();
    if (on[0] === id && on.length === 1) return null;
    if (on[0] !== id) {
      const rest = stored().filter((x) => x !== id);
      rest.splice(on.length ? rest.indexOf(on[0]) : 0, 0, id);
      list().order = rest;
    }
    Object.assign(entryW(id), { on: true, asked: true });
    return alone(id);
  }
  const packOf = (id) => (id === BASE_ID ? base : id === STILL_ID ? still : bodies.get(id)?.pack);
  const userPack = () => {
    const values = {};
    for (const [k, v] of Object.entries(state.user.settings || {})) if (own(C.settings, k) && !fits(C.settings[k], v).why) values[k] = v;
    const lay = state.user.layout?.[form_];
    return { id: 'user', builtin: false, options: [], look: [], images: [], sounds: [], modules: [],
      gestures: [], settings: [{ values }], layouts: lay ? [{ layout: lay.layout, options: lay.options || {} }] : [] };
  };
  const stack = () => [
    { pack: userPack(), on: true, user: true, arrange: state.user.arrange?.[form_], gestures: state.user.gestures },
    ...order().map((id) => { const e = entry(id); return { pack: packOf(id), on: isOn(id), parts: e.parts, options: e.options }; }),
    { pack: still, on: true },
  ];
  const resolveNow = () => resolveStack(stack(), { app, form: form_, input, contract, words: W });

  let edition = 0;
  function emit(kind, id) {
    const before = resolved;
    resolved = resolveNow();
    const changed = [];
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    if (!before || !same(before.look, resolved.look)) changed.push('look');
    if (!before || !same(before.layout, resolved.layout)) changed.push('layout');
    if (!before || !same(before.settings, resolved.settings)) changed.push('settings');
    if (!before || !same(before.gestures, resolved.gestures)) changed.push('gestures');
    if (!before || !same(before.images, resolved.images) || !same(before.backgrounds, resolved.backgrounds)) changed.push('images');
    if (!before || !same(before.sounds, resolved.sounds)) changed.push('sounds');
    // A new version may keep its file names and bring other pictures, sounds or letters in them.
    if (['update', 'restore', 'outside'].includes(kind)) {
      edition++;
      for (const part of ['look', 'images', 'sounds']) if (!changed.includes(part)) changed.push(part);
    }
    if (kind !== 'option' && kind !== 'start') changed.push('list');
    if (kind === 'option') changed.push('options');
    if (kind !== 'option' && kind !== 'part' && kind !== 'user') changed.push('modules');
    if (autoApply && changed.includes('look')) api.apply();
    const detail = { kind, id, changed };
    for (const fn of listeners) { try { fn(detail); } catch (e) { console.error(e); } }
    root?.dispatchEvent?.(new CustomEvent('still-packs', { detail }));
  }
  const commit = (kind, id) => { save(); emit(kind, id); };

  async function readInput(input) {
    // A zip (File, Blob, ArrayBuffer, bytes), a folder ({ files } or a Map
    // or a FileList with relative paths) or a manifest object.
    if (input instanceof Map) return new Map([...input].map(([k, v]) => [k, typeof v === 'string' ? new TextEncoder().encode(v) : new Uint8Array(v)]));
    if (typeof FileList !== 'undefined' && input instanceof FileList) {
      const m = new Map();
      fitsLimit([...input].reduce((n, f) => n + f.size, 0));
      for (const f of input) m.set(f.webkitRelativePath || f.name, new Uint8Array(await f.arrayBuffer()));
      return m;
    }
    if (isObj(input) && isObj(input.files)) return readInput(new Map(Object.entries(input.files)));
    if (isObj(input) && own(input, 'format')) return new Map([['still-pack.json', new TextEncoder().encode(JSON.stringify(input))]]);
    if (typeof Blob !== 'undefined' && input instanceof Blob) {
      fitsLimit(input.size);
      const bytes = new Uint8Array(await input.arrayBuffer());
      return /\.json$/i.test(input.name || '') ? new Map([['still-pack.json', bytes]]) : readZip(bytes);
    }
    if (input instanceof ArrayBuffer || ArrayBuffer.isView(input)) {
      fitsLimit(input.byteLength);
      return readZip(input instanceof ArrayBuffer ? new Uint8Array(input) : new Uint8Array(input.buffer, input.byteOffset, input.byteLength));
    }
    refuse('notPack');
  }
  async function deepChecks(v, files) {
    // What only a page can check: the letters of a woff2 font.
    if (typeof document === 'undefined') return;
    for (const e of v.pack.look) for (const k of e.type?.unchecked || []) {
      if (!e.type[k]) continue;
      const covers = await pageFontCovers(files.get(e.type[k])).catch(() => null);
      if (!covers) { delete e.type[k]; if (k === 'font') delete e.type.fontBold; v.dropped.push({ where: `look.type.${k}`, reason: covers === null ? W.fontUnread : W.fontLetters(null), ...leftOutWords(`look.type.${k}`, covers === null ? 'read' : 'letters', { C, W, lang }) }); }
    }
    for (const e of v.pack.look) if (e.type) delete e.type.unchecked;
  }

  /** "Look, Sounds (off) and 2 options": what a pack brings to this app, as it is laid out now. Sounds are off until the person turns them on. */
  const summaryOf = (v, code = true) => summarise(v.pack, v.dropped, app, W, code, form_, !!(list().packs[v.pack.id]?.parts?.sounds ?? PART_ON.sounds));

  const api = {
    app, appName, lang, contract: C,
    /** The engine's words in this app's language (packWords). */
    words: W,
    get form() { return form_; },
    /** What the person holds: phone (fingers) or desktop (a mouse and keys), also where the window took the phone's layout. */
    get input() { return input || form_; },
    /** phone or desktop: follows the layout the app is in. */
    setForm(f) { if (f !== form_ && (f === 'phone' || f === 'desktop')) { form_ = f; emit('form'); } },
    get resolved() { return resolved; },
    /** Grows whenever the packs' files may be others under the same names: whoever keeps a drawing keeps this with it. */
    get edition() { return edition; },

    /** The list as the Packs page shows it, top first, Still last. */
    list() {
      const rows = order().map(rowOf);
      rows.push({ id: STILL_ID, name: still.name, description: text(still.description, lang), builtin: true, on: true, canRemove: false, canMove: false, parts: [], usedHere: true, options: [], left: [], notes: [], swatches: [] });
      return rows;
    },
    /** Packs on this computer this list was never told about: rows like list(), all off.
        setOn(id, true) takes one into the list, at the top. */
    available: () => [...bodies.keys()].filter((id) => !told(id)).map((id) => ({ ...rowOf(id), available: true, canMove: false, canRemove: false })),
    /** One pack's row, from the list or from what is available; null when it is not here. */
    row: (id) => (id === BASE_ID || bodies.has(id) ? { ...rowOf(id), ...(told(id) ? {} : { available: true, canMove: false, canRemove: false }) } : null),
    /** "Ember, Calm and Still": what is on, for the Packs row's note. */
    describe() { return andList([...order().filter((id) => isOn(id) && partsHere(packOf(id), app, form_, input).length).map((id) => packOf(id).name), still.name], W.and); },

    /** Adds a pack (or a newer version of one): { ok, id, name, on, undo, ... } or { ok: false, reason }.
        when(): asked once it is read and checked, right before it counts. False: nobody wants it any more,
        and nothing changes ({ ok: false, late: true }). */
    async add(input, { source = 'file', when } = {}) {
      try {
        const files = normaliseFiles(await readInput(input));
        let manifest;
        try { manifest = JSON.parse(new TextDecoder().decode(files.get('still-pack.json'))); } catch { refuse('badJson'); }
        const v = validatePack(manifest, files, ctx);
        await deepChecks(v, files);
        const fp = await fingerprint(files), code = await codePrint(manifest, files);
        if (when && !when()) return { ok: false, late: true };
        const id = v.pack.id, was = bodies.has(id), same = was && bodies.get(id).fingerprint === fp;
        codes.set(fp, code);
        stopped.delete(id);
        bodies.set(id, { ...v, files, fingerprint: fp, code, checked: true });
        keepYes(id);
        unread.delete(id);
        const keep = state.installed[id]?.added;
        state.installed[id] = { manifest, files: Object.fromEntries([...files].filter(([p]) => p !== 'still-pack.json').map(([p, d]) => [p, b64.from(d)])), fingerprint: fp, source, added: keep || Date.now() };
        state.installed[id].files['still-pack.json'] = b64.from(files.get('still-pack.json'));
        state.removed = state.removed.filter((r) => r.id !== id);
        // New to this list: at the top. (It may be on this computer for another app.)
        const fresh = !told(id);
        const e = entryW(id);
        const before = clone(e);
        // Option values carry over by key; a changed type goes back to its default.
        for (const k of Object.keys(e.options)) {
          const o = v.pack.options.find((x) => x.key === k);
          if (!o || fits(specOfOption(o), e.options[k]).why) delete e.options[k];
        }
        // A pack with required options waits for its small sheet: it turns
        // on when the page calls setOn(id, true) after Continue.
        const required = optionsOf(id).filter((o) => o.required).map((o) => o.key);
        const on = !(required.length && !e.asked), rested = (on && isTheme(id) && wear(id)) || [];
        e.on = on;
        if (e.on) e.asked = true;
        if (fresh && !(on && isTheme(id))) toTop(id);
        commit(was && !fresh ? 'update' : 'add', id);
        // Undo: gone again, or, when it was here for another list, out of this one. The look it took the place of is back, unless another one is on since.
        const undo = () => {
          if (was && !fresh) return;
          if (rested.length && isOn(id)) for (const x of rested) if (told(x)) entryW(x).on = true;
          if (!was) { api.remove(id); return; }
          list().packs[id] = before;
          commit('on', id);
        };
        return { ok: true, id, name: v.pack.name, undo, same, updated: was && !fresh, on: e.on, summary: summaryOf(v), summaryNoCode: summaryOf(v, false), left: v.dropped, elsewhere: v.elsewhere, notes: v.notes, required: e.on ? [] : required, fingerprint: fp, code: v.pack.modules.length ? code : null, modules: v.pack.modules.length > 0, revoked: otherCode(id) };
      } catch (err) {
        if (err instanceof PackError) return { ok: false, reason: err.say(W) };
        throw err;
      }
    },
    /** What a pack is before it is added, for the review sheet: { ok, id, name,
        version, author, description, modules: [{ slot, hosts }], fingerprint,
        summary, left } or { ok: false, reason }. Nothing is kept. */
    async inspect(input) {
      try {
        const files = normaliseFiles(await readInput(input));
        let manifest;
        try { manifest = JSON.parse(new TextDecoder().decode(files.get('still-pack.json'))); } catch { refuse('badJson'); }
        const v = validatePack(manifest, files, ctx);
        const modules = placesOf(v.pack).map((m) => ({ slot: m.slot, hosts: m.hosts, ...(m.wasm ? { wasm: true } : {}) }));
        return { ok: true, id: v.pack.id, name: v.pack.name, version: v.pack.version, author: v.pack.author, description: text(v.pack.description, lang),
          modules, fingerprint: await fingerprint(files), code: await codePrint(manifest, files), summary: summaryOf(v), left: v.dropped, installed: bodies.get(v.pack.id)?.pack.version || null };
      } catch (err) {
        if (err instanceof PackError) return { ok: false, reason: err.say(W) };
        throw err;
      }
    },
    /** Remove at once; Undo for ten minutes (undo() or restore(id)). */
    remove(id) {
      if (!bodies.has(id)) return { undo() {} };
      const lists = {};
      for (const [a, L] of [['shared', state.shared], ...Object.entries(state.apps).filter(([, x]) => x.order)]) { const s = snapshot(L, id); if (s) lists[a] = s; }
      state.removed.push({ id, at: Date.now(), installed: state.installed[id], lists, name: bodies.get(id).pack.name });
      gone.set(id, bodies.get(id));
      delete state.installed[id];
      bodies.delete(id);
      for (const L of [state.shared, ...Object.values(state.apps)]) { if (L.order) L.order = L.order.filter((x) => x !== id); if (L.packs) delete L.packs[id]; }
      commit('remove', id);
      return { undo: () => api.restore(id) };
    },
    /** Packs removed in the last ten minutes: [{ id, name, at }]. */
    removed() {
      const now = Date.now();
      const before = state.removed.length;
      state.removed = state.removed.filter((r) => now - r.at < UNDO_MS);
      if (state.removed.length !== before) save();
      return state.removed.map(({ id, name, at }) => ({ id, name, at }));
    },
    restore(id) {
      const r = state.removed.find((x) => x.id === id);
      if (!r) return false;
      let v, files;
      try {
        files = new Map(Object.entries(r.installed.files).map(([p, s]) => [p, b64.to(s)]));
        v = validatePack(r.installed.manifest, files, here);
        // What the page found out about these files still holds: the same parts, the same count.
        const old = gone.get(id);
        if (old?.fingerprint === r.installed.fingerprint) v = { pack: old.pack, dropped: old.dropped, elsewhere: old.elsewhere, notes: old.notes };
      } catch { return false; }
      state.removed = state.removed.filter((x) => x !== r);
      state.installed[id] = r.installed;
      const body = { ...v, files, fingerprint: r.installed.fingerprint, code: null, checked: false };
      bodies.set(id, body);
      verify(id, body, r.installed.manifest);
      unread.delete(id);
      for (const [name, snap] of Object.entries(r.lists)) {
        const L = name === 'shared' ? state.shared : state.apps[name];
        if (!L || !isObj(snap?.entry)) continue;
        L.order = (L.order || []).filter((x) => x !== id);
        L.order.splice(Math.min(snap.index, L.order.length), 0, id);
        (L.packs ||= {})[id] = snap.entry;
        if (snap.entry.on === true) alone(id, L);
      }
      commit('restore', id);
      return true;
    },
    /** Move a pack to a place in the list (0 is the top). Still stays last. */
    move(id, index) {
      const ord = order();
      const from = ord.indexOf(id);
      if (from < 0) return;
      const to = Math.max(0, Math.min(ord.length - 1, index));
      if (to === from) return;
      const next = [...ord];
      next.splice(from, 1);
      next.splice(to, 0, id);
      // Unread packs keep their places; the ones shown move around them.
      let i = 0;
      const kept = stored();
      list().order = kept.map((x) => (known(x) ? next[i++] : x));
      commit('order', id);
    },
    setOn(id, on) {
      if (!known(id)) return undefined;
      const fresh = !told(id);
      if (fresh && !on) return { ok: true };
      const e = entryW(id); e.on = !!on; if (on) { e.asked = true; alone(id); }
      if (fresh) toTop(id);
      commit('on', id);
      return { ok: true };
    },
    /** One of the looks Still brings along (THEME_ID) comes on in the place of the one that is on, at the top when none
        is; '' takes that one off. In one go: one save, one event, and nothing at all when nothing changes. */
    wearTheme(id) {
      if (id && !(known(id) && isTheme(id))) return;
      const off = id ? wear(id) : themesOn();
      if (!off || (!id && !off.length)) return;
      if (!id) for (const x of off) entryW(x).on = false;
      commit('on', id || off[0]);
    },
    /** Packs another device sent (sync marks them arrived) that are on and whose code has a place
        in this app but no yes on this device yet. Only the code waits: the rest of the pack counts at once. */
    codeWaits: () => order().filter((id) => state.installed[id]?.arrived === true && isOn(id) && bodies.get(id)?.checked === true && codeHere(id) && !approvedHere(id)),
    setPart(id, part, on) {
      if (!known(id) || !PARTS.includes(part)) return undefined;
      if (part === 'modules') {
        // Per device, never in the list (it syncs): approvals.json.
        const r = approvals.packs[id];
        if (on && !approvedHere(id)) return { review: true };
        if (!r) return { ok: true };
        r.off = !on;
        saveApprovals();
        if (on) stopped.delete(id);
        commit('modules', id);
        return { ok: true };
      }
      entryW(id).parts[part] = !!on;
      commit('part', id);
      return { ok: true };
    },

    /* ----- modules (phase 2): plans/PACK-FORMAT.md, Packs with modules */
    /** The app's slots (contracts/slots.json): Map id -> slot. */
    slots: C.slots,
    /** What the review sheet shows before a pack's modules may run: { id, name,
        author, version, description, fingerprint (codePrint: what a yes stands for), modules: [{ slot, hosts, wasm, sees }],
        hosts, new: { slots, hosts, first }, approved } or null. */
    review(id) {
      const b = bodies.get(id);
      if (!b || !b.pack.modules.length) return null;
      const p = b.pack;
      return {
        id, name: p.name, author: p.author, version: p.version, description: text(p.description, lang), fingerprint: b.code,
        // sees: what the slot shows the module, in the app's own plain words (contracts/slots.json).
        // title: what the app calls it; adds: the app has nothing of its own there; shows: where, when it is not in this form.
        // One line for a place, also when the desktop and the phone have a module each.
        modules: placesOf(p).map((m) => ({ slot: m.slot, title: StillModules.slotTitle(C.slots, m.slot, W, lang), adds: C.slots.get(m.slot)?.adds === true, hosts: m.hosts, wasm: m.wasm, sees: C.slots.has(m.slot) ? text(C.slots.get(m.slot).sees, lang) || null : null, shows: placeElsewhere(p, m.slot) })),
        hosts: [...new Set(p.modules.flatMap((m) => m.hosts))],
        new: StillModules.newSince(approvals.packs[id], p.modules), approved: modulesOn(id),
      };
    },
    /** Its code has a place in this app and was not allowed on this device yet: the page asks, right after adding. */
    asks: (id) => codeHere(id) && !approvedHere(id),
    /** The person's own Turn on, on this device: the modules may run, for this code only.
        shown: the fingerprint of what the question showed (review(id).fingerprint). When the pack
        has changed since, nobody saw what is here now: false, and the app asks again. */
    approve(id, shown) {
      const b = bodies.get(id);
      if (!b || !b.pack.modules.length || !b.checked || shown !== b.code) return false;
      approvals.packs[id] = { fingerprint: b.fingerprint, code: b.code, at: Date.now(), slots: [...new Set(b.pack.modules.map((m) => m.slot))], hosts: [...new Set(b.pack.modules.flatMap((m) => m.hosts))] };
      saveApprovals();
      kept.delete(id);
      stopped.delete(id);
      commit('modules', id);
      return true;
    },
    /** Forget this device's approval: the modules stop and ask again. */
    revoke(id) {
      if (!approvals.packs[id]) return;
      delete approvals.packs[id];
      saveApprovals();
      commit('modules', id);
    },
    approved: (id) => modulesOn(id),
    /** approvals.json as it should be written ({ v: 1, packs }). */
    approvals: () => clone(approvals),
    /** Another app on this device changed approvals.json. */
    reloadApprovals(raw) { heard(clone(raw)); },
    /** Which module fills a slot now: { id, name, slot, module, fingerprint } or
        null for the app's own part. Top pack wins. */
    slotModule(slotId) {
      const slot = C.slots.get(slotId);
      if (!slot) return null;
      const layers = order().filter((id) => isOn(id) && bodies.has(id)).map((id) => ({
        id, name: packOf(id).name, modules: packOf(id).modules, approved: modulesOn(id), failed: new Set(stopped.get(id)?.keys() || []),
      }));
      const r = StillModules.resolveSlot(layers, slot, { form: form_ });
      return r ? { id: r.layer.id, name: r.layer.name, slot, module: r.module, fingerprint: bodies.get(r.layer.id).code } : null;
    },
    /** A module's files for its frame: { source, css, assets: { path: data URL }, wasm: { path: base64 } } or null. */
    moduleFiles(id, slotId) {
      const b = bodies.get(id);
      const slot = C.slots.get(slotId), m = b && slot ? StillModules.moduleFor(b.pack.modules, slot, form_) : null;
      if (!m?.web || !modulesOn(id)) return null;
      const dec = (p) => new TextDecoder().decode(b.files.get(p));
      const assets = {};
      for (const [p, d] of b.files) {
        if (!p.startsWith('modules/') || p.startsWith('modules/android/')) continue;
        if (p.endsWith('.svg')) assets[p] = `data:image/svg+xml;base64,${b64.from(d)}`;
        else if (p.endsWith('.png')) assets[p] = `data:image/png;base64,${b64.from(d)}`;
      }
      return { source: dec(m.web), css: m.css ? dec(m.css) : '', assets, wasm: Object.fromEntries(m.wasm.map((p) => [p, b64.from(b.files.get(p))])) };
    },
    /** A module stopped (threw, timed out, bad message): the default part shows,
        a quiet note says why, and it waits until the pack changes or is turned on again. */
    /** The host declared its guard: modules that waited for one may try again. */
    moduleHostReady() {
      let any = false;
      for (const m of stopped.values()) for (const [slot, why] of m) if (why?.[0] === 'whyHost') { m.delete(slot); any = true; }
      if (any) emit('modules');
      return any;
    },
    moduleStopped(id, slotId, why) {
      if (!bodies.has(id)) return;
      if (!stopped.has(id)) stopped.set(id, new Map());
      stopped.get(id).set(slotId, why);
      emit('modules', id);
    },
    /** Change an option; an impossible value is refused with a reason. */
    setOption(id, key, value) {
      const o = packOf(id)?.options.find((x) => x.key === key);
      if (!o) return { ok: false, reason: W.noOption };
      const r = fits(specOfOption(o), value, W);
      if (r.why) return { ok: false, reason: r.why };
      const opts = entryW(id).options;
      opts[key] = keptOption(o, o.type === 'list' ? value : r.ok, opts[key]);
      commit('option', id);
      return { ok: true };
    },
    resetOption(id, key) { if (!list().packs?.[id]) return; delete entryW(id).options[key]; commit('option', id); },
    options: (id) => optionsOf(id),

    /** Follow shared packs (on by default). Off: this app's own list, a copy. */
    get follow() { return mine().follow !== false; },
    set follow(on) {
      const m = mine();
      if (!!on === (m.follow !== false)) return;
      if (on) { delete m.order; delete m.packs; m.follow = true; }
      else { m.order = [...stored()]; m.packs = clone(state.shared.packs || {}); m.follow = false; }
      commit('follow');
    },

    /** Your own changes win over every pack. */
    setUserSetting(key, value) { if (value === undefined) delete state.user.settings[key]; else state.user.settings[key] = keepOwn(C.settings[key], value, state.user.settings[key]); commit('user'); },
    setUserLayout(layout, options) {
      const was = state.user.layout[form_], specs = C.layouts.find((l) => l.name === layout && l.forms.includes(form_))?.options || {};
      if (!layout) delete state.user.layout[form_];
      else state.user.layout[form_] = { layout, options: options && Object.fromEntries(Object.entries(options).map(([k, v]) => [k, keepOwn(specs[k], v, was?.layout === layout ? was.options?.[k] : null)])) };
      commit('user');
    },

    /** Your own arrangement: one option of the layout this app is in now (undefined
        takes it back). It stays yours whichever pack picks the layout. */
    setLayoutOption(key, value) {
      const mineNow = (state.user.arrange ||= {})[form_] ||= {};
      if (value === undefined) delete mineNow[key];
      else {
        const spec = layoutNow()?.options[key];
        if (!spec) return { ok: false, reason: W.noLayoutOption(appName, key) };
        const r = fits(spec, value, W);
        if (r.why) return { ok: false, reason: r.why };
        mineNow[key] = spec.type === 'list' ? keepOwn(spec, value, mineNow[key]) : r.ok;
      }
      commit('user');
      return { ok: true };
    },
    /** Your own arrangement of one option as it is kept, for an Undo that brings back all of it (setLayoutOption takes it), or undefined. */
    ownLayoutOption: (key) => clone(state.user.arrange?.[form_]?.[key]),
    /** The layout's options as rows: [{ key, type, title, line, choices | members: [{ value,
        title, required }], min, max, value, usual, from, changed }]. usual: what packs and
        Still give without your own. Only options the app gave a title. */
    arrangement() {
      const L = layoutNow();
      const rows = Object.values(L?.options || {}).filter((o) => o.title);
      if (!rows.length) return [];
      const without = resolveStack(stack().map((l) => (l.user ? { ...l, arrange: null } : l)), { app, form: form_, input, contract, words: W }).layout.options;
      return rows.map((o) => ({
        key: o.key, type: o.type, title: text(o.title, lang), line: text(o.line, lang),
        ...(o.type === 'choice' ? { choices: o.choices.map((v) => ({ value: v, title: text(o.names[v], lang) })) } : {}),
        ...(o.type === 'list' ? { members: o.members.map((v) => ({ value: v, title: text(o.names[v], lang), required: o.required.includes(v) })), max: o.max ?? null } : { min: o.min, max: o.max }),
        value: resolved.layout.options[o.key]?.value, usual: without[o.key]?.value, from: resolved.layout.options[o.key]?.from, changed: resolved.layout.options[o.key]?.from === 'user' && own(state.user.arrange?.[form_] || {}, o.key),
      }));
    },
    /** What a trigger does now: the action's name, or null (nothing, or not offered here). */
    gesture(trigger) { const v = resolved.gestures[trigger]?.value; return v && v !== 'none' ? v : null; },
    /** Your own choice for a trigger ('none' for nothing, undefined takes it back). */
    setUserGesture(trigger, action) {
      const mineNow = state.user.gestures ||= {};
      if (action === undefined) delete mineNow[trigger];
      else {
        const g = gesturesHere(C, inputForms(form_, input)).find((x) => x.trigger === trigger);
        if (!g) return { ok: false, reason: StillArrange.triggerKind(trigger) === 'never' ? W.neverTrigger : W.noGesture(appName, trigger) };
        if (!g.choices.includes(action)) return { ok: false, reason: W.notOneOf(action, g.choices) };
        mineNow[trigger] = action;
      }
      commit('user');
      return { ok: true };
    },
    /** The gestures and keys as rows: [{ trigger, title, choices: [{ value, title }], value, usual, from, changed }]. */
    gestures() {
      if (!C.gestures.length) return [];
      const without = resolveStack(stack().map((l) => (l.user ? { ...l, gestures: null } : l)), { app, form: form_, input, contract, words: W }).gestures;
      return gesturesHere(C, inputForms(form_, input)).map((g) => ({
        trigger: g.trigger, title: g.title ? text(g.title, lang) : StillArrange.triggerTitle(g.trigger, lang),
        choices: g.choices.map((a) => ({ value: a, title: a === 'none' ? text(StillArrange.PLACES.none, lang) : text(C.actions.get(a).title, lang) })),
        value: resolved.gestures[g.trigger].value, usual: without[g.trigger].value, from: resolved.gestures[g.trigger].from, changed: resolved.gestures[g.trigger].from === 'user',
      }));
    },
    /** An action in the person's words, for a hint under the finger or a tooltip. */
    actionTitle: (name) => text(C.actions.get(name)?.title, lang),

    layout: () => ({ name: resolved.layout.name, from: resolved.layout.from, options: Object.fromEntries(Object.entries(resolved.layout.options).map(([k, v]) => [k, v.value])) }),
    setting: (key) => resolved.settings[key]?.value,
    settings: () => Object.fromEntries(Object.entries(resolved.settings).map(([k, v]) => [k, v.value])),
    /** { svg } for SVG names, { blob, type } for pictures (saved again first in a page), or null. */
    async image(name) {
      const r = resolved.images[name];
      if (!r) return null;
      if (r.svg) return { svg: r.svg, from: r.from };
      const bytes = bodies.get(r.from)?.files.get(r.path);
      if (!bytes) return null;
      return { ...(await savedAgain(bytes, r.picture)), from: r.from };
    },
    /** The picture behind a page (background/<place>) in one theme: { blob, type, w, h, from }
        or null. In OLED only when a pack brings one for OLED. */
    async background(place, context) {
      const r = resolved.backgrounds[place]?.[context];
      const bytes = r && bodies.get(r.from)?.files.get(r.path);
      return bytes ? { ...(await savedAgain(bytes, r.picture)), w: r.w, h: r.h, from: r.from } : null;
    },
    /** How much canvas goes over that picture (scrimFor). */
    scrim: (context, pixels) => scrimFor(resolved.look, context, pixels),
    mutedOnPicture: (context) => mutedOnPicture(resolved.look, context),
    async sound(moment) {
      const r = resolved.sounds[moment];
      const bytes = r && bodies.get(r.from)?.files.get(r.path);
      return bytes ? { blob: new Blob([bytes], { type: r.path.endsWith('.opus') ? 'audio/ogg; codecs=opus' : 'audio/ogg' }), from: r.from } : null;
    },
    /** The font of the pack in use, as faces: [{ family, weight, path, bytes }]; empty for Inter. One file is one weight, a second may be the bold one. */
    fonts() {
      const { font, fontBold } = resolved.look.type;
      const one = (f, weight) => { const bytes = f && f.value !== 'inter' ? bodies.get(f.from)?.files.get(f.value) : null; return bytes ? [{ family: `Still Pack ${f.from}`, weight, path: f.value, bytes }] : []; };
      const bold = one(fontBold, '560 900');
      return [...one(font, bold.length ? '100 559' : '400'), ...bold];
    },
    /** The same with each file as base64, for a module's sealed frame, which loads nothing by itself: [{ family, faces: [{ weight, src }] }]. */
    fontData() {
      const now = api.fonts();
      // The same list as long as it is the same font: asked with every change of a colour.
      if (fontText.now.length !== now.length || now.some((f, i) => f.bytes !== fontText.now[i].bytes || f.family !== fontText.now[i].family)) {
        fontText = { now, list: now.length ? [{ family: now[0].family, faces: now.map((f) => ({ weight: f.weight, src: b64.from(f.bytes) })) }] : [] };
      }
      return fontText.list;
    },
    look: () => resolved.look,
    script: () => lookForScript(resolved.look),
    css: () => lookCss(resolved.look, { font: fontFamily }),

    /** Writes the look onto the page as CSS variables per theme context. */
    apply() {
      const docu = root?.ownerDocument || root;
      if (!docu?.head) return;
      const now = typeof FontFace === 'function' ? api.fonts() : [];
      if (now.length !== fontFaces.length || now.some((f, i) => f.family !== fontFamily || f.bytes !== fontFaces[i].bytes)) {
        for (const { face } of fontFaces) docu.fonts.delete(face);
        fontFaces = now.map((f) => ({ bytes: f.bytes, face: new FontFace(f.family, f.bytes, { weight: f.weight }) }));
        for (const { face } of fontFaces) { docu.fonts.add(face); face.load().catch(() => {}); }
      }
      fontFamily = now[0]?.family || null;
      styleEl ||= docu.getElementById('still-packs') || Object.assign(docu.createElement('style'), { id: 'still-packs' });
      styleEl.textContent = `/* Still packs: ${api.describe()}. */\n${api.css()}\n`;
      if (styleEl.parentNode !== docu.head || docu.head.lastElementChild !== styleEl) docu.head.append(styleEl);
    },
    /** The pack as a .stillpack (zip) to share. */
    exportPack(id) {
      const b = bodies.get(id);
      return b ? writeZip(Object.fromEntries(b.files)) : null;
    },
    on(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    /** Takes a new state as a whole (another app changed the folder, or a
        save merged their changes in), and tells every listener. */
    reload(next) { take(clone(next)); emit('outside'); },
    /** Ids kept as they are because this engine cannot read them. */
    unread: () => [...unread],
  };

  /** A person's own value as it is kept: of a list also what they hid, so a part that comes later is told from it. */
  function keepOwn(spec, value, was) { return spec?.type === 'list' && Array.isArray(value) ? StillArrange.keepList(spec, value, was) : value; }
  /** Base in the words of this app: "The layout you know from other music apps, in Still's look". */
  function likeHere() {
    const like = text(C.layouts.find((x) => x.name === 'base' && x.forms.includes(form_))?.like, lang);
    return like && W.baseLike(like);
  }
  function layoutNow() { return C.layouts.find((x) => x.name === resolved.layout.name && x.forms.includes(form_)); }
  function rowOf(id) {
    const p = packOf(id), e = entry(id), body = bodies.get(id);
    const has = partsHere(p, app, null);
    return {
      id, name: p.name, version: p.version, author: p.author, description: (id === BASE_ID && likeHere()) || text(p.description, lang),
      builtin: p.builtin, on: isOn(id), asked: !!e.asked || !p.options.some((o) => o.required), canRemove: !p.builtin, canMove: true,
      parts: has.map((part) => ({ part, title: W.part[part], on: part === 'modules' ? modulesOn(id) : e.parts[part] ?? PART_ON[part] })),
      usedHere: has.length > 0,
      options: optionsOf(id),
      left: body ? body.dropped : [],
      notes: [...(body?.notes || []), ...noteLines(id), ...moduleNotes(id)],
      summary: body ? summaryOf(body) : '',
      fingerprint: body?.fingerprint || null,
      code: body?.pack.modules.length ? body.code : null,
      swatches: swatchesOf(p),
    };
  }
  // How a list had a pack, for Undo; null when it was never told about it.
  function snapshot(L, id) { return isObj(L.packs?.[id]) ? { index: Math.max(0, (L.order || []).indexOf(id)), entry: clone(L.packs[id]) } : null; }
  function optionsOf(id) {
    const p = packOf(id), e = entry(id);
    if (!p) return [];
    const notes = noteMap(id);
    return p.options
      .filter((o) => optionHere(o, app, form_))
      .map((o) => ({ ...o, title: text(o.title, lang), line: text(o.line, lang), choices: o.choices?.map((c) => ({ value: c.value, title: text(c.title, lang) })), ...(o.type === 'list' ? { members: o.members.map((c) => ({ value: c.value, title: text(c.title, lang), required: o.keep.includes(c.value) })), keep: undefined } : {}), value: own(e.options, o.key) ? givenOption(o, e.options[o.key]) : o.default, changed: own(e.options, o.key), note: notes.get(o.key) || null }))
      .sort((a, b) => (b.required - a.required));
  }
  // A colour an option sets that fell through: "Too faint on dark, using Still's colour".
  function noteMap(id) {
    const p = packOf(id), out = new Map();
    const now = typeof document !== 'undefined' ? document.documentElement.dataset.stillTheme : null;
    const ns = [...(resolved?.notes?.[id] || [])].sort((a, b) => (b.context === now) - (a.context === now));
    for (const n of ns) {
      for (const e of [...p.look].reverse()) for (const cx of [n.context, n.context === 'oled' ? 'dark' : null]) {
        const raw = cx && e.colors?.[cx]?.[n.key];
        if (isObj(raw) && raw.option && !out.has(raw.option)) {
          const winner = resolved.look.colors[n.context][n.key].from;
          out.set(raw.option, W.fell(n, winner === STILL_ID ? { still: true } : { name: packOf(winner)?.name }));
        }
      }
    }
    return out;
  }
  /** The places a pack's code is for, each once: { slot, hosts, wasm }. */
  const placesOf = (p) => [...new Set(p.modules.map((m) => m.slot))].map((slot) => { const its = p.modules.filter((m) => m.slot === slot); return { slot, hosts: [...new Set(its.flatMap((m) => m.hosts))], wasm: its.some((m) => m.wasm.length > 0) }; });
  const slotNamed = (slot) => W.slotQuote(StillModules.slotTitle(C.slots, slot, W, lang));
  /** This app has a place for some of its code, in the version it was made for. */
  const codeHere = (id) => !!bodies.get(id)?.pack.modules.some((m) => m.web && C.slots.get(m.slot)?.version === m.contract);
  /** Where a pack's code for a place shows when none of it shows here, or null. */
  const placeElsewhere = (p, slot) => { const all = p.modules.filter((m) => m.slot === slot).map((m) => StillModules.slotElsewhere(C.slots.get(slot), m, form_, W, lang)); return all.every(Boolean) ? all[0] ?? null : null; };
  function moduleNotes(id) {
    const p = bodies.get(id)?.pack;
    if (!p?.modules.length) return [];
    const out = [];
    if (otherCode(id)) out.push(W.codeChanged);
    else if (codeHere(id) && !modulesOn(id)) out.push(W.codeOff);
    // What waits for another version of the app is worth knowing before it is turned on, too.
    for (const n of StillModules.slotNotes(p.modules, C.slots, app)) out.push(say(W, n.key, [slotNamed(n.slot), appName]));
    if (!modulesOn(id)) return out;
    for (const m of p.modules) {
      const where = m.web && !stopped.get(id)?.has(m.slot) && placeElsewhere(p, m.slot);
      if (where && !out.includes(W.slotShows(slotNamed(m.slot), where))) out.push(W.slotShows(slotNamed(m.slot), where));
    }
    for (const [slot, why] of stopped.get(id) || []) out.push(W.moduleStopped(slotNamed(slot), StillModules.whyWords(W, why)));
    return out;
  }
  function noteLines(id) {
    const ns = resolved?.notes?.[id] || [];
    return ns.length ? [W.readable(ns.length)] : [];
  }
  function swatchesOf(p) {
    const cx = typeof document !== 'undefined' ? (document.documentElement.dataset.stillTheme || 'oled') : 'oled';
    const layer = { pack: p, options: entry(p.id).options };
    const pick = (key) => {
      // As the app shows it: only what holds here, the last one first, OLED before dark.
      const mine = p.look.filter((e) => entryHolds(layer, e, app, form_)).reverse();
      for (const from of cx === 'oled' ? ['oled', 'dark'] : [cx]) for (const e of mine) { const v = deref(layer, e.colors?.[from]?.[key]); if (typeof v === 'string' && parseColor(v)) return v; }
      return null;
    };
    return ['still-canvas', 'still-text', 'still-accent'].map(pick).filter(Boolean);
  }

  resolved = resolveNow();
  if (autoApply) api.apply();
  store.attach?.({ state: () => state, reload: (next) => api.reload(next) });
  // The shared folder also says what this app takes, so the sync service, which
  // knows no app, can check what a person set here and what another device sends;
  // and since when each file is, so one that starts anew never reads as a reset.
  if (store.attach) {
    const mark = () => [...globalThis.crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, '0')).join('');
    if (!state.made) { state.made = mark(); save(); }
    const declared = declaredContract(contract);
    if (Object.keys(contract).length && (!state.user.made || !sameValue(state.user.contract, declared))) {
      state.user.made ||= mark();
      state.user.contract = declared;
      save();
    }
  }
  return api;
}

/* ---------------------------------------------------------- marketplace
   Packs others made (PACK-FORMAT.md, Marketplace): index.json in the public
   still-packs repo, read only when Browse packs is pressed (an app that
   updates packs by itself may ask once a day, updates()). Browse packs is
   there only while the marketplace is open. Nothing about the person goes out:
   no cookies, no referrer, no query string, no ids; the list is kept with its
   ETag and asked for again only "if changed". A download must have the
   index's size and sha256, or it is refused; then it is added like a dropped
   file. The Android kit's Market.kt does the same with the same words and
   the shared fixture ui/packs/fixtures/market.json. */
export const MARKET = Object.freeze({
  /** Whether the list is published (ui/packs/market.json, one value for web and Android). */
  open: MARKET_OPEN,
  index: 'https://raw.githubusercontent.com/Hot-Sweeper/still-packs/main/index.json',
  format: 1,
  day: 24 * 60 * 60 * 1000,
  /** The Still apps a pack can name in "apps". */
  apps: Object.freeze(['still', 'still-music', 'still-player', 'still-storage', 'still-health', 'still-maps']),
  indexBytes: 2 * MB,
  previewBytes: 1 * MB,
  previews: 4,
  /** Where the list, the previews and the release files come from, after GitHub's
      own redirects too: all a host's bridge may reach (still_market.py, still_market_qt.h). */
  hosts: Object.freeze(['raw.githubusercontent.com', 'github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com']),
});
export const MARKET_TEXT = Object.freeze({
  en: {
    offline: 'You are offline. Packs show here when you are back online.',
    stale: 'You are offline. This is the list from your last visit.',
    unavailable: 'The packs list cannot be reached right now',
    staleAway: 'The packs list cannot be reached right now. This is the one from your last visit.',
    unpublished: 'No packs are published yet',
    unread: 'The packs list could not be read',
    address: 'The marketplace address must be https, without a query',
    downloadFailed: 'It cannot be reached right now. Try again later',
    downloadOffline: 'You are offline. Try again when you are back online',
    sizeMismatch: 'The download is not the size the marketplace lists, so Still refused it',
    shaMismatch: 'The download does not match the marketplace\'s sha256, so Still refused it',
    entry: 'is not an entry',
    entryId: 'id must be 3 to 64 lower case letters and digits, joined by dots or dashes, and not app.still.',
    entryName: 'name must be 1 to 40 letters people can see, and may not say Still, official, verified or checked, nor sound like a message of the app',
    entryAuthor: 'author must be the maker\'s name in 1 to 40 letters, no sentence, and may not say Still, official, verified or checked, nor sound like a message of the app',
    entryDescription: 'description must be one line of up to 140 letters',
    entryVersion: 'version must look like 1.2.0',
    entryUrl: 'url must be an https address of a .stillpack, without a query',
    entrySha: 'sha256 must be 64 lower case hex letters',
    entrySize: 'size must be the file\'s bytes, 25 MB at most',
    entryApps: 'apps must name Still apps (still, still-music, ...)',
    entryForms: 'forms must be phone, desktop or both',
    entryModules: 'modules must be true or false',
    entryPreviews: 'previews must be up to 4 .png or .webp files in previews/',
    entryTwice: 'lists an id that is already in the index',
  },
  de: {
    offline: 'Du bist offline. Die Packs erscheinen hier, sobald du wieder online bist.',
    stale: 'Du bist offline. Das ist die Liste von deinem letzten Besuch.',
    unavailable: 'Die Liste der Packs ist gerade nicht erreichbar',
    staleAway: 'Die Liste der Packs ist gerade nicht erreichbar. Das ist die von deinem letzten Besuch.',
    unpublished: 'Es sind noch keine Packs veröffentlicht',
    unread: 'Die Liste der Packs ließ sich nicht lesen',
    address: 'Die Adresse des Marktplatzes muss https sein, ohne Abfrage',
    downloadFailed: 'Es ist gerade nicht erreichbar. Versuch es später noch mal',
    downloadOffline: 'Du bist offline. Versuch es noch mal, wenn du wieder online bist',
    sizeMismatch: 'Der Download hat nicht die Größe, die der Marktplatz nennt, darum hat Still ihn abgelehnt',
    shaMismatch: 'Der Download passt nicht zur sha256 des Marktplatzes, darum hat Still ihn abgelehnt',
    entry: 'ist kein Eintrag',
    entryId: 'id muss 3 bis 64 Kleinbuchstaben und Ziffern haben, verbunden durch Punkte oder Bindestriche, und nicht app.still.',
    entryName: 'name muss 1 bis 40 sichtbare Zeichen haben und darf nicht Still, offiziell, verifiziert oder geprüft sagen, und nicht wie eine Meldung der App klingen',
    entryAuthor: 'author muss der Name des Autors in 1 bis 40 Zeichen sein, kein Satz, und darf nicht Still, offiziell, verifiziert oder geprüft sagen, und nicht wie eine Meldung der App klingen',
    entryDescription: 'description muss eine Zeile mit bis zu 140 Zeichen sein',
    entryVersion: 'version muss wie 1.2.0 aussehen',
    entryUrl: 'url muss eine https Adresse einer .stillpack sein, ohne Abfrage',
    entrySha: 'sha256 muss aus 64 kleinen Hex-Zeichen bestehen',
    entrySize: 'size muss die Bytes der Datei sein, höchstens 25 MB',
    entryApps: 'apps muss Still Apps nennen (still, still-music, ...)',
    entryForms: 'forms muss phone, desktop oder beides sein',
    entryModules: 'modules muss true oder false sein',
    entryPreviews: 'previews müssen bis zu 4 .png oder .webp Dateien in previews/ sein',
    entryTwice: 'nennt eine id, die schon im Index steht',
  },
});
/** The marketplace's words in a language, with an app's own lines on top. */
export function marketWords(lang = 'en', labels = {}) { return { ...MARKET_TEXT.en, ...(MARKET_TEXT[lang] || {}), ...labels }; }
/** "Still Music" for still-music. */
export function appTitle(id) { return String(id).split('-').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' '); }

/** An https address with nothing personal in it: no query, fragment or user. */
export function marketAddress(url) {
  if (typeof url !== 'string' || /[?#\s]/.test(url)) return false;
  try { const u = new URL(url); return u.protocol === 'https:' && !u.username && !u.password && !!u.hostname; } catch { return false; }
}

/** Semver order: -1, 0 or 1. A version that is not semver comes first. */
export function compareVersions(a, b) {
  const ok = (v) => typeof v === 'string' && SEMVER.test(v);
  if (!ok(a) || !ok(b)) return ok(a) === ok(b) ? 0 : ok(a) ? 1 : -1;
  const split = (v) => { const s = v.split('+')[0]; const i = s.indexOf('-'); return { core: (i < 0 ? s : s.slice(0, i)).split('.').map(Number), pre: i < 0 ? [] : s.slice(i + 1).split('.') }; };
  const x = split(a), y = split(b);
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i] < y.core[i] ? -1 : 1;
  if (!x.pre.length || !y.pre.length) return x.pre.length === y.pre.length ? 0 : x.pre.length ? -1 : 1;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i], r = y.pre[i];
    if (p === undefined || r === undefined) return p === undefined ? -1 : 1;
    if (p === r) continue;
    const pn = /^\d+$/.test(p), rn = /^\d+$/.test(r);
    if (pn && rn) return Number(p) < Number(r) ? -1 : 1;
    if (pn !== rn) return pn ? -1 : 1;
    return p < r ? -1 : 1;
  }
  return 0;
}

function entryProblem(e, M) {
  if (!isObj(e)) return M.entry;
  if (typeof e.id !== 'string' || !ID.test(e.id) || e.id.length < 3 || e.id.length > 64 || e.id.startsWith('app.still.')) return M.entryId;
  if (nameProblem(e.name, 'name')) return M.entryName;
  if (nameProblem(e.author, 'author')) return M.entryAuthor;
  if (e.description != null && !textOk(e.description, 140)) return M.entryDescription;
  if (typeof e.version !== 'string' || !SEMVER.test(e.version)) return M.entryVersion;
  if (!marketAddress(e.url) || !/\.stillpack$/.test(e.url)) return M.entryUrl;
  if (typeof e.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(e.sha256)) return M.entrySha;
  if (!Number.isInteger(e.size) || e.size < 22 || e.size > LIMITS.total) return M.entrySize;
  if (!Array.isArray(e.apps) || !e.apps.length || e.apps.some((a) => typeof a !== 'string' || !APP_ID.test(a)) || new Set(e.apps).size !== e.apps.length) return M.entryApps;
  if (!Array.isArray(e.forms) || !e.forms.length || e.forms.some((f) => f !== 'phone' && f !== 'desktop') || new Set(e.forms).size !== e.forms.length) return M.entryForms;
  if (e.modules != null && typeof e.modules !== 'boolean') return M.entryModules;
  if (e.previews != null && (!Array.isArray(e.previews) || e.previews.length > MARKET.previews || e.previews.some((p) => typeof p !== 'string' || !/^previews\/[a-z0-9][a-z0-9._-]*\.(png|webp)$/.test(p) || p.includes('..')))) return M.entryPreviews;
  return null;
}
/** index.json (text, bytes or parsed): { ok, packs, dropped: [{ where, reason }] }.
    An entry that breaks a rule is left out with its reason; the rest stay. */
export function parseIndex(input, { lang = 'en', words } = {}) {
  const M = words || marketWords(lang);
  let raw = input;
  if (typeof input === 'string' || input instanceof Uint8Array) {
    try { raw = JSON.parse(typeof input === 'string' ? input : new TextDecoder().decode(input)); } catch { return { ok: false, reason: M.unread, packs: [], dropped: [] }; }
  }
  const list = Array.isArray(raw) ? raw : isObj(raw) && Array.isArray(raw.packs) ? raw.packs : null;
  if (!list) return { ok: false, reason: M.unread, packs: [], dropped: [] };
  const packs = [], dropped = [], seen = new Set();
  list.forEach((e, i) => {
    const where = isObj(e) && typeof e.id === 'string' ? `packs[${i}] ${e.id}` : `packs[${i}]`;
    const why = entryProblem(e, M) || (seen.has(e.id) ? M.entryTwice : null);
    if (why) { dropped.push({ where, reason: why }); return; }
    seen.add(e.id);
    packs.push({
      id: e.id, name: e.name.trim(), author: e.author.trim(), description: e.description ?? '', version: e.version,
      url: e.url, sha256: e.sha256, size: e.size, apps: [...e.apps], forms: [...e.forms], modules: e.modules === true, previews: [...(e.previews || [])],
    });
  });
  return { ok: true, packs, dropped };
}
/** Newer versions in the index of installed packs ([{ id, version }] or { id: version }). */
export function marketUpdates(entries, installed) {
  const have = Array.isArray(installed) ? new Map(installed.filter((r) => r && r.version).map((r) => [r.id, r.version])) : new Map(Object.entries(installed || {}));
  return entries.filter((e) => have.has(e.id) && compareVersions(e.version, have.get(e.id)) > 0)
    .map((e) => ({ id: e.id, name: e.name, from: have.get(e.id), to: e.version, entry: e }));
}
/** Null when the bytes are the entry's file, else the refusal. */
export async function checkDownload(bytes, entry, { lang = 'en', words } = {}) {
  const M = words || marketWords(lang);
  if (bytes.length !== entry.size) return M.sizeMismatch;
  if (await sha256(bytes) !== entry.sha256) return M.shaMismatch;
  return null;
}
const pictureKind = (b) => (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 ? 'image/png'
  : b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50 ? 'image/webp' : null);

/**
 * The marketplace for one app. index: the index.json address; fetch: the
 * page's fetch or a stand-in (tests, the gallery, a host's bridge: marketFetch,
 * for a page that may not reach the internet itself); online: false when the
 * computer has no connection (only then does anything say Offline); store: { load, save } for
 * the cached list ({ v, index, etag, body, at, checked }); now: the clock;
 * open: whether there is a marketplace yet (tests and the gallery say so themselves).
 */
export function createMarket({ index = MARKET.index, open = MARKET.open, fetch: get = globalThis.fetch?.bind(globalThis), store = memoryStore(), now = Date.now, lang = 'en', labels = {}, online = () => globalThis.navigator?.onLine !== false } = {}) {
  const M = marketWords(lang, labels);
  const indexOk = marketAddress(index);
  const loaded = store.load();
  let cache = isObj(loaded) && loaded.v === 1 && loaded.index === index ? loaded : null;
  let inflight = null;
  const previews = new Map();
  // Nothing about the person: no cookies, no referrer, no stored HTTP cache
  // (the ETag kept here is the only one), and only If-None-Match as a header.
  const request = (max, headers = {}) => ({ max, method: 'GET', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', redirect: 'follow', headers });
  // A request that failed: no connection, or only this address (also one the page's own rules stop).
  const why = (e) => (e?.offline ?? !online() ? 'offline' : 'unavailable');
  const keep = (next) => { cache = { v: 1, index, etag: null, body: null, at: 0, checked: 0, ...cache, ...next }; store.save(cache); };
  function fromCache(why) { // why: null, or the state that stopped a fresh one
    const p = cache?.body ? parseIndex(cache.body, { words: M }) : null;
    if (!p?.ok) return { ok: false, offline: why === 'offline', packs: [], dropped: [], line: M[why] || M.unavailable };
    return { ok: true, offline: !!why && why === 'offline', packs: p.packs, dropped: p.dropped, at: cache.at, line: why ? (why === 'offline' ? M.stale : M.staleAway) : null };
  }
  async function bytesOf(res, max) {
    const len = Number(res.headers?.get?.('Content-Length'));
    if (len > max) return null;
    const b = new Uint8Array(await res.arrayBuffer());
    return b.length > max ? null : b;
  }
  function refresh() {
    if (inflight) return inflight;
    inflight = (async () => {
      if (!indexOk) return { ok: false, offline: false, packs: [], dropped: [], line: M.address };
      const etag = cache?.body && cache.etag;
      let res;
      try { res = await get(index, request(MARKET.indexBytes, etag ? { 'If-None-Match': etag } : {})); } catch (e) { keep({ checked: now() }); return fromCache(why(e)); }
      if (res.status === 304 && cache?.body) { keep({ at: now(), checked: now() }); return fromCache(null); }
      // 404: no index.json is published (yet). Without a list from before
      // that is a quiet empty market, not a fault; other errors are.
      if (!res.ok) { keep({ checked: now() }); return fromCache(res.status === 404 ? 'unpublished' : 'unavailable'); }
      const body = await bytesOf(res, MARKET.indexBytes).catch(() => null);
      const text = body && new TextDecoder().decode(body);
      const parsed = text ? parseIndex(text, { words: M }) : { ok: false };
      if (!parsed.ok) { keep({ checked: now() }); return fromCache('unread'); }
      keep({ etag: res.headers?.get?.('ETag') || null, body: text, at: now(), checked: now() });
      return { ok: true, offline: false, packs: parsed.packs, dropped: parsed.dropped, at: cache.at, line: null };
    })().finally(() => { inflight = null; });
    return inflight;
  }
  return {
    index, open, words: M,
    /** Browse packs opened: the list, asked for again (if changed). */
    browse: () => refresh(),
    /** The list as last read, without asking (null before the first). */
    cached: () => (cache?.body ? fromCache(null) : null),
    /** Newer versions of installed packs. Asks the network at most once a day
        (force: now); otherwise, and with ask: false (the Packs page before
        Browse is pressed), answers from the list as last read. Closed: nothing. */
    async updates(installed, { force = false, ask = true } = {}) {
      if (!open || (!ask && !cache?.body)) return [];
      const due = !ask ? false : force || !cache || now() - (cache.checked || 0) >= MARKET.day;
      const r = due ? await refresh() : fromCache(null);
      return marketUpdates(r.packs || [], installed);
    },
    /** The entry's file, checked against its size and sha256: { ok, bytes }
        or { ok: false, reason, offline }. */
    async download(entry) {
      if (!marketAddress(entry?.url)) return { ok: false, reason: M.address };
      let res;
      try { res = await get(entry.url, request(Math.max(entry.size, 22))); } catch (e) { const off = why(e) === 'offline'; return { ok: false, offline: off, reason: off ? M.downloadOffline : M.downloadFailed }; }
      if (!res.ok) return { ok: false, reason: M.downloadFailed };
      const bytes = await bytesOf(res, Math.max(entry.size, 22)).catch(() => null);
      if (!bytes) return { ok: false, reason: M.sizeMismatch };
      const bad = await checkDownload(bytes, entry, { words: M });
      return bad ? { ok: false, reason: bad } : { ok: true, bytes };
    },
    /** A preview picture beside the index (PNG or WebP, 1 MB at most):
        { ok, bytes, type } or { ok: false }. Kept for this session. */
    async preview(entry, i = 0) {
      const p = entry?.previews?.[i];
      if (!p || !indexOk) return { ok: false };
      const url = new URL(p, index).href;
      if (!marketAddress(url) || new URL(url).origin !== new URL(index).origin) return { ok: false };
      if (previews.has(url)) return previews.get(url);
      const got = (async () => {
        try {
          const res = await get(url, request(MARKET.previewBytes));
          if (!res.ok) return { ok: false };
          const bytes = await bytesOf(res, MARKET.previewBytes);
          const type = bytes && pictureKind(bytes);
          return type ? { ok: true, bytes, type } : { ok: false };
        } catch (e) { return { ok: false, offline: why(e) === 'offline' }; }
      })();
      previews.set(url, got);
      const r = await got;
      if (!r.ok) previews.delete(url);
      return r;
    },
  };
}

/**
 * fetch through the app's native side, for createMarket and packsPage({ fetch }),
 * where the page itself may not reach the internet (connect-src 'none').
 * ask(url, { etag, max }) resolves to { status, etag, body: base64 } or
 * { error: 'offline' | 'unreachable' | 'refused' | 'large' }.
 */
export function marketFetch(ask) {
  return async (url, { headers = {}, max } = {}) => {
    const a = await ask(url, { etag: headers['If-None-Match'] || '', max: max || 0 });
    if (!a || a.error || !a.status) throw Object.assign(new Error(a?.error || 'unreachable'), { offline: a?.error === 'offline' });
    return {
      ok: a.status >= 200 && a.status < 300, status: a.status,
      headers: { get: (k) => (k.toLowerCase() === 'etag' ? a.etag || null : null) },
      arrayBuffer: async () => b64.to(a.body || '').buffer,
    };
  };
}

/* ------------------------------------------------------ page-only checks */
async function pageFontCovers(bytes) {
  const family = `still-pack-check-${Math.random().toString(36).slice(2)}`;
  const face = new FontFace(family, bytes);
  await face.load();
  document.fonts.add(face);
  try {
    const ctx = document.createElement('canvas').getContext('2d');
    // A letter the font lacks falls back: monospace and serif then measure differently.
    return [...LETTERS].every((ch) => {
      ctx.font = `40px "${family}", monospace`;
      const a = ctx.measureText(ch).width;
      ctx.font = `40px "${family}", serif`;
      return a === ctx.measureText(ch).width;
    });
  } finally { document.fonts.delete(face); }
}
async function savedAgain(bytes, type) {
  const mime = type === 'png' ? 'image/png' : 'image/webp';
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') return { blob: new Blob([bytes], { type: mime }), type: mime };
  const bmp = await createImageBitmap(new Blob([bytes], { type: mime }));
  const c = document.createElement('canvas');
  c.width = bmp.width; c.height = bmp.height;
  c.getContext('2d').drawImage(bmp, 0, 0);
  bmp.close?.();
  const blob = await new Promise((res) => c.toBlob(res, mime, 0.92));
  return { blob, type: mime };
}

export { STILL_PACK, BASE_PACK };
export const { arrange, keepList, newToPack, newToPerson, isDay, LISTS_FROM, PLACES, GESTURES, GESTURE_PLACES, triggerKind, triggerTitle, keyTrigger } = StillArrange;
/** Readable source for every module (still-modules.js), for check.mjs and the marketplace. */
export const moduleSourceProblems = StillModules.moduleSourceProblems;

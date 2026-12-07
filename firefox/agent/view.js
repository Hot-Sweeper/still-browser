// What an agent gets to read about a page: the snapshot text Still's bridge
// returns, cut down to what matters for the next step.
//
// - diff(): after an action, only the lines that changed since the snapshot
//   the agent last got (refs stay the same while an element does, so the
//   rest is what it already knows).
// - find(): the parts of a page that mention some text, each with the block
//   around it (a table row with its buttons, a card, a list item).
// - subtree(): one element and everything inside it.
// - cut(): a long page's start and end, with a note on how to see the rest.

// Split the bridge's text into its header (tab, URL, dialog) and the tree.
function split(text) {
  const at = text.indexOf('\n\n');
  return at < 0 ? { head: text, body: '' } : { head: text.slice(0, at), body: text.slice(at + 2) };
}

const indentOf = (line) => line.length - line.trimStart().length;

// End (exclusive) of the block that starts at line i: the line and the more
// indented lines below it.
function blockEnd(lines, i) {
  const indent = indentOf(lines[i]);
  let end = i + 1;
  while (end < lines.length && indentOf(lines[end]) > indent) end++;
  return end;
}

function parentOf(lines, i) {
  const indent = indentOf(lines[i]);
  for (let j = i - 1; j >= 0; j--) if (indentOf(lines[j]) < indent) return j;
  return -1;
}

// Myers' diff on lines. Returns edit operations, or null when the two
// differ in more than `limit` lines (then a full snapshot is clearer).
function diffLines(a, b, limit) {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length, endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const A = a.slice(start, endA), B = b.slice(start, endB);
  const n = A.length, m = B.length, max = Math.min(n + m, limit);
  const offset = max + 1;
  let v = new Int32Array(2 * max + 3);
  const trace = [];
  let found = n === 0 && m === 0 ? 0 : -1;
  for (let d = 0; d <= max && found < 0; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]) ? v[offset + k + 1] : v[offset + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && A[x] === B[y]) { x++; y++; }
      v[offset + k] = x;
      if (x >= n && y >= m) { found = d; break; }
    }
  }
  if (found < 0) return null;
  // Walk back through the trace to list the edits.
  const ops = [];
  let x = n, y = m;
  for (let d = found; d > 0; d--) {
    const prev = trace[d];
    const k = x - y;
    const down = k === -d || (k !== d && prev[offset + k - 1] < prev[offset + k + 1]);
    const prevK = down ? k + 1 : k - 1;
    const prevX = prev[offset + prevK], prevY = prevX - prevK;
    while (x > prevX && y > prevY) { x--; y--; ops.push({ op: ' ', a: start + x, b: start + y }); }
    if (down) { y--; ops.push({ op: '+', b: start + y }); } else { x--; ops.push({ op: '-', a: start + x }); }
  }
  while (x > 0 && y > 0) { x--; y--; ops.push({ op: ' ', a: start + x, b: start + y }); }
  return ops.reverse();
}

// The changes between two snapshot bodies as text the agent can act on:
// changed lines marked + and -, each group under its parent line for
// context. null when a full snapshot says it better.
function diff(before, after) {
  const a = before.split('\n'), b = after.split('\n');
  // Focus moving from one element to another is not a change worth lines.
  const key = (line) => line.replace(' [active]', '');
  const ops = diffLines(a.map(key), b.map(key), 400);
  if (!ops) return null;
  const added = ops.filter((o) => o.op === '+').length;
  const removed = ops.filter((o) => o.op === '-').length;
  if (!added && !removed) return { added, removed, unchanged: b.length, text: '' };
  // Mostly a new page: show it whole.
  if (added + removed > Math.max(16, b.length * 0.6)) return null;
  const out = [];
  let lastContext = null;
  for (let i = 0; i < ops.length;) {
    if (ops[i].op === ' ') { i++; continue; }
    // A run of changes, shown under the line that holds it.
    let j = i;
    while (j < ops.length && ops[j].op !== ' ') j++;
    const run = ops.slice(i, j);
    const firstAdded = run.find((o) => o.op === '+');
    const parent = firstAdded ? b[parentOf(b, firstAdded.b)] : a[parentOf(a, run[0].a)];
    if (parent !== undefined && parent !== lastContext) { out.push(`  ${parent}`); lastContext = parent; }
    for (const o of run) out.push(o.op === '+' ? `+ ${b[o.b]}` : `- ${a[o.a]}`);
    i = j;
  }
  return { added, removed, unchanged: b.length - added, text: out.join('\n') };
}

// Lines of a page that mention `query` (any case), each shown in the
// largest block around it that stays short, so a row comes with its cells
// and buttons. Overlapping blocks are shown once. Whole-word matches in
// names come first, then parts of words, then text hidden from screen
// readers (aria-hidden, often a copy of what is shown elsewhere).
function find(body, query, { maxMatches = 12, blockLines = 14 } = {}) {
  const lines = body.split('\n');
  const needle = query.toLowerCase();
  const word = new RegExp(`(^|[^\\p{L}\\p{N}])${needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}\\p{N}])`, 'u');
  const hidden = hiddenLines(lines);
  const rank = (i) => {
    const line = lines[i].toLowerCase();
    return (word.test(line) ? 0 : 2) + (hidden.has(i) ? 4 : 0) + (/\[ref=/.test(line) ? 0 : 1);
  };
  const hits = [];
  for (let i = 0; i < lines.length; i++) if (lines[i].toLowerCase().includes(needle)) hits.push(i);
  hits.sort((a, b) => rank(a) - rank(b) || a - b);
  const blocks = [];
  for (const hit of hits) {
    if (blocks.some(([s, e]) => hit >= s && hit < e)) continue;
    let top = hit;
    for (let p = parentOf(lines, top); p >= 0; p = parentOf(lines, p)) {
      if (blockEnd(lines, p) - p > blockLines) break;
      top = p;
    }
    const end = Math.min(blockEnd(lines, top), top + blockLines * 2);
    blocks.push([top, end]);
    if (blocks.length >= maxMatches) break;
  }
  const path = (i) => {
    const names = [];
    for (let p = parentOf(lines, i); p >= 0 && names.length < 3; p = parentOf(lines, p)) {
      names.unshift(lines[p].trim().replace(/^- /, '').replace(/\s*\[ref=[^\]]+\]/, '').replace(/:$/, '').slice(0, 40));
    }
    return names.length ? `in ${names.join(' > ')}` : 'at the top of the page';
  };
  const text = blocks.map(([s, e]) => {
    const base = indentOf(lines[s]);
    return `(${path(s)})\n${lines.slice(s, e).map((line) => line.slice(base)).join('\n')}`;
  }).join('\n\n');
  return { count: hits.length, shown: blocks.length, text };
}

// Lines inside a block marked [aria-hidden].
function hiddenLines(lines) {
  const out = new Set();
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].includes('[aria-hidden]')) continue;
    const end = blockEnd(lines, i);
    for (let j = i; j < end; j++) out.add(j);
    i = end - 1;
  }
  return out;
}

const POPUP = /^\s*- (listbox|menu|dialog|alertdialog)\b(?!.*\[aria-hidden\])/;

// A modal menu or dialog hides the rest of the page from screen readers
// (aria-hidden), and the page behind it cannot be used until it closes.
// Each large hidden block is cut to one line saying so, so opening a menu
// shows the menu instead of the whole page again. snapshot with the ref
// still shows what is inside.
function collapse(body, { min = 30 } = {}) {
  const lines = body.split('\n');
  const popup = lines.find((line, i) => POPUP.test(line) && !lines.slice(0, i).some((l, j) => l.includes('[aria-hidden]') && blockEnd(lines, j) > i));
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const end = lines[i].includes('[aria-hidden]') ? blockEnd(lines, i) : i + 1;
    if (end - i <= min) { out.push(lines[i]); continue; }
    const head = lines[i].replace(/:\s*$/, '');
    const ref = /\[ref=([^\]]+)\]/.exec(head)?.[1];
    const what = popup ? `the page behind the open ${popup.trim().replace(/^- /, '').replace(/\s*\[ref=[^\]]+\].*$/, '').replace(/:$/, '')}, inert until it closes`
      : `hidden from screen readers${ref ? `; snapshot with ref ${ref} to see them` : ''}`;
    out.push(`${head}: (${end - i - 1} lines, ${what})`);
    i = end - 1;
  }
  return out.join('\n');
}

// One element's block, by its ref.
function subtree(body, ref) {
  const lines = body.split('\n');
  const at = lines.findIndex((line) => line.includes(`[ref=${ref}]`));
  if (at < 0) return null;
  const base = indentOf(lines[at]);
  return lines.slice(at, blockEnd(lines, at)).map((line) => line.slice(base)).join('\n');
}

// A long page's start (80%) and end (20%), cut at line breaks.
function cut(text, max) {
  if (!max || text.length <= max) return text;
  const head = text.lastIndexOf('\n', Math.floor(max * 0.8));
  const tail = text.indexOf('\n', text.length - Math.floor(max * 0.2));
  const left = text.slice(head, tail < 0 ? text.length : tail).split('\n').length - 1;
  return `${text.slice(0, head)}\n… ${left} lines left out (the page is ${text.length} characters). Use find to search it, or snapshot with a ref for one part.${tail < 0 ? '' : text.slice(tail)}`;
}

module.exports = { split, diff, diffLines, find, subtree, cut, collapse };

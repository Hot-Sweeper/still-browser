// Benchmarks Still's agent tools the way an agent uses them: through the real
// `still mcp` server (stdio) against local test sites, in a throwaway profile.
// For each task it records wall time per tool call, the characters returned
// to the agent (a proxy for tokens), the number of calls, and success.
//
//   node firefox/tools/bench-agent.js [--visible] [--runs 3] [--json out.json]
//
// --visible opens the tabs in front, so Still's agent pointer animates (the
// way a person watching sees it); otherwise tabs are hidden agent tabs.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { launch } = require('./session');

const args = process.argv.slice(2);
const VISIBLE = args.includes('--visible');
const RUNS = Number(args[args.indexOf('--runs') + 1]) || (args.includes('--runs') ? 1 : 3);
const JSON_OUT = args.includes('--json') ? args[args.indexOf('--json') + 1] : null;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let HAS_FIND = false;

// ------------------------------------------------------------- test sites

const page = (title, body, script = '') => `<!doctype html><meta charset=utf-8><title>${title}</title>
<style>body{font:15px system-ui;margin:24px;background:#fafafa}input,select,textarea,button{font:inherit;margin:4px 0;padding:6px}
label{display:block;margin-top:8px}.card{border:1px solid #ddd;border-radius:8px;padding:12px;margin:8px 0;background:#fff}</style>
<body>${body}<script>${script}</script>`;

const SITES = {
  '/login': page('Sign in', `<h1>Sign in</h1><form onsubmit="event.preventDefault();setTimeout(()=>{document.body.innerHTML='<h1>Welcome '+this.user.value+'</h1><p>Signed in.</p>'},120)">
    <label>Email <input name=user type=email autocomplete=username></label>
    <label>Password <input name=pass type=password autocomplete=current-password></label>
    <label><input type=checkbox name=remember> Remember me</label>
    <button>Sign in</button></form><nav>${Array.from({ length: 30 }, (_, i) => `<a href="#l${i}">Footer link ${i}</a> `).join('')}</nav>`),

  '/form': page('Checkout', `<h1>Shipping details</h1><form id=f onsubmit="event.preventDefault();const d=new FormData(this);document.getElementById('out').textContent='Submitted: '+[...d.entries()].map(e=>e.join('=')).join(', ')">
    ${['First name', 'Last name', 'Street', 'House number', 'Postcode', 'City', 'Phone', 'Email'].map((l, i) => `<label>${l} <input name=f${i}></label>`).join('')}
    <label>Country <select name=country><option>Germany</option><option>Austria</option><option>Switzerland</option></select></label>
    <label>Notes <textarea name=notes></textarea></label>
    <label><input type=checkbox name=terms> I accept the terms</label>
    <fieldset><legend>Delivery</legend><label><input type=radio name=ship value=std checked> Standard</label><label><input type=radio name=ship value=express> Express</label></fieldset>
    <button>Place order</button></form><p id=out></p>`),

  // A single-page app: content arrives after a delay, a modal opens, a list
  // re-renders. Tests waiting after actions.
  '/spa': page('Dashboard', `<h1>Dashboard</h1><button id=load>Load reports</button><div id=list></div>
    <button id=modal>Delete account</button><div id=dlg hidden role=dialog aria-label="Confirm"><p>Really delete?</p><button id=yes>Yes, delete</button></div><p id=msg></p>`,
  `load.onclick=async()=>{list.textContent='Loading…';const names=await (await fetch('/api/reports')).json();list.innerHTML=names.map((n,i)=>'<div class=card><b>'+n+'</b> <button onclick="msg.textContent=\\'Opened '+n.toLowerCase()+'\\'">Open</button></div>').join('')};
   modal.onclick=()=>{setTimeout(()=>{dlg.hidden=false},200)};yes.onclick=()=>{dlg.hidden=true;msg.textContent='Account deleted'};`),

  // A heavy page like a real web app: navigation, a big table, many buttons.
  '/heavy': page('Orders', `<header><nav>${Array.from({ length: 40 }, (_, i) => `<a href="#n${i}">Section ${i}</a>`).join(' ')}</nav></header>
    <main><h1>Orders</h1><input placeholder="Search orders"><table><thead><tr><th>Order</th><th>Customer</th><th>Status</th><th>Total</th><th></th></tr></thead><tbody>
    ${Array.from({ length: 400 }, (_, i) => `<tr><td>#${10000 + i}</td><td>Customer ${i}</td><td>${['Paid', 'Open', 'Shipped'][i % 3]}</td><td>${(i * 7.3).toFixed(2)} €</td><td><button onclick="document.getElementById('picked').textContent='Picked #${10000 + i}'">Details</button></td></tr>`).join('')}
    </tbody></table><p id=picked></p></main><footer>${Array.from({ length: 60 }, (_, i) => `<a href="#f${i}">Footer ${i}</a>`).join(' ')}</footer>`),

  // A shop: a link to a product page (a real page load), then "Add to cart"
  // posts to the server and updates the cart badge when it answers.
  '/shop': page('Shop', `<header><a href="/cart">Cart (<span id=count>0</span>)</a></header><h1>Mugs</h1>
    ${['Blue mug', 'Red mug', 'Green mug'].map((n, i) => `<div class=card><a href="/product?id=${i}">${n}</a> ${(9 + i).toFixed(2)} €</div>`).join('')}`),
  '/product': page('Blue mug', `<header><a href="/cart">Cart (<span id=count>0</span>)</a></header><h1>Blue mug</h1><p>Holds 300 ml.</p>
    <label>Quantity <select id=qty><option>1</option><option>2</option><option>3</option></select></label>
    <button id=add>Add to cart</button><p id=note></p>`,
  `add.onclick=async()=>{add.disabled=true;const r=await (await fetch('/api/cart',{method:'POST',body:qty.value})).json();count.textContent=r.count;note.textContent='Added '+r.count+' to your cart';add.disabled=false};`),
  '/frame': page('Embedded', `<h1>Embedded payment</h1><iframe src="/frame-inner" style="width:420px;height:200px;border:1px solid #ccc"></iframe><p id=done></p>`),
  '/frame-inner': page('Inner', `<label>Card number <input id=card></label><button onclick="this.textContent='Paid with '+card.value.slice(-4)">Pay</button>`)
};

// ------------------------------------------------------------ MCP client

async function mcpClient(agentDir) {
  const { Client } = require('../agent/node_modules/@modelcontextprotocol/sdk/dist/cjs/client/index.js');
  const { StdioClientTransport } = require('../agent/node_modules/@modelcontextprotocol/sdk/dist/cjs/client/stdio.js');
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(__dirname, '..', 'launcher.js'), 'mcp'],
    env: { ...process.env, STILL_AGENT_DIR: agentDir, STILL_AGENT_CLIENT: 'Bench' }
  });
  const client = new Client({ name: 'bench', version: '1' });
  await client.connect(transport);
  return client;
}

class Recorder {
  constructor(client) { this.client = client; this.calls = []; this.texts = []; }
  async call(name, params) {
    const start = performance.now();
    const result = await this.client.callTool({ name, arguments: params });
    const ms = performance.now() - start;
    const text = (result.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
    this.calls.push({ name, ms, chars: text.length, error: !!result.isError });
    this.texts.push(text);
    if (process.env.BENCH_DEBUG) console.error(`  ${name} ${Math.round(ms)} ms ${text.length} chars${result.isError ? ' ERROR ' + text.slice(0, 200) : ''}${process.env.BENCH_DEBUG === '2' ? '\n' + text.slice(0, 1500) : ''}`);
    if (result.isError) throw new Error(`${name}: ${text}`);
    return text;
  }
}

// An agent remembers refs from everything it has read in a task, newest
// first (actions return only what changed).
const refOf = (r, pattern) => {
  const re = new RegExp(`${pattern}[^\\n]*?\\[ref=((?:f\\d+)?e\\d+)\\]`);
  for (let i = r.texts.length - 1; i >= 0; i--) {
    const match = re.exec(r.texts[i]);
    if (match) return match[1];
  }
  throw new Error(`No ref for ${pattern} in:\n${(r.texts.at(-1) || '').slice(0, 1500)}`);
};
const seenText = (r, pattern) => r.texts.some((t) => pattern.test(t));

// ------------------------------------------------------------------ tasks
// Each task is written the way an agent works: read refs from what the last
// tool returned, act, and check the outcome from the returned text.

const tabOf = (t) => Number(/Tab (\d+)/.exec(t)[1]);

const TASKS = {
  async login(r, base) {
    const tab = tabOf(await r.call('open_tab', { url: `${base}/login`, visible: VISIBLE }));
    await r.call('type', { tab, ref: refOf(r, 'textbox "Email"'), text: 'tim@example.com' });
    await r.call('type', { tab, ref: refOf(r, 'textbox "Password"'), text: 'hunter2hunter2' });
    await r.call('click', { tab, ref: refOf(r, 'button "Sign in"') });
    if (!seenText(r, /Welcome tim@example.com/)) await r.call('wait_for', { tab, text: 'Welcome' });
    if (!seenText(r, /Welcome tim@example.com/)) throw new Error('not signed in');
    return tab;
  },

  async form(r, base) {
    const tab = tabOf(await r.call('open_tab', { url: `${base}/form`, visible: VISIBLE }));
    await r.call('fill_form', { tab, fields: formFields(r) });
    await r.call('click', { tab, ref: refOf(r, 'button "Place order"') });
    if (!seenText(r, /Submitted: f0=Tim.*country=Austria.*terms=on.*ship=express/)) throw new Error(`form wrong: ${r.texts.at(-1).slice(-400)}`);
    return tab;
  },

  async spa(r, base) {
    const tab = tabOf(await r.call('open_tab', { url: `${base}/spa`, visible: VISIBLE }));
    await r.call('click', { tab, ref: refOf(r, 'button "Load reports"') });
    if (!seenText(r, /Report 3/)) await r.call('wait_for', { tab, text: 'Report 3' });
    const last = r.texts.findLast((t) => /Report 3/.test(t)) || (await r.call('snapshot', { tab }));
    const third = [...last.matchAll(/button "Open" \[ref=((?:f\d+)?e\d+)\]/g)][2]?.[1];
    if (!third) throw new Error('no third Open button');
    await r.call('click', { tab, ref: third });
    if (!seenText(r, /Opened report 3/)) throw new Error('report not opened');
    await r.call('click', { tab, ref: refOf(r, 'button "Delete account"') });
    if (!seenText(r, /Yes, delete/)) await r.call('wait_for', { tab, text: 'Yes, delete' });
    await r.call('click', { tab, ref: refOf(r, 'button "Yes, delete"') });
    if (!seenText(r, /Account deleted/)) throw new Error('not deleted');
    return tab;
  },

  async shop(r, base) {
    const tab = tabOf(await r.call('open_tab', { url: `${base}/shop`, visible: VISIBLE }));
    await r.call('click', { tab, ref: refOf(r, 'link "Blue mug"') });
    if (!seenText(r, /Holds 300 ml/)) await r.call('wait_for', { tab, text: 'Holds 300 ml' });
    await r.call('select_option', { tab, ref: refOf(r, 'combobox "Quantity"'), values: ['2'] });
    await r.call('click', { tab, ref: refOf(r, 'button "Add to cart"') });
    if (!seenText(r, /Added 2 to your cart/)) await r.call('wait_for', { tab, text: 'Added 2' });
    if (!seenText(r, /Added 2 to your cart/)) throw new Error('not added');
    return tab;
  },

  async frame(r, base) {
    const tab = tabOf(await r.call('open_tab', { url: `${base}/frame`, visible: VISIBLE }));
    if (!seenText(r, /Card number/)) { await wait(300); await r.call('snapshot', { tab }); }
    await r.call('type', { tab, ref: refOf(r, 'textbox "Card number"'), text: '4242424242424242' });
    await r.call('click', { tab, ref: refOf(r, 'button "Pay"') });
    if (!seenText(r, /Paid with 4242/)) throw new Error('not paid');
    return tab;
  },

  // A heavy page: the Details button in row #10350. An agent that has
  // find uses it; otherwise it reads the whole snapshot.
  async heavy(r, base) {
    const tab = tabOf(await r.call('open_tab', { url: `${base}/heavy`, visible: VISIBLE }));
    let block = r.texts.at(-1);
    if (block.indexOf('#10350') < 0) block = HAS_FIND ? await r.call('find', { tab, text: '#10350' }) : await r.call('snapshot', { tab });
    const at = block.indexOf('#10350');
    if (at < 0) throw new Error('row #10350 not in what the agent got');
    const ref = /button "Details" \[ref=((?:f\d+)?e\d+)\]/.exec(block.slice(at))?.[1];
    await r.call('click', { tab, ref });
    if (!seenText(r, /Picked #10350/)) throw new Error('wrong row');
    return tab;
  }
};

function formFields(r) {
  const values = ['Tim', 'Example', 'Main Street', '12', '10115', 'Berlin', '+49 30 1234', 'tim@example.com'];
  const labels = ['First name', 'Last name', 'Street', 'House number', 'Postcode', 'City', 'Phone', 'Email'];
  const fields = labels.map((l, i) => ({ ref: refOf(r, `textbox "${l}"`), value: values[i] }));
  fields.push({ ref: refOf(r, 'combobox "Country"'), value: 'Austria' });
  fields.push({ ref: refOf(r, 'textbox "Notes"'), value: 'Leave at the door' });
  fields.push({ ref: refOf(r, 'checkbox "I accept the terms"'), value: true });
  fields.push({ ref: refOf(r, 'radio "Express"'), value: true });
  return fields;
}

// The same work with batch, the way an agent that knows the refs does it.
const BATCH_TASKS = {
  async 'login+b'(r, base) {
    const tab = tabOf(await r.call('open_tab', { url: `${base}/login`, visible: VISIBLE }));
    await r.call('batch', { tab, steps: [
      { action: 'type', ref: refOf(r, 'textbox "Email"'), text: 'tim@example.com' },
      { action: 'type', ref: refOf(r, 'textbox "Password"'), text: 'hunter2hunter2' },
      { action: 'click', ref: refOf(r, 'button "Sign in"') }] });
    if (!seenText(r, /Welcome tim@example.com/)) throw new Error('not signed in');
    return tab;
  },
  async 'form+b'(r, base) {
    const tab = tabOf(await r.call('open_tab', { url: `${base}/form`, visible: VISIBLE }));
    await r.call('batch', { tab, steps: [{ action: 'fill_form', fields: formFields(r) }, { action: 'click', ref: refOf(r, 'button "Place order"') }] });
    if (!seenText(r, /Submitted: f0=Tim.*country=Austria.*terms=on.*ship=express/)) throw new Error(`form wrong: ${r.texts.at(-1).slice(-400)}`);
    return tab;
  },
  async 'shop+b'(r, base) {
    const tab = tabOf(await r.call('open_tab', { url: `${base}/shop`, visible: VISIBLE }));
    await r.call('click', { tab, ref: refOf(r, 'link "Blue mug"') });
    await r.call('batch', { tab, steps: [
      { action: 'select_option', ref: refOf(r, 'combobox "Quantity"'), values: ['2'] },
      { action: 'click', ref: refOf(r, 'button "Add to cart"') }] });
    if (!seenText(r, /Added 2 to your cart/)) throw new Error('not added');
    return tab;
  }
};

// ------------------------------------------------------------------- main

async function main() {
  const server = http.createServer((req, res) => {
    const route = req.url.split('?')[0];
    if (route === '/api/reports') {
      setTimeout(() => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(Array.from({ length: 8 }, (_, i) => `Report ${i + 1}`))); }, 450);
      return;
    }
    if (route === '/api/cart') {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => setTimeout(() => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ count: Number(body) || 1 })); }, 300));
      return;
    }
    const body = SITES[route];
    res.writeHead(body ? 200 : 404, { 'Content-Type': 'text/html' });
    res.end(body || 'not found');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const s = await launch({ headless: true, marionette: false });
  const results = {};
  let client;
  try {
    for (let i = 0; i < 60; i++) { if (fs.existsSync(path.join(s.agentDir, 'agent.json'))) break; await wait(500); }
    if (process.env.BENCH_DEBUG) console.error('agent.json', fs.existsSync(path.join(s.agentDir, 'agent.json')));
    client = await mcpClient(s.agentDir);
    if (process.env.BENCH_DEBUG) console.error('mcp connected');
    // Warm up the engine once (first call starts WebDriver BiDi).
    const warm = new Recorder(client);
    await warm.call('tabs', {});
    const toolNames = (await client.listTools()).tools.map((t) => t.name);
    HAS_FIND = toolNames.includes('find');
    const all = { ...TASKS, ...(toolNames.includes('batch') ? BATCH_TASKS : {}) };
    for (const [name, task] of Object.entries(all).filter(([n]) => !process.env.BENCH_ONLY || process.env.BENCH_ONLY.split(',').includes(n))) {
      results[name] = [];
      for (let run = 0; run < RUNS; run++) {
        const r = new Recorder(client);
        const start = performance.now();
        let ok = true, error = '';
        let tab = null;
        try { tab = await task(r, base); } catch (e) { ok = false; error = e.message.slice(0, 300); }
        const total = performance.now() - start;
        results[name].push({ ok, error, total, calls: r.calls });
        if (tab != null) await client.callTool({ name: 'close_tab', arguments: { tab } }).catch(() => {});
      }
    }
  } finally {
    await client?.close().catch(() => {});
    await s.stop();
    server.close();
  }

  // Report: median per task.
  const median = (xs) => { const a = [...xs].sort((x, y) => x - y); return a[Math.floor(a.length / 2)]; };
  const rows = [];
  let sumMs = 0, sumChars = 0, okAll = true;
  for (const [name, runs] of Object.entries(results)) {
    const ok = runs.every((r) => r.ok);
    okAll &&= ok;
    const ms = median(runs.map((r) => r.total));
    const chars = median(runs.map((r) => r.calls.reduce((n, c) => n + c.chars, 0)));
    const calls = median(runs.map((r) => r.calls.length));
    if (name in TASKS) { sumMs += ms; sumChars += chars; }
    const perTool = {};
    for (const r of runs) for (const c of r.calls) (perTool[c.name] ||= []).push(c.ms);
    rows.push({ task: name, ok, ms: Math.round(ms), calls, chars, perTool: Object.fromEntries(Object.entries(perTool).map(([k, v]) => [k, Math.round(median(v))])), error: runs.find((r) => !r.ok)?.error || '' });
  }
  console.log(`\nStill agent benchmark (${VISIBLE ? 'visible tabs' : 'hidden agent tabs'}, median of ${RUNS})`);
  for (const row of rows) {
    console.log(`${row.ok ? 'ok  ' : 'FAIL'} ${row.task.padEnd(7)} ${String(row.ms).padStart(6)} ms  ${String(row.calls).padStart(2)} calls  ${String(row.chars).padStart(7)} chars  ${JSON.stringify(row.perTool)}${row.error ? `  ${row.error}` : ''}`);
  }
  console.log(`TOTAL (core tasks)  ${Math.round(sumMs)} ms  ${sumChars} chars  ${okAll ? 'all tasks passed' : 'SOME FAILED'}`);
  if (JSON_OUT) fs.writeFileSync(JSON_OUT, JSON.stringify({ visible: VISIBLE, runs: RUNS, rows, sumMs, sumChars }, null, 2));
  if (!okAll) process.exitCode = 1;
}

main().catch((error) => { console.error(error); process.exitCode = 1; });

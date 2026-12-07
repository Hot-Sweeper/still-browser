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
  '/frame-inner': page('Inner', `<label>Card number <input id=card></label><button onclick="this.textContent='Paid with '+card.value.slice(-4)">Pay</button>`),

  // A custom dropdown: a div combobox whose options are rendered into the
  // body a moment after the click (like a portal), closed on outside clicks.
  '/combo': page('Settings', `<h1>Settings</h1><label id=cl>Color</label>
    <div id=combo class=card role=combobox aria-labelledby=cl aria-expanded=false aria-haspopup=listbox tabindex=0 style="width:200px;cursor:pointer">Choose a color</div>
    <p id=out></p>`,
  `let lb=null;const close=()=>{lb?.remove();lb=null;combo.setAttribute('aria-expanded','false')};
   combo.onclick=()=>{if(lb){close();return}setTimeout(()=>{lb=document.createElement('div');lb.setAttribute('role','listbox');lb.className='card';
     const r=combo.getBoundingClientRect();lb.style.cssText='position:absolute;left:'+r.left+'px;top:'+(r.bottom+scrollY)+'px;width:200px;margin:0';
     for(const n of ['Red','Green','Blue','Purple']){const o=document.createElement('div');o.setAttribute('role','option');o.textContent=n;o.style.padding='6px';o.onclick=()=>{combo.textContent=n;out.textContent='Color: '+n;close()};lb.append(o)}
     document.body.append(lb);combo.setAttribute('aria-expanded','true')},80)};
   document.addEventListener('mousedown',(e)=>{if(lb&&!lb.contains(e.target)&&e.target!==combo)close()});`),

  // A menu whose submenu opens only on hover, after a short intent delay,
  // and closes a moment after the pointer leaves.
  '/menu': page('Store', `<nav><ul style="list-style:none;display:flex;gap:24px;padding:0">
    <li id=prod style="position:relative"><a href="#" aria-haspopup=true>Products</a>
      <ul id=sub hidden style="position:absolute;top:100%;left:0;list-style:none;padding:8px;background:#fff;border:1px solid #ddd;width:160px">
        ${['Laptops', 'Phones', 'Tablets'].map((n) => `<li><a href="#" onclick="event.preventDefault();out.textContent='Showing ${n.toLowerCase()}'">${n}</a></li>`).join('')}</ul></li>
    <li><a href="#">About</a></li><li><a href="#">Contact</a></li></ul></nav><h1>Welcome</h1><p id=out></p>`,
  `let t=0;prod.onmouseenter=()=>{clearTimeout(t);t=setTimeout(()=>{sub.hidden=false},150)};prod.onmouseleave=()=>{clearTimeout(t);t=setTimeout(()=>{sub.hidden=true},300)};`),

  // A web component with its form inside an open shadow root.
  '/shadow': page('Newsletter', `<h1>Newsletter</h1><news-letter></news-letter>`,
  `customElements.define('news-letter',class extends HTMLElement{constructor(){super();const r=this.attachShadow({mode:'open'});
     r.innerHTML='<style>input,button{font:inherit;padding:6px;margin:4px}</style><label>Your email <input id=e type=email></label><button id=b>Subscribe</button><p id=o></p>';
     r.getElementById('b').onclick=()=>{r.getElementById('o').textContent='Subscribed '+r.getElementById('e').value}}});`),

  // A rich text editor: a contenteditable div without a role, like many.
  '/editor': page('New post', `<h1>New post</h1><div><button>Bold</button><button>Italic</button></div>
    <div id=ed class=card contenteditable=true style="min-height:80px"><p><br></p></div><button id=pub>Publish</button><p id=out></p>`,
  `pub.onclick=()=>{out.textContent='Published: '+ed.innerText.trim()};`),

  // A React-style controlled field: state changes only through input events
  // (a value set directly is ignored and put back, like React's value
  // tracker), and suggestions come from the server after a debounce.
  '/react': page('Trip', `<h1>Plan a trip</h1><label>Destination <input id=city role=combobox aria-autocomplete=list aria-expanded=false aria-controls=sugg autocomplete=off></label>
    <div id=sugg role=listbox aria-label="Suggestions"></div><p id=out></p>`,
  `const native=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value');let state='',tracked='',timer=0;
   Object.defineProperty(city,'value',{configurable:true,get(){return native.get.call(this)},set(v){tracked=String(v);native.set.call(this,v)}});
   const render=()=>{city.value=state};
   city.addEventListener('input',()=>{const v=native.get.call(city);if(v===tracked)return;tracked=v;state=v;queueMicrotask(render);clearTimeout(timer);timer=setTimeout(search,250)});
   async function search(){const q=state;const names=q?await (await fetch('/api/cities?q='+encodeURIComponent(q))).json():[];if(q!==state)return;
     sugg.replaceChildren(...names.map((n)=>{const o=document.createElement('div');o.setAttribute('role','option');o.textContent=n;o.onclick=()=>{state=n;render();sugg.replaceChildren();city.setAttribute('aria-expanded','false');out.textContent='Selected '+n+' (state: '+state+')'};return o}));
     city.setAttribute('aria-expanded',String(names.length>0))}`),

  // A link with target=_blank and a window.open popup.
  '/popup': page('Help center', `<h1>Help center</h1><p><a href="/terms" target=_blank>Read the terms</a></p>
    <button onclick="window.open('/chat','chat','width=420,height=480')">Open chat</button>`),
  '/terms': page('Terms of service', `<h1>Terms of service</h1><p>Version 7.</p><button onclick="this.textContent='Accepted';done.textContent='Terms accepted'">Accept terms</button><p id=done></p>`),
  '/chat': page('Live chat', `<h1>Live chat</h1><label>Message <input id=m></label><button onclick="log.textContent='You said: '+m.value">Send</button><p id=log></p>`),

  // An endless feed: 20 items at a time, more load from the server when the
  // end of the list scrolls into view.
  '/feed': page('Feed', `<h1>Feed</h1><ul id=list style="list-style:none;padding:0"></ul><p id=more>Loading more…</p><p id=out></p>`,
  `let n=0,busy=false;async function load(){if(busy||n>=100)return;busy=true;const items=await (await fetch('/api/feed?from='+n)).json();
     for(const i of items){const li=document.createElement('li');li.className='card';li.innerHTML='<b>Item '+i+'</b> <button>Like</button>';li.querySelector('button').onclick=()=>{out.textContent='Liked item '+i};list.append(li)}
     n+=items.length;busy=false;if(n>=100)more.textContent='End of feed'}
   load();new IntersectionObserver((e)=>{if(e[0].isIntersecting&&n)load()}).observe(more);`),

  // A form in a frame from another site (a second server).
  '/xo': ({ base2 }) => page('Booking', `<h1>Book a table</h1><p>Booking by our partner:</p><iframe src="${base2}/xo-inner" style="width:460px;height:260px;border:1px solid #ccc"></iframe>`),
  '/xo-inner': page('Partner', `<form onsubmit="event.preventDefault();out.textContent='Booked '+this.seats.value+' seats for '+this.who.value">
    <label>Your name <input name=who></label><label>Seats <select name=seats><option>1</option><option>2</option><option>4</option></select></label><button>Book</button></form><p id=out></p>`),

  // A cookie wall that appears a moment after the page and covers it.
  '/banner': page('Offer', `<h1>Spring offer</h1><p>Save 20 percent on everything.</p><button onclick="out.textContent='Offer claimed'">Claim offer</button><p id=out></p>`,
  `setTimeout(()=>{const d=document.createElement('div');d.id='consent';d.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center';
     d.innerHTML='<div role=dialog aria-label="Cookie consent" style="background:#fff;padding:24px;border-radius:8px;width:360px"><p>We use cookies to make this site work and to measure visits.</p><button id=acc>Accept all</button> <button id=rej>Reject all</button></div>';
     document.body.append(d);d.querySelectorAll('button').forEach((b)=>b.onclick=()=>d.remove())},100);`),

  // A Material-style select: the menu opens in a portal, hides the page
  // from screen readers (aria-hidden on everything else, as modal menus
  // do) and fades out over 200 ms when an option is picked.
  '/mselect': page('Profile', `<div id=app><h1>Profile</h1>${Array.from({ length: 60 }, (_, i) => `<p>Setting ${i} <button>Change ${i}</button></p>`).join('')}
    <label id=al>Age</label><div id=age role=combobox aria-labelledby=al aria-haspopup=listbox aria-expanded=false tabindex=0 class=card style="width:200px;cursor:pointer">Choose</div><p id=out></p></div>`,
  `let menu=null;const close=()=>{const m=menu;menu=null;app.removeAttribute('aria-hidden');age.setAttribute('aria-expanded','false');m.animate([{opacity:1},{opacity:0}],{duration:200}).onfinish=()=>m.remove()};
   age.onclick=()=>{if(menu)return;menu=document.createElement('div');menu.style.cssText='position:fixed;inset:0';menu.onclick=(e)=>{if(e.target===menu)close()};
     const lb=document.createElement('ul');lb.setAttribute('role','listbox');lb.setAttribute('aria-label','Age');const r=age.getBoundingClientRect();lb.className='card';lb.style.cssText='position:absolute;list-style:none;margin:0;left:'+r.left+'px;top:'+Math.min(r.top,innerHeight-140)+'px;width:200px';
     for(const n of ['Ten','Twenty','Thirty']){const o=document.createElement('li');o.setAttribute('role','option');o.textContent=n;o.style.padding='6px';o.onclick=()=>{age.textContent=n;out.textContent='Age: '+n;close()};lb.append(o)}
     menu.append(lb);document.body.append(menu);app.setAttribute('aria-hidden','true');age.setAttribute('aria-expanded','true');menu.animate([{opacity:0},{opacity:1}],{duration:150})};`),

  // A search box that sets itself up on focus (like Wikipedia's): without
  // a focus event it never suggests anything.
  '/lazy': page('Encyclopedia', `<h1>Encyclopedia</h1><input id=q type=search aria-label="Search" role=combobox aria-controls=res aria-expanded=false autocomplete=off><ul id=res role=listbox aria-label="Results"></ul><p id=out></p>`,
  `let ready=false;q.addEventListener('focus',()=>{if(ready)return;setTimeout(()=>{ready=true;q.addEventListener('input',suggest);suggest()},120)},{once:true});
   async function suggest(){const v=q.value;const names=v?await (await fetch('/api/cities?q='+encodeURIComponent(v))).json():[];if(v!==q.value)return;
     res.replaceChildren(...names.map((n)=>{const o=document.createElement('li');o.setAttribute('role','option');o.textContent=n;o.onclick=()=>{q.value=n;res.replaceChildren();out.textContent='Opened '+n};return o}));q.setAttribute('aria-expanded',String(names.length>0))}`),

  // A drawing canvas that counts strokes and the length drawn.
  '/draw': page('Sketch', `<h1>Sketch</h1><canvas id=c width=400 height=300 style="border:1px solid #ccc;touch-action:none"></canvas><p id=out>Nothing drawn</p>`,
  `const g=c.getContext('2d');let down=false,last=null,strokes=0,len=0;
   c.onpointerdown=(e)=>{down=true;last=[e.offsetX,e.offsetY];strokes++};c.onpointermove=(e)=>{if(!down)return;g.beginPath();g.moveTo(...last);g.lineTo(e.offsetX,e.offsetY);g.stroke();len+=Math.hypot(e.offsetX-last[0],e.offsetY-last[1]);last=[e.offsetX,e.offsetY]};
   onpointerup=()=>{if(!down)return;down=false;out.textContent='Drew '+strokes+' strokes, '+Math.round(len)+' px'};`),

  // HTML drag and drop: draggable cards and a drop zone.
  '/board': page('Board', `<h1>Board</h1><div style="display:flex;gap:16px"><div id=todo class=card style="width:180px;min-height:120px"><b>To do</b>
    ${['Write intro', 'Fix login'].map((n) => `<div class=card draggable=true data-n="${n}">${n}</div>`).join('')}</div>
    <div id=done class=card style="width:180px;min-height:120px" aria-label="Done"><b>Done</b></div></div><p id=out></p>`,
  `document.querySelectorAll('[draggable]').forEach((d)=>d.ondragstart=(e)=>e.dataTransfer.setData('text/plain',d.dataset.n));
   done.ondragover=(e)=>e.preventDefault();done.ondrop=(e)=>{e.preventDefault();const n=e.dataTransfer.getData('text/plain');done.append(document.querySelector('[data-n="'+n+'"]'));out.textContent='Moved '+n};`),

  // An ARIA slider moved with its arrow keys (no input underneath).
  '/volume': page('Player', `<h1>Player</h1><div id=s role=slider tabindex=0 aria-label="Volume" aria-valuemin=0 aria-valuemax=100 aria-valuenow=20 style="width:300px;height:8px;background:#ddd;border-radius:4px"></div><p id=out>Volume 20</p>`,
  `let v=20;s.onkeydown=(e)=>{const d={ArrowRight:5,ArrowUp:5,ArrowLeft:-5,ArrowDown:-5}[e.key];if(e.key==='Home')v=0;else if(e.key==='End')v=100;else if(d)v=Math.max(0,Math.min(100,v+d));else return;e.preventDefault();s.setAttribute('aria-valuenow',v);out.textContent='Volume '+v};`),

  // confirm() then alert(), answered with handle_dialog.
  '/dialogs': page('Files', `<h1>Files</h1><ul>${['notes.txt', 'report.pdf', 'photo.jpg'].map((n) => `<li>${n} <button onclick="del(this,'${n}')">Delete ${n}</button></li>`).join('')}</ul><p id=out></p>`,
  `function del(b,name){if(confirm('Delete '+name+'?')){b.parentElement.remove();alert('Deleted '+name);out.textContent=name+' was deleted'}else out.textContent='Kept '+name}`)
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

// Harder patterns real sites use. Counted on their own, so the core total
// stays comparable.
const newTabOf = (r, after = 0) => {
  for (let i = r.texts.length - 1; i >= after; i--) {
    const match = /New (?:tab|popup window) (\d+)/.exec(r.texts[i]);
    if (match) return Number(match[1]);
  }
  return null;
};
// An action whose error the agent reads and works around.
const attempt = (r, name, params) => r.call(name, params).then(() => true, () => false);

const HARD_TASKS = {
  async combo(r, base) {
    const tab = tabOf(await r.call('open_tab', { url: `${base}/combo`, visible: VISIBLE }));
    await r.call('click', { tab, ref: refOf(r, 'combobox "Color"') });
    if (!seenText(r, /option "Green"/)) await r.call('snapshot', { tab });
    await r.call('click', { tab, ref: refOf(r, 'option "Green"') });
    if (!seenText(r, /Color: Green/)) throw new Error('color not chosen');
    return tab;
  },

  async hover(r, base) {
    const tab = tabOf(await r.call('open_tab', { url: `${base}/menu`, visible: VISIBLE }));
    await r.call('hover', { tab, ref: refOf(r, 'link "Products"') });
    if (!seenText(r, /link "Laptops"/)) await r.call('snapshot', { tab });
    await r.call('click', { tab, ref: refOf(r, 'link "Laptops"') });
    if (!seenText(r, /Showing laptops/)) throw new Error('submenu item not used');
    return tab;
  },

  async shadow(r, base) {
    const tab = tabOf(await r.call('open_tab', { url: `${base}/shadow`, visible: VISIBLE }));
    await r.call('type', { tab, ref: refOf(r, 'textbox "Your email"'), text: 'tim@example.com' });
    await r.call('click', { tab, ref: refOf(r, 'button "Subscribe"') });
    if (!seenText(r, /Subscribed tim@example.com/)) throw new Error('not subscribed');
    return tab;
  },

  async editor(r, base) {
    const tab = tabOf(await r.call('open_tab', { url: `${base}/editor`, visible: VISIBLE }));
    await r.call('type', { tab, ref: refOf(r, 'textbox'), text: 'Hello from Still' });
    await r.call('click', { tab, ref: refOf(r, 'button "Publish"') });
    if (!seenText(r, /Published: Hello from Still/)) throw new Error(`text did not land: ${r.texts.at(-1).slice(-300)}`);
    return tab;
  },

  async react(r, base) {
    const tab = tabOf(await r.call('open_tab', { url: `${base}/react`, visible: VISIBLE }));
    await r.call('type', { tab, ref: refOf(r, 'combobox "Destination"'), text: 'ber' });
    if (!seenText(r, /option "Berlin"/)) await r.call('wait_for', { tab, text: 'Berlin' });
    await r.call('click', { tab, ref: refOf(r, 'option "Berlin"') });
    if (!seenText(r, /Selected Berlin \(state: Berlin\)/)) throw new Error('state not updated');
    return tab;
  },

  async popup(r, base) {
    const tab = tabOf(await r.call('open_tab', { url: `${base}/popup`, visible: VISIBLE }));
    let mark = r.texts.length;
    await r.call('click', { tab, ref: refOf(r, 'link "Read the terms"') });
    let terms = newTabOf(r, mark);
    if (!terms) terms = newTabOf(r, r.texts.push(await r.call('tabs', {})) - 1);
    if (!terms) throw new Error('new tab not reported');
    try {
      if (!seenText(r, /button "Accept terms"/)) await r.call('snapshot', { tab: terms });
      await r.call('click', { tab: terms, ref: refOf(r, 'button "Accept terms"') });
      if (!seenText(r, /Terms accepted/)) throw new Error('terms not accepted');
    } finally { await r.call('close_tab', { tab: terms }).catch(() => {}); }
    mark = r.texts.length;
    await r.call('click', { tab, ref: refOf(r, 'button "Open chat"') });
    const chat = newTabOf(r, mark);
    if (!chat) throw new Error('popup not reported');
    try {
      if (!seenText(r, /textbox "Message"/)) await r.call('snapshot', { tab: chat });
      await r.call('type', { tab: chat, ref: refOf(r, 'textbox "Message"'), text: 'Hi there', submit: false });
      await r.call('click', { tab: chat, ref: refOf(r, 'button "Send"') });
      if (!seenText(r, /You said: Hi there/)) throw new Error('chat message not sent');
    } finally { await r.call('close_tab', { tab: chat }).catch(() => {}); }
    return tab;
  },

  async feed(r, base) {
    const tab = tabOf(await r.call('open_tab', { url: `${base}/feed`, visible: VISIBLE }));
    for (let i = 0; i < 10 && !seenText(r, /Item 60\b/); i++) await r.call('scroll', { tab, direction: 'down', amount: 2000 });
    const block = await r.call('find', { tab, text: 'Item 60' });
    const ref = /button "Like" \[ref=((?:f\d+)?e\d+)\]/.exec(block)?.[1];
    if (!ref) throw new Error('item 60 not found');
    await r.call('click', { tab, ref });
    if (!seenText(r, /Liked item 60/)) throw new Error('wrong item');
    return tab;
  },

  async xframe(r, base) {
    const tab = tabOf(await r.call('open_tab', { url: `${base}/xo`, visible: VISIBLE }));
    if (!seenText(r, /Your name/)) await r.call('snapshot', { tab });
    await r.call('fill_form', { tab, fields: [{ ref: refOf(r, 'textbox "Your name"'), value: 'Tim' }, { ref: refOf(r, 'combobox "Seats"'), value: '2' }] });
    await r.call('click', { tab, ref: refOf(r, 'button "Book"') });
    if (!seenText(r, /Booked 2 seats for Tim/)) throw new Error('not booked');
    return tab;
  },

  async banner(r, base) {
    const tab = tabOf(await r.call('open_tab', { url: `${base}/banner`, visible: VISIBLE }));
    if (await attempt(r, 'click', { tab, ref: refOf(r, 'button "Claim offer"') })) throw new Error('click went through the cookie wall');
    if (!/cookie/i.test(r.texts.at(-1))) throw new Error(`error does not say what covers it: ${r.texts.at(-1).slice(0, 300)}`);
    await r.call('click', { tab, ref: refOf(r, 'button "Accept all"') });
    await r.call('click', { tab, ref: refOf(r, 'button "Claim offer"') });
    if (!seenText(r, /Offer claimed/)) throw new Error('offer not claimed');
    return tab;
  },

  async dialogs(r, base) {
    const tab = tabOf(await r.call('open_tab', { url: `${base}/dialogs`, visible: VISIBLE }));
    await r.call('click', { tab, ref: refOf(r, 'button "Delete report.pdf"') });
    if (!/confirm dialog/.test(r.texts.at(-1))) throw new Error(`confirm not reported: ${r.texts.at(-1).slice(0, 300)}`);
    await r.call('handle_dialog', { tab, accept: true });
    if (!/alert dialog/.test(r.texts.at(-1))) throw new Error(`alert not reported: ${r.texts.at(-1).slice(0, 300)}`);
    await r.call('handle_dialog', { tab, accept: true });
    if (!seenText(r, /report.pdf was deleted/)) throw new Error('not deleted');
    return tab;
  }
};

// Using a page with the mouse and keyboard the way a person does: custom
// dropdowns, a box that wakes up on focus, drawing, drag and drop, sliders.
const HANDS_TASKS = {
  async mselect(r, base) {
    const tab = tabOf(await r.call('open_tab', { url: `${base}/mselect`, visible: VISIBLE }));
    await r.call('select_option', { tab, ref: refOf(r, 'combobox "Age"'), values: ['Twenty'] });
    const last = r.texts.at(-1);
    if (!/Age: Twenty/.test(last)) throw new Error(`not chosen: ${last.slice(0, 300)}`);
    if (/option "Twenty"/.test(last)) throw new Error('closed menu still shown');
    await r.call('click', { tab, ref: refOf(r, 'combobox "Age"') });
    if (r.texts.at(-1).length > 1500) throw new Error(`open menu returned ${r.texts.at(-1).length} chars`);
    await r.call('click', { tab, ref: refOf(r, 'option "Thirty"') });
    if (!/Age: Thirty/.test(r.texts.at(-1)) || /option "Thirty"/.test(r.texts.at(-1))) throw new Error(`second choice wrong: ${r.texts.at(-1).slice(0, 300)}`);
    return tab;
  },

  async lazy(r, base) {
    const tab = tabOf(await r.call('open_tab', { url: `${base}/lazy`, visible: VISIBLE }));
    await r.call('select_option', { tab, ref: refOf(r, 'combobox "Search"'), values: ['Berlin'] });
    if (!seenText(r, /Opened Berlin/)) throw new Error(`no suggestion picked: ${r.texts.at(-1).slice(0, 300)}`);
    return tab;
  },

  async draw(r, base) {
    const tab = tabOf(await r.call('open_tab', { url: `${base}/draw`, visible: VISIBLE }));
    const canvas = /img \[ref=((?:f\d+)?e\d+)\] \[canvas/.exec(r.texts.at(-1))?.[1];
    if (!canvas) throw new Error('canvas not in the snapshot');
    await r.call('mouse', { tab, ref: canvas, gesture: 'drag', strokes: [[[50, 50], [350, 50], [350, 250], [50, 250], [50, 50]], [[100, 100], [300, 200]]] });
    const drawn = /Drew (\d+) strokes, (\d+) px/.exec(r.texts.at(-1));
    if (!drawn || drawn[1] !== '2' || Math.abs(Number(drawn[2]) - 1224) > 20) throw new Error(`drawing wrong: ${drawn?.[0] || r.texts.at(-1).slice(0, 200)}`);
    return tab;
  },

  async board(r, base) {
    const tab = tabOf(await r.call('open_tab', { url: `${base}/board`, visible: VISIBLE }));
    const card = /\[ref=((?:f\d+)?e\d+)\][^\n]*: Fix login/.exec(r.texts.at(-1))?.[1];
    await r.call('drag', { tab, from: card, to: refOf(r, '"Done"') });
    if (!seenText(r, /Moved Fix login/)) throw new Error('card not moved');
    return tab;
  },

  async volume(r, base) {
    const tab = tabOf(await r.call('open_tab', { url: `${base}/volume`, visible: VISIBLE }));
    await r.call('fill_form', { tab, fields: [{ ref: refOf(r, 'slider "Volume"'), value: 65 }] });
    if (!seenText(r, /Volume 65/)) throw new Error(`slider wrong: ${r.texts.at(-1).slice(0, 200)}`);
    return tab;
  }
};

// ------------------------------------------------------------------- main

async function main() {
  let base2 = '';
  const handler = (req, res) => {
    const [route, query = ''] = req.url.split('?');
    const q = new URLSearchParams(query);
    if (route === '/api/cities') {
      const names = ['Berlin', 'Bern', 'Bergen', 'Barcelona', 'Boston'].filter((n) => n.toLowerCase().startsWith((q.get('q') || '').toLowerCase()));
      setTimeout(() => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(names)); }, 150);
      return;
    }
    if (route === '/api/feed') {
      const from = Number(q.get('from')) || 0;
      setTimeout(() => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(Array.from({ length: 20 }, (_, i) => from + i + 1))); }, 200);
      return;
    }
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
    const site = SITES[route];
    const body = typeof site === 'function' ? site({ base2 }) : site;
    res.writeHead(body ? 200 : 404, { 'Content-Type': 'text/html' });
    res.end(body || 'not found');
  };
  const server = http.createServer(handler);
  // A second server on another site, for cross-origin frames.
  const server2 = http.createServer(handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  await new Promise((r) => server2.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  base2 = `http://localhost:${server2.address().port}`;
  const s = await launch({ headless: true, marionette: false, prefs: process.env.STILL_AGENT_PROFILE ? { 'browser.dom.window.dump.enabled': true } : {} });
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
    const all = { ...TASKS, ...(toolNames.includes('batch') ? BATCH_TASKS : {}), ...(process.env.BENCH_HARD === '0' ? {} : HARD_TASKS), ...(toolNames.includes('mouse') ? HANDS_TASKS : {}) };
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
    server2.close();
  }

  // Report: median per task.
  const median = (xs) => { const a = [...xs].sort((x, y) => x - y); return a[Math.floor(a.length / 2)]; };
  const rows = [];
  let sumMs = 0, sumChars = 0, hardMs = 0, hardChars = 0, handsMs = 0, handsChars = 0, okAll = true;
  for (const [name, runs] of Object.entries(results)) {
    const ok = runs.every((r) => r.ok);
    okAll &&= ok;
    const ms = median(runs.map((r) => r.total));
    const chars = median(runs.map((r) => r.calls.reduce((n, c) => n + c.chars, 0)));
    const calls = median(runs.map((r) => r.calls.length));
    if (name in TASKS) { sumMs += ms; sumChars += chars; }
    if (name in HARD_TASKS) { hardMs += ms; hardChars += chars; }
    if (name in HANDS_TASKS) { handsMs += ms; handsChars += chars; }
    const perTool = {};
    for (const r of runs) for (const c of r.calls) (perTool[c.name] ||= []).push(c.ms);
    rows.push({ task: name, ok, ms: Math.round(ms), calls, chars, perTool: Object.fromEntries(Object.entries(perTool).map(([k, v]) => [k, Math.round(median(v))])), error: runs.find((r) => !r.ok)?.error || '' });
  }
  console.log(`\nStill agent benchmark (${VISIBLE ? 'visible tabs' : 'hidden agent tabs'}, median of ${RUNS})`);
  for (const row of rows) {
    console.log(`${row.ok ? 'ok  ' : 'FAIL'} ${row.task.padEnd(8)} ${String(row.ms).padStart(6)} ms  ${String(row.calls).padStart(2)} calls  ${String(row.chars).padStart(7)} chars  ${JSON.stringify(row.perTool)}${row.error ? `  ${row.error}` : ''}`);
  }
  console.log(`TOTAL (core tasks)  ${Math.round(sumMs)} ms  ${sumChars} chars  ${okAll ? 'all tasks passed' : 'SOME FAILED'}`);
  if (hardMs) console.log(`TOTAL (hard tasks)  ${Math.round(hardMs)} ms  ${hardChars} chars`);
  if (handsMs) console.log(`TOTAL (hands-on)    ${Math.round(handsMs)} ms  ${handsChars} chars`);
  if (JSON_OUT) fs.writeFileSync(JSON_OUT, JSON.stringify({ visible: VISIBLE, runs: RUNS, rows, sumMs, sumChars, hardMs, hardChars, handsMs, handsChars }, null, 2));
  if (!okAll) process.exitCode = 1;
}

main().catch((error) => { console.error(error); process.exitCode = 1; });

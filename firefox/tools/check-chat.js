// Checks Still's side chat on a disposable, headless profile: the entrance
// (the panel arrives over the page on the drawer curve, its contents a beat
// later, and takes its place beside the page once it lands: one reflow) and
// the shorter exit (the page takes its width back at once), the round composer
// island with concentric buttons, the model picker (grouped, searchable,
// with monochrome reasoning bars), a full turn with a fake ACP agent
// (streamed text, a Still tool step, a permission question, Markdown, the
// shimmering status line instead of dots), switching slots between two
// messages (each prompt lists every slot and the page now in focus), dictation with Firefox's fake
// microphone against a fake GridAPI (recording waveform, Esc cancels, Enter
// inserts the words), and closing. With --real, one plain reply from the
// real Codex adapter; with --t3, one real T3 Code thread.
// Captures go to firefox/.local/checks/chat-*.png.
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const assert = require('node:assert/strict');
const { launch } = require('./session');

const out = path.join(__dirname, '..', '.local', 'checks');
fs.mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const theme = process.env.STILL_CHECK_THEME || '';

async function until(m, script, ms = 8000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await m.run(script);
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for: ${script}`);
    await wait(120);
  }
}

// A stand-in for GridAPI's speech/transcribe: checks the WAV Still sends.
function fakeGridApi() {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      if (req.method !== 'POST' || req.url !== '/v1/speech/transcribe') { res.writeHead(404).end(); return; }
      const data = JSON.parse(body);
      const wav = Buffer.from(data.audio.replace(/^data:audio\/wav;base64,/, ''), 'base64');
      const info = { riff: wav.toString('ascii', 0, 4), wave: wav.toString('ascii', 8, 12), channels: wav.readUInt16LE(22), rate: wav.readUInt32LE(24), bits: wav.readUInt16LE(34), bytes: wav.readUInt32LE(40), project: data.project };
      seen.push(info);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'completed', done: true, text: 'book the morning flight' }));
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, seen, url: `http://127.0.0.1:${server.address().port}/` })));
}

async function main() {
  const grid = await fakeGridApi();
  const fake = { id: 'fake', name: 'Test agent', command: process.execPath, args: [path.join(__dirname, 'fake-acp-agent.js')] };
  const s = await launch({ headless: true, prefs: {
    'still.chat.agents': JSON.stringify([fake]), 'still.chat.agent': 'fake',
    'still.chat.dictation.endpoint': grid.url,
    'media.navigator.streams.fake': true, 'media.navigator.permission.disabled': true
  } });
  const m = s.marionette;
  const capture = async (name) => {
    const file = path.join(out, `chat-${theme ? `${theme}-` : ''}${name}.png`);
    fs.writeFileSync(file, Buffer.from(await m.screenshot(), 'base64'));
    console.log('captured', file);
  };
  try {
    await m.chrome();
    await m.run('window.resizeTo(1400, 860);');
    if (theme) await m.run('StillChrome.applyTheme(arguments[0]);', [theme]);
    await wait(2500);
    await m.run(`gBrowser.selectedBrowser.fixupAndLoadURIString(arguments[0], { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });`,
      ['data:text/html,' + encodeURIComponent('<title>Flight search</title><body style="margin:0;font:18px sans-serif;padding:80px;background:#f4f1ea"><h1>Flights to Lisbon</h1><p>From 89 EUR</p><button>Search</button></body>')]);
    await wait(1200);

    // ---- opening with the Ctrl+E command: the entrance
    assert.ok(await m.run('return !!document.getElementById("still-cmd-chat") && document.getElementById("key_search")?.getAttribute("command") === "still-cmd-chat";'), 'Ctrl+E is bound to the chat');
    const entrance = await m.run(`document.getElementById("still-cmd-chat").doCommand();
      const panel = document.getElementById("still-chat");
      const own = panel.getAnimations()[0]?.effect.getTiming();
      const parts = [".chat-head", ".chat-scroll", ".chat-composer"].map((sel) => panel.querySelector(sel).getAnimations().find((a) => a instanceof Animation && !(a instanceof CSSAnimation))?.effect.getTiming());
      return { page: Math.round(gBrowser.selectedBrowser.getBoundingClientRect().width), floating: panel.classList.contains("floating"), width: Math.round(panel.getBoundingClientRect().width),
        own: own && { duration: own.duration, easing: own.easing }, parts: parts.map((t) => t && { delay: t.delay, duration: t.duration, easing: t.easing }),
        keyframe: panel.getAnimations()[0]?.effect.getKeyframes()[0]?.translate };`);
    console.log('entrance', JSON.stringify(entrance));
    assert.ok(entrance.page === 1400 && entrance.floating, 'the panel slides in over the page, which does not reflow while it moves');
    assert.equal(entrance.own?.easing, 'cubic-bezier(0.32, 0.72, 0, 1)', 'the panel arrives on the drawer curve');
    assert.equal(entrance.own?.duration, 380);
    assert.match(entrance.keyframe || '', /^\d+px/, 'it starts beyond the edge');
    assert.ok(entrance.parts.every((part, i) => part && part.delay === 80 + i * 45 && part.duration === 360), 'header, conversation and composer follow, staggered');
    await wait(700);
    const opened = await m.run(`const panel = document.getElementById("still-chat"); const box = panel.getBoundingClientRect();
      return { open: StillChat.isOpen(), hidden: panel.hidden, floating: panel.classList.contains("floating"), width: Math.round(box.width), right: Math.round(box.right), page: Math.round(gBrowser.selectedBrowser.getBoundingClientRect().width), context: panel.querySelector(".chat-context-title").textContent, moving: panel.getAnimations({ subtree: true }).filter((a) => a.playState === "running" && !(a instanceof CSSAnimation)).length };`);
    console.log('opened', JSON.stringify(opened));
    assert.ok(opened.open && !opened.hidden && !opened.floating, 'the chat is open beside the page');
    assert.equal(opened.right, 1400);
    assert.equal(opened.moving, 0, 'the entrance is over');
    assert.ok(opened.page <= 1400 - opened.width + 2, 'the page makes room for it');
    assert.equal(opened.context, 'Flight search');

    // ---- the round composer island: empty, only the mic; text brings send
    await until(m, 'return !document.querySelector("#still-chat .chat-mic").hidden;');
    const shape = (button) => `const q = (s) => document.querySelector("#still-chat " + s);
      const field = q(".chat-island"), b = q("${button}").getBoundingClientRect(), f = field.getBoundingClientRect(), cs = getComputedStyle(field), send = q(".chat-send");
      return { radius: parseFloat(cs.borderTopRightRadius), height: Math.round(f.height), inset: Math.round(f.right - b.right), insetBottom: Math.round(f.bottom - b.bottom),
        button: Math.round(b.width), buttonRadius: getComputedStyle(q("${button}")).borderTopLeftRadius, sendShown: getComputedStyle(send).visibility === "visible" && Math.round(send.getBoundingClientRect().width) > 0,
        mic: Math.round(q(".chat-mic").getBoundingClientRect().right), dots: document.querySelectorAll("#still-chat .chat-dots").length };`;
    const bare = await m.run(shape('.chat-mic'));
    console.log('island empty', JSON.stringify(bare));
    assert.equal(bare.height, 46, 'a one-line island is a pill');
    assert.equal(bare.radius, bare.height / 2);
    assert.ok(!bare.sendShown, 'an empty field shows no send button');
    assert.deepEqual([bare.button, bare.buttonRadius], [32, '50%']);
    assert.equal(bare.inset, bare.insetBottom, 'the mic sits at the end, equally far from both edges');
    assert.equal(bare.radius - bare.inset, bare.button / 2, 'the mic is concentric with the island\'s end');
    // Enter on an empty field does nothing.
    await m.run('const i = document.querySelector("#still-chat .chat-input"); i.focus(); i.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));');
    assert.equal(await m.run('return document.querySelectorAll("#still-chat .chat-user").length;'), 0, 'Enter with nothing typed sends nothing');
    // Typing: send pops in at the end and the mic slides left.
    const popping = await m.run(`const i = document.querySelector("#still-chat .chat-input"); i.value = "Hi"; i.dispatchEvent(new Event("input"));
      const send = document.querySelector("#still-chat .chat-send"); const cs = getComputedStyle(send);
      return { transition: cs.transitionDuration, easing: cs.transitionTimingFunction, moving: send.getAnimations().map((a) => a.transitionProperty).sort().join() };`);
    console.log('send pops in', JSON.stringify(popping));
    assert.match(popping.moving, /opacity.*scale.*width/, 'send fades, scales and opens its place');
    assert.match(popping.transition, /^0\.18s/, 'in 180 ms');
    await wait(400);
    const island = await m.run(shape('.chat-send'));
    console.log('island typed', JSON.stringify(island));
    assert.ok(island.sendShown, 'text brings the send button');
    assert.equal(island.inset, island.insetBottom, 'send sits equally far from both edges');
    assert.equal(island.radius - island.inset, island.button / 2, 'send is concentric with the island\'s end');
    assert.equal(bare.mic - island.mic, 34, 'the mic slid left by one button and the gap');
    const clearing = await m.run(`const i = document.querySelector("#still-chat .chat-input"); i.value = ""; i.dispatchEvent(new Event("input"));
      return getComputedStyle(document.querySelector("#still-chat .chat-send")).transitionDuration;`);
    assert.match(clearing, /^0\.13s/, 'clearing the field reverses it, faster');
    await wait(300);
    assert.ok(!(await m.run(shape('.chat-mic'))).sendShown, 'cleared: the send button is gone again');

    // ---- the model picker: grouped, searchable, with reasoning bars
    await until(m, 'return document.querySelector("#still-chat .chat-picker-name")?.textContent === "Fast model";');
    await until(m, 'return StillChat.dictation().backend?.id;');
    await capture('empty');
    const pickerShape = await m.run(`const p = document.querySelector("#still-chat .chat-picker");
      return { logo: !!p.querySelector(".chat-logo"), level: p.querySelector(".chat-picker-level")?.textContent, label: p.getAttribute("aria-label") };`);
    console.log('picker', JSON.stringify(pickerShape));
    assert.ok(pickerShape.logo, 'the picker shows the harness logo');
    assert.equal(pickerShape.level, 'Medium', 'the chip names the reasoning level in words');
    assert.match(pickerShape.label, /reasoning medium/);
    await m.run('document.querySelector("#still-chat .chat-picker").click();');
    await wait(300);
    const sheet = await m.run(`const menu = document.querySelector("#still-chat .chat-menu"), picker = document.querySelector("#still-chat .chat-picker");
      const box = (n) => n.getBoundingClientRect(), css = (n) => getComputedStyle(n);
      const slider = menu.querySelector(".chat-effort");
      const footer = menu.querySelector(".chat-menu-footer"), list = menu.querySelector(".chat-menu-list");
      return { above: menu.classList.contains("above") && box(menu).bottom <= box(picker).top,
        group: menu.querySelector(".chat-menu-group > span:last-child")?.textContent, rows: [...menu.querySelectorAll(".chat-menu-item:not([hidden])")].map((n) => n.textContent),
        more: menu.querySelector(".chat-menu-more")?.textContent, search: !!menu.querySelector(".chat-menu-search input"),
        effort: slider.querySelector('[aria-checked="true"]')?.getAttribute("aria-label"), role: slider.getAttribute("role"), focused: document.activeElement?.textContent,
        radius: css(menu).borderTopLeftRadius, sheetBg: css(menu).backgroundColor, rowRadius: css(menu.querySelector(".chat-menu-item")).borderTopLeftRadius, rowHeight: Math.round(box(menu.querySelector(".chat-menu-item")).height),
        footer: { bg: css(footer).backgroundColor, rule: css(footer).borderTopWidth, gap: Math.round(box(footer).top - box(list).bottom),
          headAbove: box(footer.querySelector(".chat-effort-head")).bottom <= box(slider).top },
        track: { h: Math.round(box(slider).height), w: Math.round(box(slider).width), radius: css(slider).borderTopLeftRadius, pad: css(slider).paddingTop, bg: css(slider).backgroundColor,
          inset: Math.round(box(menu).right - box(slider).right), text: css(menu).color, muted: css(menu.querySelector('.chat-effort-seg[aria-checked="false"]')).color },
        segments: [...slider.querySelectorAll(".chat-effort-seg")].map((n) => ({ text: n.textContent, label: n.getAttribute("aria-label"), checked: n.getAttribute("aria-checked"), role: n.getAttribute("role"),
          h: Math.round(box(n).height), radius: css(n).borderTopLeftRadius, color: css(n).color })),
        glide: { left: Math.round(box(slider.querySelector(".chat-effort-glide")).left - box(slider.querySelector('.chat-effort-seg[aria-checked="true"]')).left),
          w: Math.round(box(slider.querySelector(".chat-effort-glide")).width - box(slider.querySelector('.chat-effort-seg[aria-checked="true"]')).width),
          transition: css(slider.querySelector(".chat-effort-glide")).transitionDuration + " " + css(slider.querySelector(".chat-effort-glide")).transitionTimingFunction },
        ticks: slider.querySelectorAll(".chat-effort-ticks, .chat-effort-thumb, .chat-effort-bars").length,
        toggle: menu.querySelector(".chat-toggle") && { name: menu.querySelector(".chat-toggle").textContent, role: menu.querySelector(".chat-toggle").getAttribute("role"), checked: menu.querySelector(".chat-toggle").getAttribute("aria-checked") } };`);
    console.log('picker menu', JSON.stringify(sheet));
    assert.ok(sheet.above, 'the picker opens upward from the composer');
    assert.equal(sheet.group, 'Test agent');
    assert.deepEqual(sheet.rows, ['Fast model', 'Deep model', 'Archive model 1', 'Archive model 2', 'Archive model 3']);
    assert.equal(sheet.more, '6 more');
    assert.ok(sheet.search, 'a long list can be searched');
    assert.equal(sheet.effort, 'Medium');
    assert.equal(sheet.focused, 'Fast model', 'focus starts on the current model');
    assert.equal(parseFloat(sheet.radius), parseFloat(sheet.rowRadius) + 7, "the sheet is concentric with its pill rows");
    assert.equal(parseFloat(sheet.rowRadius), sheet.rowHeight / 2, "rows are pills");
    assert.match(sheet.sheetBg, /^(rgb\(\d+, \d+, \d+\)|color\(srgb [\d.]+ [\d.]+ [\d.]+\))$/, "the sheet is opaque");
    // Reasoning: its own section, a segmented control of words.
    assert.equal(sheet.footer.rule, '0px', 'no hairline above reasoning');
    assert.ok(sheet.footer.gap >= 8, 'space between the list and reasoning');
    assert.ok(sheet.footer.headAbove, 'label and level on one line above the control');
    assert.equal(sheet.role, 'radiogroup');
    assert.match(sheet.track.bg, /(rgba\(.+, |\/ )0\.08\)$/, 'the track is 8% text');
    assert.equal(sheet.track.pad, '3px');
    assert.equal(parseFloat(sheet.track.radius), sheet.track.h / 2, 'the track is a pill');
    assert.equal(parseFloat(sheet.radius), parseFloat(sheet.track.radius) + sheet.track.inset, 'the track is concentric with the sheet');
    assert.deepEqual(sheet.segments.map((n) => n.text), ['Low', 'Medium', 'High', 'XHigh'], 'a short word per level');
    assert.equal(sheet.segments[3].label, 'Extra high', 'the full name in aria');
    assert.ok(sheet.segments.every((n) => n.role === 'radio' && parseFloat(n.radius) + 3 === parseFloat(sheet.track.radius)), 'segments are concentric with the track');
    assert.deepEqual(sheet.segments.map((n) => n.checked), ['false', 'true', 'false', 'false']);
    assert.equal(sheet.segments[1].color, sheet.track.text, 'the chosen word is the text colour');
    assert.notEqual(sheet.track.muted, sheet.track.text, 'the others are muted');
    assert.deepEqual([sheet.glide.left, sheet.glide.w], [0, 0], 'the highlight sits behind the chosen word');
    assert.match(sheet.glide.transition, /^0\.24s.*cubic-bezier\(0\.77, 0, 0\.175, 1\)/, 'it slides 240 ms on the ease-in-out curve');
    assert.equal(sheet.ticks, 0, 'no bars, ticks or thumb');
    assert.deepEqual(sheet.toggle, { name: 'Ultracode', role: 'switch', checked: 'false' });
    await capture('picker');
    // Typing finds a model.
    await m.run(`const field = document.querySelector("#still-chat .chat-menu-search input"); field.focus(); field.value = "model 7"; field.dispatchEvent(new Event("input"));`);
    assert.deepEqual(await m.run('return [...document.querySelectorAll("#still-chat .chat-menu-item:not([hidden])")].map((n) => n.textContent);'), ['Archive model 7']);
    await m.run(`const field = document.querySelector("#still-chat .chat-menu-search input"); field.value = ""; field.dispatchEvent(new Event("input"));`);
    // Reasoning: the arrow key chooses the next word; the highlight slides,
    // and the same control stays (the agent's answer updates it in place).
    const glide = await m.run(`const group = document.querySelector("#still-chat .chat-effort"); group.querySelector('[aria-checked="true"]').focus(); group.dataset.mark = "kept";
      group.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
      return { sliding: group.querySelector(".chat-effort-glide").getAnimations().length, checked: group.querySelector('[aria-checked="true"]').getAttribute("aria-label"),
        focused: document.activeElement?.textContent, level: document.querySelector("#still-chat .chat-effort-name").textContent };`);
    console.log('reasoning', JSON.stringify(glide));
    assert.ok(glide.sliding > 0, 'the highlight slides to the next word');
    assert.deepEqual([glide.checked, glide.focused, glide.level], ['High', 'High', 'High']);
    await until(m, 'return Services.prefs.getStringPref("still.chat.choice.fake.effort", "") === "high";');
    await until(m, 'return document.querySelector("#still-chat .chat-picker-level")?.textContent === "High";');
    await wait(400);
    assert.equal(await m.run('return document.querySelector("#still-chat .chat-effort")?.dataset.mark;'), 'kept', 'the control is updated in place, not rebuilt');
    assert.ok(await m.run('return !document.querySelector("#still-chat .chat-menu").hidden;'), 'the picker stays open while reasoning changes');
    // A click chooses a word.
    await m.run('document.querySelector("#still-chat .chat-effort-seg").click();');
    await until(m, 'return Services.prefs.getStringPref("still.chat.choice.fake.effort", "") === "low";');
    // Six levels (T3's Claude) fit 260 px; more wrap into two balanced rows.
    const fits = await m.run(`const probe = (names, width) => { const sheet = document.querySelector("#still-chat .chat-menu"), group = sheet.querySelector(".chat-effort");
        const copy = group.cloneNode(false); copy.style.width = width + "px"; copy.style.setProperty("--columns", String(Math.ceil(names.length / 2)));
        for (const n of names) { const b = document.createElement("button"); b.className = "chat-effort-seg"; b.textContent = n; copy.append(b); }
        group.after(copy); copy.classList.remove("two-rows"); const one = copy.scrollWidth <= copy.clientWidth + 1, need = copy.scrollWidth;
        copy.classList.add("two-rows"); const rows = new Set([...copy.children].map((b) => Math.round(b.getBoundingClientRect().top))).size; const flat = copy.scrollWidth <= copy.clientWidth + 1;
        copy.remove(); return { one, need, rows, flat }; };
      return { six: probe(["Low", "Medium", "High", "XHigh", "Max", "Ultra"], 260), eight: probe(["Minimal", "Low", "Medium", "High", "XHigh", "Max", "Ultra", "Auto"], 260) };`);
    console.log('fit', JSON.stringify(fits));
    assert.ok(fits.six.one, 'six levels fit 260 px on one line');
    assert.ok(!fits.eight.one && fits.eight.rows === 2 && fits.eight.flat, 'more wrap into two rows, never a scroll');
    // Ultracode: a switch that turns purple.
    await m.run('document.querySelector("#still-chat .chat-toggle").click();');
    await until(m, 'return Services.prefs.getStringPref("still.chat.choice.fake.ultracode", "") === "true";');
    await wait(400);
    const ultra = await m.run(`const t = document.querySelector("#still-chat .chat-toggle");
      return { checked: t.getAttribute("aria-checked"), track: getComputedStyle(t.querySelector(".chat-switch")).backgroundColor, purple: getComputedStyle(document.getElementById("still-chat")).getPropertyValue("--chat-ultracode").trim() };`);
    console.log('ultracode', JSON.stringify(ultra));
    assert.deepEqual([ultra.checked, ultra.track, ultra.purple], ['true', 'rgb(139, 92, 246)', '#8b5cf6'], 'Ultracode on is purple');
    // Arrow keys reach the slider and the switch from the rows.
    await m.run('document.querySelector("#still-chat .chat-menu-item").focus(); document.querySelector("#still-chat .chat-menu").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));');
    assert.ok(await m.run('return document.activeElement?.classList.contains("chat-toggle");'), 'arrow up from the first row wraps to the switch');
    await m.run('document.querySelector("#still-chat .chat-menu").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));');
    assert.equal(await m.run('return document.activeElement?.getAttribute("role") + " " + document.activeElement?.textContent;'), 'radio Low', 'and up again reaches the chosen reasoning word');
    await m.run('[...document.querySelectorAll("#still-chat .chat-menu-item")].find((n) => n.textContent === "Deep model").click();');
    await until(m, 'return document.querySelector("#still-chat .chat-picker-name")?.textContent === "Deep model";');
    assert.equal(await m.run('return Services.prefs.getStringPref("still.chat.choice.fake.model", "");'), 'deep', 'the choice is remembered');
    assert.ok(await m.run('return document.querySelector("#still-chat .chat-menu").hidden && document.activeElement === document.querySelector("#still-chat .chat-picker");'), 'a pick closes the menu and returns focus');

    // ---- a full turn with the fake agent
    await m.run(`const input = document.querySelector("#still-chat .chat-input"); input.focus(); input.value = "Find the cheapest flight on this page"; input.dispatchEvent(new Event("input"));
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));`);
    const working = await until(m, `const t = document.querySelector("#still-chat .chat-status-text");
      return t && { text: t.textContent, animation: getComputedStyle(t).animationName, dots: document.querySelectorAll("#still-chat .chat-dots, #still-chat .chat-status i").length };`);
    console.log('working', JSON.stringify(working));
    assert.equal(working.animation, 'chat-shimmer', 'the status line shimmers like the agent pill');
    assert.equal(working.dots, 0, 'no status dots');
    const stop = await m.run(`const send = document.querySelector("#still-chat .chat-send");
      return { label: send.getAttribute("aria-label"), visible: getComputedStyle(send).visibility, field: document.querySelector("#still-chat .chat-input").value };`);
    assert.deepEqual(stop, { label: 'Stop', visible: 'visible', field: '' }, 'stop shows while the agent works, even with an empty field');
    await until(m, 'return !!document.querySelector("#still-chat .chat-permission .chat-option.primary");');
    const mid = await m.run(`return { steps: [...document.querySelectorAll("#still-chat .chat-step")].map((n) => n.textContent + ":" + n.dataset.status),
      text: document.querySelector("#still-chat .chat-text")?.textContent, busy: document.getElementById("still-chat").classList.contains("busy") };`);
    console.log('mid-turn', JSON.stringify(mid));
    assert.deepEqual(mid.steps, ['Read the page:completed']);
    assert.equal(mid.text, 'Looking at the page first.');
    assert.ok(mid.busy);
    await capture('permission');
    await m.run('document.querySelector("#still-chat .chat-permission .chat-option.primary").click();');
    await until(m, 'return !document.getElementById("still-chat").classList.contains("busy");');
    await wait(200);
    const done = await m.run(`const texts = [...document.querySelectorAll("#still-chat .chat-text")];
      const last = texts[texts.length - 1];
      return { blocks: texts.length, strong: last.querySelector("strong")?.textContent, items: [...last.querySelectorAll("li")].map((li) => li.textContent),
        link: last.querySelector("a.chat-link")?.getAttribute("href"), steps: [...document.querySelectorAll("#still-chat .chat-step")].map((n) => n.textContent + ":" + n.dataset.status),
        status: document.querySelectorAll("#still-chat .chat-status").length };`);
    console.log('done', JSON.stringify(done));
    assert.equal(done.strong, 'deep');
    assert.match(done.items[0], /^Page: tab \d+ \(slot 1\), "Flight search"/);
    assert.equal(done.items[1], 'Click: allowed');
    assert.equal(done.link, 'https://example.com/result');
    assert.deepEqual(done.steps, ['Read the page:completed', 'Clicked:completed']);
    assert.equal(done.status, 0, 'the status line goes when the reply is done');
    assert.deepEqual(done.items.slice(2), ['Slots: 1', 'Front: * 1. "Flight search"'], 'the agent hears about every slot');
    await capture('reply');

    // ---- switching slots mid-conversation: the next message carries the
    // browser as it is then (all slots, the new page in focus), and the chip
    // follows the current slot.
    await m.run(`StillChrome.openNewSlot({ url: arguments[0] });`, ['data:text/html,' + encodeURIComponent('<title>Hotels in Lisbon</title><h1>Hotels</h1>')]);
    await until(m, 'return gBrowser.selectedTab.label === "Hotels in Lisbon" && StillChrome.slotTabs().length === 2;');
    await until(m, 'return document.querySelector("#still-chat .chat-context-title").textContent === "Hotels in Lisbon";');
    await m.run(`const input = document.querySelector("#still-chat .chat-input"); input.focus(); input.value = "What page is this?"; input.dispatchEvent(new Event("input"));
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));`);
    await until(m, 'return !!document.querySelector("#still-chat .chat-permission:not(.answered) .chat-option.primary");');
    await m.run('document.querySelector("#still-chat .chat-permission:not(.answered) .chat-option.primary").click();');
    await until(m, 'return !document.getElementById("still-chat").classList.contains("busy");');
    await wait(200);
    const second = await m.run(`const texts = [...document.querySelectorAll("#still-chat .chat-text")]; const last = texts[texts.length - 1];
      const users = [...document.querySelectorAll("#still-chat .chat-user-page")];
      return { items: [...last.querySelectorAll("li")].map((li) => li.textContent), bubblePage: users[users.length - 1]?.textContent };`);
    console.log('after switching slots', JSON.stringify(second));
    assert.match(second.items[0], /^Page: tab \d+ \(slot 2\), "Hotels in Lisbon"/, 'the second prompt names the new current page');
    assert.deepEqual(second.items.slice(2), ['Slots: 2', 'Front: * 2. "Hotels in Lisbon"'], 'and lists all slots with the new one marked');
    assert.equal(second.bubblePage, 'Hotels in Lisbon');
    await m.run('gBrowser.selectedTab = StillChrome.slotTabs()[0];');
    await until(m, 'return document.querySelector("#still-chat .chat-context-title").textContent === "Flight search";');

    // ---- dictation: Firefox's fake microphone, a fake GridAPI
    const mic = await m.run('const b = document.querySelector("#still-chat .chat-mic"); return { hidden: b.hidden, title: b.title, backend: StillChat.dictation().backend };');
    console.log('mic', JSON.stringify(mic));
    assert.ok(!mic.hidden && mic.backend.id === 'gridapi', 'the mic shows with GridAPI for a direct agent');
    await m.run('const input = document.querySelector("#still-chat .chat-input"); input.value = "Please"; input.dispatchEvent(new Event("input")); input.focus(); input.setSelectionRange(6, 6); document.querySelector("#still-chat .chat-mic").click();');
    await until(m, 'return document.getElementById("still-chat").dataset.dictation === "recording";');
    await wait(1200);
    const recording = await m.run(`const c = document.querySelector("#still-chat .chat-wave-canvas"); const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
      let ink = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 0) ink++;
      return { ink, time: document.querySelector("#still-chat .chat-wave-time").textContent, pressed: document.querySelector("#still-chat .chat-mic").getAttribute("aria-pressed"),
        cancel: getComputedStyle(document.querySelector("#still-chat .chat-rec-cancel")).display, send: document.querySelector("#still-chat .chat-send").disabled };`);
    console.log('recording', JSON.stringify(recording));
    assert.ok(recording.ink > 50, 'the waveform draws the live level');
    assert.equal(recording.pressed, 'true');
    assert.equal(recording.cancel, 'grid', 'a cancel button appears');
    assert.ok(recording.send, 'send waits while recording');
    await capture('dictation');
    // Esc cancels without sending anything.
    await m.run('document.querySelector("#still-chat .chat-mic").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));');
    await until(m, 'return !document.getElementById("still-chat").dataset.dictation;');
    assert.equal(await m.run('return document.querySelector("#still-chat .chat-input").value;'), 'Please');
    assert.equal(grid.seen.length, 0, 'a cancelled recording is never sent');
    // Enter stops and inserts the words where the cursor was.
    await m.run('const input = document.querySelector("#still-chat .chat-input"); input.focus(); input.setSelectionRange(6, 6); document.querySelector("#still-chat .chat-mic").click();');
    await until(m, 'return document.getElementById("still-chat").dataset.dictation === "recording";');
    await wait(1000);
    await m.run('document.querySelector("#still-chat .chat-mic").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));');
    await until(m, 'return !document.getElementById("still-chat").dataset.dictation;', 15000);
    const dictated = await m.run('return { value: document.querySelector("#still-chat .chat-input").value, hint: document.querySelector("#still-chat .chat-hint").textContent };');
    console.log('dictated', JSON.stringify(dictated), JSON.stringify(grid.seen));
    assert.equal(dictated.value, 'Please book the morning flight');
    assert.equal(grid.seen.length, 1);
    assert.deepEqual({ ...grid.seen[0], bytes: undefined }, { riff: 'RIFF', wave: 'WAVE', channels: 1, rate: 16000, bits: 16, bytes: undefined, project: 'Still' });
    assert.ok(grid.seen[0].bytes > 16000 * 2 * 0.5, 'about a second of 16 kHz audio');
    await m.run('const input = document.querySelector("#still-chat .chat-input"); input.value = ""; input.dispatchEvent(new Event("input"));');

    // ---- closing: the page gets its width back at once, the panel leaves
    const leaving = await m.run(`document.querySelector('#still-chat [aria-label="Close side chat"]').click();
      const panel = document.getElementById("still-chat"); const t = panel.getAnimations()[0]?.effect.getTiming();
      return { page: Math.round(gBrowser.selectedBrowser.getBoundingClientRect().width), floating: panel.classList.contains("floating"), duration: t?.duration, easing: t?.easing };`);
    console.log('leaving', JSON.stringify(leaving));
    assert.equal(leaving.page, 1400, 'the page takes its full width at once');
    assert.ok(leaving.floating);
    assert.ok(leaving.duration < 380 && leaving.easing === 'cubic-bezier(0.42, 0, 1, 1)', 'a shorter ease-in exit');
    await wait(500);
    assert.ok(await m.run('return !StillChat.isOpen() && document.getElementById("still-chat").hidden;'), 'the close button closes it');
    await m.run('Services.prefs.setStringPref("still.utility.mode", "chat"); StillChrome.state.utilityMode = "chat"; document.querySelector(".utility-button").click();');
    await wait(700);
    assert.ok(await m.run('return StillChat.isOpen();'), 'the universal button opens it');
    assert.equal(await m.run('return document.querySelectorAll("#still-chat .chat-user").length;'), 2, 'the conversation is kept');
    // Reopening mid-exit turns the panel around from where it is.
    const turned = await m.run(`document.getElementById("still-cmd-chat").doCommand();
      const panel = document.getElementById("still-chat");
      return new Promise((resolve) => setTimeout(() => { document.getElementById("still-cmd-chat").doCommand();
        const k = panel.getAnimations()[0]?.effect.getKeyframes()[0]?.translate; resolve({ open: StillChat.isOpen(), from: parseFloat(k), floating: panel.classList.contains("floating") }); }, 80));`);
    console.log('turned', JSON.stringify(turned));
    assert.ok(turned.open && turned.from > 0 && turned.from < 400, 'it comes back from where it was');
    await wait(600);
    assert.ok(await m.run('return !document.getElementById("still-chat").classList.contains("floating") && Math.round(gBrowser.selectedBrowser.getBoundingClientRect().width) === 1000;'), 'and settles beside the page');
    await m.run('document.getElementById("still-cmd-chat").doCommand();');
    await wait(500);
    assert.ok(await m.run('return !StillChat.isOpen();'), 'Ctrl+E closes it again');
    console.log('chat checks passed');

    if (process.argv.includes('--real')) {
      // ---- the real Codex adapter answers (no tool use)
      await m.run('StillChat.open();');
      await wait(500);
      await m.run('document.querySelector("#still-chat .chat-agent").click();');
      await wait(250);
      await m.run('[...document.querySelectorAll("#still-chat .chat-menu-item")].find((n) => n.textContent.startsWith("Codex")).click();');
      await until(m, 'return !document.querySelector("#still-chat .chat-picker").hidden || document.querySelector("#still-chat .chat-error")?.textContent;', 60000);
      await m.run(`const input = document.querySelector("#still-chat .chat-input"); input.value = "Without using any tools, reply with exactly the word: ready"; input.dispatchEvent(new Event("input"));
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));`);
      try {
        await until(m, 'return !document.getElementById("still-chat").classList.contains("busy") && document.querySelectorAll("#still-chat .chat-user").length;', 120000);
      } catch (error) {
        console.log('panel:', await m.run('return document.querySelector("#still-chat .chat-scroll").innerText;'));
        await capture('codex-stuck');
        throw error;
      }
      const reply = await m.run('const t = [...document.querySelectorAll("#still-chat .chat-text")]; return (t[t.length - 1]?.textContent || document.querySelector("#still-chat .chat-error")?.textContent || "").trim();');
      console.log('codex replied', JSON.stringify(reply));
      assert.match(reply, /ready/i);
      await capture('codex');
      console.log('codex check passed');
    }
    if (process.argv.includes('--t3')) {
      // ---- T3 Code: one real thread in T3's "No project"
      await m.run('StillChat.open();');
      await wait(300);
      await m.run('document.querySelector("#still-chat .chat-agent").click();');
      await wait(250);
      await m.run('[...document.querySelectorAll("#still-chat .chat-menu-item")].find((n) => n.textContent.startsWith("T3 Code")).click();');
      await wait(800);
      await m.run(`const input = document.querySelector("#still-chat .chat-input"); input.value = "Check from Still's side chat. Without using any tools, reply with exactly the word: ready"; input.dispatchEvent(new Event("input"));
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));`);
      try {
        await until(m, 'return !document.getElementById("still-chat").classList.contains("busy") && document.querySelectorAll("#still-chat .chat-user").length;', 240000);
      } catch (error) {
        console.log('panel:', await m.run('return document.querySelector("#still-chat .chat-scroll").innerText;'));
        throw error;
      }
      const reply = await m.run('const t = [...document.querySelectorAll("#still-chat .chat-text")]; return (t[t.length - 1]?.textContent || document.querySelector("#still-chat .chat-error")?.textContent || "").trim();');
      console.log('t3 replied', JSON.stringify(reply.slice(-300)), await m.run('return document.querySelector("#still-chat .chat-picker-name")?.textContent;'));
      assert.match(reply, /^ready\.?$/i);
      await capture('t3');
      console.log('t3 check passed');
    }
  } finally {
    await s.stop();
    grid.server.close();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });

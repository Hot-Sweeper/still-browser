// `still mcp`: an MCP server (stdio) that lets agents such as Claude Code,
// Codex or T3 Code use Still, the person's own browser, with their sign-ins.
// Every tool forwards to the agent bridge inside Still (StillAgent.sys.mjs).
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const z = require('zod');
const { StillClient } = require('./client');
const view = require('./view');

const INSTRUCTIONS = `Still is the user's own web browser (Firefox based), with their tabs, cookies and saved sign-ins. Use it when a task needs the web as the user sees it: their accounts, mail, dashboards, or sites that need a login.

How to work:
- Call tabs to see what is open. Tabs have numeric ids. open_tab opens a page in a hidden agent tab, so the user's five visible slots are not disturbed; show_tab brings a tab to the user when they need to see or do something (a captcha, a payment, a confirmation).
- Call snapshot to read a page as an accessibility tree. Elements you can use carry refs like [ref=e12] (refs inside frames look like f2e5). Pass a ref to click, type, fill_form, select_option, hover, drag or upload_files. A ref stays valid as long as its element is on the page.
- Actions wait until the page has finished reacting, then return only what changed since you last looked: lines marked + are new, lines marked - are gone, each group under its parent line. A new page comes back whole. So you rarely need snapshot or wait_for after an action; use wait_for when the result says the page is still loading.
- When you already know the refs, do several steps in one call with batch (fill a form and submit it, open a menu and pick an item). It is much faster than one call per step.
- select_option works on any dropdown, not just select elements: give it the combobox or menu button and the option's text, and it opens the list, types to filter when it is a text field, and picks the match in one call.
- For a canvas, a map, a slider track or a drawing, use mouse with points from a screenshot of that element: click them, or drag through them to draw or slide.
- On a long page, find returns just the parts that mention some text, each with its surroundings (a table row with its buttons), instead of the whole snapshot.
- read_page returns the page text (faster than a snapshot for reading mail or articles). screenshot returns an image.
- Links and popups that open a new tab or window (for example "Sign in with Google") come back with the action that opened them: the new tab's id and its page, so you can go on there. Dialogs (alert, confirm, prompt) must be answered with handle_dialog.
- If something covers an element (a cookie banner, a modal), the click fails and says what covers it, with its buttons; close it and click again.
- signed_in_sites tells you where the user is signed in. log_in fills a page's sign-in form from Firefox's saved passwords without revealing them to you; prefer it to asking for passwords.
- Still's own settings (theme, pages following the theme, sites shown as they normally look, search engine, the tool button) are read with settings and changed with change_settings, with the same effect as the Settings page. Use them when the user asks to change how Still looks or behaves.
- Close the tabs you opened with close_tab as soon as you no longer need them, and when your task is done. Still also closes agent tabs nobody has used for 15 minutes, and the tabs of an agent that disconnects.
- Be careful with irreversible actions (sending mail, buying, deleting, posting): confirm with the user first unless they clearly asked for it.`;

const FRIENDLY = { 'claude-code': 'Claude Code', claude: 'Claude', codex: 'Codex', 'codex-mcp-client': 'Codex', t3: 'T3 Code', 't3-code': 'T3 Code', cursor: 'Cursor', vscode: 'VS Code' };

function friendlyName(info) {
  const raw = String(info?.name || '').trim();
  if (!raw) return 'An agent';
  const key = raw.toLowerCase();
  for (const [needle, name] of Object.entries(FRIENDLY)) if (key === needle || key.startsWith(needle)) return name;
  if (key.includes('t3')) return 'T3 Code';
  return raw.slice(0, 40);
}

function main() {
  const server = new McpServer({ name: 'still', version: '1.0.0' }, { instructions: INSTRUCTIONS });
  let client = null;
  let connecting = null;

  async function still() {
    if (client?.socket) return client;
    connecting ||= (async () => {
      // Still's side chat names its agent itself ("Codex (side chat)").
      const name = process.env.STILL_AGENT_CLIENT || friendlyName(server.server.getClientVersion?.());
      const next = new StillClient({ client: name });
      await next.connect({ launch: true });
      client = next;
      return next;
    })().finally(() => { connecting = null; });
    return connecting;
  }

  function describeEvents(events) {
    const lines = [];
    for (const event of events) {
      if (event.type === 'dialog') lines.push(`- ${/^[aeiou]/.test(event.dialog || '') ? 'An' : 'A'} ${event.dialog} dialog opened on tab ${event.tab}: "${event.message}". Answer it with handle_dialog.`);
      else if (event.type === 'tab-opened') lines.push(`- New ${event.tab.place === 'popup' ? 'popup window' : 'tab'} ${event.tab.id}${event.tab.opener ? ` (opened by tab ${event.tab.opener})` : ''}: ${event.tab.title || event.tab.url}`);
      else if (event.type === 'tab-closed') lines.push('- A tab closed.');
      else if (event.type === 'download') lines.push(`- Download started: ${event.file} (see downloads)`);
    }
    return lines.length ? `\n\nEvents:\n${lines.join('\n')}` : '';
  }

  function describeSettings(settings) {
    const show = (value) => Array.isArray(value) ? (value.length ? value.join(', ') : 'none') : String(value);
    return settings.map((s) => `- ${s.id} (${s.kind}${s.values ? `: ${s.values.join(', ')}` : ''}) = ${show(s.value)}\n  ${s.label}`).join('\n');
  }

  function tabLine(tab) {
    if (!tab) return '';
    const where = tab.slot ? `slot ${tab.slot}` : tab.place === 'popup' ? 'popup window' : tab.place === 'agent' ? 'agent tab' : tab.place;
    return `Tab ${tab.id} (${where}${tab.active ? ', in front' : ''}${tab.loading ? ', loading' : ''}): ${tab.title || 'Untitled'}\n${tab.url}`;
  }

  // Run a bridge method and turn the result into MCP content.
  async function run(method, params, format) {
    try {
      const c = await still();
      let result;
      try {
        result = await c.call(method, params);
      } catch (error) {
        // Something covers the element (a cookie wall, a modal): show what
        // changed, so the agent has the refs to close it.
        if (error.code === 'covered' && params.tab != null) {
          try { error.message += `\n\n${present(params.tab, await readTab(c, params.tab))}`; } catch {}
        }
        throw error;
      }
      const content = await format(result, c);
      const events = describeEvents(c.takeEvents().filter((event) => !(event.type === 'dialog' && result?.effect?.dialog && event.tab === result?.tab?.id)));
      if (events) {
        const text = content.find((item) => item.type === 'text');
        if (text) text.text += events;
        else content.push({ type: 'text', text: events.trim() });
      }
      return { content };
    } catch (error) {
      const events = client ? describeEvents(client.takeEvents()) : '';
      return { content: [{ type: 'text', text: `${error.message}${events}` }], isError: true };
    }
  }

  const text = (value) => [{ type: 'text', text: value }];
  const json = (value) => text(JSON.stringify(value, null, 2));

  // What each tab looked like the last few times the agent saw it, newest
  // first, so an action can return only what changed. A few, not one: when
  // a menu or dialog closes, the page is compared with how it was before it
  // opened.
  const seen = new Map();
  const remember = (id, body) => seen.set(id, [body, ...(seen.get(id) || []).filter((old) => old !== body)].slice(0, 3));

  function effectNote(effect) {
    if (!effect) return '';
    if (effect.dialog) return `${/^[aeiou]/.test(effect.dialog.type || '') ? 'An' : 'A'} ${effect.dialog.type || ''} dialog is open: "${effect.dialog.message || ''}". Answer it with handle_dialog.`;
    const notes = [];
    if (effect.scroll) {
      const area = effect.scroll.page ? 'page' : 'scroll area';
      notes.push(effect.scroll.end ? `Scrolled to the end of the ${area}.` : effect.scroll.top <= 2 ? `At the top of the ${area}.` : `Scrolled to ${Math.round(effect.scroll.top / Math.max(1, effect.scroll.max) * 100)}% of the ${area}.`);
    }
    if (effect.loading) notes.push('The page is still loading; use wait_for if what you need is not there yet.');
    return notes.join(' ');
  }

  // A page as the agent should get it: whole the first time and after a new
  // page loads, otherwise only the changes.
  function present(id, full, { effect = null, max = 20000, whole = false } = {}) {
    const split = view.split(full);
    const head = split.head, body = view.collapse(split.body);
    const before = seen.get(id) || [];
    if (body) remember(id, body);
    const note = effectNote(effect);
    if (!whole && before.length && !effect?.navigated) {
      let best = null, age = 0;
      for (const [index, old] of before.entries()) {
        const changes = view.diff(old, body);
        if (changes && (!best || changes.added + changes.removed < best.added + best.removed)) { best = changes; age = index; }
        if (changes && !changes.added && !changes.removed) break;
      }
      if (best && !best.added && !best.removed) return `${head}\n\n${note ? `${note} ` : ''}${age ? 'The page is back to how it was before.' : 'Nothing on the page changed.'}`;
      if (best) {
        const since = age ? `, compared with the page ${age + 1} views ago` : '';
        return `${head}\n\n${note ? `${note}\n` : ''}Changed (+ new, - gone${since}; ${best.unchanged} lines as before):\n${view.cut(best.text, max)}`;
      }
    }
    return `${head}${note ? `\n${note}` : ''}\n\n${view.cut(body, max)}`;
  }

  async function readTab(c, id) {
    return (await c.call('page.snapshot', { tab: id, max_chars: 0, silent: true })).text;
  }

  // Tabs an action opened (a link with target=_blank, a popup), whole, so
  // the agent can go on there without another call.
  async function openedTabs(c, effect, max) {
    let out = '';
    for (const id of effect?.opened || []) {
      try { out += `\n\nThis opened tab ${id}; use tab ${id} to work in it:\n${present(id, await readTab(c, id), { whole: true, max: Math.min(max, 12000) })}`; } catch {}
    }
    return out;
  }

  // After an action, show where things stand.
  async function afterAction(result, c, params) {
    if (!result?.tab) return text('Done.');
    const note = effectNote(result.effect);
    if (params.snapshot === false || result.effect?.dialog) {
      return text(`${tabLine(result.tab)}${note ? `\n${note}` : ''}${params.snapshot === false ? '' : await openedTabs(c, result.effect, 20000)}`);
    }
    try {
      const max = params.max_chars || 20000;
      return text(present(result.tab.id, await readTab(c, result.tab.id), { effect: result.effect, max }) + await openedTabs(c, result.effect, max));
    } catch (error) {
      return text(`${tabLine(result.tab)}\n(Could not read the page afterwards: ${error.message})`);
    }
  }

  // Several steps in one call. Each runs as its own tool would, stopping at
  // the first that fails; the page is read once at the end.
  const STEPS = {
    click: 'input.click', type: 'input.type', fill_form: 'input.fill', select_option: 'input.select', press_keys: 'input.press', mouse: 'input.mouse',
    hover: 'input.hover', scroll: 'input.scroll', wait_for: 'page.wait', navigate: 'tabs.navigate', handle_dialog: 'dialog.handle',
    back: 'tabs.navigate', forward: 'tabs.navigate', reload: 'tabs.navigate'
  };
  async function batch(p) {
    let c;
    try { c = await still(); } catch (error) { return { content: text(error.message), isError: true }; }
    const lines = [];
    let failed = false, effect = null, last = null;
    for (const [index, step] of (p.steps || []).entries()) {
      const { action, ...rest } = step;
      const method = STEPS[action];
      const what = `${action}${rest.ref ? ` ${rest.ref}` : ''}`;
      try {
        if (!method) throw new Error(`Unknown action "${action}". Use one of: ${Object.keys(STEPS).join(', ')}.`);
        const params = { ...rest, tab: p.tab, ...(action === 'wait_for' ? { time: rest.seconds } : {}), ...(/^(back|forward|reload)$/.test(action) ? { action } : {}) };
        last = await c.call(method, params);
        if (last?.effect) effect = { ...last.effect, navigated: Boolean(effect?.navigated || last.effect.navigated), opened: [...(effect?.opened || []), ...(last.effect.opened || [])] };
      } catch (error) {
        failed = true;
        lines.push(`Step ${index + 1} of ${p.steps.length} (${what}) failed: ${error.message}${index ? ` Steps 1 to ${index} were done.` : ''}`);
        break;
      }
    }
    if (!failed) lines.push(`Did ${p.steps.length === 1 ? 'the step' : `all ${p.steps.length} steps`}.`);
    let page = '';
    try {
      page = effect?.dialog ? `${effectNote(effect)}` : present(p.tab, await readTab(c, p.tab), { effect, max: p.max_chars || 20000 });
      page += await openedTabs(c, effect, p.max_chars || 20000);
    } catch (error) { page = `(Could not read the page afterwards: ${error.message})`; }
    const events = describeEvents(c.takeEvents().filter((event) => !(event.type === 'dialog' && effect?.dialog && event.tab === p.tab)));
    return { content: text(`${lines.join('\n')}\n\n${page}${events}`), ...(failed ? { isError: true } : {}) };
  }

  const tab = z.number().int().describe('Tab id from tabs');
  const ref = z.string().describe('Element ref from the latest snapshot, like e12 or f2e5');
  const snapshotOption = { snapshot: z.boolean().optional().describe('Return the page snapshot afterwards (default true)') };
  const read = { readOnlyHint: true, openWorldHint: true };
  const act = { readOnlyHint: false, destructiveHint: false, openWorldHint: true };

  const tools = [
    ['tabs', 'List the open tabs in Still: the five visible slots, hidden agent tabs, and popup windows.', {}, read,
      () => run('tabs.list', {}, (r) => text(r.tabs.map(tabLine).join('\n\n') || 'No tabs.'))],
    ['open_tab', 'Open a page in a new hidden agent tab (outside the user\'s five slots) and return its snapshot. Set visible to put it in a slot in front of the user instead.',
      { url: z.string().describe('Address or search words'), visible: z.boolean().optional() }, act,
      (p) => run('tabs.open', p, async (r, c) => {
        if (p.snapshot === false) return text(tabLine(r.tab));
        try { return text(present(r.tab.id, await readTab(c, r.tab.id), { effect: r.effect, whole: true, max: p.max_chars || 20000 })); } catch (error) { return text(`${tabLine(r.tab)}\n(Could not read the page: ${error.message})`); }
      })],
    ['show_tab', 'Bring a tab in front of the user. A hidden agent tab joins the slots (Still asks the user which slot to replace when all five are full). Use when the user needs to see or do something.',
      { tab }, act, (p) => run('tabs.select', p, (r) => text(tabLine(r.tab)))],
    ['close_tab', 'Close a tab. Close your agent tabs when you are done with them.', { tab }, { ...act, destructiveHint: true }, (p) => run('tabs.close', p, (r) => text(`Closed tab ${r.closed.id}: ${r.closed.title}`))],
    ['navigate', 'Go to an address in a tab, or go back, forward, or reload.',
      { tab, url: z.string().optional(), action: z.enum(['back', 'forward', 'reload']).optional(), ...snapshotOption }, act,
      (p) => run('tabs.navigate', p, (r, c) => afterAction(r, c, p))],
    ['snapshot', 'Read a page as an accessibility tree with refs for the elements you can use. Pass a ref to read only that part.',
      { tab, ref: ref.optional().describe('Only this element and what is inside it'), max_chars: z.number().int().optional().describe('Cut the snapshot at this length (default 60000)') }, read,
      (p) => run('page.snapshot', { tab: p.tab, max_chars: 0 }, (r) => {
        if (!p.ref) return text(present(p.tab, r.text, { whole: true, max: p.max_chars || 60000 }));
        const { head, body } = view.split(r.text);
        const part = view.subtree(body, p.ref);
        if (part === null) throw new Error(`No element ${p.ref} on the page now. Take a snapshot without a ref.`);
        return text(`${head}\n\n${view.cut(part, p.max_chars || 60000)}`);
      })],
    ['find', 'Find the parts of a page that mention some text (any case), each with the block around it, such as a table row with its buttons. Faster and much shorter than a whole snapshot on long pages.',
      { tab, text: z.string().describe('Text to look for: a name, a number, a label') }, read,
      (p) => run('page.snapshot', { tab: p.tab, max_chars: 0 }, (r) => {
        const { head, body } = view.split(r.text);
        remember(p.tab, view.collapse(body));
        const found = view.find(body, p.text);
        if (!found.count) return text(`${head}\n\nNothing on the page mentions "${p.text}". It may be further down (try scroll) or worded differently.`);
        return text(`${head}\n\n${found.count === 1 ? '1 match' : `${found.count} matches`} for "${p.text}"${found.shown < found.count ? `, ${found.shown} shown` : ''}:\n\n${found.text}`);
      })],
    ['read_page', 'Get the readable text of a page (main content first), optionally with its links. Good for mail, articles and documentation.',
      { tab, links: z.boolean().optional(), max_chars: z.number().int().optional() }, read,
      (p) => run('page.text', p, (r) => text(r.text + (r.links?.length ? `\n\nLinks:\n${r.links.map((l) => `- ${l.text}: ${l.href}`).join('\n')}` : '')))],
    ['screenshot', 'Take a screenshot of a tab (or of one element).',
      { tab, ref: ref.optional(), full_page: z.boolean().optional() }, read,
      (p) => run('page.screenshot', p, (r) => [{ type: 'image', data: r.image, mimeType: r.mimeType }, { type: 'text', text: tabLine(r.tab) }])],
    ['click', 'Click an element.',
      { tab, ref, button: z.enum(['left', 'middle', 'right']).optional(), double: z.boolean().optional(), modifiers: z.array(z.string()).optional().describe('Keys held while clicking, like Control or Shift'), force: z.boolean().optional().describe('Click even if something covers the element'), ...snapshotOption }, act,
      (p) => run('input.click', p, (r, c) => afterAction(r, c, p))],
    ['type', 'Type text into a field (it is cleared first unless clear is false). Without a ref, types into whatever has focus.',
      { tab, ref: ref.optional(), text: z.string(), clear: z.boolean().optional(), submit: z.boolean().optional().describe('Press Enter afterwards'), slowly: z.boolean().optional().describe('Type one key at a time, for fields that react to each key'), ...snapshotOption }, act,
      (p) => run('input.type', p, (r, c) => afterAction(r, c, p))],
    ['fill_form', 'Fill several fields at once. Text fields and dropdowns take a string; checkboxes and radio buttons take true or false; sliders take a number.',
      { tab, fields: z.array(z.object({ ref, value: z.union([z.string(), z.boolean(), z.number()]) })), ...snapshotOption }, act,
      (p) => run('input.fill', p, (r, c) => afterAction(r, c, p))],
    ['press_keys', 'Press keys or shortcuts on a tab, separated by spaces: "Enter", "Escape", "Control+a", "ArrowDown ArrowDown Enter".',
      { tab, keys: z.string(), ...snapshotOption }, act, (p) => run('input.press', p, (r, c) => afterAction(r, c, p))],
    ['hover', 'Move the mouse over an element (for menus and tooltips).', { tab, ref, ...snapshotOption }, act,
      (p) => run('input.hover', p, (r, c) => afterAction(r, c, p))],
    ['select_option', 'Choose option(s) in a dropdown, by label or value: a select element, or a custom one (a combobox, a menu button, an autocomplete field), which is opened, typed into when it is a text field, and the matching option clicked, all in one call.', { tab, ref, values: z.array(z.string()), ...snapshotOption }, act,
      (p) => run('input.select', p, (r, c) => afterAction(r, c, p))],
    ['scroll', 'Scroll the page, or the scrollable element under a ref.',
      { tab, ref: ref.optional(), direction: z.enum(['up', 'down', 'left', 'right']).optional(), amount: z.number().optional().describe('Pixels, default 600'), ...snapshotOption }, act,
      (p) => run('input.scroll', p, (r, c) => afterAction(r, c, p))],
    ['drag', 'Drag one element onto another.', { tab, from: ref, to: ref, ...snapshotOption }, act,
      (p) => run('input.drag', p, (r, c) => afterAction(r, c, p))],
    ['mouse', 'Use the mouse at coordinates, for things without elements to point at: a canvas, a map, a slider track, a drawing. Points are [x, y] pixels of a screenshot of the ref (of the page without a ref). gesture "drag" presses at the first point, moves through the others and lets go (draw a line, a shape, move a slider); strokes draws several. "click", "double" and "right" click each point; "move" hovers along them.',
      { tab, ref: ref.optional().describe('Points are relative to this element\'s top left corner'), gesture: z.enum(['click', 'double', 'right', 'move', 'drag']).optional().describe('Default click'),
        points: z.array(z.array(z.number()).length(2)).optional().describe('[[x, y], ...]'), strokes: z.array(z.array(z.array(z.number()).length(2))).optional().describe('Several drags: [[[x, y], ...], ...]'),
        modifiers: z.array(z.string()).optional(), ...snapshotOption }, act,
      (p) => run('input.mouse', p, (r, c) => afterAction(r, c, p))],
    ['upload_files', 'Put local files into a file input (the ref of an input type=file, or the button that opens it).',
      { tab, ref, paths: z.array(z.string()).describe('Absolute file paths'), ...snapshotOption }, act,
      (p) => run('input.upload', p, (r, c) => afterAction(r, c, p))],
    ['handle_dialog', 'Accept or dismiss an alert, confirm or prompt dialog. For a prompt, text is the answer.',
      { tab, accept: z.boolean(), text: z.string().optional(), ...snapshotOption }, act,
      (p) => run('dialog.handle', p, (r, c) => afterAction(r, c, p))],
    ['wait_for', 'Wait until text appears or disappears on a page, or for a number of seconds.',
      { tab, text: z.string().optional(), gone: z.string().optional(), seconds: z.number().optional(), timeout: z.number().optional().describe('Milliseconds, default 15000') }, read,
      (p) => run('page.wait', { ...p, time: p.seconds }, (r, c) => afterAction(r, c, p))],
    ['batch', 'Do several steps on a tab in one call, in order, stopping at the first that fails. Returns what changed once, at the end. Each step is an object with action and the fields of the tool with that name: click {ref}, type {ref, text, submit}, fill_form {fields}, select_option {ref, values}, press_keys {keys}, mouse {ref, gesture, points, strokes}, hover {ref}, scroll {ref, direction, amount}, wait_for {text, gone, seconds}, navigate {url}, back, forward, reload, handle_dialog {accept, text}.',
      { tab, steps: z.array(z.object({ action: z.enum(Object.keys(STEPS)) }).passthrough()).min(1), max_chars: z.number().int().optional() }, act, batch],
    ['evaluate', 'Run JavaScript in a page and return its JSON result. Pass an expression or a function such as "() => document.title".',
      { tab, script: z.string(), args: z.array(z.any()).optional() }, act,
      (p) => run('page.evaluate', p, (r) => json(r.result ?? null))],
    ['downloads', 'List recent downloads with their state, progress and file path.', { limit: z.number().int().optional() }, read,
      (p) => run('downloads', p, (r) => json(r.downloads))],
    ['signed_in_sites', 'Find out where the user is signed in (from their cookies) and which sites have saved passwords (usernames only).', {}, read,
      () => run('account.signedIn', {}, (r) => text([
        ...r.sites.filter((s) => s.likely !== 'saved password only').map((s) => `- ${s.name || s.site} (${s.site}): ${s.likely}${s.savedLogins.length ? `; saved login: ${s.savedLogins.join(', ')}` : ''}`),
        ...(r.sites.some((s) => s.likely === 'saved password only') ? ['', 'Saved passwords only:', ...r.sites.filter((s) => s.likely === 'saved password only').map((s) => `- ${s.site}: ${s.savedLogins.join(', ')}`)] : []),
        ...(r.note ? ['', r.note] : [])
      ].join('\n') || 'No sign-ins found.'))],
    ['pair_phone', 'Start pairing the user\'s phone (Still for Android) with this computer and get the 8-letter code to type on the phone. Use only when the user asks to connect their phone.', {}, act,
      () => run('phone.pair', {}, (r) => text(`Code: ${r.code}\nComputer: ${r.host}\nValid until ${r.expires}. On the phone: Type the code instead, then enter it.`))],
    ['log_in', 'Fill the sign-in form on a tab from Firefox\'s saved passwords. The password is typed into the page and kept out of what you are shown. For two-step sign-ins call it again on the password page.',
      { tab, username: z.string().optional().describe('Which saved account, when there are several'), submit: z.boolean().optional().describe('Press Enter afterwards'), ...snapshotOption }, act,
      (p) => run('account.fillLogin', p, async (r, c) => {
        const note = `Filled ${r.filled.join(' and ')} for ${r.username}.${r.next ? ` ${r.next}` : ''}`;
        const rest = await afterAction(r, c, p);
        rest[0].text = `${note}\n\n${rest[0].text}`;
        return rest;
      })],
    ['cookies', 'List cookies for a domain. Values are hidden unless values is true.', { domain: z.string(), values: z.boolean().optional() }, read,
      (p) => run('account.cookies', p, (r) => json(r.cookies))],
    ['history', 'Search the user\'s browsing history.', { query: z.string(), limit: z.number().int().optional() }, read,
      (p) => run('history.search', p, (r) => text(r.results.map((h) => `- ${h.title || h.url}\n  ${h.url} (${h.visited})`).join('\n') || 'Nothing found.'))],
    ['bookmarks', 'Search the user\'s bookmarks (recent ones without a query).', { query: z.string().optional(), limit: z.number().int().optional() }, read,
      (p) => run('bookmarks.search', p, (r) => text(r.results.map((b) => `- ${b.title}: ${b.url}`).join('\n') || 'Nothing found.'))],
    ['settings', 'List Still\'s own settings with their current values: theme, whether pages follow the theme, sites shown as they normally look, search engine, the tool button and more. Change them with change_settings.', {}, read,
      () => run('settings.list', {}, (r) => text(describeSettings(r.settings)))],
    ['change_settings', 'Change Still settings, as in its Settings page, with the same effects (for example {"theme": "oled"} or {"original_sites": ["example.com"]}). Ids, kinds and allowed values come from settings. A list replaces the whole list, so read it first to add or remove one item. All changes are checked first; if one is wrong, nothing changes.',
      { changes: z.record(z.string(), z.union([z.boolean(), z.string(), z.array(z.string())])).describe('Setting id to its new value') }, act,
      (p) => run('settings.change', p, (r) => text(`Changed:\n${describeSettings(r.settings)}`))]
  ];

  for (const [name, description, shape, annotations, handler] of tools) {
    server.registerTool(name, { description, inputSchema: shape, annotations }, handler);
  }

  server.connect(new StdioServerTransport()).catch((error) => {
    console.error(error);
    process.exit(1);
  });
  process.stdin.on('close', () => { client?.close(); process.exit(0); });
}

module.exports = { main };
if (require.main === module) main();

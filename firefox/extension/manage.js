const root = document.querySelector('#channels');
const search = document.querySelector('#search');
const count = document.querySelector('#count');
const error = document.querySelector('#error');
let localize = (text, values = {}) => text.replace(/\{(\w+)\}/g, (hole, name) => values[name] ?? hole);
// The page is written in English; Still's language takes its place.
const speaking = browser.runtime.sendMessage({ type: 'local-config' }).then(({ language }) => {
  localize = globalThis.stillTranslator(language || navigator.language);
  document.documentElement.lang = language || navigator.language;
  document.title = document.title.replace('Manage sources', localize('Manage sources'));
  for (const node of document.querySelectorAll('h1, main > p, label, #count')) node.textContent = localize(node.textContent);
  root.ariaLabel = localize(root.ariaLabel);
}).catch(() => {});

function channelRow(channel) {
  const label = document.createElement('label');
  const avatar = document.createElement('span');
  avatar.className = 'avatar';
  avatar.setAttribute('aria-hidden', 'true');
  const initial = Array.from(channel.name)[0].toLocaleUpperCase();
  if (channel.avatar) {
    const image = document.createElement('img');
    image.alt = '';
    image.loading = 'lazy';
    image.referrerPolicy = 'no-referrer';
    image.addEventListener('error', () => { avatar.textContent = initial; }, { once: true });
    image.src = channel.avatar;
    avatar.append(image);
  } else {
    avatar.textContent = initial;
  }
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.checked = channel.enabled;
  label.append(avatar, channel.name, input);
  root.append(label);
  return { id: channel.id, name: channel.name.toLocaleLowerCase(), label, input };
}

async function render() {
  await speaking;
  const channels = await browser.runtime.sendMessage({ type: 'get-catalog' });
  const rows = channels.map(channelRow);
  function update() {
    const query = search.value.trim().toLocaleLowerCase();
    let matches = 0;
    let enabled = 0;
    for (const row of rows) {
      row.label.hidden = !row.name.includes(query);
      if (!row.label.hidden) matches++;
      if (row.input.checked) enabled++;
    }
    const selected = localize('{count} of {all} selected', { count: enabled, all: rows.length });
    const results = localize(matches === 1 ? '{count} match' : matches ? '{count} matches' : 'Nothing found', { count: matches });
    count.textContent = query ? `${results} · ${selected}` : selected;
  }

  search.disabled = false;
  search.addEventListener('input', update);
  search.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && search.value) {
      event.preventDefault();
      search.value = '';
      update();
    }
  });
  update();

  // Keep rapid toggles in order. A failed write restores the last saved selection.
  const selectedIds = () => rows.filter(({ input }) => input.checked).map(({ id }) => id);
  let saved = selectedIds();
  let pending = Promise.resolve();
  let revision = 0;
  root.addEventListener('change', () => {
    update();
    error.textContent = '';
    const current = ++revision;
    const ids = selectedIds();
    pending = pending.then(async () => {
      try {
        await browser.storage.local.set({ enabledChannelIds: ids });
        saved = ids;
      } catch {
        if (current !== revision) return;
        for (const { id, input } of rows) input.checked = saved.includes(id);
        update();
        error.textContent = localize('Could not save your selection. Try again.');
      }
    });
  });
}
render().catch(() => {
  count.textContent = '';
  error.textContent = localize('Could not load the channels. Reload this page.');
});

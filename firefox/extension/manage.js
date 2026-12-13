const root = document.querySelector('#channels');
const search = document.querySelector('#search');
const count = document.querySelector('#count');
const error = document.querySelector('#error');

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
    const selected = `${enabled} of ${rows.length} selected`;
    const results = matches ? `${matches} ${matches === 1 ? 'match' : 'matches'}` : 'No matches';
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
        error.textContent = 'Could not save your selection. Please try again.';
      }
    });
  });
}
render().catch(() => {
  count.textContent = '';
  error.textContent = 'Could not load channels. Reload this page to try again.';
});

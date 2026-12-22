// The start page's sections on the desktop: which show, in which order
// (contracts/layouts.json, newtab.sections). Without a pack or your own choice
// nothing runs and the page is as it was. The list comes from Still itself
// (StillStartChild.sys.mjs), only on this page.
(() => {
  const words = {
    en: { sites: 'Often visited', bookmarks: 'Bookmarks', none: { sites: 'Sites you visit show up here', bookmarks: 'Nothing bookmarked yet' } },
    de: { sites: 'Oft besucht', bookmarks: 'Lesezeichen', none: { sites: 'Hier erscheinen Seiten, die du besuchst', bookmarks: 'Noch keine Lesezeichen' } }
  };
  const main = document.getElementById('page');
  const bar = document.getElementById('bar');
  const brand = document.getElementById('brand');

  function group(name, pages, text) {
    const section = document.createElement('nav');
    section.className = 'start-section';
    section.dataset.section = name;
    const title = document.createElement('h2');
    title.textContent = text[name];
    section.append(title);
    section.setAttribute('aria-label', text[name]);
    if (!pages.length) {
      const note = document.createElement('p');
      note.textContent = text.none[name];
      section.append(note);
      return section;
    }
    const list = document.createElement('div');
    list.className = 'start-pages';
    for (const page of pages) {
      if (!/^https?:\/\//i.test(page.url)) continue;
      const link = document.createElement('a');
      link.href = page.url;
      link.title = page.url;
      const icon = document.createElement('span');
      icon.className = 'start-icon';
      icon.dataset.page = page.url;
      icon.textContent = (page.title || '?').charAt(0).toUpperCase();
      const label = document.createElement('span');
      label.className = 'start-title';
      label.textContent = page.title;
      link.append(icon, label);
      list.append(link);
    }
    section.append(list);
    return section;
  }

  window.addEventListener('still-sections', (event) => {
    let data;
    try { data = JSON.parse(event.detail); } catch { return; }
    const text = words[/^de/i.test(data.language || document.documentElement.lang) ? 'de' : 'en'];
    const order = data.sections;
    for (const old of main.querySelectorAll('.start-section')) old.remove();
    main.toggleAttribute('data-arranged', order.join() !== 'brand,search');
    brand.hidden = !order.includes('brand');
    const at = order.indexOf('search');
    order.forEach((name, index) => {
      if (name === 'brand') brand.style.order = String(index);
      else if (name === 'search') bar.style.order = String(index);
      else {
        const section = group(name, Array.isArray(data[name]) ? data[name] : [], text);
        section.style.order = String(index);
        // Tab reaches them in the order they are seen in.
        if (index < at) bar.before(section); else main.append(section);
      }
    });
    const urls = [...main.querySelectorAll('.start-icon')].map((icon) => icon.dataset.page);
    if (urls.length) window.dispatchEvent(new CustomEvent('still-favicons-request', { bubbles: true, detail: JSON.stringify({ urls, local: true }) }));
  });

  window.addEventListener('still-favicons', (event) => {
    let icons;
    try { icons = JSON.parse(event.detail || '{}'); } catch { return; }
    for (const holder of main.querySelectorAll('.start-icon')) {
      const source = icons[holder.dataset.page];
      if (typeof source !== 'string' || !source.startsWith('data:image/') || holder.querySelector('img')) continue;
      const image = document.createElement('img');
      image.alt = '';
      image.addEventListener('load', () => holder.replaceChildren(image), { once: true });
      image.src = source;
    }
  });
})();

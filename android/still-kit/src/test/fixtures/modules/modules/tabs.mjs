// Strip: Still Music's tabs as a line of words with one mark that slides to
// the open tab. It runs in its slot's sealed frame and knows only what the
// slot hands it: still.state ({ tabs, active }), still.act('open', { id })
// and the look as CSS variables.
still.mount((root) => {
  const bar = document.createElement('nav');
  bar.className = 'strip';
  bar.setAttribute('aria-label', still.lang === 'de' ? 'Bereiche' : 'Sections');
  const mark = document.createElement('span');
  mark.className = 'strip-mark';
  mark.setAttribute('aria-hidden', 'true');
  root.append(bar);

  const place = () => {
    const open = bar.querySelector('[aria-current="page"]');
    if (!open) return;
    mark.style.width = `${open.offsetWidth}px`;
    mark.style.transform = `translateX(${open.offsetLeft}px)`;
  };
  const draw = () => {
    const { tabs, active } = still.state;
    const buttons = tabs.map((tab, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = tab.title;
      b.tabIndex = i === active ? 0 : -1;
      if (i === active) b.setAttribute('aria-current', 'page');
      b.addEventListener('click', () => still.act('open', { id: tab.id }));
      return b;
    });
    bar.replaceChildren(...buttons, mark);
    requestAnimationFrame(place);
  };
  // Left and right move between tabs, as on Still's own bar.
  bar.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const all = [...bar.querySelectorAll('button')];
    const i = all.indexOf(document.activeElement);
    const next = all[(i + (e.key === 'ArrowRight' ? 1 : all.length - 1)) % all.length];
    next?.focus();
    e.preventDefault();
  });
  const motion = (reduced) => bar.classList.toggle('strip-still', reduced);

  draw();
  motion(still.reducedMotion);
  still.on('state', draw);
  still.on('motion', motion);
  still.on('look', place);
  addEventListener('resize', place);
});

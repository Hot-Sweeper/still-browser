// One dot for each slot in use, the open one drawn long. It knows how many
// there are and which is open, never what is in them. A press opens a slot,
// and Still takes that only right after a real press.
still.mount((root) => {
  const row = document.createElement('div');
  row.className = 'dots';
  row.setAttribute('role', 'group');
  root.append(row);
  const draw = () => {
    const { slots, open, loading } = still.state;
    while (row.children.length > slots) row.lastChild.remove();
    while (row.children.length < slots) {
      const slot = row.children.length + 1, dot = document.createElement('button');
      dot.type = 'button';
      dot.setAttribute('aria-label', `Slot ${slot}`);
      dot.addEventListener('click', () => still.act('show', { slot }));
      row.append(dot);
    }
    [...row.children].forEach((dot, i) => {
      dot.setAttribute('aria-pressed', String(i + 1 === open));
      dot.classList.toggle('loading', loading && i + 1 === open);
    });
  };
  draw();
  still.on('state', draw);
  const motion = (reduced) => row.classList.toggle('calm', reduced);
  motion(still.reducedMotion);
  still.on('motion', motion);
});

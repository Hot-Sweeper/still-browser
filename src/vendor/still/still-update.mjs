// The same DOM in a page and in Firefox chrome. The host supplies its
// document and the shared icon factory. Release text is always plain text.
export function createUpdateRow(doc, makeIcon, initial) {
  const element = (tag, cls) => {
    const node = doc.createElementNS('http://www.w3.org/1999/xhtml', tag);
    node.className = cls;
    return node;
  };
  // A trusted part (PACK-FORMAT.md): a pack changes neither its icon nor what its colours say.
  const row = element('div', 'st-update st-trusted');
  const copy = element('span', 'st-update-copy');
  const heading = element('strong', 'st-update-title');
  const detail = element('small', 'st-update-note');
  const action = element('button', 'st-update-action');
  action.type = 'button';
  copy.append(heading, detail);
  row.append(makeIcon('reload'), copy, action);
  let glyph = 'reload';
  let check;
  let run;
  const checkNow = () => { if (check) check(); };
  row.addEventListener('click', checkNow);
  row.addEventListener('keydown', (event) => {
    if (check && event.target === row && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      checkNow();
    }
  });
  action.addEventListener('click', (event) => {
    event.stopPropagation();
    if (run) run();
  });

  // Keep the focused control and the ring in place between progress events.
  // checked: a check worked and there is nothing newer. Only then the tick; without it the sign for checking.
  row.setUpdate = ({ title, note = '', icon = 'check', checked = false, onCheck, label, onAction, progress, checking = false }) => {
    if (icon === 'check' && (!checked || checking)) icon = 'reload';
    if (icon !== glyph) {
      row.firstElementChild.replaceWith(makeIcon(icon));
      glyph = icon;
    }
    check = !checking && !label && onCheck;
    run = progress == null && onAction;
    if (check || checking) {
      row.setAttribute('role', 'button');
      row.tabIndex = 0;
      row.setAttribute('aria-disabled', String(checking));
    } else {
      row.removeAttribute('role');
      row.removeAttribute('tabindex');
      row.removeAttribute('aria-disabled');
    }
    row.setAttribute('aria-busy', String(checking || progress != null));
    if (heading.textContent !== title) heading.textContent = title;
    if (detail.textContent !== note) detail.textContent = note;
    detail.hidden = !note;
    action.hidden = !label;
    action.disabled = !run;
    if (action.textContent !== (label || '')) action.textContent = label || '';
    if (progress != null) {
      action.style.setProperty('--st-progress', Math.min(1, Math.max(0, progress)) + 'turn');
    } else action.style.removeProperty('--st-progress');
    action.toggleAttribute('data-progress', progress != null);
  };
  row.setUpdate(initial);
  return row;
}

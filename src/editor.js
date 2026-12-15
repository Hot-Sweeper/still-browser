'use strict';
const editor = document.querySelector('#editor');
if (german) editor.setAttribute('aria-label', 'Leere Seite');
// Keep drafts isolated by tab and history entry. A fresh editor is blank.
const draft = history.state?.draft || 'draft-' + crypto.randomUUID();
history.replaceState({ draft }, '');
try { editor.value = sessionStorage.getItem(draft) || ''; } catch {}
editor.focus({ preventScroll: true });
function rememberDraft() {
  try {
    if (editor.value) sessionStorage.setItem(draft, editor.value);
    else sessionStorage.removeItem(draft);
  } catch { /* Writing also works with storage disabled. */ }
}
window.addEventListener('pagehide', rememberDraft);
editor.addEventListener('keydown', (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
    event.preventDefault();
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([editor.value], { type: 'text/plain;charset=utf-8' }));
    link.download = german ? 'Notiz.txt' : 'Note.txt';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  } else if (event.key === 'Tab' && !event.ctrlKey && !event.altKey && !event.shiftKey) {
    event.preventDefault();
    editor.setRangeText('  ', editor.selectionStart, editor.selectionEnd, 'end');
  }
});

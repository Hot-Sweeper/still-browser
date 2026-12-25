// Both desktop shells present the same updater state, in the kit's words
// (StillUI.updateState). Keep shell operations out of the shared UI and never
// render release notes as markup.
import { iconNode } from './StillIcons.sys.mjs';
import { createUpdateRow } from './ui/still-update.mjs';

const english = (text, values = {}) => text.replace(/\{(\w+)\}/g, (hole, name) => values[name] ?? hole);

export function desktopUpdate(status, { checking, restarting, problem, check, restart, when, localize = english }) {
  const s = status || {};
  const name = s.current?.version ? `Still ${s.current.version}` : 'Still';
  if (s.current?.source) return { title: `${name}, ${localize('from source')}`, note: localize('Runs from your source folder. Git keeps it current') };
  if (checking || (!status && !problem)) return { title: name, note: localize('Checking'), checking: true };
  const back = s.ready && (s.ready.back || s.ready.build < s.current.build);
  const release = s.ready || s.available;
  if (release) {
    const title = back ? release.version ? localize('Going back to Still {version}', { version: release.version }) : localize('Going back to the Still before this')
      : localize('Update ready, {version}', { version: release.version });
    const icon = back ? 'history' : 'download';
    const label = localize(back ? 'Restart now' : 'Restart to update');
    if (!back && s.downloading != null && !problem) {
      const progress = Math.max(0, Math.min(1, s.downloading));
      return { title, icon, label, progress, note: `${localize('Downloading')}, ${Math.round(progress * 100)} %` };
    }
    if (restarting) return { title, icon, label, note: localize('Restarting') };
    if (problem || (!s.ready && s.problem)) {
      return { title, icon: 'alert', note: localize('Couldn\'t finish the update'), label: localize('Try again'), onAction: restart };
    }
    const note = back ? localize('At the next start') : [
      ...(release.notes || []).slice(0, 3), s.auto ? localize('Installs when you close Still') : ''
    ].filter(Boolean).join('\n');
    return { title, icon, label, note, onAction: restart };
  }
  if (problem || s.problem) return { title: name, note: localize('Couldn\'t check for updates'), label: localize('Try again'), onAction: check };
  // "Up to date" and its tick stand only after a check that worked.
  if (!s.checkedAt) return { title: name, note: '', onCheck: check };
  return { title: `${name}, ${localize('up to date')}`, checked: true, note: localize('Checked {when}', { when: when(s.checkedAt) }), onCheck: check };
}

export function versionRow(doc) {
  return createUpdateRow(doc, name => iconNode(doc, name), desktopUpdate(null, {}));
}

// Both desktop shells present the same updater state. Keep shell operations
// out of the shared UI and never render release notes as markup.
import { iconNode } from './StillIcons.sys.mjs';
import { createUpdateRow } from './ui/still-update.mjs';

export function desktopUpdate(status, { checking, restarting, problem, check, restart, when }) {
  const s = status || {};
  const name = s.current?.version ? `Still ${s.current.version}` : 'Still';
  if (s.current?.source) return { title: `${name}, from source`, note: 'Runs from your source folder. Git keeps it current' };
  if (checking || (!status && !problem)) return { title: name, note: 'Checking', checking: true };
  const back = s.ready && (s.ready.back || s.ready.build < s.current.build);
  const release = s.ready || s.available;
  if (release) {
    const title = back ? `Going back to Still ${release.version || 'before this'}` : `Update ready, ${release.version}`;
    const icon = back ? 'history' : 'download';
    const label = back ? 'Restart now' : 'Restart to update';
    if (!back && s.downloading != null && !problem) {
      const progress = Math.max(0, Math.min(1, s.downloading));
      return { title, icon, label, progress, note: `Downloading, ${Math.round(progress * 100)} %` };
    }
    if (restarting) return { title, icon, label, note: 'Restarting' };
    if (problem || (!s.ready && s.problem)) {
      return { title, icon, note: 'Couldn’t finish the update', label: 'Try again', onAction: restart };
    }
    const note = back ? 'When you close Still' : [
      ...(release.notes || []).slice(0, 3), s.auto ? 'Installs when you close Still' : ''
    ].filter(Boolean).join('\n');
    return { title, icon, label, note, onAction: restart };
  }
  if (problem || s.problem) return { title: name, note: 'Couldn’t check for updates', label: 'Try again', onAction: check };
  return { title: `${name}, up to date`, note: s.checkedAt ? `Checked ${when(s.checkedAt)}` : 'Not checked yet', onCheck: check };
}

export function versionRow(doc) {
  return createUpdateRow(doc, name => iconNode(doc, name), desktopUpdate(null, {}));
}

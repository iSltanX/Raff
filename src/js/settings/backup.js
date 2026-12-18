// «النسخ الاحتياطي» in «الالتقاط» (IMP-05): the pinned items and the settings
// in one file the user keeps where they choose. Exporting is here; importing
// shows what the file would change before anything is written (`import.js`).

import { api } from '../store.js';
import { formatNumber, plural, t } from '../i18n.js';
import { el } from './core.js';
import { importFromFile } from './import.js';


const BACKUP_ERRORS = {
  'raff/backup-invalid': 'settings.backup.error.invalid',
  'raff/backup-newer': 'settings.backup.error.newer',
  'raff/backup-too-large': 'settings.backup.error.tooLarge',
  'raff/backup-write-failed': 'settings.backup.error.writeFailed',
  'raff/backup-stale': 'settings.backup.error.stale',
};
const backupError = (err) => t(BACKUP_ERRORS[String(err)] ?? 'settings.backup.error.other');

// One at a time: the other button waits rather than opening a second panel.
// Neither is disabled, so the one pressed keeps the keyboard.
let backupBusy = false;
async function runBackup(work) {
  if (backupBusy) return;
  backupBusy = true;
  const backupStatus = el('backup-status');
  const backupButtons = el('export-backup').parentElement;
  backupButtons.setAttribute('aria-busy', 'true');
  try {
    const said = await work();
    if (said) {
      backupStatus.textContent = said;
      backupStatus.classList.remove('error');
    }
  } catch (err) {
    backupStatus.textContent = backupError(err);
    backupStatus.classList.add('error');
  } finally {
    backupBusy = false;
    backupButtons.removeAttribute('aria-busy');
  }
}

/** Wires the backup row in a new window. */
export function mount() {
  backupBusy = false;
  el('export-backup').addEventListener('click', () =>
    runBackup(async () => {
      const result = await api.exportBackup();
      if (!result?.saved) return null; // cancelled: nothing to say
      const left =
        result.pictures > 0 ? ` ${t('settings.backup.export.picturesLeft', { count: formatNumber(result.pictures) })}` : '';
      if (result.items === 0) return `${t('settings.backup.export.noPinned')}${left}`;
      return `${t('settings.backup.export.done', { items: plural('core.count.items', result.items) })}${left}`;
    })
  );

  el('import-backup').addEventListener('click', () => runBackup(importFromFile));
}

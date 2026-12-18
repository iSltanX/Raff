// «النسخ الاحتياطي» in «الالتقاط» (IMP-05, 5.3): what the user chooses —
// the pinned items with their templates, the pinned pictures, the custom
// transforms, the settings — in one file sealed under a password, kept where
// they choose. Exporting is here; importing shows what the file would change
// before anything is written (`import.js`).
//
// The export's dialog is drawn here, in the import's look: the parts as
// checkboxes, then the password twice. «صدّر…» waits until something is
// chosen and the two passwords agree. The password goes to Rust once, NFC,
// and its fields are emptied as the dialog closes, however it closes. Rust
// neither keeps nor logs it (docs/security/backup-encryption.md).

import { api } from '../store.js';
import { formatNumber, locale, plural, t } from '../i18n.js';
import { el, setChecked, setText } from './core.js';
import { openDialog } from './dialog.js';
import { choiceRow, importFromFile, node, passwordRow } from './import.js';

const BACKUP_ERRORS = {
  'raff/backup-invalid': 'settings.backup.error.invalid',
  'raff/backup-newer': 'settings.backup.error.newer',
  'raff/backup-too-large': 'settings.backup.error.tooLarge',
  'raff/backup-write-failed': 'settings.backup.error.writeFailed',
  'raff/backup-stale': 'settings.backup.error.stale',
  'raff/backup-wrong-password': 'backup.error.wrongPassword',
  'raff/backup-locked': 'backup.error.locked',
  'raff/backup-password-short': 'backup.error.passwordShort',
  'raff/backup-password-long': 'backup.error.passwordLong',
  'raff/backup-nothing-chosen': 'backup.error.nothingChosen',
};
const backupError = (err) => t(BACKUP_ERRORS[String(err)] ?? 'settings.backup.error.other');

/** The parts an export may carry, in the dialog's order. */
export const PARTS = ['pinned', 'pictures', 'transforms', 'settings'];
/** What starts chosen: everything but the pictures, which make it large. */
const START = { pinned: true, pictures: false, transforms: true, settings: true };
export const MIN_PASSWORD_CHARS = 8;
export const MAX_PASSWORD_CHARS = 1024;

/** Characters, not bytes: the count Rust holds the password to. */
export const passwordLength = (text) => [...String(text ?? '').normalize('NFC')].length;

/** «3 و4 و5» / “3, 4 and 5”, as the language joins them. */
const listOf = (words) => new Intl.ListFormat(locale(), { type: 'conjunction' }).format(words);

/** The export's dialog, once, beside the import's. */
function drawExportDialog() {
  const overlay = node('div', { class: 'confirm-overlay import-overlay', id: 'backup-export-overlay', hidden: true }, [
    node(
      'div',
      {
        class: 'confirm-dialog import-dialog',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-labelledby': 'backup-export-title',
        'aria-describedby': 'backup-export-intro',
      },
      [
        node('div', { class: 'confirm-title', id: 'backup-export-title', 'data-i18n': 'backup.export.title' }),
        node('p', { class: 'confirm-text', id: 'backup-export-intro', dir: 'auto', 'data-i18n': 'backup.export.intro' }),
        node(
          'div',
          { class: 'settings-rows import-choices' },
          PARTS.map((part) =>
            choiceRow(`backup-part-${part}`, `backup.part.${part}`, `backup.part.${part}Sub`, START[part])
          )
        ),
        node('div', { class: 'settings-rows backup-passwords' }, [
          passwordRow('backup-password', 'backup.password.label', {
            describedBy: 'backup-password-hint',
            autocomplete: 'new-password',
          }),
          passwordRow('backup-password-again', 'backup.password.confirm', {
            describedBy: 'backup-password-hint',
            autocomplete: 'new-password',
          }),
        ]),
        node('p', {
          class: 'confirm-text',
          id: 'backup-password-hint',
          dir: 'auto',
          role: 'status',
          'aria-live': 'polite',
        }),
        node('div', { class: 'confirm-actions' }, [
          node('button', {
            type: 'button',
            class: 'push-btn',
            id: 'backup-export-cancel',
            'data-dialog': 'cancel',
            'data-i18n': 'settings.common.cancel',
          }),
          node('button', {
            type: 'button',
            class: 'push-btn is-preferred',
            id: 'backup-export-accept',
            'data-dialog': 'accept',
            'data-i18n': 'backup.export.accept',
          }),
        ]),
      ]
    ),
  ]);
  const after = el('import-overlay') ?? document.body.lastElementChild;
  after.insertAdjacentElement('afterend', overlay);
  return overlay;
}

const partBox = (part) => el(`backup-part-${part}`);
const chosenParts = () =>
  Object.fromEntries(PARTS.map((part) => [part, partBox(part).getAttribute('aria-checked') === 'true']));

/** Why «صدّر…» waits, or the hint when it does not. */
export function exportReadiness(parts, password, again) {
  if (!Object.values(parts).some(Boolean)) return { ready: false, key: 'backup.password.nothing' };
  if (password === '') return { ready: false, key: 'backup.password.hint' };
  if (passwordLength(password) < MIN_PASSWORD_CHARS) return { ready: false, key: 'backup.password.short' };
  if (passwordLength(password) > MAX_PASSWORD_CHARS) return { ready: false, key: 'backup.password.long' };
  if (again !== '' && again.normalize('NFC') !== password.normalize('NFC')) {
    return { ready: false, key: 'backup.password.mismatch' };
  }
  return { ready: again !== '', key: 'backup.password.hint' };
}

function drawReadiness() {
  const { ready, key } = exportReadiness(chosenParts(), el('backup-password').value, el('backup-password-again').value);
  el('backup-export-accept').disabled = !ready;
  setText(el('backup-password-hint'), t(key));
}

function clearPasswords() {
  for (const id of ['backup-password', 'backup-password-again']) el(id).value = '';
}

/** What the file holds, as one list: «12 عنصرًا من المثبّتات، وصورتان…». */
export function exportedParts(result) {
  const parts = [];
  if (result.items > 0) parts.push(t('backup.parts.pinned', { items: plural('core.count.items', result.items) }));
  if (result.templates > 0) parts.push(plural('backup.count.templates', result.templates));
  if (result.pictures > 0) parts.push(plural('backup.count.pictures', result.pictures));
  if (result.transforms > 0) parts.push(plural('backup.count.transforms', result.transforms));
  if (result.settings) parts.push(t('backup.parts.settings'));
  return parts;
}

function exportLine(result) {
  const parts = exportedParts(result);
  const said = parts.length ? t('backup.export.done', { parts: listOf(parts) }) : t('backup.export.empty');
  const left =
    result.picturesLeft > 0 ? ` ${t('backup.export.picturesLeft', { count: formatNumber(result.picturesLeft) })}` : '';
  return `${said}${left}`;
}

/** «تصدير…»: the dialog, then Rust's save panel. Null when either was
 *  cancelled: nothing to say. */
async function exportToFile() {
  clearPasswords();
  drawReadiness();
  const answer = await openDialog(el('backup-export-overlay'), { focus: partBox(PARTS[0]) });
  const parts = chosenParts();
  const typed = el('backup-password').value;
  // Checked again here, not only by the button: Rust knows the length but
  // not whether the two fields agreed.
  const { ready } = exportReadiness(parts, typed, el('backup-password-again').value);
  const password = typed.normalize('NFC');
  clearPasswords();
  if (answer !== 'accept' || !ready) return null;
  const result = await api.exportBackup({ parts, password });
  if (!result?.saved) return null; // the save panel was cancelled
  return exportLine(result);
}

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
  // The row says what the file is now: chosen parts, sealed.
  const status = el('backup-status');
  status.dataset.i18n = 'backup.row.sub';
  if (status.previousElementSibling) status.previousElementSibling.dataset.i18n = 'backup.row.label';

  if (!el('backup-export-overlay')) drawExportDialog();
  for (const part of PARTS) {
    partBox(part).addEventListener('click', () => {
      setChecked(`backup-part-${part}`, partBox(part).getAttribute('aria-checked') !== 'true');
      drawReadiness();
    });
  }
  for (const id of ['backup-password', 'backup-password-again']) {
    el(id).addEventListener('input', drawReadiness);
    el(id).addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      if (id === 'backup-password') el('backup-password-again').focus();
      else if (!el('backup-export-accept').disabled) el('backup-export-accept').click();
    });
  }

  el('export-backup').addEventListener('click', () => runBackup(exportToFile));
  el('import-backup').addEventListener('click', () => runBackup(importFromFile));
}

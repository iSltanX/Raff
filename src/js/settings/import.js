// Importing a backup (fix 1, 5.3): nothing is written before the user has
// seen what the file would change and chosen.
//
//   1. `inspect_backup` reads the file the user picks — read only. An
//      encrypted file comes back locked: still sealed.
//   2. Locked: a dialog asks for its password, and `unlock_backup` opens it.
//      A wrong password says so and asks again; cancelling forgets the file
//      (`discard_backup`). An older, unencrypted file goes straight on, and
//      the next dialog says it was not encrypted.
//   3. A dialog shows it in groups: the pinned items (with their templates),
//      the pinned pictures, the custom transforms, the preferences, and the
//      racks' settings. A part the file was exported without is said so and
//      cannot be chosen. The racks' settings are not chosen unless the user
//      ticks them; a file from before them says so and offers none.
//   4. Racks the choice would empty (fewer racks, or racks turned off — the
//      locked ones too) are named in a second, separate confirmation, which
//      also offers to go on and keep the racks as they are.
//   5. Only then: the file's own parts by its token (`import_backup`), the
//      preferences, then the racks' settings and shortcuts, each through the
//      window's one save queue.
//
// Cancelling at any step writes nothing. What a rack holds is never shown,
// a locked one's least of all: racks are named by number only.

import { api } from '../store.js';
import { formatNumber, locale, plural, t } from '../i18n.js';
import { backupImpact, racksEmptiedLine, rackShortcutList } from '../logic.js';
import { openDialog } from './dialog.js';
import { el, fill, racksOf, save, setChecked, setText, state, withRackKeys } from './core.js';
import { rackName } from './racks.js';
import { presenting } from '../presentation/state.js';

const GROUPS = ['pinned', 'pictures', 'transforms', 'preferences', 'racks'];
const box = (group) => el(`import-${group}`);

/** What a file from before 5.3 carries: its pinned texts and its settings. */
const PLAIN_PARTS = Object.freeze({ pinned: true, pictures: false, settings: true, transforms: false });

/** «3 و4 و5» / “3, 4 and 5”: numbers the app makes, joined as the language
 *  joins them. */
const listOf = (words) => new Intl.ListFormat(locale(), { type: 'conjunction' }).format(words);

/** Field names, once each (two fields can be one thing: the appearance). */
const fieldWords = (fields, prefix, params = {}) =>
  listOf([...new Set(fields.map((field) => t(`${prefix}.${field}`, params)))]);

/** A node with attributes; `data-i18n` keys are filled by `applyTexts`. */
export function node(tag, attrs = {}, children = []) {
  const out = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (value === true) out.setAttribute(name, '');
    else if (value !== false && value != null) out.setAttribute(name, String(value));
  }
  out.append(...children);
  return out;
}

/** A checkbox row as the import dialog draws its own. */
export function choiceRow(id, labelKey, subKey, checked) {
  return node('div', { class: 'row' }, [
    node('button', {
      type: 'button',
      class: 'checkbox',
      id,
      role: 'checkbox',
      'aria-checked': String(checked),
      'aria-labelledby': `${id}-label`,
      'aria-describedby': `${id}-sub`,
    }),
    node('div', { class: 'row-label' }, [
      node('span', { class: 'label-title', id: `${id}-label`, dir: 'auto', 'data-i18n': labelKey }),
      node('span', { class: 'label-sub', id: `${id}-sub`, dir: 'auto', 'data-i18n': subKey }),
    ]),
  ]);
}

/** A password field with its label, in a row. */
export function passwordRow(id, labelKey, { describedBy, autocomplete }) {
  return node('div', { class: 'row' }, [
    node('div', { class: 'row-label' }, [
      node('label', { class: 'label-title', for: id, dir: 'auto', 'data-i18n': labelKey }),
    ]),
    node('input', {
      type: 'password',
      class: 'text-input',
      id,
      dir: 'auto',
      spellcheck: 'false',
      autocomplete,
      'aria-describedby': describedBy,
    }),
  ]);
}

/** The rows only a 5.3 file fills, after the pinned items' own. */
function drawNewRows() {
  const pinnedRow = box('pinned').closest('.row');
  const pictures = choiceRow('import-pictures', 'backup.import.pictures.label', null, true);
  const transforms = choiceRow('import-transforms', 'backup.import.transforms.label', null, true);
  pinnedRow.insertAdjacentElement('afterend', pictures);
  pictures.insertAdjacentElement('afterend', transforms);
  pictures.hidden = true;
  transforms.hidden = true;
}

/** The password dialog for a locked file, once. */
function drawUnlockDialog() {
  const overlay = node('div', { class: 'confirm-overlay', id: 'backup-unlock-overlay', hidden: true }, [
    node(
      'div',
      {
        class: 'confirm-dialog',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-labelledby': 'backup-unlock-title',
        'aria-describedby': 'backup-unlock-intro',
      },
      [
        node('div', { class: 'confirm-title', id: 'backup-unlock-title', 'data-i18n': 'backup.unlock.title' }),
        node('p', { class: 'confirm-text', id: 'backup-unlock-intro', dir: 'auto', 'data-i18n': 'backup.unlock.intro' }),
        node('div', { class: 'settings-rows backup-passwords' }, [
          passwordRow('backup-unlock-password', 'backup.password.label', {
            describedBy: 'backup-unlock-error',
            autocomplete: 'current-password',
          }),
        ]),
        node('p', { class: 'confirm-text', id: 'backup-unlock-error', dir: 'auto', role: 'alert', 'aria-live': 'assertive' }),
        node('div', { class: 'confirm-actions' }, [
          node('button', {
            type: 'button',
            class: 'push-btn',
            id: 'backup-unlock-cancel',
            'data-dialog': 'cancel',
            'data-i18n': 'settings.common.cancel',
          }),
          node('button', {
            type: 'button',
            class: 'push-btn is-preferred',
            id: 'backup-unlock-accept',
            'data-dialog': 'accept',
            'data-i18n': 'backup.unlock.accept',
          }),
        ]),
      ]
    ),
  ]);
  el('import-overlay').insertAdjacentElement('afterend', overlay);
  const input = el('backup-unlock-password');
  const drawAcceptUnlock = () => {
    el('backup-unlock-accept').disabled = input.value === '';
  };
  input.addEventListener('input', drawAcceptUnlock);
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    if (!el('backup-unlock-accept').disabled) el('backup-unlock-accept').click();
  });
  drawAcceptUnlock();
}

/** Wires the import's dialogs in a new window. */
export function mount() {
  if (!el('import-pictures')) drawNewRows();
  if (!el('backup-unlock-overlay')) drawUnlockDialog();
  for (const group of GROUPS) {
    box(group).addEventListener('click', () => {
      const node = box(group);
      if (node.disabled) return;
      setChecked(node.id, node.getAttribute('aria-checked') !== 'true');
      drawAccept();
    });
  }
}

/** A row the file does not fill is hidden, its box with it. */
const shown = (group) => !box(group).closest('.row').hidden;
const chosen = (group) => box(group).getAttribute('aria-checked') === 'true' && !box(group).disabled && shown(group);

/** «استيراد» waits for something to import. */
function drawAccept() {
  el('import-accept').disabled = !GROUPS.some(chosen);
}

/** One group's row: whether the file has it at all, whether it has
 *  anything, whether it starts chosen, and its line. */
function drawGroup(group, { shown = true, available, checked, line }) {
  const node = box(group);
  node.closest('.row').hidden = !shown;
  node.disabled = !available;
  setChecked(node.id, available && checked);
  setText(el(`import-${group}-sub`), line);
}

function emptiesLine(numbers) {
  return plural('settings.import.empties', numbers.length, { list: listOf(numbers.map((n) => formatNumber(n))) });
}

const partsOf = (file) => ({ ...PLAIN_PARTS, ...(file?.parts ?? {}) });
const count = (value) => (Number.isInteger(value) ? value : 0);

function drawImpact(impact, file) {
  const { pinned, preferences, racks } = impact;
  const parts = partsOf(file);
  if (!parts.pinned) {
    drawGroup('pinned', { available: false, checked: false, line: t('backup.import.pinned.notInFile') });
  } else {
    let line =
      pinned.total === 0
        ? t('settings.import.pinned.none')
        : pinned.any
          ? t('settings.import.pinned.adds', { items: plural('core.count.items', pinned.added) })
          : t('settings.import.pinned.allHere');
    if (count(file.newTemplates) > 0) {
      line += ` ${t('backup.import.templatesWith', { templates: plural('backup.count.templates', file.newTemplates) })}`;
    }
    // A template whose item is here already comes with nothing to add.
    drawGroup('pinned', { available: pinned.any || count(file.newTemplates) > 0, checked: true, line });
  }

  const pictures = count(file.pictures);
  const newPictures = count(file.newPictures);
  drawGroup('pictures', {
    shown: parts.pictures,
    available: newPictures > 0,
    checked: true,
    line:
      pictures === 0
        ? t('backup.import.pictures.none')
        : newPictures > 0
          ? t('backup.import.pictures.adds', { pictures: plural('backup.count.pictures', newPictures) })
          : t('backup.import.pictures.allHere'),
  });

  const transforms = count(file.transforms);
  const newTransforms = count(file.newTransforms);
  drawGroup('transforms', {
    shown: parts.transforms,
    available: newTransforms > 0,
    checked: true,
    line:
      transforms === 0
        ? t('backup.import.transforms.none')
        : newTransforms > 0
          ? t('backup.import.transforms.adds', { transforms: plural('backup.count.transforms', newTransforms) })
          : t('backup.import.transforms.allHere'),
  });

  if (!parts.settings) {
    drawGroup('preferences', { available: false, checked: false, line: t('backup.import.preferences.notInFile') });
    drawGroup('racks', { available: false, checked: false, line: t('backup.import.racks.notInFile') });
    drawAccept();
    return;
  }
  drawGroup('preferences', {
    available: preferences.any,
    checked: true,
    line: preferences.any
      ? t('settings.import.preferences.changes', { fields: fieldWords(preferences.fields, 'settings.import.field') })
      : t('settings.import.preferences.same'),
  });
  let racksLine = t('settings.import.racks.same');
  if (!racks.inFile) {
    racksLine = t('settings.import.racks.old');
  } else if (racks.any) {
    const fields = racks.fields.filter((field) => !(field === 'enabled' && racks.turnsOff));
    const lines = [];
    if (racks.turnsOff) lines.push(t('settings.import.racks.turnsOff'));
    if (fields.length) {
      lines.push(
        t('settings.import.racks.changes', {
          fields: fieldWords(fields, 'settings.import.rackField', {
            from: formatNumber(racks.countFrom),
            to: formatNumber(racks.countTo),
          }),
        })
      );
    }
    if (racks.emptied.length) lines.push(emptiesLine(racks.emptied));
    lines.push(t('settings.import.racks.keptUnlessChosen'));
    racksLine = lines.join(' ');
  }
  // Never chosen for the user: their racks stay unless they tick this.
  drawGroup('racks', { available: racks.inFile && racks.any, checked: false, line: racksLine });
  drawAccept();
}

/** What an opened encrypted file holds, as one list. */
function fileParts(file, impact) {
  const parts = partsOf(file);
  const words = [];
  if (parts.pinned && impact.pinned.total > 0) {
    words.push(t('backup.parts.pinned', { items: plural('core.count.items', impact.pinned.total) }));
  }
  if (count(file.templates) > 0) words.push(plural('backup.count.templates', file.templates));
  if (parts.pictures && count(file.pictures) > 0) words.push(plural('backup.count.pictures', file.pictures));
  if (parts.transforms && count(file.transforms) > 0) words.push(plural('backup.count.transforms', file.transforms));
  if (parts.settings) words.push(t('backup.parts.settings'));
  return words;
}

function drawFileLine(file, impact) {
  const line = el('import-file-line');
  if (file.encrypted !== true) {
    fill(line, 'settings.import.fileLine', { items: plural('core.count.items', impact.pinned.total) });
    // Said only of a file Rust read as plain, not of one that says nothing.
    if (file.encrypted === false) line.textContent = `${line.textContent} ${t('backup.import.plain')}`;
    return;
  }
  const words = fileParts(file, impact);
  setText(line, words.length ? t('backup.import.fileLine', { parts: listOf(words) }) : t('backup.import.fileLineEmpty'));
}

/** The second, separate confirmation: which racks would be emptied. Answers
 *  `empty`, `keep` (go on without the racks' settings) or `cancel`. */
function confirmEmptying(impact, { otherChosen, preferencesChosen }) {
  const { racks } = impact;
  const lines = [
    racks.turnsOff
      ? t('settings.import.emptyConfirm.turnsOff')
      : t('settings.import.emptyConfirm.fewer', {
          from: formatNumber(racks.countFrom),
          to: formatNumber(racks.countTo),
        }),
    emptiesLine(racks.emptied),
  ];
  const kinds = racksOf(state.settings).kinds;
  if (racks.emptied.some((n) => kinds[n - 1] === 'locked')) lines.push(t('settings.import.emptyConfirm.locked'));
  if (otherChosen) {
    lines.push(t(preferencesChosen ? 'settings.import.emptyConfirm.keepOthers' : 'settings.import.emptyConfirm.keepPinned'));
  }
  setText(el('import-racks-text'), lines.join(' '));
  const keep = el('import-racks-keep');
  keep.hidden = !otherChosen;
  return openDialog(el('import-racks-overlay'), { focus: otherChosen ? keep : el('import-racks-cancel') });
}

/**
 * A backup's rack shortcuts, a rack at a time: each save is the list as it
 * stands with one rack's two shortcuts changed, so one this Mac refuses —
 * taken here, or refused by macOS — leaves the others applied. Returns the
 * racks refused, by number.
 */
async function applyRackShortcuts(fromFile) {
  const refused = [];
  for (const [index, keys] of fromFile.entries()) {
    const n = index + 1;
    const here = rackShortcutList(racksOf(state.settings).shortcuts)[index];
    if (here.copy === keys.copy && here.paste === keys.paste) continue;
    // Said once, in the import's own line.
    const ok = await save((current) => ({ racks: { shortcuts: withRackKeys(current, n, keys) } }), () => true);
    if (!ok) refused.push(n);
  }
  return refused;
}

/**
 * A locked file, opened: asks for its password until it opens or the user
 * cancels. Answers what `unlock_backup` read, or null when cancelled (the
 * file forgotten). Any error but a wrong password ends here, the file
 * forgotten, and is the backup row's to say.
 */
async function unlock(file) {
  const input = el('backup-unlock-password');
  const error = el('backup-unlock-error');
  const status = el('backup-status');
  setText(error, '');
  for (;;) {
    input.value = '';
    el('backup-unlock-accept').disabled = true;
    const answer = await openDialog(el('backup-unlock-overlay'), { focus: input });
    const password = input.value.normalize('NFC');
    input.value = '';
    if (answer !== 'accept') {
      await api.discardBackup(file.token).catch(() => {});
      return null;
    }
    // The row says the file is opening, then what it said before.
    const said = status.textContent;
    setText(status, t('backup.unlock.opening'));
    try {
      return await api.unlockBackup(file.token, password);
    } catch (err) {
      if (String(err) !== 'raff/backup-wrong-password') {
        await api.discardBackup(file.token).catch(() => {});
        throw err;
      }
      setText(error, t('backup.unlock.wrong'));
    } finally {
      setText(status, said);
    }
  }
}

/** Forgets a file Rust holds that the import did not take: an opened
 *  encrypted one, or an older plain one (Rust says which, `encrypted`). */
const forget = (file) =>
  typeof file.encrypted === 'boolean' ? api.discardBackup(file.token).catch(() => {}) : null;

/**
 * «استيراد…»: reads the file, opens it if it is sealed, asks, and applies
 * what was chosen. Returns the line the backup row says, or null when the
 * open panel was cancelled.
 */
export async function importFromFile() {
  let file = await api.inspectBackup();
  if (!file?.chosen) return null;
  if (file.locked) {
    file = await unlock(file);
    if (!file) return t('settings.import.cancelled');
  }
  // «وضع العرض» (5.1): what the file would change is not reviewed while the
  // screen is shared; the opened file is forgotten, as on cancel.
  if (presenting()) {
    await forget(file);
    return t('presentation.blocked');
  }
  const parts = partsOf(file);
  const impact = backupImpact(state.settings, parts.settings ? file : { ...file, settings: null, racksInFile: false });
  drawFileLine(file, impact);
  drawImpact(impact, file);
  const first = GROUPS.filter(shown).map(box).find((node) => !node.disabled) ?? el('import-accept');
  if ((await openDialog(el('import-overlay'), { focus: first })) !== 'accept') {
    await forget(file);
    return t('settings.import.cancelled');
  }
  const choice = Object.fromEntries(GROUPS.map((group) => [group, chosen(group)]));

  if (choice.racks && impact.racks.emptied.length > 0) {
    const otherChosen = choice.pinned || choice.pictures || choice.transforms || choice.preferences;
    const answer = await confirmEmptying(impact, { otherChosen, preferencesChosen: choice.preferences });
    if (answer === 'cancel' || (answer === 'keep' && !otherChosen)) {
      await forget(file);
      return t('settings.import.cancelled');
    }
    if (answer === 'keep') choice.racks = false;
  }

  const said = [];
  // The file's own parts: by the token, from the file that was inspected.
  // Only a 5.3 file is asked for pictures or transforms.
  const own = choice.pinned || choice.pictures || choice.transforms;
  const extra = parts.pictures || parts.transforms ? { pictures: choice.pictures, transforms: choice.transforms } : {};
  const result = own ? await api.importBackup(file.token, choice.pinned, extra) : null;
  if (!own) await forget(file);

  if (parts.pinned) {
    if (choice.pinned) {
      const added = result.added > 0
        ? t('settings.import.added', { items: plural('core.count.items', result.added) })
        : t('settings.import.addedNone');
      const skipped = result.skipped > 0 ? t('settings.import.skipped', { count: formatNumber(result.skipped) }) : '';
      said.push(`${added}${skipped}.`);
      if (count(result.templatesAdded) > 0) {
        said.push(t('backup.import.templatesAdded', { templates: plural('backup.count.templates', result.templatesAdded) }));
      }
    } else if (!impact.pinned.any) {
      said.push(`${t('settings.import.addedNone')}.`);
    } else {
      said.push(t('settings.import.pinnedKept'));
    }
  }

  if (parts.pictures && count(file.newPictures) > 0) {
    if (choice.pictures) {
      if (count(result.picturesAdded) > 0) {
        said.push(t('backup.import.picturesAdded', { pictures: plural('backup.count.pictures', result.picturesAdded) }));
      }
      if (count(result.picturesSkipped) > 0) {
        said.push(t('backup.import.picturesSkipped', { count: formatNumber(result.picturesSkipped) }));
      }
    } else {
      said.push(t('backup.import.picturesKept'));
    }
  }

  if (parts.transforms && count(file.newTransforms) > 0) {
    if (choice.transforms) {
      if (count(result.transformsAdded) > 0) {
        said.push(
          t('backup.import.transformsAdded', { transforms: plural('backup.count.transforms', result.transformsAdded) })
        );
      }
      if (count(result.transformsSkipped) > 0) {
        said.push(t('backup.import.transformsSkipped', { count: formatNumber(result.transformsSkipped) }));
      }
    } else {
      said.push(t('backup.import.transformsKept'));
    }
  }

  if (!parts.settings) return said.join(' ');

  if (choice.preferences) {
    const { patch, hotkey } = impact.preferences;
    const applied = Object.keys(patch).length > 0 ? await save(() => patch) : true;
    const hotkeyApplied = hotkey ? await save(() => ({ hotkey })) : true;
    said.push(t(applied ? 'settings.import.preferencesApplied' : 'settings.import.preferencesFailed'));
    if (!hotkeyApplied) said.push(t('settings.import.hotkeyFailed'));
  } else if (impact.preferences.any) {
    said.push(t('settings.import.preferencesKept'));
  }

  if (choice.racks) {
    const racksBefore = racksOf(state.settings);
    const applied = impact.racks.patch ? await save(() => ({ racks: impact.racks.patch })) : true;
    said.push(t(applied ? 'settings.import.racksApplied' : 'settings.import.racksFailed'));
    // What its racks emptied here, the locked ones too (ت١٤٣(٤)).
    const emptied = applied ? racksEmptiedLine(racksBefore, impact.racks.patch) : '';
    if (emptied) said.push(emptied);
    // The racks' shortcuts last, after the panel's (ت١١٨).
    const refused = impact.racks.shortcuts ? await applyRackShortcuts(impact.racks.shortcuts) : [];
    if (refused.length === 1) {
      said.push(t('settings.import.rackRefused.one', { rack: rackName(refused[0]) }));
    } else if (refused.length > 1) {
      said.push(t('settings.import.rackRefused.many', { racks: listOf(refused.map(rackName)) }));
    }
  } else if (!impact.racks.inFile) {
    said.push(t('settings.import.racksOld'));
  } else if (impact.racks.any) {
    said.push(t('settings.import.racksKept'));
  }
  return said.join(' ');
}

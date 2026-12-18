// Importing a backup (fix 1): nothing is written before the user has seen
// what the file would change and chosen.
//
//   1. `inspect_backup` reads the file the user picks — read only.
//   2. A dialog shows it in three groups: the pinned items, the preferences,
//      and the racks' settings. The racks' settings are not chosen unless the
//      user ticks them; a file from before them says so and offers none.
//   3. Racks the choice would empty (fewer racks, or racks turned off — the
//      locked ones too) are named in a second, separate confirmation, which
//      also offers to go on and keep the racks as they are.
//   4. Only then: the pinned items by the file's token (`import_backup`), the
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

const GROUPS = ['pinned', 'preferences', 'racks'];
const box = (group) => el(`import-${group}`);

/** «3 و4 و5» / “3, 4 and 5”: numbers the app makes, joined as the language
 *  joins them. */
const listOf = (words) => new Intl.ListFormat(locale(), { type: 'conjunction' }).format(words);

/** Field names, once each (two fields can be one thing: the appearance). */
const fieldWords = (fields, prefix, params = {}) =>
  listOf([...new Set(fields.map((field) => t(`${prefix}.${field}`, params)))]);

/** Wires the import's dialog in a new window. */
export function mount() {
  for (const group of GROUPS) {
    box(group).addEventListener('click', () => {
      const node = box(group);
      if (node.disabled) return;
      setChecked(node.id, node.getAttribute('aria-checked') !== 'true');
      drawAccept();
    });
  }
}

const chosen = (group) => box(group).getAttribute('aria-checked') === 'true' && !box(group).disabled;

/** «استيراد» waits for something to import. */
function drawAccept() {
  el('import-accept').disabled = !GROUPS.some(chosen);
}

/** One group's row: whether it has anything, whether it starts chosen, and
 *  its line. */
function drawGroup(group, { available, checked, line }) {
  const node = box(group);
  node.disabled = !available;
  setChecked(node.id, available && checked);
  setText(el(`import-${group}-sub`), line);
}

function emptiesLine(numbers) {
  return plural('settings.import.empties', numbers.length, { list: listOf(numbers.map((n) => formatNumber(n))) });
}

function drawImpact(impact) {
  const { pinned, preferences, racks } = impact;
  drawGroup('pinned', {
    available: pinned.any,
    checked: true,
    line:
      pinned.total === 0
        ? t('settings.import.pinned.none')
        : pinned.any
          ? t('settings.import.pinned.adds', { items: plural('core.count.items', pinned.added) })
          : t('settings.import.pinned.allHere'),
  });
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
    const parts = [];
    if (racks.turnsOff) parts.push(t('settings.import.racks.turnsOff'));
    if (fields.length) {
      parts.push(
        t('settings.import.racks.changes', {
          fields: fieldWords(fields, 'settings.import.rackField', {
            from: formatNumber(racks.countFrom),
            to: formatNumber(racks.countTo),
          }),
        })
      );
    }
    if (racks.emptied.length) parts.push(emptiesLine(racks.emptied));
    parts.push(t('settings.import.racks.keptUnlessChosen'));
    racksLine = parts.join(' ');
  }
  // Never chosen for the user: their racks stay unless they tick this.
  drawGroup('racks', { available: racks.inFile && racks.any, checked: false, line: racksLine });
  drawAccept();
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
 * «استيراد…»: reads the file, asks, and applies what was chosen. Returns the
 * line the backup row says, or null when the open panel was cancelled.
 */
export async function importFromFile() {
  const file = await api.inspectBackup();
  if (!file?.chosen) return null;
  const impact = backupImpact(state.settings, file);
  fill(el('import-file-line'), 'settings.import.fileLine', { items: plural('core.count.items', impact.pinned.total) });
  drawImpact(impact);
  const first = GROUPS.map(box).find((node) => !node.disabled) ?? el('import-accept');
  if ((await openDialog(el('import-overlay'), { focus: first })) !== 'accept') {
    return t('settings.import.cancelled');
  }
  const choice = { pinned: chosen('pinned'), preferences: chosen('preferences'), racks: chosen('racks') };

  if (choice.racks && impact.racks.emptied.length > 0) {
    const otherChosen = choice.pinned || choice.preferences;
    const answer = await confirmEmptying(impact, { otherChosen, preferencesChosen: choice.preferences });
    if (answer === 'cancel' || (answer === 'keep' && !otherChosen)) return t('settings.import.cancelled');
    if (answer === 'keep') choice.racks = false;
  }

  const said = [];
  // The pinned items: by the token, from the file that was inspected.
  if (choice.pinned) {
    const result = await api.importBackup(file.token, true);
    const added = result.added > 0
      ? t('settings.import.added', { items: plural('core.count.items', result.added) })
      : t('settings.import.addedNone');
    const skipped = result.skipped > 0 ? t('settings.import.skipped', { count: formatNumber(result.skipped) }) : '';
    said.push(`${added}${skipped}.`);
  } else if (!impact.pinned.any) {
    said.push(`${t('settings.import.addedNone')}.`);
  } else {
    said.push(t('settings.import.pinnedKept'));
  }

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

// «الرفوف» in Settings (المرحلة ١١، م-ر٢): the pure rules the page leans on.
// ⌘Tab and ⌘Space are refused for the panel too (ت١١٧), and a backup brings
// the racks' settings back the way it brings the rest (ت١١٨).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  defaultRackShortcuts,
  hotkeyRefusal,
  rackShortcutList,
  racksEmptiedLine,
  settingsFromBackup,
} from '../src/js/logic.js';

const nine = () => Array.from({ length: 9 }, (_, i) => defaultRackShortcuts(i + 1));

const CURRENT = {
  hotkey: 'shift+super+v',
  appearance: 'light',
  excludedApps: [],
  racks: {
    enabled: true,
    count: 3,
    shortcuts: nine(),
    restoreClipboard: true,
    noRestoreApps: ['com.microsoft.Excel'],
  },
};

test('hotkeyRefusal: ⌘Space and ⌘Tab are refused as shared, for the panel too (ت١١٧)', () => {
  assert.equal(hotkeyRefusal('super+space'), 'shared');
  assert.equal(hotkeyRefusal('super+tab'), 'shared');
  // With another modifier they are ordinary shortcuts.
  for (const accel of ['alt+super+space', 'ctrl+super+space', 'shift+super+tab']) {
    assert.equal(hotkeyRefusal(accel), null, accel);
  }
});

test('the racks default to ⌃⌥N to paste and ⌃⌥⇧N to copy, nine of them', () => {
  assert.deepEqual(defaultRackShortcuts(2), { copy: 'ctrl+alt+shift+2', paste: 'ctrl+alt+2' });
  const list = rackShortcutList([{ copy: 'alt+shift+super+1', paste: 'alt+super+1' }, null]);
  assert.equal(list.length, 9);
  assert.deepEqual(list[0], { copy: 'alt+shift+super+1', paste: 'alt+super+1' });
  assert.deepEqual(list[1], defaultRackShortcuts(2), 'a missing rack has its defaults');
  assert.deepEqual(rackShortcutList(undefined), nine());
});

// ت١٤٣(٤): what a file's racks empty here is said in the import's line.
test('racksEmptiedLine: fewer racks, or racks off, say what was emptied', () => {
  const five = { enabled: true, count: 5 };
  assert.equal(racksEmptiedLine(five, undefined), '', 'nothing of the racks changed');
  assert.equal(racksEmptiedLine(five, { count: 7 }), '', 'more racks empty none');
  assert.equal(racksEmptiedLine(five, { restoreClipboard: false }), '');
  assert.equal(racksEmptiedLine(five, { count: 4 }), 'وعدد الرفوف في الملف ٤، فأُفرغ الرفّ ٥.');
  assert.equal(racksEmptiedLine(five, { count: 3 }), 'وعدد الرفوف في الملف ٣، فأُفرغ الرفّان ٤ و٥.');
  assert.equal(racksEmptiedLine({ enabled: true, count: 9 }, { count: 3 }), 'وعدد الرفوف في الملف ٣، فأُفرغت الرفوف من ٤ إلى ٩.');
  assert.equal(racksEmptiedLine(five, { enabled: false }), 'والرفوف معطّلة في الملف، فعُطّلت هنا وأُفرغت كلها.');
  assert.equal(racksEmptiedLine({ enabled: false, count: 5 }, { count: 3 }), '', 'racks already off hold nothing');
});

test('settingsFromBackup: an old file without racks changes none of them', () => {
  const { patch, rackShortcuts } = settingsFromBackup(CURRENT, { hotkey: 'shift+super+v', appearance: 'light' });
  assert.equal(patch.racks, undefined);
  assert.equal(rackShortcuts, null);
});

// RA-003: Rust reads a 7.0.3 file (no `racks`) with the defaults filled in,
// and says so; five racks and rack 1's own keys here stay as they are.
test('settingsFromBackup: a file whose racks are only the defaults Rust filled in changes none', () => {
  const here = {
    ...CURRENT,
    racks: { ...CURRENT.racks, count: 5, shortcuts: [{ copy: 'alt+shift+super+1', paste: 'alt+super+1' }, ...nine().slice(1)] },
  };
  const filledIn = { ...CURRENT, racks: { ...CURRENT.racks, count: 3, shortcuts: nine() } };
  const { patch, rackShortcuts } = settingsFromBackup(here, filledIn, { racksInFile: false });
  assert.equal(patch.racks, undefined, 'the count stays 5');
  assert.equal(rackShortcuts, null, 'rack 1 keeps its own keys');
  // A file that does carry them is applied as before.
  assert.deepEqual(settingsFromBackup(here, filledIn, { racksInFile: true }).patch.racks, { count: 3 });
});

test('settingsFromBackup: on, how many and «أعد حافظة النظام» are preferences (ت١١٨)', () => {
  const file = {
    ...CURRENT,
    racks: { ...CURRENT.racks, enabled: false, count: 5, restoreClipboard: false },
  };
  const { patch, rackShortcuts } = settingsFromBackup(CURRENT, file);
  assert.deepEqual(patch.racks, { enabled: false, count: 5, restoreClipboard: false });
  assert.equal(rackShortcuts, null, 'the same shortcuts: nothing to apply');
});

test('settingsFromBackup: «بلا استعادة» only grows, without repeats', () => {
  const file = {
    ...CURRENT,
    racks: { ...CURRENT.racks, noRestoreApps: ['com.vmware.fusion', 'com.microsoft.Excel', 'com.vmware.fusion'] },
  };
  assert.deepEqual(settingsFromBackup(CURRENT, file).patch.racks, {
    noRestoreApps: ['com.microsoft.Excel', 'com.vmware.fusion'],
  });
  const fewer = { ...CURRENT, racks: { ...CURRENT.racks, noRestoreApps: [] } };
  assert.equal(settingsFromBackup(CURRENT, fewer).patch.racks, undefined, 'never takes one away');
});

test('settingsFromBackup: the shortcuts come apart, as the file has them', () => {
  const shortcuts = nine();
  shortcuts[1] = { copy: 'alt+shift+super+2', paste: 'alt+super+2' };
  const file = { ...CURRENT, racks: { ...CURRENT.racks, shortcuts } };
  const { patch, hotkey, rackShortcuts } = settingsFromBackup(CURRENT, file);
  assert.equal(patch.racks, undefined, 'never in the preferences');
  assert.equal(hotkey, null);
  assert.deepEqual(rackShortcuts, shortcuts);
});

test('settingsFromBackup: a shortcut list cut short, or one that matches, is no change', () => {
  const short = { ...CURRENT, racks: { ...CURRENT.racks, shortcuts: nine().slice(0, 3) } };
  assert.equal(settingsFromBackup(CURRENT, short).rackShortcuts, null);
  // Here the stored list is short too: the defaults stand in on both sides.
  const current = { ...CURRENT, racks: { ...CURRENT.racks, shortcuts: [] } };
  assert.equal(settingsFromBackup(current, { ...CURRENT }).rackShortcuts, null);
});

test('settingsFromBackup: a count out of range is left out rather than sinking the rest', () => {
  const file = { ...CURRENT, appearance: 'dark', racks: { ...CURRENT.racks, count: 12 } };
  const { patch } = settingsFromBackup(CURRENT, file);
  assert.equal(patch.appearance, 'dark');
  assert.equal(patch.racks, undefined);
});

test('«يقول VoiceOver اسم الرفّ وحده» comes back from a backup as a preference', () => {
  const file = { racks: { announceNameOnly: true } };
  assert.equal(settingsFromBackup(CURRENT, file).patch.racks.announceNameOnly, true);
  const same = { racks: { announceNameOnly: CURRENT.racks?.announceNameOnly ?? false } };
  assert.equal(settingsFromBackup({ ...CURRENT, racks: { ...CURRENT.racks, announceNameOnly: false } }, same).patch.racks, undefined);
});

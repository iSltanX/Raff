// Frontend logic tests — run with `npm test` (node --test).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeArabic,
  filterItems,
  timeAgo,
  metaLine,
  hotkeyDisplay,
  hotkeyFromEvent,
  hotkeyRefusal,
} from '../src/js/logic.js';

test('the app writes no Arabic-Indic digit of its own (i18n-contract §3)', () => {
  const now = Date.now();
  const min = 60_000;
  for (const ago of [3 * min, 30 * min, 5 * 60 * min, 4 * 24 * 60 * min, 20 * 24 * 60 * min, 90 * 24 * 60 * min]) {
    assert.doesNotMatch(timeAgo(now - ago, now), /[٠-٩]/u);
  }
});

test('normalizeArabic strips tashkeel and tatweel', () => {
  assert.equal(normalizeArabic('مُثَبَّت'), 'مثبت');
  assert.equal(normalizeArabic('رفّ'), 'رف');
  assert.equal(normalizeArabic('كـــتاب'), 'كتاب');
  assert.equal(normalizeArabic('HeLLo'), 'hello');
  // The tashkeel class must not swallow Arabic punctuation or rare letters.
  assert.equal(normalizeArabic('٥٠٪'), '50٪');
  assert.equal(normalizeArabic('٫٬٭ٮٯ'), '٫٬٭ٮٯ');
});

test('normalizeArabic folds the alef forms and the dotless ya', () => {
  // The two commonest spelling splits in written Arabic. Someone searching
  // «اكتب» means «أكتب»; someone typing «على» means «علي» just as often.
  assert.equal(normalizeArabic('أكتب'), 'اكتب');
  assert.equal(normalizeArabic('إجابة'), 'اجابة');
  assert.equal(normalizeArabic('آخر'), 'اخر');
  assert.equal(normalizeArabic('على'), 'علي');

  // Deliberately not folded: ة against ه costs more false matches than the
  // spelling confusion it would forgive.
  assert.notEqual(normalizeArabic('مدرسة'), normalizeArabic('مدرسه'));
});

test('search folding matches across alef and ya spellings both ways', () => {
  const items = [
    { text: 'أكتب خطابًا', sourceApp: 'Notes' },
    { text: 'علي بن أبي طالب', sourceApp: 'Notes' },
    { text: 'مدرسة', sourceApp: 'Notes' },
  ];

  assert.deepEqual(filterItems(items, 'اكتب').map((i) => i.text), ['أكتب خطابًا']);
  assert.deepEqual(filterItems(items, 'على').map((i) => i.text), ['علي بن أبي طالب']);
  assert.deepEqual(filterItems(items, 'علي').map((i) => i.text), ['علي بن أبي طالب']);
  assert.deepEqual(filterItems(items, 'مدرسه'), []);
});

test('filterItems matches text and source app, diacritic-insensitive', () => {
  const items = [
    { text: 'أكتب خطابًا رسميًا', sourceApp: 'ChatGPT' },
    { text: 'SELECT * FROM users', sourceApp: 'TablePlus' },
    { text: 'رفّ مثبّت', sourceApp: 'Notes' },
  ];
  assert.equal(filterItems(items, '').length, 3);
  assert.equal(filterItems(items, 'select')[0].sourceApp, 'TablePlus');
  assert.equal(filterItems(items, 'chatgpt').length, 1);
  assert.equal(filterItems(items, 'مثبت').length, 1); // no shadda in query
  assert.equal(filterItems(items, 'غير موجود').length, 0);
});

test('timeAgo matches identity samples', () => {
  // Noon, local: the day words count calendar days (phase 7), so the samples
  // below hold at noon whatever hour the suite happens to run.
  const now = new Date(2026, 11, 2, 12, 0, 0).getTime();
  const min = 60_000;
  assert.equal(timeAgo(now - 10_000, now), 'الآن');
  assert.equal(timeAgo(now - 3 * min, now), 'قبل 3 د');
  assert.equal(timeAgo(now - 30 * min, now), 'قبل 30 د');
  assert.equal(timeAgo(now - 70 * min, now), 'قبل ساعة');
  assert.equal(timeAgo(now - 130 * min, now), 'قبل ساعتين');
  assert.equal(timeAgo(now - 5 * 60 * min, now), 'قبل 5 س');
  assert.equal(timeAgo(now - 30 * 60 * min, now), 'أمس');
  assert.equal(timeAgo(now - 2 * 24 * 60 * min, now), 'قبل يومين');
  assert.equal(timeAgo(now - 4 * 24 * 60 * min, now), 'قبل 4 أيام');
  assert.equal(timeAgo(now - 8 * 24 * 60 * min, now), 'قبل أسبوع');
});

test('metaLine joins source and time like the reference', () => {
  const now = Date.now();
  const item = { sourceApp: 'ChatGPT', createdAt: now - 70 * 60_000 };
  assert.equal(metaLine(item, now), 'ChatGPT • قبل ساعة');
  assert.equal(metaLine({ sourceApp: '', createdAt: now }, now), 'الآن');
});

test('hotkeyDisplay renders macOS symbols in convention order', () => {
  assert.equal(hotkeyDisplay('shift+super+v'), '⇧⌘V');
  assert.equal(hotkeyDisplay('super+shift+v'), '⇧⌘V');
  // RA-009: a named key as macOS names it, not as the accelerator spells it.
  assert.equal(hotkeyDisplay('ctrl+alt+space'), '⌃⌥Space');
  assert.equal(hotkeyDisplay('super+space'), '⌘Space');
  assert.equal(hotkeyDisplay('super+tab'), '⌘Tab');
  assert.equal(hotkeyDisplay('escape'), 'Esc');
  assert.equal(hotkeyDisplay('cmd+F1'), '⌘F1');
  assert.equal(hotkeyDisplay('alt+super+f12'), '⌥⌘F12');
});

test('hotkeyFromEvent builds accelerators and rejects invalid combos', () => {
  assert.equal(
    hotkeyFromEvent({ metaKey: true, shiftKey: true, code: 'KeyV' }),
    'shift+super+v'
  );
  assert.equal(hotkeyFromEvent({ altKey: true, code: 'Digit5' }), 'alt+5');
  assert.equal(hotkeyFromEvent({ metaKey: true, code: 'F6' }), 'super+F6');
  assert.equal(hotkeyFromEvent({ code: 'KeyV' }), null); // no modifier
  assert.equal(hotkeyFromEvent({ metaKey: true, code: 'MetaLeft' }), null); // modifier only
});

test('hotkeyRefusal: ⇧ alone and the shortcuts every app uses cannot be global', () => {
  for (const accel of ['shift+a', 'shift+space', 'shift+5', 'shift+F6']) {
    assert.equal(hotkeyRefusal(accel), 'needs-modifier', accel);
  }
  for (const key of ['c', 'v', 'x', 'a', 'z', 'q', 'w']) {
    assert.equal(hotkeyRefusal(`super+${key}`), 'shared', `⌘${key}`);
  }
  for (const accel of ['shift+super+v', 'alt+super+v', 'ctrl+v', 'alt+5', 'super+k', 'super+F6', 'ctrl+shift+a']) {
    assert.equal(hotkeyRefusal(accel), null, accel);
  }
});


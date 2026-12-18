// Audit 022 ج3: the update window showed the release date as ISO digits,
// «2026-10-20», whose order an RTL line makes ambiguous. It reads «20 أكتوبر
// 2026» in Arabic and “October 20, 2026” in English now — the interface
// language's long date, in 123 digits (i18n-contract §3). The date is a
// calendar day, never shifted by a time zone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { releaseDate } from '../src/js/logic.js';
import { setLanguage } from '../src/js/i18n.js';

test('Arabic: day, month name, year, in 123 digits', () => {
  setLanguage('ar');
  assert.equal(releaseDate('2026-10-20'), '20 أكتوبر 2026');
  assert.equal(releaseDate('2026-01-05'), '5 يناير 2026');
  assert.equal(releaseDate('2025-12-31'), '31 ديسمبر 2025');
  assert.equal(releaseDate('2024-02-29'), '29 فبراير 2024', 'a leap day');
  assert.equal(releaseDate('2025-02-29'), null, 'and none where there is none');
  assert.doesNotMatch(releaseDate('2026-10-20'), /[٠-٩]/u);
});

test('English: its own long date, the same day', () => {
  setLanguage('en');
  try {
    assert.equal(releaseDate('2026-10-20'), 'October 20, 2026');
  } finally {
    setLanguage('ar');
  }
});

test('what is not a date is not shown as one', () => {
  for (const bad of ['', null, undefined, '2026-13-01', '2026-02-30', 'yesterday', '2026-10-20T00:00:00Z']) {
    assert.equal(releaseDate(bad), null, String(bad));
  }
});

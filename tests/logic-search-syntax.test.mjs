// المرحلة ٧ (اللوحة الجديدة): البحث يفهم «من: التطبيق» والأيام، ويعرف أين
// يقع ما طابق في النص نفسه ليُميَّز بالأصفر. ولا يغيّر شيئًا في بحثٍ بلا
// هذه الكلمات: العبارة كلها تُطابَق كما كانت.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dayBucket, filterItems, highlightRanges, parseQuery, relativeTimeAr } from '../src/js/logic.js';

const HOUR = 3_600_000;
// منتصف النهار بالتوقيت المحلي، فلا يقع «قبل ساعة» في أمس.
const NOW = new Date(2026, 11, 2, 12, 0, 0).getTime();
const at = (y, m, d, h = 12) => new Date(y, m, d, h, 0, 0).getTime();

const item = (id, text, sourceApp, createdAt, extra = {}) => ({
  id,
  type: 'text',
  text,
  sourceApp,
  createdAt,
  isPinned: false,
  ...extra,
});

test('dayBucket: calendar days in local time, not 24-hour windows', () => {
  assert.equal(dayBucket(NOW - HOUR, NOW), 'today');
  assert.equal(dayBucket(at(2026, 11, 2, 0), NOW), 'today', 'just after midnight is today');
  assert.equal(dayBucket(at(2026, 11, 1, 23), NOW), 'yesterday', 'thirteen hours ago, but yesterday');
  assert.equal(dayBucket(at(2026, 11, 1, 0), NOW), 'yesterday');
  assert.equal(dayBucket(at(2026, 10, 30, 23), NOW), 'older');
  assert.equal(dayBucket(NOW + HOUR, NOW), 'today', 'a clock skewed forward is still today');
});

test('relativeTimeAr: «أمس» is the panel’s yesterday, not any time under 48 hours', () => {
  // 04:00: thirty hours back is the evening two days ago — it sits under
  // «أقدم», so it must not say «أمس».
  const early = new Date(2026, 11, 2, 4, 0, 0).getTime();
  assert.equal(dayBucket(early - 30 * HOUR, early), 'older');
  assert.equal(relativeTimeAr(early - 30 * HOUR, early), 'قبل يومين');
  // 23:00: twenty-five hours back is yesterday evening.
  const late = new Date(2026, 11, 2, 23, 0, 0).getTime();
  assert.equal(dayBucket(late - 25 * HOUR, late), 'yesterday');
  assert.equal(relativeTimeAr(late - 25 * HOUR, late), 'أمس');
  // Under a day the hours still say it, whichever panel the row is in.
  assert.equal(relativeTimeAr(early - 5 * HOUR, early), 'قبل ٥ س');
  assert.equal(dayBucket(early - 5 * HOUR, early), 'yesterday');
});

test('parseQuery: a plain query is one phrase, exactly as before', () => {
  assert.deepEqual(parseQuery('  قاعة الإبداع '), {
    sources: [],
    days: [],
    text: 'قاعة الابداع',
    textRaw: 'قاعة الإبداع',
  });
  // Spacing inside the phrase is kept: it is matched as one substring.
  assert.equal(parseQuery('a  b').textRaw, 'a  b');
});

test('parseQuery: «من:» takes the next word with or without a space, and day words', () => {
  assert.deepEqual(parseQuery('من:Safari'), { sources: ['safari'], days: [], text: '', textRaw: '' });
  assert.deepEqual(parseQuery('من: Safari'), { sources: ['safari'], days: [], text: '', textRaw: '' });
  const q = parseQuery('رابط من: Safari أمس');
  assert.deepEqual(q.sources, ['safari']);
  assert.deepEqual(q.days, [{ bucket: 'yesterday', word: 'امس' }]);
  assert.equal(q.text, 'رابط');
  assert.equal(q.textRaw, 'رابط');
  assert.deepEqual(parseQuery('امس').days, [{ bucket: 'yesterday', word: 'امس' }], 'without the hamza too');
  assert.deepEqual(parseQuery('اليوم').days, [{ bucket: 'today', word: 'اليوم' }]);
  assert.deepEqual(parseQuery('أقدم').days, [{ bucket: 'older', word: 'اقدم' }]);
  // Still being typed: «من:» with nothing after it narrows nothing.
  assert.deepEqual(parseQuery('من:'), { sources: [], days: [], text: '', textRaw: '' });
  // «من» without the colon is an ordinary word.
  assert.equal(parseQuery('من هنا').text, 'من هنا');
});

test('filterItems: «من:» narrows by the app, days by the calendar', () => {
  const items = [
    item('safari-today', 'https://example.com/a', 'Safari', NOW - HOUR),
    item('notes-today', 'ملاحظة اليوم', 'الملاحظات', NOW - 2 * HOUR),
    item('safari-yesterday', 'https://example.com/b', 'Safari', at(2026, 11, 1, 9)),
    item('mail-older', 'شكرًا لكم', 'Mail', at(2026, 10, 20)),
  ];
  const ids = (query) => filterItems(items, query, null, NOW).map((entry) => entry.id);

  assert.deepEqual(ids('من: Safari'), ['safari-today', 'safari-yesterday']);
  assert.deepEqual(ids('من:الملاحظات'), ['notes-today']);
  assert.deepEqual(ids('أمس'), ['safari-yesterday']);
  assert.deepEqual(ids('من: Safari أمس'), ['safari-yesterday']);
  assert.deepEqual(ids('أقدم'), ['mail-older']);
  // A day word is also a word: text that says «اليوم» is still found by it.
  assert.deepEqual(ids('اليوم'), ['safari-today', 'notes-today']);
  assert.deepEqual(ids('من: Safari example.com/b'), ['safari-yesterday']);
  assert.deepEqual(ids('من:'), items.map((entry) => entry.id), 'nothing to narrow by yet');
});

test('filterItems: Rust’s deeper matches widen the phrase, never the app or the day', () => {
  const items = [
    item('a', 'short', 'Safari', NOW - HOUR),
    item('b', 'short', 'Mail', NOW - HOUR),
  ];
  const deep = new Set(['a', 'b']);
  assert.deepEqual(
    filterItems(items, 'من: Safari hidden', deep, NOW).map((entry) => entry.id),
    ['a']
  );
  assert.deepEqual(filterItems(items, 'hidden', deep, NOW).map((entry) => entry.id), ['a', 'b']);
});

test('highlightRanges: positions in the text as copied, harakat included', () => {
  assert.deepEqual(highlightRanges('Hello hello', 'hello'), [
    [0, 5],
    [6, 11],
  ]);
  // «الإبداع» typed as «الابداع»: the alef fold maps back to the original.
  const text = 'قاعة الإبداع';
  const [[start, end]] = highlightRanges(text, 'الابداع');
  assert.equal(text.slice(start, end), 'الإبداع');
  // Harakat inside and after the match belong to it.
  const voweled = 'كَتَبَ الدرسَ';
  const ranges = highlightRanges(voweled, 'كتب');
  assert.equal(voweled.slice(ranges[0][0], ranges[0][1]), 'كَتَبَ');
  // Arabic-Indic digits match the Latin ones typed, and the other way round.
  assert.deepEqual(highlightRanges('الساعة ١٠ صباحًا', '10'), [[7, 9]]);
  assert.deepEqual(highlightRanges('anything', ''), []);
  assert.deepEqual(highlightRanges('anything', 'zzz'), []);
});

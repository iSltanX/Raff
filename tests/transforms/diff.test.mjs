// «قارن بالأصل» (الميزة 11): الفرق كلمةً كلمة، وفواصل الأسطر والمسافات رموز
// مستقلة، وكل جهة من الفرق تعيد نصّها حرفًا حرفًا بالاتجاهين.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changesOf, diffWords, sidesOf, tokenize } from '../../src/js/transforms/diff.js';

test('words, runs of spaces and line breaks are tokens', () => {
  assert.deepEqual(tokenize('أ  ب\nC d'), ['أ', '  ', 'ب', '\n', 'C', ' ', 'd']);
  assert.deepEqual(tokenize(''), []);
});

test('each side of the diff gives its text back, mixed directions included', () => {
  const pairs = [
    ['إن اللغة\nمن أغنى', 'إن اللغة من أغنى'],
    ['Raff على macOS 15', 'رفّ على macOS 15 Sequoia'],
    ['', 'جديد'],
    ['قديم', ''],
    ['a b c', 'a b c'],
    ['\u200fسطر\u200f\nآخر', 'سطر آخر'],
  ];
  for (const [a, b] of pairs) {
    const ops = diffWords(a, b);
    assert.deepEqual(sidesOf(ops), { before: a, after: b }, JSON.stringify([a, b]));
  }
});

test('a joined line is a removed break, a collapsed run a removed space', () => {
  assert.deepEqual(changesOf(diffWords('أ  ب\nج', 'أ ب ج')), [
    { del: '  ', ins: ' ' },
    { del: '\n', ins: ' ' },
  ]);
});

test('a removed word and an added one are their own changes', () => {
  const changes = changesOf(diffWords('سنة 2026 النشر', 'سنة النشر'));
  assert.deepEqual(changes, [{ del: '2026 ', ins: '' }]);
  assert.deepEqual(changesOf(diffWords('a', 'a b')), [{ del: '', ins: ' b' }]);
});

test('random texts round-trip', () => {
  let seed = 7;
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const pick = ['أ', 'ب', 'x', ' ', '  ', '\n', '١'];
  const make = () => Array.from({ length: Math.floor(rand() * 40) }, () => pick[Math.floor(rand() * pick.length)]).join('');
  for (let i = 0; i < 300; i += 1) {
    const a = make();
    const b = make();
    assert.deepEqual(sidesOf(diffWords(a, b)), { before: a, after: b });
  }
});

test('a long text past the search limit still diffs, coarsely', () => {
  const a = Array.from({ length: 6000 }, (_, i) => `w${i}`).join(' ');
  const b = Array.from({ length: 6000 }, (_, i) => `v${i}`).join(' ');
  const ops = diffWords(a, b);
  assert.deepEqual(sidesOf(ops), { before: a, after: b });
});

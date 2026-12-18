// «التجميعة» (3.1): the joins are pure — five shapes, each text kept with
// its lines, tashkeel, digits and direction, numbers in 123 — and the model
// is an ordered list in memory. The shapes are named in both languages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mountPanel } from '../helpers/panel-harness.mjs';

await mountPanel({ pinned: [], history: [], settings: null, axTrusted: true });
const { FORMATS, createComposition, fragmentEntry, itemEntry, joinTexts, parseSeparator } = await import(
  '../../src/js/panel/compose.js'
);

const ARABIC = 'قالَ المُعَلِّمُ: العِلْمُ نُورٌ\nوالجَهْلُ ظَلامٌ';
const ENGLISH = 'The quick brown fox';
const MIXED = 'راجع الرابط https://example.com/a?b=1 قبل ٣ أيام';

test('the five shapes, over Arabic with tashkeel, English and a mixed line with a link', () => {
  const texts = [ARABIC, ENGLISH, MIXED];
  assert.equal(joinTexts(texts, 'numbered'), `1. ${ARABIC}\n2. ${ENGLISH}\n3. ${MIXED}`);
  assert.equal(joinTexts(texts, 'bulleted'), `• ${ARABIC}\n• ${ENGLISH}\n• ${MIXED}`);
  assert.equal(joinTexts(texts, 'lines'), `${ARABIC}\n${ENGLISH}\n${MIXED}`);
  assert.equal(joinTexts(texts, 'paragraphs'), `${ARABIC}\n\n${ENGLISH}\n\n${MIXED}`);
  assert.equal(joinTexts(texts, 'custom', ' / '), `${ARABIC} / ${ENGLISH} / ${MIXED}`);
  assert.deepEqual([...FORMATS], ['numbered', 'bulleted', 'lines', 'paragraphs', 'custom']);
});

test('each text keeps what it carries: its lines, tashkeel, Hindi digits and the link', () => {
  const out = joinTexts([ARABIC, MIXED], 'lines');
  assert.ok(out.includes('المُعَلِّمُ'), 'tashkeel kept');
  assert.ok(out.includes('نُورٌ\nوالجَهْلُ'), 'its own line break kept');
  assert.ok(out.includes('٣'), 'the digits it came with');
  assert.ok(out.includes('https://example.com/a?b=1'), 'the link whole');
});

test('numbers the app writes are 123, past nine too', () => {
  const out = joinTexts(Array.from({ length: 11 }, (_, i) => `x${i}`), 'numbered');
  assert.match(out, /^1\. x0\n/u);
  assert.match(out, /\n10\. x9\n11\. x10$/u);
  assert.doesNotMatch(out, /[٠-٩]/u);
});

test('blank space at a text’s ends goes, and an empty text is left out', () => {
  assert.equal(joinTexts(['  a \n', '', '\n\nb'], 'numbered'), '1. a\n2. b');
  assert.equal(joinTexts([], 'paragraphs'), '');
});

test('a typed separator: \\n is a line break, \\t a tab, \\\\ a backslash', () => {
  assert.equal(parseSeparator('\\n---\\n'), '\n---\n');
  assert.equal(parseSeparator('\\t'), '\t');
  assert.equal(parseSeparator('a\\\\b'), 'a\\b');
  assert.equal(joinTexts(['a', 'b'], 'custom', '\\n—\\n'), 'a\n—\nb');
});

test('the model: ordered, reordered, reversed, emptied — and each entry a snapshot', () => {
  const list = createComposition();
  const seen = [];
  list.subscribe((entries) => seen.push(entries.length));
  const item = { id: 'i1', type: 'text', text: 'أصل النص', sourceApp: 'Notes' };
  list.add(itemEntry(item, item.text), fragmentEntry(item, 'النص', [4, 8]), { text: '' });
  assert.equal(list.size, 2, 'an empty text is not an entry');
  item.text = 'تغيّر';
  assert.deepEqual(list.texts(), ['أصل النص', 'النص'], 'the item changing changes no entry');
  assert.equal(list.entries[1].kind, 'fragment');
  assert.deepEqual([...list.entries[1].range], [4, 8]);
  assert.equal(list.entries[1].sourceId, 'i1');
  assert.ok(Object.isFrozen(list.entries[0]));
  assert.equal(list.move(1, -1), true);
  assert.deepEqual(list.texts(), ['النص', 'أصل النص']);
  assert.equal(list.move(0, -1), false, 'not past the start');
  list.reverse();
  assert.deepEqual(list.texts(), ['أصل النص', 'النص']);
  list.remove(0);
  assert.deepEqual(list.texts(), ['النص']);
  list.clear();
  assert.equal(list.size, 0);
  assert.deepEqual(seen, [2, 2, 2, 1, 0]);
});

test('every shape, and every word of the compose namespace, in both languages', () => {
  const words = (lang) => JSON.parse(readFileSync(new URL(`../../src/locales/${lang}/compose.json`, import.meta.url), 'utf8'));
  const ar = words('ar');
  const en = words('en');
  assert.deepEqual(Object.keys(ar).sort(), Object.keys(en).sort());
  for (const format of FORMATS) {
    assert.ok(ar[`compose.format.${format}`], `ar ${format}`);
    assert.ok(en[`compose.format.${format}`], `en ${format}`);
  }
  assert.equal(ar['compose.format.numbered'], 'قائمة مرقّمة');
  assert.equal(en['compose.format.numbered'], 'Numbered list');
});

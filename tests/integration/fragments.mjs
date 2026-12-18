// السابع (25): أجزاء من عدة منسوخات في لصقة واحدة.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HINDI_DIGITS, extraItem, openPage, speaks } from './helpers.mjs';
import { selectRowByKeyboard } from '../helpers/panel-harness.mjs';

export default async function fragments(lang) {
  const AR = 'قالَ المُعَلِّمُ: العِلْمُ نُورٌ ١٢ والجَهْلُ ظَلامٌ.';
  const EN = 'The quick brown fox jumps over the lazy dog.';
  const MIXED = 'راجع https://example.com/path?q=1 قبل الاجتماع';
  const items = [extraItem('ar', 'text', AR, 0.1), extraItem('en', 'text', EN, 0.2), extraItem('mx', 'text', MIXED, 0.3)];
  const parts = [
    ['ar', AR.indexOf('العِلْمُ'), AR.indexOf(' والجَهْلُ')],
    ['en', EN.indexOf('quick'), EN.indexOf(' jumps')],
    ['mx', MIXED.indexOf('https'), MIXED.indexOf(' قبل')],
  ];
  const p = await openPage('panel', { lang, extras: items });
  const preview = await import('../../src/js/panel/preview.js');

  test(`${lang}: a part of each of three items, pasted once, the originals as they were`, async () => {
    for (const [id, start, end] of parts) {
      selectRowByKeyboard(p.dom, id);
      if (p.byId('preview').hidden) await p.key({ key: 'y', code: 'KeyY', metaKey: true });
      await p.settle();
      preview.selectInPreview(start, end);
      await p.key({ key: 'å', code: 'KeyA', altKey: true });
    }
    await p.key({ key: 'Escape' });
    speaks(p, p.byId('compose-shelf'), [AR.slice(parts[0][1], parts[0][2]), 'quick brown fox', 'https://example.com/path?q=1', 'Safari']);
    await p.key({ key: '√', code: 'KeyV', altKey: true });
    const review = p.byId('compose-review');
    assert.equal(review.hidden, false);
    await p.click(review.querySelector('input[value="lines"]'));
    const expected = parts.map(([id, start, end]) => items.find((i) => i.id === id).text.slice(start, end)).join('\n');
    assert.equal(p.byId('compose-review-out').textContent, expected);
    await p.key({ key: 'Enter', metaKey: true }, review.querySelector('[data-review="paste"]'));
    assert.deepEqual(p.sent('paste_text').map((a) => a.text), [expected]);
    assert.match(expected, HINDI_DIGITS, 'copied digits stay as copied');
    assert.deepEqual(p.sent('delete_item'), []);
    assert.deepEqual(p.sent('copy_item'), []);
    assert.deepEqual(p.errors, []);
  });
}

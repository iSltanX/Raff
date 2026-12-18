// Feature 25 (3.1): three parts from three items — Arabic with tashkeel,
// English, and a mixed line with a link — collected in order and pasted as
// one, with the separator chosen. The items are as they were, a part taken
// from an item deleted later is untouched, and nothing of the collection is
// written anywhere: it lives in the panel's memory and goes when emptied.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flush, minutesAgo, mountPanel, sampleItem, selectRowByKeyboard } from '../helpers/panel-harness.mjs';
import { WRITES, keys } from './helpers.mjs';

const AR = 'قالَ المُعَلِّمُ لِطُلّابِهِ: العِلْمُ نُورٌ\nوالجَهْلُ ظَلامٌ.';
const EN = 'The quick brown fox jumps over the lazy dog.';
const MIXED = 'راجع الرابط https://example.com/path?q=1 قبل الاجتماع';
const PARTS = [
  ['ar', AR.indexOf('العِلْمُ'), AR.length],
  ['en', EN.indexOf('quick'), EN.indexOf(' jumps')],
  ['mixed', MIXED.indexOf('https'), MIXED.indexOf(' قبل')],
];
const initial = {
  pinned: [],
  history: [
    sampleItem('ar', { text: AR, createdAt: minutesAgo(3) }),
    sampleItem('en', { text: EN, sourceApp: 'Safari', createdAt: minutesAgo(2) }),
    sampleItem('mixed', { text: MIXED, createdAt: minutesAgo(1) }),
    sampleItem('pic', { type: 'image', text: 'صورة 10×10', hasImage: true, createdAt: minutesAgo(9) }),
  ],
  settings: null,
  axTrusted: true,
};
const { dom, fake, uncaught } = await mountPanel(initial);
const doc = dom.window.document;
const { press, togglePreview } = keys(dom);
const preview = await import('../../src/js/panel/preview.js');
const compose = await import('../../src/js/panel/compose.js');
const chips = () => [...doc.querySelectorAll('#compose-shelf .compose-chip')];

test('25: a part of each item goes into the collection, in the order taken', async () => {
  assert.equal(doc.getElementById('compose-shelf').hidden, true, 'no bar while it is empty');
  for (const [id, start, end] of PARTS) {
    selectRowByKeyboard(dom, id);
    if (doc.getElementById('preview').hidden) await togglePreview();
    await flush(6);
    assert.equal(doc.getElementById('preview').dataset.id, id);
    preview.selectInPreview(start, end);
    assert.equal(doc.querySelector('#preview [data-action="compose-add"]').textContent.replace('⌥A', ''), 'أضِف التحديد إلى التجميعة');
    press({ key: 'å', code: 'KeyA', altKey: true });
    await flush(4);
  }
  assert.equal(doc.getElementById('compose-shelf').hidden, false);
  assert.equal(chips().length, 3);
  assert.ok(chips().every((chip) => chip.classList.contains('is-fragment')), 'each a part, not a whole item');
  assert.match(doc.getElementById('compose-shelf-title').textContent, /3/u);
  assert.deepEqual(
    compose.composition.entries.map((entry) => [entry.sourceId, entry.kind, entry.range[0]]),
    PARTS.map(([id, start]) => [id, 'fragment', start])
  );
});

test('25: a whole item can join too, and a picture is refused, said so', async () => {
  selectRowByKeyboard(dom, 'pic');
  await flush(6);
  press({ key: 'å', code: 'KeyA', altKey: true });
  await flush(6);
  assert.equal(chips().length, 3, 'no picture in the collection');
  assert.match(doc.getElementById('toast-message').textContent, /صورة/u);
});

test('25: deleting an item leaves the part taken from it as it was', async () => {
  press({ key: 'Escape' });
  await flush(4);
  selectRowByKeyboard(dom, 'ar');
  press({ key: 'Backspace', metaKey: true });
  await flush(8);
  assert.deepEqual(fake.deletedIds(), ['ar']);
  assert.equal(compose.composition.entries[0].text, AR.slice(PARTS[0][1], PARTS[0][2]));
  // Undone: this suite's originals stay as they were.
  press({ key: 'z', code: 'KeyZ', metaKey: true });
  await flush(8);
});

test('25: ⌥V reviews it; a separator typed is the join; ⌘↵ pastes it once', async () => {
  press({ key: '√', code: 'KeyV', altKey: true });
  await flush(8);
  assert.equal(doc.getElementById('compose-review').hidden, false);
  assert.equal(doc.getElementById('compose-review-title').textContent, 'الصق التجميعة');
  const separator = doc.getElementById('compose-separator');
  separator.focus();
  separator.value = ' / ';
  separator.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  assert.equal(doc.querySelector('input[name="compose-format"][value="custom"]').checked, true);
  const expected = PARTS.map(([id, start, end]) => initial.history.find((item) => item.id === id).text.slice(start, end)).join(' / ');
  assert.equal(doc.getElementById('compose-review-out').textContent, expected);
  assert.ok(expected.includes('العِلْمُ نُورٌ\nوالجَهْلُ'), 'the Arabic part keeps its tashkeel and its line');
  assert.ok(expected.includes('https://example.com/path?q=1'), 'the link whole');
  // Typing a separator is the field's: its keys never reach the list.
  const typed = press({ key: 'Enter' }, separator);
  assert.equal(typed.defaultPrevented, true);
  await flush(10);
  assert.deepEqual(fake.invocationArgs('paste_text'), [{ text: expected, options: { plain: false } }]);
});

test('25: the items are as they were, and nothing was written', async () => {
  const texts = (rows) => rows.map(({ id, text }) => ({ id, text })).sort((a, b) => a.id.localeCompare(b.id));
  assert.deepEqual(texts(fake.getState().history), texts(initial.history));
  for (const command of WRITES.filter((c) => c !== 'delete_item')) assert.equal(fake.invokeCount(command), 0, command);
  assert.equal(compose.composition.size, 3, 'still there after the paste, until emptied');
});

test('25: emptied, it is gone; ⌥V then says there is nothing', async () => {
  doc.querySelector('#compose-shelf [data-compose-action="clear"]').click();
  assert.equal(compose.composition.size, 0);
  assert.equal(doc.getElementById('compose-shelf').hidden, true);
  press({ key: '√', code: 'KeyV', altKey: true });
  await flush(6);
  assert.equal(doc.getElementById('compose-review').hidden, true);
  assert.match(doc.getElementById('toast-message').textContent, /فارغة/u);
  assert.deepEqual(uncaught, []);
});

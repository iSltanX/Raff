// 3.1 in English: the same picking, review, collection and match place, every
// word of رفّ's own in English, numbers in 123 — and what is pasted exactly
// what the Arabic interface pastes: the joins never depend on the language.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { click, flush, minutesAgo, mountPanel, sampleItem, selectRowByKeyboard } from '../helpers/panel-harness.mjs';
import { keys } from './helpers.mjs';

const ARABIC = /[\u0620-\u064a]/u;
const NOTE = 'مَوْعِدُ التَّسْلِيمِ هو الغد، وبعده مَوْعِدُ الدفع.';
const initial = {
  pinned: [],
  history: [
    sampleItem('a', { text: 'https://example.com/a', type: 'link', createdAt: minutesAgo(3) }),
    sampleItem('b', { text: 'Second line', createdAt: minutesAgo(2) }),
    sampleItem('c', { text: NOTE, createdAt: minutesAgo(1) }),
  ],
  settings: null,
  axTrusted: true,
};
const { dom, fake, uncaught } = await mountPanel(initial);
const doc = dom.window.document;
const { press, type, togglePreview, badge } = keys(dom);
const preview = await import('../../src/js/panel/preview.js');

fake.emit('language-changed', { language: 'en' });
await flush(10);

const ownWords = (root) =>
  [root.textContent, ...[...root.querySelectorAll('[aria-label],[placeholder],[title]')].map((x) => [x.getAttribute('aria-label'), x.getAttribute('placeholder'), x.getAttribute('title')].join(' '))].join(' ');

test('en: picked rows, the review, its five formats — all in English', async () => {
  assert.equal(doc.documentElement.dir, 'ltr');
  selectRowByKeyboard(dom, 'b');
  press({ key: 'ArrowDown', shiftKey: true });
  assert.deepEqual([badge('a'), badge('b')], ['1', '2']);
  await flush(1);
  assert.equal(doc.getElementById('feedback-announcer').textContent, '2 items selected, ↵ pastes them together');
  press({ key: 'Enter' });
  await flush(10);
  const review = doc.getElementById('compose-review');
  assert.equal(doc.getElementById('compose-review-title').textContent, 'Paste together');
  assert.deepEqual(
    [...review.querySelectorAll('.compose-format span')].map((el) => el.textContent),
    ['Numbered list', 'Bulleted list', 'Lines', 'Paragraphs', 'Custom separator']
  );
  // Its words; the texts listed are the user's, and are left out here.
  const words = ownWords(review).replace(/https:\/\/example\.com\/a|Second line/gu, '');
  assert.doesNotMatch(words, ARABIC);
  click(dom, review.querySelector('input[value="numbered"]'));
  assert.equal(doc.getElementById('compose-review-out').textContent, '1. https://example.com/a\n2. Second line');
  press({ key: 'Enter', metaKey: true });
  await flush(10);
  assert.deepEqual(fake.invocationArgs('paste_text').at(-1), {
    text: '1. https://example.com/a\n2. Second line',
    options: { plain: false },
  });
});

test('en: the match place says «1 of 2», and its controls are English', async () => {
  await type('موعد');
  selectRowByKeyboard(dom, 'c');
  await togglePreview();
  const find = doc.getElementById('preview-find');
  assert.equal(find.hidden, false);
  assert.equal(doc.getElementById('preview-find-position').textContent, '1 of 2');
  assert.equal(doc.querySelector('#preview-body mark.is-current').textContent, 'مَوْعِدُ');
  assert.doesNotMatch(ownWords(find), ARABIC);
  press({ key: 'g', code: 'KeyG', metaKey: true });
  assert.equal(doc.getElementById('preview-find-position').textContent, '2 of 2');
});

test('en: a selection, collected; the bar and the buttons speak English', async () => {
  preview.selectInPreview(0, NOTE.indexOf(' هو'));
  assert.equal(doc.querySelector('#preview [data-action="paste"] [data-i18n]').textContent, 'Paste Selection');
  assert.equal(doc.querySelector('#preview [data-action="compose-add"] [data-i18n]').textContent, 'Add Selection to Collection');
  press({ key: 'å', code: 'KeyA', altKey: true });
  await flush(4);
  const shelf = doc.getElementById('compose-shelf');
  assert.equal(doc.getElementById('compose-shelf-title').textContent, 'Collection: 1 item');
  assert.doesNotMatch(ownWords(shelf).replace(/مَوْعِدُ التَّسْلِيمِ/gu, ''), ARABIC);
  assert.equal(doc.getElementById('toast-message').textContent, 'Added to the collection, now 1');
  press({ key: '√', code: 'KeyV', altKey: true });
  await flush(8);
  assert.equal(doc.getElementById('compose-review-title').textContent, 'Paste collection');
  press({ key: 'Enter', metaKey: true });
  await flush(10);
  // The format chosen earlier stays chosen for the session.
  assert.equal(doc.querySelector('input[name="compose-format"]:checked').value, 'numbered');
  assert.deepEqual(fake.invocationArgs('paste_text').at(-1), { text: '1. مَوْعِدُ التَّسْلِيمِ', options: { plain: false } });
  assert.deepEqual(uncaught, []);
});

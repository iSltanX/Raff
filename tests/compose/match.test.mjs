// Features 13 and 14 (3.1): the preview opens on the place the search
// matched — past the 1000 characters a row carries, its tashkeel as copied —
// steps between the places in order, and a part selected in it, across that
// cut, pastes as it stands: its lines, its tashkeel. The item is whole when
// opened again, and nothing of it changed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flush, minutesAgo, mountPanel, sampleItem, selectRowByKeyboard } from '../helpers/panel-harness.mjs';
import { WRITES, keys } from './helpers.mjs';

const PHRASE = 'مَوْعِدُ التَّسْلِيمِ';
const filler = (n) => 'نص تمهيدي في العقد. '.repeat(n);
// The phrase three times, the first past character 1500.
const CONTRACT = [
  filler(80),
  `واتفق الطرفان على أن ${PHRASE} هو 25 ديسمبر.`,
  filler(10),
  `ويُذكَّر بـ${PHRASE} قبل أسبوع.`,
  `ولا يتأخر ${PHRASE} إلا بعذر.`,
].join('\n');
const cut = (text) => `${[...text].slice(0, 1000).join('')}…`;

// An article over the cut, in lines, with tashkeel.
const ARTICLE = Array.from({ length: 40 }, (_, i) => `السطرُ ${i + 1}: العِلْمُ نُورٌ والجَهْلُ ظَلامٌ، وهذا تمامُه.`).join('\n');

const initial = {
  pinned: [],
  history: [
    sampleItem('contract', { text: cut(CONTRACT), fullText: CONTRACT, createdAt: minutesAgo(1) }),
    sampleItem('article', { text: cut(ARTICLE), fullText: ARTICLE, createdAt: minutesAgo(2) }),
    sampleItem('short', { text: 'سطر قصير', createdAt: minutesAgo(3) }),
  ],
  settings: null,
  axTrusted: true,
};
const { dom, fake, uncaught } = await mountPanel(initial);
const doc = dom.window.document;
const { press, type, togglePreview } = keys(dom);
const preview = await import('../../src/js/panel/preview.js');

const marks = () => [...doc.querySelectorAll('#preview-body mark.preview-hit')];
const current = () => doc.querySelector('#preview-body mark.is-current');
const position = () => doc.getElementById('preview-find-position').textContent;

test('13: the preview opens on the place, after 1500 characters, with the tashkeel of the original', async () => {
  assert.ok(CONTRACT.indexOf(PHRASE) > 1500);
  fake.setSearchResults(['contract']);
  await type('موعد التسليم');
  assert.deepEqual(fake.invocationArgs('search_items').at(-1), { query: 'موعد التسليم' });
  assert.equal(doc.querySelector('.row.selected')?.dataset.id, 'contract');
  await togglePreview();

  assert.equal(doc.getElementById('preview').hidden, false);
  assert.deepEqual(fake.invocationArgs('find_in_item').at(-1), { id: 'contract', query: 'موعد التسليم' });
  assert.equal(marks().length, 3, 'all three places are marked');
  assert.equal(current().textContent, PHRASE, 'the place as copied, vowelled');
  assert.equal(doc.querySelector('#preview-body .preview-text').textContent, CONTRACT, 'the whole text, past the cut');
  assert.equal(doc.getElementById('preview-find').hidden, false);
  assert.equal(position(), '1 من 3');
});

test('13: ↓ and ⌘G step through the three in order, and round again; ⇧⌘G goes back', async () => {
  const at = () => Number(current().dataset.hit);
  press({ key: 'g', code: 'KeyG', metaKey: true });
  assert.equal(at(), 1);
  assert.equal(position(), '2 من 3');
  doc.querySelector('[data-find="next"]').click();
  assert.equal(at(), 2);
  assert.equal(position(), '3 من 3');
  press({ key: 'g', code: 'KeyG', metaKey: true });
  assert.equal(at(), 0, 'after the last, the first');
  press({ key: 'G', code: 'KeyG', metaKey: true, shiftKey: true });
  assert.equal(at(), 2, 'before the first, the last');
  doc.querySelector('[data-find="previous"]').click();
  assert.equal(at(), 1);
  const starts = marks().map((mark) => CONTRACT.indexOf(mark.textContent, 0));
  assert.ok(starts.every((start) => start >= 0));
});

test('13: «انسخ الجملة» and «الصق الفقرة» take the place shown', async () => {
  doc.querySelector('[data-find="sentence"]').click();
  await flush(6);
  const line = CONTRACT.split('\n')[3];
  assert.deepEqual(fake.invocationArgs('copy_text').at(-1), { text: line });
  doc.querySelector('[data-find="paragraph"]').click();
  await flush(6);
  assert.deepEqual(fake.invocationArgs('paste_text').at(-1), { text: line, options: { plain: false } });
});

test('13: with no query the bar goes, and the text has no marks', async () => {
  await type('');
  assert.equal(doc.getElementById('preview-find').hidden, true);
  assert.equal(marks().length, 0);
  press({ key: 'Escape' });
  await flush(6);
  assert.equal(doc.getElementById('preview').hidden, true);
});

test('14: a part selected across the cut pastes as it stands, its lines and tashkeel', async () => {
  selectRowByKeyboard(dom, 'article');
  await togglePreview();
  const text = doc.querySelector('#preview-body .preview-text');
  assert.equal(text.textContent, ARTICLE, 'the whole article, not the 1000 characters of the row');
  assert.equal(doc.getElementById('preview-size').textContent.includes('أكثر'), false, 'its real length is said');

  const [start, end] = [950, 1130];
  assert.ok(ARTICLE.slice(start, end).includes('\n'), 'the part crosses a line');
  preview.selectInPreview(start, end);
  const paste = doc.querySelector('#preview [data-action="paste"]');
  assert.equal(paste.textContent.replace(/↵/u, ''), 'الصق التحديد');
  assert.equal(doc.querySelector('#preview [data-action="copy"]').textContent.replace(/⌘C/u, '').trim(), 'انسخ التحديد');

  press({ key: 'Enter' });
  await flush(6);
  assert.deepEqual(fake.invocationArgs('paste_text').at(-1), { text: ARTICLE.slice(start, end), options: { plain: false } });
  assert.equal(fake.invokeCount('paste_item'), 0, 'the whole item was not pasted');

  press({ key: 'c', code: 'KeyC', metaKey: true });
  await flush(6);
  assert.deepEqual(fake.invocationArgs('copy_text').at(-1), { text: ARTICLE.slice(start, end) });
  assert.equal(fake.invokeCount('copy_item'), 0);
});

test('14: once the selection goes, the buttons and ↵ are the whole item’s again', async () => {
  dom.window.getSelection().removeAllRanges();
  doc.dispatchEvent(new dom.window.Event('selectionchange'));
  assert.equal(doc.querySelector('#preview [data-action="paste"]').textContent.replace(/↵/u, ''), 'لصق');
  press({ key: 'Enter' });
  await flush(6);
  assert.deepEqual(fake.invocationArgs('paste_item').at(-1), { id: 'article', plain: false });
});

test('14: the keyboard reaches the text by Tab, and its keys stay there', async () => {
  const search = doc.getElementById('search');
  search.focus();
  press({ key: 'Tab' }, search);
  const text = doc.querySelector('#preview-body .preview-text');
  assert.equal(doc.activeElement, text);
  const before = doc.querySelector('.row.selected')?.dataset.id;
  press({ key: 'ArrowDown' }, text);
  assert.equal(doc.querySelector('.row.selected')?.dataset.id, before, 'the list does not move under the caret');
  press({ key: 'a', code: 'KeyA', metaKey: true }, text);
  assert.equal(preview.previewSelection()?.text, ARTICLE, '⌘A selects the text, all of it');
  press({ key: 'Escape' }, text);
  assert.equal(preview.previewSelection(), null, 'Esc lets the selection go first');
  press({ key: 'Escape' }, text);
  assert.equal(doc.activeElement, search, 'then gives the keyboard back to search');
  assert.equal(doc.getElementById('preview').hidden, false, 'the preview stays');
});

test('14: opened again, the article is whole, and nothing was written', async () => {
  press({ key: 'Escape' });
  await flush(6);
  await togglePreview();
  assert.equal(doc.querySelector('#preview-body .preview-text').textContent, ARTICLE);
  // The texts as they were: the paste above counted a use, and that is all.
  const texts = (rows) => rows.map(({ id, text, fullText }) => ({ id, text, fullText }));
  assert.deepEqual(texts(fake.getState().history), texts(initial.history));
  for (const command of WRITES.filter((c) => c !== 'paste_item')) assert.equal(fake.invokeCount(command), 0, command);
  assert.deepEqual(uncaught, []);
});

// Feature 01 (3.1): five links, picked at once, paste as a numbered list from
// 1 to 5 in the order the review shows — the order they were copied — though
// the list shows the newest first. Each link stays its own item in history,
// and a single item still pastes straight away.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { click, flush, minutesAgo, mountPanel, sampleItem, selectRowByKeyboard } from '../helpers/panel-harness.mjs';
import { WRITES, keys } from './helpers.mjs';

const LINKS = [1, 2, 3, 4, 5].map((n) =>
  sampleItem(`l${n}`, { type: 'link', text: `https://example.com/page-${n}`, createdAt: minutesAgo(10 - n) })
);
const initial = {
  pinned: [],
  history: [
    ...LINKS,
    sampleItem('pic', { type: 'image', text: 'صورة 10×10', hasImage: true, createdAt: minutesAgo(20) }),
    sampleItem('note', { text: 'ملاحظة', createdAt: minutesAgo(21) }),
  ],
  settings: { learningEnabled: false },
  axTrusted: true,
};
const { dom, fake, uncaught } = await mountPanel(initial);
const doc = dom.window.document;
const { press, rowIdsShown, badge } = keys(dom);
const review = () => doc.getElementById('compose-review');
const reviewTexts = () => [...doc.querySelectorAll('.compose-review-entry-text')].map((el) => el.textContent);
const out = () => doc.getElementById('compose-review-out').textContent;

test('01: the list shows the newest first', () => {
  assert.deepEqual(rowIdsShown().slice(0, 5), ['l5', 'l4', 'l3', 'l2', 'l1']);
});

test('01: ⇧↓ picks a run; each picked row carries the number it pastes at', async () => {
  selectRowByKeyboard(dom, 'l5');
  for (let i = 0; i < 4; i++) press({ key: 'ArrowDown', shiftKey: true });
  assert.equal(doc.querySelector('.row.selected')?.dataset.id, 'l1', 'the selection moved with the run');
  assert.deepEqual(['l1', 'l2', 'l3', 'l4', 'l5'].map(badge), ['1', '2', '3', '4', '5'], 'as copied: oldest first');
  assert.equal(badge('pic'), null);
  assert.match(doc.querySelector('.row[data-id="l3"] .pick-said').textContent, /3/u, 'said to a screen reader');
  await flush(1);
  assert.match(doc.getElementById('feedback-announcer').textContent, /5/u, 'the count is said');
  press({ key: 'ArrowUp', shiftKey: true });
  assert.equal(badge('l1'), null, 'back one: the run shrinks');
  press({ key: 'ArrowDown', shiftKey: true });
  assert.equal(badge('l1'), '1');
});

test('01: ↵ opens the review, in paste order; reversing turns it round and back', async () => {
  press({ key: 'Enter' });
  await flush(10);
  assert.equal(review().hidden, false);
  assert.equal(doc.getElementById('compose-review-title').textContent, 'الصق معًا');
  assert.equal(fake.invokeCount('paste_item'), 0, '↵ with several picked pastes nothing yet');
  const urls = LINKS.map((item) => item.text);
  assert.deepEqual(reviewTexts(), urls);
  doc.querySelector('[data-review="reverse"]').click();
  assert.deepEqual(reviewTexts(), [...urls].reverse());
  doc.querySelector('[data-review="reverse"]').click();
  assert.deepEqual(reviewTexts(), urls);
  // A key the review holds never reaches the list behind it.
  const before = doc.querySelector('.row.selected')?.dataset.id;
  press({ key: 'ArrowUp' }, doc.querySelector('[data-review="paste"]'));
  assert.equal(doc.querySelector('.row.selected')?.dataset.id, before);
});

test('01: moved by ⌥↑ and back, then «قائمة مرقّمة» is 1 to 5, and ⌘↵ pastes it once', async () => {
  const third = doc.querySelectorAll('.compose-review-entry')[2].querySelector('[data-review="up"]');
  third.focus();
  press({ key: 'ArrowUp', altKey: true }, third);
  assert.equal(reviewTexts()[1], LINKS[2].text);
  doc.querySelectorAll('.compose-review-entry')[1].querySelector('[data-review="down"]').click();
  assert.deepEqual(reviewTexts(), LINKS.map((item) => item.text));

  click(dom, doc.querySelector('input[name="compose-format"][value="numbered"]'));
  const expected = LINKS.map((item, i) => `${i + 1}. ${item.text}`).join('\n');
  assert.equal(out(), expected, 'the review shows what will be pasted');
  press({ key: 'Enter', metaKey: true }, doc.querySelector('[data-review="paste"]'));
  await flush(10);
  assert.equal(review().hidden, true);
  assert.deepEqual(fake.invocationArgs('paste_text'), [{ text: expected, options: { plain: false } }]);
});

test('01: each link is still its own item; the picks are let go; one item pastes straight', async () => {
  assert.deepEqual(
    fake.getState().history.map((item) => item.id),
    initial.history.map((item) => item.id),
    'no item added, none joined'
  );
  for (const command of WRITES) assert.equal(fake.invokeCount(command), 0, command);
  assert.equal(doc.querySelectorAll('.row.is-picked').length, 0);
  selectRowByKeyboard(dom, 'l3');
  press({ key: 'Enter' });
  await flush(8);
  assert.deepEqual(fake.invocationArgs('paste_item'), [{ id: 'l3', plain: false }]);
});

test('01: ⌘-click picks without pasting; a picture is left out, and the review says so', async () => {
  const row = (id) => doc.querySelector(`.row[data-id="${id}"]`);
  click(dom, row('note'), { metaKey: true });
  click(dom, row('pic'), { metaKey: true });
  click(dom, row('l2'), { metaKey: true });
  await flush(4);
  assert.equal(fake.invokeCount('paste_item'), 1, 'still the one paste');
  assert.deepEqual([badge('note'), badge('pic'), badge('l2')], ['1', '2', '3']);
  click(dom, row('pic'), { metaKey: true });
  assert.deepEqual([badge('note'), badge('pic'), badge('l2')], ['1', null, '2'], 'unpicked, and renumbered');
  click(dom, row('pic'), { metaKey: true });
  press({ key: 'Enter', shiftKey: true });
  await flush(10);
  assert.equal(review().hidden, false);
  assert.deepEqual(reviewTexts(), ['ملاحظة', LINKS[1].text]);
  assert.equal(doc.getElementById('compose-review-note').hidden, false);
  assert.match(doc.getElementById('compose-review-note').textContent, /صورة/u);
  press({ key: 'Escape' });
  await flush(4);
  assert.equal(review().hidden, true, 'Esc closes the review, nothing pasted');
  assert.equal(fake.invokeCount('paste_text'), 1);
  assert.equal(doc.activeElement, doc.getElementById('search'), 'the keyboard is back in search');
  assert.equal(doc.querySelectorAll('.row.is-picked').length, 3, 'cancelled, the picks stay');
  press({ key: 'Escape' });
  assert.equal(doc.querySelectorAll('.row.is-picked').length, 0, 'Esc lets them go');
  assert.equal(fake.invokeCount('hide_panel'), 0, 'and does not hide the panel on the way');
});

test('01: ⌘K offers «الصق معًا» with several picked, and not with one', async () => {
  const { applicableActions, actionContext } = await import('../../src/js/actions/registry.js');
  const ids = () => applicableActions(actionContext({ items: [initial.history[0]] })).map((action) => action.id);
  assert.equal(ids().includes('compose:together'), false);
  click(dom, doc.querySelector('.row[data-id="l1"]'), { metaKey: true });
  click(dom, doc.querySelector('.row[data-id="l2"]'), { metaKey: true });
  assert.equal(ids().includes('compose:together'), true);
  press({ key: 'Escape' });
  assert.deepEqual(uncaught, []);
});

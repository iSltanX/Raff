// Feature 06 (4.1): «ابدأ التجميع», copy in other apps while the count shows,
// then «أنهِ التجميع»: the pieces, «أ، ب، أ» three of them in the order
// copied though history keeps two rows, come into the review — pasted
// together, or sent to a queue. Cancelling ends the collection alone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { click, flush, minutesAgo, mountPanel, sampleItem } from '../helpers/panel-harness.mjs';
import { WRITES } from './helpers.mjs';

const initial = {
  pinned: [],
  history: [
    sampleItem('a', { text: 'أ', createdAt: minutesAgo(1) }),
    sampleItem('b', { text: 'ب', createdAt: minutesAgo(2) }),
  ],
  settings: { learningEnabled: false },
  axTrusted: true,
};
const { dom, fake, uncaught } = await mountPanel(initial);
const doc = dom.window.document;
const { getAction, actionContext } = await import('../../src/js/actions/registry.js');
const compose = await import('../../src/js/panel/compose.js');

const PIECES = [
  { text: 'أ', type: 'text', sourceApp: 'Safari' },
  { text: 'ب', type: 'text', sourceApp: 'Notes' },
  { text: 'أ', type: 'text', sourceApp: 'Safari' },
];
let collecting = null;
fake.respond('collect_start', () => {
  collecting ??= [];
  return { active: true, count: collecting.length, full: false };
});
fake.respond('collect_state', () => ({ active: collecting !== null, count: collecting?.length ?? 0, full: false }));
fake.respond('collect_cancel', () => {
  const had = collecting !== null;
  collecting = null;
  return had;
});
fake.respond('collect_finish', () => {
  const pieces = collecting ?? [];
  collecting = null;
  return pieces;
});
fake.respond('add_to_queue', () => ({ n: 1, kind: 'queue', items: [] }));

const ctx = () => actionContext({ items: [] });
const collectRow = () => doc.querySelector('.compose-collect');
const reviewTexts = () => [...doc.querySelectorAll('.compose-review-entry-text')].map((el) => el.textContent);
const out = () => doc.getElementById('compose-review-out').textContent;
/** As Rust tells the panel after each copy it collected. */
const copied = (piece) => {
  collecting.push(piece);
  fake.emit('raff://collect', { active: true, count: collecting.length, full: false });
};

test('«ابدأ التجميع» is offered while none is under way', async () => {
  assert.equal(getAction('compose:collect-start').applies(ctx()), true);
  assert.equal(getAction('compose:collect-finish').applies(ctx()), false);
  await getAction('compose:collect-start').run(ctx());
  await flush(6);
  assert.equal(fake.invokeCount('collect_start'), 1);
  assert.equal(collectRow().hidden, false, 'the bar shows the collection under way');
  assert.equal(getAction('compose:collect-start').applies(ctx()), false);
  assert.equal(getAction('compose:collect-finish').applies(ctx()), true);
});

test('the count follows each copy, in 123 digits', async () => {
  for (const piece of PIECES) copied(piece);
  await flush(4);
  assert.match(collectRow().textContent, /3/u);
  assert.deepEqual(compose.collectingState(), { active: true, count: 3, full: false });
});

test('«أنهِ التجميع»: «أ، ب، أ» stays three pieces, in order, in the review', async () => {
  await getAction('compose:collect-finish').run(ctx());
  await flush(8);
  assert.equal(doc.getElementById('compose-review').hidden, false);
  assert.deepEqual(reviewTexts(), ['أ', 'ب', 'أ']);
  assert.equal(out(), 'أ\nب\nأ');
  assert.equal(collectRow().hidden, true, 'the collection has ended');
  assert.match(doc.querySelector('.compose-review-entry-source').textContent, /Safari/u);
});

test('«أرسل إلى الطابور»: each piece one value, nothing written to history', async () => {
  const sent = await compose.sendToQueue(1);
  await flush(6);
  assert.equal(sent, true);
  assert.deepEqual(fake.invocationArgs('add_to_queue').at(-1).values, ['أ', 'ب', 'أ']);
  assert.equal(doc.getElementById('compose-review').hidden, true);
  assert.equal(compose.composition.size, 0, 'the composition was sent, and is empty');
  for (const command of WRITES) assert.equal(fake.invokeCount(command), 0, command);
});

test('a queue without room says so and keeps the review', async () => {
  await getAction('compose:collect-start').run(ctx());
  copied(PIECES[0]);
  await getAction('compose:collect-finish').run(ctx());
  await flush(6);
  fake.failCommand('add_to_queue', 'raff/queue-room');
  assert.equal(await compose.sendToQueue(1), false);
  await flush(4);
  assert.match(doc.getElementById('toast').textContent, /لا يتسع/u);
  assert.equal(doc.getElementById('compose-review').hidden, false);
  compose.closeReview();
  compose.resetCompositionForTests();
});

test('cancelling ends the collection alone: history and the composition stay', async () => {
  await getAction('compose:collect-start').run(ctx());
  copied(PIECES[1]);
  await flush(4);
  click(dom, doc.querySelector('[data-compose-action="collect-cancel"]'));
  await flush(6);
  assert.equal(fake.invokeCount('collect_cancel'), 1);
  assert.equal(collecting, null);
  assert.equal(collectRow().hidden, true);
  assert.equal(compose.composition.size, 0);
  assert.equal(fake.invokeCount('delete_item'), 0);
  assert.equal(fake.invokeCount('clear_history'), 0);
});

test('finishing with nothing collected says so, and opens nothing', async () => {
  await getAction('compose:collect-start').run(ctx());
  await flush(4);
  assert.equal(await compose.finishCollecting(), false);
  await flush(4);
  assert.match(doc.getElementById('toast').textContent, /لم يُجمع شيء/u);
});

test('4.1: pieces from an app kept in memory alone ask for a temporary queue', async () => {
  collecting = null;
  await getAction('compose:collect-start').run(ctx());
  copied({ text: 'من الرسائل', type: 'text', sourceApp: 'Messages', memory: true });
  await getAction('compose:collect-finish').run(ctx());
  await flush(6);
  fake.failCommand('add_to_queue', 'raff/memory-only-rack');
  assert.equal(await compose.sendToQueue(1), false);
  await flush(4);
  const args = fake.invocationArgs('add_to_queue').at(-1);
  assert.equal(args.memory, true, 'Rust is told');
  assert.match(doc.getElementById('toast').textContent, /الذاكرة وحدها/u);
  assert.match(doc.getElementById('toast').textContent, /طابورًا مؤقتًا/u);
  assert.equal(doc.getElementById('compose-review').hidden, false, 'the review stays');
});

test('4.1: the screen locked — the collected pieces leave the panel too', async () => {
  compose.composition.add({ sourceId: 'a', kind: 'item', text: 'أ', type: 'text' });
  assert.ok(compose.composition.entries.some((entry) => entry.kind === 'collected'));
  fake.emit('raff://collect-ended', null);
  await flush(6);
  assert.deepEqual(compose.composition.entries.map((entry) => entry.kind), ['item'], 'the rest of the composition stays');
  assert.deepEqual(compose.collectingState(), { active: false, count: 0, full: false });
  compose.closeReview();
  compose.resetCompositionForTests();
});

test('no uncaught errors', () => {
  assert.deepEqual(uncaught, []);
});

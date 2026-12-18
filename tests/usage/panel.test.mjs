// «الأكثر استخدامًا» (4.2، الميزة 15): قسم اختياري بترتيب Rust، لا يمسّ ترتيب
// السجل ولا ⌘1–9، ويتيح التثبيت والتجاهل، ويسكت مع التعلّم المتوقف.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  activeFilter,
  clickFilter,
  emptyState,
  flush,
  mountPanel,
  sampleItem,
  selectRowByKeyboard,
} from '../helpers/panel-harness.mjs';

const now = Date.now();
const paragraph = sampleItem('paragraph', { createdAt: now - 1000, copyCount: 10 });
const other = sampleItem('other', { createdAt: now - 2000 });
const signature = sampleItem('signature', { createdAt: now - 3000, pasteCount: 30 });
const view = { enabled: true, learning: true, ids: ['signature', 'paragraph'] };

const { dom, fake, uncaught } = await mountPanel({
  ...emptyState(),
  history: [paragraph, other, signature],
});
const doc = dom.window.document;
const settle = () => flush(8);
fake.respond('get_usage', () => structuredClone(view));
fake.respond('dismiss_suggestion', ({ id }) => {
  view.ids = view.ids.filter((held) => held !== id);
  fake.emit('raff://usage-changed');
  return null;
});
fake.emit('raff://usage-changed');
await settle();

test('the section adds no subscription to the shelf’s own events', () => {
  assert.equal(fake.listenCallCount('raff://changed'), 1);
  assert.equal(fake.listenCallCount('panel://shown'), 1);
});

const rows = () => [...doc.querySelectorAll('.row')].map((row) => row.dataset.id);
const slots = () => [...doc.querySelectorAll('.row')].map((row) => [row.dataset.id, row.querySelector('.row-index').textContent]);
const press = (init) =>
  dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));

test('the tab is there when the section is on, ranked as Rust ranked it', async () => {
  const history = slots();
  assert.deepEqual(rows(), ['paragraph', 'other', 'signature']);
  clickFilter(dom, 'used');
  await settle();
  assert.equal(activeFilter(dom), 'used');
  assert.deepEqual(rows(), ['signature', 'paragraph'], 'the signature before the paragraph');
  assert.equal(doc.querySelector('.day-head'), null, 'ranked, not dated');
  clickFilter(dom, 'all');
  await settle();
  assert.deepEqual(slots(), history, '⌘1–9 are where they were');
  press({ key: '1', code: 'Digit1', metaKey: true });
  await settle();
  assert.equal(fake.invocationArgs('paste_item').at(-1).id, 'paragraph');
});

test('a suggestion is pinned or ignored from the section', async () => {
  clickFilter(dom, 'used');
  await settle();
  selectRowByKeyboard(dom, 'paragraph');
  press({ key: 'p', code: 'KeyP', altKey: true });
  await settle();
  assert.deepEqual(fake.invocationArgs('toggle_pin').at(-1), { id: 'paragraph', isPinned: true });
  const row = doc.querySelector('.row[data-id="paragraph"]');
  row.querySelector('.dismiss-btn').click();
  await settle();
  assert.deepEqual(fake.invocationArgs('dismiss_suggestion'), [{ id: 'paragraph' }]);
  assert.deepEqual(rows(), ['signature']);
  assert.equal(fake.invokeCount('delete_item'), 0, 'ignoring deletes nothing');
  assert.equal(fake.invokeCount('paste_item'), 1, 'ignoring pastes nothing');
});

test('the keyboard can ignore it too', async () => {
  selectRowByKeyboard(dom, 'signature');
  press({ key: 'k', code: 'KeyK', metaKey: true });
  await settle();
  const item = doc.querySelector('#transform-menu [data-action="usage:dismiss"]');
  assert.ok(item);
  item.click();
  await settle();
  assert.deepEqual(rows(), []);
});

test('with learning off the section says so and suggests nothing', async () => {
  view.learning = false;
  view.ids = [];
  // The panel on screen, then the change the switch in Settings announces.
  dom.window.dispatchEvent(new dom.window.Event('focus'));
  await settle();
  fake.emit('raff://changed');
  await settle();
  assert.match(doc.getElementById('list').textContent, /التعلّم متوقف/u);
});

test('switched off, the tab goes and the panel returns to everything', async () => {
  view.enabled = false;
  fake.emit('raff://usage-changed');
  await settle();
  assert.equal(doc.querySelector('.segment[data-filter="used"]'), null);
  assert.equal(activeFilter(dom), 'all');
  assert.equal(rows().length, 3);
  assert.deepEqual(uncaught, []);
});

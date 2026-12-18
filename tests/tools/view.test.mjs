// The tool card in the real panel: it opens from the actions menu, keeps the
// keyboard to itself, pastes what it shows, and says why a picture fails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mountPanel, sampleItem, emptyState, minutesAgo, flush } from '../helpers/panel-harness.mjs';

const state = emptyState();
state.history = [
  sampleItem('v', { text: 'طلب 80421 بمبلغ 165', createdAt: minutesAgo(1) }),
  sampleItem('p', { type: 'image', text: 'صورة 10×10', createdAt: minutesAgo(2) }),
];
const { dom, fake } = await mountPanel(state);
const w = dom.window;
const d = w.document;

const settle = async () => {
  for (let i = 0; i < 6; i += 1) {
    await flush();
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};
const key = (target, name, extra = {}) =>
  target.dispatchEvent(new w.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...extra }));
const card = () => d.querySelector('.tool-card');
const called = (cmd) => fake.invocationArgs(cmd);

async function choose(id, action) {
  const row = d.querySelector(`#list .row[data-id="${id}"]`);
  row.dispatchEvent(new w.MouseEvent('mouseover', { bubbles: true }));
  const { actionContext, getAction } = await import('../../src/js/actions/registry.js');
  const item = [...state.history].find((entry) => entry.id === id);
  await getAction(action).run(actionContext({ items: [item] }));
  await settle();
}

await settle();
const results = {};

await choose('v', 'tools:extract');
results.rows = [...card().querySelectorAll('.tool-item mark')].map((m) => m.textContent);
results.focusInside = card().contains(d.activeElement);
const before = called('paste_item').length;
key(d.activeElement, 'Enter');
await settle();
results.enterStays = called('paste_item').length === before && Boolean(card());
key(d.activeElement, 'Enter', { metaKey: true });
await settle();
results.pasted = called('paste_text').map((args) => args.text);
results.closedAfterPaste = card() === null;

await choose('v', 'tools:extract');
key(d.activeElement, 'Escape');
results.escaped = card() === null;

fake.failCommand('ocr_item', 'raff/ocr-empty');
await choose('p', 'tools:ocr');
results.ocrNote = card()?.querySelector('.tool-note.is-warning')?.textContent ?? '';
results.ocrPasted = called('paste_text').length;
results.ocrAsked = called('ocr_item').map((args) => args.id);

test('the extracted values show in order and the card has the keyboard', () => {
  assert.deepEqual(results.rows, ['80421', '165']);
  assert.ok(results.focusInside);
});
test('Enter in the card does not paste the item behind it', () => assert.ok(results.enterStays));
test('⌘↵ pastes the chosen values as a list and closes', () => {
  assert.deepEqual(results.pasted, ['80421\n165']);
  assert.ok(results.closedAfterPaste);
});
test('Esc closes the card', () => assert.ok(results.escaped));
test('a picture that cannot be read says why and pastes nothing', () => {
  assert.deepEqual(results.ocrAsked, ['p']);
  assert.ok(results.ocrNote.length > 0);
  assert.equal(results.ocrPasted, 1);
});

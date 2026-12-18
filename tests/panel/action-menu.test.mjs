// The actions menu (2.1; feature 24): ⌘K, or «الإجراءات…» in the preview,
// opens on what applies to the item — a text, a link and a picture each get
// their own — the keyboard runs it, and closing gives the keyboard back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { click, flush, mountPanel, sampleItem, selectRowByKeyboard } from '../helpers/panel-harness.mjs';

const { dom, fake, uncaught } = await mountPanel({
  pinned: [],
  history: [
    sampleItem('t', { text: 'مُحَمَّدٌ' }),
    sampleItem('l', { type: 'link', text: 'https://example.com/a' }),
    sampleItem('i', { type: 'image', text: 'صورة 10×10', hasImage: true }),
  ],
  settings: null,
  axTrusted: true,
});
const win = dom.window;
const doc = win.document;
const key = (init, target = win) =>
  target.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
const pop = () => doc.getElementById('transform-pop');
const menu = () => doc.getElementById('transform-menu');
const shown = () => [...menu().querySelectorAll('[role="menuitem"]')].map((el) => el.dataset.action);
const active = () => doc.getElementById(menu().getAttribute('aria-activedescendant'))?.dataset.action;
const search = () => doc.getElementById('search');

async function openFor(id) {
  fake.emit('panel://shown');
  await flush(10);
  selectRowByKeyboard(dom, id);
  key({ key: 'k', code: 'KeyK', metaKey: true });
  await flush(10);
}

test('⌘K offers what applies to a text, and nothing that does not', async () => {
  await openFor('t');
  assert.equal(pop().hidden, false);
  assert.equal(doc.getElementById('transform-title').textContent, 'إجراءات');
  const actions = shown();
  assert.deepEqual(actions.slice(0, 5), ['paste', 'paste-plain', 'copy', 'pin', 'delete']);
  assert.ok(actions.includes('transform:tashkeel'), 'the diacritics can go');
  assert.ok(!actions.includes('transform:tatweel'), 'no kashida to drop: not offered');
  assert.ok(!actions.includes('name'), 'a name is for pinned items');
  assert.equal(doc.activeElement, menu(), 'the menu has the keyboard');
  assert.ok(menu().querySelectorAll('[aria-disabled="true"]').length === 0, 'nothing dimmed: only what applies');
  key({ key: 'Escape' });
  await flush(10);
  assert.equal(pop().hidden, true);
  assert.equal(doc.activeElement, search(), 'the keyboard goes back where it was');
});

test('a link is never offered «بتصحيح التخطيط», and a picture no plain text or transform', async () => {
  await openFor('l');
  assert.ok(shown().includes('paste-plain'));
  assert.ok(!shown().includes('transform:layout'));
  key({ key: 'Escape' });
  await flush(10);
  await openFor('i');
  // The areas add their own actions (`tools:ocr`…), so presence is checked.
  for (const id of ['paste', 'copy', 'pin', 'delete', 'tools:ocr']) assert.ok(shown().includes(id), id);
  assert.ok(!shown().includes('paste-plain'));
  assert.ok(!shown().some((id) => id.startsWith('transform:')));
  key({ key: 'Escape' });
  await flush(10);
});

test('the keyboard runs it: arrows, Home and End, Enter and a digit, once per press', async () => {
  await openFor('t');
  assert.equal(active(), 'paste', 'the first is active');
  key({ key: 'ArrowDown' });
  key({ key: 'ArrowDown' });
  assert.equal(active(), 'copy');
  key({ key: 'End' });
  assert.equal(active(), shown().at(-1));
  key({ key: 'Home' });
  assert.equal(active(), 'paste');
  key({ key: 'ArrowUp' });
  assert.equal(active(), shown().at(-1), 'round the top');
  // ↓↓ to «نسخ», then ↵: copied, the menu closed, the keyboard back.
  key({ key: 'Home' });
  key({ key: 'ArrowDown' });
  key({ key: 'ArrowDown' });
  key({ key: 'Enter', repeat: true });
  await flush(10);
  assert.equal(fake.invokeCount('copy_item'), 0, 'a held key is not a press');
  key({ key: 'Enter' });
  await flush(10);
  assert.equal(fake.invokeCount('copy_item'), 1);
  assert.deepEqual(fake.invocationArgs('copy_item').at(-1), { id: 't' });
  assert.equal(pop().hidden, true);
  assert.equal(doc.activeElement, search());
  // A digit by the key's place: ٢ on the Arabic layout is still Digit2.
  await openFor('t');
  key({ key: '٢', code: 'Digit2' });
  await flush(10);
  assert.deepEqual(fake.invocationArgs('paste_item').at(-1), { id: 't', plain: true });
  // Tab closes it as Esc does, and runs nothing.
  await openFor('t');
  const pastes = fake.invokeCount('paste_item');
  key({ key: 'Tab' });
  await flush(10);
  assert.equal(pop().hidden, true);
  assert.equal(fake.invokeCount('paste_item'), pastes);
  assert.equal(doc.activeElement, search());
});

test('the preview opens it too, and its button says so', async () => {
  fake.emit('panel://shown');
  await flush(10);
  selectRowByKeyboard(dom, 't');
  key({ key: 'y', code: 'KeyY', metaKey: true });
  await flush(10);
  const button = doc.querySelector('#preview [data-action="actions"]');
  assert.equal(doc.getElementById('preview').hidden, false);
  assert.equal(button.getAttribute('aria-keyshortcuts'), 'Meta+K');
  assert.equal(button.textContent.includes('الإجراءات…'), true);
  click(dom, button);
  await flush(10);
  assert.equal(pop().hidden, false);
  assert.equal(button.getAttribute('aria-expanded'), 'true');
  click(dom, button);
  await flush(10);
  assert.equal(pop().hidden, true, 'its button closes it again');
  assert.equal(button.getAttribute('aria-expanded'), 'false');
  // ⌃⏎ is still the transform group, dimmed in place, as phase 10 drew it.
  key({ key: 'Escape' });
  await flush(10);
  selectRowByKeyboard(dom, 't');
  key({ key: 'Enter', ctrlKey: true });
  await flush(10);
  assert.equal(doc.getElementById('transform-title').textContent, 'لصق محوَّلًا');
  assert.equal(menu().querySelectorAll('[role="menuitem"]').length, 7);
  assert.ok(menu().querySelector('[aria-disabled="true"]'), 'what would not change it is dimmed in its place');
  key({ key: 'Escape' });
  await flush(10);
});

test('nothing escaped', () => {
  assert.deepEqual(uncaught, []);
});

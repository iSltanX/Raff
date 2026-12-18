// The panel in both languages: `language-changed` flips its direction live,
// the copied text keeps its own direction, and text copied with «١٢٣» keeps
// those digits in the list, the preview and a plain paste (i18n-contract
// §2-§3). Only the panel's own numbers are written 123.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flush, mountPanel, sampleItem, selectRowByKeyboard, minutesAgo } from '../helpers/panel-harness.mjs';

const COPIED = 'الفاتورة رقم ١٢٣ بتاريخ ٢٠٢٦/١٠/٢٠';

const { dom, fake } = await mountPanel({
  pinned: [],
  history: [
    sampleItem('h', { text: COPIED, createdAt: minutesAgo(3), copyCount: 3, pasteCount: 1 }),
    sampleItem('e', { text: 'Invoice 123', createdAt: minutesAgo(5) }),
  ],
  settings: null,
  axTrusted: true,
});
const win = dom.window;
const doc = win.document;
const row = (id) => doc.querySelector(`.row[data-id="${id}"]`);
const titleOf = (id) => row(id).querySelector('.preview-title');
const attrs = () => [doc.documentElement.getAttribute('lang'), doc.documentElement.getAttribute('dir')];

test('the copied text keeps its digits in the list, the preview and a plain paste', async () => {
  fake.emit('panel://shown');
  await flush(10);
  assert.equal(titleOf('h').textContent, COPIED, 'the list shows what was copied');
  assert.equal(titleOf('h').getAttribute('dir'), 'auto');
  // The panel's own number, beside it, is 123.
  assert.equal(row('h').querySelector('.row-time').textContent, 'قبل 3 د');

  selectRowByKeyboard(dom, 'h');
  await flush(10);
  win.dispatchEvent(new win.KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true }));
  await flush(10);
  const preview = doc.getElementById('preview');
  assert.equal(preview.hidden, false, 'Space opens the preview');
  assert.equal(preview.querySelector('.preview-body').textContent, COPIED, 'the preview shows it as copied');
  assert.match(preview.querySelector('.preview-notes').textContent, /نُسخ 3 مرات · لُصق مرة/u, 'its own counts in 123');
  win.dispatchEvent(new win.KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true }));
  await flush(10);

  const press = async (init) => {
    selectRowByKeyboard(dom, 'h');
    win.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init }));
    await flush(10);
    return fake.invocationArgs('paste_item').at(-1);
  };
  // Rust pastes the stored text: neither paste asks for a transform.
  assert.deepEqual(await press({}), { id: 'h', plain: false }, '⏎ pastes it as it is');
  assert.deepEqual(await press({ altKey: true }), { id: 'h', plain: true }, '⌥⏎ pastes it as plain text');
  assert.equal(fake.getState().history.find((item) => item.id === 'h').text, COPIED, 'and the item is unchanged');
});

test('language-changed flips the panel live; the copied text keeps dir="auto"', async () => {
  assert.deepEqual(attrs(), ['ar', 'rtl']);
  fake.emit('language-changed', { language: 'en' });
  await flush();
  assert.deepEqual(attrs(), ['en', 'ltr']);
  assert.equal(row('h').querySelector('.row-time').textContent, '3 min ago', 'its own words follow the language');
  assert.equal(doc.querySelector('[data-transform="layout"] .transform-label').textContent, 'Fixing the keyboard layout');
  assert.equal(titleOf('h').getAttribute('dir'), 'auto');
  assert.equal(titleOf('e').getAttribute('dir'), 'auto');
  assert.equal(titleOf('h').textContent, COPIED);

  fake.emit('language-changed', { language: 'ar' });
  await flush();
  assert.deepEqual(attrs(), ['ar', 'rtl']);
  assert.equal(row('h').querySelector('.row-time').textContent, 'قبل 3 د');
  assert.equal(titleOf('h').getAttribute('dir'), 'auto');
});

test('the saved language in the state corrects a window that started in another', async () => {
  const state = fake.getState();
  fake.setState({ ...state, settings: { ...(state.settings ?? {}), language: 'en' } });
  fake.emit('raff://changed');
  await flush(10);
  assert.deepEqual(attrs(), ['en', 'ltr']);
  fake.setState({ ...state, settings: { ...(state.settings ?? {}), language: 'ar' } });
  fake.emit('raff://changed');
  await flush(10);
  assert.deepEqual(attrs(), ['ar', 'rtl']);
});

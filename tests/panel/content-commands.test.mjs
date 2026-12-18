// The content commands as the panel calls them (2.1): an item's whole text,
// and a worked-out text pasted or copied — what crosses the bridge, and that
// none of them adds a row. Rust's side (the full text past the 1000-character
// cut, the declared cap, `OwnWrites`) is held by `cargo test` in commands.rs
// and paste.rs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { createFakeTauri, emptyState, sampleItem } from '../helpers/panel-harness.mjs';

const long = `${'ا'.repeat(1500)}نهاية`;
const fake = createFakeTauri({
  ...emptyState(),
  history: [sampleItem('t', { text: `${long.slice(0, 1000)}…`, fullText: long }), sampleItem('i', { type: 'image', text: 'صورة' })],
});
const dom = new JSDOM('<!doctype html>', { url: 'http://localhost/index.html' });
dom.window.__TAURI__ = fake.tauri;
globalThis.window = dom.window;
globalThis.document = dom.window.document;
const { api } = await import('../../src/js/store.js');

test('getItemText asks for the whole text by id, past the preview’s cut', async () => {
  const text = await api.getItemText('t');
  assert.equal(text, long);
  assert.ok([...text].length > 1000);
  assert.deepEqual(fake.invocationArgs('get_item_text').at(-1), { id: 't' });
  await assert.rejects(api.getItemText('i'), /raff\/no-text/u);
  await assert.rejects(api.getItemText('gone'), /raff\/not-found/u);
});

test('pasteText and copyText send the text, and the options as `{ plain }`', async () => {
  const before = fake.getState().history.length;
  assert.equal(await api.pasteText('نص محسوب'), true);
  assert.deepEqual(fake.invocationArgs('paste_text').at(-1), { text: 'نص محسوب', options: { plain: false } });
  await api.pasteText('x', { plain: true });
  assert.deepEqual(fake.invocationArgs('paste_text').at(-1), { text: 'x', options: { plain: true } });
  await api.copyText('y');
  assert.deepEqual(fake.invocationArgs('copy_text').at(-1), { text: 'y' });
  assert.equal(fake.getState().history.length, before, 'no row is added');
});

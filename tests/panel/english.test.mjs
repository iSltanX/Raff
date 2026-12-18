// The panel in English (2.1): `language-changed` turns it live — direction,
// every word it says, the keys that mean «next» — and leaves what the user
// copied as it was. Back to Arabic, it is the panel it was.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { click, flush, mountPanel, sampleItem, selectRowByKeyboard } from '../helpers/panel-harness.mjs';

const ARABIC = /[\u0620-\u064a]/u;
const { dom, fake, uncaught } = await mountPanel({
  pinned: [],
  history: [
    sampleItem('a', { text: 'مرحبا بالعالم', sourceApp: 'Notes' }),
    sampleItem('b', { text: 'hello world' }),
  ],
  settings: { captureEnabled: false },
  axTrusted: true,
});
const win = dom.window;
const doc = win.document;
const key = (init, target = win) =>
  target.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
const chrome = () =>
  [doc.getElementById('panel-header'), doc.getElementById('filters'), doc.querySelector('.panel-footer'), doc.getElementById('capture-strip')]
    .map((el) => el.textContent + [...el.querySelectorAll('[aria-label],[title],[placeholder]')].map((x) => [x.getAttribute('aria-label'), x.title, x.getAttribute('placeholder')].join(' ')).join(' '))
    .join(' ');

async function speak(language) {
  fake.emit('language-changed', { language });
  await flush(10);
}

test('the panel turns to English, live, and every word of its own is English', async () => {
  await speak('en');
  const root = doc.documentElement;
  assert.equal(root.getAttribute('lang'), 'en');
  assert.equal(root.getAttribute('dir'), 'ltr');
  assert.deepEqual(
    [...doc.querySelectorAll('#filters .segment')].map((el) => el.textContent),
    ['All', 'Text', 'Links', 'Images', 'Pinned']
  );
  assert.equal(doc.getElementById('search').placeholder, 'Search by text, app, or day…');
  assert.equal(doc.getElementById('capture-strip-text').textContent, 'Capture is off — nothing you copy is saved');
  assert.equal(doc.getElementById('capture-strip-action').textContent, 'Turn On');
  assert.equal(doc.querySelector('.day-head').textContent, 'Today');
  assert.match(doc.getElementById('footer-hint').textContent, /Quick Paste.*Search.*Settings/u);
  assert.doesNotMatch(chrome(), ARABIC, 'no Arabic in the panel’s own words');
  assert.equal(doc.title, 'Raff');
  // What the user copied keeps its words and its own direction.
  const row = doc.querySelector('.row[data-id="a"] .preview-title');
  assert.equal(row.textContent, 'مرحبا بالعالم');
  assert.equal(row.dir, 'auto');
});

test('in English, → is next across the filters; ← goes back', async () => {
  const filters = [...doc.querySelectorAll('#filters .segment')];
  filters[0].focus();
  key({ key: 'ArrowRight' }, filters[0]);
  await flush();
  assert.equal(doc.activeElement.dataset.filter, 'text');
  key({ key: 'ArrowLeft' }, doc.activeElement);
  await flush();
  assert.equal(doc.activeElement.dataset.filter, 'all');
});

test('a search with nothing found, and the actions menu, in English', async () => {
  const search = doc.getElementById('search');
  search.focus();
  search.value = 'zzz';
  search.dispatchEvent(new win.Event('input', { bubbles: true }));
  await flush(10);
  assert.match(doc.getElementById('list').textContent, /No results for “\u2068zzz\u2069”/u);
  click(dom, doc.getElementById('search-clear'));
  await flush(10);
  selectRowByKeyboard(dom, 'a');
  key({ key: 'k', code: 'KeyK', metaKey: true });
  await flush(10);
  assert.equal(doc.getElementById('transform-title').textContent, 'Actions');
  const labels = [...doc.querySelectorAll('#transform-menu .transform-label')].map((el) => el.textContent);
  assert.deepEqual(labels.slice(0, 5), ['Paste', 'Paste as Plain Text', 'Copy', 'Pin', 'Delete']);
  assert.match(doc.getElementById('transform-foot').textContent, /or .* to run · Esc to go back/u);
  key({ key: 'Escape' });
  await flush(10);
  // ⌃⏎: the transforms, their examples read left to right.
  selectRowByKeyboard(dom, 'a');
  key({ key: 'Enter', ctrlKey: true });
  await flush(10);
  assert.equal(doc.getElementById('transform-title').textContent, 'Paste Transformed');
  assert.match(doc.querySelector('#transform-menu .transform-example').textContent, /→/u);
  key({ key: 'Escape' });
  await flush(10);
});

test('back to Arabic: the same panel as before', async () => {
  await speak('ar');
  assert.equal(doc.documentElement.getAttribute('dir'), 'rtl');
  assert.deepEqual(
    [...doc.querySelectorAll('#filters .segment')].map((el) => el.textContent),
    ['الكل', 'نص', 'روابط', 'صور', 'مثبّت']
  );
  assert.equal(doc.getElementById('capture-strip-text').textContent, 'الالتقاط معطّل — لا يُحفظ ما تنسخه');
  assert.equal(doc.title, 'رفّ');
  const filters = [...doc.querySelectorAll('#filters .segment')];
  filters[0].focus();
  key({ key: 'ArrowLeft' }, filters[0]);
  await flush();
  assert.equal(doc.activeElement.dataset.filter, 'text', 'in Arabic ← is next');
});

test('nothing escaped', () => {
  assert.deepEqual(uncaught, []);
});

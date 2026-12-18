// اللوحة: «حوّل بـ…» و«نظّف نصًا من كتاب» و«قارن بالأصل» (الميزات 07 و08 و11).
// كلها تقرأ نص العنصر كاملًا وتلصق بـ paste_text ما عُرض آخرًا، والإلغاء لا
// يلصق ولا ينسخ ولا يغيّر شيئًا، فيبقى العنصر والحافظة كما كانا.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html lang="ar" dir="rtl"><head></head><body><main id="panel"><input id="search"></main></body></html>', {
  url: 'http://localhost/index.html',
});
dom.window.Element.prototype.scrollIntoView = () => {};
globalThis.window = dom.window;
globalThis.document = dom.window.document;

const { S } = await import('../../src/js/panel/state.js');
const area = await import('../../src/js/transforms/index.js');
const { cleanBook } = await import('../../src/js/transforms/text.js');
const { closeOverlays, openOverlays } = await import('../../src/js/panel/overlay.js');
const fixture = JSON.parse(readFileSync(new URL('../fixtures/book-cleanup-vectors.json', import.meta.url), 'utf8'));

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A fake bridge: the items' whole texts, and every call made. */
function fakeDeps(texts) {
  const calls = [];
  const toasts = [];
  const api = {
    getItemText: async (id) => {
      calls.push(['get_item_text', id]);
      if (!(id in texts)) throw 'raff/not-found';
      return texts[id];
    },
    pasteText: async (text) => {
      calls.push(['paste_text', text]);
      return true;
    },
    copyText: async (text) => {
      calls.push(['copy_text', text]);
    },
  };
  return {
    calls,
    toasts,
    pasted: () => calls.filter(([cmd]) => cmd === 'paste_text').map(([, text]) => text),
    deps: {
      api,
      doc: () => document,
      parent: () => document.getElementById('panel'),
      fallbackFocus: () => document.getElementById('search'),
      toast: async (message, kind = 'success') => toasts.push({ message, kind }),
    },
  };
}

const key = (init) => dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
const publish = { id: 'p', name: 'للنشر', shortcut: 1, steps: [{ step: 'tashkeel' }, { step: 'tatweel' }, { step: 'collapse-spaces' }] };

test('«للنشر»: «كِتَــابٌ  جَدِيدٌ» is pasted as «كتاب جديد», and the item keeps its tashkeel', async () => {
  const texts = { a: 'كِتَــابٌ  جَدِيدٌ' };
  const f = fakeDeps(texts);
  await area.runSaved({ id: 'a', type: 'text' }, publish, f.deps);
  assert.deepEqual(f.pasted(), ['كتاب جديد']);
  assert.deepEqual(
    f.calls.map(([cmd]) => cmd),
    ['get_item_text', 'paste_text'],
    'nothing else: no copy, no change to the item'
  );
  assert.equal(texts.a, 'كِتَــابٌ  جَدِيدٌ', 'the item in history is as copied');
  assert.equal(S.pasting, false);
});

test('a transform reads the whole text, past the 1000 characters a row carries', async () => {
  const whole = `${'كِتَابٌ  '.repeat(300)}النهايةُ`;
  assert.ok(whole.length > 1000);
  const f = fakeDeps({ long: whole });
  await area.runSaved({ id: 'long', type: 'text', text: whole.slice(0, 1000) }, publish, f.deps);
  assert.equal(f.pasted()[0], `${'كتاب '.repeat(300)}النهاية`);
});

test('the book cleanup: refusing «2026» keeps it, the rest of the cleanup applies, and the paste is what was shown', async () => {
  const f = fakeDeps({ doc: fixture.document });
  const review = await area.openBook({ id: 'doc', type: 'text' }, f.deps);
  const yearBox = [...review.el.querySelectorAll('input[data-option]')].find((box) => box.dataset.option === 'page:10');
  assert.ok(yearBox?.checked, '2026 is offered as a page number');
  assert.ok(review.el.querySelector('.tf-choice.is-year'), 'and marked as maybe a year');
  assert.ok(!review.result().includes('2026'));
  // The reader refuses it, as a click would.
  yearBox.checked = false;
  yearBox.dispatchEvent(new dom.window.Event('change'));
  const refused = fixture.cases.find((c) => c.name.startsWith('رفض حذف'));
  assert.equal(review.result(), refused.expected);
  assert.ok(review.el.querySelector('.tf-del'), 'the removals are marked');
  const shown = review.result();
  await review.paste();
  assert.deepEqual(f.pasted(), [shown]);
  assert.equal(openOverlays().length, 0);
});

test('the paragraph alone: the reader turns off every join but the paragraph’s', async () => {
  const f = fakeDeps({ doc: fixture.document });
  const review = await area.openBook({ id: 'doc', type: 'text' }, f.deps);
  for (const id of ['step:pages', 'step:arabize', 'step:punct', 'step:collapse']) review.set(id, false);
  for (const id of ['join:4', 'join:7']) review.set(id, false);
  assert.equal(review.result(), fixture.cases[0].expected);
  review.cancel();
});

test('cancelling pastes nothing, copies nothing, and closes', async () => {
  const f = fakeDeps({ doc: fixture.document });
  const review = await area.openBook({ id: 'doc', type: 'text' }, f.deps);
  review.set('step:collapse', false);
  key({ key: 'Escape' });
  await settle();
  assert.equal(review.closed, true);
  assert.deepEqual(f.calls.map(([cmd]) => cmd), ['get_item_text'], 'no paste_text, no copy_text');
  assert.equal(document.querySelector('.tf-review'), null);
});

test('the keyboard: ⌥↓ and ⌥↑ go through the changes, ⌘↵ pastes the last shown', async () => {
  const f = fakeDeps({ a: 'أ  ب\nج  د' });
  const review = await area.openCompare({ id: 'a', type: 'text' }, f.deps, 'builtin:tashkeel');
  // «بلا تشكيل» changes nothing here: the compare view shows that.
  assert.equal(review.result(), 'أ  ب\nج  د');
  review.cancel();

  const g = fakeDeps({ a: 'أ  ب\nج  د' });
  const book = await area.openBook({ id: 'a', type: 'text' }, g.deps);
  const status = book.el.querySelector('.tf-review-status');
  key({ key: 'ArrowDown', altKey: true });
  assert.ok(book.el.querySelector('.is-current'), 'a change is current');
  const first = status.textContent;
  key({ key: 'ArrowDown', altKey: true });
  assert.notEqual(status.textContent, first);
  key({ key: 'ArrowUp', altKey: true });
  assert.equal(status.textContent, first);
  const shown = book.result();
  key({ key: 'Enter', metaKey: true });
  await settle();
  assert.deepEqual(g.pasted(), [shown]);
});

test('compare: turning a step off shows the result again, and the paste follows it', async () => {
  const f = fakeDeps({ a: 'كِتَــابٌ  جَدِيدٌ' });
  const review = await area.openCompare({ id: 'a', type: 'text' }, f.deps, 'builtin:tatweel');
  assert.equal(review.result(), 'كِتَابٌ  جَدِيدٌ');
  review.set('step:0', false);
  assert.equal(review.result(), 'كِتَــابٌ  جَدِيدٌ');
  assert.equal(review.el.querySelector('.tf-review-status').textContent.length > 0, true);
  review.set('step:0', true);
  await review.paste();
  assert.deepEqual(f.pasted(), ['كِتَابٌ  جَدِيدٌ']);
});

test('the panel’s own keys never see what is pressed in the review', async () => {
  const f = fakeDeps({ a: 'نص' });
  const seen = [];
  const listener = (e) => seen.push(e.key);
  dom.window.addEventListener('keydown', listener);
  const review = await area.openBook({ id: 'a', type: 'text' }, f.deps);
  key({ key: 'Enter' });
  key({ key: 'Delete', metaKey: true });
  assert.deepEqual(seen, []);
  review.cancel();
  key({ key: 'x' });
  assert.deepEqual(seen, ['x']);
  dom.window.removeEventListener('keydown', listener);
});

test('an item whose text cannot be read: a word why, and nothing pasted', async () => {
  const f = fakeDeps({});
  assert.equal(await area.openBook({ id: 'gone', type: 'text' }, f.deps), null);
  assert.equal(f.pasted().length, 0);
  assert.equal(f.toasts[0].kind, 'error');
  closeOverlays();
});

test('«حوّل بـ…»: the saved ones, ↵ pastes the first, ⌥↵ compares it first', async () => {
  // Outside Tauri the store answers from mock.js: one saved, «للنشر».
  const f = fakeDeps({ a: 'كِتَــابٌ  جَدِيدٌ' });
  const picker = await area.openPicker({ id: 'a', type: 'text' }, f.deps);
  assert.equal(area.areaState.saved.length, 1);
  assert.equal(picker.el.querySelectorAll('[role="menuitem"]').length, 1);
  key({ key: 'Enter', altKey: true });
  await settle();
  await settle();
  const review = document.querySelector('.tf-review');
  assert.ok(review, 'the compare view opened on it');
  assert.equal(review.querySelector('select').value, `saved:${area.areaState.saved[0].id}`);
  key({ key: 'Escape' });
  await settle();
  assert.equal(f.pasted().length, 0);

  await area.openPicker({ id: 'a', type: 'text' }, f.deps);
  key({ key: 'Enter' });
  await settle();
  await settle();
  assert.deepEqual(f.pasted(), ['كتاب جديد']);
});

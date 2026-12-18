// المبدّل (3.2): اسم الرفّ ورمزه بجوار رقمه، والطابور الدائري بموضعه،
// والطابور المؤقت بكلمته.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { JSDOM } from 'jsdom';

const here = path.dirname(fileURLToPath(import.meta.url));
const html = readFileSync(path.join(here, '../../src/switcher.html'), 'utf8');
const held = (text) => ({ type: 'text', text, sourceApp: 'Notes', placedAt: 1, hasImage: false });

test('the switcher calls each rack by its name', async () => {
  const dom = new JSDOM(html);
  const { render, rackLabel, kindLabel } = await import('../../src/js/switcher.js');
  const root = dom.window.document.getElementById('switcher');
  render(root, {
    open: true,
    mode: 'held',
    chosen: null,
    racks: [
      { n: 1, kind: 'normal', queued: 1, item: held('x'), name: 'التوقيع', symbol: '✍️' },
      { n: 2, kind: 'queue', queued: 3, item: held('ب'), looping: true, position: 2 },
      { n: 3, kind: 'temporaryQueue', queued: 2, item: held('سر') },
      { n: 4, kind: 'normal', queued: 0, item: null },
    ],
  });
  const names = [...root.querySelectorAll('.sw-name')].map((el) => el.textContent);
  assert.deepEqual(names, ['الرفّ 1 · ✍️ التوقيع', 'الرفّ 2', 'الرفّ 3', 'الرفّ 4']);
  const kinds = [...root.querySelectorAll('.sw-card')].map((card) => card.querySelector('.sw-kind')?.textContent ?? '');
  assert.deepEqual(kinds, ['', '↻ 2 من 3', 'طابور مؤقت 2', '']);
  assert.equal(rackLabel({ n: 5, name: '  ' }), '5', 'a blank name is none');
  assert.equal(kindLabel({ kind: 'temporaryQueue', queued: 0 }), 'طابور مؤقت');
});

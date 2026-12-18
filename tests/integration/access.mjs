// «الوصول السريع» (05، 09، 13، 14، 22، 24): عبارة خارج المعاينة تُلصق وحدها،
// ونص صورة يُستخرج عند الطلب، واستبعاد التطبيق من قائمة العنصر.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HINDI_DIGITS, extraItem, openPage, speaks } from './helpers.mjs';
import { selectRowByKeyboard } from '../helpers/panel-harness.mjs';

export default async function access(lang) {
  const phrase = lang === 'ar' ? 'موعد التسليم الأخير' : 'the final delivery date';
  const long = extraItem('long', 'text', `${'كلمة '.repeat(260)}${phrase} 2026 ثم ${'word '.repeat(60)}`, 0.2);
  const p = await openPage('panel', { lang, query: 'racks=queues&names=التوقيع,Form,Visit&values=x,y,z,w', extras: [long] });
  const { getAction, actionContext } = await import('../../src/js/actions/registry.js');
  const preview = await import('../../src/js/panel/preview.js');
  const menu = async (id) => {
    selectRowByKeyboard(p.dom, id);
    await p.key({ key: 'k', code: 'KeyK', metaKey: true }, p.doc.body);
    return p.byId('transform-menu');
  };

  test(`${lang}: the phrase is found past what the row shows, and pasted alone`, async () => {
    await p.type(p.byId('search'), phrase);
    assert.deepEqual([...p.doc.querySelectorAll('.row[data-id]')].map((r) => r.dataset.id), ['long']);
    selectRowByKeyboard(p.dom, 'long');
    await p.key({ key: 'y', code: 'KeyY', metaKey: true });
    await p.settle();
    assert.equal(p.doc.querySelector('#preview-body mark.is-current').textContent, phrase);
    assert.match(p.byId('preview-find-position').textContent, /1/u);
    speaks(p, p.byId('preview-find'), [phrase]);
    const from = long.text.indexOf(phrase);
    preview.selectInPreview(from, from + phrase.length);
    await p.click(p.doc.querySelector('#preview [data-action="paste"]'));
    assert.deepEqual(p.sent('paste_text').map((a) => a.text), [phrase]);
    assert.deepEqual(p.sent('paste_item'), []);
    await p.key({ key: 'Escape' });
    await p.type(p.byId('search'), '');
  });

  test(`${lang}: a picture's text is read only when asked for`, async () => {
    assert.deepEqual(p.sent('ocr_item'), []);
    await getAction('tools:ocr').run(actionContext({ items: [(await p.invoke('get_state')).history.find((i) => i.id === 'r3')] }));
    await p.settle();
    assert.deepEqual(p.sent('ocr_item').map((a) => a.id), ['r3']);
    const card = p.doc.querySelector('.tool-card');
    speaks(p, card, ['Invoice #80421', 'Total 165 SAR', 'Ref 00412']);
    await p.key({ key: 'Enter', metaKey: true }, p.doc.activeElement);
    assert.equal(p.sent('paste_text').length, 2);
    assert.match(p.sent('paste_text')[1].text, /80421/u);
  });

  test(`${lang}: the racks are named and keep their numbers`, async () => {
    const rail = p.byId('rack-rail');
    assert.match(rail.textContent, /التوقيع|Form|Visit/u);
    assert.match(rail.textContent, /⌃⌥⇧1/u);
    assert.doesNotMatch(rail.textContent, HINDI_DIGITS);
  });

  test(`${lang}: the item's menu excludes its app, and Undo takes that back`, async () => {
    const items = await menu('r2');
    speaks(p, items, ['Safari', 'HTML']);
    const entry = items.querySelector('[data-action="privacy:exclude-app"]');
    assert.match(entry.textContent, /Safari/u);
    await p.click(entry);
    assert.deepEqual(p.sent('exclude_app'), [{ bundleId: 'com.apple.Safari' }]);
    speaks(p, p.byId('toast'), ['Safari']);
    await p.click(p.byId('toast-action'));
    assert.deepEqual(p.sent('undo_exclude_app'), [{ bundleId: 'com.apple.Safari' }]);
    assert.deepEqual(p.errors, []);
  });
}

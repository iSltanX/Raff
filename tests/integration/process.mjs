// «المعالجة والأدوات» (07، 08، 10، 11، 16، 17، 18، وتوسيع 24): فقرة تُنظَّف
// وبيتا الشعر كما هما، ولون ورابط لكل منهما أدواته.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { extraItem, openPage, speaks } from './helpers.mjs';
import { selectRowByKeyboard } from '../helpers/panel-harness.mjs';

export default async function processing(lang) {
  const { document: book } = JSON.parse(readFileSync(new URL('../fixtures/book-cleanup-vectors.json', import.meta.url), 'utf8'));
  const items = [
    extraItem('book', 'text', book, 0.1),
    extraItem('color', 'text', '#3366ff', 0.2),
    extraItem('link', 'link', 'https://example.com/p?utm_source=x&id=1', 0.3),
    extraItem('json', 'code', '{"b":1,"a":[2,3]}', 0.4),
  ];
  const p = await openPage('panel', { lang, extras: items });
  const menu = async (id) => {
    selectRowByKeyboard(p.dom, id);
    await p.key({ key: 'k', code: 'KeyK', metaKey: true }, p.doc.body);
    await p.settle();
    return p.byId('transform-menu');
  };
  const offered = (el) => [...el.querySelectorAll('[role="menuitem"]')].map((x) => x.dataset.action);
  const run = async (id, action) => {
    const el = (await menu(id)).querySelector(`[data-action="${action}"]`);
    assert.ok(el, `${action} for ${id}`);
    await p.click(el);
    await p.settle();
  };
  // The Arabic-text transforms show Arabic examples in both interfaces.
  const examples = ['مُحَمَّد → محمد', 'الســلام → السلام', 'hgsghl → السلام'];
  const user = [...items.map((i) => i.text), ...examples];

  test(`${lang}: a book paragraph is cleaned, the two verses stay as copied, and the original too`, async () => {
    await run('book', 'transforms:book');
    const review = p.doc.querySelector('.tf-review');
    assert.ok(review);
    speaks(p, review.querySelector('.tf-review-head'), []);
    speaks(p, review.querySelector('.tf-review-foot'), []);
    await p.click(review.querySelector('.tf-btn-primary'));
    const [pasted] = p.sent('paste_text').map((a) => a.text);
    assert.match(pasted, /^إن اللغة العربية من أغنى اللغات بما تحمله من معانٍ\./u);
    for (const verse of book.split('\n\n')[1].split('\n')) assert.ok(pasted.includes(verse), verse);
    assert.equal((await p.invoke('get_state')).history.length > 0, true);
    assert.equal(await p.win.__TAURI__.core.invoke('get_item_text', { id: 'book' }), book);
  });

  test(`${lang}: a colour and a link each show their own tools`, async () => {
    const color = await menu('color');
    assert.ok(offered(color).includes('tools:color'));
    assert.ok(!offered(color).includes('tools:link'));
    speaks(p, color, user);
    await p.key({ key: 'Escape' }, p.doc.body);
    const link = await menu('link');
    assert.ok(offered(link).includes('tools:link'));
    assert.ok(!offered(link).includes('tools:color'));
    speaks(p, link, user);
    await p.key({ key: 'Escape' }, p.doc.body);
  });

  test(`${lang}: each tool card opens in the interface's language and closes without writing`, async () => {
    const before = p.sent('paste_text').length;
    for (const [id, action] of [['color', 'tools:color'], ['link', 'tools:link'], ['json', 'tools:json-format']]) {
      await run(id, action);
      const card = p.doc.querySelector('.tool-card');
      assert.ok(card, action);
      speaks(p, card.querySelector('.tool-head') ?? card, user);
      await p.key({ key: 'Escape' }, p.doc.activeElement);
      assert.equal(p.doc.querySelector('.tool-card'), null, action);
    }
    assert.equal(p.sent('paste_text').length, before);
    assert.deepEqual(p.sent('copy_text'), []);
    assert.deepEqual(p.errors, []);
  });

  test(`${lang}: compare with the original and the saved transforms open and cancel`, async () => {
    const before = p.sent('paste_text').length;
    for (const action of ['transforms:run', 'transforms:compare']) {
      const el = (await menu('book')).querySelector(`[data-action="${action}"]`);
      assert.ok(el, action);
      speaks(p, el, user);
      await p.click(el);
      await p.settle();
      await p.key({ key: 'Escape' }, p.doc.activeElement);
      await p.key({ key: 'Escape' }, p.doc.body);
    }
    assert.equal(p.sent('paste_text').length, before);
    assert.deepEqual(p.errors, []);
  });
}

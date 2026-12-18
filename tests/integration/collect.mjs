// «الجمع والتوزيع» (01، 02، 03، 06): خمسة روابط مرتّبة في رسالة، وصف يُقسَّم
// إلى طابور، وقيمة خرجت بالخطأ تُستعاد.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HINDI_DIGITS, extraItem, openPage, speaks } from './helpers.mjs';
import { selectRowByKeyboard } from '../helpers/panel-harness.mjs';

export default async function collect(lang) {
  const links = [1, 2, 3, 4, 5].map((n) => extraItem(`L${n}`, 'link', `https://example.com/doc-${n}?v=${n}`, n + 1));
  const row = extraItem('row', 'text', 'Sultan، Rafha، 12345', 0.5);
  const p = await openPage('panel', { lang, query: 'racks=queues&values=a,b,c,d', extras: [...links, row] });
  const user = [...links.map((l) => l.text), row.text];
  const historyIds = async () => (await p.invoke('get_state')).history.map((item) => item.id);
  const before = await historyIds();
  const order = [3, 1, 5, 2, 4];

  test(`${lang}: five links collected in the order taken, pasted once as one message`, async () => {
    for (const n of order) {
      selectRowByKeyboard(p.dom, `L${n}`);
      await p.key({ key: 'å', code: 'KeyA', altKey: true });
    }
    assert.equal(p.byId('compose-shelf').hidden, false);
    assert.match(p.byId('compose-shelf-title').textContent, /5/u);
    await p.click(p.byId('compose-shelf').querySelector('[data-compose-action="paste"]'));
    const review = p.byId('compose-review');
    assert.equal(review.hidden, false);
    speaks(p, review, user);
    await p.click(review.querySelector('input[value="numbered"]'));
    const expected = order.map((n, i) => `${i + 1}. ${links[n - 1].text}`).join('\n');
    assert.equal(p.byId('compose-review-out').textContent, expected);
    await p.key({ key: 'Enter', metaKey: true }, review.querySelector('[data-review="paste"]'));
    assert.deepEqual(p.sent('paste_text').map((a) => a.text), [expected]);
    assert.doesNotMatch(expected, HINDI_DIGITS);
    assert.deepEqual(await historyIds(), before, 'nothing added to history, nothing moved');
  });

  test(`${lang}: a table row split into a queue, its values in order`, async () => {
    const { getAction, actionContext } = await import('../../src/js/actions/registry.js');
    await getAction('racks:split').run(actionContext({ items: [row] }));
    await p.settle();
    const sheet = p.byId('split-sheet');
    assert.ok(sheet);
    speaks(p, sheet, [...user, 'Visit', 'Form', 'Signature', 'Sultan', 'Rafha']);
    const values = [...p.byId('split-preview').querySelectorAll('.split-value:not([hidden]) .queue-text')].map((el) => el.textContent);
    assert.deepEqual(values, ['Sultan', 'Rafha', '12345']);
    await p.type(p.byId('split-rack'), '3');
    await p.click(p.byId('split-add'));
    assert.deepEqual(p.sent('add_to_queue').at(-1).values, ['Sultan', 'Rafha', '12345']);
    const queue = await p.invoke('get_queue', { n: 3 });
    assert.deepEqual(queue.items.map((i) => i.text), ['a', 'b', 'c', 'Sultan', 'Rafha', '12345']);
  });

  test(`${lang}: a value that went out by mistake comes back to the head`, async () => {
    await p.key({ key: 'Escape' });
    await p.click(p.doc.querySelector('.rack-queue-btn[data-n="3"]'));
    const sheet = p.byId('queue-sheet');
    assert.ok(sheet);
    speaks(p, sheet, ['a', 'b', 'c', 'd', 'Sultan', 'Rafha', '12345', 'Visit']);
    const texts = () => [...sheet.querySelectorAll('.queue-item .queue-text')].map((el) => el.textContent);
    assert.deepEqual(texts(), ['a', 'b', 'c', 'Sultan', 'Rafha', '12345']);
    await p.click(sheet.querySelector('.queue-restore'));
    assert.deepEqual(p.sent('edit_queue').at(-1).edit, { op: 'restoreLast' });
    assert.deepEqual(texts(), ['d', 'a', 'b', 'c', 'Sultan', 'Rafha', '12345']);
    assert.equal(p.byId('queue-status').textContent.length > 0, true);
    assert.deepEqual(p.errors, []);
  });
}

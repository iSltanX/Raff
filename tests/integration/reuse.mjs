// «الاستخدام المتكرر» (04، 12، 15): نموذجان متتاليان من طابور دائري، وردّان
// بقيم مختلفة من قالب واحد، وترتيب السجل كما كان.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openPage, speaks } from './helpers.mjs';
import { selectRowByKeyboard } from '../helpers/panel-harness.mjs';

export default async function reuse(lang) {
  const p = await openPage('panel', { lang, query: 'racks=queues&values=a,b,c,d&used=demo' });
  const order = async () => (await p.invoke('get_state')).history.map((i) => i.id);
  const before = await order();
  const item = async (id) => (await p.invoke('get_state'))[id.startsWith('p') ? 'pinned' : 'history'].find((i) => i.id === id);

  test(`${lang}: a looping queue fills two forms of two values one after the other`, async () => {
    await p.click(p.doc.querySelector('.rack-queue-btn[data-n="2"]'));
    const sheet = p.byId('queue-sheet');
    await p.click(sheet.querySelector('.queue-rewind'));
    speaks(p, sheet, ['a', 'b', 'c', 'd', 'Form']);
    await p.key({ key: 'Escape' }, sheet.querySelector('.queue-item'));
    const seen = [];
    for (let i = 0; i < 6; i += 1) {
      seen.push((await p.invoke('get_racks')).racks[1].item.text);
      await p.invoke('paste_from_rack', { n: 2 });
    }
    assert.deepEqual(seen, ['a', 'b', 'c', 'd', 'a', 'b'], 'after the last value, the first again');
  });

  test(`${lang}: two replies with different values from one template`, async () => {
    const { getAction, actionContext } = await import('../../src/js/actions/registry.js');
    const run = async (action) => {
      await getAction(action).run(actionContext({ items: [await item('p1')] }));
      await p.settle();
      return p.doc.querySelector('.tpl-dialog');
    };
    let dialog = await run('templates:create');
    speaks(p, dialog, [(await item('p1')).text]);
    await p.type(dialog.querySelector('textarea'), 'Hi {name}, order {number}.');
    await p.click(dialog.querySelector('[data-role="save"]'));
    for (const [name, number] of [['Sara', '80421'], ['Omar', '٧']]) {
      dialog = await run('templates:fill');
      const inputs = [...dialog.querySelectorAll('input[data-field]')];
      assert.deepEqual(inputs.map((el) => el.value), ['', ''], 'nothing carried over');
      await p.type(inputs[0], name);
      await p.type(inputs[1], number);
      speaks(p, dialog, ['name', 'number', 'Hi', 'order', name, number]);
      await p.click(dialog.querySelector('[data-role="paste"]'));
    }
    assert.deepEqual(p.sent('paste_text').map((a) => a.text), ['Hi Sara, order 80421.', 'Hi Omar, order ٧.']);
  });

  test(`${lang}: the most used section shows, and history keeps its order`, async () => {
    await p.key({ key: 'Escape' });
    const segment = p.doc.querySelector('#filters .segment[data-filter="used"]');
    await p.click(segment);
    assert.ok(p.doc.querySelectorAll('.row[data-id]').length > 0);
    speaks(p, segment);
    await p.click(p.doc.querySelector('#filters .segment[data-filter="all"]'));
    assert.deepEqual(await order(), before);
    assert.deepEqual(p.errors, []);
  });
}

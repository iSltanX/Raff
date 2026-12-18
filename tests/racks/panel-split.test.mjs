// «قسّم إلى طابور» (3.2، الميزة 02): النص يصير قيمًا بالترتيب، والخانة
// الفارغة ظاهرة في موضعها، ودفعة أكبر من السعة تعرض العدد المتاح ولا تُضاف.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flush, mountPanel, sampleItem } from '../helpers/panel-harness.mjs';

const SHORTCUTS = Array.from({ length: 9 }, (_, i) => ({ copy: `ctrl+alt+shift+${i + 1}`, paste: `ctrl+alt+${i + 1}` }));

const RACKS = {
  enabled: true,
  racks: [
    { n: 1, kind: 'normal', queued: 0, expiresAt: null, item: null },
    { n: 2, kind: 'queue', queued: 18, expiresAt: null, item: { type: 'text', text: 'قديم', sourceApp: 'Notes', placedAt: 1, hasImage: false } },
    { n: 3, kind: 'temporaryQueue', queued: 0, expiresAt: null, item: null, name: 'النموذج' },
  ],
};

test('panel: split into a queue', async (t) => {
  const { dom, fake } = await mountPanel({
    pinned: [],
    history: [
      sampleItem('a', { text: 'سلطان، رفحاء، 12345' }),
      sampleItem('b', { text: 'سلطان\t\t12345\n' }),
      sampleItem('p', { type: 'image', text: 'صورة' }),
    ],
    settings: { hotkey: 'shift+super+v', captureEnabled: true, racks: { enabled: true, count: 3, shortcuts: SHORTCUTS } },
    axTrusted: true,
    captureAlive: true,
  });
  fake.respond('get_racks', () => structuredClone(RACKS));
  fake.respond('add_to_queue', (args) => ({ n: args.n, kind: 'temporaryQueue', items: [], room: 17, max: 20 }));
  fake.emit('panel://shown');
  await flush(10);

  const split = await import('../../src/js/panel/split.js');
  const { getAction, actionContext } = await import('../../src/js/actions/registry.js');
  const doc = dom.window.document;
  const byId = (id) => doc.getElementById(id);
  const values = () => [...byId('split-preview').querySelectorAll('.split-value:not([hidden]) .queue-text')].map((el) => el.textContent);
  const choose = async (id, value) => {
    byId(id).value = value;
    byId(id).dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    await flush();
  };
  const row = (id) => fake.getState().history.find((item) => item.id === id);

  await t.test('القسمة: «سلطان، رفحاء، 12345» ثلاث قيم بالترتيب، والفاصل يُخمَّن', () => {
    assert.equal(split.guessSeparator('سلطان، رفحاء، 12345'), 'arabicComma');
    assert.deepEqual(split.splitValues('سلطان، رفحاء، 12345', 'arabicComma'), ['سلطان', 'رفحاء', '12345']);
    assert.equal(split.guessSeparator('a, b'), 'latinComma');
    assert.deepEqual(split.splitValues('a, b,c', 'latinComma'), ['a', 'b', 'c']);
    assert.equal(split.guessSeparator('a\tb'), 'cells');
    assert.deepEqual(split.splitValues('x\t\tz\n', 'cells'), ['x', '', 'z'], 'an empty cell keeps its place');
    assert.deepEqual(split.splitValues('one\r\ntwo\n', 'lines'), ['one', 'two'], 'a copied line ends with no cell');
    assert.deepEqual(split.splitValues('a | b | c', 'custom', '|'), ['a', 'b', 'c']);
    assert.deepEqual(split.splitValues('a|b', 'custom', ''), ['a|b'], 'no separator typed: the text whole');
    assert.deepEqual(split.batchOf(['a', '', 'c'], { skipEmpty: true }), ['a', 'c']);
  });

  await t.test('الإجراء: لعنصر نصي وحده', () => {
    const action = getAction('racks:split');
    assert.ok(action, 'registered');
    assert.equal(action.applies(actionContext({ items: [row('a')] })), true);
    assert.equal(action.applies(actionContext({ items: [row('p')] })), false, 'no text in a picture');
  });

  await t.test('الحوار: المعاينة بالترتيب، والرفّ الذي يتسع أولًا', async () => {
    await getAction('racks:split').run(actionContext({ items: [row('a')] }));
    await flush();
    assert.ok(byId('split-sheet'), 'open');
    assert.equal(byId('split-sheet').getAttribute('role'), 'dialog');
    assert.equal(byId('split-by-arabicComma').checked, true);
    assert.deepEqual(values(), ['سلطان', 'رفحاء', '12345']);
    assert.match(byId('split-preview-title').textContent, /3 قيم/u);
    // Rack 2 has room for 2: the first with room for 3 is rack 3.
    assert.equal(byId('split-rack').value, '3');
    assert.match(byId('split-rack').selectedOptions[0].textContent, /3 · النموذج/u);
    assert.equal(byId('split-add').disabled, false);
    assert.match(byId('split-note').textContent, /في الذاكرة وحدها/u, 'a temporary queue says what it is');
  });

  await t.test('دفعة أكبر من السعة: العدد المتاح، ولا إضافة', async () => {
    await choose('split-rack', '2');
    assert.equal(byId('split-add').disabled, true);
    assert.match(byId('split-note').textContent, /قيمتان فقط من 3 قيم/u);
    assert.match(byId('split-note').textContent, /اختر رفًّا آخر، أو عدّل الدفعة/u);
    assert.equal(fake.invokeCount('add_to_queue'), 0);
  });

  await t.test('الإضافة: القيم كما في المعاينة، إلى الرفّ المختار', async () => {
    await choose('split-rack', '3');
    byId('split-add').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    await flush(8);
    assert.deepEqual(fake.invocationArgs('add_to_queue'), [{ n: 3, values: ['سلطان', 'رفحاء', '12345'], id: 'a' }]);
    assert.equal(byId('split-sheet'), null, 'closed');
    assert.match(doc.getElementById('toast-message').textContent, /أُضيفت 3 قيم/u);
  });

  await t.test('الخانة الفارغة ظاهرة في موضعها حتى يُختار تخطّيها', async () => {
    await getAction('racks:split').run(actionContext({ items: [row('b')] }));
    await flush();
    assert.equal(byId('split-by-cells').checked, true);
    assert.deepEqual(values(), ['سلطان', '(خانة فارغة)', '12345']);
    assert.equal(byId('split-preview').querySelectorAll('.queue-text.is-blank').length, 1);
    byId('split-skip').checked = true;
    byId('split-skip').dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    await flush();
    assert.deepEqual(values(), ['سلطان', '12345']);
    assert.match(byId('split-preview-title').textContent, /قيمتان/u);
  });

  await t.test('Esc يغلق الحوار وحده، واللوحة باقية', async () => {
    byId('split-skip').dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await flush();
    assert.equal(byId('split-sheet'), null);
    assert.equal(fake.invokeCount('hide_panel'), 0);
  });

  await t.test('بلا رفّ طابور: يقول كيف، ولا زرّ إضافة', async () => {
    fake.respond('get_racks', () => ({ enabled: true, racks: [RACKS.racks[0]] }));
    fake.emit('raff://changed');
    await flush(10);
    await split.openSplit(row('a'));
    await flush();
    assert.match(byId('split-note').textContent, /لا رفّ طابور بعد/u);
    assert.equal(byId('split-add').hidden, true);
    assert.equal(byId('split-settings').hidden, false);
    split.closeSplit();
  });
});

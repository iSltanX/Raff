// القوالب في اللوحة (4.2): «حوّله إلى قالب» من قائمة المثبّت، ثم «املأ
// القالب»: يُسأل عن كل حقل مرة، ويُعرض الناتج قبل اللصق، ويُلصق بـ paste_text
// ما عُرض، ولا تبقى قيمة للاستعمال التالي، ولا يتغيّر العنصر.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyState, flush, mountPanel, sampleItem, selectRowByKeyboard } from '../helpers/panel-harness.mjs';

const pinned = sampleItem('p', {
  text: 'مرحبًا سارة، استلمنا طلبك رقم 80421.',
  isPinned: true,
  pinnedOrder: 0,
});
const plain = sampleItem('h', { text: 'عادي', createdAt: Date.now() - 60_000 });
const { dom, fake, uncaught } = await mountPanel({ ...emptyState(), pinned: [pinned], history: [plain] });
const doc = dom.window.document;

let templates = [];
fake.respond('list_templates', () => structuredClone(templates));
fake.respond('save_template', (args) => {
  templates = [structuredClone(args.template)];
  fake.emit('raff://templates-changed');
  return args.template;
});
let sources = { clipboard: 'REF-9', racks: [] };
fake.respond('template_sources', () => structuredClone(sources));

const settle = () => flush(8);
const key = (init, target = doc.activeElement) =>
  target.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));

async function openMenu(id) {
  selectRowByKeyboard(dom, id);
  key({ key: 'k', code: 'KeyK', metaKey: true }, doc.body);
  await settle();
  return [...doc.querySelectorAll('#transform-menu [role="menuitem"]')];
}
async function run(action) {
  const item = (await openMenu('p')).find((el) => el.dataset.action === action);
  assert.ok(item, `${action} is offered`);
  item.click();
  await settle();
}
const type = (el, value) => {
  el.value = value;
  el.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
};
const dialog = () => doc.querySelector('.tpl-dialog');
const inputs = () => [...dialog().querySelectorAll('input[data-field]')];
const preview = () => dialog().querySelector('.tpl-preview').textContent;
const pasteButton = () => dialog().querySelector('[data-role="paste"]');

test('a pinned text is made into a template from its menu, a history row is not', async () => {
  const offered = (await openMenu('h')).map((el) => el.dataset.action);
  assert.ok(!offered.some((id) => id.startsWith('templates:')), 'history rows are never templates');
  key({ key: 'Escape' }, doc.body);
  await settle();

  await run('templates:create');
  const body = dialog().querySelector('textarea');
  assert.equal(body.value, pinned.text, 'the editor starts from the whole text');
  type(body, 'مرحبًا {الاسم}، طلبك {رقم الطلب}، {الاسم}. المرجع {المرجع}');
  const kinds = [...dialog().querySelectorAll('select[data-kind]')];
  assert.equal(kinds.length, 3, 'one row for each field, the repeated one once');
  kinds[2].value = 'clipboard';
  kinds[2].dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  dialog().querySelector('[data-role="save"]').click();
  await settle();
  assert.equal(dialog(), null);
  assert.deepEqual(fake.invocationArgs('save_template')[0].template, {
    itemId: 'p',
    body: 'مرحبًا {الاسم}، طلبك {رقم الطلب}، {الاسم}. المرجع {المرجع}',
    fields: [
      { name: 'الاسم', kind: 'manual' },
      { name: 'رقم الطلب', kind: 'manual' },
      { name: 'المرجع', kind: 'clipboard' },
    ],
  });
});

test('the date sample keeps its own direction, and leaving saves nothing', async () => {
  const saved = fake.invocationArgs('save_template').length;
  await run('templates:edit');
  const kind = dialog().querySelector('select[data-kind]');
  kind.value = 'gregorianDate';
  kind.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  const sample = dialog().querySelector('.tpl-sample');
  assert.equal(sample.tagName, 'SPAN', 'a <bdi> is forced left to right here');
  assert.equal(sample.getAttribute('dir'), 'auto');
  key({ key: 'Escape' }, dialog());
  await settle();
  assert.equal(dialog(), null);
  assert.equal(fake.invocationArgs('save_template').length, saved);
});

test('filling asks once, shows the message, and pastes what it shows', async () => {
  await run('templates:fill');
  const [name, order, ref] = inputs();
  assert.equal(inputs().length, 3);
  assert.equal(ref.value, 'REF-9', 'the clipboard, as it is now');
  assert.equal(pasteButton().disabled, true, 'nothing is pasted with a field empty');
  type(name, 'سارة');
  type(order, '80421');
  assert.equal(preview(), 'مرحبًا سارة، طلبك 80421، سارة. المرجع REF-9');
  assert.equal(pasteButton().disabled, false);
  key({ key: 'Enter', metaKey: true }, name);
  await settle();
  assert.equal(dialog(), null);
  assert.deepEqual(fake.invocationArgs('paste_text').map((a) => a.text), [
    'مرحبًا سارة، طلبك 80421، سارة. المرجع REF-9',
  ]);
  assert.equal(fake.invokeCount('paste_item'), 0, 'the pinned item is not what is pasted');
});

test('the next use starts empty, and an empty source is typed by hand', async () => {
  sources = { clipboard: null, racks: [] };
  await run('templates:fill');
  assert.deepEqual(inputs().map((el) => el.value), ['', '', '']);
  type(inputs()[2], 'يدوي');
  assert.match(preview(), /المرجع يدوي$/u);
  key({ key: 'Escape' }, inputs()[0]);
  await settle();
  assert.equal(dialog(), null);
  assert.equal(fake.invokeCount('paste_text'), 1, 'cancelling pastes nothing');
});

test('an open form goes with the panel, values and all', async () => {
  await run('templates:fill');
  type(inputs()[0], 'سارة');
  fake.emit('panel://hidden');
  await settle();
  assert.equal(dialog(), null);
  assert.deepEqual(uncaught, []);
});

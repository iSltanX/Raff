// الطابور في اللوحة (3.2، الميزات 03 و04 و05): زرّ بجوار ملفّ الطابور يعرض
// كل قيمه، وتُحرَّك بلوحة المفاتيح وبالسحب، وتُحذف وتُعكس، و«استعد آخر عنصر»،
// والطابور الدائري بموضعه وعلامته، واسم الرفّ في الشريط.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { click, flush, mountPanel, sampleItem } from '../helpers/panel-harness.mjs';

const SHORTCUTS = Array.from({ length: 9 }, (_, i) => ({ copy: `ctrl+alt+shift+${i + 1}`, paste: `ctrl+alt+${i + 1}` }));
const held = (text) => ({ type: 'text', text, sourceApp: 'Notes', placedAt: 1, hasImage: false });

const RACKS = {
  enabled: true,
  racks: [
    { n: 1, kind: 'queue', queued: 3, expiresAt: null, item: held('الاسم'), canRestore: false },
    { n: 2, kind: 'queue', queued: 3, expiresAt: null, item: held('ب'), looping: true, position: 2 },
    { n: 3, kind: 'normal', queued: 1, expiresAt: null, item: held('توقيعي'), name: 'التوقيع', symbol: '✍️' },
  ],
};

/** Queue 1 as Rust holds it, edited as Rust edits it. */
const queues = {
  1: { looping: false, position: null, canRestore: false, items: ['الاسم', 'البريد', ''] },
  2: { looping: true, position: 2, canRestore: true, items: ['أ', 'ب', 'ج'] },
};
const view = (n) => ({
  n,
  kind: 'queue',
  name: null,
  symbol: null,
  looping: queues[n].looping,
  position: queues[n].position,
  items: queues[n].items.map((text, i) => ({ id: `${n}-${text || 'blank'}`, type: 'text', text, hasImage: false })),
  room: 20 - queues[n].items.length,
  max: 20,
  canRestore: queues[n].canRestore,
  expiresAt: null,
});

test('panel: a queue’s values, managed', async (t) => {
  const { dom, fake } = await mountPanel({
    pinned: [],
    history: [sampleItem('a', { text: 'نص' })],
    settings: { hotkey: 'shift+super+v', captureEnabled: true, racks: { enabled: true, count: 3, shortcuts: SHORTCUTS } },
    axTrusted: true,
    captureAlive: true,
  });
  fake.respond('get_racks', () => structuredClone(RACKS));
  fake.respond('get_queue', ({ n }) => view(n));
  fake.respond('edit_queue', ({ n, edit }) => {
    const q = queues[n];
    const at = (id) => q.items.findIndex((text) => `${n}-${text || 'blank'}` === id);
    if (edit.op === 'move') {
      const [value] = q.items.splice(at(edit.id), 1);
      q.items.splice(edit.to, 0, value);
    } else if (edit.op === 'remove') {
      q.items.splice(at(edit.id), 1);
    } else if (edit.op === 'reverse') {
      q.items.reverse();
    } else if (edit.op === 'restoreLast') {
      if (!q.canRestore) return Promise.reject('raff/nothing-to-restore');
      q.canRestore = false;
      q.position = 1;
    } else if (edit.op === 'loop') {
      q.looping = edit.on;
      q.position = edit.on ? 1 : null;
    } else if (edit.op === 'rewind') {
      q.position = 1;
    }
    return view(n);
  });
  fake.respond('get_queue_text', ({ n }) => queues[n].items.filter(Boolean));
  fake.emit('panel://shown');
  await flush(10);

  const doc = dom.window.document;
  const rail = () => doc.getElementById('rack-rail');
  const chip = (n) => rail().querySelector(`.rack-chip[data-n="${n}"]`);
  const queueButton = (n) => rail().querySelector(`.rack-queue-btn[data-n="${n}"]`);
  const sheet = () => doc.getElementById('queue-sheet');
  const texts = () => [...sheet().querySelectorAll('.queue-item .queue-text')].map((el) => el.textContent);
  const item = (i) => sheet().querySelectorAll('.queue-item')[i];
  const key = async (target, init) => {
    target.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
    await flush(8);
  };
  const press = async (selector) => {
    click(dom, sheet().querySelector(selector));
    await flush(8);
  };
  const lastEdit = () => fake.invocationArgs('edit_queue').at(-1);

  await t.test('05: اسم الرفّ ورمزه في الشريط، ورقمه واختصاره باقيان', () => {
    assert.equal(chip(3).querySelector('.rack-name').textContent, '3 · ✍️ التوقيع');
    assert.match(chip(3).querySelector('.sr-only').textContent, /الرفّ 3 · ✍️ التوقيع/u);
    assert.match(chip(3).title, /الرفّ 3 · ✍️ التوقيع/u);
    assert.equal(chip(3).getAttribute('aria-keyshortcuts'), 'Control+Alt+3');
    assert.equal(chip(1).querySelector('.rack-name').textContent, '1', 'a queue’s face: its number');
  });

  await t.test('زرّ الطابور بجوار ملفّه وحده', () => {
    assert.ok(queueButton(1) && queueButton(2));
    assert.equal(queueButton(3), null, 'a normal rack has none');
    assert.equal(chip(1).nextElementSibling, queueButton(1));
    assert.equal(queueButton(1).getAttribute('aria-label'), 'اعرض طابور الرفّ 1');
    assert.equal(queueButton(2).classList.contains('is-looping'), true);
  });

  await t.test('04: الطابور الدائري على ملفّه «↻ 2/3»', () => {
    assert.equal(chip(2).querySelector('.rack-tag').textContent, '↻ 2/3');
    assert.match(chip(2).querySelector('.sr-only').textContent, /طابور يتكرر، التالي 2 من 3/u);
  });

  await t.test('03: كل القيم بالترتيب، والأولى «التالية»، والفارغة ظاهرة', async () => {
    click(dom, queueButton(1));
    await flush(8);
    assert.ok(sheet(), 'open');
    assert.equal(sheet().getAttribute('role'), 'dialog');
    assert.equal(doc.getElementById('queue-title').textContent, 'طابور الرفّ 1');
    assert.deepEqual(texts(), ['الاسم', 'البريد', '(خانة فارغة)']);
    assert.match(doc.getElementById('queue-meta').textContent, /^3 من 20$/u);
    assert.equal(item(0).classList.contains('is-next'), true);
    assert.equal(doc.activeElement, item(0), 'the keyboard is in the list');
    assert.equal(sheet().querySelector('.queue-restore').disabled, true);
    assert.equal(sheet().querySelector('.queue-loop').hidden, false);
    assert.equal(sheet().querySelector('.queue-rewind').hidden, true);
  });

  await t.test('⌥↓ يحرّك القيمة، والتركيز يتبعها', async () => {
    await key(item(0), { key: 'ArrowDown', altKey: true });
    assert.deepEqual(lastEdit(), { n: 1, edit: { op: 'move', id: '1-الاسم', to: 1 } });
    assert.deepEqual(texts(), ['البريد', 'الاسم', '(خانة فارغة)']);
    assert.equal(doc.activeElement, item(1));
    assert.match(doc.getElementById('queue-status').textContent, /الموضع 2/u);
  });

  await t.test('↑↓ تنقل التركيز وحده، ولا تصل إلى قائمة اللوحة', async () => {
    const before = fake.invokeCount('edit_queue');
    await key(item(1), { key: 'ArrowUp' });
    assert.equal(doc.activeElement, item(0));
    assert.equal(fake.invokeCount('edit_queue'), before);
  });

  await t.test('السحب يضع القيمة في موضعها', async () => {
    const from = item(0);
    const to = item(2);
    doc.elementFromPoint = () => to.querySelector('.queue-text');
    from.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true, button: 0, clientX: 10, clientY: 10 }));
    doc.dispatchEvent(new dom.window.MouseEvent('mousemove', { bubbles: true, buttons: 1, clientX: 10, clientY: 60 }));
    assert.equal(to.classList.contains('is-drop'), true);
    doc.dispatchEvent(new dom.window.MouseEvent('mouseup', { bubbles: true, button: 0, clientX: 10, clientY: 60 }));
    await flush(8);
    assert.deepEqual(lastEdit(), { n: 1, edit: { op: 'move', id: '1-البريد', to: 2 } });
    assert.deepEqual(texts(), ['الاسم', '(خانة فارغة)', 'البريد']);
  });

  await t.test('⌫ يحذف القيمة، والعكس يعكس', async () => {
    await key(item(1), { key: 'Backspace' });
    assert.deepEqual(lastEdit(), { n: 1, edit: { op: 'remove', id: '1-blank' } });
    assert.deepEqual(texts(), ['الاسم', 'البريد']);
    await press('.queue-reverse');
    assert.deepEqual(texts(), ['البريد', 'الاسم']);
    assert.equal(doc.getElementById('queue-status').textContent, 'عُكس الترتيب.');
  });

  await t.test('«الصقها معًا»: القيم سطرًا سطرًا، لصقة واحدة', async () => {
    await press('.queue-paste-all');
    assert.deepEqual(fake.invocationArgs('paste_text').at(-1), { text: 'البريد\nالاسم', options: { plain: false } });
    assert.equal(sheet(), null, 'closed once pasted');
  });

  await t.test('04: الدائري بموضعه، و«استعد» يرجع خطوة، و«عُد إلى البداية»', async () => {
    click(dom, queueButton(2));
    await flush(8);
    assert.match(doc.getElementById('queue-meta').textContent, /↻ 2 من 3/u);
    assert.equal(item(1).classList.contains('is-next'), true);
    assert.equal(sheet().querySelector('.queue-loop').getAttribute('aria-checked'), 'true');
    assert.equal(sheet().querySelector('.queue-rewind').hidden, false);
    await press('.queue-restore');
    assert.deepEqual(lastEdit(), { n: 2, edit: { op: 'restoreLast' } });
    assert.match(doc.getElementById('queue-status').textContent, /القيمة 1/u);
    await press('.queue-restore');
    assert.equal(lastEdit().edit.op, 'restoreLast');
    assert.equal(sheet().querySelector('.queue-restore').disabled, true, 'once');
    await press('.queue-loop');
    assert.deepEqual(lastEdit(), { n: 2, edit: { op: 'loop', on: false } });
    assert.equal(doc.getElementById('queue-status').textContent, 'توقف التكرار، ولم تُفقد قيمة.');
    assert.equal(sheet().querySelector('.queue-rewind').hidden, true);
  });

  await t.test('Esc يغلق الورقة وحدها', async () => {
    await key(item(0), { key: 'Escape' });
    assert.equal(sheet(), null);
    assert.equal(fake.invokeCount('hide_panel'), 0);
  });

  await t.test('«لا قيمة لتُستعاد» بكلماتها', async () => {
    click(dom, queueButton(1));
    await flush(8);
    fake.failCommand('edit_queue', 'raff/nothing-to-restore');
    sheet().querySelector('.queue-restore').disabled = false;
    await press('.queue-restore');
    assert.equal(doc.getElementById('queue-status').textContent, 'لم تخرج قيمة لتُستعاد.');
  });
});

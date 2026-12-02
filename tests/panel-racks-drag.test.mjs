// سحب عنصر من السجل إلى ملفّ رفّ (المرحلة ١٢، قرار سلطان 2026-12-02: «نعم،
// السحب»، وفي رسمه على الرفّ الفارغ «اسحب عنصرًا هنا»). الطريق بلا اختصار
// لوضع صفّ على رفّ، لأن الإسناد من السجل لم يُكتشف في المهمة ٣ (ت١١٢).
//   - الضغط على صفّ ثم تحريك المؤشر يبدأ السحب، والنقر بلا تحريك يلصق كما كان.
//   - في أثناء السحب: نسخة صغيرة من الصف تتبع المؤشر، والملفّات أهداف، والملفّ
//     تحت المؤشر يتلوّن.
//   - الإفلات على ملفّ يضعه عليه (`put_on_rack`)، ولا يلصق الصفّ: WebKit يرسل
//     النقر إلى ما بدأ الضغط عليه.
//   - Esc أو الإفلات خارج الملفّات يلغيه.
//   - السحب داخل الصفحة وحدها بأحداث الفأرة، فلا يصل شيء إلى حافظة السحب في
//     النظام.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { click, flush, mountPanel, sampleItem } from './helpers/panel-harness.mjs';

const SHORTCUTS = Array.from({ length: 9 }, (_, i) => ({
  copy: `ctrl+alt+shift+${i + 1}`,
  paste: `ctrl+alt+${i + 1}`,
}));

test('panel: a row dragged onto a folder goes on that rack', async (t) => {
  let racks = {
    enabled: true,
    racks: [
      { n: 1, item: { type: 'text', text: 'محتوى', sourceApp: 'Notes', placedAt: 1, hasImage: false } },
      { n: 2, item: null },
      { n: 3, item: null },
    ],
  };
  const { dom, fake } = await mountPanel({
    pinned: [],
    history: [sampleItem('a', { text: 'توقيع البريد الرسمي' }), sampleItem('b')],
    settings: {
      captureEnabled: true,
      learningEnabled: true,
      retentionDays: 0,
      racks: { enabled: true, count: 3, shortcuts: SHORTCUTS, restoreClipboard: true, noRestoreApps: [] },
    },
    axTrusted: true,
    captureAlive: true,
  });
  fake.respond('get_racks', () => structuredClone(racks));
  const win = dom.window;
  const doc = win.document;
  const row = (id) => doc.querySelector(`#list .row[data-id="${id}"]`);
  const chip = (n) => doc.querySelector(`#rack-rail .rack-chip[data-n="${n}"]`);
  const ghost = () => doc.querySelector('.drag-ghost');
  const panel = doc.getElementById('panel');
  const toast = () => doc.getElementById('toast-message').textContent;
  const mouse = (el, type, x, y, init = {}) =>
    el.dispatchEvent(new win.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: type === 'mouseup' ? 0 : 1, clientX: x, clientY: y, ...init }));
  fake.emit('panel://shown');
  await flush(10);

  await t.test('an empty folder says what to do with it', () => {
    assert.equal(chip(2).querySelector('.rack-text').textContent, 'اسحب عنصرًا هنا');
    assert.match(chip(2).title, /اسحب إليه عنصرًا/u);
  });

  await t.test('a press and a small move do not start a drag', () => {
    mouse(row('a'), 'mousedown', 100, 100);
    mouse(row('a'), 'mousemove', 102, 101);
    assert.equal(ghost(), null);
    assert.equal(panel.classList.contains('is-dragging-row'), false);
  });

  await t.test('moving on drags the row: a copy follows, the folders wait for it', () => {
    mouse(row('a'), 'mousemove', 140, 160);
    assert.ok(ghost(), 'a copy of the row follows the pointer');
    assert.equal(ghost().textContent, 'توقيع البريد الرسمي');
    assert.equal(ghost().getAttribute('aria-hidden'), 'true');
    assert.equal(panel.classList.contains('is-dragging-row'), true);
    assert.equal(doc.querySelector('#list .row.selected')?.dataset.id, 'a', 'the dragged row is the selected one');
    assert.equal(chip(2).classList.contains('is-target'), true, 'every folder is a target');
    mouse(chip(2), 'mousemove', 300, 500);
    assert.equal(chip(2).classList.contains('is-drop'), true, 'the folder under the pointer lights');
    mouse(chip(3), 'mousemove', 200, 500);
    assert.equal(chip(2).classList.contains('is-drop'), false);
    assert.equal(chip(3).classList.contains('is-drop'), true);
  });

  await t.test('dropped on a folder, it goes on that rack — and is not pasted', async () => {
    const pastes = fake.invokeCount('paste_item');
    mouse(chip(3), 'mouseup', 200, 500);
    // WebKit sends the click to what the press began on: the row.
    click(dom, row('a'));
    await flush(8);
    assert.deepEqual(fake.invocationArgs('put_on_rack').at(-1), { n: 3, id: 'a' });
    assert.equal(toast(), 'على الرفّ ٣');
    assert.equal(fake.invokeCount('paste_item'), pastes, 'the drop is not a click');
    assert.equal(ghost(), null);
    assert.equal(panel.classList.contains('is-dragging-row'), false);
    assert.equal(chip(3).classList.contains('is-drop'), false);
  });

  await t.test('a click with no drag still pastes', async () => {
    const pastes = fake.invokeCount('paste_item');
    mouse(row('b'), 'mousedown', 100, 140);
    mouse(row('b'), 'mouseup', 100, 140);
    click(dom, row('b'));
    await flush(8);
    assert.equal(fake.invokeCount('paste_item'), pastes + 1);
  });

  await t.test('Esc calls a drag off; so does a drop outside the folders', async () => {
    const puts = fake.invokeCount('put_on_rack');
    mouse(row('a'), 'mousedown', 100, 100);
    mouse(row('a'), 'mousemove', 140, 160);
    assert.ok(ghost());
    win.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    assert.equal(ghost(), null, 'Esc');
    assert.equal(panel.classList.contains('is-dragging-row'), false);
    const pastes = fake.invokeCount('paste_item');
    mouse(chip(2), 'mouseup', 300, 500);
    // WebKit sends the release's click, in the same turn, to the row.
    click(dom, row('a'));
    await flush(6);
    assert.equal(fake.invokeCount('put_on_rack'), puts, 'what follows Esc drops nothing');
    assert.equal(fake.invokeCount('paste_item'), pastes, 'a drag called off is no click either');
    // The next press is a press of its own, and its click pastes.
    mouse(row('b'), 'mousedown', 100, 140);
    mouse(row('b'), 'mouseup', 100, 140);
    click(dom, row('b'));
    await flush(6);
    assert.equal(fake.invokeCount('paste_item'), pastes + 1);

    mouse(row('a'), 'mousedown', 100, 100);
    mouse(row('a'), 'mousemove', 140, 160);
    mouse(doc.getElementById('list'), 'mouseup', 150, 200);
    click(dom, row('a'));
    await flush(6);
    assert.equal(fake.invokeCount('put_on_rack'), puts, 'dropped on nothing');
    assert.equal(ghost(), null);
  });

  await t.test('a release the page never heard of ends the drag; another button does not drop', async () => {
    const puts = fake.invokeCount('put_on_rack');
    mouse(row('a'), 'mousedown', 100, 100);
    mouse(row('a'), 'mousemove', 140, 160);
    assert.ok(ghost());
    // The pointer comes back with no button down: the release was elsewhere.
    mouse(chip(2), 'mousemove', 300, 500, { buttons: 0 });
    assert.equal(ghost(), null);
    assert.equal(panel.classList.contains('is-dragging-row'), false);
    mouse(chip(2), 'mousemove', 320, 520);
    assert.equal(ghost(), null, 'no drag without a press');

    mouse(row('a'), 'mousedown', 100, 100);
    mouse(row('a'), 'mousemove', 140, 160);
    mouse(chip(2), 'mousemove', 300, 500);
    mouse(chip(2), 'mouseup', 300, 500, { button: 2, buttons: 1 });
    await flush(6);
    assert.equal(fake.invokeCount('put_on_rack'), puts, 'a right button lets go of nothing');
    assert.ok(ghost(), 'the drag goes on');
    mouse(chip(2), 'mouseup', 300, 500);
    await flush(6);
    assert.deepEqual(fake.invocationArgs('put_on_rack').at(-1), { n: 2, id: 'a' });
    assert.equal(fake.invokeCount('put_on_rack'), puts + 1);
  });

  await t.test('no racks, no drag', async () => {
    racks = { enabled: false, racks: [] };
    fake.emit('raff://changed');
    await flush(10);
    mouse(row('a'), 'mousedown', 100, 100);
    mouse(row('a'), 'mousemove', 160, 200);
    assert.equal(ghost(), null);
    mouse(row('a'), 'mouseup', 160, 200);
  });
});

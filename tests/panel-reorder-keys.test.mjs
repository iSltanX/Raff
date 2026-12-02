// المرحلة ٧: الصف صار option في listbox، فخرجت أزرار التحويم من ترتيب Tab.
// وكان زرّا النقل في «مثبّت» يُبلغان بـTab، فصار للنقل مفتاحان: ⌥↑ و⌥↓ على
// المثبّت المحدّد، يرسلان الترتيب كله كالزرّين، ويُعلنان الموضع الجديد.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  clickFilter,
  flush,
  minutesAgo,
  mountPanel,
  rowIds,
  sampleItem,
  selectRowByKeyboard,
} from './helpers/panel-harness.mjs';

const PINNED = [
  sampleItem('p-a', { isPinned: true, pinnedOrder: 0, createdAt: minutesAgo(90) }),
  sampleItem('p-b', { isPinned: true, pinnedOrder: 1, createdAt: minutesAgo(60) }),
  sampleItem('p-c', { isPinned: true, pinnedOrder: 2, createdAt: minutesAgo(30) }),
];

test('panel: ⌥↑ and ⌥↓ move the selected pinned item in «مثبّت»', async (t) => {
  const { dom, fake, uncaught } = await mountPanel({
    pinned: PINNED,
    history: [sampleItem('h1', { createdAt: minutesAgo(5) })],
    settings: null,
    axTrusted: true,
  });
  const doc = dom.window.document;
  const press = (init) => {
    const event = new dom.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    dom.window.dispatchEvent(event);
    return event;
  };
  const hints = () =>
    [...doc.querySelectorAll('#footer-hint .shortcut-hint')].map((hint) => [
      hint.querySelector('kbd').textContent,
      hint.querySelector('.shortcut-label').textContent,
    ]);

  await t.test('outside «مثبّت», ⌥↓ only moves the selection', async () => {
    // «الكل» is one timeline: h1, p-c, p-b, p-a.
    selectRowByKeyboard(dom, 'p-c');
    const event = press({ key: 'ArrowDown', code: 'ArrowDown', altKey: true });
    await flush(4);
    assert.equal(event.defaultPrevented, true);
    assert.equal(fake.invokeCount('reorder_pinned'), 0);
    assert.equal(doc.querySelector('.row.selected').dataset.id, 'p-b');
  });

  await t.test('in «مثبّت», the legend offers it and ⌥↓ sends the whole new order', async () => {
    clickFilter(dom, 'pinned');
    await flush(4);
    selectRowByKeyboard(dom, 'p-a');
    assert.deepEqual(hints().find(([keys]) => keys === '⌥↑↓'), ['⌥↑↓', 'نقل']);

    const event = press({ key: 'ArrowDown', code: 'ArrowDown', altKey: true });
    assert.equal(event.defaultPrevented, true);
    await flush(8);
    assert.deepEqual(fake.invocationArgs('reorder_pinned'), [{ ids: ['p-b', 'p-a', 'p-c'] }]);
    assert.deepEqual(rowIds(dom), ['p-b', 'p-a', 'p-c']);
    assert.equal(doc.querySelector('.row.selected').dataset.id, 'p-a', 'the selection travels with it');
    assert.equal(doc.getElementById('feedback-announcer').textContent, 'نُقل إلى الموضع ٢ من ٣');
  });

  await t.test('⌥↑ moves it back; at the top it stays and nothing is sent', async () => {
    press({ key: 'ArrowUp', code: 'ArrowUp', altKey: true });
    await flush(8);
    assert.deepEqual(rowIds(dom), ['p-a', 'p-b', 'p-c']);
    const sent = fake.invokeCount('reorder_pinned');
    press({ key: 'ArrowUp', code: 'ArrowUp', altKey: true });
    await flush(8);
    assert.equal(fake.invokeCount('reorder_pinned'), sent, 'nothing above the first');
  });

  await t.test('held down, it moves once per press', async () => {
    const sent = fake.invokeCount('reorder_pinned');
    press({ key: 'ArrowDown', code: 'ArrowDown', altKey: true, repeat: true });
    await flush(8);
    assert.equal(fake.invokeCount('reorder_pinned'), sent);
  });

  assert.deepEqual(uncaught, []);
});

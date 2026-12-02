// المرحلة ٧، من مراجعة سهولة الوصول المستقلة: أزرار الصف خرجت من ترتيب Tab،
// وكانت في نتائج البحث طريق لوحة المفاتيح الوحيد إلى العنصر. فصارت ⌥P و⌘C
// تعمل في البحث على النتيجة المحدّدة، و⌘⌫ يحذفها حين لا نص قبل مؤشر الحقل
// (حيث لا يحذف الحقل شيئًا). وما زال ⌘⌫ للحقل ما دام قبل مؤشره نص.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flush, minutesAgo, mountPanel, rowIds, sampleItem } from './helpers/panel-harness.mjs';

test('panel: in search, the keys reach the selected result', async (t) => {
  const { dom, fake, uncaught } = await mountPanel({
    pinned: [],
    history: [
      sampleItem('a', { text: 'تفاحة حمراء', createdAt: minutesAgo(1) }),
      sampleItem('b', { text: 'تفاحة خضراء', createdAt: minutesAgo(2) }),
      sampleItem('c', { text: 'برتقالة', createdAt: minutesAgo(3) }),
    ],
    settings: null,
    axTrusted: true,
  });
  const doc = dom.window.document;
  const search = doc.getElementById('search');
  const press = (init) => {
    const event = new dom.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    search.dispatchEvent(event);
    return event;
  };
  search.focus();
  search.value = 'تفاحة';
  search.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  await flush(10);
  search.setSelectionRange(search.value.length, search.value.length);

  await t.test('the first result is selected, and ⌥P pins it', async () => {
    assert.equal(doc.querySelector('.row.selected')?.dataset.id, 'a');
    const pin = press({ key: 'π', code: 'KeyP', altKey: true });
    await flush(8);
    assert.equal(pin.defaultPrevented, true);
    assert.deepEqual(fake.invocationArgs('toggle_pin').at(-1), { id: 'a', isPinned: true });
  });

  await t.test('⌘⌫ with text before the caret is the field’s', async () => {
    const del = press({ key: 'Backspace', metaKey: true });
    await flush(4);
    assert.equal(del.defaultPrevented, false);
    assert.deepEqual(fake.deletedIds(), []);
  });

  await t.test('with the caret at the start, ⌘⌫ deletes the selected result', async () => {
    press({ key: 'ArrowDown' });
    assert.equal(doc.querySelector('.row.selected')?.dataset.id, 'b');
    search.setSelectionRange(0, 0);
    const del = press({ key: 'Backspace', metaKey: true });
    await flush(8);
    assert.equal(del.defaultPrevented, true);
    assert.deepEqual(fake.deletedIds(), ['b']);
    assert.equal(search.value, 'تفاحة', 'the query stays');
    assert.deepEqual(rowIds(dom), ['a']);
  });

  assert.deepEqual(uncaught, []);
});

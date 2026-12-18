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

  // 3.1, feature 01: ⇧↓ picks the results to paste together. The field keeps
  // its text, Esc lets go of the picks before it clears the query, and with
  // nothing picked ↵ is the one result's paste, as it was.
  await t.test('⇧↓ picks results; Esc lets them go before it clears the query', async () => {
    search.value = 'ة';
    search.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    await flush(10);
    assert.deepEqual(rowIds(dom), ['a', 'c']);
    const pick = press({ key: 'ArrowDown', shiftKey: true });
    assert.equal(pick.defaultPrevented, true);
    assert.deepEqual(
      [...doc.querySelectorAll('.row.is-picked')].map((row) => row.dataset.id).sort(),
      ['a', 'c']
    );
    assert.equal(search.value, 'ة', 'the query stays');
    press({ key: 'Escape' });
    assert.equal(doc.querySelectorAll('.row.is-picked').length, 0);
    assert.equal(search.value, 'ة', 'Esc let go of the picks, not of the query');
    press({ key: 'Enter' });
    await flush(8);
    assert.deepEqual(fake.invocationArgs('paste_item').at(-1), { id: 'c', plain: false });
  });

  assert.deepEqual(uncaught, []);
});

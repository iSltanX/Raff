// ترتيب التركيز (6.1): ورقة الطابور وحوار التقسيم `aria-modal`، وكان Tab
// يخرج منهما إلى القائمة خلفهما. الآن يدور داخل الورقة في الاتجاهين.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extraItem, openPage } from './helpers.mjs';

const p = await openPage('panel', { lang: 'ar', query: 'racks=queues', extras: [extraItem('row', 'text', 'a, b', 0.1)] });
const { getAction, actionContext } = await import('../../src/js/actions/registry.js');

const focusable = (sheet) =>
  [...sheet.querySelectorAll('button, input, select, textarea, [tabindex]')].filter(
    (el) => !el.disabled && el.tabIndex >= 0 && !el.closest('[hidden]') && !(el.type === 'radio' && !el.checked)
  );

/** Tab from the last control comes back to the first, and Shift+Tab goes the other way. */
async function cycles(sheet) {
  const all = focusable(sheet);
  assert.ok(all.length > 1);
  all.at(-1).focus();
  await p.key({ key: 'Tab' }, all.at(-1));
  assert.equal(p.doc.activeElement, all[0]);
  await p.key({ key: 'Tab', shiftKey: true }, all[0]);
  assert.equal(p.doc.activeElement, all.at(-1));
  assert.ok(sheet.contains(p.doc.activeElement));
}

test('the queue sheet keeps Tab inside it', async () => {
  await p.emit('panel://shown');
  await p.click(p.doc.querySelector('.rack-queue-btn[data-n="2"]'));
  await cycles(p.byId('queue-sheet'));
  await p.key({ key: 'Escape' }, p.doc.activeElement);
});

test('the split dialog keeps Tab inside it', async () => {
  const item = (await p.win.__TAURI__.core.invoke('get_state')).history.find((i) => i.id === 'row');
  await getAction('racks:split').run(actionContext({ items: [item] }));
  await p.settle();
  await cycles(p.byId('split-sheet'));
});

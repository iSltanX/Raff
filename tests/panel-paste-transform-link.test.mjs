// قرار سلطان 2026-12-02 (بعد قبول المرحلة ١٠): «بتصحيح التخطيط» لا يُعرض
// على الروابط. الرابط يُنسخ ولا يُكتب بتخطيط خطأ، فـ⌃⏎ على رابط لا يغيّره شيء
// آخر هو ⏎ كما كان قبل المرحلة، ويبقى التحويل على النص الإنجليزي العادي.
// (ملف مستقل: panel.js يعمل مرة واحدة لكل ملف اختبار.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flush, mountPanel, sampleItem, selectRowByKeyboard } from './helpers/panel-harness.mjs';

test('a link is never offered «بتصحيح التخطيط»; plain Latin text still is', async () => {
  const { dom, fake } = await mountPanel({
    pinned: [],
    history: [
      sampleItem('link', { type: 'link', text: 'https://github.com/iSltanX/Raff/releases/latest' }),
      // Copied off a right-to-left page: an RLM rides at its end.
      sampleItem('marked', { type: 'link', text: 'https://example.com/a‏' }),
      sampleItem('cut', { type: 'link', text: `https://example.com/${'a'.repeat(980)}…` }),
      sampleItem('en', { text: 'hgsghl' }),
    ],
    settings: null,
    axTrusted: true,
  });
  const win = dom.window;
  const doc = win.document;
  const key = (init, target = win) =>
    target.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
  const pastes = () => fake.invokeCount('paste_item');
  const lastPaste = () => fake.invocationArgs('paste_item').at(-1);
  const menu = () => doc.getElementById('transform-menu');
  const pop = () => doc.getElementById('transform-pop');
  const items = () => [...menu().querySelectorAll('[role="menuitem"]')];
  const dimmed = () =>
    items().filter((el) => el.getAttribute('aria-disabled') === 'true').map((el) => el.dataset.transform);
  const active = () => doc.getElementById(menu().getAttribute('aria-activedescendant'));
  const fresh = async (id) => {
    fake.emit('panel://shown');
    await flush(10);
    selectRowByKeyboard(dom, id);
  };

  // A bare link: nothing else would change it, so ⌃⏎ pastes it as ⏎ does.
  await fresh('link');
  const before = pastes();
  key({ key: 'Enter', ctrlKey: true });
  await flush(10);
  assert.equal(pop().hidden, true, 'no menu on a link');
  assert.equal(pastes(), before + 1, '⌃⏎ pastes at once');
  assert.deepEqual(lastPaste(), { id: 'link', plain: false }, 'as it is, with no transform');
  // Nor does its preview offer the button.
  await fresh('link');
  key({ key: 'y', code: 'KeyY', metaKey: true });
  await flush(10);
  assert.equal(doc.querySelector('#preview [data-action="transform"]').hidden, true, 'no button on a link');
  key({ key: 'Escape' });
  await flush(10);

  // A link something else would change: the menu opens, and «بتصحيح
  // التخطيط» stays in its place, dimmed; its number does nothing.
  await fresh('marked');
  key({ key: 'Enter', ctrlKey: true });
  await flush(10);
  assert.equal(pop().hidden, false);
  assert.ok(dimmed().includes('layout'), 'dimmed on a link');
  assert.equal(active().dataset.transform, 'bidi-marks');
  const held = pastes();
  key({ key: '7', code: 'Digit7' });
  await flush(10);
  assert.equal(pastes(), held, '7 does nothing on a link');
  key({ key: 'Escape' });
  await flush(10);

  // A link cut before the panel: everything else is offered, never this.
  await fresh('cut');
  key({ key: 'Enter', ctrlKey: true });
  await flush(10);
  assert.equal(pop().hidden, false);
  assert.deepEqual(dimmed(), ['layout'], 'only «بتصحيح التخطيط» is out');
  key({ key: 'Escape' });
  await flush(10);

  // Plain Latin text typed on the wrong layout keeps it.
  await fresh('en');
  key({ key: 'Enter', ctrlKey: true });
  await flush(10);
  assert.equal(pop().hidden, false);
  assert.equal(active().dataset.transform, 'layout');
  key({ key: 'Enter' }, doc.activeElement);
  await flush(10);
  assert.deepEqual(lastPaste(), { id: 'en', plain: false, transform: 'layout' });
});

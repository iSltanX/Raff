// «لصق محوَّلًا» (المرحلة ١٠، قرارات سلطان 2026-12-02). كان ⌃⏎ «لصق بلا
// تشكيل» (IMP-06)، وصار يفتح قائمة بسبعة تحويلات فوق الصف المحدّد:
//   - التحديد على أول تحويل يغيّر العنصر، فـ⌃⏎ ثم ⏎ على نص مشكول هو ما كان.
//   - الأرقام 1–7 ثابتة، بموضع المفتاح (`code`) فتعمل والتخطيط عربي. وما لا
//     يغيّر العنصر يبقى في مكانه باهتًا (aria-disabled) ولا يعمل.
//   - Esc يغلقها بلا لصق. وعنصر لا يغيّره شيء، أو صورة: ⌃⏎ هو ⏎.
//   - زر المعاينة «لصق محوَّلًا…» ⌃↵ يفتح القائمة نفسها.
// Rust يحوّل النص الكامل (`transform` في `paste_item`)، والعنصر المحفوظ لا يتغيّر.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flush, mountPanel, sampleItem, selectRowByKeyboard } from './helpers/panel-harness.mjs';

test('⌃⏎ opens «لصق محوَّلًا»; its keys, its mouse, and the preview button', async () => {
  const { dom, fake } = await mountPanel({
    pinned: [],
    history: [
      sampleItem('d', { text: 'مُحَمَّدٌ رَسُولُ ٠٥٥١٢٣' }),
      sampleItem('n', { text: 'رقم ٠٥٥١٢٣٤٥٦٧' }),
      sampleItem('dash', { text: '—' }),
      sampleItem('img', { type: 'image', text: 'صورة 10×10', hasImage: true }),
      // What Rust sends of a long text: its first 1000 characters and «…»
      // (`PREVIEW_MAX_CHARS`). What follows them the panel cannot see.
      sampleItem('long', { text: `${'a'.repeat(1000)}…` }),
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
  const active = () => doc.getElementById(menu().getAttribute('aria-activedescendant'));
  const fresh = async (id) => {
    fake.emit('panel://shown');
    await flush(10);
    selectRowByKeyboard(dom, id);
  };

  // The menu: seven items in Sultan's order, numbered 1–7, closed at first.
  assert.ok(menu(), 'the menu is in the panel');
  assert.equal(menu().getAttribute('role'), 'menu');
  assert.equal(pop().hidden, true);
  assert.deepEqual(
    items().map((el) => el.dataset.transform),
    ['tashkeel', 'tatweel', 'latin-digits', 'hindi-digits', 'bidi-marks', 'steady', 'layout']
  );
  assert.deepEqual(items().map((el) => el.getAttribute('aria-keyshortcuts')), ['1', '2', '3', '4', '5', '6', '7']);
  assert.match(pop().textContent, /لصق محوَّلًا/u);
  assert.equal(menu().getAttribute('aria-labelledby'), 'transform-title');

  // ⌃⏎ opens it; nothing is pasted yet; the keyboard is in the menu.
  await fresh('d');
  const before = pastes();
  key({ key: 'Enter', ctrlKey: true });
  await flush(10);
  assert.equal(pop().hidden, false, '⌃⏎ opens the menu');
  assert.equal(pastes(), before, 'opening pastes nothing');
  assert.equal(doc.activeElement, menu(), 'the menu has the keyboard');
  const disabled = items().filter((el) => el.getAttribute('aria-disabled') === 'true').map((el) => el.dataset.transform);
  assert.deepEqual(disabled, ['tatweel', 'hindi-digits', 'bidi-marks'], 'what would not change the item stays, dimmed');
  assert.equal(active().dataset.transform, 'tashkeel', 'the first that changes it');

  // ↵ pastes the active one: ⌃⏎ ⏎ is the old «بلا تشكيل».
  key({ key: 'Enter' }, doc.activeElement);
  await flush(10);
  assert.deepEqual(lastPaste(), { id: 'd', plain: false, transform: 'tashkeel' });
  assert.equal(pop().hidden, true, 'it closes once it pastes');

  // ↓ skips what is dimmed; a held ↵ is one press.
  await fresh('d');
  key({ key: 'Enter', ctrlKey: true });
  await flush(10);
  key({ key: 'ArrowDown' });
  assert.equal(active().dataset.transform, 'latin-digits', 'skips «بلا تطويل»');
  key({ key: 'ArrowUp' });
  key({ key: 'ArrowUp' });
  assert.equal(active().dataset.transform, 'layout', 'wraps around from the top');
  const held = pastes();
  key({ key: 'Enter', repeat: true });
  await flush(10);
  assert.equal(pastes(), held, 'a repeat is not a press');
  // While it is open the panel's own keys stay out: ⌘C copies nothing, ↓
  // does not move the list.
  key({ key: 'c', code: 'KeyC', metaKey: true });
  await flush(10);
  assert.equal(fake.invokeCount('copy_item'), 0);
  assert.equal(doc.querySelector('.row.selected')?.dataset.id, 'd');

  // Esc closes it without pasting; the panel stays, the keyboard goes back.
  key({ key: 'Escape' });
  await flush(10);
  assert.equal(pop().hidden, true, 'Esc closes the menu');
  assert.equal(pastes(), held, 'and pastes nothing');
  assert.equal(doc.activeElement, doc.getElementById('search'));
  assert.equal(fake.invokeCount('hide_panel'), 0, 'the panel is not dismissed');

  // A number by its key's place: ٣ on the Arabic layout is still Digit3.
  await fresh('n');
  key({ key: 'Enter', ctrlKey: true });
  await flush(10);
  key({ key: '٤', code: 'Digit4' });
  await flush(10);
  assert.equal(pop().hidden, false, 'a dimmed number does nothing');
  key({ key: '٣', code: 'Digit3' });
  await flush(10);
  assert.deepEqual(lastPaste(), { id: 'n', plain: false, transform: 'latin-digits' });

  // The mouse: a click on an item pastes it; a dimmed one does nothing.
  await fresh('n');
  key({ key: 'Enter', ctrlKey: true });
  await flush(10);
  const clicks = pastes();
  items()[0].dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
  await flush(10);
  assert.equal(pastes(), clicks, '«بلا تشكيل» changes nothing here');
  items()[6].dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
  await flush(10);
  assert.deepEqual(lastPaste(), { id: 'n', plain: false, transform: 'layout' });

  // Nothing to change, or a picture: ⌃⏎ is ⏎, as it was.
  await fresh('dash');
  key({ key: 'Enter', ctrlKey: true });
  await flush(10);
  assert.equal(pop().hidden, true);
  assert.deepEqual(lastPaste(), { id: 'dash', plain: false }, '⌃⏎ with nothing to change');
  await fresh('img');
  key({ key: 'Enter', ctrlKey: true });
  await flush(10);
  assert.deepEqual(lastPaste(), { id: 'img', plain: false }, '⌃⏎ on a picture');
  // ⌃⌥⏎ is ⌥⏎, plain text.
  await fresh('d');
  key({ key: 'Enter', ctrlKey: true, altKey: true });
  await flush(10);
  assert.deepEqual(lastPaste(), { id: 'd', plain: true });
  // ⏎ is untouched.
  await fresh('d');
  key({ key: 'Enter' });
  await flush(10);
  assert.deepEqual(lastPaste(), { id: 'd', plain: false });

  // A long text is cut before it reaches the panel, and Rust turns all of
  // it: nothing the panel cannot see may be called unchanged — every
  // transform is offered (review 2026-12-02).
  await fresh('long');
  key({ key: 'Enter', ctrlKey: true });
  await flush(10);
  assert.equal(pop().hidden, false, 'a cut text opens the menu');
  assert.deepEqual(
    items().filter((el) => el.getAttribute('aria-disabled') === 'true').map((el) => el.dataset.transform),
    [],
    'nothing is dimmed on what the panel only half sees'
  );
  key({ key: 'Escape' });
  await flush(10);

  // A paste still answering: the menu stays, rather than closing on nothing.
  let answer;
  fake.respond('paste_item', () => new Promise((resolve) => { answer = resolve; }));
  await fresh('n');
  key({ key: 'Enter' });
  await flush(10);
  const waiting = pastes();
  key({ key: 'Enter', ctrlKey: true });
  await flush(10);
  key({ key: '٣', code: 'Digit3' });
  await flush(10);
  assert.equal(pastes(), waiting, 'one paste at a time');
  assert.equal(pop().hidden, false, 'and the menu waits with the choice');
  answer(true);
  await flush(10);
  key({ key: '٣', code: 'Digit3' });
  await flush(10);
  assert.deepEqual(lastPaste(), { id: 'n', plain: false, transform: 'latin-digits' });
  fake.respond('paste_item', () => true);

  // The preview's button opens the same menu.
  const button = () => doc.querySelector('#preview [data-action="transform"]');
  await fresh('d');
  key({ key: 'y', code: 'KeyY', metaKey: true });
  await flush(10);
  assert.ok(button(), 'the preview has the button');
  assert.equal(button().hidden, false);
  assert.match(button().textContent, /لصق محوَّلًا…/u);
  assert.equal(button().getAttribute('aria-keyshortcuts'), 'Control+Enter');
  assert.equal(button().getAttribute('aria-haspopup'), 'menu');
  assert.equal(button().getAttribute('aria-expanded'), 'false');
  const press = () => {
    button().dispatchEvent(new win.MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    button().dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
  };
  press();
  await flush(10);
  assert.equal(pop().hidden, false, 'the button opens it');
  assert.equal(button().getAttribute('aria-expanded'), 'true');
  press();
  await flush(10);
  assert.equal(pop().hidden, true, 'and closes it again, as a menu button does');
  assert.equal(button().getAttribute('aria-expanded'), 'false');
  press();
  await flush(10);
  key({ key: 'Escape' });
  await flush(10);
  assert.equal(pop().hidden, true);
  await fresh('dash');
  key({ key: 'y', code: 'KeyY', metaKey: true });
  await flush(10);
  assert.equal(button().hidden, true, 'nothing to change, no button');
});
